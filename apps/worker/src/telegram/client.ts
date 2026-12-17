// Minimal Telegram Bot API transport. Modes: disabled (default, every call fails), mock (local/test,
// records calls, never touches the network), live (only after WO-13 approval).
// shortcut: plain fetch instead of grammY — we call ~7 methods; adopt grammY if bot UX grows.
import { AsyncLocalStorage } from 'node:async_hooks';
import { clock, type Env } from '../core.ts';

export class TelegramDisabledError extends Error {
  constructor() {
    super('telegram disabled');
  }
}
/** Telegram answered ok:false — a definite failure (safe to reason about). */
export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly description: string,
    readonly code: number,
    /** 028B: Telegram's `parameters.retry_after` (seconds) on a 429. */
    readonly retryAfter?: number,
  ) {
    super(`${method}: ${code} ${description}`);
  }
}
/**
 * 029A: the request timed out, the connection failed or the answer was unreadable. Telegram may or may not have acted on it
 * (a lost response after delivery looks the same), so the caller must not assume either outcome.
 */
export class TelegramUncertainError extends Error {
  constructor(
    readonly method: string,
    readonly reason: 'timeout' | 'network' | 'unreadable',
  ) {
    super(`${method}: outcome unknown (${reason})`);
  }
}

// ---- 029A: timeouts and the shared rate-limit pause ----------------------------------------------------------------
const UPLOAD_TIMEOUT_MS = 20_000; // sendDocument uploads a CSV
const timeoutMs = (env: Env) => {
  const v = Number(env.TELEGRAM_TIMEOUT_MS);
  return env.TELEGRAM_TIMEOUT_MS?.trim() && Number.isInteger(v) ? Math.min(Math.max(v, 1_000), 30_000) : 8_000;
};
/** Not sent: the outbox run is out of time. The outbox releases the item untouched (no attempt) for the next run. */
export class TelegramDeadlineError extends TelegramDisabledError {
  override message = 'telegram: run deadline reached, not sent';
}
const MIN_REQUEST_MS = 1_000;
/** The absolute deadline of the current outbox run: no Telegram request outlives it. */
const deadlineScope = new AsyncLocalStorage<number>();
export const withTelegramDeadline = <T>(deadline: number, fn: () => Promise<T>) => deadlineScope.run(deadline, fn);

/** Provider-wide pause (epoch ms in `settings`) after a 429, shared by every Worker invocation. */
export const TELEGRAM_PAUSE_KEY = 'telegram_pause_until';
const MAX_DATE_MS = 8.64e15;
/** Telegram's retry_after in ms, or null when missing, malformed, not positive or past the representable date range. */
export function retryAfterMs(v: unknown, now = clock.now()): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const ms = Math.ceil(v) * 1000;
  return now + ms <= MAX_DATE_MS ? ms : null;
}
// One D1 read per second per isolate at most (no polling per message); a pause this isolate recorded is known at once.
const pauseCache = new WeakMap<object, { until: number; checkedAt: number }>();
export async function telegramPausedUntil(db: D1Database): Promise<number> {
  const c = pauseCache.get(db);
  if (c && clock.now() - c.checkedAt < 1_000) return c.until;
  let until = c?.until ?? 0;
  try {
    // D1 is authoritative (it already keeps the longest pause); a cleared row ends the pause.
    until = Number((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(TELEGRAM_PAUSE_KEY).first<{ value: string }>())?.value ?? 0) || 0;
  } catch {
    // unreadable: send; Telegram answers 429 again if the limit still applies
  }
  pauseCache.set(db, { until, checkedAt: clock.now() });
  return until;
}
/** Extends (never shortens) the shared pause. */
export async function recordTelegramPause(db: D1Database, until: number) {
  pauseCache.set(db, { until: Math.max(until, pauseCache.get(db)?.until ?? 0), checkedAt: clock.now() });
  await db
    .prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = CASE WHEN CAST(value AS INTEGER) > CAST(excluded.value AS INTEGER) THEN value ELSE excluded.value END`)
    .bind(TELEGRAM_PAUSE_KEY, String(until))
    .run();
}
/** Every call, mock or live: refused locally (a definite 429, nothing sent) while paused; a 429 with retry_after extends the pause. */
function guarded(env: Env, call: TelegramCall): TelegramCall {
  return async (method, params) => {
    const until = await telegramPausedUntil(env.DB);
    if (until > clock.now()) throw new TelegramApiError(method, 'Too Many Requests: shared pause', 429, Math.ceil((until - clock.now()) / 1000));
    try {
      return await call(method, params);
    } catch (e) {
      const ms = e instanceof TelegramApiError && e.code === 429 ? retryAfterMs(e.retryAfter) : null;
      if (ms) await recordTelegramPause(env.DB, clock.now() + ms).catch(() => {});
      throw e;
    }
  };
}

export type TelegramCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Test/local mock state. `fail` lets tests inject errors per method. */
export const mockTelegram = {
  calls: [] as { method: string; params: Record<string, unknown> }[],
  fail: null as null | ((method: string, params: Record<string, unknown>) => Error | undefined),
  /** Tests only: awaited before the mock answers, to hold a call in flight (a slow Telegram). */
  gate: null as null | ((method: string, params: Record<string, unknown>) => Promise<void> | void),
  /** Synthetic attachments by file_id, served by getFile/downloadFile in mock mode only. */
  files: new Map<string, Uint8Array<ArrayBuffer>>(),
  reset() {
    this.calls = [];
    this.fail = null;
    this.gate = null;
    this.files.clear();
  },
};

async function mockCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  await mockTelegram.gate?.(method, params);
  mockTelegram.calls.push({ method, params });
  const err = mockTelegram.fail?.(method, params);
  if (err) throw err;
  if (method === 'createChatInviteLink') {
    const link = `https://t.me/+mock${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    return { invite_link: link, creates_join_request: true, expire_date: params.expire_date, name: params.name };
  }
  if (method === 'sendMessage' || method === 'sendDocument') return { message_id: mockTelegram.calls.length };
  if (method === 'getFile') {
    const bytes = mockTelegram.files.get(String(params.file_id));
    if (!bytes) throw new TelegramApiError('getFile', 'Bad Request: file not found', 400);
    return { file_id: params.file_id, file_size: bytes.byteLength, file_path: `mock/${String(params.file_id)}` };
  }
  return true;
}

export function telegram(env: Env): TelegramCall {
  const mode = env.TELEGRAM_MODE ?? 'disabled';
  if (mode === 'mock') return guarded(env, mockCall);
  if (mode !== 'live' || !env.TELEGRAM_BOT_TOKEN) {
    return async () => {
      throw new TelegramDisabledError();
    };
  }
  const base = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/`;
  return guarded(env, async (method, params) => {
    let body: BodyInit;
    let headers: HeadersInit | undefined;
    if (method === 'sendDocument' && typeof params.document === 'string') {
      const form = new FormData();
      for (const [k, v] of Object.entries(params)) if (k !== 'document' && k !== 'filename') form.append(k, String(v));
      form.append('document', new Blob([params.document], { type: 'text/csv' }), String(params.filename ?? 'export.csv'));
      body = form;
    } else {
      body = JSON.stringify(params);
      headers = { 'content-type': 'application/json' };
    }
    // 029A: bounded by TELEGRAM_TIMEOUT_MS (uploads 20 s) and by the outbox run's own deadline, whichever is sooner.
    const deadline = deadlineScope.getStore();
    if (deadline !== undefined && deadline - clock.now() < MIN_REQUEST_MS) throw new TelegramDeadlineError();
    const ms = Math.max(MIN_REQUEST_MS, Math.min(method === 'sendDocument' ? UPLOAD_TIMEOUT_MS : timeoutMs(env), deadline === undefined ? Infinity : deadline - clock.now()));
    // ok:false is a definite answer (TelegramApiError); no answer, a cut connection or an unreadable body is uncertain.
    let json: { ok: boolean; result?: unknown; description?: string; error_code?: number; parameters?: { retry_after?: number } };
    let status = 0;
    try {
      const res = await fetch(base + method, { method: 'POST', body, headers, signal: AbortSignal.timeout(ms) });
      status = res.status;
      json = (await res.json()) as typeof json;
    } catch (e) {
      const name = (e as Error)?.name;
      throw new TelegramUncertainError(method, name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : status ? 'unreadable' : 'network');
    }
    if (!json?.ok) throw new TelegramApiError(method, json?.description ?? 'unknown', json?.error_code ?? status, json?.parameters?.retry_after);
    return json.result;
  });
}

export async function sendMessage(env: Env, chatId: string, text: string) {
  return telegram(env)('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
}

export class FileTooLargeError extends Error {
  constructor() {
    super('file too large');
  }
}

const DOWNLOAD_TIMEOUT_MS = 20_000;

/**
 * Downloads one attachment by file_id (Bot API getFile + file endpoint, 20 MB API limit). The authenticated file
 * URL contains the bot token: it is built here, used once and never returned, logged or put in an error message.
 */
export async function downloadFile(env: Env, fileId: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const info = (await telegram(env)('getFile', { file_id: fileId })) as { file_path?: string; file_size?: number };
  if (info.file_size !== undefined && info.file_size > maxBytes) throw new FileTooLargeError();
  if (env.TELEGRAM_MODE === 'mock') {
    const bytes = mockTelegram.files.get(fileId)!;
    if (bytes.byteLength > maxBytes) throw new FileTooLargeError();
    return bytes;
  }
  if (!info.file_path) throw new TelegramApiError('getFile', 'no file_path', 0);
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${info.file_path}`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch {
    throw new Error('file download failed'); // the original error may echo the URL
  }
  if (!res.ok || !res.body) throw new TelegramApiError('downloadFile', `status ${res.status}`, res.status);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FileTooLargeError();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

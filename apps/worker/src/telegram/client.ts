// Minimal Telegram Bot API transport. Modes: disabled (default, every call fails), mock (local/test,
// records calls, never touches the network), live (only after WO-13 approval).
// shortcut: plain fetch instead of grammY — we call ~7 methods; adopt grammY if bot UX grows.
import type { Env } from '../core.ts';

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
  if (mode === 'mock') return mockCall;
  if (mode !== 'live' || !env.TELEGRAM_BOT_TOKEN) {
    return async () => {
      throw new TelegramDisabledError();
    };
  }
  const base = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/`;
  return async (method, params) => {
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
    // Network errors propagate as-is (ambiguous outcome); ok:false becomes TelegramApiError (definite).
    const res = await fetch(base + method, { method: 'POST', body, headers });
    const json = (await res.json()) as { ok: boolean; result?: unknown; description?: string; error_code?: number; parameters?: { retry_after?: number } };
    if (!json.ok) throw new TelegramApiError(method, json.description ?? 'unknown', json.error_code ?? res.status, json.parameters?.retry_after);
    return json.result;
  };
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

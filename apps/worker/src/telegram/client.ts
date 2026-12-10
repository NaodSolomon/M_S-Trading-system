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
  ) {
    super(`${method}: ${code} ${description}`);
  }
}

export type TelegramCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Test/local mock state. `fail` lets tests inject errors per method. */
export const mockTelegram = {
  calls: [] as { method: string; params: Record<string, unknown> }[],
  fail: null as null | ((method: string, params: Record<string, unknown>) => Error | undefined),
  reset() {
    this.calls = [];
    this.fail = null;
  },
};

async function mockCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  mockTelegram.calls.push({ method, params });
  const err = mockTelegram.fail?.(method, params);
  if (err) throw err;
  if (method === 'createChatInviteLink') {
    const link = `https://t.me/+mock${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    return { invite_link: link, creates_join_request: true, expire_date: params.expire_date, name: params.name };
  }
  if (method === 'sendMessage' || method === 'sendDocument') return { message_id: mockTelegram.calls.length };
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
    const json = (await res.json()) as { ok: boolean; result?: unknown; description?: string; error_code?: number };
    if (!json.ok) throw new TelegramApiError(method, json.description ?? 'unknown', json.error_code ?? res.status);
    return json.result;
  };
}

export async function sendMessage(env: Env, chatId: string, text: string) {
  return telegram(env)('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
}

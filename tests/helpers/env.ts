import { createHmac, createHash } from 'node:crypto';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { mockTelegram } from '../../apps/worker/src/telegram/client.ts';
import { processOutbox } from '../../apps/worker/src/jobs/outbox.ts';
import { createD1, migrate, seed } from './d1.ts';

export const BOT_TOKEN = '123456:TEST-TOKEN-NOT-REAL';
export const WEBHOOK_SECRET = 'test-webhook-secret';
export const CHAT_ID = '-1000000000001';
export const ADMIN = '9000001';
export const T0 = Date.parse('2026-12-11T09:00:00.000Z');

export function makeEnv(overrides: Partial<Env> = {}) {
  const DB = createD1();
  migrate(DB);
  seed(DB);
  mockTelegram.reset();
  clock.now = () => T0;
  const env: Env = {
    DB,
    ENVIRONMENT: 'test',
    TELEGRAM_MODE: 'mock',
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    MASTERCLASS_CHAT_ID: CHAT_ID,
    ADMIN_TELEGRAM_IDS: ADMIN,
    RECEIVING_ACCOUNTS: 'cbe:1234,telebirr:5678',
    ALLOWED_TEMPLATES: 'synthetic-cbe-v1,synthetic-telebirr-v1',
    ALLOW_SYNTHETIC_EVENTS: 'true',
    PAYMENT_FLOW_ENABLED: 'true',
    AUTO_MATCH_CBE_ENABLED: 'false',
    AUTO_MATCH_TELEBIRR_ENABLED: 'false',
    ...overrides,
  };
  return { env, db: DB };
}

/** A Telegram Login Widget payload signed exactly as Telegram does. */
export function telegramLogin(id: string, authDate = Math.floor(clock.now() / 1000), nonce = 'A') {
  const fields: Record<string, string | number> = { id: Number(id), first_name: `User${nonce}`, auth_date: authDate };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHash('sha256').update(BOT_TOKEN).digest();
  return { ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') };
}

export async function call(env: Env, method: string, path: string, body?: unknown, cookie?: string, headers: Record<string, string> = {}) {
  const res = await app.request(
    path,
    { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) },
    env,
  );
  const setCookie = res.headers.get('set-cookie');
  const json = (await res.json().catch(() => null)) as Record<string, unknown> & { error?: string };
  return { status: res.status, json, cookie: setCookie?.split(';')[0] };
}

let updateId = 1;
export async function webhook(env: Env, update: Record<string, unknown>, secret = WEBHOOK_SECRET) {
  return call(env, 'POST', '/telegram/webhook', { update_id: updateId++, ...update }, undefined, { 'x-telegram-bot-api-secret-token': secret });
}

export function command(env: Env, from: string, text: string) {
  return webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from) } } });
}

export function joinRequest(env: Env, from: string, link: string | undefined, chatId = CHAT_ID) {
  return webhook(env, { chat_join_request: { chat: { id: Number(chatId) }, from: { id: Number(from) }, ...(link ? { invite_link: { invite_link: link } } : {}) } });
}

/** Web enrollment. Without a referral link a questionnaire answer is needed; default 'client_ads' (M_S Trading, regular price). */
export async function enroll(env: Env, tgId: string, ref?: string, source: string | null = ref ? null : 'client_ads') {
  return call(env, 'POST', '/api/enroll', { telegram: telegramLogin(tgId, undefined, tgId), ...(ref ? { ref } : {}), ...(source ? { source } : {}) });
}

/** Presses an inline button in the user's private chat. */
export function press(env: Env, from: string, data: string, chat: { id: number; type: string } = { id: Number(from), type: 'private' }) {
  return webhook(env, { callback_query: { id: `cb${updateId}`, from: { id: Number(from) }, data, message: { chat } } });
}

/** The inline keyboard of the last message sent to a user, as [label, callback_data] pairs. */
export function lastButtons(to: string): [string, string][] {
  const m = [...mockTelegram.calls].reverse().find((c) => c.method === 'sendMessage' && String(c.params.chat_id) === to && c.params.reply_markup);
  const kb = (m?.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] } | undefined)?.inline_keyboard ?? [];
  return kb.map(([b]) => [b!.text, b!.callback_data]);
}

export function lastReply(to: string) {
  const m = [...mockTelegram.calls].reverse().find((c) => c.method === 'sendMessage' && String(c.params.chat_id) === to);
  return String(m?.params.text ?? '');
}

export function inviteLinkFor(to: string) {
  return /https:\/\/t\.me\/\+mock\w+/.exec(lastReply(to))?.[0];
}

export { processOutbox, mockTelegram, clock };

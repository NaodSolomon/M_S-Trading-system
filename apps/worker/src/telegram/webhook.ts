// Telegram webhook: secret-authenticated, update_id-deduplicated. The bot never solicits payment.
import type { Hono } from 'hono';
import { audit, config, isTelegramUserId, outboxStmt, randomId, timingSafeEqual, type Env } from '../core.ts';
import { commands, isAdmin, videoIdentifier } from '../admin/index.ts';
import { syncAdminMenu } from '../admin/menu.ts';
import { handleJoinRequest, type JoinRequest } from '../access/index.ts';
import { mockTelegram, telegram, TelegramApiError } from './client.ts';
import { endCompose } from '../support/index.ts';
import { attachment, CUSTOMER_HELP, customerCallback, customerCommands, forwarded, plainText, releaseChat, sendReply, sourceRecorded, sourceRefused, unknownCommand, withHoldScope, type BotReply } from './customer.ts';
import { answerPrompt } from '../attribution/index.ts';
import { dashboardLoginCommand } from '../dashboard/auth.ts';
import { runOutbox } from '../jobs/outbox.ts';

export interface VideoObject { file_id: string; file_unique_id: string; file_size?: number; duration?: number; mime_type?: string; file_name?: string }

export interface Update {
  update_id: number;
  message?: {
    text?: string;
    chat: { id: number; type: string };
    from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string };
    forward_origin?: unknown;
    forward_date?: number;
    photo?: { file_id: string; file_unique_id: string; width: number; height: number; file_size?: number }[];
    document?: { file_id: string; file_unique_id: string; file_name?: string; mime_type?: string; file_size?: number };
    reply_to_message?: { video?: VideoObject; animation?: VideoObject; document?: VideoObject & { mime_type?: string } };
  };
  callback_query?: { id: string; from: { id: number; is_bot?: boolean; first_name?: string; last_name?: string }; data?: string; message?: { chat: { id: number; type: string }; date?: number } };
  chat_join_request?: JoinRequest;
}

/** `keep`: a refused (429) reply may be stored in the outbox for later. Never for secrets or admin output (login links, pairing codes). */
async function reply(env: Env, chatId: string, r: BotReply, keep = true) {
  if (r === '') return void (await releaseChat(env.DB, chatId)); // a handler that already sent its own message (the video), or the invitation answers
  try {
    await sendReply(env, chatId, r);
  } catch (e) {
    // Replies are best-effort; state changes were already committed and audited. 029A: a reply Telegram refused with 429 (or held
    // by the shared pause) was not delivered, so it is kept in the outbox and sent once the pause ends. The webhook still answers
    // at once. A timeout or lost answer may have been delivered: not re-sent.
    if (keep && e instanceof TelegramApiError && e.code === 429) {
      await outboxStmt(env.DB, 'reply', `reply:${randomId('', 16)}`, { chatId, reply: r, fromPart: (e as { sentParts?: number }).sentParts ?? 0 }).run();
    }
  } finally {
    await releaseChat(env.DB, chatId); // MC-TELEGRAM-RACE-001: messages held behind this reply (an invitation) may go now
  }
}

export const handleUpdate = (env: Env, u: Update) => withHoldScope(() => update(env, u));
async function update(env: Env, u: Update) {
  if (u.chat_join_request) return void (await handleJoinRequest(env, u.chat_join_request));
  if (u.callback_query) return handleCallback(env, u.callback_query);
  const m = u.message;
  // Groups and channels are ignored entirely: no replies, so nothing is disclosed outside private chats.
  if (!m || m.chat.type !== 'private' || !m.from || m.from.is_bot) return;
  const from = String(m.from.id);
  const who = { id: from, name: nameOf(m.from) };
  // Administrator menu: registered in the administrator's own chat once per menu version; best effort, never blocks the message.
  if (isAdmin(env, from)) await syncAdminMenu(env, from);
  // A forwarded command (or receipt) was written by someone else: never act on it, even for an admin.
  if (m.forward_origin !== undefined || m.forward_date !== undefined) return reply(env, from, await forwarded(env, who));
  // Support compose (007C WO-221) holds only for the next plain text; a file or another command ends it.
  if (m.photo !== undefined || m.document !== undefined || (m.text?.startsWith('/') && !/^\/support(@\w+)?$/i.test(m.text.trim()))) await endCompose(env, from);
  // Receipts: accepted only inside the claim flow; the file is fetched later, by the leased processor job (WO-071).
  if (m.photo !== undefined || m.document !== undefined) return reply(env, from, await attachment(env, who, m));
  if (!m.text?.startsWith('/')) return reply(env, from, await plainText(env, who, m.text ?? ''));
  const [rawCmd = '', ...args] = m.text.trim().split(/\s+/);
  const cmd = rawCmd.slice(1).split('@')[0]!.toLowerCase();
  const admin = isAdmin(env, from);

  // Admin messages stay English (M24-M29 and the admin command set).
  if (cmd === 'help' && admin) return reply(env, from, `${(await commands.help!(env, `admin:${from}`, [])) as string}\n\nCustomer commands:\n${CUSTOMER_HELP}`, false);
  if (cmd === 'dashboard') return reply(env, from, await dashboardLoginCommand(env, from), false); // a one-time login link: never stored
  if (cmd === 'videoid') {
    if (!admin) {
      await audit(env.DB, `tg:${from}`, 'admin_denied', cmd);
      return reply(env, from, await unknownCommand(env, who));
    }
    return reply(env, from, videoIdentifier(m.reply_to_message), false);
  }
  const customer = Object.hasOwn(customerCommands, cmd) ? customerCommands[cmd] : undefined;
  if (customer) return reply(env, from, await customer(env, who, args));

  const handler = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!handler || !admin) {
    if (handler) await audit(env.DB, `tg:${from}`, 'admin_denied', cmd);
    return reply(env, from, await unknownCommand(env, who));
  }
  await reply(env, from, await handler(env, `admin:${from}`, args), false); // admin output (e.g. /paircode codes) is never stored
}

/**
 * The user acting in an update (the sender, the button presser or the join requester), or null when the update has no
 * user, a bot user, a malformed id, or carries anything other than exactly one supported payload.
 */
export function actorOf(u: Update): string | null {
  if ([u.message, u.callback_query, u.chat_join_request].filter((p) => p !== undefined).length !== 1) return null;
  const from = u.message?.from ?? u.callback_query?.from ?? u.chat_join_request?.from;
  if (!from || from.is_bot) return null;
  const id = String(from.id);
  return isTelegramUserId(id) ? id : null;
}

const nameOf = (u: { first_name?: string; last_name?: string }) => [u.first_name, u.last_name].filter(Boolean).join(' ').slice(0, 128) || null;

/**
 * Button presses. Callback data is untrusted and only ever acted on in the presser's own private chat: the two
 * questionnaire answers (single-use nonce bound to the presser), menu/language buttons, and flow buttons bound to the
 * current step (telegram/customer.ts). Anything else is refused with M37; nothing in the data is executed.
 */
async function handleCallback(env: Env, cb: NonNullable<Update['callback_query']>) {
  const from = String(cb.from.id);
  const who = { id: from, name: nameOf(cb.from) };
  const privateOwn = cb.message?.chat.type === 'private' && String(cb.message.chat.id) === from && !cb.from.is_bot;
  // 039D: an answer to a questionnaire sent before the influencer programme was switched off records nothing; registration goes on.
  const data = cb.data?.startsWith('src:') && !config(env).influencerProgram ? 'n:register' : (cb.data ?? '');
  let toast: string | undefined;
  let out: BotReply | null = null;
  if (privateOwn && data.startsWith('src:')) {
    const result = await answerPrompt(env, from, data);
    if (result.ok) ({ toast, reply: out } = await sourceRecorded(env, who));
    else out = await sourceRefused(env, who, result.reason);
  } else if (privateOwn) {
    if (data !== 'n:support' && data !== 'n:sreply') await endCompose(env, from);
    out = await customerCallback(env, who, data, cb.message?.date);
  }
  try {
    await telegram(env)('answerCallbackQuery', { callback_query_id: cb.id, ...(toast ? { text: toast } : {}) });
  } catch {
    // best-effort
  }
  if (out) await reply(env, from, out);
}

/**
 * Local mock-transport helpers for demonstrations without the real Telegram (scripts/receipt-demo.mjs): register a
 * synthetic attachment and read the bot's replies. Exist only with TELEGRAM_MODE=mock, ENVIRONMENT=local, a loopback
 * host and the webhook secret; everywhere else the routes answer 404.
 */
function mockAllowed(env: Env, url: string, secretHeader: string | undefined) {
  const host = new URL(url).hostname;
  const secret = env.TELEGRAM_WEBHOOK_SECRET;
  return env.TELEGRAM_MODE === 'mock' && env.ENVIRONMENT === 'local' && (host === '127.0.0.1' || host === 'localhost') && !!secret && timingSafeEqual(secretHeader ?? '', secret);
}

export function mountWebhook(app: Hono<{ Bindings: Env }>) {
  app.post('/telegram/webhook', async (c) => {
    const secret = c.env.TELEGRAM_WEBHOOK_SECRET;
    if (!secret || !timingSafeEqual(c.req.header('x-telegram-bot-api-secret-token') ?? '', secret)) return c.text('forbidden', 403);
    const u = await c.req.json<Update>().catch(() => null);
    if (!u || !Number.isSafeInteger(u.update_id)) return c.text('bad request', 400);
    // Any legitimate Telegram user may reach the bot (founder decision, 2026-12-15: no tester allowlist). An update with
    // no acting user, a bot sender, a malformed id or more than one payload is still refused before dedupe and every
    // database read or write. 200 so Telegram does not retry; no reply.
    if (!actorOf(u)) {
      console.log('telegram update refused: no valid acting user');
      return c.json({ ok: true, refused: true });
    }
    const db = c.env.DB;
    if (await db.prepare('SELECT 1 FROM telegram_updates WHERE update_id = ?').bind(u.update_id).first()) return c.json({ ok: true, duplicate: true });
    await handleUpdate(c.env, u); // throws -> 500 -> Telegram retries; handlers are idempotent
    await db.prepare('INSERT OR IGNORE INTO telegram_updates (update_id, received_at) VALUES (?, ?)').bind(u.update_id, new Date().toISOString()).run();
    try {
      c.executionCtx.waitUntil(runOutbox(c.env, 'request'));
    } catch {
      // no ExecutionContext in unit tests; cron drains the outbox
    }
    return c.json({ ok: true });
  });

  app.put('/telegram/mock/files/:fileId', async (c) => {
    if (!mockAllowed(c.env, c.req.url, c.req.header('x-telegram-bot-api-secret-token'))) return c.json({ error: 'not_found' }, 404);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.byteLength || bytes.byteLength > 12 * 1024 * 1024) return c.json({ error: 'bad_size' }, 400);
    mockTelegram.files.set(c.req.param('fileId'), bytes);
    return c.json({ ok: true, bytes: bytes.byteLength });
  });
  app.get('/telegram/mock/calls', (c) => {
    if (!mockAllowed(c.env, c.req.url, c.req.header('x-telegram-bot-api-secret-token'))) return c.json({ error: 'not_found' }, 404);
    const since = Number(c.req.query('since') ?? 0) || 0;
    return c.json({ total: mockTelegram.calls.length, calls: mockTelegram.calls.slice(since) });
  });
}

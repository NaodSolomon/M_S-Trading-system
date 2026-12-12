// Telegram webhook: secret-authenticated, update_id-deduplicated. The bot never solicits payment.
import type { Hono } from 'hono';
import { audit, timingSafeEqual, type Env } from '../core.ts';
import { commands, isAdmin } from '../admin/index.ts';
import { handleJoinRequest, type JoinRequest } from '../access/index.ts';
import { telegram } from './client.ts';
import { ATTACHMENT_REPLY, CUSTOMER_HELP, customerCommands, plainText, sourceRecorded, type BotReply } from './customer.ts';
import { answerPrompt } from '../attribution/index.ts';
import { dashboardLoginCommand } from '../dashboard/auth.ts';
import { processOutbox } from '../jobs/outbox.ts';

interface Update {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: string }; from?: { id: number; is_bot?: boolean; first_name?: string; last_name?: string }; forward_origin?: unknown; forward_date?: number; photo?: unknown; document?: unknown };
  callback_query?: { id: string; from: { id: number; is_bot?: boolean }; data?: string; message?: { chat: { id: number; type: string } } };
  chat_join_request?: JoinRequest;
}

async function reply(env: Env, chatId: string, r: BotReply) {
  const { text, reply_markup } = typeof r === 'string' ? { text: r, reply_markup: undefined } : r;
  try {
    await telegram(env)('sendMessage', { chat_id: chatId, text: text.slice(0, 4000), link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}) });
  } catch {
    // Replies are best-effort; state changes were already committed and audited.
  }
}

export async function handleUpdate(env: Env, u: Update) {
  if (u.chat_join_request) return void (await handleJoinRequest(env, u.chat_join_request));
  if (u.callback_query) return handleCallback(env, u.callback_query);
  const m = u.message;
  // Groups and channels are ignored entirely: no replies, so nothing is disclosed outside private chats.
  if (!m || m.chat.type !== 'private' || !m.from || m.from.is_bot) return;
  const from = String(m.from.id);
  // A forwarded command was written by someone else: never execute it, even for an admin.
  if (m.forward_origin !== undefined || m.forward_date !== undefined) return reply(env, from, 'Forwarded messages are not processed. Type the command yourself. Send /help for the list.');
  // Receipts sent as photos or files are never downloaded (no getFile call): the reference is typed (WO-057).
  if (m.photo !== undefined || m.document !== undefined) return reply(env, from, ATTACHMENT_REPLY);
  const who = { id: from, name: [m.from.first_name, m.from.last_name].filter(Boolean).join(' ').slice(0, 128) || null };
  if (!m.text?.startsWith('/')) return reply(env, from, await plainText(env, who, m.text ?? ''));
  const [rawCmd = '', ...args] = m.text.trim().split(/\s+/);
  const cmd = rawCmd.slice(1).split('@')[0]!.toLowerCase();
  const admin = isAdmin(env, from);

  if (cmd === 'help' && admin) return reply(env, from, `${await commands.help!(env, `admin:${from}`, [])}\n\nCustomer commands:\n${CUSTOMER_HELP}`);
  if (cmd === 'dashboard') return reply(env, from, await dashboardLoginCommand(env, from));
  const customer = Object.hasOwn(customerCommands, cmd) ? customerCommands[cmd] : undefined;
  if (customer) return reply(env, from, await customer(env, who, args));

  const handler = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!handler || !admin) {
    if (handler) await audit(env.DB, `tg:${from}`, 'admin_denied', cmd);
    return reply(env, from, `Unknown command.\n${CUSTOMER_HELP}`);
  }
  await reply(env, from, await handler(env, `admin:${from}`, args));
}

const NOT_ACTIVE = 'This button is not active. Send /start.';
const ANSWERS: Record<string, string> = {
  invalid: NOT_ACTIVE,
  expired_or_used: 'This question expired or was already answered. Send /start to see it again.',
  already_recorded: 'Your answer was already recorded and cannot be changed here. Use /support if it is wrong.',
  enrolled: 'You are already registered; your source cannot be changed here. Use /support if it is wrong.',
  no_campaign: 'No masterclass is open for registration right now.',
};

/**
 * Only questionnaire buttons are actionable, and only in the presser's own private chat. Callback data is
 * untrusted: it is matched against a strict pattern and a single-use nonce bound to the presser.
 */
async function handleCallback(env: Env, cb: NonNullable<Update['callback_query']>) {
  const from = String(cb.from.id);
  const privateOwn = cb.message?.chat.type === 'private' && String(cb.message.chat.id) === from && !cb.from.is_bot;
  const result = privateOwn && cb.data ? await answerPrompt(env, from, cb.data) : ({ ok: false, reason: 'invalid' } as const);
  try {
    await telegram(env)('answerCallbackQuery', { callback_query_id: cb.id, text: result.ok ? 'Thank you, recorded.' : ANSWERS[result.reason] });
  } catch {
    // best-effort
  }
  if (!privateOwn) return;
  if (!result.ok) {
    if (result.reason !== 'invalid') await reply(env, from, ANSWERS[result.reason]!);
    return;
  }
  await reply(env, from, await sourceRecorded(env, from));
}

export function mountWebhook(app: Hono<{ Bindings: Env }>) {
  app.post('/telegram/webhook', async (c) => {
    const secret = c.env.TELEGRAM_WEBHOOK_SECRET;
    if (!secret || !timingSafeEqual(c.req.header('x-telegram-bot-api-secret-token') ?? '', secret)) return c.text('forbidden', 403);
    const u = await c.req.json<Update>().catch(() => null);
    if (!u || !Number.isSafeInteger(u.update_id)) return c.text('bad request', 400);
    const db = c.env.DB;
    if (await db.prepare('SELECT 1 FROM telegram_updates WHERE update_id = ?').bind(u.update_id).first()) return c.json({ ok: true, duplicate: true });
    await handleUpdate(c.env, u); // throws -> 500 -> Telegram retries; handlers are idempotent
    await db.prepare('INSERT OR IGNORE INTO telegram_updates (update_id, received_at) VALUES (?, ?)').bind(u.update_id, new Date().toISOString()).run();
    try {
      c.executionCtx.waitUntil(processOutbox(c.env));
    } catch {
      // no ExecutionContext in unit tests; cron drains the outbox
    }
    return c.json({ ok: true });
  });
}

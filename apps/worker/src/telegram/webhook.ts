// Telegram webhook: secret-authenticated, update_id-deduplicated. The bot never solicits payment.
import type { Hono } from 'hono';
import { audit, timingSafeEqual, type Env } from '../core.ts';
import { commands, isAdmin } from '../admin/index.ts';
import { handleJoinRequest, type JoinRequest } from '../access/index.ts';
import { sendMessage, telegram } from './client.ts';
import { CUSTOMER_HELP, customerCommands } from './customer.ts';
import { processOutbox } from '../jobs/outbox.ts';

interface Update {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: string }; from?: { id: number; is_bot?: boolean }; forward_origin?: unknown; forward_date?: number };
  callback_query?: { id: string; from: { id: number } };
  chat_join_request?: JoinRequest;
}

async function reply(env: Env, chatId: string, text: string) {
  try {
    await sendMessage(env, chatId, text.slice(0, 4000));
  } catch {
    // Replies are best-effort; state changes were already committed and audited.
  }
}

export async function handleUpdate(env: Env, u: Update) {
  if (u.chat_join_request) return void (await handleJoinRequest(env, u.chat_join_request));
  if (u.callback_query) {
    // The bot issues no inline buttons, so callback data is never trusted or acted on; just stop the spinner.
    try {
      await telegram(env)('answerCallbackQuery', { callback_query_id: u.callback_query.id, text: 'This button is not active. Send /help.' });
    } catch {
      // best-effort
    }
    return;
  }
  const m = u.message;
  // Groups and channels are ignored entirely: no replies, so nothing is disclosed outside private chats.
  if (!m || m.chat.type !== 'private' || !m.from || m.from.is_bot) return;
  const from = String(m.from.id);
  // A forwarded command was written by someone else: never execute it, even for an admin.
  if (m.forward_origin !== undefined || m.forward_date !== undefined) return reply(env, from, 'Forwarded messages are not processed. Type the command yourself. Send /help for the list.');
  if (!m.text?.startsWith('/')) return reply(env, from, 'I only understand commands. Send /help to see them.');
  const [rawCmd = '', ...args] = m.text.trim().split(/\s+/);
  const cmd = rawCmd.slice(1).split('@')[0]!.toLowerCase();
  const admin = isAdmin(env, from);

  if (cmd === 'help' && admin) return reply(env, from, `${await commands.help!(env, `admin:${from}`, [])}\n\nCustomer commands:\n${CUSTOMER_HELP}`);
  const customer = Object.hasOwn(customerCommands, cmd) ? customerCommands[cmd] : undefined;
  if (customer) return reply(env, from, await customer(env, from, args));

  const handler = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!handler || !admin) {
    if (handler) await audit(env.DB, `tg:${from}`, 'admin_denied', cmd);
    return reply(env, from, `Unknown command.\n${CUSTOMER_HELP}`);
  }
  await reply(env, from, await handler(env, `admin:${from}`, args));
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

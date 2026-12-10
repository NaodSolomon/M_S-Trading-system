// Telegram webhook: secret-authenticated, update_id-deduplicated. The bot never solicits payment.
import type { Hono } from 'hono';
import { audit, timingSafeEqual, type Env } from '../core.ts';
import { commands, isAdmin } from '../admin/index.ts';
import { handleJoinRequest, reissueInvite, type JoinRequest } from '../access/index.ts';
import { sendMessage } from './client.ts';
import { processOutbox } from '../jobs/outbox.ts';

const PUBLIC_HELP =
  'This bot manages access to the masterclass chat for participants who enrolled on the official enrollment page. It does not take payments.\n/link: get a new personal join link if yours expired.';

interface Update {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: string }; from?: { id: number } };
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
  const m = u.message;
  if (!m?.text?.startsWith('/') || m.chat.type !== 'private' || !m.from) return;
  const from = String(m.from.id);
  const [rawCmd = '', ...args] = m.text.trim().split(/\s+/);
  const cmd = rawCmd.slice(1).split('@')[0]!.toLowerCase();

  if (cmd === 'start' || (cmd === 'help' && !isAdmin(env, from))) return reply(env, from, PUBLIC_HELP);
  if (cmd === 'link') return reply(env, from, await reissueInvite(env, from));

  const handler = Object.hasOwn(commands, cmd) ? commands[cmd] : undefined;
  if (!handler || !isAdmin(env, from)) {
    if (handler) await audit(env.DB, `tg:${from}`, 'admin_denied', cmd);
    return reply(env, from, 'Unknown command. ' + PUBLIC_HELP);
  }
  const actor = `admin:${from}`;
  await reply(env, from, await handler(env, actor, args));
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

// Customer support tickets (007C WO-220..225), off unless SUPPORT_TICKETS_ENABLED=true. A customer presses Contact
// Support and their next text message goes to staff (never read as a transaction reference); staff answer from the
// dashboard and the outbox delivers the answer ('support_reply'). Internal notes are never delivered. Nothing here
// touches enrollments, claims or credits.
import { config, nowIso, overLimit, randomId, rateEventStmt, clock, type Env } from '../core.ts';
import { telegram } from '../telegram/client.ts';
import { isLang, label, t, type Lang } from '../telegram/messages.ts';

const COMPOSE_MS = 15 * 60_000; // a forgotten Contact Support press must not swallow a later reference
const CUSTOMER_LIMIT = 10; // support messages per customer per hour
export const SUPPORT_BODY_MAX = 3500;
export type Stage = 'registration' | 'payment' | 'enrolled';

export const supportEnabled = (env: Env) => config(env).supportTickets;

export async function openCompose(db: D1Database, tgId: string) {
  await db
    .prepare('INSERT INTO support_compose (telegram_user_id, expires_at) VALUES (?, ?) ON CONFLICT (telegram_user_id) DO UPDATE SET expires_at = excluded.expires_at')
    .bind(tgId, new Date(clock.now() + COMPOSE_MS).toISOString())
    .run();
}

/** Any other button, command or attachment ends the compose state. */
export async function endCompose(env: Env, tgId: string) {
  if (supportEnabled(env)) await env.DB.prepare('DELETE FROM support_compose WHERE telegram_user_id = ?').bind(tgId).run();
}

/** True when the customer's text is their support message (the compose state is used up either way). */
export async function takeCompose(env: Env, tgId: string) {
  if (!supportEnabled(env)) return false;
  const row = await env.DB.prepare('SELECT expires_at FROM support_compose WHERE telegram_user_id = ?').bind(tgId).first<{ expires_at: string }>();
  if (!row) return false;
  await env.DB.prepare('DELETE FROM support_compose WHERE telegram_user_id = ?').bind(tgId).run();
  return row.expires_at > nowIso();
}

/** Adds the message to the customer's unresolved ticket, opening one if needed. */
export async function customerMessage(env: Env, tgId: string, participantId: string | null, lang: Lang, stage: Stage, text: string): Promise<'sent' | 'limited'> {
  const db = env.DB;
  if (await overLimit(db, 'support_msg', tgId, CUSTOMER_LIMIT, 3600_000)) return 'limited';
  const now = nowIso();
  // The partial unique index allows one unresolved ticket per customer, so a race opens one, not two.
  await db
    .prepare('INSERT OR IGNORE INTO support_tickets (id, telegram_user_id, participant_id, language, stage, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(randomId('st_'), tgId, participantId, lang, stage, now, now)
    .run();
  const ticket = (await db.prepare(`SELECT id FROM support_tickets WHERE telegram_user_id = ? AND status <> 'resolved'`).bind(tgId).first<{ id: string }>())!;
  await db.batch([
    // shortcut: longer messages are cut at 3500 characters (Telegram allows 4096), raise the column check if staff need more.
    db.prepare(`INSERT INTO support_messages (id, ticket_id, author_kind, author_id, body, created_at) VALUES (?, ?, 'customer', ?, ?, ?)`).bind(randomId('sm_'), ticket.id, tgId, text.slice(0, SUPPORT_BODY_MAX), now),
    db.prepare(`UPDATE support_tickets SET status = 'open', unread_staff = unread_staff + 1, language = ?, stage = ?, updated_at = ?, last_customer_at = ? WHERE id = ?`).bind(lang, stage, now, now, ticket.id),
    rateEventStmt(db, 'support_msg', tgId),
  ]);
  return 'sent';
}

/** Outbox handler: sends one staff reply to the ticket's customer, in their current language. */
export async function deliverStaffReply(env: Env, p: { messageId?: string }) {
  const m = await env.DB.prepare(
    `SELECT m.author_kind, m.body, t.telegram_user_id AS tg, coalesce(p.language, t.language) AS lang
     FROM support_messages m JOIN support_tickets t ON t.id = m.ticket_id LEFT JOIN participants p ON p.telegram_user_id = t.telegram_user_id WHERE m.id = ?`,
  )
    .bind(p.messageId ?? '')
    .first<{ author_kind: string; body: string; tg: string; lang: string | null }>();
  if (!m || m.author_kind !== 'staff') return 'skipped'; // internal notes (and unknown ids) are never sent
  const lang: Lang = isLang(m.lang) ? m.lang : 'en';
  await telegram(env)('sendMessage', {
    chat_id: m.tg,
    text: t(lang, 'support_reply', { reply: m.body }),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: label(lang, 'support_reply'), callback_data: 'n:sreply' }]] },
  });
}

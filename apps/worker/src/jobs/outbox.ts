// Durable side effects (Telegram calls) with bounded retries. At-least-once, not exactly-once:
// reports whose send outcome is unknown are marked 'ambiguous' and only re-sent by an admin.
import { alertAdmins, clock, config, nowIso, outboxStmt, type Env } from '../core.ts';
import { issueInvite } from '../access/index.ts';
import { sendMessage, telegram, TelegramApiError, TelegramDisabledError } from '../telegram/client.ts';
import { renderNotice, sendReply } from '../telegram/customer.ts';
import { deliverStaffReply } from '../support/index.ts';
import { sendPaymentReport } from '../reports/daily.ts';

const MAX_ATTEMPTS = 5;
const LEASE_MS = 5 * 60_000;

const handlers: Record<string, (env: Env, p: Record<string, string>) => Promise<unknown>> = {
  issue_invite: (env, p) => issueInvite(env, p.entitlementId!),
  revoke_link: (env, p) => telegram(env)('revokeChatInviteLink', { chat_id: config(env).chatId, invite_link: p.inviteLink }),
  notify: (env, p) => sendMessage(env, p.chatId!, p.text!),
  // Customer messages are rendered here, at delivery, in the customer's current language (WO-066).
  customer: (env, p) => sendNotice(env, p),
  flow_notice: (env, p) => sendNotice(env, p),
  // Retired 6-hour affiliate reports (WO-048/061): a leftover row is marked 'skipped' and never sent; the row stays as history.
  report: async () => 'skipped',
  // 007C WO-224: staff answers from the dashboard. Notes are skipped by the handler; an unknown outcome is not re-sent.
  support_reply: (env, p) => deliverStaffReply(env, p),
  // 016A temporary demonstration mode: the influencer report for one confirmed payment (retries reuse the provider idempotency key).
  influencer_report: (env, p) => sendPaymentReport(env, p.allocationId!),
  document: (env, p) => telegram(env)('sendDocument', { chat_id: p.chatId, document: p.document, filename: p.filename, caption: p.caption }),
};

async function sendNotice(env: Env, p: Record<string, string>) {
  const r = await renderNotice(env, p.chatId!, p);
  if (!r) return 'skipped'; // the customer moved on (cancelled, new receipt): nothing stale is sent
  await sendReply(env, p.chatId!, r);
}

interface OutboxRow {
  id: string;
  kind: string;
  payload: string;
  attempts: number;
}

export async function processOutbox(env: Env, limit = 25): Promise<{ sent: number; failed: number }> {
  const db = env.DB;
  const due = await db
    .prepare(`SELECT id, kind, payload, attempts FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at LIMIT ?`)
    .bind(nowIso(), limit)
    .all<OutboxRow>();
  let sent = 0;
  let failed = 0;
  for (const item of due.results) {
    // Lease: overlapping runs (cron + waitUntil) must not both handle one row.
    const lease = await db
      .prepare(`UPDATE outbox SET next_attempt_at = ? WHERE id = ? AND status = 'pending' AND next_attempt_at <= ?`)
      .bind(new Date(clock.now() + LEASE_MS).toISOString(), item.id, nowIso())
      .run();
    if (lease.meta.changes !== 1) continue;
    try {
      const handler = handlers[item.kind];
      if (!handler) throw new TelegramApiError(item.kind, 'unknown outbox kind', 0);
      const result = await handler(env, JSON.parse(item.payload));
      await db.prepare(`UPDATE outbox SET status = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?`).bind(result === 'skipped' ? 'skipped' : 'sent', item.id).run();
      sent++;
    } catch (e) {
      if (e instanceof TelegramDisabledError) {
        // nothing can be sent; release the lease and leave the queue intact
        await db.prepare('UPDATE outbox SET next_attempt_at = ? WHERE id = ?').bind(nowIso(), item.id).run();
        break;
      }
      failed++;
      const attempts = item.attempts + 1;
      const definite = e instanceof TelegramApiError;
      // A send that may have reached Telegram is never retried automatically (no duplicate report or staff answer).
      const status = (item.kind === 'report' || item.kind === 'support_reply') && !definite ? 'ambiguous' : attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
      const next = new Date(clock.now() + 2 ** attempts * 60_000).toISOString();
      // EN-35: the link could not be created after every retry; tell the customer once (Get New Invitation retries safely).
      const entitlementId = item.kind === 'issue_invite' && status === 'failed' ? (JSON.parse(item.payload) as { entitlementId?: string }).entitlementId : undefined;
      const owner = entitlementId
        ? await db.prepare('SELECT p.telegram_user_id AS tg FROM entitlements t JOIN participants p ON p.id = t.participant_id WHERE t.id = ?').bind(entitlementId).first<{ tg: string }>()
        : null;
      await db.batch([
        ...(owner ? [outboxStmt(db, 'customer', `invite-unavailable:${entitlementId}`, { chatId: owner.tg, view: 'invite_unavailable' })] : []),
        db.prepare(`UPDATE outbox SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?`).bind(status, attempts, next, String((e as Error).message).slice(0, 200), item.id),
        ...(status !== 'pending' && !['notify', 'customer', 'flow_notice'].includes(item.kind)
          ? alertAdmins(db, env, `outbox:${item.id}`, `Outbox ${item.kind} ${item.id} is ${status}: ${String((e as Error).message).slice(0, 100)}. /retry ${item.id} after checking.`)
          : []),
      ]);
    }
  }
  return { sent, failed };
}

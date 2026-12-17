// Durable side effects (Telegram calls) with bounded retries. At-least-once, not exactly-once:
// reports whose send outcome is unknown are marked 'ambiguous' and only re-sent by an admin.
import { alertAdmins, clock, config, nowIso, outboxStmt, type Env } from '../core.ts';import { issueInvite } from '../access/index.ts';
import { retryAfterMs, sendMessage, telegram, telegramPausedUntil, TelegramApiError, TelegramDeadlineError, TelegramDisabledError, TelegramUncertainError, withTelegramDeadline } from '../telegram/client.ts';
import { releaseChat, renderNotice, sendReply, withHoldScope, type BotReply } from '../telegram/customer.ts';
import { deliverStaffReply } from '../support/index.ts';
import { EmailAmbiguousError, EmailError, retryDelayMs, sendPaymentReport } from '../reports/daily.ts';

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
  // 029A: an inline bot reply Telegram refused with 429 (nothing of it delivered past part `fromPart`), sent once the pause ends.
  reply: (env, p) => withHoldScope(() => sendReply(env, p.chatId!, (p as unknown as { reply: BotReply }).reply, Number(p.fromPart) || 0)),
};

const sendNotice = (env: Env, p: Record<string, string>) => withHoldScope(() => renderAndSend(env, p));
async function renderAndSend(env: Env, p: Record<string, string>) {
  const r = await renderNotice(env, p.chatId!, p);
  if (!r) return 'skipped'; // the customer moved on (cancelled, new receipt, verified meanwhile): nothing stale is sent
  try {
    if (r !== '') await sendReply(env, p.chatId!, r);
  } finally {
    await releaseChat(env.DB, p.chatId!); // a receipt claim made while rendering held the chat (telegram/customer.ts submitFromFlow)
  }
  return r === '' ? 'skipped' : undefined;
}

const INVITE_WAIT_MS = 3_000;

interface OutboxRow {
  id: string;
  kind: string;
  payload: string;
  attempts: number;
  chat_id: string | null;
}

/**
 * 028B: wall-time budget per run. A request-triggered run lives in waitUntil (Cloudflare: 30 s after the response), so it stops
 * starting items at 20 s; the cron run (every minute) at 45 s. Items not started stay pending and untouched for the next run.
 */
export const OUTBOX_BUDGET_MS = { request: 20_000, scheduled: 45_000 } as const;
/** No item starts with less than this left (an item normally takes well under a second). */
const ITEM_RESERVE_MS = 5_000;
/** A 429 without a usable retry_after: this item waits 5 s (no shared pause: its length is unknown). */
const DEFAULT_429_MS = 5_000;
export { TELEGRAM_PAUSE_KEY } from '../telegram/client.ts';

/** The entry point for callers: the configured batch size and time budget for a request-triggered or cron run. */
export const runOutbox = (env: Env, trigger: 'request' | 'scheduled') =>
  processOutbox(env, { limit: trigger === 'request' ? config(env).outboxRequestBatch : config(env).outboxScheduledBatch, budgetMs: OUTBOX_BUDGET_MS[trigger] });

export interface OutboxRun {
  sent: number;
  failed: number;
  /** 028B: why the run ended early, if it did (the remaining items stay pending). */
  stopped?: 'budget' | 'rate_limited';
}

export async function processOutbox(env: Env, opts: { limit?: number; budgetMs?: number } = {}): Promise<OutboxRun> {
  const { limit = 25, budgetMs = OUTBOX_BUDGET_MS.request } = opts;
  const db = env.DB;
  const started = clock.now();
  const due = await db
    .prepare(`SELECT id, kind, payload, attempts, chat_id FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at, rowid LIMIT ?`)
    .bind(nowIso(), limit)
    .all<OutboxRow>();
  let sent = 0;
  let failed = 0;
  let stopped: OutboxRun['stopped'];
  // 029A: the shared pause (telegram/client.ts), read once here (cached, at most one D1 read per second); the client re-checks per call.
  let pausedUntil = due.results.length ? await telegramPausedUntil(db) : 0;
  for (const item of due.results) {
    if (clock.now() - started > budgetMs - ITEM_RESERVE_MS) {
      stopped = 'budget';
      break;
    }
    // Email (Gmail) items do not use Telegram and are not paused by a Telegram 429.
    if (item.kind !== 'influencer_report' && pausedUntil > clock.now()) {
      stopped = 'rate_limited';
      continue;
    }
    // Lease: overlapping runs (cron + waitUntil) must not both handle one row.
    // sending_until (022, MC-TELEGRAM-RACE-001) marks the row as in flight for its chat until it finishes.
    // 029A: per-chat order. A row is taken only when no earlier due row of its chat is still pending and nothing of that chat is in
    // flight (another run's item, or an inline reply's hold). Other chats are not affected. Rows that ended (sent, skipped, failed,
    // ambiguous) never block; a row waiting for a retry after a failure does not hold the chat (it re-checks its relevance when it
    // is sent, telegram/customer.ts renderNotice); a lost run's lease lapses after 5 minutes.
    const nowStr = nowIso();
    const lease = await db
      .prepare(
        `UPDATE outbox SET next_attempt_at = ?, sending_until = ? WHERE id = ? AND status = 'pending' AND next_attempt_at <= ?
           AND (chat_id IS NULL OR NOT EXISTS (SELECT 1 FROM outbox o WHERE o.chat_id = outbox.chat_id AND o.id <> outbox.id
             AND ((o.status = 'pending' AND o.next_attempt_at <= ? AND (o.created_at < outbox.created_at OR (o.created_at = outbox.created_at AND o.rowid < outbox.rowid))) OR o.sending_until > ?)))`,
      )
      .bind(new Date(clock.now() + LEASE_MS).toISOString(), new Date(clock.now() + LEASE_MS).toISOString(), item.id, nowStr, nowStr, nowStr)
      .run();
    if (lease.meta.changes !== 1) continue;
    // An invitation never overtakes a message to the same customer that is already being sent (a pending "being verified" notice
    // or the bot's inline answer): it waits a few seconds, without counting an attempt. A pending notice that has not started yet
    // re-checks its claim when it is sent and is skipped once the payment is verified (telegram/customer.ts renderNotice).
    if (item.kind === 'issue_invite' && item.chat_id && (await db.prepare(`SELECT 1 FROM outbox WHERE chat_id = ? AND id <> ? AND sending_until > ?`).bind(item.chat_id, item.id, nowIso()).first())) {
      await db.prepare('UPDATE outbox SET next_attempt_at = ?, sending_until = NULL WHERE id = ?').bind(new Date(clock.now() + INVITE_WAIT_MS).toISOString(), item.id).run();
      continue;
    }
    try {
      const handler = handlers[item.kind];
      if (!handler) throw new TelegramApiError(item.kind, 'unknown outbox kind', 0);
      // 029A: no Telegram request outlives this run's budget (telegram/client.ts).
      const result = await withTelegramDeadline(started + budgetMs, () => handler(env, JSON.parse(item.payload)));
      await db.prepare(`UPDATE outbox SET status = ?, attempts = attempts + 1, last_error = NULL, sending_until = NULL WHERE id = ?`).bind(result === 'skipped' ? 'skipped' : 'sent', item.id).run();
      sent++;
    } catch (e) {
      if (e instanceof TelegramDisabledError) {
        // nothing can be sent (Telegram off, or 029A: this run is out of time); release the lease and leave the queue intact
        await db.prepare('UPDATE outbox SET next_attempt_at = ?, sending_until = NULL WHERE id = ?').bind(nowIso(), item.id).run();
        if (e instanceof TelegramDeadlineError) stopped = 'budget';
        break;
      }
      if (e instanceof TelegramApiError && e.code === 429) {
        // Telegram refused the call (nothing was delivered): the item waits the full Retry-After (029A: no upper cap) without
        // spending an attempt. The client already extended the shared pause, so every other run stops too. Never an uncertain re-send.
        const until = clock.now() + (retryAfterMs(e.retryAfter) ?? DEFAULT_429_MS);
        await db.prepare('UPDATE outbox SET next_attempt_at = ?, sending_until = NULL, last_error = ? WHERE id = ?').bind(new Date(until).toISOString(), String(e.message).slice(0, 200), item.id).run();
        pausedUntil = Math.max(pausedUntil, until);
        stopped = 'rate_limited';
        continue;
      }
      failed++;
      const attempts = item.attempts + 1;
      const definite = e instanceof TelegramApiError;
      // A send that may have reached Telegram is never retried automatically (no duplicate report or staff answer).
      // MC-EMAIL-GMAIL-001: the same for an email whose provider may have accepted it; a permanent email error
      // (e.g. reauthorization_required) fails at once and alerts, a 429/5xx retries no sooner than Retry-After.
      // 029A: an invitation message whose delivery is unknown is not re-sent either (the customer recovers the same link with /access).
      const ambiguous =
        e instanceof EmailAmbiguousError ||
        ((item.kind === 'report' || item.kind === 'support_reply') && !definite) ||
        (item.kind === 'issue_invite' && e instanceof TelegramUncertainError && e.method === 'sendMessage');
      const status = ambiguous ? 'ambiguous' : (e instanceof EmailError && e.permanent) || attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
      const next = new Date(clock.now() + retryDelayMs(attempts, e)).toISOString();
      // EN-35: the link could not be created after every retry; tell the customer once (Get New Invitation retries safely).
      const entitlementId = item.kind === 'issue_invite' && status === 'failed' ? (JSON.parse(item.payload) as { entitlementId?: string }).entitlementId : undefined;
      const owner = entitlementId
        ? await db.prepare('SELECT p.telegram_user_id AS tg FROM entitlements t JOIN participants p ON p.id = t.participant_id WHERE t.id = ?').bind(entitlementId).first<{ tg: string }>()
        : null;
      await db.batch([
        ...(owner ? [outboxStmt(db, 'customer', `invite-unavailable:${entitlementId}`, { chatId: owner.tg, view: 'invite_unavailable' })] : []),
        db.prepare(`UPDATE outbox SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, sending_until = NULL WHERE id = ?`).bind(status, attempts, next, String((e as Error).message).slice(0, 200), item.id),
        ...(status !== 'pending' && !['notify', 'customer', 'flow_notice'].includes(item.kind)
          ? alertAdmins(db, env, `outbox:${item.id}`, `Outbox ${item.kind} ${item.id} is ${status}: ${String((e as Error).message).slice(0, 100)}. /retry ${item.id} after checking.`)
          : []),
      ]);
    }
  }
  return { sent, failed, ...(stopped ? { stopped } : {}) };
}

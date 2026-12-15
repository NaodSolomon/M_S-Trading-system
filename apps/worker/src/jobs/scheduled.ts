import { clock, type Env } from '../core.ts';
import { processOutbox } from './outbox.ts';
import { deliverDailyReports, generateDailyReports } from '../reports/daily.ts';
import { tryMatchClaim } from '../payments/index.ts';
import { sweepReceiptJobs } from '../receipts/index.ts';

export async function runScheduled(env: Env, _cron: string) {
  // Every tick: idempotent, so a missed 00:05 EAT run is caught up by the next 5-minute tick.
  // The former 6-hour Telegram affiliate reports are no longer sent (WO-048); /report keeps an on-demand preview.
  await generateDailyReports(env);
  const dayAgo = new Date(clock.now() - 86400_000).toISOString();
  // Retention: replay-protection rows are only needed for their freshness window.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_nonces WHERE created_at < ?').bind(dayAgo),
    env.DB.prepare('DELETE FROM auth_replays WHERE created_at < ?').bind(dayAgo),
    // MC-SMS-FASTTRACK-002: unverified SMS candidates expire; only the text of an allocated (verified) payment is kept.
    env.DB.prepare('DELETE FROM sms_candidates WHERE purge_after < ? AND (credit_id IS NULL OR credit_id NOT IN (SELECT credit_id FROM allocations))').bind(new Date(clock.now()).toISOString()),
  ]);
  // Safety net: re-match pending claims whose credit exists (an earlier match attempt may have died midway).
  const stuck = await env.DB.prepare(
    `SELECT p.id FROM payment_claims p JOIN incoming_credits c ON c.provider = p.provider AND c.reference_norm = p.reference_norm
     WHERE p.status = 'pending' AND c.status = 'available' LIMIT 50`,
  ).all<{ id: string }>();
  for (const s of stuck.results) await tryMatchClaim(env, s.id);
  await sweepReceiptJobs(env); // receipt jobs nobody picked up -> N12; rows older than 7 days deleted
  await processOutbox(env);
  await deliverDailyReports(env);
}

import { clock, config, type Env } from '../core.ts';
import { processOutbox } from './outbox.ts';
import { deliverDailyReports, generateDailyReports } from '../reports/daily.ts';
import { expireClaimAttempts, tryMatchClaim } from '../payments/index.ts';
import { recognizeCandidates } from '../merchant/candidates.ts';
import { requeueEnrichment } from '../merchant/index.ts';
import { sweepReceiptJobs } from '../receipts/index.ts';
import { alertAgedCases } from '../payments/manual.ts';

/**
 * An unused merchant SMS that an open manual CBE case may still need: one a reviewer reserved for it (kept while the case is open),
 * or an unreserved CBE SMS of its amount inside its payment window (kept at most 30 days past purge_after). Binds: amount-keep cutoff.
 */
const keptForManual = (windowHours: number) => `(credit_id IS NULL AND ((reserved_for IS NOT NULL AND reserved_for IN (SELECT id FROM payment_claims WHERE status IN ('pending', 'review')))
  OR (provider = 'cbe' AND verification_status = 'pending' AND purge_after >= ? AND EXISTS (SELECT 1 FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id
    WHERE p.route = 'manual' AND p.status IN ('pending', 'review') AND p.amount_minor = sms_candidates.amount_minor
      AND sms_candidates.occurred_at >= strftime('%Y-%m-%dT%H:%M:%fZ', e.created_at, '-1 hour')
      AND sms_candidates.occurred_at <= strftime('%Y-%m-%dT%H:%M:%fZ', e.created_at, '+${Math.trunc(windowHours) + 1} hours')))))`;
const AMOUNT_KEEP_DAYS = 30;

export async function runScheduled(env: Env, _cron: string) {
  // MC-FINAL-OCR-011B: the customer attempt deadline (120 s) and automatic Telebirr credit recognition are enforced every tick (every minute).
  await recognizeCandidates(env);
  await requeueEnrichment(env); // retained CBE SMS whose official receipt was never queued
  await expireClaimAttempts(env); // never a manual CBE case (route='manual' has no deadline)
  await alertAgedCases(env); // 022: one internal alert per manual case past 5 minutes; nothing is decided by time
  // Every tick: idempotent, so a missed 00:05 EAT run is caught up by the next tick.
  // The former 6-hour Telegram affiliate reports are no longer sent (WO-048); /report keeps an on-demand preview.
  await generateDailyReports(env);
  const dayAgo = new Date(clock.now() - 86400_000).toISOString();
  const kept = keptForManual(config(env).windowHours);
  const amountCutoff = new Date(clock.now() - AMOUNT_KEEP_DAYS * 86400_000).toISOString();
  // Retention: replay-protection rows are only needed for their freshness window.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_nonces WHERE created_at < ?').bind(dayAgo),
    env.DB.prepare('DELETE FROM auth_replays WHERE created_at < ?').bind(dayAgo),
    // MC-CBE-ENRICHMENT-008: a rejected SMS keeps its merchant transaction ineligible after the SMS row is purged, and
    // payer/recipient names are cleared at the SMS retention deadline unless the payment is allocated. Before the purge below.
    env.DB.prepare(`UPDATE merchant_transactions SET verification_status = 'rejected', updated_at = ? WHERE verification_status <> 'rejected' AND sms_candidate_id IN (SELECT id FROM sms_candidates WHERE verification_status = 'rejected')`).bind(new Date(clock.now()).toISOString()),
    env.DB.prepare(
      `UPDATE merchant_transactions SET payer_name = NULL, recipient_name = NULL WHERE purge_after < ? AND (payer_name IS NOT NULL OR recipient_name IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM incoming_credits k JOIN allocations a ON a.credit_id = k.id WHERE k.provider = merchant_transactions.provider AND k.reference_norm = merchant_transactions.reference_norm)`,
    ).bind(new Date(clock.now()).toISOString()),
    // MC-SMS-FASTTRACK-002: unverified SMS candidates expire; only the text of an allocated (verified) payment is kept.
    // 022/023: an open manual CBE case keeps its possible evidence (keptForManual). Raw text is kept at most 7 days past purge_after;
    // after that only the captured provenance (device, sender, time, amount, account, reference) stays. Then the normal purge applies.
    env.DB.prepare(`UPDATE sms_candidates SET body = NULL WHERE body IS NOT NULL AND purge_after < ? AND ${kept}`).bind(new Date(clock.now() - 7 * 86400_000).toISOString(), amountCutoff),
    env.DB.prepare(`DELETE FROM sms_candidates WHERE purge_after < ? AND (credit_id IS NULL OR credit_id NOT IN (SELECT credit_id FROM allocations)) AND NOT ${kept}`).bind(
      new Date(clock.now()).toISOString(),
      amountCutoff,
    ),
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

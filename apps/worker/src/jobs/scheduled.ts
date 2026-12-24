import { clock, rawSmsCutoff, SMS_ARRIVAL, type Env } from '../core.ts';
import { checkCbeAutomatic } from '../payments/cbe-mode.ts';
import { runOutbox } from './outbox.ts';
import { deliverDailyReports, generateDailyReports } from '../reports/daily.ts';
import { expireClaimAttempts, tryMatchClaim } from '../payments/index.ts';
import { recognizeCandidates } from '../merchant/candidates.ts';
import { requeueEnrichment } from '../merchant/index.ts';
import { sweepReceiptJobs } from '../receipts/index.ts';
import { alertAgedCases } from '../payments/manual.ts';

/** An unused merchant SMS a reviewer reserved for an open manual CBE case: its captured facts (never its text) stay until the case closes. */
const RESERVED_FOR_OPEN_CASE = `(credit_id IS NULL AND reserved_for IS NOT NULL AND reserved_for IN (SELECT id FROM payment_claims WHERE status IN ('pending', 'review')))`;

export async function runScheduled(env: Env, _cron: string) {
  // MC-FINAL-OCR-011B: the customer attempt deadline (120 s) and automatic Telebirr credit recognition are enforced every tick (every minute).
  await recognizeCandidates(env);
  await requeueEnrichment(env); // retained CBE SMS whose official receipt was never queued
  await expireClaimAttempts(env); // never a manual CBE case (route='manual' has no deadline)
  await alertAgedCases(env);
  await checkCbeAutomatic(env); // 033F: a processor silent for 3 minutes while Automatic CBE is in effect -> manual fallback // 022: one internal alert per manual case past 5 minutes; nothing is decided by time
  // Every tick: idempotent, so a missed 00:05 EAT run is caught up by the next tick.
  // The former 6-hour Telegram affiliate reports are no longer sent (WO-048); /report keeps an on-demand preview.
  await generateDailyReports(env);
  const dayAgo = new Date(clock.now() - 86400_000).toISOString();
  const rawCutoff = rawSmsCutoff();
  // Retention: replay-protection rows are only needed for their freshness window.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_nonces WHERE created_at < ?').bind(dayAgo),
    env.DB.prepare('DELETE FROM auth_replays WHERE created_at < ?').bind(dayAgo),
    // MC-CBE-ENRICHMENT-008: a rejected SMS keeps its merchant transaction ineligible after the SMS row is purged, and
    // payer/recipient names are cleared at the SMS retention deadline unless the payment is allocated. Before the purge below.
    // 039: updated_at stays: it is when a retrieval last ended (cbeReadiness), and rejecting an old SMS is not a new retrieval failure.
    env.DB.prepare(`UPDATE merchant_transactions SET verification_status = 'rejected' WHERE verification_status <> 'rejected' AND sms_candidate_id IN (SELECT id FROM sms_candidates WHERE verification_status = 'rejected')`),
    env.DB.prepare(
      `UPDATE merchant_transactions SET payer_name = NULL, recipient_name = NULL WHERE purge_after < ? AND (payer_name IS NOT NULL OR recipient_name IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM incoming_credits k JOIN allocations a ON a.credit_id = k.id WHERE k.provider = merchant_transactions.provider AND k.reference_norm = merchant_transactions.reference_norm)`,
    ).bind(new Date(clock.now()).toISOString()),
    // 024 founder decision: raw SMS text (with any receipt link in it) ends 30 x 24 h after its first arrival on the phone, whatever
    // happens to claims, reservations, views or retries. Only the text of an allocated payment is kept (existing approved financial
    // policy, MC-SMS-FASTTRACK-002). At the same moment the candidate row is deleted, except the captured facts of an SMS a reviewer
    // reserved for a still-open manual CBE case (until that case closes). Nothing is extended or reset.
    env.DB.prepare(`UPDATE sms_candidates SET body = NULL WHERE body IS NOT NULL AND ${SMS_ARRIVAL()} < ? AND (credit_id IS NULL OR credit_id NOT IN (SELECT credit_id FROM allocations))`).bind(rawCutoff),
    env.DB.prepare(`DELETE FROM sms_candidates WHERE ${SMS_ARRIVAL()} < ? AND (credit_id IS NULL OR credit_id NOT IN (SELECT credit_id FROM allocations)) AND NOT ${RESERVED_FOR_OPEN_CASE}`).bind(rawCutoff),
  ]);
  // Safety net: re-match pending claims whose credit exists (an earlier match attempt may have died midway).
  const stuck = await env.DB.prepare(
    `SELECT p.id FROM payment_claims p JOIN incoming_credits c ON c.provider = p.provider AND c.reference_norm = p.reference_norm
     WHERE p.status = 'pending' AND c.status = 'available' LIMIT 50`,
  ).all<{ id: string }>();
  for (const s of stuck.results) await tryMatchClaim(env, s.id);
  await sweepReceiptJobs(env); // receipt jobs nobody picked up -> N12; rows older than 7 days deleted
  await runOutbox(env, 'scheduled');
  await deliverDailyReports(env);
}

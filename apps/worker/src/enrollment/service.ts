// Canonical enrollment and payment-claim creation used by the Telegram bot (WO-056). The customer website that
// also used it was removed (WO-098); tests reach it through tests/helpers/enrollment-harness.ts.
import { isUnresolvedReference, normalizePayerHint, normalizeReference, type Provider } from '@mc/domain';
import { auditStmt, clock, config, getCampaign, nowIso, randomId, sha256Hex, type Campaign, type Env } from '../core.ts';
import { categoryOfRow, priceOf, type ParticipantRow } from '../attribution/index.ts';
import { tryMatchClaim, verificationAvailable } from '../payments/index.ts';
import { matchAndRecord } from '../payments/sms-match.ts';

const MAX_CLAIMS_PER_ENROLLMENT = 5;

/** Registration is open while the campaign is active and inside its dates. It does not depend on payment collection. */
export const registrationOpen = (camp: Campaign | null) => {
  const now = clock.now();
  return !!camp && camp.status === 'active' && now >= Date.parse(camp.opens_at) && now < Date.parse(camp.closes_at);
};
/** Payment claims additionally need payment collection (PAYMENT_FLOW_ENABLED), which stays a separate, owner-controlled gate. */
export const enrollmentOpen = (env: Env, camp: Campaign | null) => config(env).paymentFlow && registrationOpen(camp);

/** A key nobody holds: enrollments still satisfy the legacy web_key_hash NOT NULL UNIQUE column. */
export const unusedKeyHash = () => sha256Hex(crypto.getRandomValues(new Uint8Array(32)));

/**
 * Creates the participant's enrollment, priced server-side from the recorded first-touch source. Refuses while the
 * source is still pending: a price is never fixed before the questionnaire is answered (WO-053). Idempotent: a
 * second call returns created=false and changes nothing.
 */
export async function createEnrollment(env: Env, camp: Campaign, participant: ParticipantRow, keyHash: string, actor: string) {
  const category = categoryOfRow(participant);
  if (category === 'pending') return { error: 'source_required' as const };
  const enrollmentId = randomId('e_');
  const db = env.DB;
  const ins = await db
    .prepare(
      `INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, web_key_hash, created_at, pricing_basis)
       VALUES (?, ?, ?, ?, ?, 'ETB', ?, ?, ?) ON CONFLICT (campaign_id, participant_id) DO NOTHING`,
    )
    .bind(enrollmentId, camp.id, participant.id, category === 'influencer1_link' ? participant.attribution_affiliate_id : null, priceOf(env, camp, category), keyHash, nowIso(), category)
    .run();
  if (ins.meta.changes === 1) await auditStmt(db, actor, 'enrollment_created', enrollmentId, { pricingBasis: category }).run();
  return { created: ins.meta.changes === 1 };
}

/**
 * MC-LIVE-TESTING-018B, DEMONSTRATION RESET ONLY (the caller checks DEMO_RESET_ON_START, which is never true in production): re-prices an
 * UNPAID enrollment for the category the participant has just chosen. The enrollment keeps its id, so its claim history stays attached
 * and untouched (a decided claim is final and keeps its own amount). Needs migration 0014: the immutability triggers allow this update
 * only while an authorization row exists for this enrollment, the enrollment is pending_payment and no claim is open or approved; the row
 * is written and removed around the update. 'refused' = nothing changed (a claim is being verified, the enrollment is not unpaid, no source,
 * or the database refused).
 */
export async function reselectEnrollment(env: Env, camp: Campaign, participant: ParticipantRow, actor: string): Promise<'changed' | 'refused'> {
  const category = categoryOfRow(participant);
  const db = env.DB;
  const e = await db.prepare(`SELECT id, price_minor, pricing_basis FROM enrollments WHERE participant_id = ? AND campaign_id = ? AND status = 'pending_payment'`).bind(participant.id, camp.id).first<{ id: string; price_minor: number; pricing_basis: string | null }>();
  if (category === 'pending' || !e) return 'refused';
  const key = `enrollment_reselect:${e.id}`;
  const price = priceOf(env, camp, category);
  try {
    const r = await db.batch([
      db.prepare(`INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = '1'`).bind(key),
      db
        .prepare(`UPDATE enrollments SET affiliate_id = ?, price_minor = ?, pricing_basis = ?, created_at = ? WHERE id = ? AND status = 'pending_payment'`)
        .bind(category === 'influencer1_link' ? participant.attribution_affiliate_id : null, price, category, nowIso(), e.id),
      db.prepare('DELETE FROM settings WHERE key = ?').bind(key),
    ]);
    if (r[1]!.meta.changes !== 1) return 'refused';
    await auditStmt(db, actor, 'enrollment_reselected', e.id, { demo: true, from: { basis: e.pricing_basis, priceMinor: e.price_minor }, to: { basis: category, priceMinor: price } }).run();
    return 'changed';
  } catch {
    return 'refused'; // a trigger said no (claim open, not unpaid) or migration 0014 is not applied
  } finally {
    await db.prepare('DELETE FROM settings WHERE key = ?').bind(key).run().catch(() => undefined);
  }
}

/** What the receipt said and what the customer stated (migration 0006). Every value may be null: never filled with the fee. */
export interface ClaimEvidence {
  entryMethod: 'receipt' | 'receipt_partial' | 'manual';
  receiptJobId: string | null;
  receiptAmountMinor: number | null;
  declaredAmountMinor: number | null;
  receiptReference: string | null;
  receiptReceiverSuffix: string | null;
  receiptStatus: string | null;
  editedFields: string | null;
  // Migration 0007: what the receipt itself printed. Evidence only: the claim's provider is the receiving account the
  // customer chose, and the payer suffix is never copied into payer_hint (possession of a receipt is not ownership).
  receiptProvider?: string | null;
  receiptPayerSuffix?: string | null;
  receiptFlags?: string | null;
}

export type ClaimResult = { claimId: string; outcome: Awaited<ReturnType<typeof tryMatchClaim>> } | { error: 'enrollment_paused' | `enrollment_${string}` | 'invalid_reference' | 'too_many_claims' | 'claim_already_open' | 'verification_unavailable' };

/**
 * Records a payment claim. amount_minor is the order price (the allocation guard needs it); what the receipt said and
 * what the customer stated go into the evidence columns, so the reviewer sees both (AUD-01).
 */
export async function submitClaim(env: Env, e: { id: string; status: string; price_minor: number }, provider: Provider, rawReference: string, rawPayerHint: string | undefined, actor: string, evidence?: ClaimEvidence): Promise<ClaimResult> {
  const db = env.DB;
  if (!config(env).paymentFlow) return { error: 'enrollment_payments_unavailable' };
  if ((await getCampaign(db))?.status !== 'active') return { error: 'enrollment_paused' };
  if (e.status !== 'pending_payment') return { error: `enrollment_${e.status}` };
  // MC-FINAL-OCR-011B: fail closed. With automatic verification off (or shut down) no claim is taken, so nobody waits in a queue nobody works.
  if (!(await verificationAvailable(env, provider))) {
    // MC-CRITICAL-PAYMENT-AUDIT-013: this refusal used to leave no trace (the processor saw HTTP 200, the customer a generic message).
    await auditStmt(db, actor, 'claim_refused', e.id, { reason: 'verification_unavailable', provider }).run();
    return { error: 'verification_unavailable' };
  }
  const ref = normalizeReference(rawReference);
  if (!ref || isUnresolvedReference(ref)) return { error: 'invalid_reference' };
  // MC-PRODUCTION-FINALIZATION-014: attempts are counted per 24 hours (as receipts are). Counting every attempt ever made left a
  // customer whose attempts timed out before the merchant SMS arrived with no way to pay: no one can approve manually any more.
  const since = new Date(clock.now() - 86400_000).toISOString();
  const count = await db.prepare('SELECT count(*) n FROM payment_claims WHERE enrollment_id = ? AND created_at > ?').bind(e.id, since).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_CLAIMS_PER_ENROLLMENT) return { error: 'too_many_claims' };
  const claimId = randomId('c_');
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, payer_hint, created_at,
             entry_method, receipt_job_id, receipt_amount_minor, declared_amount_minor, receipt_reference, receipt_receiver_suffix, receipt_status, edited_fields,
             receipt_provider, receipt_payer_suffix, receipt_flags)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          claimId, e.id, provider, ref, e.price_minor, normalizePayerHint(rawPayerHint), nowIso(),
          evidence?.entryMethod ?? null, evidence?.receiptJobId ?? null, evidence?.receiptAmountMinor ?? null, evidence?.declaredAmountMinor ?? null,
          evidence?.receiptReference ?? null, evidence?.receiptReceiverSuffix ?? null, evidence?.receiptStatus ?? null, evidence?.editedFields ?? null,
          evidence?.receiptProvider ?? null, evidence?.receiptPayerSuffix ?? null, evidence?.receiptFlags ?? null,
        ),
      auditStmt(db, actor, 'claim_submitted', claimId),
    ]);
  } catch {
    return { error: 'claim_already_open' };
  }
  await matchAndRecord(env, claimId); // advisory three-field SMS match (amount, date, payer name): audit and administrator alert only
  return { claimId, outcome: await tryMatchClaim(env, claimId, { notify: false }) }; // the caller answers the customer inline
}

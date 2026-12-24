// Canonical enrollment and payment-claim creation used by the Telegram bot (WO-056). The customer website that
// also used it was removed (WO-098); tests reach it through tests/helpers/enrollment-harness.ts.
import { isUnresolvedReference, normalizePayerHint, normalizeReference, type Provider } from '@mc/domain';
import { auditStmt, clock, config, getCampaign, nowIso, randomId, sha256Hex, type Campaign, type Env } from '../core.ts';
import { priceOf, recordFirstTouch, registrationCategory, type ParticipantRow } from '../attribution/index.ts';
import { manualCbeOn, tryMatchClaim, verificationAvailable } from '../payments/index.ts';
import { matchAndRecord } from '../payments/sms-match.ts';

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
  const category = registrationCategory(env, participant);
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
  if (ins.meta.changes === 1) {
    await auditStmt(db, actor, 'enrollment_created', enrollmentId, { pricingBasis: category }).run();
    await recordUnasked(db, participant);
  }
  return { created: ins.meta.changes === 1 };
}

/** 039D: with the influencer programme off nobody is asked for a source. The reports count the registration under M_S Trading; no method, so no answer is claimed. */
const recordUnasked = async (db: D1Database, p: ParticipantRow) => p.acquisition_source || (await recordFirstTouch(db, p.id, 'client_ads', null));

/**
 * MC-LIVE-TESTING-018B, DEMONSTRATION RESET ONLY (the caller checks DEMO_RESET_ON_START, which is never true in production): re-prices an
 * UNPAID enrollment for the category the participant has just chosen. The enrollment keeps its id, so its claim history stays attached
 * and untouched (a decided claim is final and keeps its own amount). Needs migration 0014: the immutability triggers allow this update
 * only while an authorization row exists for this enrollment, the enrollment is pending_payment and no claim is open or approved; the row
 * is written and removed around the update. 'refused' = nothing changed (a claim is being verified, the enrollment is not unpaid, no source,
 * or the database refused).
 */
export async function reselectEnrollment(env: Env, camp: Campaign, participant: ParticipantRow, actor: string): Promise<'changed' | 'refused'> {
  const category = registrationCategory(env, participant);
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
    await recordUnasked(db, participant);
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

export type ClaimResult =
  | { claimId: string; outcome: Awaited<ReturnType<typeof tryMatchClaim>> }
  | { error: 'enrollment_paused' | `enrollment_${string}` | 'invalid_reference' | 'claim_already_open' | 'verification_unavailable' }
  | { error: 'reopen_wait'; retryAt: string };

/** Manual CBE (022): after a reviewer's "payment not found" (checked against the merchant statement) the case may be reopened 24 h later. */
export const MANUAL_REOPEN_MS = 24 * 3600_000;
/** Reasons that close a manual attempt without ending the case: the next attempt is linked to it and keeps its queue age. */
const CASE_CONTINUES = ['resubmission_requested', 'payment_not_found', 'merchant_sms_not_received', 'incorrect_reference'];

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
  // MC-CBE-MANUAL-BACKUP-001: with the owner's Manual CBE switch on, a CBE claim always has a verification route (a human).
  const manual = provider === 'cbe' && (await manualCbeOn(env));
  if (!manual && !(await verificationAvailable(env, provider))) {
    // MC-CRITICAL-PAYMENT-AUDIT-013: this refusal used to leave no trace (the processor saw HTTP 200, the customer a generic message).
    await auditStmt(db, actor, 'claim_refused', e.id, { reason: 'verification_unavailable', provider }).run();
    return { error: 'verification_unavailable' };
  }
  const ref = normalizeReference(rawReference);
  if (!ref || isUnresolvedReference(ref)) return { error: 'invalid_reference' };
  // MC-LIVE-CORRECTIONS-020 (D-123): no count of attempts, in any environment (the 5-per-24-hours limit of D-115 is gone and nothing replaces
  // it). What bounds attempts: one open claim per enrollment (claim_already_open below), one active receipt job per customer, the attempt
  // deadline, and approval only against an unused merchant credit with the exact reference, principal and receiving account.
  const claimId = randomId('c_');
  const now = nowIso();
  let queuedAt: string | null = manual ? now : null;
  let reopenedFrom: string | null = null;
  if (manual) {
    const prev = await db
      .prepare(`SELECT id, status, review_reason, queued_at, decided_at FROM payment_claims WHERE enrollment_id = ? AND route = 'manual' ORDER BY created_at DESC LIMIT 1`)
      .bind(e.id)
      .first<{ id: string; status: string; review_reason: string | null; queued_at: string | null; decided_at: string | null }>();
    const why = (prev?.review_reason ?? '').split(',');
    if (prev?.status === 'rejected' && why.includes('payment_not_found') && prev.decided_at && clock.now() - Date.parse(prev.decided_at) < MANUAL_REOPEN_MS)
      return { error: 'reopen_wait', retryAt: new Date(Date.parse(prev.decided_at) + MANUAL_REOPEN_MS).toISOString() };
    if (prev?.status === 'rejected' && why.some((r) => CASE_CONTINUES.includes(r))) {
      reopenedFrom = prev.id;
      queuedAt = prev.queued_at ?? queuedAt; // the original waiting age, for fairness
    }
  }
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, payer_hint, created_at,
             entry_method, receipt_job_id, receipt_amount_minor, declared_amount_minor, receipt_reference, receipt_receiver_suffix, receipt_status, edited_fields,
             receipt_provider, receipt_payer_suffix, receipt_flags, route, queued_at, reopened_from, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          claimId, e.id, provider, ref, e.price_minor, normalizePayerHint(rawPayerHint), now,
          evidence?.entryMethod ?? null, evidence?.receiptJobId ?? null, evidence?.receiptAmountMinor ?? null, evidence?.declaredAmountMinor ?? null,
          evidence?.receiptReference ?? null, evidence?.receiptReceiverSuffix ?? null, evidence?.receiptStatus ?? null, evidence?.editedFields ?? null,
          evidence?.receiptProvider ?? null, evidence?.receiptPayerSuffix ?? null, evidence?.receiptFlags ?? null,
          manual ? 'manual' : 'auto', queuedAt, reopenedFrom, now,
        ),
      auditStmt(db, actor, 'claim_submitted', claimId, manual ? { route: 'manual', reopenedFrom } : undefined),
    ]);
  } catch {
    return { error: 'claim_already_open' };
  }
  if (manual) return { claimId, outcome: 'manual' }; // waits for a reviewer; no automatic match, no deadline
  await matchAndRecord(env, claimId); // advisory three-field SMS match (amount, date, payer name): audit and administrator alert only
  return { claimId, outcome: await tryMatchClaim(env, claimId, { notify: false }) }; // the caller answers the customer inline
}

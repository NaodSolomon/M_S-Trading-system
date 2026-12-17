// MC-CBE-MANUAL-BACKUP-001: the human route for CBE payments while the owner's "Manual CBE verification" switch is on.
// A manual case is a payment claim with route='manual'. It never expires and is never matched automatically
// (payments/index.ts tryMatchClaim); only an authorized reviewer decides it here. Approval reuses the one ledger path
// (allocate: allocation guard trigger, unique credit/claim/enrollment, entitlement, invite outbox, commission) and is written
// in the same batch as the reviewer's evidence record and the merchant SMS consumption, so nothing is half-approved.
import { cbeReceiptUrl, normalizeReference } from '@mc/domain';
import { alertAdmins, auditStmt, clock, config, nowIso, randomId, rawSmsCutoff, SMS_ARRIVAL, type Env } from '../core.ts';
import { allocate, loadClaim, MERCHANT_DISPUTED, UNKNOWN_RECIPIENT, WRONG_RECIPIENT } from './index.ts';
import { queueRejectionNotice, manualDecisionView } from '../telegram/customer.ts';

export const CLAIM_LEASE_MS = 5 * 60_000; // renewable by the assignee
export const SMS_RESERVE_MS = 5 * 60_000;
export const WAITING_EVIDENCE_MS = 2 * 60_000; // "waiting for merchant evidence" (never "failed")
export const HIGH_PRIORITY_MS = 5 * 60_000;
export const CRITICAL_MS = 15 * 60_000;
const CLOCK_SKEW_MS = 60 * 60_000; // same tolerance as evaluateMatch (packages/domain)
const SUCCESS = new Set(['completed', 'complete', 'success', 'successful', 'succeeded', 'credited']);

export const REJECT_CODES = ['transaction_already_used', 'insufficient_amount', 'payment_not_found', 'wrong_receiving_account', 'failed_payment', 'resubmission_requested'] as const;
export type RejectCode = (typeof REJECT_CODES)[number];

const later = (ms: number) => new Date(clock.now() + ms).toISOString();
const iso = (s: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${s})`;

/** Server-side waiting state and priority. Age counts from queued_at (kept by a reopened case) and is never reset. */
export function caseState(c: { queued_at: string | null; created_at: string; manual_state: string | null; assigned_to: string | null; lease_expires_at: string | null; candidates: number; credit_status: string | null }, now = clock.now()) {
  const ageMs = Math.max(0, now - Date.parse(c.queued_at ?? c.created_at));
  const leased = !!c.assigned_to && !!c.lease_expires_at && Date.parse(c.lease_expires_at) > now;
  const state = c.manual_state === 'escalated' ? 'escalated' : leased ? 'in_review' : c.candidates > 0 || c.credit_status === 'available' ? 'ready_for_review' : ageMs >= WAITING_EVIDENCE_MS ? 'waiting_evidence' : 'queued';
  const priority = ageMs >= CRITICAL_MS ? 'critical' : ageMs >= HIGH_PRIORITY_MS ? 'high' : 'normal';
  return { ageMs, state, priority, leased };
}

/** Open manual cases, oldest first (queued_at, then id): age decides the order, the styling never does. */
export async function manualQueue(env: Env) {
  const rows = await env.DB.prepare(
    `SELECT p.id, p.enrollment_id, p.reference_norm, p.amount_minor, p.created_at, p.queued_at, p.reopened_from, p.manual_state, p.assigned_to, p.lease_expires_at,
            p.entry_method, e.price_minor, e.pricing_basis, pa.telegram_user_id, pa.display_name,
            (SELECT count(*) FROM sms_candidates s WHERE s.provider = 'cbe' AND s.verification_status = 'pending' AND s.credit_id IS NULL AND s.amount_minor = e.price_minor
               AND s.occurred_at >= ${iso("e.created_at, '-1 hour'")}) AS candidates,
            (SELECT count(*) FROM payment_claims o WHERE o.provider = 'cbe' AND o.reference_norm = p.reference_norm AND o.status IN ('pending', 'review') AND o.id <> p.id) AS rivals,
            (SELECT k.status FROM incoming_credits k WHERE k.provider = 'cbe' AND k.reference_norm = p.reference_norm) AS credit_status
     FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id
     WHERE p.route = 'manual' AND p.status IN ('pending', 'review') ORDER BY p.queued_at, p.id LIMIT 500`,
  ).all<{ id: string; queued_at: string | null; created_at: string; manual_state: string | null; assigned_to: string | null; lease_expires_at: string | null; candidates: number; rivals: number; credit_status: string | null; [k: string]: unknown }>();
  const now = clock.now();
  return rows.results.map((r) => ({ ...r, ...caseState(r, now) }));
}

/** Eligible CBE merchant SMS with their selection state. Text is not included (detail view only, audited). */
export async function merchantSmsList(env: Env, limit = 100) {
  const rows = await env.DB.prepare(
    `SELECT s.id, s.device_id, s.sender, s.occurred_at, s.received_at, s.amount_minor, s.currency, s.account_ref, s.reference_norm, s.parse_status, s.verification_status, s.credit_id,
            s.reserved_by, s.reserved_for, s.reserved_until, (s.body IS NOT NULL AND ${SMS_ARRIVAL('s.')} >= ?) AS has_text, m.enrichment_status, m.payer_name IS NOT NULL AS has_payer
     FROM sms_candidates s LEFT JOIN merchant_transactions m ON m.sms_candidate_id = s.id
     WHERE s.provider = 'cbe' ORDER BY s.occurred_at DESC LIMIT ?`,
  )
    .bind(rawSmsCutoff(), limit)
    .all<{ verification_status: string; credit_id: string | null; reserved_until: string | null; parse_status: string; [k: string]: unknown }>();
  const now = clock.now();
  return rows.results.map((s) => ({
    ...s,
    selection:
      s.credit_id || s.verification_status === 'accepted' ? 'consumed' : s.verification_status === 'rejected' ? 'disputed' : s.reserved_until && Date.parse(s.reserved_until) > now ? 'reserved' : 'available',
  }));
}

/** Full text of one merchant SMS for an authorized reviewer, with the official receipt link taken from that text only. */
export async function merchantSmsDetail(env: Env, actor: string, id: string) {
  // 024: past day 30 the text (and its receipt link) is never shown, even before the minute purge has run.
  const s = await env.DB.prepare(`SELECT id, sender, CASE WHEN ${SMS_ARRIVAL()} >= ? THEN body END AS body, occurred_at, received_at, amount_minor, account_ref, reference_norm, verification_status, credit_id FROM sms_candidates WHERE id = ? AND provider = 'cbe'`)
    .bind(rawSmsCutoff(), id)
    .first<{ body: string | null; [k: string]: unknown }>();
  if (!s) return null;
  await auditStmt(env.DB, actor, 'merchant_sms_viewed', id).run();
  return { ...s, officialReceiptUrl: s.body ? cbeReceiptUrl(s.body) : null };
}

export async function takeCase(env: Env, actor: string, claimId: string) {
  const now = nowIso();
  const r = await env.DB.prepare(
    `UPDATE payment_claims SET assigned_to = ?, lease_expires_at = ?, updated_at = ?
     WHERE id = ? AND route = 'manual' AND status IN ('pending', 'review') AND (assigned_to IS NULL OR lease_expires_at IS NULL OR lease_expires_at < ? OR assigned_to = ?)`,
  )
    .bind(actor, later(CLAIM_LEASE_MS), now, claimId, now, actor)
    .run();
  if (r.meta.changes !== 1) return { error: 'held_by_another_reviewer_or_closed' as const };
  await auditStmt(env.DB, actor, 'manual_case_taken', claimId).run();
  return { ok: true as const, leaseExpiresAt: later(CLAIM_LEASE_MS) };
}

/** Releases the case (its own lease, or any lease with force: owner reassignment), and the SMS reserved for it. */
export async function releaseCase(env: Env, actor: string, claimId: string, force = false) {
  const db = env.DB;
  if (!force && !(await holdsLease(env, actor, claimId))) return { error: 'not_holder' as const }; // never touches another reviewer's case or reservations
  const r = await db.batch([
    db.prepare(`UPDATE payment_claims SET assigned_to = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND route = 'manual' AND (assigned_to = ? OR ?)`).bind(nowIso(), claimId, actor, force ? 1 : 0),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND credit_id IS NULL`).bind(claimId),
    auditStmt(db, actor, force ? 'manual_case_reassigned' : 'manual_case_released', claimId),
  ]);
  return r[0]!.meta.changes === 1 ? { ok: true as const } : { error: 'not_holder' as const };
}

async function holdsLease(env: Env, actor: string, claimId: string) {
  return !!(await env.DB.prepare(`SELECT 1 FROM payment_claims WHERE id = ? AND route = 'manual' AND status IN ('pending', 'review') AND assigned_to = ? AND lease_expires_at > ?`).bind(claimId, actor, nowIso()).first());
}

/** A short reservation of one available SMS for the case the reviewer holds. Consumed or disputed SMS cannot be reserved. */
export async function reserveSms(env: Env, actor: string, smsId: string, claimId: string) {
  if (!(await holdsLease(env, actor, claimId))) return { error: 'lease_required' as const };
  const now = nowIso();
  const r = await env.DB.prepare(
    `UPDATE sms_candidates SET reserved_by = ?, reserved_for = ?, reserved_until = ?
     WHERE id = ? AND provider = 'cbe' AND verification_status = 'pending' AND credit_id IS NULL AND (reserved_until IS NULL OR reserved_until < ? OR reserved_by = ?)`,
  )
    .bind(actor, claimId, later(SMS_RESERVE_MS), smsId, now, actor)
    .run();
  if (r.meta.changes !== 1) return { error: 'sms_not_available' as const };
  await auditStmt(env.DB, actor, 'merchant_sms_reserved', smsId, { claimId }).run();
  return { ok: true as const };
}

export async function releaseSms(env: Env, actor: string, smsId: string) {
  await env.DB.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE id = ? AND reserved_by = ? AND credit_id IS NULL`).bind(smsId, actor).run();
  return { ok: true as const };
}

export interface VerifyInput {
  smsCandidateId: string | null;
  reference: string;
  amountMinor: number;
  currency: string;
  receiverSuffix: string;
  statusWord: string;
  transactionAt: string;
  evidenceSource: 'sms_and_official_receipt' | 'sms_and_statement' | 'statement';
  confirmIndependent: true;
  note?: string;
}

type VerifyError =
  | 'not_open' | 'not_manual' | 'already_paid' | 'lease_required' | 'reference_invalid' | 'reference_mismatch' | 'insufficient_amount' | 'overpayment'
  | 'currency' | 'wrong_receiving_account' | 'failed_payment' | 'outside_payment_window' | 'competing_claim' | 'transaction_already_used'
  | 'sms_required' | 'sms_not_available' | 'sms_amount_mismatch' | 'sms_account_mismatch' | 'sms_time_mismatch' | 'evidence_text_expired' | 'credit_mismatch'
  | 'evidence_disputed' | 'allocation_refused';

/**
 * Verify payment. Every fact is the reviewer's reading of INDEPENDENT merchant evidence (the merchant SMS and the official receipt
 * or statement), re-checked here against the order on the server: exact reference, exact principal in minor units, ETB, a
 * configured receiving account, a successful incoming transaction inside the payment window, no other open claim, no prior use.
 * Customer OCR is never an input. Duplicate clicks, two reviewers or a background job racing are absorbed by the unique keys and
 * the allocation guard: at most one allocation, one entitlement, one invite, one commission.
 */
export async function verifyManual(env: Env, actor: string, claimId: string, v: VerifyInput): Promise<{ ok: true; allocationId: string } | { error: VerifyError }> {
  const db = env.DB;
  const claim = await loadClaim(db, claimId);
  if (!claim || !['pending', 'review'].includes(claim.status)) return { error: 'not_open' };
  if (claim.route !== 'manual') return { error: 'not_manual' };
  if (claim.enrollment_status === 'paid') return { error: 'already_paid' };
  if (claim.enrollment_status !== 'pending_payment') return { error: 'not_open' };
  if (!(await holdsLease(env, actor, claimId))) return { error: 'lease_required' };
  const ref = normalizeReference(v.reference);
  if (!ref || !ref.startsWith('FT')) return { error: 'reference_invalid' };
  // The customer's reference must be the bank's: a different one is corrected by the customer (request clearer reference), never guessed.
  if (ref !== claim.reference_norm) return { error: 'reference_mismatch' };
  if (!Number.isSafeInteger(v.amountMinor) || v.amountMinor <= 0) return { error: 'insufficient_amount' };
  if (v.amountMinor < claim.price_minor) return { error: 'insufficient_amount' };
  if (v.amountMinor > claim.price_minor) return { error: 'overpayment' }; // exact-price policy: escalate, never auto-refund
  if (v.currency !== 'ETB') return { error: 'currency' };
  if (!/^[0-9]{4}$/.test(v.receiverSuffix) || !config(env).receivingAccounts.includes(`cbe:${v.receiverSuffix}`)) return { error: 'wrong_receiving_account' };
  if (!SUCCESS.has(v.statusWord.trim().toLowerCase())) return { error: 'failed_payment' };
  const at = Date.parse(v.transactionAt);
  const opened = Date.parse(claim.enrollment_created_at) - CLOCK_SKEW_MS;
  if (!Number.isFinite(at) || at < opened || at > opened + CLOCK_SKEW_MS + config(env).windowHours * 3600_000 || at > clock.now() + CLOCK_SKEW_MS) return { error: 'outside_payment_window' };
  const rivals = await db.prepare(`SELECT 1 FROM payment_claims WHERE provider = 'cbe' AND reference_norm = ? AND status IN ('pending', 'review') AND id <> ?`).bind(ref, claimId).first();
  if (rivals) return { error: 'competing_claim' }; // several customers claim one reference: escalate, never first-come
  if (await db.prepare(`SELECT 1 FROM merchant_transactions WHERE provider = 'cbe' AND reference_norm = ? AND verification_status IN ('conflict', 'rejected')`).bind(ref).first()) return { error: 'evidence_disputed' };

  const now = nowIso();
  const existing = await db.prepare(`SELECT id, status, amount_minor, account_ref FROM incoming_credits WHERE provider = 'cbe' AND reference_norm = ?`).bind(ref).first<{ id: string; status: string; amount_minor: number; account_ref: string | null }>();
  if (existing && existing.status === 'allocated') {
    const mine = await db.prepare('SELECT 1 FROM allocations WHERE credit_id = ? AND enrollment_id = ?').bind(existing.id, claim.enrollment_id).first();
    return { error: mine ? 'already_paid' : 'transaction_already_used' };
  }
  if (existing && existing.status === 'reversed') return { error: 'failed_payment' };
  if (existing && (existing.amount_minor !== v.amountMinor || (existing.account_ref && existing.account_ref !== v.receiverSuffix))) return { error: 'credit_mismatch' };

  let sms: { id: string; device_id: string; amount_minor: number | null; account_ref: string | null; occurred_at: string; has_text: number } | null = null;
  if (v.smsCandidateId) {
    sms = await db
      .prepare(
        `SELECT s.id, s.device_id, s.amount_minor, s.account_ref, s.occurred_at, (s.body IS NOT NULL AND ${SMS_ARRIVAL('s.')} >= ?) AS has_text FROM sms_candidates s JOIN devices d ON d.id = s.device_id
         WHERE s.id = ? AND s.provider = 'cbe' AND s.verification_status = 'pending' AND s.credit_id IS NULL AND d.status = 'active'
           AND (s.reserved_until IS NULL OR s.reserved_until < ? OR s.reserved_by = ?)`,
      )
      .bind(rawSmsCutoff(), v.smsCandidateId, now, actor)
      .first();
    if (!sms) return { error: 'sms_not_available' };
    if (sms.amount_minor !== null && sms.amount_minor !== v.amountMinor) return { error: 'sms_amount_mismatch' };
    if (sms.account_ref && !sms.account_ref.endsWith(v.receiverSuffix)) return { error: 'sms_account_mismatch' };
    // 023: the merchant SMS must describe this transaction's time too, not only its amount (bank time vs phone time: same 1 h tolerance).
    if (Math.abs(Date.parse(sms.occurred_at) - at) > CLOCK_SKEW_MS) return { error: 'sms_time_mismatch' };
    // 023: after the raw-text retention the row keeps only its captured provenance (device, time, amount, account). It still counts,
    // but only with its structured amount and account intact, and only beside a fresh merchant statement (the receipt link is gone).
    if (!sms.has_text && (sms.amount_minor === null || !sms.account_ref || v.evidenceSource !== 'sms_and_statement')) return { error: 'evidence_text_expired' };
    // 023: never from a statement checkbox or a reviewer's word alone: a captured merchant SMS or an existing device credit is required.
    // Without either the case stays open and is escalated to the owner (no override exists).
  } else if (!existing) return { error: 'sms_required' };

  const creditId = existing?.id ?? randomId('k_');
  const before: D1PreparedStatement[] = [];
  if (!existing) {
    // Conditional on the SMS still being unused when the batch runs; if not, no credit exists and the allocation guard aborts the batch.
    const smsGuard = sms ? `WHERE EXISTS (SELECT 1 FROM sms_candidates WHERE id = ? AND verification_status = 'pending' AND credit_id IS NULL)` : '';
    before.push(
      db
        .prepare(
          `INSERT INTO incoming_credits (id, source, device_id, event_id, provider, reference_norm, amount_minor, currency, account_ref, template_id, occurred_at, received_at, recorded_by, channel)
           SELECT ?, ?, ?, ?, 'cbe', ?, ?, 'ETB', ?, 'manual_cbe_review', ?, ?, ?, ? ${smsGuard}`,
        )
        .bind(creditId, sms ? 'device' : 'manual_statement', sms?.device_id ?? null, sms ? `manual:${sms.id}` : null, ref, v.amountMinor, v.receiverSuffix, new Date(at).toISOString(), now, actor, sms ? 'sms' : null, ...(sms ? [sms.id] : [])),
    );
  }
  if (sms)
    before.push(db.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = ?, reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE id = ? AND verification_status = 'pending' AND credit_id IS NULL`).bind(creditId, sms.id));
  before.push(
    db
      .prepare(
        `INSERT INTO manual_verifications (id, claim_id, sms_candidate_id, credit_id, reviewer, reference_norm, amount_minor, currency, receiver_suffix, status_word, transaction_at, evidence_source, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ETB', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(randomId('mv_'), claimId, sms?.id ?? null, creditId, actor, ref, v.amountMinor, v.receiverSuffix, v.statusWord.trim().toLowerCase(), new Date(at).toISOString(), v.evidenceSource, (v.note ?? '').slice(0, 500) || null, now),
    db.prepare(`UPDATE payment_claims SET assigned_to = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ?`).bind(now, claimId),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND credit_id IS NULL`).bind(claimId),
  );
  try {
    const r = await allocate(env, { claimId, creditId, method: 'manual', actor, reason: `manual CBE review (${v.evidenceSource}): independent evidence confirmed by ${actor}`, statementVerified: true }, before);
    return r ? { ok: true, allocationId: r.allocationId } : { error: 'allocation_refused' };
  } catch (e) {
    const m = (e as Error).message;
    if (m === WRONG_RECIPIENT || m === UNKNOWN_RECIPIENT) return { error: 'wrong_receiving_account' };
    if (m === MERCHANT_DISPUTED) return { error: 'evidence_disputed' };
    // Unique keys or the guard refused: the SMS, the credit or the claim was used meanwhile. Nothing was written.
    return { error: 'allocation_refused' };
  }
}

/**
 * A reviewer's decision that ends this attempt. "Payment not found" needs the reviewer's statement that the merchant statement was
 * checked and the evidence sources were healthy (never a timer). Rejection never consumes or reserves a merchant SMS.
 */
export async function rejectManual(env: Env, actor: string, claimId: string, code: RejectCode, opts: { note?: string; sourceHealthy?: boolean }) {
  const db = env.DB;
  const claim = await loadClaim(db, claimId);
  if (!claim || !['pending', 'review'].includes(claim.status) || claim.route !== 'manual') return { error: 'not_open' as const };
  if (!(await holdsLease(env, actor, claimId))) return { error: 'lease_required' as const };
  if (code === 'payment_not_found' && opts.sourceHealthy !== true) return { error: 'source_check_required' as const };
  const now = nowIso();
  const view = manualDecisionView([code]);
  const r = await db.batch([
    db.prepare(`UPDATE payment_claims SET status = 'rejected', review_reason = ?, decided_at = ?, decided_by = ?, assigned_to = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status IN ('pending', 'review')`).bind(code, now, actor, now, claimId),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND credit_id IS NULL`).bind(claimId),
    auditStmt(db, actor, code === 'resubmission_requested' ? 'manual_resubmission_requested' : 'manual_claim_rejected', claimId, { code, note: (opts.note ?? '').slice(0, 500) || undefined, sourceHealthy: opts.sourceHealthy }),
    queueRejectionNotice(db, claim.telegram_user_id, claimId, view ?? 'claim_rejected'),
  ]);
  return r[0]!.meta.changes === 1 ? { ok: true as const } : { error: 'not_open' as const };
}

export async function escalateManual(env: Env, actor: string, claimId: string, note: string) {
  const db = env.DB;
  if (!(await holdsLease(env, actor, claimId))) return { error: 'lease_required' as const }; // the holder escalates; nobody clears another's lease
  const r = await db.batch([
    db.prepare(`UPDATE payment_claims SET manual_state = 'escalated', assigned_to = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND route = 'manual' AND status IN ('pending', 'review')`).bind(nowIso(), claimId),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND credit_id IS NULL`).bind(claimId),
    auditStmt(db, actor, 'manual_case_escalated', claimId, { note: note.slice(0, 500) }),
    ...alertAdmins(db, env, `manual-escalated:${claimId}`, `Manual CBE case ${claimId} was escalated by ${actor}. Open the dashboard Support section.`),
  ]);
  return r[0]!.meta.changes === 1 ? { ok: true as const } : { error: 'not_open' as const };
}

/** Cron: one deduplicated internal alert per case that waited 5 minutes (no customer message, no timer decision). */
export async function alertAgedCases(env: Env) {
  const cutoff = new Date(clock.now() - HIGH_PRIORITY_MS).toISOString();
  const aged = await env.DB.prepare(`SELECT id FROM payment_claims WHERE route = 'manual' AND status IN ('pending', 'review') AND queued_at < ? LIMIT 50`).bind(cutoff).all<{ id: string }>();
  if (!aged.results.length) return 0;
  await env.DB.batch(aged.results.flatMap((c) => alertAdmins(env.DB, env, `manual-aged:${c.id}`, `Manual CBE case ${c.id} has waited more than 5 minutes (high priority). Open the dashboard Support section.`)));
  return aged.results.length;
}

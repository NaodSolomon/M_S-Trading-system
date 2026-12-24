// MC-CBE-MANUAL-BACKUP-001: the human route for CBE payments while the owner's "Manual CBE verification" switch is on.
// A manual case is a payment claim with route='manual'. It never expires and is never matched automatically
// (payments/index.ts tryMatchClaim); only an authorized reviewer decides it here. Approval reuses the one ledger path
// (allocate: allocation guard trigger, unique credit/claim/enrollment, entitlement, invite outbox, commission) and is written
// in the same batch as the reviewer's evidence record and the merchant SMS consumption, so nothing is half-approved.
import { cbeReceiptUrl, normalizeReference, receiptEvidenceReasons } from '@mc/domain';
import { alertAdmins, auditStmt, clock, config, nowIso, randomId, rawSmsCutoff, SMS_ARRIVAL, type Env, type Guard } from '../core.ts';
import { allocate, loadClaim, MERCHANT_DISPUTED, UNKNOWN_RECIPIENT, WRONG_RECIPIENT } from './index.ts';
import { queueRejectionNotice, manualDecisionView, manualRejectView } from '../telegram/customer.ts';
import { telegramPausedUntil } from '../telegram/client.ts';

export const CLAIM_LEASE_MS = 5 * 60_000; // renewable by the assignee
export const SMS_RESERVE_MS = 5 * 60_000;
export const WAITING_EVIDENCE_MS = 2 * 60_000; // "waiting for merchant evidence" (never "failed")
export const HIGH_PRIORITY_MS = 5 * 60_000;
export const CRITICAL_MS = 15 * 60_000;
const CLOCK_SKEW_MS = 60 * 60_000; // same tolerance as evaluateMatch (packages/domain)
const SUCCESS = new Set(['completed', 'complete', 'success', 'successful', 'succeeded', 'credited']);

export const REJECT_CODES = ['transaction_already_used', 'insufficient_amount', 'payment_not_found', 'wrong_receiving_account', 'failed_payment', 'resubmission_requested',
  'merchant_sms_not_received', 'incorrect_reference', 'suspicious_receipt', 'other'] as const; // second line: MC-039A Deny reasons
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
  return rows.results.map((s) => ({ ...s, selection: selectionOf(s, now) }));
}

export const SMS_STATES = ['eligible', 'available', 'reserved', 'consumed', 'disputed', 'all'] as const;
export interface SmsSearch {
  claimId?: string;
  reference?: string; // exact, normalized; or
  smsId?: string;
  amountMinor?: number;
  from?: string;
  to?: string;
  deviceId?: string;
  accountSuffix?: string;
  state: (typeof SMS_STATES)[number];
  page: number;
}
export const SMS_PAGE = 25;
const selectionOf = (s: { credit_id: unknown; verification_status: string; reserved_until: string | null }, now: number) =>
  s.credit_id || s.verification_status === 'accepted' ? 'consumed' : s.verification_status === 'rejected' ? 'disputed' : s.reserved_until && Date.parse(s.reserved_until) > now ? 'reserved' : 'available';

/**
 * 032C: every CBE merchant SMS a reviewer may inspect, searched and paged on the server (25 a page, never the text). With a case,
 * the order is a SUGGESTION only: the SMS reserved for this case, then an SMS that itself carries the customer's reference, then the
 * exact fee closest in time to the customer's submission, then the rest; SMS another case holds come after the usable ones. Amount and time never prove identity; verifyManual decides.
 */
export async function searchMerchantSms(env: Env, actor: string, o: SmsSearch) {
  const db = env.DB;
  const now = nowIso();
  const claim = o.claimId
    ? await db.prepare(`SELECT p.id, p.reference_norm, p.created_at, e.price_minor FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ? AND p.route = 'manual'`).bind(o.claimId).first<{ id: string; reference_norm: string; created_at: string; price_minor: number }>()
    : null;
  const where = [`s.provider = 'cbe'`];
  const args: (string | number)[] = [];
  const open = `s.verification_status = 'pending' AND s.credit_id IS NULL`;
  const states: Record<string, [string, ...string[]]> = {
    eligible: [open],
    available: [`${open} AND (s.reserved_until IS NULL OR s.reserved_until <= ?)`, now],
    reserved: [`${open} AND s.reserved_until > ?`, now],
    consumed: [`(s.credit_id IS NOT NULL OR s.verification_status = 'accepted')`],
    disputed: [`s.verification_status = 'rejected'`],
  };
  const filters: [string, string | number | undefined][] = [
    ['s.id = ?', o.smsId], ['s.reference_norm = ?', o.reference], ['s.amount_minor = ?', o.amountMinor], ['s.occurred_at >= ?', o.from],
    ['s.occurred_at <= ?', o.to], ['s.device_id = ?', o.deviceId], ['substr(s.account_ref, -4) = ?', o.accountSuffix],
  ];
  const st = states[o.state];
  if (st) { where.push(st[0]); args.push(...st.slice(1)); }
  for (const [sql, v] of filters) if (v) { where.push(sql); args.push(v); }
  const order = claim
    ? `(s.reserved_for IS ?) DESC, (coalesce(s.reserved_until, '') > ?) ASC, (s.reference_norm IS NOT NULL AND s.reference_norm IS ?) DESC, (s.amount_minor = ?) DESC, abs(julianday(s.occurred_at) - julianday(?)), s.id`
    : 's.occurred_at DESC, s.id';
  const orderArgs = claim ? [claim.id, now, claim.reference_norm, claim.price_minor, claim.created_at] : []; // held for another case: below the usable ones
  const rows = await db
    .prepare(
      `SELECT s.id, s.device_id, s.occurred_at, s.amount_minor, s.account_ref, s.reference_norm, s.verification_status, s.credit_id, s.reserved_by, s.reserved_for, s.reserved_until,
              (s.body IS NOT NULL AND ${SMS_ARRIVAL('s.')} >= ?) AS has_text
       FROM sms_candidates s WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .bind(rawSmsCutoff(), ...args, ...orderArgs, SMS_PAGE + 1, o.page * SMS_PAGE)
    .all<{ id: string; credit_id: string | null; verification_status: string; reserved_until: string | null; reserved_by: string | null; reserved_for: string | null; amount_minor: number | null; occurred_at: string; reference_norm: string | null; has_text: number; [k: string]: unknown }>();
  const t = clock.now();
  const results = rows.results.slice(0, SMS_PAGE).map((s) => {
    const selection = selectionOf(s, t);
    return {
      ...s,
      selection,
      reservedByMe: selection === 'reserved' && s.reserved_by === actor,
      reservedForCase: !!claim && selection === 'reserved' && s.reserved_for === claim.id,
      referenceInSms: !!s.reference_norm,
      matchesFee: !!claim && s.amount_minor === claim.price_minor,
    };
  });
  return { results, more: rows.results.length > SMS_PAGE, page: o.page, pageSize: SMS_PAGE };
}

/** 032H: what happened to the customer messages that follow a decision, from the outbox (never re-sent from here). */
export async function decisionDelivery(env: Env, claimId: string) {
  const db = env.DB;
  const c = await db.prepare(`SELECT p.id, p.status, p.review_reason, p.enrollment_id FROM payment_claims p WHERE p.id = ? AND p.route = 'manual'`).bind(claimId).first<{ status: string; review_reason: string | null; enrollment_id: string }>();
  if (!c) return null;
  const rows = await db
    .prepare(
      `SELECT kind, status, attempts, next_attempt_at FROM outbox WHERE dedupe_key = ? OR dedupe_key = (SELECT 'invite:' || t.id FROM entitlements t WHERE t.enrollment_id = ?) ORDER BY created_at`,
    )
    .bind(`rejected:${claimId}`, c.enrollment_id)
    .all<{ kind: string; status: string; attempts: number; next_attempt_at: string }>();
  const pausedUntil = await telegramPausedUntil(db);
  return { claimStatus: c.status, reason: c.review_reason, telegramPaused: pausedUntil > clock.now(), messages: rows.results.map((r) => ({ what: r.kind === 'issue_invite' ? 'invitation' : 'decision_notice', status: r.status, attempts: r.attempts })) };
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

/** A lease or reservation still runs, by the database's own clock at the moment the statement executes. */
const RUNS = (until: string) => `unixepoch(${until}) > unixepoch()`;
/** MC-039A: the case is still open and this reviewer's hold on it still runs. The lease read before the write is only the early answer. */
const stillMine = (claimId: string, actor: string): Guard => ({ sql: `EXISTS (SELECT 1 FROM payment_claims WHERE id = ? AND route = 'manual' AND status IN ('pending', 'review') AND assigned_to = ? AND ${RUNS('lease_expires_at')})`, binds: [claimId, actor] });
/** The SMS a decision is about to use: still unused, from an active phone, and not reserved against this decision. */
const smsUsable = (smsId: string, reservation: Guard): Guard => ({
  sql: `EXISTS (SELECT 1 FROM sms_candidates s JOIN devices d ON d.id = s.device_id WHERE s.id = ? AND s.verification_status = 'pending' AND s.credit_id IS NULL AND d.status = 'active' AND (${reservation.sql}))`,
  binds: [smsId, ...reservation.binds],
});
const allOf = (...g: Guard[]): Guard => ({ sql: g.map((x) => x.sql).join(' AND '), binds: g.flatMap((x) => x.binds) });
/** Everything a decision reads of an official receipt, as one text: compared again inside the write. */
const SNAP = `id || ':' || verification_status || ':' || coalesce(amount_minor, '') || ':' || coalesce(receiver_suffix, '') || ':' || coalesce(status_word, '')`;
/** No other open claim for the reference, and its official receipt exactly as the check read it (`seen`, '' = none). Shared by Grant and the Advanced form. */
const uncontested = (claimId: string, ref: string, seen: string): Guard => ({
  sql: `NOT EXISTS (SELECT 1 FROM payment_claims WHERE provider = 'cbe' AND reference_norm = ? AND id <> ? AND status IN ('pending', 'review'))
      AND coalesce((SELECT ${SNAP} FROM merchant_transactions WHERE provider = 'cbe' AND reference_norm = ?), '') = ?`,
  binds: [ref, claimId, ref, seen],
});
const NO_ONE_HOLDS = `(s.reserved_for IS NULL OR NOT ${RUNS('s.reserved_until')})`;

/**
 * 039A-FINAL: a reviewer's decision starts with its audit row, the only statement that carries the checks (`when`). Every other statement
 * of the batch depends on that row (`decided`). So the checks are answered once, before the batch changes anything itself, and a hold
 * that ends between two statements cannot leave half a decision.
 */
function decide(db: D1Database, actor: string, action: string, claimId: string, detail: Record<string, unknown>, when: Guard) {
  const decisionId = randomId('d_');
  return {
    record: auditStmt(db, actor, action, claimId, { ...detail, decisionId }, when),
    decided: { sql: `EXISTS (SELECT 1 FROM audit_log WHERE actor = ? AND action = ? AND subject = ? AND json_extract(detail, '$.decisionId') = ?)`, binds: [actor, action, claimId, decisionId] } as Guard,
  };
}
/** Why a decision wrote nothing: the reviewer's own hold ended, or the case moved on. */
async function lostHold(env: Env, actor: string, claimId: string) {
  const c = await loadClaim(env.DB, claimId);
  return c && ['pending', 'review'].includes(c.status) && c.assigned_to === actor && !(await holdsLease(env, actor, claimId)) ? ('lease_required' as const) : ('not_open' as const);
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

/** The credit a reviewer's decision records. */
function creditStmt(db: D1Database, k: { creditId: string; sms: { id: string; device_id: string } | null; ref: string; amountMinor: number; account: string | null; template: string; occurredAt: string; actor: string }, when: Guard) {
  return db
    .prepare(
      `INSERT INTO incoming_credits (id, source, device_id, event_id, provider, reference_norm, amount_minor, currency, account_ref, template_id, occurred_at, received_at, recorded_by, channel)
       SELECT ?, ?, ?, ?, 'cbe', ?, ?, 'ETB', ?, ?, ?, ?, ?, ? WHERE ${when.sql}`,
    )
    .bind(k.creditId, k.sms ? 'device' : 'manual_statement', k.sms?.device_id ?? null, k.sms ? `manual:${k.sms.id}` : null, k.ref, k.amountMinor, k.account, k.template, k.occurredAt, nowIso(), k.actor, k.sms ? 'sms' : null, ...when.binds);
}
const useSmsStmt = (db: D1Database, creditId: string, smsId: string, when: Guard) =>
  db.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = ?, reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE id = ? AND verification_status = 'pending' AND credit_id IS NULL AND ${when.sql}`).bind(creditId, smsId, ...when.binds);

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
  const contest = async () => {
    const rival = await db.prepare(`SELECT 1 FROM payment_claims WHERE provider = 'cbe' AND reference_norm = ? AND status IN ('pending', 'review') AND id <> ?`).bind(ref, claimId).first();
    const official = await db.prepare(`SELECT verification_status, ${SNAP} AS snap FROM merchant_transactions WHERE provider = 'cbe' AND reference_norm = ?`).bind(ref).first<{ verification_status: string; snap: string }>();
    const error = rival ? ('competing_claim' as const) : official && ['conflict', 'rejected'].includes(official.verification_status) ? ('evidence_disputed' as const) : null; // several customers claim one reference: escalate, never first-come
    return { error, seen: official?.snap ?? '' };
  };
  const { error: contested, seen } = await contest();
  if (contested) return { error: contested };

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
  const ok = allOf(
    stillMine(claimId, actor),
    uncontested(claimId, ref, seen),
    ...(sms
      ? [
          smsUsable(sms.id, { sql: `${NO_ONE_HOLDS} OR s.reserved_by = ?`, binds: [actor] }),
          { sql: `EXISTS (SELECT 1 FROM sms_candidates WHERE id = ? AND amount_minor IS ? AND account_ref IS ?)`, binds: [sms.id, sms.amount_minor, sms.account_ref] }, // as checked above
        ]
      : []),
  );
  const { record, decided } = decide(db, actor, 'manual_payment_verified', claimId, { creditId, smsCandidateId: sms?.id ?? null, evidenceSource: v.evidenceSource }, ok);
  const before: D1PreparedStatement[] = [record];
  if (!existing) before.push(creditStmt(db, { creditId, sms, ref, amountMinor: v.amountMinor, account: v.receiverSuffix, template: 'manual_cbe_review', occurredAt: new Date(at).toISOString(), actor }, decided));
  if (sms) before.push(useSmsStmt(db, creditId, sms.id, decided));
  before.push(
    db
      .prepare(
        `INSERT INTO manual_verifications (id, claim_id, sms_candidate_id, credit_id, reviewer, reference_norm, amount_minor, currency, receiver_suffix, status_word, transaction_at, evidence_source, note, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'ETB', ?, ?, ?, ?, ?, ? WHERE ${decided.sql}`,
      )
      .bind(randomId('mv_'), claimId, sms?.id ?? null, creditId, actor, ref, v.amountMinor, v.receiverSuffix, v.statusWord.trim().toLowerCase(), new Date(at).toISOString(), v.evidenceSource, (v.note ?? '').slice(0, 500) || null, now, ...decided.binds),
    db.prepare(`UPDATE payment_claims SET assigned_to = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND ${decided.sql}`).bind(now, claimId, ...decided.binds),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND credit_id IS NULL AND ${decided.sql}`).bind(claimId, ...decided.binds),
  );
  try {
    const r = await allocate(env, { claimId, creditId, method: 'manual', actor, reason: `manual CBE review (${v.evidenceSource}): independent evidence confirmed by ${actor}`, statementVerified: true }, before, decided);
    if (r) return { ok: true, allocationId: r.allocationId };
    const why = (await contest()).error;
    return { error: why ?? ((await lostHold(env, actor, claimId)) === 'lease_required' ? 'lease_required' : 'allocation_refused') };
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
  const view = manualDecisionView([code]) ?? manualRejectView(code);
  const { record, decided } = decide(db, actor, code === 'resubmission_requested' ? 'manual_resubmission_requested' : 'manual_claim_rejected', claimId, { code, note: (opts.note ?? '').slice(0, 500) || undefined, sourceHealthy: opts.sourceHealthy }, stillMine(claimId, actor));
  const r = await db.batch([
    record,
    queueRejectionNotice(db, claim.telegram_user_id, claimId, view ?? 'claim_rejected', decided),
    db.prepare(`UPDATE payment_claims SET status = 'rejected', review_reason = ?, decided_at = ?, decided_by = ?, assigned_to = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND ${decided.sql}`).bind(code, now, actor, now, claimId, ...decided.binds),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND reserved_by = ? AND credit_id IS NULL AND ${decided.sql}`).bind(claimId, actor, ...decided.binds),
  ]);
  return r[0]!.meta.changes === 1 ? { ok: true as const } : { error: await lostHold(env, actor, claimId) };
}

// ---- MC-039A: one-click Grant / Deny, and reopening a payment that timed out ----

/** Credits that rest on a reviewer's attestation alone. Amount = the frozen fee the reviewer attested; time = the decision, never a bank time. */
export const ATTESTED_TEMPLATE = 'human_attestation';
/** The newest payment the merchant side recorded; a reviewer's attestation is not one. */
export const LAST_MERCHANT_CREDIT = `SELECT max(received_at) v FROM incoming_credits WHERE template_id IS NOT '${ATTESTED_TEMPLATE}'`;

type Claim = NonNullable<Awaited<ReturnType<typeof loadClaim>>>;
interface LinkedSms {
  id: string; device_id: string; amount_minor: number | null; account_ref: string | null; occurred_at: string; direction: string | null; verification_status: string; credit_id: string | null; exact: number; official_reference: string | null; official_verdict: string | null; device_active: number; elsewhere: number;
}
interface OfficialReceipt {
  id: string; sms_candidate_id: string; amount_minor: number | null; receiver_suffix: string | null; status_word: string | null; transaction_at: string | null; verification_status: string; review_reason: string | null; snap: string;
}

/**
 * What the merchant side recorded for this case's exact reference, and whether it contradicts a grant. An SMS counts only when it is
 * tied to the reference (its own text, its official receipt, its credit) or a reviewer reserved it for this case: never because its
 * amount or time looks right. The customer's own receipt is untrusted: a difference there is a warning, never proof either way.
 */
export async function grantCheck(env: Env, claim: Claim) {
  const db = env.DB;
  const ref = claim.reference_norm;
  const fee = claim.price_minor;
  const accounts = config(env).receivingAccounts.filter((a) => a.startsWith('cbe:')).map((a) => a.slice(4));
  const credit = await db.prepare(`SELECT id, status, amount_minor, account_ref, source, template_id, occurred_at FROM incoming_credits WHERE provider = 'cbe' AND reference_norm = ?`).bind(ref).first<{ id: string; status: string; amount_minor: number; account_ref: string | null; source: string; template_id: string | null; occurred_at: string }>();
  const official = await db.prepare(`SELECT id, sms_candidate_id, amount_minor, receiver_suffix, status_word, transaction_at, verification_status, review_reason, ${SNAP} AS snap FROM merchant_transactions WHERE provider = 'cbe' AND reference_norm = ?`).bind(ref).first<OfficialReceipt>();
  const exact = `(s.reference_norm = ? OR s.id = ? OR s.credit_id = ?)`;
  const tie = [ref, official?.sms_candidate_id ?? '', credit?.id ?? ''];
  const linked = (
    await db
      .prepare(`SELECT s.id, s.device_id, s.amount_minor, s.account_ref, s.occurred_at, s.direction, s.verification_status, s.credit_id, ${exact} AS exact,
                  coalesce(m.reference_norm, s.reference_norm) AS official_reference, m.verification_status AS official_verdict, d.status = 'active' AS device_active,
                  coalesce(s.reserved_for <> ? AND s.reserved_until > ?, 0) AS elsewhere
                FROM sms_candidates s JOIN devices d ON d.id = s.device_id LEFT JOIN merchant_transactions m ON m.sms_candidate_id = s.id WHERE s.provider = 'cbe' AND (${exact} OR (s.reserved_for = ? AND s.reserved_until > ?)) LIMIT 10`)
      .bind(...tie, claim.id, nowIso(), ...tie, claim.id, nowIso())
      .all<LinkedSms>()
  ).results;
  const rival = await db.prepare(`SELECT 1 FROM payment_claims WHERE provider = 'cbe' AND reference_norm = ? AND status IN ('pending', 'review') AND id <> ?`).bind(ref, claim.id).first();
  // Ended claims of other customers warn, they do not block: otherwise anybody could freeze a genuine payment by sending its reference once.
  const contested = await db.prepare(`SELECT 1 FROM payment_claims WHERE provider = 'cbe' AND reference_norm = ? AND enrollment_id <> ?`).bind(ref, claim.enrollment_id).first();

  const ours = (account: string | null) => !account || accounts.some((a) => account.endsWith(a));
  const amount = (minor: number | null) => (minor === null || minor === fee ? null : minor < fee ? ('insufficient_amount' as const) : ('overpayment' as const));
  const block = () => {
    if (!ref.startsWith('FT')) return 'reference_not_official' as const;
    if (claim.amount_minor !== fee) return 'price_changed' as const;
    if (credit?.status === 'allocated') return 'transaction_already_used' as const;
    if (credit?.status === 'reversed') return 'failed_payment' as const;
    for (const [minor, account] of [[credit?.amount_minor ?? null, credit?.account_ref ?? null], [official?.amount_minor ?? null, official?.receiver_suffix ?? null], ...linked.map((s) => [s.amount_minor, s.account_ref] as const)] as [number | null, string | null][]) {
      const a = amount(minor);
      if (a) return a;
      if (!ours(account)) return 'wrong_receiving_account' as const;
    }
    for (const s of linked) {
      if (s.official_reference && s.official_reference !== ref) return 'reference_mismatch' as const; // reserved for this case, but its own receipt shows another payment
      if (s.credit_id && s.credit_id !== credit?.id) return 'sms_already_used' as const;
      if (s.verification_status === 'rejected' || s.direction === 'outgoing') return 'evidence_disputed' as const;
      if (!credit && s.elsewhere) return 'sms_not_available' as const; // another reviewer is using it for another case right now
    }
    if (official && official.verification_status !== 'corroborated' && official.status_word && !SUCCESS.has(official.status_word.toLowerCase())) return 'failed_payment' as const;
    if ([official?.verification_status, ...linked.map((s) => s.official_verdict)].some((v) => v && ['conflict', 'ineligible', 'rejected'].includes(v))) return 'evidence_disputed' as const;
    if (rival) return 'competing_claim' as const;
    return null;
  };
  const free = credit ? [] : linked.filter((s) => s.verification_status === 'pending' && !s.credit_id && s.amount_minor !== null && s.device_active); // a revoked phone proves nothing (as in verifyManual)
  const reserved = free.filter((s) => !s.exact);
  const sms = free.find((s) => s.exact) ?? (reserved.length === 1 ? reserved[0]! : null); // several reserved: none of them is "the" SMS
  const basis = credit ? ('merchant_credit' as const) : sms ? ('merchant_sms' as const) : ('attestation' as const);

  const job = claim.receipt_job_id ? await db.prepare(`SELECT result FROM receipt_jobs WHERE id = ? AND status = 'done'`).bind(claim.receipt_job_id).first<{ result: string | null }>() : null;
  const read = job?.result ? (JSON.parse(job.result) as { amountMinor?: number; totalMinor?: number }) : null;
  const seenAt = official?.transaction_at ?? credit?.occurred_at ?? sms?.occurred_at;
  const opened = Date.parse(claim.enrollment_created_at) - CLOCK_SKEW_MS;
  const warnings = [
    ...(contested ? ['claimed_by_another_customer'] : []),
    ...(basis === 'attestation' ? ['no_merchant_evidence'] : []),
    ...receiptEvidenceReasons(fee, read || claim.receipt_status ? { amountMinor: read?.amountMinor, totalMinor: read?.totalMinor, status: claim.receipt_status } : null),
    ...(claim.receipt_reference && normalizeReference(claim.receipt_reference) !== ref ? ['receipt_reference_differs'] : []),
    ...(claim.receipt_receiver_suffix && !accounts.includes(claim.receipt_receiver_suffix) ? ['receipt_account_differs'] : []),
    ...(seenAt && (Date.parse(seenAt) < opened || Date.parse(seenAt) > opened + CLOCK_SKEW_MS + config(env).windowHours * 3600_000) ? ['outside_payment_window'] : []),
  ];
  const account = official?.receiver_suffix ?? accounts.find((a) => sms?.account_ref?.endsWith(a)) ?? null;
  return { blocked: block(), basis, warnings, credit, official, linked, sms, account, accounts };
}

/** The official CBE link of each SMS (taken from the merchant's SMS text only, never from the customer) and what that receipt said, if it was read. */
export async function smsReceipts(env: Env, ids: string[]) {
  if (!ids.length) return [];
  const rows = await env.DB.prepare(
    `SELECT s.id, s.amount_minor, s.account_ref, s.occurred_at, s.credit_id, CASE WHEN ${SMS_ARRIVAL('s.')} >= ? THEN s.body END AS body, m.reference_norm AS official_reference, m.enrichment_status, m.last_error
     FROM sms_candidates s LEFT JOIN merchant_transactions m ON m.sms_candidate_id = s.id WHERE s.id IN (${ids.map(() => '?').join(', ')})`,
  )
    .bind(rawSmsCutoff(), ...ids)
    .all<{ id: string; body: string | null; [k: string]: unknown }>();
  return ids.flatMap((id) => rows.results.filter((r) => r.id === id).map(({ body, ...r }) => ({ ...r, officialReceiptUrl: body ? cbeReceiptUrl(body) : null })));
}

/** Why a case cannot be decided by this reviewer now; null = this reviewer holds it (taken here if it was free). */
async function hold(env: Env, actor: string, claim: Claim | null, take = true) {
  if (claim?.enrollment_status === 'paid') return 'already_paid' as const;
  if (!claim || !['pending', 'review'].includes(claim.status) || claim.enrollment_status !== 'pending_payment') return 'not_open' as const;
  if (claim.route !== 'manual') return 'not_manual' as const;
  if (!take) return (await holdsLease(env, actor, claim.id)) ? null : claim.assigned_to === actor ? ('lease_required' as const) : ('held_by_another_reviewer_or_closed' as const);
  const t = await takeCase(env, actor, claim.id);
  return 'error' in t ? ('held_by_another_reviewer_or_closed' as const) : null;
}

/**
 * Grant Access: the reviewer attests that the correct payment reached our account; nothing is typed. Recorded merchant evidence is used
 * when there is some and refuses the grant when it says otherwise. Without any, the credit is marked as attested (ATTESTED_TEMPLATE,
 * no SMS, no account, no bank time), and the audit says the amount is the attested fee, not an observed one. Approval, access,
 * invitation and reports are the one existing path (allocate).
 */
export async function grantManual(env: Env, actor: string, claimId: string) {
  const r = await grantOnce(env, actor, claimId);
  if (!('changed' in r)) return r;
  // A merchant credit or another decision landed between the check and the write: nothing was written, so look at what is true now, once.
  const again = await grantOnce(env, actor, claimId, r.changed);
  return 'changed' in again ? { error: 'allocation_refused' as const } : again;
}
/** `earlier`: the evidence the first look was based on. The second look never takes the case again and never falls back from evidence to the reviewer's word. */
async function grantOnce(env: Env, actor: string, claimId: string, earlier?: 'merchant_credit' | 'merchant_sms' | 'attestation') {
  const db = env.DB;
  const claim = await loadClaim(db, claimId);
  const held = await hold(env, actor, claim, !earlier);
  if (held) return { error: held };
  const c = claim!;
  const g = await grantCheck(env, c);
  if (g.blocked) return { error: g.blocked };
  if (earlier && earlier !== 'attestation' && g.basis === 'attestation') return { error: 'sms_not_available' as const };
  const now = nowIso();
  const creditId = g.credit?.id ?? randomId('k_');
  // Everything another person or the phone can overturn meanwhile, checked again as the batch starts (decide): my running hold, no rival
  // for the reference, the official receipt exactly as read above, no SMS tied to the case (read above, arrived or reserved since) that
  // would block it, and the SMS this grant uses still usable. The credit and the money: the allocation guard.
  const ok = allOf(
    stillMine(claimId, actor),
    uncontested(claimId, c.reference_norm, g.official?.snap ?? ''),
    {
      sql: `NOT EXISTS (SELECT 1 FROM sms_candidates s LEFT JOIN merchant_transactions m ON m.sms_candidate_id = s.id
        WHERE s.provider = 'cbe' AND (s.id IN (SELECT value FROM json_each(?)) OR s.reference_norm = ? OR s.credit_id = ? OR (s.reserved_for = ? AND ${RUNS('s.reserved_until')}))
          AND (s.amount_minor <> ? OR s.direction = 'outgoing' OR s.verification_status = 'rejected' OR s.credit_id <> ? OR coalesce(m.reference_norm, s.reference_norm) <> ?
            OR m.verification_status IN ('conflict', 'ineligible', 'rejected') OR (s.account_ref <> '' AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE s.account_ref LIKE '%' || value))))`,
      binds: [JSON.stringify(g.linked.map((s) => s.id)), c.reference_norm, creditId, claimId, c.price_minor, creditId, c.reference_norm, JSON.stringify(g.accounts)],
    },
    ...(g.sms ? [smsUsable(g.sms.id, { sql: `(s.reserved_for = ? AND ${RUNS('s.reserved_until')})${g.sms.exact ? ` OR ${NO_ONE_HOLDS}` : ''}`, binds: [claimId] })] : []),
  );
  const evidence = {
    approvalSource: 'human_verification',
    basis: g.basis,
    amountMinor: c.price_minor,
    amountBasis: g.basis === 'attestation' ? 'attested_enrollment_fee_not_observed' : 'merchant_evidence',
    creditId,
    smsCandidateId: g.sms?.id ?? g.linked.find((s) => s.credit_id)?.id ?? null,
    merchantTransactionId: g.official?.id ?? null,
    receiptJobId: c.receipt_job_id,
    warnings: g.warnings,
  };
  const { record, decided } = decide(db, actor, 'manual_access_granted', claimId, evidence, ok);
  const before = [
    record,
    ...(g.credit ? [] : [creditStmt(db, { creditId, sms: g.sms, ref: c.reference_norm, amountMinor: c.price_minor, account: g.sms ? g.account : null, template: g.sms ? 'manual_cbe_review' : ATTESTED_TEMPLATE, occurredAt: g.sms ? (g.official?.transaction_at ?? g.sms.occurred_at) : now, actor }, decided)]),
    ...(g.sms ? [useSmsStmt(db, creditId, g.sms.id, decided)] : []),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND credit_id IS NULL AND ${decided.sql}`).bind(claimId, ...decided.binds),
  ];
  try {
    const r = await allocate(env, { claimId, creditId, method: 'manual', actor, reason: `human verification (${g.basis}): correct payment in the designated account confirmed by ${actor}`, statementVerified: true }, before, decided);
    return r ? { ok: true as const, allocationId: r.allocationId, basis: g.basis } : { changed: g.basis };
  } catch (e) {
    return (e as Error).message === WRONG_RECIPIENT ? { error: 'wrong_receiving_account' as const } : { changed: g.basis };
  }
}

/** Deny: the same decision as rejectManual, without a separate "take" step. */
export async function denyManual(env: Env, actor: string, claimId: string, code: RejectCode, opts: { note?: string; sourceHealthy?: boolean }) {
  const held = await hold(env, actor, await loadClaim(env.DB, claimId));
  return held ? { error: held } : rejectManual(env, actor, claimId, code, opts);
}

/** Endings that say nothing about whether the money arrived: a reviewer may look at such a payment again. */
const REOPENABLE = `('verification_timeout', 'review_retired', 'merchant_sms_not_received', 'payment_not_found')`;
/** The customer's latest attempt, a CBE one that ended that way, still unpaid and still at the fee it was made for. */
const REOPEN_WHERE = `p.provider = 'cbe' AND p.status = 'rejected' AND p.review_reason IN ${REOPENABLE} AND e.status = 'pending_payment' AND p.amount_minor = e.price_minor
  AND NOT EXISTS (SELECT 1 FROM payment_claims n WHERE n.enrollment_id = p.enrollment_id AND n.rowid > p.rowid)`;

export async function reopenableCases(env: Env) {
  const rows = await env.DB.prepare(
    `SELECT p.id, p.enrollment_id, p.reference_norm, p.created_at, p.decided_at, p.review_reason, e.price_minor, pa.telegram_user_id, pa.display_name
     FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE ${REOPEN_WHERE} ORDER BY p.created_at DESC LIMIT 100`, // shortcut: the newest 100, add paging if more ever wait
  ).all<{ id: string; [k: string]: unknown }>();
  return rows.results;
}

/**
 * A payment that timed out goes back to the reviewers as a new manual case with the same reference, evidence and fee; the ended attempt
 * stays as it was. It approves nothing. One open claim per enrollment (claims_one_open) settles a race with the customer's own retry.
 */
export async function reopenCase(env: Env, actor: string, claimId: string) {
  const db = env.DB;
  const id = randomId('c_');
  const now = nowIso();
  const copied = `enrollment_id, provider, reference_norm, amount_minor, payer_hint, entry_method, receipt_job_id, receipt_amount_minor, declared_amount_minor, receipt_reference, receipt_receiver_suffix, receipt_status, edited_fields, receipt_provider, receipt_payer_suffix, receipt_flags`;
  try {
    const r = await db.batch([
      db
        .prepare(
          `INSERT INTO payment_claims (id, ${copied}, created_at, route, queued_at, reopened_from, updated_at)
           SELECT ?, ${copied.split(', ').map((c) => 'p.' + c).join(', ')}, ?, 'manual', coalesce(p.queued_at, p.created_at), p.id, ? FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ? AND ${REOPEN_WHERE}`,
        )
        .bind(id, now, now, claimId),
      auditStmt(db, actor, 'manual_case_reopened', id, { reopenedFrom: claimId }, { sql: 'EXISTS (SELECT 1 FROM payment_claims WHERE id = ?)', binds: [id] }),
    ]);
    if (r[0]!.meta.changes === 1) return { ok: true as const, claimId: id };
  } catch {
    // claims_one_open: the customer (or another reviewer) opened an attempt at the same moment
  }
  return { error: 'not_reopenable' as const };
}

export async function escalateManual(env: Env, actor: string, claimId: string, note: string) {
  const db = env.DB;
  if (!(await holdsLease(env, actor, claimId))) return { error: 'lease_required' as const }; // the holder escalates; nobody clears another's lease
  const { record, decided } = decide(db, actor, 'manual_case_escalated', claimId, { note: note.slice(0, 500) }, stillMine(claimId, actor));
  const r = await db.batch([
    record,
    ...alertAdmins(db, env, `manual-escalated:${claimId}`, `Manual CBE case ${claimId} was escalated by ${actor}. Open the dashboard Support section.`, decided),
    db.prepare(`UPDATE payment_claims SET manual_state = 'escalated', assigned_to = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND ${decided.sql}`).bind(nowIso(), claimId, ...decided.binds),
    db.prepare(`UPDATE sms_candidates SET reserved_by = NULL, reserved_for = NULL, reserved_until = NULL WHERE reserved_for = ? AND reserved_by = ? AND credit_id IS NULL AND ${decided.sql}`).bind(claimId, actor, ...decided.binds),
  ]);
  return r[0]!.meta.changes === 1 ? { ok: true as const } : { error: await lostHold(env, actor, claimId) };
}

/** Cron: one deduplicated internal alert per case that waited 5 minutes (no customer message, no timer decision). */
export async function alertAgedCases(env: Env) {
  const cutoff = new Date(clock.now() - HIGH_PRIORITY_MS).toISOString();
  const aged = await env.DB.prepare(`SELECT id FROM payment_claims WHERE route = 'manual' AND status IN ('pending', 'review') AND queued_at < ? LIMIT 50`).bind(cutoff).all<{ id: string }>();
  if (!aged.results.length) return 0;
  await env.DB.batch(aged.results.flatMap((c) => alertAdmins(env.DB, env, `manual-aged:${c.id}`, `Manual CBE case ${c.id} has waited more than 5 minutes (high priority). Open the dashboard Support section.`)));
  return aged.results.length;
}

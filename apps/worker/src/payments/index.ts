// Claims, reconciliation, allocation and manual review. The database (unique keys + allocation guard
// trigger) is the final authority; this module only decides which allocations to attempt.
import { affiliateCommission, evaluateMatch, isUnresolvedReference, parseEtbToMinor, receiptEvidenceReasons, type Provider } from '@mc/domain';
import { queueRejectionNotice } from '../telegram/customer.ts';
import { alertAdmins, ATTEMPT_DEADLINE_MS, auditStmt, clock, config, getSetting, nowIso, outboxStmt, randomId, type Env, type Guard } from '../core.ts';
import { activeAssociation } from '../merchant/association.ts';

interface ClaimRow {
  id: string;
  enrollment_id: string;
  provider: Provider;
  reference_norm: string;
  amount_minor: number;
  payer_hint: string | null;
  created_at: string;
  status: string;
  review_reason: string | null;
  entry_method: 'receipt' | 'receipt_partial' | 'manual' | null;
  receipt_job_id: string | null;
  receipt_amount_minor: number | null;
  declared_amount_minor: number | null;
  receipt_reference: string | null;
  receipt_receiver_suffix: string | null;
  receipt_status: string | null;
  edited_fields: string | null;
  receipt_provider?: string | null; // migration 0007
  receipt_payer_suffix?: string | null;
  receipt_flags?: string | null;
  route?: 'auto' | 'manual' | null; // migration 0016
  queued_at?: string | null;
  assigned_to?: string | null;
  lease_expires_at?: string | null;
  manual_state?: string | null;
  price_minor: number;
  enrollment_status: string;
  enrollment_created_at: string;
  telegram_user_id: string;
}

const CLAIM_SQL = `SELECT p.*, e.price_minor, e.status AS enrollment_status, e.created_at AS enrollment_created_at, pa.telegram_user_id
  FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE p.id = ?`;

export function loadClaim(db: D1Database, claimId: string) {
  return db.prepare(CLAIM_SQL).bind(claimId).first<ClaimRow>();
}

export async function autoMatchEnabled(env: Env, provider: string) {
  return config(env).autoMatchEnv[provider] === true && (await getSetting(env.DB, 'auto_match')) !== 'off';
}

/**
 * MC-FINAL-OCR-011B. Automatic verification of a provider's payments is on only when its AUTO_MATCH flag, the runtime
 * /automatch switch AND the reference-redemption policy all say so. Anything else fails closed: a claim is refused at
 * submission instead of waiting in a queue nobody works (unless the emergency override re-opened the human queue).
 */
export async function verificationAvailable(env: Env, provider: string) {
  const cfg = config(env);
  return cfg.manualApprovalOverride || (cfg.referenceRedemption && (await autoMatchEnabled(env, provider)));
}

/**
 * MC-CBE-MANUAL-BACKUP-001: the owner's dashboard switch "Manual CBE verification" (settings.manual_cbe). ON: every new CBE claim
 * is routed to the human queue (persisted per claim as route='manual'), automatic CBE enrichment hands out no work, and no
 * timer ends a manual case. OFF (default): the existing automatic path, only if it is configured; otherwise CBE is not offered.
 */
export const manualCbeOn = async (env: Env) => (await getSetting(env.DB, 'manual_cbe')) === 'on';

const MANUAL_DISABLED_TEXT =
  'Manual approval is disabled: payments are verified and approved automatically from independent merchant evidence. /reject, /refund and read-only inspection still work. The emergency override (MANUAL_APPROVAL_OVERRIDE) needs the owner.';
/** The four manual financial commands run only under the explicit emergency override; every attempt is audited. */
export async function manualGate(env: Env, actor: string, command: string): Promise<string | null> {
  if (config(env).manualApprovalOverride) return null;
  await auditStmt(env.DB, actor, 'manual_approval_refused', command).run();
  return MANUAL_DISABLED_TEXT;
}

/**
 * Atomically: allocation (guarded by trigger) + credit allocated + claim approved + enrollment paid +
 * entitlement + invite job + audit. Every follow-up statement is conditional on the allocation row,
 * so a refused allocation changes nothing. Returns null if the allocation was not created.
 */
export const WRONG_RECIPIENT = 'wrong_recipient';
export const UNKNOWN_RECIPIENT = 'unknown_recipient';
export const MERCHANT_DISPUTED = 'merchant_disputed';
const UNKNOWN_RECIPIENT_TEXT =
  'Not approved: this device credit has no recorded receiving account, so it cannot be shown to be the merchant\'s. Check the merchant\'s own statement or app, then /approve_statement <claimId> <amount seen> <reason> (recorded in the audit log).';
const WRONG_RECIPIENT_TEXT =
  'Not approved: the credit was received on an account that is not a configured receiving account (wrong recipient). This cannot be approved; /reject the claim. If the account really is the merchant\'s, add it to RECEIVING_ACCOUNTS first.';

export async function allocate(
  env: Env,
  a: { claimId: string; creditId: string; method: 'auto' | 'manual'; actor: string; reason: string; statementVerified?: boolean },
  before: D1PreparedStatement[] = [],
  when?: Guard, // MC-039A: decides inside the batch; false = no allocation, so nothing below happens. `before` must carry the same guard.
) {
  const db = env.DB;
  // WO-163: a credit recorded on an account that is not a configured receiving account is a wrong-recipient payment.
  // No path (auto, /approve, /link_credit) may allocate it. A credit without a recorded account (statement entry) is
  // not affected; the reviewer checked the merchant's own statement for it.
  // WO-215 (007C): a DEVICE credit without a recorded account is unknown, not merchant: only a reviewer who checked the
  // merchant statement (/approve_statement, /link_credit: statementVerified, reason audited) may allocate it.
  const cr = await db.prepare('SELECT source, provider, account_ref, device_id FROM incoming_credits WHERE id = ?').bind(a.creditId).first<{ source: string; provider: string; account_ref: string | null; device_id: string | null }>();
  if (cr?.account_ref && !config(env).receivingAccounts.includes(`${cr.provider}:${cr.account_ref}`)) throw new Error(WRONG_RECIPIENT);
  // MC-FINAL-PAYMENT-010 (WO-14): an ACTIVE owner-verified association of the reporting device establishes the account
  // (Telebirr prints none). The credit keeps account_ref NULL; the association is named in the audited reason.
  const assoc = cr?.source === 'device' && !cr.account_ref && !a.statementVerified ? await activeAssociation(env, cr.device_id, cr.provider) : null;
  if (cr?.source === 'device' && !cr.account_ref && !a.statementVerified && !assoc) throw new Error(UNKNOWN_RECIPIENT);
  // WO-17: a credit whose merchant transaction was disputed after recording (a second receipt with the same reference) is never auto-allocated.
  if (a.method === 'auto' && (await db.prepare(`SELECT 1 FROM merchant_transactions m JOIN sms_candidates s ON s.id = m.sms_candidate_id WHERE s.credit_id = ? AND m.verification_status <> 'corroborated'`).bind(a.creditId).first()))
    throw new Error(MERCHANT_DISPUTED);
  const reason = assoc ? `${a.reason} [receiving account …${assoc.accountSuffix} established by verified association ${assoc.id}]` : a.reason;
  const allocationId = randomId('a_');
  const entitlementId = randomId('t_');
  const now = nowIso();
  const has = 'EXISTS (SELECT 1 FROM allocations WHERE id = ?)';
  // WO-169: the commission earning is written in the same batch as the allocation, only if the allocation row exists,
  // so a refused allocation earns nothing and a repeated approval cannot earn twice (UNIQUE allocation/enrollment).
  const enr = await db
    .prepare('SELECT e.pricing_basis, e.affiliate_id, e.price_minor FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ?')
    .bind(a.claimId)
    .first<{ pricing_basis: string | null; affiliate_id: string | null; price_minor: number }>();
  const { influencerProgram, reportMode } = config(env); // 039D: programme off: no new commission and no influencer report
  const terms = enr && influencerProgram ? affiliateCommission(enr) : null;
  const results = await db.batch([
    ...before,
    db
      .prepare(
        `INSERT INTO allocations (id, credit_id, claim_id, enrollment_id, method, actor, reason, created_at)
         SELECT ?, ?, id, enrollment_id, ?, ?, ?, ? FROM payment_claims WHERE id = ?${when ? ` AND ${when.sql}` : ''}`,
      )
      .bind(allocationId, a.creditId, a.method, a.actor, reason, now, a.claimId, ...(when?.binds ?? [])),
    db.prepare(`UPDATE incoming_credits SET status = 'allocated' WHERE id = ? AND ${has}`).bind(a.creditId, allocationId),
    db
      .prepare(`UPDATE payment_claims SET status = 'approved', decided_at = ?, decided_by = ? WHERE id = ? AND ${has}`)
      .bind(now, a.actor, a.claimId, allocationId),
    db.prepare(`UPDATE enrollments SET status = 'paid' WHERE id = (SELECT enrollment_id FROM allocations WHERE id = ?)`).bind(allocationId),
    db
      .prepare(
        `INSERT INTO entitlements (id, enrollment_id, participant_id, created_at)
         SELECT ?, e.id, e.participant_id, ? FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id WHERE a.id = ?`,
      )
      .bind(entitlementId, now, allocationId),
    db
      // chat_id (022): the invitation is ordered after any message to the same customer that is already being sent.
      .prepare(
        `INSERT INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at, chat_id)
         SELECT ?, 'issue_invite', ?, ?, ?, ?, (SELECT pa.telegram_user_id FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE p.id = ?) WHERE ${has}`,
      )
      .bind(randomId('o_'), `invite:${entitlementId}`, JSON.stringify({ entitlementId }), now, now, a.claimId, allocationId),
    db
      .prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, ?, 'payment_allocated', ?, ? WHERE ${has}`)
      .bind(now, a.actor, a.claimId, JSON.stringify({ creditId: a.creditId, method: a.method, reason, allocationId }), allocationId),
    // MC-CUSTOMER-FLOW-AND-REPORTING-016A, TEMPORARY demonstration mode: one report email per confirmed influencer payment, queued
    // with the allocation (never without it) and sent by the outbox, so an email failure cannot touch the payment or the invitation.
    ...(influencerProgram && reportMode === 'per_payment'
      ? [
          db
            .prepare(
              `INSERT INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at) SELECT ?, 'influencer_report', ?, ?, ?, ?
               FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id WHERE a.id = ? AND e.pricing_basis = 'influencer1_link'`,
            )
            .bind(randomId('o_'), `influencer-report:${allocationId}`, JSON.stringify({ allocationId }), now, now, allocationId),
        ]
      : []),
    ...(terms
      ? [
          db
            .prepare(
              `INSERT INTO commission_earnings (id, allocation_id, enrollment_id, affiliate_id, gross_minor, commission_minor, company_share_minor, basis, earned_at, created_at)
               SELECT ?, a.id, a.enrollment_id, e.affiliate_id, ?, ?, ?, 'allocation', a.created_at, ? FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id
               WHERE a.id = ? AND e.pricing_basis = 'influencer1_link' AND e.affiliate_id IS NOT NULL AND e.price_minor = ?`,
            )
            .bind(randomId('ce_'), terms.grossMinor, terms.commissionMinor, terms.companyShareMinor, now, allocationId, terms.grossMinor),
        ]
      : []),
  ]);
  return results[before.length]!.meta.changes === 1 ? { allocationId, entitlementId } : null;
}

const OPEN = `status IN ('pending', 'review')`;
const AMONG = `id IN (SELECT value FROM json_each(?))`; // one parameter for any number of claims

/**
 * MC-038: true while every one of `ids` is still open. Placed BEFORE the claim UPDATE in the same batch (one serialized D1
 * transaction), it holds exactly when this batch is the one that decides the claims: no timestamp or snapshot involved.
 */
const stillOpen = (ids: string[]): Guard => ({ sql: `(SELECT count(*) FROM payment_claims WHERE ${AMONG} AND ${OPEN}) = ${ids.length}`, binds: [JSON.stringify(ids)] });

/**
 * 039A: decides a group of claims together with its records (audit, alert, notices), all or nothing, so the records name exactly the
 * claims this call changed. When another operation decided one of them meanwhile, nothing was written and the rest is decided as a
 * smaller group (a decided claim never opens again, so this ends). Returns the claims this call changed.
 */
async function decideGroup(env: Env, claimIds: string[], set: Guard, records: (ids: string[], when: Guard) => D1PreparedStatement[]): Promise<string[]> {
  const db = env.DB;
  let ids = claimIds;
  while (ids.length) {
    const when = stillOpen(ids);
    const results = await db.batch([...records(ids, when), db.prepare(`UPDATE payment_claims SET ${set.sql} WHERE ${AMONG} AND ${when.sql}`).bind(...set.binds, JSON.stringify(ids), ...when.binds)]);
    if (results.at(-1)!.meta.changes > 0) return ids;
    const open = (await db.prepare(`SELECT id FROM payment_claims WHERE ${AMONG} AND ${OPEN}`).bind(JSON.stringify(ids)).all<{ id: string }>()).results.map((r) => r.id);
    ids = ids.filter((id) => open.includes(id));
  }
  return [];
}

/** Returns the claims this call changed: a claim another operation already decided is left alone, with no audit or alert. */
function markReview(env: Env, claimIds: string[], reasons: string[]) {
  const reason = reasons.join(',');
  return decideGroup(env, claimIds, { sql: `status = 'review', review_reason = ?`, binds: [reason] }, (ids, when) => [
    auditStmt(env.DB, 'system', 'claim_review', ids.join(','), { reasons }, when),
    ...alertAdmins(env.DB, env, `review:${ids.join(',')}:${reason}`, `Claim(s) ${ids.join(', ')} need review: ${reason}. Use /claim <id>.`, when),
  ]);
}

export type MatchOutcome = 'approved' | 'review' | 'rejected' | 'awaiting_credit' | 'noop' | 'manual';

/**
 * MC-FINAL-OCR-011B. Ends verification attempts without a human: each open claim becomes `rejected` (decided_by system,
 * the reasons recorded) and, unless the customer is being answered inline, is told to try again. A rejected claim never
 * ends the enrollment: claims_one_open only counts pending/review, so the customer can submit again. Only claims that are
 * still open change; an approved claim, its allocation and its entitlement are never touched.
 * MC-038: the audit row, the customer notice and the admin alert are written only for a claim THIS call rejects (checked in
 * the same batch), so an operation acting on a stale view of a claim another one approved meanwhile leaves no trace.
 * Returns the claims this call changed.
 */
async function rejectAttempt(env: Env, claimIds: string[], reasons: string[], notify: boolean) {
  const db = env.DB;
  const reason = reasons.join(',');
  const owners = notify ? (await Promise.all(claimIds.map((id) => loadClaim(db, id)))).filter((c) => c !== null) : [];
  const loud = reasons.some((r) => ['competing_claim', 'conflicting_evidence', 'allocation_conflict'].includes(r));
  return decideGroup(env, claimIds, { sql: `status = 'rejected', review_reason = ?, decided_at = ?, decided_by = 'system'`, binds: [reason, nowIso()] }, (ids, when) => [
    auditStmt(db, 'system', 'claim_auto_rejected', ids.join(','), { reasons }, when),
    ...owners.filter((c) => ids.includes(c.id)).map((c) => queueRejectionNotice(db, c.telegram_user_id, c.id, reasons.includes('verification_timeout') ? 'verification_timeout' : 'claim_rejected', when)),
    ...(loud ? alertAdmins(db, env, `autoreject:${ids.join(',')}:${reason}`, `Claim(s) ${ids.join(', ')} were not approved automatically (${reason}). The customer was asked to try again. /claim <id> shows the evidence.`, when) : []),
  ]);
}

/**
 * Idempotent: safe to call from receipt-first and SMS-first paths, on retries and from the 1-minute sweep.
 * Automatic policy (default): everything that is not a verified, exact, unused, uncontested merchant payment ends the
 * attempt as `rejected`; nothing waits for a human. Emergency override (MANUAL_APPROVAL_OVERRIDE): the former review queue.
 */
export async function tryMatchClaim(env: Env, claimId: string, opts: { notify?: boolean } = {}): Promise<MatchOutcome> {
  const db = env.DB;
  const notify = opts.notify ?? true;
  const claim = await loadClaim(db, claimId);
  if (!claim || !['pending', 'review'].includes(claim.status) || claim.enrollment_status !== 'pending_payment') return 'noop';
  // A manual CBE case is decided only by an authorized reviewer (payments/manual.ts): no automatic allocation, no deadline,
  // whatever path calls this (submission, SMS-first, cron safety net, processor poll).
  if (claim.route === 'manual') return 'manual';
  const cfg = config(env);
  const manual = cfg.manualApprovalOverride;
  // MC-038: ends this attempt; when another operation decided the claim meanwhile (this view was stale), reports the claim's real state.
  const end = async (ids: string[], reasons: string[]): Promise<MatchOutcome> => {
    if ((manual ? await markReview(env, ids, reasons) : await rejectAttempt(env, ids, reasons, notify)).includes(claimId)) return manual ? 'review' : 'rejected';
    const now = await db.prepare('SELECT status FROM payment_claims WHERE id = ?').bind(claimId).first<{ status: string }>();
    return now?.status === 'approved' || now?.status === 'rejected' || now?.status === 'review' ? now.status : 'noop';
  };

  if (!manual) {
    // 120-second deadline (ATTEMPT_DEADLINE_MS): the attempt expires whether or not evidence turns up later (late results are rejected); the
    // merchant credit is untouched, so the customer's retry is matched at once. A claim left in review by an earlier
    // release has no reviewer any more: it is retired the same way.
    const late = clock.now() - Date.parse(await attemptStart(db, claim)) > ATTEMPT_DEADLINE_MS;
    if (claim.status === 'review' || late) return end([claimId], [claim.status === 'review' ? 'review_retired' : 'verification_timeout']);
  }

  const open = await db
    .prepare(`SELECT id, route FROM payment_claims WHERE provider = ? AND reference_norm = ? AND status IN ('pending', 'review')`)
    .bind(claim.provider, claim.reference_norm)
    .all<{ id: string; route: string | null }>();
  if (open.results.length > 1) {
    // Two registrants claim one reference: someone copied a receipt. Never auto-pick. A reviewer's case among them stays with the reviewer.
    return end(open.results.filter((r) => r.route !== 'manual').map((r) => r.id), [manual ? 'duplicate_claim_for_reference' : 'competing_claim']);
  }

  const credit = await db
    .prepare('SELECT * FROM incoming_credits WHERE provider = ? AND reference_norm = ?')
    .bind(claim.provider, claim.reference_norm)
    .first<Parameters<typeof evaluateMatch>[1] & { id: string; source: string; device_id: string | null }>();
  if (!credit) return 'awaiting_credit';
  if (claim.status === 'review') return 'review'; // already with a human (override only)

  const receipt = claim.receipt_job_id ? await db.prepare(`SELECT result FROM receipt_jobs WHERE id = ? AND status = 'done'`).bind(claim.receipt_job_id).first<{ result: string | null }>() : null;
  const read = receipt?.result ? (JSON.parse(receipt.result) as { amountMinor?: number; totalMinor?: number }) : null;
  const decision = evaluateMatch(claim, credit, {
    expectedAmountMinor: claim.price_minor,
    enrollmentCreatedAt: claim.enrollment_created_at,
    receivingAccounts: cfg.receivingAccounts,
    allowedTemplates: cfg.allowedTemplates,
    autoMatchEnabled: await autoMatchEnabled(env, claim.provider),
    allowSynthetic: cfg.allowSynthetic,
    windowHours: cfg.windowHours,
    otherOpenClaimsForReference: 0,
    accountEstablished: credit.source === 'device' && !credit.account_ref && !!(await activeAssociation(env, credit.device_id, credit.provider)),
    referenceRedemption: cfg.referenceRedemption,
    receiptReasons: receiptEvidenceReasons(claim.price_minor, read || claim.receipt_status ? { amountMinor: read?.amountMinor, totalMinor: read?.totalMinor, status: claim.receipt_status } : null),
  });
  if (decision.kind === 'auto') {
    let why = 'allocation_conflict';
    try {
      if (await allocate(env, { claimId, creditId: credit.id, method: 'auto', actor: 'system', reason: cfg.referenceRedemption ? 'exact_match_reference_redemption' : 'exact_match_payer_bound' })) return 'approved';
    } catch (e) {
      // Guard trigger / unique refused (race or changed state), or the merchant transaction is disputed.
      if ((e as Error).message === MERCHANT_DISPUTED) why = 'conflicting_evidence';
    }
    return end([claimId], [manual ? 'allocation_conflict' : why]);
  }
  return end([claimId], decision.reasons);
}

/**
 * MC-FINAL-RELEASE-012 (WO-06): the absolute deadline counts from acceptance of the verification attempt. A claim the
 * receipt reader created inherits the receipt job's start, so reading and the evidence wait share one deadline (120 s). The
 * same file sent again later (a reused job) is a new attempt: then the claim's own time counts. 039C: also when the first
 * attempt ended early, inside its 120 s: only the job's first claim shares the job's clock.
 */
async function attemptStart(db: D1Database, claim: { created_at: string; entry_method: string | null; receipt_job_id: string | null }) {
  if (claim.entry_method !== 'receipt' || !claim.receipt_job_id) return claim.created_at;
  const job = await db
    .prepare('SELECT created_at FROM receipt_jobs j WHERE id = ? AND NOT EXISTS (SELECT 1 FROM payment_claims p WHERE p.receipt_job_id = j.id AND p.created_at < ?)')
    .bind(claim.receipt_job_id, claim.created_at)
    .first<{ created_at: string }>();
  return job && Date.parse(claim.created_at) - Date.parse(job.created_at) <= ATTEMPT_DEADLINE_MS ? job.created_at : claim.created_at;
}

/** Ends open claims whose deadline (120 s) is over (and retires review leftovers) when no human queue exists. Cron and processor polls. */
export async function expireClaimAttempts(env: Env): Promise<number> {
  if (config(env).manualApprovalOverride) return 0;
  const cutoff = new Date(clock.now() - ATTEMPT_DEADLINE_MS).toISOString();
  const due = await env.DB.prepare(
    `SELECT p.id FROM payment_claims p LEFT JOIN receipt_jobs j ON j.id = p.receipt_job_id AND p.entry_method = 'receipt'
     WHERE p.status IN ('pending', 'review') AND (p.route IS NULL OR p.route <> 'manual') AND (p.status = 'review' OR p.created_at < ? OR j.created_at < ?) LIMIT 50`,
  )
    .bind(cutoff, cutoff)
    .all<{ id: string }>();
  let n = 0;
  for (const c of due.results) if ((await tryMatchClaim(env, c.id)) === 'rejected') n++;
  return n;
}

const REASON_MIN = 8;

export async function approveWithCredit(env: Env, actor: string, claimId: string, reason: string): Promise<string> {
  const off = await manualGate(env, actor, 'approve');
  if (off) return off;
  if (reason.length < REASON_MIN) return 'A reason (8+ characters) naming the merchant evidence and payer check is required.';
  const claim = await loadClaim(env.DB, claimId);
  if (!claim || !['pending', 'review'].includes(claim.status)) return 'Claim not found or not open.';
  const credit = await env.DB.prepare('SELECT id, status FROM incoming_credits WHERE provider = ? AND reference_norm = ?')
    .bind(claim.provider, claim.reference_norm)
    .first<{ id: string; status: string }>();
  if (!credit) return 'No recorded credit with this provider+reference. Verify in the merchant statement, then use /approve_statement.';
  try {
    const r = await allocate(env, { claimId, creditId: credit.id, method: 'manual', actor, reason });
    return r ? `Approved ${claimId}. Entitlement ${r.entitlementId}; invite queued.` : 'Not approved: claim no longer open.';
  } catch (e) {
    if ((e as Error).message === WRONG_RECIPIENT) return WRONG_RECIPIENT_TEXT;
    if ((e as Error).message === UNKNOWN_RECIPIENT) return UNKNOWN_RECIPIENT_TEXT;
    return 'Refused by allocation guard: credit already used/reversed, or amount/reference/provider differ from the order.';
  }
}

const STATEMENT_USAGE = 'Usage: /approve_statement <claimId> <amount seen in the statement, ETB> <reason>. The amount you type is recorded as the credit; it is never taken from the order.';

/**
 * Reviewer confirmed the credit in the authoritative merchant statement/app (device had no SMS). AUD-02: the reviewer
 * states the amount they saw; it is recorded as the credit and must equal the order price (under/overpayment has no
 * approved policy yet, so a different amount is refused, never approved). occurred_at is the review time, which the
 * source 'manual_statement' marks; the statement date belongs in the reason until a date argument is approved.
 */
export async function approveFromStatement(env: Env, actor: string, claimId: string, statementAmount: string, reason: string): Promise<string> {
  const off = await manualGate(env, actor, 'approve_statement');
  if (off) return off;
  const seen = parseEtbToMinor(statementAmount.replace(/(?:ETB|birr)$/i, ''));
  if (!seen) return STATEMENT_USAGE;
  if (reason.length < REASON_MIN) return 'A reason (8+ characters) naming the statement entry and payer check is required.';
  const claim = await loadClaim(env.DB, claimId);
  if (!claim || !['pending', 'review'].includes(claim.status)) return 'Claim not found or not open.';
  if (seen !== claim.price_minor)
    return `Not approved: the statement amount (${seen / 100} ETB) differs from the order price (${claim.price_minor / 100} ETB). There is no approved under/overpayment policy; leave the claim in review or /reject it.`;
  // WO-215: the phone already recorded this credit but without a receiving account. The statement check confirms it.
  const device = await env.DB.prepare(`SELECT id, amount_minor, status FROM incoming_credits WHERE provider = ? AND reference_norm = ? AND source = 'device' AND account_ref IS NULL`)
    .bind(claim.provider, claim.reference_norm)
    .first<{ id: string; amount_minor: number; status: string }>();
  if (device) {
    if (device.status !== 'available' || device.amount_minor !== seen) return 'Refused: the recorded device credit is already used/reversed, or its amount differs from the statement amount you typed.';
    try {
      const r = await allocate(env, { claimId, creditId: device.id, method: 'manual', actor, reason: `statement ${seen / 100} ETB confirms device credit without account: ${reason}`, statementVerified: true });
      return r ? `Approved ${claimId} from statement (device credit ${device.id}). Entitlement ${r.entitlementId}; invite queued.` : 'Not approved: claim no longer open.';
    } catch {
      return 'Refused by allocation guard: credit already used/reversed, or amount/reference/provider differ from the order.';
    }
  }
  const creditId = randomId('k_');
  const now = nowIso();
  const insertCredit = env.DB.prepare(
    `INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at, recorded_by)
     VALUES (?, 'manual_statement', ?, ?, ?, 'ETB', ?, ?, ?)`,
  ).bind(creditId, claim.provider, claim.reference_norm, seen, now, now, actor);
  try {
    const r = await allocate(env, { claimId, creditId, method: 'manual', actor, reason: `statement ${seen / 100} ETB: ${reason}` }, [insertCredit]);
    return r ? `Approved ${claimId} from statement. Entitlement ${r.entitlementId}; invite queued.` : 'Not approved: claim no longer open.';
  } catch {
    return 'Refused: a credit with this reference is already recorded (use /approve), or the amount differs from the order.';
  }
}

/**
 * A credit recorded without a provider reference (CBE incoming SMS) is linked to a claim by a reviewer who
 * checked the merchant statement. One atomic batch: the placeholder reference becomes the claim's reference
 * (trigger: only once, only while available), then the normal guarded allocation runs. Any refusal rolls back.
 */
export async function linkCredit(env: Env, actor: string, claimId: string, creditId: string, reason: string): Promise<string> {
  const off = await manualGate(env, actor, 'link_credit');
  if (off) return off;
  if (reason.length < REASON_MIN) return 'A reason (8+ characters) naming the statement entry and payer check is required.';
  const claim = await loadClaim(env.DB, claimId);
  if (!claim || !['pending', 'review'].includes(claim.status)) return 'Claim not found or not open.';
  const credit = await env.DB.prepare('SELECT reference_norm, status FROM incoming_credits WHERE id = ?').bind(creditId).first<{ reference_norm: string; status: string }>();
  if (!credit || !isUnresolvedReference(credit.reference_norm) || credit.status !== 'available') return 'Credit not found, already linked, or it has its own reference (use /approve).';
  const resolve = env.DB.prepare(
    `UPDATE incoming_credits SET reference_norm = ? WHERE id = ? AND status = 'available' AND provider = ? AND amount_minor = ? AND reference_norm LIKE 'RCPTX%'`,
  ).bind(claim.reference_norm, creditId, claim.provider, claim.price_minor);
  try {
    const r = await allocate(env, { claimId, creditId, method: 'manual', actor, reason: `linked unresolved credit: ${reason}`, statementVerified: true }, [resolve]);
    return r ? `Linked ${creditId} to ${claimId} and approved. Entitlement ${r.entitlementId}; invite queued.` : 'Not approved: claim no longer open.';
  } catch (e) {
    if ((e as Error).message === WRONG_RECIPIENT) return WRONG_RECIPIENT_TEXT;
    return 'Refused: provider or amount differ from the order, or that reference is already recorded on another credit.';
  }
}

/** Unresolved credits that could belong to a claim: same provider and exact order amount. Candidates only. */
export async function unresolvedCandidates(db: D1Database, provider: string, amountMinor: number) {
  const rows = await db
    .prepare(`SELECT id, amount_minor, account_ref, occurred_at, time_source, synthetic FROM incoming_credits WHERE status = 'available' AND reference_norm LIKE 'RCPTX%' AND provider = ? AND amount_minor = ? ORDER BY occurred_at DESC LIMIT 10`)
    .bind(provider, amountMinor)
    .all<{ id: string; amount_minor: number; account_ref: string | null; occurred_at: string; time_source: string | null; synthetic: number }>();
  return rows.results;
}

export async function rejectClaim(env: Env, actor: string, claimId: string, reason: string): Promise<string> {
  if (reason.length < REASON_MIN) return 'A reason (8+ characters) is required.';
  const claim = await loadClaim(env.DB, claimId);
  if (!claim) return 'Claim not found.';
  if (!['pending', 'review'].includes(claim.status)) return `Claim is ${claim.status}; nothing changed.`;
  const db = env.DB;
  const r = await db.batch([
    auditStmt(db, actor, 'claim_rejected', claimId, { reason }, stillOpen([claimId])), // MC-039A: no notice for a claim approved meanwhile
    queueRejectionNotice(db, claim.telegram_user_id, claimId, 'claim_rejected', stillOpen([claimId])),
    db
      .prepare(`UPDATE payment_claims SET status = 'rejected', review_reason = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status IN ('pending', 'review')`)
      .bind(reason, nowIso(), actor, claimId),
  ]);
  return r[2]!.meta.changes === 1 ? `Rejected ${claimId}.` : 'Claim was not open; nothing changed.';
}

/** Refund is executed outside the system (no automated refunds); this records it and revokes access. */
export async function recordRefund(env: Env, actor: string, enrollmentId: string, reason: string): Promise<string> {
  if (reason.length < REASON_MIN) return 'A reason (8+ characters) is required.';
  const db = env.DB;
  const enrollment = await db.prepare('SELECT status FROM enrollments WHERE id = ?').bind(enrollmentId).first<{ status: string }>();
  if (enrollment?.status !== 'paid') return 'Enrollment not found or not paid; nothing changed.';
  const links = await db
    .prepare(`SELECT i.id, i.invite_link FROM invites i JOIN entitlements t ON t.id = i.entitlement_id WHERE t.enrollment_id = ? AND i.status = 'active'`)
    .bind(enrollmentId)
    .all<{ id: string; invite_link: string }>();
  const r = await db.batch([
    db.prepare(`UPDATE enrollments SET status = 'refunded', refunded_at = ? WHERE id = ? AND status = 'paid'`).bind(nowIso(), enrollmentId),
    db.prepare(`UPDATE entitlements SET status = 'revoked', revoked_at = ? WHERE enrollment_id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM enrollments WHERE id = ? AND status = 'refunded')`).bind(nowIso(), enrollmentId, enrollmentId),
    db.prepare(`UPDATE invites SET status = 'revoked' WHERE status IN ('creating', 'active') AND entitlement_id IN (SELECT id FROM entitlements WHERE enrollment_id = ? AND status = 'revoked')`).bind(enrollmentId),
    ...links.results.map((l) => outboxStmt(db, 'revoke_link', `revoke:${l.id}`, { inviteLink: l.invite_link })),
    // WO-169: the earning is kept and put on hold (refund/commission policy is undecided), never deleted or paid out.
    db.prepare(`UPDATE commission_earnings SET status = 'on_hold', hold_reason = 'refund_recorded' WHERE enrollment_id = ? AND status = 'earned' AND EXISTS (SELECT 1 FROM enrollments WHERE id = ? AND status = 'refunded')`).bind(enrollmentId, enrollmentId),
    auditStmt(db, actor, 'refund_recorded', enrollmentId, { reason }),
  ]);
  if (r[0]!.meta.changes !== 1) return 'Enrollment not found or not paid; nothing changed.';
  return `Refund recorded for ${enrollmentId}; entitlement revoked, open invite links revoked. Removing an already-joined subscriber is a manual action by a channel administrator in Telegram; the bot does not remove members (policy Q40).`;
}

/** SMS-first path: a new credit may complete claims that were waiting for it. */
export async function onCreditRecorded(env: Env, provider: string, referenceNorm: string) {
  const claims = await env.DB.prepare(`SELECT id FROM payment_claims WHERE provider = ? AND reference_norm = ? AND status = 'pending'`)
    .bind(provider, referenceNorm)
    .all<{ id: string }>();
  for (const c of claims.results) await tryMatchClaim(env, c.id);
}

export async function reverseCredit(env: Env, actor: string, provider: string, referenceNorm: string): Promise<'reversed' | 'duplicate' | 'unknown'> {
  const db = env.DB;
  const credit = await db.prepare('SELECT id, status FROM incoming_credits WHERE provider = ? AND reference_norm = ?')
    .bind(provider, referenceNorm)
    .first<{ id: string; status: string }>();
  if (!credit) {
    await db.batch([
      auditStmt(db, actor, 'reversal_unknown_credit', `${provider}:${referenceNorm}`),
      ...alertAdmins(db, env, `reversal-unknown:${provider}:${referenceNorm}`, `Reversal notice for unknown ${provider} reference ending ${referenceNorm.slice(-4)}. Check the merchant statement.`),
    ]);
    return 'unknown';
  }
  if (credit.status === 'reversed') return 'duplicate';
  const wasAllocated = credit.status === 'allocated';
  const r = await db.batch([
    db.prepare(`UPDATE incoming_credits SET status = 'reversed' WHERE id = ? AND status = ?`).bind(credit.id, credit.status),
    auditStmt(db, actor, 'credit_reversed', credit.id, { wasAllocated }),
    db.prepare(`UPDATE commission_earnings SET status = 'on_hold', hold_reason = 'credit_reversed' WHERE status = 'earned' AND allocation_id IN (SELECT id FROM allocations WHERE credit_id = ?)`).bind(credit.id),
    ...(wasAllocated
      ? alertAdmins(db, env, `reversal:${credit.id}`, `ALLOCATED credit ${credit.id} (${provider}, ref …${referenceNorm.slice(-4)}) was REVERSED. Decide refund/removal manually; access was not changed automatically.`)
      : []),
  ]);
  // shortcut: audit/alert rows of a lost race stay (harmless); the retry records the true prior status.
  if (r[0]!.meta.changes !== 1) return reverseCredit(env, actor, provider, referenceNorm);
  return 'reversed';
}

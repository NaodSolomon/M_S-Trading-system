// MC-FINAL-SMS-006. Matches a customer's claim (with its receipt evidence) to independently received merchant SMS
// candidates on amount, date and payer name. It is ADVISORY: it writes an audit row and tells the administrators, nothing
// else. It never changes a claim, creates a credit, allocates, recognizes revenue, creates a commission or grants access;
// approval stays /approve_statement (or /approve with a recorded credit) after a human checks the merchant statement.
import { addisDateOf, compareByReference, compareEvidence, parseMerchantSms, parsePrintedDate, type ClaimEvidence, type Comparison, type MerchantProvider, type SmsEvidence } from '@mc/domain';
import { alertAdmins, auditStmt, config, type Env } from '../core.ts';
import { jobFields } from '../receipts/index.ts';
import { activeAssociation } from '../merchant/association.ts';
import { lookupMerchantTransaction } from '../merchant/index.ts';

export type MatchOutcome = 'unique' | 'multiple' | 'none' | 'conflicting' | 'missing';
/**
 * MC-FINAL-PAYMENT-010 (WO-15). 1: reference + provider + exact amount + verified merchant-account evidence (CBE official
 * receipt corroborating the SMS, or a Telebirr SMS from a device with an active account association). 2: amount, date and
 * payer name agree. 3: partial, ambiguous or conflicting evidence. 4: no merchant evidence. Advisory, like the match.
 */
export type MatchPriority = 1 | 2 | 3 | 4;
export interface CandidateResult {
  candidateId: string;
  comparison: Comparison;
}
export interface SmsMatch {
  claimId: string;
  /** reference: the shared transaction reference identified the candidate (Telebirr); fields: amount, date and payer name did;
   * merchant: a CBE merchant transaction (official receipt corroborating the SMS) carries the claim's reference. */
  basis: 'reference' | 'fields' | 'merchant';
  outcome: MatchOutcome;
  priority: MatchPriority;
  /** The receiving account is established by merchant evidence (receipt + SMS, or an active device association). */
  accountVerified: boolean;
  candidates: CandidateResult[];
  claimMissing: string[];
}

interface ClaimRow {
  id: string;
  enrollment_id: string;
  provider: string;
  amount_minor: number;
  price_minor: number;
  status: string;
  receipt_job_id: string | null;
  receipt_amount_minor: number | null;
  reference_norm: string;
}
interface CandidateRow {
  id: string;
  device_id?: string;
  provider: MerchantProvider;
  body: string;
  occurred_at: string;
  amount_minor: number | null;
}

/** What the customer's receipt said, from the finished receipt job (kept for the job retention period). */
export async function claimEvidence(env: Env, c: ClaimRow): Promise<ClaimEvidence> {
  const fields = await jobFields(env.DB, c.receipt_job_id);
  const f = fields as (typeof fields & { payerName?: string }) | null;
  return {
    provider: c.provider as MerchantProvider,
    priceMinor: c.price_minor,
    receiptAmountMinor: c.receipt_amount_minor ?? f?.amountMinor ?? null,
    receiptDate: parsePrintedDate(f?.occurredAt),
    receiptPayerName: f?.payerName ?? null,
  };
}

export function smsEvidence(body: string, provider: MerchantProvider, receivedAtIso: string): SmsEvidence {
  const x = parseMerchantSms(body, provider);
  const printed = parsePrintedDate(x.printedDateTime);
  // Telebirr prints a transaction date; CBE does not, so the authenticated phone's reception instant is the provisional date.
  const reception = addisDateOf(receivedAtIso);
  // The phone's reception time anchors a printed day/month reading: a transaction cannot be more than a day from its own SMS.
  const near = (d: string) => !!reception && Math.abs(Date.parse(`${d}T00:00:00Z`) - Date.parse(`${reception}T00:00:00Z`)) <= 86400_000;
  const anchored = printed ? (printed.dates.filter(near).length >= 1 ? { dates: printed.dates.filter(near), ambiguous: printed.dates.filter(near).length > 1 } : printed) : null;
  return {
    provider,
    direction: x.direction,
    amountMinor: x.amountMinor,
    payerName: x.payerName,
    receiverSuffix: x.receiverSuffix,
    dateKind: provider === 'telebirr' && anchored ? 'transaction' : 'reception',
    date: provider === 'telebirr' ? anchored : reception ? { dates: [reception], ambiguous: false } : null,
    receivedAtIso,
  };
}

const configuredSuffix = (env: Env, provider: string) => config(env).receivingAccounts.find((a) => a.startsWith(`${provider}:`))?.split(':')[1] ?? null;

async function pendingCandidates(env: Env, provider: string): Promise<CandidateRow[]> {
  const rows = await env.DB.prepare(`SELECT id, provider, body, occurred_at, amount_minor FROM sms_candidates WHERE verification_status = 'pending' AND body IS NOT NULL AND provider = ? ORDER BY occurred_at DESC LIMIT 50`)
    .bind(provider)
    .all<CandidateRow>();
  return rows.results;
}

/** Compares one claim with every waiting SMS candidate of its provider and classifies the result. */
export async function matchClaim(env: Env, claimId: string): Promise<SmsMatch | null> {
  const c = await env.DB.prepare(
    `SELECT p.id, p.enrollment_id, p.provider, p.amount_minor, e.price_minor, p.status, p.receipt_job_id, p.receipt_amount_minor, p.reference_norm
     FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.id = ?`,
  )
    .bind(claimId)
    .first<ClaimRow>();
  if (!c || !['pending', 'review'].includes(c.status)) return null;
  const merchant = c.provider === 'cbe' ? await matchByMerchantTransaction(env, c) : null;
  if (merchant) return merchant;
  const evidence = await claimEvidence(env, c);
  const byReference = c.provider === 'telebirr' ? await matchByReference(env, c, evidence) : null;
  if (byReference) return byReference;
  const claimMissing = [!evidence.receiptPayerName && 'receipt_payer_name', !evidence.receiptDate && 'receipt_date', evidence.receiptAmountMinor === null && 'receipt_amount'].filter(Boolean) as string[];
  const suffix = configuredSuffix(env, c.provider);
  const candidates = (await pendingCandidates(env, c.provider)).map((k) => ({ candidateId: k.id, comparison: compareEvidence(evidence, smsEvidence(k.body, k.provider, k.occurred_at), suffix) }));
  const sameAmount = candidates.filter((k) => !k.comparison.reasons.includes('sms_amount_differs_from_price') && !k.comparison.reasons.includes('sms_amount_missing') && !k.comparison.reasons.includes('not_incoming'));
  const matches = sameAmount.filter((k) => k.comparison.verdict === 'match');
  let outcome: MatchOutcome;
  if (matches.length > 1) outcome = 'multiple';
  else if (matches.length === 1) outcome = (await competingClaims(env, c, matches[0]!.candidateId)) ? 'multiple' : 'unique';
  else if (sameAmount.some((k) => k.comparison.verdict === 'conflict')) outcome = 'conflicting';
  else if (sameAmount.length) outcome = 'missing';
  else outcome = 'none';
  return withPriority({ claimId, basis: 'fields', outcome, candidates: sameAmount, claimMissing, accountVerified: false });
}

function withPriority(m: Omit<SmsMatch, 'priority'>): SmsMatch {
  const priority: MatchPriority = m.outcome === 'none' ? 4 : m.outcome !== 'unique' ? 3 : m.basis === 'fields' ? 2 : m.accountVerified ? 1 : 3;
  return { ...m, priority };
}

const rivalClaim = (env: Env, c: ClaimRow) =>
  env.DB.prepare(`SELECT 1 FROM payment_claims WHERE provider = ? AND reference_norm = ? AND enrollment_id <> ? AND status IN ('pending', 'review', 'approved') LIMIT 1`).bind(c.provider, c.reference_norm, c.enrollment_id).first();

/**
 * CBE (WO-09): the merchant transaction recorded for the claim's reference, whether its SMS and receipt arrived before or
 * after the claim (historical lookup, no new SMS needed). Only a corroborated, enriched, unallocated transaction whose
 * amount equals the frozen price is a match; the customer's reference only searches, it never creates evidence.
 */
async function matchByMerchantTransaction(env: Env, c: ClaimRow): Promise<SmsMatch | null> {
  const m = await lookupMerchantTransaction(env, 'cbe', c.reference_norm);
  if (!m) return null;
  const conflict: string[] = [];
  const missing: string[] = [];
  if (m.allocation === 'allocated' || m.allocation === 'reversed') conflict.push('reference_already_allocated');
  if (['conflict', 'ineligible', 'rejected'].includes(m.verification)) conflict.push(`merchant_transaction_${m.verification}`);
  else if (m.verification !== 'corroborated' || m.enrichment !== 'enriched') missing.push(`merchant_transaction_${m.verification === 'pending' ? 'not_yet_read' : m.verification}`);
  if (m.amountMinor !== null && (m.amountMinor !== c.price_minor || (c.receipt_amount_minor !== null && c.receipt_amount_minor !== m.amountMinor))) conflict.push('amount_differs_from_price');
  const fields: Comparison['fields'] = {
    provider: 'ok',
    direction: 'ok',
    amount: m.amountMinor === null ? 'missing' : conflict.includes('amount_differs_from_price') ? 'mismatch' : 'ok',
    date: m.transactionAt ? 'ok' : 'missing',
    name: 'missing', // not compared: the reference, amount and account decide; the receipt-side payer name is optional
    receivingAccount: m.verification === 'corroborated' ? 'ok' : 'missing',
  };
  const reasons = [...conflict, ...missing];
  const verdict = conflict.length ? 'conflict' : missing.length ? 'incomplete' : 'match';
  const outcome: MatchOutcome = conflict.length ? 'conflicting' : missing.length ? 'missing' : (await rivalClaim(env, c)) ? 'multiple' : 'unique';
  return withPriority({ claimId: c.id, basis: 'merchant', outcome, candidates: [{ candidateId: m.id, comparison: { verdict, fields, reasons } }], claimMissing: [], accountVerified: m.verification === 'corroborated' });
}

/**
 * Telebirr: the transaction reference is the primary key. Needs no receipt-side payer name. Searches the merchant SMS evidence already
 * stored (whether it arrived before or after the claim) and checks the exact amount and incoming direction; date and name only when both
 * sides carry them. Never a state change: the receiving account cannot be verified from this SMS, so approval stays a statement check.
 */
async function matchByReference(env: Env, c: ClaimRow, evidence: ClaimEvidence): Promise<SmsMatch | null> {
  const rows = await env.DB.prepare(`SELECT id, device_id, provider, body, occurred_at, amount_minor FROM sms_candidates WHERE verification_status = 'pending' AND body IS NOT NULL AND provider = ? AND reference_norm = ? LIMIT 10`)
    .bind(c.provider, c.reference_norm)
    .all<CandidateRow>();
  if (!rows.results.length) return null;
  const suffix = configuredSuffix(env, c.provider);
  let candidates: CandidateResult[] = rows.results.map((k) => ({ candidateId: k.id, comparison: compareByReference(evidence, smsEvidence(k.body, k.provider, k.occurred_at), suffix) }));
  // The same SMS delivered twice (two event ids) is one transaction; different amounts under one reference are a conflict.
  const amounts = new Set(rows.results.map((k) => k.amount_minor));
  if (amounts.size === 1) candidates = candidates.slice(0, 1);
  else candidates.forEach((k) => (k.comparison = { ...k.comparison, verdict: 'conflict', reasons: [...k.comparison.reasons, 'same_reference_different_amounts'] }));
  const allocated = await env.DB.prepare(`SELECT 1 FROM incoming_credits WHERE provider = ? AND reference_norm = ? AND status IN ('allocated', 'reversed')`).bind(c.provider, c.reference_norm).first();
  if (allocated) candidates.forEach((k) => (k.comparison = { ...k.comparison, verdict: 'conflict', reasons: [...k.comparison.reasons, 'reference_already_allocated'] }));
  const rival = await rivalClaim(env, c);
  const ok = candidates.every((k) => k.comparison.verdict === 'match');
  const outcome: MatchOutcome = candidates.some((k) => k.comparison.verdict === 'conflict') ? 'conflicting' : rival ? 'multiple' : ok ? 'unique' : 'missing';
  // WO-13: the SMS prints no receiving account; an active owner-verified association of the reporting device establishes it.
  const devices = new Set(rows.results.map((k) => k.device_id));
  const accountVerified = devices.size === 1 && !!(await activeAssociation(env, rows.results[0]!.device_id, c.provider));
  return withPriority({ claimId: c.id, basis: 'reference', outcome, candidates, claimMissing: [], accountVerified });
}

/** Another open claim of the same provider and price that this SMS would match just as well: the choice is for a human. */
async function competingClaims(env: Env, c: ClaimRow, candidateId: string): Promise<boolean> {
  const others = await env.DB.prepare(
    `SELECT p.id, p.enrollment_id, p.provider, p.amount_minor, e.price_minor, p.status, p.receipt_job_id, p.receipt_amount_minor, p.reference_norm
     FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id
     WHERE p.status IN ('pending', 'review') AND p.provider = ? AND e.price_minor = ? AND p.enrollment_id <> ? LIMIT 20`,
  )
    .bind(c.provider, c.price_minor, c.enrollment_id)
    .all<ClaimRow>();
  const k = await env.DB.prepare(`SELECT provider, body, occurred_at FROM sms_candidates WHERE id = ?`).bind(candidateId).first<{ provider: MerchantProvider; body: string; occurred_at: string }>();
  if (!k?.body) return false;
  const sms = smsEvidence(k.body, k.provider, k.occurred_at);
  for (const o of others.results) if (compareEvidence(await claimEvidence(env, o), sms, configuredSuffix(env, o.provider)).verdict === 'match') return true;
  return false;
}

/** Records a non-trivial result once (audit row, administrator alert); never a state change. */
export async function recordMatch(env: Env, m: SmsMatch | null): Promise<void> {
  if (!m || m.outcome === 'none') return;
  const ids = m.candidates.filter((k) => k.comparison.verdict !== 'conflict' || m.outcome === 'conflicting').map((k) => k.candidateId).sort();
  if (m.basis === 'reference' && m.outcome === 'missing') return;
  // The official receipt is still being read: its completion runs the match again (merchant/index.ts afterCredit / failure alert).
  if (m.basis === 'merchant' && m.candidates.some((k) => k.comparison.reasons.includes('merchant_transaction_not_yet_read'))) return;
  const key = `smsmatch:${m.claimId}:${m.outcome}:${ids.join('+')}`;
  const why = m.candidates.flatMap((k) => k.comparison.reasons).join(', ');
  const text = {
    unique:
      m.basis === 'merchant'
        ? `P1 claim ${m.claimId}: CBE merchant transaction ${ids[0]} (official receipt agrees with the merchant SMS on reference, amount and receiving account) has this reference and the exact price. Review the claim, then /approve.`
        : m.basis === 'reference' && m.accountVerified
          ? `P1 claim ${m.claimId}: Telebirr SMS candidate ${ids[0]} carries the same transaction number and the exact amount, from a device with a verified receiving-account association. After your check: /sms_accept ${ids[0]} <reason>, then /approve.`
          : m.basis === 'reference'
            ? `Claim ${m.claimId}: Telebirr SMS candidate ${ids[0]} carries the same transaction number and the exact amount. The SMS prints no receiving account, so /approve is not possible: check the merchant statement, then /approve_statement.`
            : `Claim ${m.claimId}: ONE merchant SMS candidate (${ids[0]}) agrees on amount, date and payer name. This only identifies a candidate: check the merchant statement, then /approve_statement.`,
    multiple: `Claim ${m.claimId}: several claims or SMS candidates fit (${ids.join(', ')}); another claim uses the same reference. Manual review only.`,
    conflicting:
      m.basis === 'merchant'
        ? `Claim ${m.claimId}: CBE merchant transaction ${ids.join(', ')} carries this reference but cannot match (${why}). Manual review.`
        : `Claim ${m.claimId}: SMS candidate(s) ${ids.join(', ')} have the same amount but differ on date, payer name or account. Manual review.`,
    missing: `Claim ${m.claimId}: the evidence lacks ${[...m.claimMissing, ...m.candidates.flatMap((k) => k.comparison.reasons.filter((r) => /missing|ambiguous|midnight/.test(r)))].join(', ') || 'a field'}; not matched. Manual review.`,
    none: '',
  }[m.outcome];
  await env.DB.batch([auditStmt(env.DB, 'system', 'sms_match', m.claimId, { outcome: m.outcome, basis: m.basis, priority: m.priority, candidates: ids }), ...alertAdmins(env.DB, env, key, text)]);
}

/** Best effort after a claim or a candidate arrives: matching must never block or fail the flow that triggered it. */
export async function matchAndRecord(env: Env, claimId: string): Promise<void> {
  if (!config(env).manualApprovalOverride) return; // MC-FINAL-OCR-011B: the advisory lines exist for a human reviewer; automatic verification has none
  try {
    await recordMatch(env, await matchClaim(env, claimId));
  } catch {
    // advisory only
  }
}
export async function matchOpenClaims(env: Env, provider: string): Promise<void> {
  try {
    const open = await env.DB.prepare(`SELECT id FROM payment_claims WHERE status IN ('pending', 'review') AND provider = ? ORDER BY created_at DESC LIMIT 20`).bind(provider).all<{ id: string }>();
    for (const c of open.results) await matchAndRecord(env, c.id);
  } catch {
    // advisory only
  }
}

/** One line for /claim and /sms_candidates. */
export function describeMatch(m: SmsMatch | null): string | null {
  if (!m) return null;
  if (m.outcome === 'none') return 'SMS match: no waiting SMS candidate with this amount.';
  const ids = m.candidates.map((k) => k.candidateId).join(', ');
  const fields = (k: CandidateResult) =>
    Object.entries(k.comparison.fields)
      .filter(([n]) => (m.basis === 'fields' ? ['amount', 'date', 'name'] : ['amount', 'receivingAccount']).includes(n))
      .map(([n, s]) => `${n} ${n === 'receivingAccount' && m.accountVerified ? 'verified' : n === 'receivingAccount' && s === 'missing' ? 'unverifiable' : s}`)
      .join(', ');
  const detail = m.candidates.slice(0, 3).map((k) => `${k.candidateId} [${fields(k)}${k.comparison.reasons.length ? `; ${k.comparison.reasons.join(', ')}` : ''}]`).join(' | ');
  const basis = { reference: 'transaction reference', fields: 'amount, date and name', merchant: 'CBE merchant transaction (receipt + SMS)' }[m.basis];
  return `P${m.priority} SMS match by ${basis} (${m.outcome}${m.outcome === 'unique' ? `: ${ids}` : ''}): ${detail || m.claimMissing.join(', ') + ' missing'}. A candidate is not a payment: verify in the merchant statement.`;
}

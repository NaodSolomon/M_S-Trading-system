// MC-FINAL-SMS-006. Matches a customer's claim (with its receipt evidence) to independently received merchant SMS
// candidates on amount, date and payer name. It is ADVISORY: it writes an audit row and tells the administrators, nothing
// else. It never changes a claim, creates a credit, allocates, recognizes revenue, creates a commission or grants access;
// approval stays /approve_statement (or /approve with a recorded credit) after a human checks the merchant statement.
import { addisDateOf, compareByReference, compareEvidence, parseMerchantSms, parsePrintedDate, type ClaimEvidence, type Comparison, type MerchantProvider, type SmsEvidence } from '@mc/domain';
import { alertAdmins, auditStmt, config, type Env } from '../core.ts';
import { jobFields } from '../receipts/index.ts';

export type MatchOutcome = 'unique' | 'multiple' | 'none' | 'conflicting' | 'missing';
export interface CandidateResult {
  candidateId: string;
  comparison: Comparison;
}
export interface SmsMatch {
  claimId: string;
  /** reference: the shared transaction reference identified the candidate (Telebirr); fields: amount, date and payer name did. */
  basis: 'reference' | 'fields';
  outcome: MatchOutcome;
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
  return { claimId, basis: 'fields', outcome, candidates: sameAmount, claimMissing };
}

/**
 * Telebirr: the transaction reference is the primary key. Needs no receipt-side payer name. Searches the merchant SMS evidence already
 * stored (whether it arrived before or after the claim) and checks the exact amount and incoming direction; date and name only when both
 * sides carry them. Never a state change: the receiving account cannot be verified from this SMS, so approval stays a statement check.
 */
async function matchByReference(env: Env, c: ClaimRow, evidence: ClaimEvidence): Promise<SmsMatch | null> {
  const rows = await env.DB.prepare(`SELECT id, provider, body, occurred_at, amount_minor FROM sms_candidates WHERE verification_status = 'pending' AND body IS NOT NULL AND provider = ? AND reference_norm = ? LIMIT 10`)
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
  const rival = await env.DB.prepare(`SELECT 1 FROM payment_claims WHERE provider = ? AND reference_norm = ? AND enrollment_id <> ? AND status IN ('pending', 'review', 'approved') LIMIT 1`).bind(c.provider, c.reference_norm, c.enrollment_id).first();
  const ok = candidates.every((k) => k.comparison.verdict === 'match');
  const outcome: MatchOutcome = candidates.some((k) => k.comparison.verdict === 'conflict') ? 'conflicting' : rival ? 'multiple' : ok ? 'unique' : 'missing';
  return { claimId: c.id, basis: 'reference', outcome, candidates, claimMissing: [] };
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
  const key = `smsmatch:${m.claimId}:${m.outcome}:${ids.join('+')}`;
  const text = {
    unique: m.basis === 'reference'
      ? `Claim ${m.claimId}: Telebirr SMS candidate ${ids[0]} carries the same transaction number and the exact amount. The SMS prints no receiving account, so /approve is not possible: check the merchant statement, then /approve_statement.`
      : `Claim ${m.claimId}: ONE merchant SMS candidate (${ids[0]}) agrees on amount, date and payer name. This only identifies a candidate: check the merchant statement, then /approve_statement.`,
    multiple: `Claim ${m.claimId}: several claims or SMS candidates fit (${ids.join(', ')}); another claim uses the same reference. Manual review only.`,
    conflicting: `Claim ${m.claimId}: SMS candidate(s) ${ids.join(', ')} have the same amount but differ on date, payer name or account. Manual review.`,
    missing: `Claim ${m.claimId}: the evidence lacks ${[...m.claimMissing, ...m.candidates.flatMap((k) => k.comparison.reasons.filter((r) => /missing|ambiguous|midnight/.test(r)))].join(', ') || 'a field'}; not matched. Manual review.`,
    none: '',
  }[m.outcome];
  await env.DB.batch([auditStmt(env.DB, 'system', 'sms_match', m.claimId, { outcome: m.outcome, candidates: ids }), ...alertAdmins(env.DB, env, key, text)]);
}

/** Best effort after a claim or a candidate arrives: matching must never block or fail the flow that triggered it. */
export async function matchAndRecord(env: Env, claimId: string): Promise<void> {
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
  const fields = (k: CandidateResult) => Object.entries(k.comparison.fields).filter(([n]) => (m.basis === 'reference' ? ['amount', 'receivingAccount'] : ['amount', 'date', 'name']).includes(n)).map(([n, s]) => `${n} ${n === 'receivingAccount' && s === 'missing' ? 'unverifiable' : s}`).join(', ');
  const detail = m.candidates.slice(0, 3).map((k) => `${k.candidateId} [${fields(k)}${k.comparison.reasons.length ? `; ${k.comparison.reasons.join(', ')}` : ''}]`).join(' | ');
  return `SMS match by ${m.basis === 'reference' ? 'transaction reference' : 'amount, date and name'} (${m.outcome}${m.outcome === 'unique' ? `: ${ids}` : ''}): ${detail || m.claimMissing.join(', ') + ' missing'}. A candidate is not a payment: verify in the merchant statement.`;
}

// MC-FINAL-OCR-011B (WO-12/13). Turning a captured merchant SMS (sms_candidates) into one available incoming credit.
// Two callers share one writer, so there is a single set of rules for what a recorded credit looks like:
//   - recognizeCandidates: AUTOMATIC. A Telebirr SMS of an ACTIVE, owner-verified device-to-account association is recorded
//     without any per-payment human step (the association is the one-time owner act). Evidence only: recording a credit
//     never approves a claim; allocation still needs a matching claim and every check in payments/tryMatchClaim.
//   - acceptCandidate: the former /sms_accept, now refused unless the emergency override is on.
import { isUnresolvedReference } from '@mc/domain';
import { auditStmt, clock, config, randomId, type Env } from '../core.ts';
import { manualGate, onCreditRecorded } from '../payments/index.ts';
import { activeAssociation } from './association.ts';

interface CandidateRow {
  id: string;
  device_id: string;
  event_id: string;
  provider: string;
  reference_norm: string;
  amount_minor: number;
  currency: string;
  account_ref: string | null;
  occurred_at: string;
  parse_status: string;
  direction: string | null;
}

async function record(env: Env, c: CandidateRow, actor: string, detail: Record<string, unknown>): Promise<string | null> {
  const creditId = randomId('k_');
  try {
    await env.DB.batch([
      env.DB
        .prepare(
          `INSERT INTO incoming_credits (id, source, device_id, event_id, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at, time_source, channel)
           VALUES (?, 'device', ?, ?, ?, ?, ?, ?, ?, NULL, 'backend-sms-v1', 0, ?, ?, 'received', 'sms')`,
        )
        .bind(creditId, c.device_id, c.event_id, c.provider, c.reference_norm, c.amount_minor, c.currency, c.account_ref, c.occurred_at, new Date(clock.now()).toISOString()),
      env.DB.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = ? WHERE id = ? AND verification_status = 'pending'`).bind(creditId, c.id),
      auditStmt(env.DB, actor, 'sms_candidate_accepted', c.id, detail),
    ]);
  } catch {
    return null; // a credit with this provider reference exists (unique key): the first record stands
  }
  await onCreditRecorded(env, c.provider, c.reference_norm); // waiting claims are matched now (SMS-first and receipt-first both end here)
  return creditId;
}

/** The former /sms_accept. Only under MANUAL_APPROVAL_OVERRIDE; the reviewer checked the merchant statement. */
export async function acceptCandidate(env: Env, actor: string, id: string | undefined, reason: string): Promise<string> {
  const off = await manualGate(env, actor, 'sms_accept');
  if (off) return off;
  if (!id || !reason.trim()) return 'Usage: /sms_accept <candidateId> <reason> (you checked the merchant statement).';
  const c = await env.DB.prepare(`SELECT * FROM sms_candidates WHERE id = ? AND verification_status = 'pending'`).bind(id).first<CandidateRow>();
  if (!c) return 'No such pending candidate.';
  if (c.parse_status !== 'extracted') return 'Not accepted: extraction was incomplete or ambiguous. Verify in the merchant statement and use /approve_statement on the claim, or /sms_reject.';
  const creditId = await record(env, c, actor, { reason: reason.slice(0, 200) });
  return creditId ? `Recorded as an available credit (${creditId}). It is not a verified payment until a claim is matched and approved.` : 'Refused: a credit with this provider reference is already recorded.';
}

/**
 * Records every eligible pending Telebirr SMS candidate (one id, or up to 50 waiting ones). Eligible = parse complete,
 * incoming, ETB, a real transaction number, a positive amount, and its device has an ACTIVE verified association (which also
 * means the device is active). A duplicate reference is left alone for the existing duplicate handling; nothing is fabricated.
 */
export async function recognizeCandidates(env: Env, onlyId?: string): Promise<number> {
  const cfg = config(env);
  if (cfg.manualApprovalOverride) return 0; // emergency mode: humans decide again
  const rows = await env.DB
    .prepare(
      `SELECT * FROM sms_candidates WHERE verification_status = 'pending' AND provider = 'telebirr' AND parse_status = 'extracted' AND direction = 'incoming'
         AND currency = 'ETB' AND amount_minor > 0 AND reference_norm IS NOT NULL ${onlyId ? 'AND id = ?' : ''} ORDER BY received_at LIMIT 50`,
    )
    .bind(...(onlyId ? [onlyId] : []))
    .all<CandidateRow>();
  let n = 0;
  for (const c of rows.results) {
    if (isUnresolvedReference(c.reference_norm)) continue;
    const assoc = await activeAssociation(env, c.device_id, c.provider);
    if (!assoc) continue;
    if (await record(env, c, 'system', { mode: 'automatic', association: assoc.id })) n++;
  }
  return n;
}

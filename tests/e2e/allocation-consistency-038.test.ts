// MC-038: overlapping verification of ONE claim. Live incidents (redacted): c_zvgfgeszrd75 (CBE) was allocated at 22:05:32 and
// got claim_auto_rejected allocation_conflict at 22:05:34; c_adc4tr8qugmk (Telebirr) was allocated at 22:09:32 and got
// claim_auto_rejected credit_allocated at 22:09:34. Both stayed approved. These tests reproduce both interleavings
// deterministically: a second operation is PAUSED at a chosen D1 query (a barrier, not timing luck) while the first one
// allocates, then resumed with its stale view. FICTIONAL evidence, in-memory database, mock Telegram: nothing live.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { allocate, expireClaimAttempts, onCreditRecorded, tryMatchClaim } from '../../apps/worker/src/payments/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { enroll, makeEnv, mockTelegram, processOutbox, startIn, tap } from '../helpers/env.ts';
import { pausedAt } from '../helpers/paused.ts';

const AUTO: Partial<Env> = {
  MANUAL_APPROVAL_OVERRIDE: 'false',
  REFERENCE_REDEMPTION: 'true',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  RECEIVING_ACCOUNTS: 'cbe:1234,telebirr:8269',
  INFLUENCER_2_NAME: 'Bertemios',
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv(AUTO)));

const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const enrollmentOf = (u: string) => q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
let seq = 0;

const paused = (re: RegExp) => pausedAt(env, re);

/** A pending claim (registered customer, no credit yet), then the matching merchant credit recorded WITHOUT matching. */
async function pendingClaimWithCredit(u: string, provider: 'cbe' | 'telebirr', o: { creditMinor?: number; account?: string; kmoney?: boolean; receipt?: Record<string, unknown> } = {}) {
  if (o.kmoney) {
    await startIn(env, u, 'en', 'ref_CREATOR'); // the 3,000 ETB influencer-link price (commission + influencer report)
    await tap(env, u, 'Register Now');
    await tap(env, u, 'Complete Registration');
  } else await enroll(env, u); // the 3,150 ETB direct price
  const e = enrollmentOf(u);
  const ref = provider === 'cbe' ? `FT26038${String(++seq).padStart(5, '0')}` : `CL38${String(++seq).padStart(6, '0')}`;
  const r = await submitClaim(env, e, provider, ref, undefined, `tg:${u}`, o.receipt ? receiptJob(u, e.id, o.receipt) : undefined);
  if (!('claimId' in r)) throw new Error(JSON.stringify(r));
  expect(r.outcome).toBe('awaiting_credit');
  const at = new Date(clock.now() - 60_000).toISOString();
  db.raw
    .prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at)
              VALUES (?, 'device', ?, ?, ?, 'ETB', ?, NULL, ?, 1, ?, ?)`)
    .run(`k38_${seq}`, provider, ref, o.creditMinor ?? e.price_minor, o.account ?? (provider === 'cbe' ? '1234' : '8269'), `synthetic-${provider}-v1`, at, at);
  return { claimId: r.claimId, ref, creditId: `k38_${seq}`, enrollmentId: e.id };
}

/** A finished receipt job (what the processor read from the customer's screenshot or PDF) as the claim's evidence. */
function receiptJob(u: string, enrollmentId: string, fields: Record<string, unknown>) {
  const id = `rj38_${++seq}`;
  const at = new Date(clock.now()).toISOString();
  db.raw.prepare(`INSERT INTO receipt_jobs (id, telegram_user_id, enrollment_id, provider, file_id, file_unique_id, kind, status, result, created_at, finished_at) VALUES (?, ?, ?, 'cbe', 'f', ?, ?, 'done', ?, ?, ?)`).run(id, u, enrollmentId, id, fields.pdf ? 'pdf' : 'photo', JSON.stringify(fields), at, at);
  return { entryMethod: 'receipt' as const, receiptJobId: id, receiptAmountMinor: (fields.amountMinor as number | undefined) ?? null, declaredAmountMinor: null, receiptReference: null, receiptReceiverSuffix: null, receiptStatus: null, editedFields: null };
}

/** Everything a success or a rejection can leave behind for one claim. */
function effects(claimId: string, tg: string) {
  return {
    claim: q<{ status: string }>('SELECT status FROM payment_claims WHERE id = ?', claimId).status,
    allocations: n('allocations WHERE claim_id = ?', claimId),
    entitlements: n('entitlements'),
    invites: n(`outbox WHERE kind = 'issue_invite'`),
    rejectedAudit: n(`audit_log WHERE action = 'claim_auto_rejected' AND subject LIKE ?`, `%${claimId}%`),
    customerNotice: n(`outbox WHERE dedupe_key = ?`, `rejected:${claimId}`),
    adminAlert: n(`outbox WHERE kind = 'notify' AND dedupe_key LIKE ?`, `alert:autoreject:%${claimId}%`),
    sentRejection: mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === tg && String(c.params.text) === t('en', 'claim_rejected')).length,
  };
}
const SUCCESS = { claim: 'approved', allocations: 1, entitlements: 1, invites: 1, rejectedAudit: 0, customerNotice: 0, adminAlert: 0, sentRejection: 0 };

describe('MC-038A: the live defect, reproduced with a barrier', () => {
  it('allocation_conflict (incident A shape): B passed every check, paused before its allocation batch, A allocated, B resumed', async () => {
    const u = '7938000001';
    const c = await pendingClaimWithCredit(u, 'cbe');
    const B = paused(/INSERT INTO allocations/);
    const loser = onCreditRecorded(B.env, 'cbe', c.ref); // a credit-path verification (notify on), as from CBE enrichment completion
    await B.reached;
    expect(await tryMatchClaim(env, c.claimId)).toBe('approved'); // the overlapping operation wins
    B.release();
    await loser;
    await processOutbox(env);
    expect(effects(c.claimId, u)).toEqual(SUCCESS);
  });

  it('credit_allocated (incident B shape): B read the claim as pending, paused before reading the credit, A allocated, B resumed', async () => {
    const u = '7938000002';
    const c = await pendingClaimWithCredit(u, 'telebirr');
    const B = paused(/FROM incoming_credits WHERE provider = \? AND reference_norm = \?/);
    const loser = tryMatchClaim(B.env, c.claimId); // e.g. the minute safety net or a processor poll (notify on)
    await B.reached;
    expect(await tryMatchClaim(env, c.claimId)).toBe('approved');
    B.release();
    expect(await loser).toBe('approved'); // the stale operation reports the claim's real state
    await processOutbox(env);
    expect(effects(c.claimId, u)).toEqual(SUCCESS);
  });

  it('the inline submission answer is not "claim ended" when another operation approved the claim meanwhile', async () => {
    const u = '7938000003';
    await enroll(env, u);
    const e = enrollmentOf(u);
    const ref = 'CL38999001';
    db.raw
      .prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at)
                VALUES ('k38_inline', 'device', 'telebirr', ?, ?, 'ETB', '8269', NULL, 'synthetic-telebirr-v1', 1, ?, ?)`)
      .run(ref, e.price_minor, new Date(clock.now() - 60_000).toISOString(), new Date(clock.now() - 60_000).toISOString());
    // The submission pauses after inserting its claim (at its credit read); the minute safety net matches the claim meanwhile.
    const S = paused(/FROM incoming_credits WHERE provider = \? AND reference_norm = \?/);
    const submission = submitClaim(S.env, e, 'telebirr', ref, undefined, `tg:${u}`);
    await S.reached;
    await runScheduled(env, '* * * * *');
    S.release();
    const r = await submission;
    expect(r).toMatchObject({ outcome: 'approved' });
    const claimId = 'claimId' in r ? r.claimId : '';
    expect(effects(claimId, u)).toMatchObject({ claim: 'approved', allocations: 1, rejectedAudit: 0, customerNotice: 0 });
  });
});

describe('MC-038B: idempotent allocation (cases 1-6)', () => {
  it('cases 1, 2, 4: THREE overlapping operations on one claim, paused at different points, end in one allocation and no rejection trace', async () => {
    const u = '7938000011';
    const c = await pendingClaimWithCredit(u, 'cbe', { kmoney: true });
    const B = paused(/INSERT INTO allocations/);
    const C = paused(/FROM incoming_credits WHERE provider = \? AND reference_norm = \?/);
    const b = onCreditRecorded(B.env, 'cbe', c.ref);
    const cc = expireClaimAttempts(C.env).then(() => tryMatchClaim(C.env, c.claimId));
    await Promise.all([B.reached, C.reached]);
    expect(await tryMatchClaim(env, c.claimId)).toBe('approved');
    B.release();
    C.release();
    await b;
    expect(await cc).toBe('approved'); // its allocation was refused; it reports the claim's real state instead of rejecting
    await processOutbox(env);
    expect(effects(c.claimId, u)).toEqual(SUCCESS);
    expect(n('commission_earnings')).toBeLessThanOrEqual(1);
    expect(n(`outbox WHERE kind = 'influencer_report'`)).toBeLessThanOrEqual(1);
    expect(q<{ status: string }>(`SELECT status FROM enrollments WHERE id = ?`, c.enrollmentId).status).toBe('paid');
  });

  it('case 1: a stale verification_timeout (deadline computed before another operation allocated) does not reject or notify', async () => {
    const u = '7938000012';
    const c = await pendingClaimWithCredit(u, 'telebirr');
    const now0 = clock.now;
    clock.now = () => now0() + 10 * 60_000; // the attempt is now past its 120-second deadline
    const B = paused(/SET status = 'rejected'/);
    const loser = tryMatchClaim(B.env, c.claimId);
    await B.reached;
    // the winner had passed its own deadline check earlier; it allocates now
    expect(await allocate(env, { claimId: c.claimId, creditId: c.creditId, method: 'auto', actor: 'system', reason: 'exact_match_reference_redemption' })).not.toBeNull();
    B.release();
    expect(await loser).toBe('approved');
    clock.now = now0;
    await processOutbox(env);
    expect(effects(c.claimId, u)).toMatchObject({ claim: 'approved', allocations: 1, rejectedAudit: 0, customerNotice: 0, sentRejection: 0 });
  });

  it('cases 3, 5: a DIFFERENT claim for the same credit (the competing-claim case) gets no allocation; one rejection trace for both, no extra from the stale one', async () => {
    const uy = '7938000013';
    const ux = '7938000014';
    const y = await pendingClaimWithCredit(uy, 'cbe');
    const Y = paused(/INSERT INTO allocations/);
    const loser = onCreditRecorded(Y.env, 'cbe', y.ref); // passed the open-claims check while Y was alone, paused before allocating
    await Y.reached;
    await enroll(env, ux);
    const x = await submitClaim(env, enrollmentOf(ux), 'cbe', y.ref, undefined, `tg:${ux}`); // someone else submits the same reference
    expect(x).toMatchObject({ outcome: 'rejected' });
    Y.release();
    await loser;
    const xId = 'claimId' in x ? x.claimId : '';
    expect(n('allocations')).toBe(0); // at most one allocation: here none, both claims are contested
    expect(q<{ status: string }>('SELECT status FROM payment_claims WHERE id = ?', y.claimId).status).toBe('rejected');
    expect(q<{ status: string }>('SELECT status FROM payment_claims WHERE id = ?', xId).status).toBe('rejected');
    expect(n(`audit_log WHERE action = 'claim_auto_rejected' AND subject LIKE ?`, `%${y.claimId}%`)).toBe(1);
    expect(n(`outbox WHERE kind = 'notify' AND dedupe_key LIKE 'alert:autoreject:%competing_claim%'`)).toBe(1);
    expect(n(`outbox WHERE kind = 'notify' AND dedupe_key LIKE 'alert:autoreject:%allocation_conflict%'`)).toBe(0);
  });

  it.each([
    ['rejected', 'claim_auto_rejected', 'autoreject', 'competing_claim', 'false'],
    ['review', 'claim_review', 'review', 'duplicate_claim_for_reference', 'true'],
  ])('039A: a stale group [X, Y] ends after X was approved: the %s audit, alert and notice name Y only', async (status, action, alert, reason, override) => {
    env.MANUAL_APPROVAL_OVERRIDE = override;
    const [ux, uy] = ['7938000017', '7938000018'];
    const x = await pendingClaimWithCredit(ux, 'cbe');
    const X = paused(/INSERT INTO allocations/); // X passed the open-claims check while it was alone
    const winner = tryMatchClaim(X.env, x.claimId);
    await X.reached;
    await enroll(env, uy);
    const Y = paused(new RegExp(`UPDATE payment_claims SET status = '${status}'`)); // Y read the group [X, Y] and is about to end it
    const submission = submitClaim(Y.env, enrollmentOf(uy), 'cbe', x.ref, undefined, `tg:${uy}`);
    await Y.reached;
    const yId = q<{ id: string }>(`SELECT id FROM payment_claims WHERE id <> ?`, x.claimId).id;
    const Z = paused(new RegExp(`UPDATE payment_claims SET status = '${status}'`)); // a third operation with the same stale group; this one also tells the customers
    const third = status === 'rejected' ? tryMatchClaim(Z.env, yId) : null;
    if (third) await Z.reached;
    X.release();
    expect(await winner).toBe('approved');
    Z.release();
    await third;
    Y.release();
    const y = await submission;
    expect(n(`outbox WHERE dedupe_key = ?`, `rejected:${yId}`)).toBe(third ? 1 : 0);
    expect(y).toMatchObject({ outcome: status });
    expect(q(`SELECT status, review_reason FROM payment_claims WHERE id = ?`, yId)).toEqual({ status, review_reason: reason });
    expect(db.raw.prepare(`SELECT subject FROM audit_log WHERE action = ?`).all(action)).toEqual([{ subject: yId }]);
    const alerts = db.raw.prepare(`SELECT dedupe_key || payload AS s FROM outbox WHERE dedupe_key LIKE ?`).all(`alert:${alert}:%`) as { s: string }[];
    expect(alerts.map((a) => [a.s.includes(yId), a.s.includes(x.claimId)])).toEqual([[true, false]]);
    await processOutbox(env);
    expect(effects(x.claimId, ux)).toEqual(SUCCESS);
  });

  it('case 6: a genuine failure on an open claim keeps its rejection, audit and notice (credit already used by another claim)', async () => {
    const u1 = '7938000015';
    const u2 = '7938000016';
    const a = await pendingClaimWithCredit(u1, 'telebirr');
    expect(await tryMatchClaim(env, a.claimId)).toBe('approved');
    await enroll(env, u2);
    const b = await submitClaim(env, enrollmentOf(u2), 'telebirr', a.ref, undefined, `tg:${u2}`);
    expect(b).toMatchObject({ outcome: 'rejected' }); // inline: answered by the caller (no queued notice)
    const id = 'claimId' in b ? b.claimId : '';
    expect(q<{ review_reason: string }>(`SELECT review_reason FROM payment_claims WHERE id = ?`, id).review_reason).toContain('credit_allocated');
    expect(n(`audit_log WHERE action = 'claim_auto_rejected' AND subject = ?`, id)).toBe(1);
    expect(n('allocations')).toBe(1);
  });
});

describe('MC-038D: underpayment, the merchant credit amount is authoritative', () => {
  const underpaid = async (u: string, provider: 'cbe' | 'telebirr', o: Parameters<typeof pendingClaimWithCredit>[2]) => {
    const c = await pendingClaimWithCredit(u, provider, o);
    expect(await tryMatchClaim(env, c.claimId)).toBe('rejected');
    await processOutbox(env);
    const reason = q<{ review_reason: string }>(`SELECT review_reason FROM payment_claims WHERE id = ?`, c.claimId).review_reason;
    expect(effects(c.claimId, u)).toMatchObject({ claim: 'rejected', allocations: 0, entitlements: 0, invites: 0, rejectedAudit: 1, customerNotice: 1, sentRejection: 1 });
    expect(q<{ status: string }>(`SELECT status FROM incoming_credits WHERE id = ?`, c.creditId).status).not.toBe('allocated');
    return reason;
  };
  it('D1: Telebirr, receipt read gives only the reference, merchant credit 1,000 ETB of 3,150 → amount_mismatch', async () => {
    expect(await underpaid('7938000021', 'telebirr', { creditMinor: 100000, receipt: {} })).toContain('amount_mismatch');
  });
  it('D2: the receipt claims the full price but the merchant credit says 1,000 ETB → amount_mismatch (receipt OCR is not trusted)', async () => {
    expect(await underpaid('7938000022', 'telebirr', { creditMinor: 100000, receipt: { amountMinor: 315000 } })).toContain('amount_mismatch');
  });
  it('D3: typed reference (no receipt), merchant credit short by 1 cent → amount_mismatch', async () => {
    expect(await underpaid('7938000023', 'cbe', { creditMinor: 314999 })).toContain('amount_mismatch');
  });
  it('D4: PDF receipt reading the full price, merchant credit 1,000 ETB → amount_mismatch', async () => {
    expect(await underpaid('7938000024', 'cbe', { creditMinor: 100000, receipt: { pdf: true, amountMinor: 315000, totalMinor: 315000 } })).toContain('amount_mismatch');
  });
  it('D5: CBE total debited (principal + fee) equal to the price but merchant principal below it → rejected', async () => {
    expect(await underpaid('7938000025', 'cbe', { creditMinor: 314000, receipt: { amountMinor: 314000, totalMinor: 315000 } })).toContain('amount_mismatch');
  });
  it('D6: full amount paid to a different account → rejected, never allocated', async () => {
    expect(await underpaid('7938000026', 'cbe', { account: '9999' })).toMatch(/account|recipient/);
  });
  it('D7: no merchant evidence at all → waits, then verification_timeout; nothing allocated', async () => {
    const u = '7938000027';
    await enroll(env, u);
    const r = await submitClaim(env, enrollmentOf(u), 'cbe', 'FT26038NONE01', undefined, `tg:${u}`);
    expect(r).toMatchObject({ outcome: 'awaiting_credit' });
    const now0 = clock.now;
    clock.now = () => now0() + 10 * 60_000;
    expect(await expireClaimAttempts(env)).toBe(1);
    clock.now = now0;
    expect(n('allocations')).toBe(0);
  });
  it('D8: each price is enforced: 3,000 (influencer link) with a 3,150 credit and 3,150 (direct) with a 3,000 credit are both rejected', async () => {
    expect(await underpaid('7938000028', 'telebirr', { kmoney: true, creditMinor: 315000 })).toContain('amount_mismatch');
    expect(await underpaid('7938000029', 'telebirr', { creditMinor: 300000 })).toContain('amount_mismatch');
  });
  it('D9: the exact price at each tier is approved (control)', async () => {
    const a = await pendingClaimWithCredit('7938000030', 'telebirr', { kmoney: true });
    expect(await tryMatchClaim(env, a.claimId)).toBe('approved');
    const b = await pendingClaimWithCredit('7938000031', 'cbe');
    expect(await tryMatchClaim(env, b.claimId)).toBe('approved');
  });
  it('D10: two overlapping verifications of an underpaid claim: one rejection, one audit row, one notice, no allocation', async () => {
    const u = '7938000032';
    const c = await pendingClaimWithCredit(u, 'telebirr', { creditMinor: 100000 });
    const B = paused(/SET status = 'rejected'/);
    const loser = tryMatchClaim(B.env, c.claimId);
    await B.reached;
    expect(await tryMatchClaim(env, c.claimId)).toBe('rejected');
    B.release();
    expect(await loser).toBe('rejected'); // the claim's real state
    await processOutbox(env);
    expect(effects(c.claimId, u)).toMatchObject({ claim: 'rejected', allocations: 0, rejectedAudit: 1, customerNotice: 1, sentRejection: 1 });
  });
});

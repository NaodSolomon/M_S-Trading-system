// MC-FINAL-OCR-011B (WO-10..20). Fully automatic CBE and Telebirr verification: reference redemption, the 0..100 ETB fee
// tolerance, the 60-second attempt deadline, manual approval disabled, automatic Telebirr credit recognition under an
// active association, CBE official-receipt evidence, invitation recovery. Every test runs with MANUAL_APPROVAL_OVERRIDE
// off (the shipped default). FICTIONAL evidence, in-memory database, mock Telegram, synthetic device: nothing live.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { ATTEMPT_DEADLINE_MS, clock, type Env } from '../../apps/worker/src/core.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { reverseCredit, recordRefund } from '../../apps/worker/src/payments/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { FEE_TOLERANCE_MINOR, receiptEvidenceReasons } from '../../packages/domain/src/index.ts';
import { createEnrichmentWorker, type Reader, type Retrieved } from '../../services/receipt-processor/cbe-receipt.mjs';
import { ADMIN, command, enroll, inviteLinkFor, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap } from '../helpers/env.ts';
import { creditEvent, pairDevice, sendEvents, type Device } from '../helpers/device.ts';
// @ts-expect-error plain .mjs script without types
import { associationSql } from '../../scripts/merchant-association.mjs';
import { FT, MERCHANT_SUFFIX, cbeSms, receiptHtml } from '../fixtures/cbe-enrichment.ts';
import { FIXTURE } from '../fixtures/telebirr.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const KMONEY = 300000; // 3,000 ETB
const DIRECT = 315000; // 3,150 ETB (M_S Trading)
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let device: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const safe = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
const claimOf = (id: string) => q<{ status: string; review_reason: string | null; decided_by: string | null }>(`SELECT status, review_reason, decided_by FROM payment_claims WHERE id = ?`, id);
const enrollmentOf = (u: string) => q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);

const AUTO: Partial<Env> = {
  MANUAL_APPROVAL_OVERRIDE: 'false',
  REFERENCE_REDEMPTION: 'true',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  ALLOWED_TEMPLATES: 'synthetic-cbe-v1,synthetic-telebirr-v1,cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: `cbe:${MERCHANT_SUFFIX},telebirr:8269`,
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  RECEIPT_PROCESSOR_TOKEN: TOKEN,
  INFLUENCER_2_NAME: 'Bertemios',
};
beforeEach(async () => {
  ({ env, db } = makeEnv(AUTO));
  device = await pairDevice(env);
});

async function kmoney(u: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, 'Register Now');
  await tap(env, u, 'Complete Registration');
  return enrollmentOf(u);
}
async function direct(u: string) {
  await enroll(env, u);
  return enrollmentOf(u);
}
const claim = async (u: string, provider: 'cbe' | 'telebirr', ref: string, evidence?: Parameters<typeof submitClaim>[6]) => submitClaim(env, enrollmentOf(u), provider, ref, undefined, `tg:${u}`, evidence);
const accountOf = { cbe: MERCHANT_SUFFIX, telebirr: '8269' };
/** A merchant-device credit event for the provider (the synthetic template, which the test environment allows). */
async function credit(provider: 'cbe' | 'telebirr', reference: string, o: Record<string, unknown> = {}) {
  const r = await sendEvents(env, device, [creditEvent({ provider, reference, amountMinor: KMONEY, accountRef: accountOf[provider], templateId: `synthetic-${provider}-v1`, payerHint: null, ...o })]);
  expect(r.json.acks![0]!.status).toMatch(/accepted|duplicate/);
}
/** A finished receipt job whose result the claim carries as its evidence. */
function receiptJob(u: string, fields: Record<string, unknown>, id = `rj_${Math.random().toString(36).slice(2, 10)}`) {
  const e = enrollmentOf(u);
  db.raw.prepare(`INSERT INTO receipt_jobs (id, telegram_user_id, enrollment_id, provider, file_id, file_unique_id, kind, status, result, created_at, finished_at) VALUES (?, ?, ?, 'cbe', 'f', ?, 'photo', 'done', ?, ?, ?)`).run(id, u, e.id, id, JSON.stringify(fields), new Date(clock.now()).toISOString(), new Date(clock.now()).toISOString());
  return { entryMethod: 'receipt' as const, receiptJobId: id, receiptAmountMinor: (fields.amountMinor as number | undefined) ?? null, declaredAmountMinor: null, receiptReference: null, receiptReceiverSuffix: null, receiptStatus: (fields.status as string | undefined) ?? null, editedFields: null };
}

describe('the policy fails closed by default', () => {
  it('with no automatic-approval flags a claim is refused, not queued: no claim row, the customer is told, nothing moves', async () => {
    ({ env, db } = makeEnv({ MANUAL_APPROVAL_OVERRIDE: 'false' })); // AUTO_MATCH_* and REFERENCE_REDEMPTION unset
    device = await pairDevice(env);
    const u = '7970000001';
    await kmoney(u);
    expect(await claim(u, 'cbe', FT)).toEqual({ error: 'verification_unavailable' });
    await tap(env, u, BUTTONS.receipt.en);
    await tap(env, u, 'CBE');
    await command(env, u, FT);
    expect(lastReply(u)).toBe(t('en', 'claim_failed'));
    expect(n('payment_claims')).toBe(0);
    expect(safe()).toMatchObject({ alloc: 0, ent: 0, paid: 0 });
  });
  it('each switch is required: the provider flag, the reference-redemption policy, and the runtime /automatch', async () => {
    const u = '7970000002';
    await kmoney(u);
    for (const off of [{ AUTO_MATCH_CBE_ENABLED: 'false' }, { REFERENCE_REDEMPTION: 'false' }] as Partial<Env>[]) {
      ({ env, db } = makeEnv({ ...AUTO, ...off }));
      await kmoney(u);
      expect(await claim(u, 'cbe', FT)).toEqual({ error: 'verification_unavailable' });
    }
    ({ env, db } = makeEnv(AUTO));
    await kmoney(u);
    await command(env, ADMIN, '/automatch off');
    expect(await claim(u, 'cbe', FT)).toEqual({ error: 'verification_unavailable' }); // emergency shutdown
    await command(env, ADMIN, '/automatch on');
    expect(await claim(u, 'cbe', FT)).toMatchObject({ outcome: 'awaiting_credit' });
  });
});

describe('manual approval is out of the normal lifecycle', () => {
  it('/approve, /approve_statement, /sms_accept and /link_credit refuse and are audited; nothing is created; rejection and refund still work', async () => {
    const u = '7970000003';
    await kmoney(u);
    const c = (await claim(u, 'cbe', FT)) as { claimId: string };
    for (const cmd of [`/approve ${c.claimId} statement checked by owner`, `/approve_statement ${c.claimId} 3000 statement checked`, '/sms_accept sc_none merchant app checked', `/link_credit ${c.claimId} k_none reason given here`]) {
      await command(env, ADMIN, cmd);
      expect(lastReply(ADMIN)).toMatch(/^Manual approval is disabled/);
    }
    expect(n(`audit_log WHERE action = 'manual_approval_refused'`)).toBe(4);
    expect(safe()).toEqual({ credits: 0, alloc: 0, ent: 0, comm: 0, paid: 0 });
    await command(env, ADMIN, `/reject ${c.claimId} operator rejects this attempt`);
    expect(lastReply(ADMIN)).toBe(`Rejected ${c.claimId}.`);
  });
  it('the emergency override alone re-enables them, and they still cannot bypass the allocation guards', async () => {
    ({ env, db } = makeEnv({ ...AUTO, MANUAL_APPROVAL_OVERRIDE: 'true', AUTO_MATCH_CBE_ENABLED: 'false', REFERENCE_REDEMPTION: 'false' }));
    device = await pairDevice(env);
    const u = '7970000004';
    await kmoney(u);
    const c = (await claim(u, 'cbe', FT)) as { claimId: string };
    await command(env, ADMIN, `/approve_statement ${c.claimId} 2999 statement checked`);
    expect(lastReply(ADMIN)).toContain('differs from the order price');
    await command(env, ADMIN, `/approve_statement ${c.claimId} 3000 statement checked`);
    expect(lastReply(ADMIN)).toMatch(/^Approved/);
  });
});

describe.each(['cbe', 'telebirr'] as const)('automatic approval: %s', (provider) => {
  const REF = provider === 'cbe' ? 'FT26AUTO001A' : 'QAAUTO0001';
  it('merchant evidence first, then the claim: approved at once with no administrator, no payer binding; the commission is earned once; the invitation is delivered', async () => {
    const u = '7971000001';
    await kmoney(u);
    await credit(provider, REF);
    const r = await claim(u, provider, REF);
    expect(r).toMatchObject({ outcome: 'approved' });
    expect(claimOf((r as { claimId: string }).claimId)).toMatchObject({ status: 'approved', decided_by: 'system' });
    expect(q(`SELECT method, actor, reason FROM allocations`)).toEqual({ method: 'auto', actor: 'system', reason: 'exact_match_reference_redemption' });
    expect(q<{ payer_hint: string | null }>(`SELECT payer_hint FROM payment_claims`).payer_hint).toBeNull(); // receipt possession is not payer identity
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(q(`SELECT commission_minor, company_share_minor FROM commission_earnings`)).toEqual({ commission_minor: 50000, company_share_minor: 250000 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toMatch(/^https:\/\/t\.me\/\+mock/);
    expect(n(`audit_log WHERE action = 'manual_approval_refused'`)).toBe(0); // no human step was involved
  });
  it('the claim first, then the merchant evidence: approved when the evidence arrives', async () => {
    const u = '7971000002';
    await kmoney(u);
    const r = (await claim(u, provider, REF)) as { claimId: string };
    expect(claimOf(r.claimId).status).toBe('pending'); // waiting for independent evidence, inside the 60 s
    clock.now = () => T0 + 20_000;
    await credit(provider, REF);
    expect(claimOf(r.claimId)).toMatchObject({ status: 'approved', decided_by: 'system' });
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
  });
  it('M_S Trading (3,150 ETB) is approved for exactly its own price and earns no commission', async () => {
    const u = '7971000003';
    await direct(u);
    await credit(provider, REF, { amountMinor: DIRECT });
    expect(await claim(u, provider, REF)).toMatchObject({ outcome: 'approved' });
    expect(safe()).toMatchObject({ alloc: 1, ent: 1, comm: 0, paid: 1 });
  });
  it('merchant underpayment and overpayment are rejected (the principal must equal the frozen price); the credit stays untouched; the customer is told', async () => {
    for (const [i, amountMinor] of [299999, 300001, 310000].entries()) {
      const u = `79710001${i}0`;
      const ref = `${REF}X${i}`;
      await kmoney(u);
      await credit(provider, ref, { amountMinor });
      const r = (await claim(u, provider, ref)) as { claimId: string };
      expect(claimOf(r.claimId)).toMatchObject({ status: 'rejected', decided_by: 'system' });
      expect(claimOf(r.claimId).review_reason).toContain('amount_mismatch');
      await command(env, u, '/status');
      expect(lastReply(u)).toBe(t('en', 'amount_discrepancy'));
    }
    expect(safe()).toMatchObject({ credits: 3, alloc: 0, ent: 0, comm: 0, paid: 0 });
    expect(n(`incoming_credits WHERE status = 'available'`)).toBe(3);
  });
  it('a wrong receiving account is rejected', async () => {
    const u = '7971000005';
    await kmoney(u);
    await credit(provider, REF, { accountRef: '9999' });
    const r = (await claim(u, provider, REF)) as { claimId: string };
    expect(claimOf(r.claimId).status).toBe('rejected');
    expect(claimOf(r.claimId).review_reason).toContain('wrong_or_unknown_account');
    expect(safe()).toMatchObject({ alloc: 0, ent: 0, paid: 0 });
  });
  it('an incorrect reference finds no evidence: the attempt ends at 60 seconds, the customer is told, and a retry with the right reference is approved', async () => {
    const u = '7971000006';
    await kmoney(u);
    await credit(provider, REF);
    const wrong = (await claim(u, provider, `${REF}Z`)) as { claimId: string };
    expect(claimOf(wrong.claimId).status).toBe('pending');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    expect(claimOf(wrong.claimId)).toMatchObject({ status: 'rejected', review_reason: 'verification_timeout', decided_by: 'system' });
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
    expect(enrollmentOf(u).status).toBe('pending_payment'); // the enrollment is not terminated
    expect(await claim(u, provider, REF)).toMatchObject({ outcome: 'approved' });
    expect(safe()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
  });
  it('late merchant evidence: the attempt expired at 60 s and is not approved by evidence that lands after it; the customer retries and is approved at once', async () => {
    const u = '7971000007';
    await kmoney(u);
    const first = (await claim(u, provider, REF)) as { claimId: string };
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 30_000; // the sweep has not run yet
    await credit(provider, REF);
    expect(claimOf(first.claimId)).toMatchObject({ status: 'rejected', review_reason: 'verification_timeout' });
    expect(safe()).toMatchObject({ credits: 1, alloc: 0, paid: 0 });
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
    expect(await claim(u, provider, REF)).toMatchObject({ outcome: 'approved' });
  });
  it('a reference that already paid for one enrollment cannot pay for another', async () => {
    const [a, b] = ['7971000008', '7971000009'];
    await kmoney(a!);
    await direct(b!);
    await credit(provider, REF);
    expect(await claim(a!, provider, REF)).toMatchObject({ outcome: 'approved' });
    const second = (await claim(b!, provider, REF)) as { claimId: string };
    expect(claimOf(second.claimId).status).toBe('rejected');
    expect(claimOf(second.claimId).review_reason).toContain('credit_allocated');
    await command(env, b!, '/status');
    expect(lastReply(b!)).toBe(t('en', 'payment_used'));
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
  });
  it('competing claims for one reference: neither is auto-picked; the evidence is untouched; the first to retry wins and the other is refused', async () => {
    const [a, b] = ['7971000011', '7971000012'];
    await kmoney(a!);
    await kmoney(b!);
    const ca = (await claim(a!, provider, REF)) as { claimId: string };
    const cb = (await claim(b!, provider, REF)) as { claimId: string };
    expect(claimOf(ca.claimId).review_reason).toBe('competing_claim');
    expect(claimOf(cb.claimId).review_reason).toBe('competing_claim');
    expect(safe().alloc).toBe(0);
    await credit(provider, REF);
    expect(await claim(b!, provider, REF)).toMatchObject({ outcome: 'approved' });
    const late = (await claim(a!, provider, REF)) as { claimId: string };
    expect(claimOf(late.claimId).status).toBe('rejected');
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
  });
  it('concurrent attempts on one reference allocate it exactly once', async () => {
    const [a, b] = ['7971000013', '7971000014'];
    await kmoney(a!);
    await kmoney(b!);
    await credit(provider, REF);
    const results = await Promise.all([claim(a!, provider, REF), claim(b!, provider, REF)]);
    // Either one attempt wins, or the two see each other as competing claims and neither is approved: never two payments from one credit.
    const won = results.filter((r) => 'outcome' in r && r.outcome === 'approved').length;
    expect(won).toBeLessThanOrEqual(1);
    expect(safe()).toEqual({ credits: 1, alloc: won, ent: won, comm: won, paid: won });
  });
  it('a reversed credit is never approved; after a refund the reference cannot be reused', async () => {
    const [a, b] = ['7971000015', '7971000016'];
    await kmoney(a!);
    await kmoney(b!);
    await credit(provider, REF);
    expect(await reverseCredit(env, 'system', provider, REF)).toBe('reversed');
    const reversed = (await claim(a!, provider, REF)) as { claimId: string };
    expect(claimOf(reversed.claimId)).toMatchObject({ status: 'rejected' });
    expect(claimOf(reversed.claimId).review_reason).toContain('credit_reversed');
    // paid, then refunded: the reference stays used
    const ref2 = `${REF}R`;
    await credit(provider, ref2);
    expect(await claim(b!, provider, ref2)).toMatchObject({ outcome: 'approved' });
    await recordRefund(env, 'admin:1', enrollmentOf(b!).id, 'refunded outside the system');
    const again = await claim(a!, provider, ref2);
    expect(claimOf((again as { claimId: string }).claimId).status).toBe('rejected');
    expect(n('allocations')).toBe(1);
  });
  it('an attempt from the bot: typed reference, evidence present, approved and invited; a wrong amount is answered as rejected, never "being verified"', async () => {
    const [ok, bad] = ['7971000017', '7971000018'];
    await kmoney(ok!);
    await credit(provider, REF);
    await tap(env, ok!, BUTTONS.receipt.en);
    await tap(env, ok!, provider === 'cbe' ? 'CBE' : 'telebirr');
    await command(env, ok!, REF);
    await processOutbox(env);
    expect(inviteLinkFor(ok!)).toBeTruthy();
    await kmoney(bad!);
    await credit(provider, `${REF}B`, { amountMinor: 250000 });
    await tap(env, bad!, BUTTONS.receipt.en);
    await tap(env, bad!, provider === 'cbe' ? 'CBE' : 'telebirr');
    await command(env, bad!, `${REF}B`);
    expect(lastReply(bad!)).toBe(t('en', 'amount_discrepancy'));
    expect(inviteLinkFor(bad!)).toBeUndefined();
  });
});

describe('the transaction-fee tolerance (receipt total 0..100 ETB above the price; the merchant principal is exact)', () => {
  const P = KMONEY;
  it.each([
    ['no fee', { amountMinor: P, totalMinor: P }, true],
    ['fee 1.20', { amountMinor: P, totalMinor: P + 120 }, true],
    ['fee 25', { amountMinor: P, totalMinor: P + 2500 }, true],
    ['fee 50', { amountMinor: P, totalMinor: P + 5000 }, true],
    ['fee 99.99', { amountMinor: P, totalMinor: P + 9999 }, true],
    ['fee exactly 100', { amountMinor: P, totalMinor: P + FEE_TOLERANCE_MINOR }, true],
    ['fee 100.01', { amountMinor: P, totalMinor: P + FEE_TOLERANCE_MINOR + 1 }, false],
    ['only a total debit, in range', { totalMinor: P + 575 }, true],
    ['only a total debit, above the range', { totalMinor: P + 20000 }, false],
    ['only a total debit below the price', { totalMinor: P - 1 }, false],
    ['an explicit principal above the price is not read as a total', { amountMinor: P + 575 }, false],
    ['an explicit principal below the price', { amountMinor: P - 100 }, false],
    ['a failed receipt contradicts', { amountMinor: P, status: 'failed' }, false],
    ['no receipt values (manual reference)', {}, true],
  ] as const)('%s', (_name, r, ok) => {
    expect(receiptEvidenceReasons(P, r).length === 0).toBe(ok);
  });
  it('end to end: a receipt total within the tolerance is approved and the fee is neither revenue nor commission; one cent over is rejected', async () => {
    const [a, b] = ['7972000001', '7972000002'];
    await kmoney(a!);
    await kmoney(b!);
    await credit('cbe', 'FT26FEE0001A');
    await credit('cbe', 'FT26FEE0002A');
    expect(await claim(a!, 'cbe', 'FT26FEE0001A', receiptJob(a!, { amountMinor: P, totalMinor: P + FEE_TOLERANCE_MINOR, feeMinor: FEE_TOLERANCE_MINOR }))).toMatchObject({ outcome: 'approved' });
    const over = (await claim(b!, 'cbe', 'FT26FEE0002A', receiptJob(b!, { amountMinor: P, totalMinor: P + FEE_TOLERANCE_MINOR + 1 }))) as { claimId: string };
    expect(claimOf(over.claimId).review_reason).toBe('receipt_total_out_of_tolerance');
    expect(q(`SELECT gross_minor, commission_minor, company_share_minor FROM commission_earnings`)).toEqual({ gross_minor: P, commission_minor: 50000, company_share_minor: 250000 });
    expect(q<{ amount_minor: number }>(`SELECT amount_minor FROM incoming_credits WHERE reference_norm = 'FT26FEE0001A'`).amount_minor).toBe(P);
  });
  it('a receipt whose own principal is wrong cannot be rescued by exact merchant evidence being read as a total', async () => {
    const u = '7972000003';
    await kmoney(u);
    await credit('cbe', 'FT26FEE0003A');
    const r = (await claim(u, 'cbe', 'FT26FEE0003A', receiptJob(u, { amountMinor: P + 500 }))) as { claimId: string };
    expect(claimOf(r.claimId).review_reason).toBe('receipt_principal_mismatch');
    expect(safe().alloc).toBe(0);
  });
});

describe('Telebirr credits are recognized automatically under an active association', () => {
  const REF = 'QAREF001';
  const AT = '2026-12-11T09:00:00.000Z';
  const owner = (cmd: string, o: Record<string, string>) => {
    db.raw.exec('BEGIN');
    try {
      db.raw.exec(associationSql(cmd, { by: 'owner', ...o }));
      db.raw.exec('COMMIT');
    } catch (e) {
      db.raw.exec('ROLLBACK');
      throw e;
    }
  };
  let seq = 0;
  const sms = async (body = FIXTURE, d = device) => {
    await sendEvents(env, d, [{ eventId: `tb-auto-${++seq}`, type: 'sms_raw', sender: '127', body, occurredAt: AT }]);
    return q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`).id;
  };
  const activate = (candidate: string, id = 'ma_auto000001') => {
    owner('request', { device: device.id, provider: 'telebirr', account: '8269', id });
    owner('verify', { id, candidate, evidence: 'telebirr merchant app, 15 Dec, ref ending F001, 3,000 ETB' });
    owner('activate', { id });
    return id;
  };
  beforeEach(() => {
    clock.now = () => Date.parse(AT) + 60_000; // the SMS is one minute old; not the attempt deadline
  });

  it('with an active association the SMS becomes a credit by itself (no /sms_accept), and the claim is approved with no administrator', async () => {
    const first = await sms('Dear X\n\nYou have received ETB 1,000.00 from Y Z(2519****0002) 100209 on 11/12/2026 11:50:00. Your transaction number is QA-WARM-01. Your current E-Money Account balance is ETB 1.00.\n\nThank you for using telebirr\n\nEthio telecom');
    activate(first); // the one-time owner act (any candidate of that phone is the evidence)
    const u = '7973000001';
    await kmoney(u);
    await sms();
    expect(q(`SELECT provider, reference_norm, amount_minor, account_ref, template_id, source FROM incoming_credits WHERE reference_norm = 'QAREF001'`)).toEqual({ provider: 'telebirr', reference_norm: 'QAREF001', amount_minor: 300000, account_ref: null, template_id: 'backend-sms-v1', source: 'device' });
    expect(q(`SELECT verification_status FROM sms_candidates ORDER BY rowid DESC LIMIT 1`)).toEqual({ verification_status: 'accepted' });
    expect(n(`audit_log WHERE action = 'sms_candidate_accepted' AND actor = 'system'`)).toBeGreaterThanOrEqual(1);
    expect(await claim(u, 'telebirr', REF)).toMatchObject({ outcome: 'approved' });
    expect(q(`SELECT reason FROM allocations`)).toMatchObject({ reason: expect.stringContaining('established by verified association ma_auto000001') });
    expect(safe()).toMatchObject({ alloc: 1, ent: 1, comm: 1, paid: 1 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
  });
  it('without an association nothing is recorded and the claim ends at the deadline; recognition follows activation on the next tick', async () => {
    const cand = await sms();
    expect(n('incoming_credits')).toBe(0);
    expect(q(`SELECT verification_status FROM sms_candidates WHERE id = ?`, cand)).toEqual({ verification_status: 'pending' });
    const u = '7973000002';
    await kmoney(u);
    const c = (await claim(u, 'telebirr', REF)) as { claimId: string };
    clock.now = () => Date.parse(AT) + 60_000 + ATTEMPT_DEADLINE_MS + 10_000;
    await runScheduled(env, '* * * * *');
    expect(claimOf(c.claimId).review_reason).toBe('verification_timeout');
    activate(cand);
    await runScheduled(env, '* * * * *'); // the sweep records the waiting candidate now
    expect(n(`incoming_credits WHERE reference_norm = '${REF}'`)).toBe(1);
    expect(await claim(u, 'telebirr', REF)).toMatchObject({ outcome: 'approved' });
  });
  it('a revoked association or a revoked device is immediately ineligible: no new credit, and an existing credit is no longer approved', async () => {
    const cand = await sms();
    const id = activate(cand);
    await runScheduled(env, '* * * * *'); // the waiting candidate is recorded once the association is active
    const u = '7973000003';
    await kmoney(u);
    expect(n(`incoming_credits WHERE reference_norm = '${REF}'`)).toBe(1);
    owner('revoke', { id, reason: 'phone replaced' });
    const c = (await claim(u, 'telebirr', REF)) as { claimId: string };
    expect(claimOf(c.claimId)).toMatchObject({ status: 'rejected' });
    expect(claimOf(c.claimId).review_reason).toContain('wrong_or_unknown_account');
    expect(safe()).toMatchObject({ alloc: 0, paid: 0 });
    // a fresh transaction after revocation is not recorded either
    await sms(FIXTURE.replace('QA-REF-001', 'QA-REF-002'));
    expect(n(`incoming_credits WHERE reference_norm = 'QAREF002'`)).toBe(0);
    activate(cand, 'ma_auto000002');
    await command(env, ADMIN, `/revoke_device ${device.id}`);
    await sms(FIXTURE.replace('QA-REF-001', 'QA-REF-003')).catch(() => {});
    expect(n(`incoming_credits WHERE reference_norm = 'QAREF003'`)).toBe(0);
  });
  it('duplicate delivery of one SMS is one credit; an outgoing or incomplete message is never recorded', async () => {
    activate(await sms());
    await sms(); // the same SMS again (second event id)
    expect(n(`incoming_credits WHERE reference_norm = '${REF}'`)).toBe(1);
    await sms('Dear X\n\nYou have transferred ETB 3,000.00 to Y Z(2519****0002) on 11/12/2026 11:50:00. Your transaction number is QA-OUT-0001. Your current E-Money Account balance is ETB 1.00.\n\nThank you for using telebirr\n\nEthio telecom');
    expect(n(`incoming_credits WHERE reference_norm = 'QAOUT0001'`)).toBe(0);
    expect(n(`incoming_credits`)).toBe(1);
  });
});

describe('CBE: the original SMS and the official receipt are the evidence', () => {
  const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
  const noReader: Reader = { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} };
  const serving = (o: Parameters<typeof receiptHtml>[0] = {}) => vi.fn(async (): Promise<Retrieved> => ({ ok: true, kind: 'html', body: Buffer.from(receiptHtml(o)) }));
  const enrichOnce = (retrieve = serving({ amount: '3,000.00', total: '3,005.75' })) => createEnrichmentWorker({ api, reader: noReader, retrieve }).runOnce();
  let seq = 0;
  const capture = (token = 'v2-SYNTHETICTOKEN0001') => sendEvents(env, device, [{ eventId: `cbe-auto-${++seq}`, type: 'sms_raw', sender: 'CBE', body: cbeSms({ amount: '3,000.00', token }), occurredAt: new Date(clock.now() - 30_000).toISOString() }]);

  it('SMS and receipt agree: the credit is recorded by itself; a waiting claim is approved and invited with no administrator', async () => {
    const u = '7974000001';
    await kmoney(u);
    const c = (await claim(u, 'cbe', FT)) as { claimId: string };
    await capture();
    expect(claimOf(c.claimId).status).toBe('pending'); // an SMS alone is not enough for CBE: no reference in it
    expect(await enrichOnce()).toBe('done');
    expect(claimOf(c.claimId)).toMatchObject({ status: 'approved', decided_by: 'system' });
    expect(q(`SELECT account_ref, template_id, amount_minor FROM incoming_credits`)).toEqual({ account_ref: MERCHANT_SUFFIX, template_id: 'cbe-receipt-v1', amount_minor: KMONEY });
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
  });
  it('official evidence recorded earlier (historical lookup): the later claim is approved at submission', async () => {
    const u = '7974000002';
    await kmoney(u);
    await capture();
    await enrichOnce();
    clock.now = () => T0 + 10_000;
    expect(await claim(u, 'cbe', FT)).toMatchObject({ outcome: 'approved' });
  });
  it('official evidence that contradicts the SMS (amount) records no credit: the claim ends at the deadline and may be retried', async () => {
    const u = '7974000003';
    await kmoney(u);
    const c = (await claim(u, 'cbe', FT)) as { claimId: string };
    await capture();
    await enrichOnce(serving({ amount: '3,200.00', total: '3,205.75' }));
    expect(n('incoming_credits')).toBe(0);
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    expect(claimOf(c.claimId).review_reason).toBe('verification_timeout');
    expect(safe()).toMatchObject({ alloc: 0, paid: 0 });
  });
  it('no official receipt (retrieval failed) means no evidence: nothing is approved from the customer\'s own receipt', async () => {
    const u = '7974000004';
    await kmoney(u);
    await capture();
    await enrichOnce(vi.fn(async (): Promise<Retrieved> => ({ ok: false, error: 'unsupported' })));
    const r = (await claim(u, 'cbe', FT, receiptJob(u, { amountMinor: KMONEY, reference: FT }))) as { claimId: string };
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    expect(claimOf(r.claimId).status).toBe('rejected');
    expect(safe()).toMatchObject({ credits: 0, alloc: 0, ent: 0, paid: 0 });
  });
  it('conflicting official receipts for one reference: automatic approval is refused and the administrators are alerted', async () => {
    const u = '7974000005';
    await kmoney(u);
    await capture();
    await enrichOnce();
    await capture('v2-SYNTHETICTOKEN0002');
    await enrichOnce();
    const r = (await claim(u, 'cbe', FT)) as { claimId: string };
    expect(claimOf(r.claimId)).toMatchObject({ status: 'rejected', review_reason: 'conflicting_evidence' });
    expect(safe()).toMatchObject({ alloc: 0, ent: 0, paid: 0 });
    expect(n(`outbox WHERE kind = 'notify' AND dedupe_key LIKE 'alert:autoreject:%'`)).toBe(1);
  });
});

describe('the 60-second deadline never undoes a verified payment', () => {
  it('an approved claim, its allocation and entitlement are untouched by the sweep however old they are', async () => {
    const u = '7975000001';
    await kmoney(u);
    await credit('telebirr', 'QADEAD0001');
    const r = (await claim(u, 'telebirr', 'QADEAD0001')) as { claimId: string };
    clock.now = () => T0 + 10 * 60_000;
    await runScheduled(env, '* * * * *');
    expect(claimOf(r.claimId).status).toBe('approved');
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
  });
  it('a claim still waiting inside its 60 seconds is not touched by the sweep', async () => {
    const u = '7975000002';
    await kmoney(u);
    const r = (await claim(u, 'cbe', 'FT26WAIT001A')) as { claimId: string };
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS - 1_000;
    await runScheduled(env, '* * * * *');
    expect(claimOf(r.claimId).status).toBe('pending');
  });
  it('a delayed notification does not matter: the rejection is recorded at expiry, the notice is delivered whenever the outbox runs, once', async () => {
    const u = '7975000003';
    await kmoney(u);
    const r = (await claim(u, 'cbe', 'FT26WAIT002A')) as { claimId: string };
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    mockTelegram.fail = (m) => (m === 'sendMessage' ? new Error('telegram unreachable') : undefined);
    await runScheduled(env, '* * * * *');
    mockTelegram.fail = null;
    expect(claimOf(r.claimId).status).toBe('rejected');
    clock.now = () => T0 + 20 * 60_000;
    await processOutbox(env);
    await processOutbox(env);
    expect(n(`outbox WHERE dedupe_key = 'rejected:${r.claimId}'`)).toBe(1); // one notice row, whenever it is delivered
    expect(n(`outbox WHERE dedupe_key = 'rejected:${r.claimId}' AND status = 'sent'`)).toBe(1);
  });
});

describe('invitation delivery', () => {
  it('a failed invitation is recoverable: one allocation, one commission, one entitlement, and exactly one link is delivered later', async () => {
    const u = '7976000001';
    await kmoney(u);
    await credit('cbe', 'FT26INVT001A');
    mockTelegram.fail = (m) => (m === 'createChatInviteLink' ? new Error('telegram unreachable') : undefined);
    expect(await claim(u, 'cbe', 'FT26INVT001A')).toMatchObject({ outcome: 'approved' });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeUndefined();
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    mockTelegram.fail = null;
    clock.now = () => T0 + 30 * 60_000;
    await processOutbox(env);
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink').length).toBeLessThanOrEqual(2); // the failed try and the successful one
    expect(n(`invites WHERE status = 'active'`)).toBe(1);
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
  });
  it('a repeated claim for an approved enrollment creates no second allocation, entitlement or invitation', async () => {
    const u = '7976000002';
    await kmoney(u);
    await credit('telebirr', 'QAINVT0002');
    await claim(u, 'telebirr', 'QAINVT0002');
    expect(await claim(u, 'telebirr', 'QAINVT0002')).toEqual({ error: 'enrollment_paid' });
    await processOutbox(env);
    await processOutbox(env);
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(n(`invites`)).toBe(1);
  });
});

// MC-TELEBIRR-DEMO-007: Telebirr verification by transaction reference. FICTIONAL, sanitized evidence only; mock Telegram and a
// synthetic merchant device. Matching is advisory: payment needs the existing approval commands and independent evidence.
import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseMerchantSms } from '@mc/domain';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { extractSms } from '../../apps/worker/src/device/sms.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { matchClaim } from '../../apps/worker/src/payments/sms-match.ts';
import { ADMIN, command, lastReply, makeEnv, processOutbox, startIn, tap } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';

/** The sanitized fixture, exactly: blank lines, the unidentified number, the balance, the signature lines. */
export const FIXTURE = 'Dear QA Recipient\n\nYou have received ETB 3,000.00 from QA Sample Payer(2519****0001) 100209 on 15/12/2026 19:58:21. Your transaction number is QA-REF-001. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom';
const REF = 'QAREF001';
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let device: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const AT = '2026-12-15T16:58:30.000Z'; // 19:58:30 in Addis: the SMS reception
beforeEach(async () => {
  ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', PAYMENT_FLOW_ENABLED: 'true', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', AUTO_MATCH_CBE_ENABLED: 'false', AUTO_MATCH_TELEBIRR_ENABLED: 'false' }));
  clock.now = () => Date.parse('2026-12-15T17:00:00.000Z');
  device = await pairDevice(env);
});
let seq = 0;
const raw = (body = FIXTURE, sender = '127', eventId = `tb-${Date.now().toString(36)}-${++seq}`) => ({ eventId, type: 'sms_raw', sender, body, occurredAt: AT });
const safe = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });

/** A Kmoney customer (3,000 ETB) with a Telebirr claim made by the given entry method; returns the claim id. */
async function customer(u: string, ref: string | null, how: 'manual' | 'screenshot' | 'pdf' = 'manual', receipt: Record<string, unknown> = {}) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, 'Register Now');
  await tap(env, u, 'Complete Registration');
  const e = q<{ id: string; status: string; price_minor: number; jid: string }>(`SELECT e.id, e.status, e.price_minor, 'rj_' || ? jid FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u, u);
  if (ref === null) return { enrollmentId: e.id, claimId: '' };
  let evidence;
  if (how !== 'manual') {
    db.raw.prepare(`INSERT INTO receipt_jobs (id, telegram_user_id, enrollment_id, provider, file_id, file_unique_id, kind, status, result, created_at) VALUES (?, ?, ?, 'telebirr', 'f', ?, ?, 'done', ?, '2026-12-15T16:00:00Z')`).run(e.jid, u, e.id, `fu${u}`, how === 'pdf' ? 'pdf' : 'photo', JSON.stringify({ provider: 'telebirr', reference: ref, amountMinor: e.price_minor, ...receipt }));
    evidence = { entryMethod: 'receipt', receiptJobId: e.jid, receiptAmountMinor: e.price_minor, receiptReference: ref } as const;
  }
  const r = await submitClaim(env, e, 'telebirr', ref, undefined, `tg:${u}`, evidence as never);
  return { enrollmentId: e.id, claimId: 'claimId' in r ? r.claimId : '' };
}
const match = async (id: string) => (await matchClaim(env, id))!;

describe('the genuine-format fixture', () => {
  it('is parsed exactly: reference, principal amount, payer name and suffix, transaction time, incoming, no receiving account', () => {
    for (const body of [FIXTURE, FIXTURE.replace(/\n/g, '\r\n'), FIXTURE.replace(/\n\n/g, '\n')]) {
      expect(parseMerchantSms(body, 'telebirr')).toEqual({ provider: 'telebirr', direction: 'incoming', amountMinor: 300000, payerName: 'QA Sample Payer', payerSuffix: '0001', receiverSuffix: null, printedDateTime: '15/12/2026 19:58:21', reference: REF });
    }
    expect(extractSms(FIXTURE, 'telebirr')).toMatchObject({ parseStatus: 'extracted', provider: 'telebirr', reference: REF, amountMinor: 300000, direction: 'incoming', accountRef: null });
  });
  it('the balance (15,416.30) and the unidentified number (100209) never become the amount or the reference', () => {
    const x = extractSms(FIXTURE, 'telebirr');
    expect(x.amountMinor).not.toBe(1541630);
    expect(x.reference).not.toBe('100209');
  });
  it('an outgoing message is not an incoming payment', () => {
    expect(extractSms(FIXTURE.replace('You have received', 'You have sent'), 'telebirr')).toMatchObject({ direction: 'outgoing', parseStatus: 'review' });
  });
});

describe('reference matching, both arrival orders, three receipt channels', () => {
  for (const how of ['manual', 'screenshot', 'pdf'] as const) {
    it(`${how}: customer first, SMS later (no payer name from the receipt is needed)`, async () => {
      const { claimId } = await customer('7990000001', REF, how);
      expect(await matchClaim(env, claimId)).toMatchObject({ outcome: 'none' }); // nothing received yet
      await sendEvents(env, device, [raw()]);
      const m = await match(claimId);
      expect(m).toMatchObject({ basis: 'reference', outcome: 'unique' });
      expect(m.candidates[0]!.comparison.fields).toMatchObject({ amount: 'ok', receivingAccount: 'missing' }); // unverifiable, not assumed
      expect(q<{ payload: string }>(`SELECT payload FROM outbox WHERE dedupe_key LIKE 'alert:smsmatch:%' LIMIT 1`).payload).toContain('prints no receiving account');
      expect(safe()).toEqual({ credits: 0, alloc: 0, ent: 0, comm: 0, paid: 0 });
    });
    it(`${how}: SMS first, customer later (historical lookup at submission)`, async () => {
      await sendEvents(env, device, [raw()]);
      const { claimId } = await customer('7990000002', REF, how);
      expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'sms_match' AND subject = ?`, claimId)).toEqual({ n: 1 });
      expect((await match(claimId)).outcome).toBe('unique');
      await command(env, ADMIN, `/claim ${claimId}`);
      expect(lastReply(ADMIN)).toMatch(/SMS match by transaction reference \(unique: sc_\w+\)/);
    });
  }

  it('a wrong reference, a wrong amount and conflicting payer or date evidence never match', async () => {
    await sendEvents(env, device, [raw()]);
    const wrongRef = await match((await customer('7990000003', 'QAREF999')).claimId);
    expect(wrongRef.basis).toBe('fields'); // no SMS carries that reference
    expect(wrongRef.outcome).not.toBe('unique');
    const wrongAmount = await customer('7990000004', REF, 'screenshot', {}); // the claim is 3,000; make the SMS 3,150
    db.raw.prepare('DELETE FROM sms_candidates').run();
    await sendEvents(env, device, [raw(FIXTURE.replace('3,000.00', '3,150.00'))]);
    expect((await match(wrongAmount.claimId)).outcome).toBe('conflicting');
    db.raw.prepare('DELETE FROM sms_candidates').run();
    await sendEvents(env, device, [raw()]);
    db.raw.prepare(`UPDATE receipt_jobs SET result = ? WHERE id = ?`).run(JSON.stringify({ provider: 'telebirr', reference: REF, amountMinor: 300000, payerName: 'Someone Else', occurredAt: '15/12/2026 19:58' }), 'rj_7990000004');
    expect((await match(wrongAmount.claimId)).candidates[0]!.comparison.reasons).toContain('payer_name_differs');
    expect((await match(wrongAmount.claimId)).outcome).toBe('conflicting');
    db.raw.prepare(`UPDATE receipt_jobs SET result = ? WHERE id = ?`).run(JSON.stringify({ provider: 'telebirr', reference: REF, amountMinor: 300000, occurredAt: '14/12/2026 10:00' }), 'rj_7990000004');
    expect((await match(wrongAmount.claimId)).candidates[0]!.comparison.reasons).toContain('date_differs');
  });

  it('agreeing optional evidence is accepted; absent optional evidence does not block', async () => {
    await sendEvents(env, device, [raw()]);
    const { claimId } = await customer('7990000005', REF, 'screenshot', { payerName: 'qa  SAMPLE payer', occurredAt: '15/12/2026 19:58:00' });
    expect((await match(claimId)).outcome).toBe('unique');
  });
});

describe('duplicates, rivals and fraud controls', () => {
  it('repeated SMS delivery: one transaction, no credit; a customer reference never creates a merchant credit', async () => {
    const same = raw();
    await sendEvents(env, device, [same]);
    await sendEvents(env, device, [same]);
    await sendEvents(env, device, [raw()]); // delivered again under another event id
    const { claimId } = await customer('7990000006', REF);
    expect((await match(claimId)).outcome).toBe('unique');
    expect(n('incoming_credits')).toBe(0);
    await customer('7990000106', REF); // the same customer path again changes nothing financial
    expect(n('incoming_credits')).toBe(0);
  });

  it('a repeated receipt submission opens no second claim', async () => {
    const a = await customer('7990000007', REF);
    expect(a.claimId).toBeTruthy();
    const e = q<{ id: string; status: string; price_minor: number }>(`SELECT id, status, price_minor FROM enrollments`);
    expect(await submitClaim(env, e, 'telebirr', REF, undefined, 'tg:7990000007')).toMatchObject({ error: 'claim_already_open' });
    expect(n('payment_claims')).toBe(1);
  });

  it('two customers with one transaction: both are flagged for manual review and only one can ever be paid', async () => {
    await sendEvents(env, device, [raw()]);
    const a = await customer('7990000008', REF);
    const b = await customer('7990000009', REF);
    expect((await match(a.claimId)).outcome).toBe('multiple');
    expect((await match(b.claimId)).outcome).toBe('multiple');
    await command(env, ADMIN, `/approve_statement ${a.claimId} 3000 verified on the merchant statement for the first customer`);
    await command(env, ADMIN, `/approve_statement ${b.claimId} 3000 verified on the merchant statement for the second customer`);
    expect(safe()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
  });

  it('concurrent approvals of one claim allocate it once', async () => {
    const { claimId } = await customer('7990000010', REF);
    await sendEvents(env, device, [raw()]);
    await Promise.allSettled([1, 2, 3].map((i) => command(env, ADMIN, `/approve_statement ${claimId} 3000 verified on the merchant statement run ${i}`)));
    expect(safe()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
  });

  it('a refunded transaction still blocks reuse of its reference', async () => {
    const a = await customer('7990000011', REF);
    await command(env, ADMIN, `/approve_statement ${a.claimId} 3000 verified on the merchant statement for this customer`);
    await command(env, ADMIN, `/refund ${a.enrollmentId} customer refunded outside the system entirely`);
    const b = await customer('7990000012', REF);
    expect(q(`SELECT status s FROM payment_claims WHERE id = ?`, b.claimId)).toMatchObject({ s: 'review' });
    await command(env, ADMIN, `/approve_statement ${b.claimId} 3000 trying to reuse the refunded transaction`);
    expect(safe().alloc).toBe(1);
  });

  it('a device that is not the paired one cannot submit merchant evidence', async () => {
    const impostor = { id: device.id, key: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey };
    const r = await sendEvents(env, impostor, [raw()]);
    expect(r.status).toBe(401);
    expect(n('sms_candidates')).toBe(0);
    const unknown = await sendEvents(env, { id: 'd_unknown', key: impostor.key }, [raw()]);
    expect(unknown.status).toBe(401);
  });
});

describe('approval: the receiving account cannot be established from this SMS', () => {
  it('/sms_accept records the credit but /approve is refused (no receiving account): the statement path pays, once, with every downstream record', async () => {
    const { claimId, enrollmentId } = await customer('7990000013', REF);
    await sendEvents(env, device, [raw()]);
    const cand = q<{ id: string }>('SELECT id FROM sms_candidates').id;
    await command(env, ADMIN, `/sms_accept ${cand} checked against the merchant statement`);
    expect(q('SELECT status s, account_ref a FROM incoming_credits')).toEqual({ s: 'available', a: null });
    expect(q('SELECT status s FROM payment_claims')).toEqual({ s: 'review' }); // held for a person, never automatic
    await command(env, '7990000099', `/approve ${claimId} trying without any rights at all`);
    expect(safe().paid).toBe(0);
    await command(env, ADMIN, `/approve ${claimId} the SMS credit has no receiving account yet`);
    expect(lastReply(ADMIN)).toMatch(/^(Not approved|Refused)/);
    expect(safe()).toEqual({ credits: 1, alloc: 0, ent: 0, comm: 0, paid: 0 });
    await command(env, ADMIN, `/approve_statement ${claimId} 3000 verified on the merchant statement`);
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(q('SELECT commission_minor c, company_share_minor s, gross_minor g FROM commission_earnings')).toEqual({ c: 50000, s: 250000, g: 300000 });
    expect(q('SELECT price_minor p FROM enrollments WHERE id = ?', enrollmentId)).toEqual({ p: 300000 }); // the 3,300 reference never overrides the frozen price
    await processOutbox(env);
    expect(lastReply('7990000013')).toMatch(/Your payment has been verified/);
  });

  it('nothing is paid, recognized or entitled by unverified evidence alone', async () => {
    await customer('7990000014', REF);
    await sendEvents(env, device, [raw()]);
    expect(safe()).toEqual({ credits: 0, alloc: 0, ent: 0, comm: 0, paid: 0 });
  });
});

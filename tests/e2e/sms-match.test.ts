// MC-FINAL-SMS-006: backend three-field matching (amount, date, payer name) of a customer's receipt evidence against
// independently received merchant SMS. Sanitized fictional text; mock Telegram; synthetic device. A match is advisory only.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { ADMIN, command, lastReply, makeEnv, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { matchClaim } from '../../apps/worker/src/payments/sms-match.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let device: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
beforeEach(async () => {
  ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', PAYMENT_FLOW_ENABLED: 'true', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', AUTO_MATCH_CBE_ENABLED: 'false', AUTO_MATCH_TELEBIRR_ENABLED: 'false' }));
  device = await pairDevice(env);
});

// 2026-12-11T09:00Z is 12:00 on 11 December in Addis Ababa; the SMS is received 30 s earlier.
const cbe = (o: { amount?: string; name?: string; recv?: string; verb?: string } = {}) =>
  `Dear Abebe, You ${o.verb ?? 'have received'} ETB ${o.amount ?? '3,150.00'} from 1*****4321 (${o.name ?? 'KEBEDE BEKELE'}) to your account 1*****${o.recv ?? '2065'}. Your current balance is ETB 99,999.50. Thank you for banking with CBE. https://example.invalid/receipt/FT26URLTRAP1 https://example.invalid/feedback`;
const tb = (o: { amount?: string; name?: string; date?: string; ref?: string } = {}) =>
  `Dear Abebe, You have received ETB ${o.amount ?? '3,150.00'} from ${o.name ?? 'Kebede Bekele'} (2519****1234) 4455 on ${o.date ?? '11/12/2026 11:58:12'}. Transaction number ${o.ref ?? 'DLA1B2C3D4'}. Your current E-Money Account balance is ETB 7,500.00. Thank you for using telebirr.`;
let seq = 0;
const raw = (sender: string, body: string, at = new Date(clock.now() - 30_000).toISOString(), eventId = `sms-${Date.now().toString(36)}-${++seq}`) => ({ eventId, type: 'sms_raw', sender, body, occurredAt: at });

/** A registered M_S Trading customer (3,150 ETB) with a typed-reference claim and a finished receipt read carrying the given fields. */
async function claimant(u: string, provider: 'CBE' | 'telebirr', receipt: Record<string, unknown> | null) {
  await startIn(env, u, 'en');
  await tap(env, u, 'Register Now');
  await tap(env, u, 'M_S Trading');
  await tap(env, u, 'Complete Registration');
  await tap(env, u, 'Submit Receipt');
  await tap(env, u, provider);
  await tap(env, u, 'Enter Reference Manually');
  await webhook(env, { message: { text: provider === 'CBE' ? `FT26M${u.slice(-6)}` : `TBM${u.slice(-8)}`, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  const claim = q<{ id: string; eid: string }>(`SELECT c.id, e.id eid FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
  if (receipt) {
    const job = `rj_${u}`;
    db.raw.prepare(`INSERT INTO receipt_jobs (id, telegram_user_id, enrollment_id, provider, file_id, file_unique_id, kind, status, result, created_at) VALUES (?, ?, ?, ?, 'f', ?, 'photo', 'done', ?, '2026-12-11T08:00:00Z')`).run(job, u, claim.eid, provider === 'CBE' ? 'cbe' : 'telebirr', `fu${u}`, JSON.stringify({ provider: provider === 'CBE' ? 'cbe' : 'telebirr', amountMinor: 315000, ...receipt }));
    db.raw.prepare(`UPDATE payment_claims SET receipt_job_id = ?, receipt_amount_minor = ? WHERE id = ?`).run(job, 315000, claim.id);
  }
  return claim.id;
}
const R = { payerName: 'Kebede Bekele', occurredAt: '11/12/2026 11:58:00' };
const outcome = async (id: string) => (await matchClaim(env, id))!.outcome;
const safe = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });

describe('genuine-format SMS is captured as an evidence candidate', () => {
  it('a CBE message: principal amount, receiving account and direction stored; no reference invented; balance and links ignored; review state', async () => {
    const r = await sendEvents(env, device, [raw('CBE', cbe())]);
    expect(r.json.acks![0]).toMatchObject({ status: 'accepted' });
    expect(q(`SELECT provider, reference_norm r, amount_minor a, account_ref acct, direction d, parse_status s, review_reason why FROM sms_candidates`)).toMatchObject({ provider: 'cbe', r: null, a: 315000, acct: '2065', d: 'incoming', s: 'review' });
    expect(q<{ why: string }>('SELECT review_reason why FROM sms_candidates').why).toContain('reference_missing');
    expect(safe()).toEqual({ credits: 0, alloc: 0, ent: 0, comm: 0, paid: 0 });
  });
  it('a Telebirr message: amount, transaction number and no receiving account; sender 127 only', async () => {
    await sendEvents(env, device, [raw('127', tb())]);
    expect(q(`SELECT provider, reference_norm r, amount_minor a, account_ref acct FROM sms_candidates`)).toEqual({ provider: 'telebirr', r: 'DLA1B2C3D4', a: 315000, acct: null });
  });
  it('unauthorized senders, outgoing messages and duplicate deliveries add no evidence', async () => {
    const e = raw('CBE', cbe());
    const r = await sendEvents(env, device, [raw('FAKE', cbe()), e, e, raw('CBE', cbe({ verb: 'have sent' }))]);
    expect(r.json.acks!.map((a) => a.status)).toEqual(['rejected', 'accepted', 'duplicate', 'accepted']);
    expect(n('sms_candidates')).toBe(2);
    expect(q(`SELECT count(*) n FROM sms_candidates WHERE direction = 'outgoing'`)).toEqual({ n: 1 });
  });
});

describe('three-field matching', () => {
  it('unique CBE candidate: amount, the reception date and the payer name agree; advisory only', async () => {
    const id = await claimant('7980000001', 'CBE', R);
    await sendEvents(env, device, [raw('CBE', cbe({ name: 'KEBEDE  Bekele' }))]); // capitalization and spacing differ
    expect(await outcome(id)).toBe('unique');
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'sms_match'`).n).toBeGreaterThan(0);
    expect(q<{ payload: string }>(`SELECT payload FROM outbox WHERE dedupe_key LIKE 'alert:smsmatch:%' LIMIT 1`).payload).toContain('ONE merchant SMS candidate');
    await command(env, ADMIN, `/claim ${id}`);
    expect(lastReply(ADMIN)).toMatch(/SMS match by amount, date and name \(unique: sc_\w+\)/);
    expect(lastReply(ADMIN)).toContain('A candidate is not a payment');
    // Nothing else moved: the claim waits, nothing is allocated, paid, commissioned or entitled.
    expect(q('SELECT status s FROM payment_claims')).toEqual({ s: 'pending' });
    expect(safe()).toEqual({ credits: 0, alloc: 0, ent: 0, comm: 0, paid: 0 });
  });

  it('unique Telebirr candidate by the printed transaction date, without a receiving account or a required reference', async () => {
    const id = await claimant('7980000002', 'telebirr', R);
    await sendEvents(env, device, [raw('127', tb({ ref: 'DLZZ9Y8X7W' }))]);
    expect(await outcome(id)).toBe('unique'); // the claim's typed reference differs: it is not needed to identify the candidate
  });

  it('wrong amount: no candidate with that amount', async () => {
    const id = await claimant('7980000003', 'CBE', R);
    await sendEvents(env, device, [raw('CBE', cbe({ amount: '3,000.00' }))]);
    expect(await outcome(id)).toBe('none');
  });

  it('wrong date, wrong payer name, wrong receiving account: conflicting, never unique', async () => {
    const id = await claimant('7980000004', 'CBE', R);
    await sendEvents(env, device, [raw('CBE', cbe(), new Date('2026-12-09T09:00:00Z').toISOString())]);
    expect(await outcome(id)).toBe('conflicting');
    db.raw.prepare('DELETE FROM sms_candidates').run();
    await sendEvents(env, device, [raw('CBE', cbe({ name: 'TADESSE ALEMU' }))]);
    expect(await outcome(id)).toBe('conflicting');
    db.raw.prepare('DELETE FROM sms_candidates').run();
    await sendEvents(env, device, [raw('CBE', cbe({ recv: '9999' }))]);
    expect(await outcome(id)).toBe('conflicting');
  });

  it('an abbreviated or reordered name is not resolved', async () => {
    const id = await claimant('7980000005', 'CBE', { ...R, payerName: 'Kebede B.' });
    await sendEvents(env, device, [raw('CBE', cbe())]);
    expect(await outcome(id)).toBe('conflicting');
  });

  it('missing evidence goes to manual review: no receipt read, no payer name, no date', async () => {
    await sendEvents(env, device, [raw('CBE', cbe())]);
    for (const [i, receipt] of [[6, null], [7, { occurredAt: R.occurredAt }], [8, { payerName: R.payerName }]] as const) {
      const id = await claimant(`798000000${i}`, 'CBE', receipt);
      expect(await outcome(id)).toBe('missing');
    }
  });

  it('several identical candidates, or two customers who fit one SMS, stay manual', async () => {
    const a = await claimant('7980000009', 'CBE', R);
    await sendEvents(env, device, [raw('CBE', cbe())]);
    expect(await outcome(a)).toBe('unique');
    const b = await claimant('7980000010', 'CBE', R); // a second customer with identical receipt evidence
    expect(await outcome(a)).toBe('multiple');
    expect(await outcome(b)).toBe('multiple');
    db.raw.prepare(`DELETE FROM payment_claims WHERE id = ?`).run(b);
    await sendEvents(env, device, [raw('CBE', cbe())]);
    expect(await outcome(a)).toBe('multiple'); // two identical SMS candidates
  });

  it('a Telebirr date that could be read two ways is anchored by the reception time, or stays uncertain', async () => {
    const id = await claimant('7980000011', 'telebirr', { ...R, occurredAt: '05/12/2026' });
    await sendEvents(env, device, [raw('127', tb({ date: '05/12/2026 11:58:00' }), new Date('2026-12-05T09:00:00Z').toISOString())]);
    expect(await outcome(id)).toBe('unique'); // the SMS received on 5 December anchors the printed 05/12 to 5 December: one shared reading
    db.raw.prepare('DELETE FROM sms_candidates').run();
    await sendEvents(env, device, [raw('127', tb({ date: '05/12/2026 11:58:00' }))]); // received 11 December: nothing anchors the printed date
    expect(await outcome(id)).toBe('missing'); // both sides could be 5 December or 12 May: uncertain, never a match
  });
});

describe('safeguards are unchanged', () => {
  it('only the existing manual statement approval pays: revenue, commission, entitlement appear then and not before', async () => {
    const id = await claimant('7980000020', 'CBE', R);
    await sendEvents(env, device, [raw('CBE', cbe())]);
    expect(await outcome(id)).toBe('unique');
    await command(env, ADMIN, `/sms_candidates`);
    const cand = q<{ id: string }>('SELECT id FROM sms_candidates').id;
    await command(env, ADMIN, `/sms_accept ${cand} checked the merchant statement`);
    expect(lastReply(ADMIN)).toContain('Not accepted'); // no reference in a genuine CBE SMS: it cannot become a credit
    await command(env, '7980000099', `/approve_statement ${id} 3150 trying without rights`);
    expect(safe().paid).toBe(0);
    await command(env, ADMIN, `/approve_statement ${id} 3150 verified on the merchant statement`);
    expect(safe()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    await command(env, ADMIN, `/approve_statement ${id} 3150 approving the same payment a second time`);
    expect(safe()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    expect(await matchClaim(env, id)).toBeNull(); // a decided claim is no longer matched
  });
});
void T0;

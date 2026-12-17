// MC-SMS-FASTTRACK-002: authorized merchant SMS capture, backend extraction into review candidates, and verified-only
// history. FICTIONAL sender id and message wording only; no real CBE/Telebirr sender or template is assumed.
import { createHash, randomBytes, sign } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { ADMIN, call, clock, command, enroll, lastReply, makeEnv } from '../helpers/env.ts';
import { creditEvent, pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let d: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const SENDER = 'TESTSENDER';
const GOOD = 'SYNTHETIC payment notice: You have received ETB 3,150.00 from A. Person. Ref FT26ABCDE001. Not a real message.';
let n = 0;
const raw = (body: string, p: Record<string, unknown> = {}) => ({ eventId: `rawsms-${Date.now().toString(36)}-${++n}`, type: 'sms_raw', sender: SENDER, body, occurredAt: new Date(clock.now() - 30_000).toISOString(), ...p });

async function signed(path: string, body: unknown) {
  const text = JSON.stringify(body);
  const ts = String(clock.now());
  const nonce = randomBytes(16).toString('hex');
  const sig = sign('sha256', Buffer.from(`POST\n${path}\n${ts}\n${nonce}\n${createHash('sha256').update(text).digest('hex')}`), { key: d.key, dsaEncoding: 'der' }).toString('base64');
  const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': d.id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig }, body: text }, env);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> & { config?: unknown; payments?: Record<string, unknown>[] } };
}
const heartbeat = () => signed('/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.4.0', lastSmsAt: null });

beforeEach(async () => {
  ({ env, db } = makeEnv());
  d = await pairDevice(env);
});

describe('merchant sender authorization', () => {
  it('defaults to no authorized sender: nothing is captured and the heartbeat hands the phone an empty list', async () => {
    expect((await heartbeat()).json.config).toEqual({ senders: [], providers: {}, linked: [] });
    const r = await sendEvents(env, d, [raw(GOOD)]);
    expect(r.json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'sender_not_authorized' });
    expect(q(`SELECT count(*) n FROM sms_candidates`)).toEqual({ n: 0 });
  });

  it('accepts only the owner-configured sender; the heartbeat returns it; another sender is rejected', async () => {
    env.MERCHANT_SMS_SENDERS = `${SENDER}:cbe`;
    expect((await heartbeat()).json.config).toEqual({ senders: [SENDER], providers: { [SENDER]: 'cbe' }, linked: [] });
    expect((await sendEvents(env, d, [raw(GOOD, { sender: 'SOMEONE-ELSE' })])).json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'sender_not_authorized' });
    expect((await sendEvents(env, d, [raw(GOOD)])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
  });
});

describe('backend screening and extraction', () => {
  beforeEach(() => {
    env.MERCHANT_SMS_SENDERS = `${SENDER}:cbe`;
  });

  it('rejects OTP and authentication messages even from an authorized sender, storing nothing', async () => {
    for (const body of ['Your OTP is 123456 ETB 3,300.00', 'Verification code 4411. You have received ETB 5.00', 'Password reset: received ETB 5.00']) {
      expect((await sendEvents(env, d, [raw(body)])).json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'not_payment_message' });
    }
    expect(q(`SELECT count(*) n FROM sms_candidates`)).toEqual({ n: 0 });
  });

  it('extracts an incoming payment into a REVIEW CANDIDATE only: no credit, no claim change, admin alerted, no text in the audit log', async () => {
    const claim = await enroll(env, '7400000001');
    await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26ABCDE001', amountMinor: 315000 }, claim.cookie);
    const r = await sendEvents(env, d, [raw(GOOD)]);
    expect(r.json.acks?.[0]).toMatchObject({ status: 'accepted' });
    expect(q(`SELECT parse_status, provider, reference_norm, amount_minor, currency, direction, verification_status FROM sms_candidates`)).toEqual({
      parse_status: 'extracted', provider: 'cbe', reference_norm: 'FT26ABCDE001', amount_minor: 315000, currency: 'ETB', direction: 'incoming', verification_status: 'pending',
    });
    expect(q(`SELECT count(*) n FROM incoming_credits`)).toEqual({ n: 0 }); // not a credit
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'pending' }); // sender + amount + reference alone never matched it
    expect(q(`SELECT count(*) n FROM outbox WHERE dedupe_key LIKE 'alert:smsc:%'`).n).toBeGreaterThan(0);
    expect(JSON.stringify(db.raw.prepare(`SELECT detail FROM audit_log WHERE action = 'sms_candidate_captured'`).all())).not.toContain('Person');
  });

  it('an unknown or ambiguous format enters review and cannot be accepted as a credit', async () => {
    for (const body of ['ETB 500.00 received. Thanks.', 'You have received ETB 900.00 and sent ETB 100.00 Ref FT26ABCDE002', 'You have received USD 50.00 Ref FT26ABCDE003']) {
      expect((await sendEvents(env, d, [raw(body)])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
    }
    expect(q(`SELECT count(*) n FROM sms_candidates WHERE parse_status = 'review'`)).toEqual({ n: 3 });
    const id = q<{ id: string }>(`SELECT id FROM sms_candidates LIMIT 1`).id;
    await command(env, ADMIN, `/sms_accept ${id} checked`);
    expect(lastReply(ADMIN)).toContain('Not accepted');
    expect(q(`SELECT count(*) n FROM incoming_credits`)).toEqual({ n: 0 });
  });

  it('a duplicate delivery of the same message is one candidate', async () => {
    const e = raw(GOOD);
    await sendEvents(env, d, [e]);
    expect((await sendEvents(env, d, [e])).json.acks?.[0]).toMatchObject({ status: 'duplicate' });
    expect(q(`SELECT count(*) n FROM sms_candidates`)).toEqual({ n: 1 });
  });

  it('unverified candidates are deleted after the fixed 30-day retention (the old variable cannot shorten or extend it); rejecting deletes the text at once', async () => {
    env.SMS_CANDIDATE_RETENTION_DAYS = '1'; // 024: ignored
    await sendEvents(env, d, [raw(GOOD), raw(GOOD + ' two', { eventId: 'rawsms-second-0001' })]);
    const id = q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY id LIMIT 1`).id;
    await command(env, ADMIN, `/sms_reject ${id} not ours`);
    expect(q(`SELECT body FROM sms_candidates WHERE id = ?`, id)).toEqual({ body: null });
    const t0 = clock.now();
    clock.now = () => t0 + 2 * 86400_000;
    await runScheduled(env, '*/5 * * * *');
    expect(q(`SELECT count(*) n FROM sms_candidates`)).toEqual({ n: 2 });
    clock.now = () => t0 + 31 * 86400_000;
    await runScheduled(env, '*/5 * * * *');
    expect(q(`SELECT count(*) n FROM sms_candidates`)).toEqual({ n: 0 });
  });
});

describe('verified payment history', () => {
  it('lists nothing for captured, accepted or synced messages; lists a payment only after a human approval allocates it', async () => {
    env.MERCHANT_SMS_SENDERS = `${SENDER}:cbe`;
    const e = await enroll(env, '7400000002');
    const claimId = String((await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26ABCDE001', amountMinor: 315000 }, e.cookie)).json.claimId);
    await sendEvents(env, d, [raw(GOOD)]);
    expect((await signed('/device/payments', {})).json.payments).toEqual([]); // captured and synced is not verified

    const id = q<{ id: string }>(`SELECT id FROM sms_candidates`).id;
    await command(env, ADMIN, `/sms_accept ${id} checked the merchant statement`);
    expect(lastReply(ADMIN)).toContain('not a verified payment');
    expect(q(`SELECT status, account_ref, template_id FROM incoming_credits`)).toEqual({ status: 'available', account_ref: null, template_id: 'backend-sms-v1' });
    expect((await signed('/device/payments', {})).json.payments).toEqual([]); // a recorded credit is still not verified
    expect(q(`SELECT status FROM payment_claims WHERE id = ?`, claimId)).toEqual({ status: 'review' }); // held for a human: no allocation, no automatic approval
    expect(q(`SELECT count(*) n FROM allocations`)).toEqual({ n: 0 });
    // Neither the receipt claim nor an accepted SMS candidate grants access: no entitlement, no invitation, enrollment still unpaid.
    expect(q(`SELECT (SELECT count(*) FROM entitlements) ent, (SELECT count(*) FROM invites) inv, (SELECT count(*) FROM enrollments WHERE status = 'paid') paid`)).toEqual({ ent: 0, inv: 0, paid: 0 });

    await command(env, ADMIN, `/approve_statement ${claimId} 3150 verified in the merchant statement`);
    expect(q(`SELECT count(*) n FROM entitlements`)).toEqual({ n: 1 }); // only the human approval grants access
    const h = (await signed('/device/payments', {})).json.payments ?? [];
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ status: 'verified', provider: 'cbe', reference: 'FT26ABCDE001', amountMinor: 315000, sender: SENDER, body: GOOD });
    // The verified text survives retention; an unverified one would not.
    { const t = clock.now() + 40 * 86400_000; clock.now = () => t; }
    await runScheduled(env, '*/5 * * * *');
    expect(q(`SELECT count(*) n FROM sms_candidates`)).toEqual({ n: 1 });
  });

  it('structured recognised-template credits still work unchanged and a device cannot read another device\'s history', async () => {
    expect((await sendEvents(env, d, [creditEvent({ reference: 'FT26ABCDE777' })])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
    const other = await pairDevice(env);
    const saved = d;
    d = other;
    expect((await signed('/device/payments', {})).json.payments).toEqual([]);
    d = saved;
  });
});

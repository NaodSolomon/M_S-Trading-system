// MC-TELEBIRR-RECEIVER-001: the Worker side of the merchant SMS receiver path, as the 0.5.0 app uses it. FICTIONAL messages
// (tests/fixtures/telebirr.ts), in-memory database, mock Telegram, synthetic signed device: nothing live, no real SMS.
import { createHash, randomBytes, sign } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { ATTEMPT_DEADLINE_MS, clock, type Env } from '../../apps/worker/src/core.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { deviceHealth } from '../../apps/worker/src/device/health.ts';
import { ADMIN, command, lastReply, makeEnv, startIn, tap } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { FIXTURE } from '../fixtures/telebirr.ts';

const ENV: Partial<Env> = {
  MANUAL_APPROVAL_OVERRIDE: 'false',
  REFERENCE_REDEMPTION: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  ALLOWED_TEMPLATES: 'backend-sms-v1',
  RECEIVING_ACCOUNTS: 'telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  INFLUENCER_2_NAME: 'Bertemios',
};
// 18:49 Addis Ababa (UTC+3), the incident's claim time.
const T = Date.parse('2026-12-17T15:49:00.000Z');
const REF = 'QAREF001'; // FIXTURE prints "QA-REF-001"
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let d: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
let seq = 0;
const raw = (body = FIXTURE, p: Record<string, unknown> = {}) => ({ eventId: `sms-r022-${++seq}`, type: 'sms_raw', sender: '127', body, occurredAt: new Date(clock.now() - 20_000).toISOString(), ...p });

/** A signed request exactly as the app sends it, with control over the phone's clock and signature. */
async function signed(path: string, body: unknown, o: { ts?: number; dev?: Device; badSig?: boolean; nonce?: string } = {}) {
  const dev = o.dev ?? d;
  const text = JSON.stringify(body);
  const ts = String(o.ts ?? clock.now());
  const nonce = o.nonce ?? randomBytes(16).toString('hex');
  const canonical = `POST\n${path}\n${ts}\n${nonce}\n${createHash('sha256').update(o.badSig ? text + ' ' : text).digest('hex')}`;
  const sig = sign('sha256', Buffer.from(canonical), { key: dev.key, dsaEncoding: 'der' }).toString('base64');
  const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': dev.id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig }, body: text }, env);
  return { status: res.status, date: res.headers.get('date'), json: (await res.json()) as Record<string, unknown> & { acks?: { eventId: string; status: string; reason?: string }[]; config?: { senders: string[]; providers: Record<string, string> } } };
}
const base = { smsPermission: true, queueDepth: 0, appVersion: '0.5.0', lastSmsAt: null };
const stages022 = { received: 9, ignored: 5, unparsed: 0, parsed: 0, notifications: 0, captured: 2, ambiguous: 1, ignSender: 3, ignNotPayment: 0, ignCaptureOff: 2, queued: 3, sent: 3, accepted: 2, duplicate: 1, rejected: 0 };

const enrollmentOf = (u: string) => q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
async function kmoney(u: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, 'Register Now');
  await tap(env, u, 'Complete Registration');
  return enrollmentOf(u);
}
/** The one-time owner act: link this phone to the telebirr receiving account, with one captured SMS as evidence. */
async function link() {
  await sendEvents(env, d, [raw(FIXTURE.replace('QA-REF-001', 'QA-SETUP-01').replace('3,000.00', '10.00'))]);
  const cand = q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`).id;
  await command(env, ADMIN, `/associate ${cand} telebirr merchant app, 17 Dec, 10 birr setup payment`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}

beforeEach(async () => {
  ({ env, db } = makeEnv(ENV));
  clock.now = () => T;
  d = await pairDevice(env);
});

describe('delivery to the backend', () => {
  it('a duplicate delivery (same event id, or the same SMS seen again) is idempotent: one candidate, one credit', async () => {
    await link();
    const ev = raw();
    expect((await sendEvents(env, d, [ev])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
    expect((await sendEvents(env, d, [ev])).json.acks?.[0]).toMatchObject({ status: 'duplicate' }); // the phone resent after a lost reply
    expect((await sendEvents(env, d, [raw()])).json.acks?.[0]?.status).toMatch(/accepted|duplicate/); // a second broadcast of the same SMS
    expect(n(`sms_candidates WHERE event_id = '${ev.eventId}'`)).toBe(1);
    expect(n(`incoming_credits WHERE reference_norm = '${REF}'`)).toBe(1);
  });

  it('offline -> online: events queued for hours upload later with a fresh signature and keep their original time', async () => {
    const queued = [raw(FIXTURE, { occurredAt: new Date(T - 6 * 3600_000).toISOString() }), raw(FIXTURE.replace('QA-REF-001', 'QA-REF-002'), { occurredAt: new Date(T - 5 * 3600_000).toISOString() })];
    const r = await sendEvents(env, d, queued);
    expect(r.json.acks?.map((a) => a.status)).toEqual(['accepted', 'accepted']);
    expect(q(`SELECT occurred_at FROM sms_candidates WHERE event_id = ?`, queued[0]!.eventId)).toEqual({ occurred_at: queued[0]!.occurredAt });
  });

  it('late credit after a claim: the claim ends at its deadline; the SMS uploaded at 18:53 still becomes an available credit; a retry is approved', async () => {
    await link();
    const u = '7990220001';
    const e = await kmoney(u);
    const c = (await submitClaim(env, e, 'telebirr', REF, undefined, `tg:${u}`)) as { claimId: string };
    clock.now = () => T + ATTEMPT_DEADLINE_MS + 10_000;
    await runScheduled(env, '* * * * *');
    expect(q(`SELECT review_reason FROM payment_claims WHERE id = ?`, c.claimId)).toEqual({ review_reason: 'verification_timeout' });
    clock.now = () => T + 4 * 60_000; // 18:53: pairing / arrival delay, not a lost SMS
    expect((await sendEvents(env, d, [raw(FIXTURE, { occurredAt: new Date(T + 10_000).toISOString() })])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
    expect(q(`SELECT status, account_ref FROM incoming_credits WHERE reference_norm = ?`, REF)).toEqual({ status: 'available', account_ref: null }); // never backfilled
    expect(n('allocations')).toBe(0); // the deadline policy is unchanged: no silent late approval
    expect(await submitClaim(env, enrollmentOf(u), 'telebirr', REF, undefined, `tg:${u}`)).toMatchObject({ outcome: 'approved' });
  });
});

describe('sender authorization and screening', () => {
  it('missing sender config: the heartbeat hands the phone no sender (capture stays off) and a raw SMS is refused', async () => {
    env.MERCHANT_SMS_SENDERS = '';
    expect((await signed('/device/heartbeat', base)).json.config).toEqual({ senders: [], providers: {}, linked: [] });
    expect((await sendEvents(env, d, [raw()])).json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'sender_not_authorized' });
    expect(n('sms_candidates')).toBe(0);
  });

  it('the heartbeat names each verified sender\'s provider, so the phone can report an unclear message without its text', async () => {
    expect((await signed('/device/heartbeat', base)).json.config).toEqual({ senders: ['127', 'CBE'], providers: { CBE: 'cbe', '127': 'telebirr' }, linked: [] });
    const notice = { eventId: 'sms-r022-notice-1', type: 'unparsed', provider: 'telebirr', occurredAt: new Date(T - 5_000).toISOString() };
    expect((await sendEvents(env, d, [notice])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
    expect([n('sms_candidates'), n('incoming_credits'), n(`audit_log WHERE action = 'unparsed_sms'`)]).toEqual([0, 0, 1]);
    expect(n(`outbox WHERE dedupe_key LIKE 'alert:unparsed:%'`)).toBeGreaterThan(0);
  });

  it('consent withdrawn by the owner (sender removed) or a revoked phone: nothing more is accepted', async () => {
    expect((await sendEvents(env, d, [raw()])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
    env.MERCHANT_SMS_SENDERS = 'CBE:cbe';
    expect((await signed('/device/heartbeat', base)).json.config?.senders).toEqual(['CBE']);
    expect((await sendEvents(env, d, [raw(FIXTURE.replace('QA-REF-001', 'QA-REF-003'))])).json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'sender_not_authorized' });
    await command(env, ADMIN, `/revoke_device ${d.id}`);
    const r = await signed('/device/events', { events: [raw()] });
    expect([r.status, r.json.reason]).toEqual([401, 'unknown_or_revoked']);
  });

  it('unauthorized senders, OTPs and non-payment text are refused and never stored', async () => {
    for (const [ev, reason] of [
      [raw(FIXTURE, { sender: '+127' }), 'sender_not_authorized'], // no alias is adopted
      [raw(FIXTURE, { sender: 'TELEBIRR' }), 'sender_not_authorized'],
      [raw('Your telebirr verification code is 482913. ETB 1.00'), 'not_payment_message'],
      [raw('Your OTP is 1234 for receiving ETB 50.00'), 'not_payment_message'],
    ] as const) expect((await sendEvents(env, d, [ev])).json.acks?.[0]).toMatchObject({ status: 'rejected', reason });
    expect(n('sms_candidates')).toBe(0);
  });
});

describe('signed device requests and clocks', () => {
  it('a bad signature, an unknown device and a replayed nonce are refused with a reason code', async () => {
    expect((await signed('/device/events', { events: [raw()] }, { badSig: true })).json.reason).toBe('bad_signature');
    const nonce = randomBytes(16).toString('hex');
    expect((await signed('/device/heartbeat', base, { nonce })).status).toBe(200);
    expect((await signed('/device/heartbeat', base, { nonce })).json.reason).toBe('replay');
    const stranger = { ...d, id: 'd_000000000000' };
    expect((await signed('/device/heartbeat', base, { dev: stranger })).json.reason).toBe('unknown_or_revoked');
  });

  it('clock skew: a phone 7 minutes off is refused as "stale"; the reply carries the server Date the phone corrects from', async () => {
    const r = await signed('/device/events', { events: [raw()] }, { ts: T - 7 * 60_000 });
    expect([r.status, r.json.reason]).toEqual([401, 'stale']);
    // The app signs with phone time + (Date header - phone time); in tests the reference is the server clock itself.
    expect((await signed('/device/events', { events: [raw()] }, { ts: T })).json.acks?.[0]).toMatchObject({ status: 'accepted' });
  });

  it('a service-centre time in the future is refused for good, which is why the 0.5.0 phone never sends one', async () => {
    const ahead = raw(FIXTURE, { occurredAt: new Date(T + 3 * 3600_000).toISOString() });
    expect((await sendEvents(env, d, [ahead])).json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'future_timestamp' });
    expect((await sendEvents(env, d, [{ ...ahead, eventId: 'sms-r022-clamped', occurredAt: new Date(T - 1_000).toISOString() }])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
  });
});

describe('stage counters', () => {
  it('persist per phone, sanitized: phone report + server acks, capture readiness, no SMS content anywhere', async () => {
    const first = raw();
    await sendEvents(env, d, [first]);
    await sendEvents(env, d, [first]); // the phone resends after a lost reply: duplicate
    await sendEvents(env, d, [raw(FIXTURE, { sender: 'SOMEONE' }), raw('Your OTP is 1234 ETB 5.00')]);
    expect((await signed('/device/heartbeat', { ...base, stages: stages022, captureReady: false, lastAckAt: new Date(T - 60_000).toISOString(), clockOffsetS: 0 })).status).toBe(200);
    const [h] = await deviceHealth(env);
    expect(h).toMatchObject({
      id: d.id, status: 'active', recentContact: true, smsPermission: true, captureReady: false, appVersion: '0.5.0', queueDepth: 0, clockOffsetS: 0,
      phone: stages022, phoneLastAckAt: new Date(T - 60_000).toISOString(),
      server: { accepted: 1, duplicate: 1, rejected: { sender_not_authorized: 1, not_payment_message: 1 }, lastAckAt: new Date(T).toISOString() },
      telebirrLinked: false,
    });
    expect(h!.lastHeartbeatAt).toBe(new Date(T).toISOString());
    await command(env, ADMIN, '/devices');
    const out = lastReply(ADMIN);
    expect(out).toContain('capture NOT READY (sender list or consent missing on the phone); telebirr account link none');
    expect(out).toContain('payment while capture off 2');
    expect(out).toContain('server: accepted 1, duplicate 1, refused sender_not_authorized 1, not_payment_message 1');
    await command(env, ADMIN, '/diagnose');
    expect(lastReply(ADMIN)).toContain('capture NOT READY');
    for (const secret of ['QA Sample Payer', 'QA-REF-001', 'QAREF001', '15,416.30', '2519', 'You have received', 'OTP', 'SOMEONE']) {
      expect(JSON.stringify(h)).not.toContain(secret);
      expect(out).not.toContain(secret);
    }
  });

  it('older apps stay accepted (0.4.0 and 007A shapes); unknown or content fields are refused', async () => {
    expect((await signed('/device/heartbeat', { ...base, appVersion: '0.4.0', stages: { received: 1, ignored: 1, unparsed: 0, parsed: 0, notifications: 0 } })).status).toBe(200);
    expect((await deviceHealth(env))[0]).toMatchObject({ captureReady: null, phone: { received: 1, ignored: 1 } });
    expect((await signed('/device/heartbeat', { ...base, appVersion: '0.2.0' })).status).toBe(200);
    expect((await signed('/device/heartbeat', { ...base, stages: { ...stages022, body: 'x' } })).status).toBe(400);
    expect((await signed('/device/heartbeat', { ...base, sender: '127' })).status).toBe(400);
  });

  it('counting never blocks ingestion (e.g. migration 0017 not applied yet)', async () => {
    db.raw.exec('DROP TABLE device_stage_counters');
    expect((await sendEvents(env, d, [raw()])).json.acks?.[0]).toMatchObject({ status: 'accepted' });
    expect((await deviceHealth(env))[0]!.server).toEqual({ accepted: 0, duplicate: 0, rejected: {}, lastAckAt: null });
  });
});

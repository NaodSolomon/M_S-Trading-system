// Device sync authentication + automated reconciliation, with SYNTHETIC credits only.
import { beforeEach, describe, expect, it } from 'vitest';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { ADMIN, T0, call, clock, command, enroll, lastReply, makeEnv, mockTelegram, processOutbox } from '../helpers/env.ts';
import { app } from '../../apps/worker/src/index.ts';
import { derToP1363 } from '../../apps/worker/src/device/index.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const count = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;

interface Device {
  id: string;
  key: KeyObject;
}

async function pair(): Promise<Device> {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  await command(env, ADMIN, '/paircode');
  const code = /: ([A-Z0-9]{8})/.exec(lastReply(ADMIN))![1]!;
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const r = await call(env, 'POST', '/device/pair', { code, publicKeySpki: spki, label: 'merchant phone (synthetic)' });
  expect(r.status).toBe(200);
  return { id: String(r.json.deviceId), key: privateKey };
}

async function signed(d: Device, path: string, body: unknown, o: { ts?: number; nonce?: string; sendBody?: string; key?: KeyObject } = {}) {
  const text = JSON.stringify(body);
  const ts = String(o.ts ?? clock.now());
  const nonce = o.nonce ?? randomBytes(16).toString('hex');
  const canonical = `POST\n${path}\n${ts}\n${nonce}\n${createHash('sha256').update(text).digest('hex')}`;
  const sig = sign('sha256', Buffer.from(canonical), { key: o.key ?? d.key, dsaEncoding: 'der' }).toString('base64');
  const res = await app.request(
    path,
    { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': d.id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig }, body: o.sendBody ?? text },
    env,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> & { acks?: { eventId: string; status: string; reason?: string }[] } };
}

let seq = 0;
function credit(p: Partial<Record<string, unknown>> = {}) {
  return {
    eventId: `evt-${String(++seq).padStart(6, '0')}`,
    type: 'credit',
    provider: 'cbe',
    reference: 'FT00A1234567',
    amountMinor: 315000,
    currency: 'ETB',
    accountRef: '1234',
    payerHint: '9876',
    templateId: 'synthetic-cbe-v1',
    synthetic: true,
    occurredAt: new Date(clock.now() - 60_000).toISOString(),
    ...p,
  };
}

async function claim(tgId: string, reference: string, opts: { ref?: string; provider?: string; amountMinor?: number; payerHint?: string } = {}) {
  const e = await enroll(env, tgId, opts.ref);
  const r = await call(env, 'POST', '/api/claims', { provider: opts.provider ?? 'cbe', reference, amountMinor: opts.amountMinor ?? Number(e.json.priceMinor), ...(opts.payerHint ? { payerHint: opts.payerHint } : {}) }, e.cookie);
  return { claimId: String(r.json.claimId), outcome: r.json.outcome };
}

const claimRow = (id: string) => q<{ status: string; review_reason: string | null }>('SELECT status, review_reason FROM payment_claims WHERE id = ?', id);

describe('device authentication', () => {
  let d: Device;
  beforeEach(async () => {
    ({ env, db } = makeEnv());
    d = await pair();
  });

  it('pairing code is single-use and expires', async () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    await command(env, ADMIN, '/paircode');
    const code = /: ([A-Z0-9]{8})/.exec(lastReply(ADMIN))![1]!;
    clock.now = () => T0 + 16 * 60_000;
    expect((await call(env, 'POST', '/device/pair', { code, publicKeySpki: spki, label: 'x' })).status).toBe(401);
    expect(count('devices')).toBe(1);
  });

  it('SEC-04: pairing failures are limited per visitor and never leave a device_paired audit row', async () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const bad = { code: 'ZZZZZZZZ', publicKeySpki: spki, label: 'x' };
    const paired = count(`audit_log WHERE action = 'device_paired'`);
    for (let i = 0; i < 10; i++) expect((await call(env, 'POST', '/device/pair', bad, undefined, { 'cf-connecting-ip': '203.0.113.7' })).status).toBe(401);
    expect((await call(env, 'POST', '/device/pair', bad, undefined, { 'cf-connecting-ip': '203.0.113.7' })).status).toBe(429);
    expect(count(`audit_log WHERE action = 'device_pair_failed'`)).toBe(10);
    expect(count(`audit_log WHERE action = 'device_paired'`)).toBe(paired);
    await command(env, ADMIN, '/paircode');
    const code = /: ([A-Z0-9]{8})/.exec(lastReply(ADMIN))![1]!;
    expect((await call(env, 'POST', '/device/pair', { ...bad, code }, undefined, { 'cf-connecting-ip': '198.51.100.9' })).status).toBe(200);
    expect(count(`audit_log WHERE action = 'device_paired'`)).toBe(paired + 1);
  });

  it('accepts a valid signed batch and acks deterministically on retry', async () => {
    const ev = credit();
    const r1 = await signed(d, '/device/events', { events: [ev] });
    expect(r1.json.acks).toEqual([{ eventId: ev.eventId, status: 'accepted' }]);
    const r2 = await signed(d, '/device/events', { events: [ev] });
    expect(r2.json.acks).toEqual([{ eventId: ev.eventId, status: 'duplicate' }]);
    const r3 = await signed(d, '/device/events', { events: [credit()] }); // same reference and facts, new event id
    expect(r3.json.acks?.[0]).toMatchObject({ status: 'duplicate', reason: 'corroborated' });
    const r4 = await signed(d, '/device/events', { events: [credit({ amountMinor: 1000 })] }); // same reference, different amount
    expect(r4.json.acks?.[0]).toMatchObject({ status: 'duplicate', reason: 'reference_already_recorded' });
    expect(count('incoming_credits')).toBe(1);
    expect(q('SELECT amount_minor FROM incoming_credits')).toEqual({ amount_minor: 315000 }); // the first record is kept
  });

  it('WO-162: one credit seen by SMS and by notification is one credit with two observations; a mismatch alerts, a match does not', async () => {
    const sms = credit({ reference: 'FT26CHAN001A' });
    const ntf = credit({ reference: 'FT26CHAN001A', channel: 'notification' });
    expect((await signed(d, '/device/events', { events: [sms] })).json.acks?.[0]?.status).toBe('accepted');
    expect((await signed(d, '/device/events', { events: [ntf] })).json.acks?.[0]).toMatchObject({ status: 'duplicate', reason: 'corroborated' });
    expect((await signed(d, '/device/events', { events: [ntf] })).json.acks?.[0]).toMatchObject({ status: 'duplicate', reason: 'corroborated' }); // phone retry: idempotent
    expect(count('incoming_credits')).toBe(1);
    expect(q('SELECT channel FROM incoming_credits')).toEqual({ channel: 'sms' });
    expect(db.raw.prepare('SELECT channel, event_id FROM credit_observations ORDER BY observed_at, channel DESC').all()).toEqual([
      { channel: 'sms', event_id: sms.eventId },
      { channel: 'notification', event_id: ntf.eventId },
    ]);
    expect(count(`outbox WHERE dedupe_key LIKE 'alert:dupref:%'`)).toBe(0); // no alert for the same facts
    // Notification first, then a conflicting SMS (other receiving account): kept as the first record, alert raised.
    expect((await signed(d, '/device/events', { events: [credit({ reference: 'FT26CHAN002B', channel: 'notification' })] })).json.acks?.[0]?.status).toBe('accepted');
    expect((await signed(d, '/device/events', { events: [credit({ reference: 'FT26CHAN002B', accountRef: '9999' })] })).json.acks?.[0]).toMatchObject({ reason: 'reference_already_recorded' });
    expect(q(`SELECT channel, account_ref FROM incoming_credits WHERE reference_norm = 'FT26CHAN002B'`)).toEqual({ channel: 'notification', account_ref: '1234' });
    expect(count(`outbox WHERE dedupe_key LIKE 'alert:dupref:cbe:FT26CHAN002B:%'`)).toBe(1);
    expect(await signed(d, '/device/events', { events: [credit({ reference: 'FT26CHAN003C', channel: 'push' })] })).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } }); // unknown channel: refused by id (024)
  });

  it.each([
    ['tampered body', { sendBody: JSON.stringify({ events: [credit({ amountMinor: 1 })] }) }, 'bad_signature'],
    ['stale timestamp', { ts: T0 - 6 * 60_000 }, 'stale'],
    ['wrong key', { key: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey }, 'bad_signature'],
  ])('rejects %s', async (_n, o, reason) => {
    const r = await signed(d, '/device/events', { events: [credit()] }, o);
    expect(r).toMatchObject({ status: 401, json: { reason } });
    expect(count('incoming_credits')).toBe(0);
  });

  it('rejects replayed nonce, revoked and unknown devices', async () => {
    await signed(d, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.1.0', lastSmsAt: null }, { nonce: 'n'.repeat(32) });
    expect((await signed(d, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.1.0', lastSmsAt: null }, { nonce: 'n'.repeat(32) })).json.reason).toBe('replay');
    expect((await signed({ ...d, id: 'd_aaaaaaaaaaaa' }, '/device/events', { events: [credit()] })).json.reason).toBe('unknown_or_revoked');
    await command(env, ADMIN, `/revoke_device ${d.id}`);
    expect((await signed(d, '/device/events', { events: [credit()] })).json.reason).toBe('unknown_or_revoked');
  });

  it('validates payload, size, event age and synthetic policy', async () => {
    // 024: a malformed event is refused by id (status 200, per-event ack); a malformed envelope is still a 400.
    expect(await signed(d, '/device/events', { events: [{ ...credit(), raw: 'sms body' }] })).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } });
    expect(await signed(d, '/device/events', { events: [credit({ type: 'debit' })] })).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } });
    expect((await signed(d, '/device/events', { events: Array.from({ length: 51 }, () => credit()) })).status).toBe(400);
    expect((await signed(d, '/device/events', { events: [] })).status).toBe(400);
    expect((await signed(d, '/device/events', { events: [credit()], extra: 1 })).status).toBe(400);
    const big = await app.request('/device/events', { method: 'POST', headers: { 'content-length': String(70_000) }, body: 'x'.repeat(70_000) }, env);
    expect(big.status).toBe(413);
    const r = await signed(d, '/device/events', {
      events: [
        credit({ reference: 'OFFLINE0001', occurredAt: new Date(T0 - 6 * 3600_000).toISOString() }), // queued offline for 6h: fine
        credit({ reference: 'FUTURE00001', occurredAt: new Date(T0 + 3600_000).toISOString() }),
        credit({ reference: 'ANCIENT0001', occurredAt: new Date(T0 - 40 * 86400_000).toISOString() }),
        credit({ reference: 'BAD-REF-001' }),
        credit({ reference: 'USDCREDIT01', currency: 'USD' }),
      ],
    });
    expect(r.json.acks?.map((a) => a.reason ?? a.status)).toEqual(['accepted', 'future_timestamp', 'too_old', 'invalid_reference', 'unsupported_currency']);

    ({ env, db } = makeEnv({ ALLOW_SYNTHETIC_EVENTS: 'false' }));
    const d2 = await pair();
    expect((await signed(d2, '/device/events', { events: [credit()] })).json.acks?.[0]?.reason).toBe('synthetic_not_allowed');
  });

  it('heartbeat feeds /devices health without transaction details; silence is "unknown"', async () => {
    await signed(d, '/device/heartbeat', { smsPermission: false, queueDepth: 3, appVersion: '0.1.0', lastSmsAt: null });
    await command(env, ADMIN, '/devices');
    expect(lastReply(ADMIN)).toMatch(/SMS permission MISSING, queue 3/);
    clock.now = () => T0 + 3600_000;
    await command(env, ADMIN, '/devices');
    expect(lastReply(ADMIN)).toMatch(/status unknown, not evidence of no payments/);
    expect(lastReply(ADMIN)).not.toMatch(/FT00/);
  });

  it('WO-158: heartbeat stage counts (counts only) tell "no SMS reached the app" apart from "not recognised"', async () => {
    await signed(d, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.3.0', lastSmsAt: null, stages: { received: 0, ignored: 0, unparsed: 0, parsed: 0 } });
    await command(env, ADMIN, '/devices');
    expect(lastReply(ADMIN)).toContain('messages seen 0 (ignored 0, unrecognised bank format 0, recognised 0)');
    await signed(d, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.3.0', lastSmsAt: null, stages: { received: 7, ignored: 6, unparsed: 1, parsed: 0, notifications: 2 } });
    await command(env, ADMIN, '/devices');
    expect(lastReply(ADMIN)).toContain('messages seen 7 (ignored 6, unrecognised bank format 1, recognised 0); notifications recognised 2');
    expect((await signed(d, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.3.0', lastSmsAt: null, stages: { received: 1, ignored: 0, unparsed: 0, parsed: 1, body: 'x' } })).status).toBe(400); // no content fields
  });

  it('signature DER parser rejects malformed input', () => {
    expect(derToP1363(new Uint8Array([0x30, 0x02, 0x02, 0x00]))).toBeNull();
    expect(derToP1363(new Uint8Array(70))).toBeNull();
  });
});

describe('automated reconciliation (synthetic)', () => {
  let d: Device;
  const AUTO = { AUTO_MATCH_CBE_ENABLED: 'true', AUTO_MATCH_TELEBIRR_ENABLED: 'true' };

  it('receipt-first: exact, payer-bound credit auto-approves and queues invite', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    const c = await claim('7100000001', 'FT00A1234567', { payerHint: '9876' });
    expect(c.outcome).toBe('awaiting_credit');
    await signed(d, '/device/events', { events: [credit()] });
    expect(claimRow(c.claimId).status).toBe('approved');
    expect(q(`SELECT method, actor FROM allocations`)).toEqual({ method: 'auto', actor: 'system' });
    await processOutbox(env);
    expect(mockTelegram.calls.some((x) => x.method === 'createChatInviteLink')).toBe(true);
  });

  it('SMS-first: credit waits, claim later auto-approves (telebirr, referral price)', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    clock.now = () => T0 + 120_000;
    await signed(d, '/device/events', { events: [credit({ provider: 'telebirr', reference: '0CK7ABC123', amountMinor: 300000, accountRef: '5678', templateId: 'synthetic-telebirr-v1', payerHint: '1111' })] });
    // enrollment happens after the SMS (within clock skew) — still in window
    const c = await claim('7100000002', '0ck7abc123', { ref: 'CREATOR', provider: 'telebirr', payerHint: '1111' });
    expect(c.outcome).toBe('approved');
  });

  it.each([
    ['auto-match disabled by env (default)', {}, {}, 'auto_match_disabled'],
    ['wrong receiving account', AUTO, { accountRef: '9999' }, 'wrong_or_unknown_account'],
    ['payer not bound', AUTO, { payerHint: null }, 'payer_not_bound'],
    ['unverified template', AUTO, { templateId: 'cbe-unknown' }, 'unverified_template'],
    ['stale credit', AUTO, { occurredAt: new Date(T0 - 3 * 3600_000).toISOString() }, 'outside_payment_window'],
    ['underpayment', AUTO, { amountMinor: 300000 }, 'amount_mismatch'],
  ])('%s -> review, never entitlement', async (_n, flags, patch, reason) => {
    ({ env, db } = makeEnv(flags));
    d = await pair();
    const c = await claim('7100000003', 'FT00A1234567', { payerHint: '9876' });
    await signed(d, '/device/events', { events: [credit(patch)] });
    expect(claimRow(c.claimId).status).toBe('review');
    expect(claimRow(c.claimId).review_reason).toContain(reason);
    expect(count('entitlements')).toBe(0);
  });

  it('runtime /automatch off forces review; reviewer can then /approve the recorded credit', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    await command(env, ADMIN, '/automatch off');
    const c = await claim('7100000004', 'FT00A1234567', { payerHint: '9876' });
    await signed(d, '/device/events', { events: [credit()] });
    expect(claimRow(c.claimId)).toMatchObject({ status: 'review', review_reason: 'auto_match_disabled' });
    await command(env, ADMIN, `/claim ${c.claimId}`);
    expect(lastReply(ADMIN)).toMatch(/SYNTHETIC/);
    await command(env, ADMIN, `/approve ${c.claimId} payer confirmed in CBE app statement`);
    expect(claimRow(c.claimId).status).toBe('approved');
  });

  it('underpaid credit cannot be manually approved either', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    const c = await claim('7100000005', 'FT00A1234567', { payerHint: '9876' });
    await signed(d, '/device/events', { events: [credit({ amountMinor: 300000 })] });
    await command(env, ADMIN, `/approve ${c.claimId} customer says they paid in full`);
    expect(lastReply(ADMIN)).toMatch(/Refused/);
    expect(count('entitlements')).toBe(0);
  });

  it('device outage: manual statement approval, then the late SMS does not double-count', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    const c = await claim('7100000006', 'FT00A1234567', { payerHint: '9876' });
    await command(env, ADMIN, `/approve_statement ${c.claimId} 3150 seen in CBE statement, payer name matches`);
    const late = await signed(d, '/device/events', { events: [credit()] });
    expect(late.json.acks?.[0]).toMatchObject({ status: 'duplicate', reason: 'reference_already_recorded' });
    expect(count('allocations')).toBe(1);
  });

  it('reversal of an allocated credit alerts admins and changes nothing automatically', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    await claim('7100000007', 'FT00A1234567', { payerHint: '9876' });
    await signed(d, '/device/events', { events: [credit()] });
    const rev = { eventId: 'rev-000001', type: 'reversal', provider: 'cbe', reference: 'FT00A1234567', templateId: 'synthetic-cbe-v1', synthetic: true, occurredAt: new Date(T0).toISOString() };
    expect((await signed(d, '/device/events', { events: [rev] })).json.acks?.[0]?.status).toBe('accepted');
    expect((await signed(d, '/device/events', { events: [{ ...rev, eventId: 'rev-000002' }] })).json.acks?.[0]?.status).toBe('duplicate');
    expect(q(`SELECT status FROM incoming_credits`)).toEqual({ status: 'reversed' });
    expect(q(`SELECT status FROM entitlements`)).toEqual({ status: 'active' });
    await processOutbox(env);
    expect(lastReply(ADMIN)).toMatch(/REVERSED/);
  });

  it('unparsed allowlisted message alerts without content', async () => {
    ({ env, db } = makeEnv());
    d = await pair();
    const r = await signed(d, '/device/events', { events: [{ eventId: 'unp-000001', type: 'unparsed', provider: 'telebirr', occurredAt: new Date(T0).toISOString() }] });
    expect(r.json.acks?.[0]?.status).toBe('accepted');
    expect(count('incoming_credits')).toBe(0);
  });

  it.each(['production', '', 'prod', 'staging'])('ENVIRONMENT=%j ignores synthetic templates and refuses synthetic events (SEC-05)', async (name) => {
    ({ env, db } = makeEnv({ ...AUTO, ENVIRONMENT: name }));
    d = await pair();
    expect((await signed(d, '/device/events', { events: [credit()] })).json.acks?.[0]?.reason).toBe('synthetic_not_allowed');
    const c = await claim('7100000008', 'FT00A1234568', { payerHint: '9876' });
    await signed(d, '/device/events', { events: [credit({ reference: 'FT00A1234568', synthetic: false })] });
    expect(claimRow(c.claimId).review_reason).toContain('unverified_template');
  });
});

describe('review regressions (MC-OVERNIGHT-001 reviewer findings)', () => {
  let d: Device;
  const AUTO = { AUTO_MATCH_CBE_ENABLED: 'true' };

  it('M1: overlapping outbox runs handle each row once', async () => {
    ({ env, db } = makeEnv());
    d = await pair();
    const c = await claim('7600000001', 'FT00A1234567');
    await command(env, ADMIN, `/approve_statement ${c.claimId} 3150 verified in statement`);
    mockTelegram.calls = [];
    await Promise.all([processOutbox(env), processOutbox(env), processOutbox(env)]);
    expect(mockTelegram.calls.filter((x) => x.method === 'createChatInviteLink')).toHaveLength(1);
  });

  it('M2: a non-conflict DB failure is not acked as duplicate; the retry records the credit', async () => {
    ({ env, db } = makeEnv());
    d = await pair();
    db.raw.exec(`CREATE TRIGGER boom BEFORE INSERT ON incoming_credits BEGIN SELECT RAISE(ABORT, 'simulated D1 failure'); END`);
    const ev = credit();
    expect((await signed(d, '/device/events', { events: [ev] })).status).toBe(500);
    db.raw.exec('DROP TRIGGER boom');
    expect((await signed(d, '/device/events', { events: [ev] })).json.acks?.[0]?.status).toBe('accepted');
  });

  it('M3: cron re-matches a pending claim whose credit already exists', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    const c = await claim('7600000003', 'FT00A1234567', { payerHint: '9876' });
    // simulate a credit committed while its match attempt died
    db.raw.exec(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at)
                 VALUES ('k9', 'device', 'cbe', 'FT00A1234567', 315000, 'ETB', '1234', '9876', 'synthetic-cbe-v1', 1, '${new Date(T0).toISOString()}', '${new Date(T0).toISOString()}')`);
    expect(claimRow(c.claimId).status).toBe('pending');
    const { runScheduled } = await import('../../apps/worker/src/jobs/scheduled.ts');
    await runScheduled(env, '*/5 * * * *');
    expect(claimRow(c.claimId).status).toBe('approved');
  });

  it('L5: rejecting an already-approved claim sends nothing and audits nothing', async () => {
    ({ env, db } = makeEnv());
    d = await pair();
    const c = await claim('7600000005', 'FT00A1234567');
    await command(env, ADMIN, `/approve_statement ${c.claimId} 3150 verified in statement`);
    await command(env, ADMIN, `/reject ${c.claimId} oops wrong claim id`);
    expect(lastReply(ADMIN)).toMatch(/is approved; nothing changed/);
    expect(count(`outbox WHERE kind = 'notify' AND dedupe_key LIKE 'rejected:%'`)).toBe(0);
    expect(count(`audit_log WHERE action = 'claim_rejected'`)).toBe(0);
  });

  it('L6: payer hints with spaces normalize identically on both sides', async () => {
    ({ env, db } = makeEnv(AUTO));
    d = await pair();
    const c = await claim('7600000006', 'FT00A1234567', { payerHint: '98 76' });
    await signed(d, '/device/events', { events: [credit({ payerHint: '9 876' })] });
    expect(claimRow(c.claimId).status).toBe('approved');
  });

  it('L8: invalid base64 signature is a 401, not a 500', async () => {
    ({ env, db } = makeEnv());
    d = await pair();
    const res = await app.request(
      '/device/heartbeat',
      { method: 'POST', headers: { 'x-device-id': d.id, 'x-timestamp': String(clock.now()), 'x-nonce': 'n'.repeat(32), 'x-signature': 'AAAA=AAAAAAAAAAAAAAAA' }, body: '{}' },
      env,
    );
    expect(res.status).toBe(401);
  });
});

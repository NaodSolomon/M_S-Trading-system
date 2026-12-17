// MC-ANDROID-RECEIVER-FINAL-RELIABILITY-024: the Worker side of the receiver fixes. Per-event validation (one bad event never
// blocks a batch), unattributed auth refusals, the 024 heartbeat fields, fixed 30-day raw SMS retention anchored to first arrival,
// and a synthetic burst through the real routes. FICTIONAL data, in-memory database, mock Telegram. Timings are LOCAL only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes, sign } from 'node:crypto';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { deviceHealth, healthLines } from '../../apps/worker/src/device/health.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, command, lastButtons, lastReply, makeEnv, processOutbox, startIn, T0, tap } from '../helpers/env.ts';
import { pairDevice, sendEvents, signedPost, type Device } from '../helpers/device.ts';

const STAGING: Partial<Env> = {
  DEMO_RESET_ON_START: 'false',
  ALLOW_SYNTHETIC_EVENTS: 'false',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  REFERENCE_REDEMPTION: 'true',
  MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  INFLUENCER_2_NAME: 'Bertemios',
};
const DAY = 86_400_000;
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number | null)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const at = (ms: number) => (clock.now = () => T0 + ms);
beforeEach(async () => {
  ({ env, db } = makeEnv(STAGING));
  phone = await pairDevice(env);
});
afterEach(() => vi.restoreAllMocks());

let seq = 0;
const tbBody = (ref: string, amount = '3,000.00') =>
  `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom`;
const tb = (ref: string, o: Record<string, unknown> = {}) => ({ eventId: `sms-tb-${++seq}-${ref}`, type: 'sms_raw', sender: '127', parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(), body: tbBody(ref), ...o });

async function linkTelebirrPhone() {
  await sendEvents(env, phone, [tb('QASETUP001', { body: tbBody('QASETUP001', '10.00') })]);
  const { id } = q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`);
  await command(env, ADMIN, `/associate ${id} telebirr merchant app, 11 Dec, 10 birr test payment`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}
async function payByReference(u: string, ref: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, BUTTONS.register.en);
  await tap(env, u, BUTTONS.complete.en);
  const labels = lastButtons(u).map(([l]) => l);
  if (!labels.includes(BUTTONS.receipt.en)) await tap(env, u, BUTTONS.menu.en);
  await tap(env, u, BUTTONS.receipt.en);
  await tap(env, u, 'telebirr');
  await command(env, u, ref);
}

describe('024 B: one bad event never blocks the batch', () => {
  it('mixed batch: valid, malformed, duplicate, too old and future events each get their own answer; nothing bad is recorded', async () => {
    const good = tb('QAR024B001');
    const r = await sendEvents(env, phone, [
      good,
      { ...tb('QAR024B002'), body: '' }, // schema: empty body
      { eventId: 'bad-type-000001', type: 'debit', occurredAt: new Date(clock.now()).toISOString() },
      good, // same id again in one batch
      tb('QAR024B003', { occurredAt: new Date(clock.now() - 31 * DAY).toISOString() }),
      tb('QAR024B004', { occurredAt: new Date(clock.now() + 10 * 60_000).toISOString() }),
      { type: 'sms_raw', sender: '127', body: 'no id' }, // no usable id: cannot be acknowledged, so it is not
    ]);
    expect(r.status).toBe(200);
    expect(r.json.acks!.map((a) => [a.status, a.reason ?? ''])).toEqual([
      ['accepted', ''],
      ['rejected', 'invalid_event'],
      ['rejected', 'invalid_event'],
      ['duplicate', ''],
      ['rejected', 'too_old'],
      ['rejected', 'future_timestamp'],
    ]);
    expect(n('sms_candidates')).toBe(1);
    expect(n('incoming_credits')).toBe(0); // a raw SMS alone never becomes a credit without an active association
    expect(q(`SELECT count FROM device_stage_counters WHERE stage = 'rejected_invalid_event'`)).toEqual({ count: 2 });
  });

  it('a malformed envelope is a 400 (a protocol problem, not proof about any event): nothing recorded, no counters', async () => {
    for (const body of [{ events: [] }, { events: Array.from({ length: 51 }, () => tb('QAR024B010')) }, { events: [tb('QAR024B011')], extra: true }]) {
      const res = await signedPost(env, phone, '/device/events', body);
      expect(res.status).toBe(400);
    }
    expect(n('sms_candidates')).toBe(0);
    expect(n('device_stage_counters')).toBe(0);
  });
});

describe('024 A: refused requests are never attributed and write nothing', () => {
  it('bad signature, unknown device and stale time: 401 with a reason code, no D1 row, no "last contact", a log line without the device id', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = { audit: n('audit_log'), seen: q(`SELECT last_seen_at FROM devices WHERE id = ?`, phone.id), counters: n('device_stage_counters'), nonces: n('device_nonces') };
    const text = JSON.stringify({ events: [tb('QAR024A001')] });
    const post = (headers: Record<string, string>) => app.request('/device/events', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: text }, env);
    const signed = (id: string, ts = String(clock.now()), key = phone.key) => {
      const nonce = randomBytes(16).toString('hex');
      const sig = sign('sha256', Buffer.from(`POST\n/device/events\n${ts}\n${nonce}\n${createHash('sha256').update(text).digest('hex')}`), { key, dsaEncoding: 'der' }).toString('base64');
      return { 'x-device-id': id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig };
    };
    const tampered = { ...signed(phone.id), 'x-signature': 'A'.repeat(96) };
    for (const [h, reason] of [[tampered, 'bad_signature'], [signed('d_aaaaaaaaaaaa'), 'unknown_or_revoked'], [signed(phone.id, String(clock.now() - 6 * 60_000)), 'stale']] as const) {
      const res = await post(h);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { reason: string }).reason).toBe(reason);
    }
    expect({ audit: n('audit_log'), seen: q(`SELECT last_seen_at FROM devices WHERE id = ?`, phone.id), counters: n('device_stage_counters'), nonces: n('device_nonces') }).toEqual(before);
    expect(n('sms_candidates')).toBe(0);
    const logged = warn.mock.calls.map((c) => String(c[0]));
    expect(logged).toEqual(expect.arrayContaining([expect.stringContaining('"reason":"bad_signature"'), expect.stringContaining('"reason":"stale"')]));
    expect(logged.join('\n')).not.toContain(phone.id);
  });

  it('the phone reports its own refusals on its next signed heartbeat; 0.4.0 heartbeats are still accepted; diagnostics stay counts and codes', async () => {
    const base = { smsPermission: true, queueDepth: 3, appVersion: '0.4.0', lastSmsAt: null };
    expect((await signedPost(env, phone, '/device/heartbeat', base)).status).toBe(200); // installed 0.4.0
    expect((await signedPost(env, phone, '/device/heartbeat', { ...base, futureField: 1 })).status).toBe(400); // still strict
    const hb = {
      ...base, appVersion: '0.5.0', captureReady: false, consent: false, lastRefusal: 'stale', lastSyncAt: new Date(T0).toISOString(), oldestQueuedS: 7200, lastAckAt: null, clockOffsetS: 0,
      stages: { received: 9, ignored: 1, unparsed: 0, parsed: 0, notifications: 0, ignSender: 1, ignNotPayment: 0, ignCaptureOff: 0, ambiguous: 0, captured: 4, queued: 4, sent: 7, accepted: 2, duplicate: 1, rejected: 0, authRefused: 3, unacked: 1, unreadable: 1, expired: 2, withdrawn: 1, protocolError: 1 },
    };
    expect((await signedPost(env, phone, '/device/heartbeat', hb)).status).toBe(200);
    const [h] = await deviceHealth(env);
    expect(h).toMatchObject({ consent: false, lastRefusal: 'stale', oldestQueuedS: 7200, phone: { authRefused: 3, unreadable: 1, expired: 2, withdrawn: 1 } });
    const lines = healthLines(h!, (x) => x ?? 'never').join('\n');
    expect(lines).toContain('capture OFF (merchant has not consented or withdrew consent)');
    expect(lines).toContain('upload attempts 7 (re-sends count again; not deliveries)');
    expect(lines).toContain('server refused 3 signed request(s), last reason stale');
    expect(lines).toContain('1 queued event(s) could not be decrypted and were discarded');
    expect(lines).toContain('2 undelivered event(s) passed 30 days');
    expect(lines).toContain('oldest waiting 120 min');
    expect(lines).not.toMatch(/QA Sample|2519|FT|ETB/);
  });
});

describe('024 §4: raw SMS text lives 30 days from its first arrival on the phone', () => {
  it('an SMS uploaded 10 days late expires 20 days after upload; a future-stamped one is anchored to the server time', async () => {
    await sendEvents(env, phone, [tb('QAR024R001', { occurredAt: new Date(T0 - 10 * DAY).toISOString() })]);
    await sendEvents(env, phone, [tb('QAR024R002', { occurredAt: new Date(T0 + 4 * 60_000).toISOString() })]);
    const purge = db.raw.prepare(`SELECT purge_after FROM sms_candidates ORDER BY rowid`).all() as { purge_after: string }[];
    expect(purge.map((p) => p.purge_after)).toEqual([new Date(T0 + 20 * DAY).toISOString(), new Date(T0 + 30 * DAY).toISOString()]);
    at(20 * DAY - 60_000);
    await runScheduled(env, '*/1 * * * *');
    expect(n('sms_candidates WHERE body IS NOT NULL')).toBe(2);
    at(20 * DAY + 60_000);
    await runScheduled(env, '*/1 * * * *');
    expect(n('sms_candidates')).toBe(1); // the late one is gone 30 days after it reached the phone, not after upload
    at(30 * DAY + 60_000);
    await runScheduled(env, '*/1 * * * *');
    expect(n('sms_candidates')).toBe(0);
  });
});

describe('024 §5: synthetic burst through the real routes (local timing only)', () => {
  it('50 customers, 100 merchant SMS in batches of 20 (two batches at once), conflicting claims: exact allocations, invites and commissions', async () => {
    await linkTelebirrPhone();
    const refs = Array.from({ length: 50 }, (_, i) => `QAB024${String(i).padStart(4, '0')}`);
    const noise = Array.from({ length: 50 }, (_, i) => tb(`QAN024${String(i).padStart(4, '0')}`, { body: tbBody(`QAN024${String(i).padStart(4, '0')}`, '17.00') }));
    const events = [...refs.map((r) => tb(r)), ...noise];
    const batches = Array.from({ length: Math.ceil(events.length / 20) }, (_, i) => events.slice(i * 20, i * 20 + 20));
    const ms: number[] = [];
    const timed = async (b: unknown[]) => {
      const t = performance.now();
      const r = await sendEvents(env, phone, b);
      ms.push(performance.now() - t);
      return r;
    };
    // Two disjoint batches in flight at once, then the rest; a resend of the first batch is all duplicates.
    const [r1, r2] = await Promise.all([timed(batches[0]!), timed(batches[1]!)]);
    const rest = [];
    for (const b of batches.slice(2)) rest.push(await timed(b));
    const resend = await timed(batches[0]!);
    const all = [r1, r2, ...rest].flatMap((r) => r.json.acks!);
    expect(all).toHaveLength(100);
    expect(all.every((a) => a.status === 'accepted')).toBe(true);
    expect(resend.json.acks!.every((a) => a.status === 'duplicate')).toBe(true);
    // Each customer pays with their own reference; then a second customer claims an already used reference.
    for (const [i, ref] of refs.entries()) await payByReference(String(7924000000 + i), ref);
    await payByReference('7924999999', refs[0]!);
    await processOutbox(env);
    await processOutbox(env);
    expect({
      alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), invites: n(`outbox WHERE kind = 'issue_invite'`),
      creditsUsed: n(`incoming_credits WHERE status = 'allocated'`), maxPerCredit: q<{ m: number }>(`SELECT max(c) m FROM (SELECT count(*) c FROM allocations GROUP BY credit_id)`).m,
    }).toEqual({ alloc: 50, ent: 50, comm: 50, invites: 50, creditsUsed: 50, maxPerCredit: 1 });
    expect(n(`incoming_credits WHERE amount_minor = 1700 AND status = 'allocated'`)).toBe(0); // amount alone never pays
    const sorted = [...ms].sort((a, b) => a - b);
    const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
    console.info(`024 burst (local, in-memory D1 stand-in): ${ms.length} batches of <=20 events; p50 ${pct(50).toFixed(1)} ms, p95 ${pct(95).toFixed(1)} ms, max ${sorted.at(-1)!.toFixed(1)} ms per batch`);
  }, 120_000);
});

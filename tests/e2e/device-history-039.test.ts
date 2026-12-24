// MC-039B, Worker side: what the merchant phone's payment history and the /devices diagnostics are told. On 24 Dec 2026 the phone had
// 24 messages accepted by the server while its history was empty and /devices said "recognised 0" and "last credit never".
// Real Worker routes, staging-parity flags, in-memory database, mock Telegram, the bank answer played by the test. FICTIONAL data.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { app } from '../../apps/worker/src/index.ts';
import { createEnrichmentWorker, type Detail } from '../../services/receipt-processor/cbe-receipt.mjs';
import { cbeSms, FT, transactionDetail } from '../fixtures/cbe-enrichment.ts';
import { pairDevice, sendEvents, signedPost, type Device } from '../helpers/device.ts';
import { ADMIN, command, enroll, lastReply, makeEnv, T0 } from '../helpers/env.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const STAGING: Partial<Env> = {
  ALLOW_SYNTHETIC_EVENTS: 'false', AUTO_MATCH_CBE_ENABLED: 'true', AUTO_MATCH_TELEBIRR_ENABLED: 'true', REFERENCE_REDEMPTION: 'true', MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', RECEIPT_PROCESSOR_TOKEN: TOKEN,
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const sms = (id: string, sender: string, body: string, d = phone) => sendEvents(env, d, [{ eventId: id, type: 'sms_raw', sender, occurredAt: new Date(clock.now() - 5_000).toISOString(), body }]);
const telebirr = (ref: string, amount: string) =>
  `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom`;
type Message = { id: string; provider: string; reference: string | null; amountMinor: number | null; occurredAt: string; status: string };
const history = async (d = phone) => (await signedPost(env, d, '/device/payments', {})).json as unknown as { messages: Message[]; payments: Record<string, unknown>[] };
const states = async (d = phone) => Object.fromEntries((await history(d)).messages.map((m) => [m.id, m.status]));
async function claim(u: string, provider: 'cbe' | 'telebirr', ref: string) {
  await enroll(env, u); // the 3,150 ETB direct price
  const e = q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
  return submitClaim(env, e, provider, ref, undefined, `tg:${u}`);
}
const bank = (d: Detail) =>
  createEnrichmentWorker({ api: (path, init = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>, reader: { read: async () => null, close: async () => {} }, detail: async () => d, pageFallback: false }).runOnce();
const heartbeat = (o: Record<string, unknown>) => signedPost(env, phone, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.5.6-diagnostic', lastSmsAt: null, captureReady: true, consent: true, lastAckAt: new Date(T0 - 60_000).toISOString(), ...o });

beforeEach(async () => {
  ({ env, db } = makeEnv(STAGING));
  clock.now = () => T0;
  phone = await pairDevice(env);
  await sms('sms-link-0001', '127', telebirr('QA039LINK1', '10.00'));
  await command(env, ADMIN, `/associate ${q<{ id: string }>(`SELECT id FROM sms_candidates`).id} telebirr merchant app, 10 birr test payment checked`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
});

describe('039B: the phone is told the state of every message it sent', () => {
  it('Telebirr: credited, then matched only when a customer payment is approved; the verified payment names its message', async () => {
    expect(await states()).toEqual({ 'sms-link-0001': 'credited' });
    await sms('sms-tb-000001', '127', telebirr('QA039PAY01', '3,150.00'));
    const before = await history();
    expect(before.messages.find((m) => m.id === 'sms-tb-000001')).toEqual({ id: 'sms-tb-000001', provider: 'telebirr', reference: 'QA039PAY01', amountMinor: 315000, occurredAt: new Date(T0 - 5_000).toISOString(), status: 'credited' });
    expect(before.payments).toEqual([]); // the server has the money's evidence; no customer payment is verified yet
    await claim('7390390001', 'telebirr', 'QA039PAY01');
    const after = await history();
    expect(after.messages.find((m) => m.id === 'sms-tb-000001')!.status).toBe('matched');
    expect(after.payments).toMatchObject([{ status: 'verified', eventId: 'sms-tb-000001', reference: 'QA039PAY01' }]);
  });

  it('CBE: visible as awaiting while its official receipt is unresolved, and confirmed only by that receipt', async () => {
    await sms('sms-cbe-00001', 'CBE', cbeSms({ token: 'v2-SYN039HIST01' }));
    const [m] = (await history()).messages.filter((x) => x.id === 'sms-cbe-00001');
    expect(m).toMatchObject({ provider: 'cbe', status: 'awaiting' });
    await bank({ ok: false, error: 'network', category: 'transaction_request_failed' });
    expect((await states())['sms-cbe-00001']).toBe('awaiting'); // a failed retrieval neither hides nor confirms it
    clock.now = () => T0 + 60_000;
    await bank({ ok: true, data: transactionDetail({ debitAmount: '3150.00', amountCredited: '3150.00', amountCreditedWithCurrency: 'ETB3150.00', amountDebited: '3151.20', amountDebitedWithCurrency: 'ETB3151.20' }) });
    expect((await history()).messages.find((x) => x.id === 'sms-cbe-00001')).toMatchObject({ status: 'credited', reference: FT, amountMinor: 315000 });
  });

  it('declined and reversed are said; another phone sees nothing of it; no text, payer or account is sent', async () => {
    await sms('sms-cbe-00002', 'CBE', cbeSms({ token: 'v2-SYN039HIST02' }));
    await command(env, ADMIN, `/sms_reject ${q<{ id: string }>(`SELECT id FROM sms_candidates WHERE event_id = 'sms-cbe-00002'`).id} not ours`);
    db.raw.prepare(`UPDATE incoming_credits SET status = 'reversed'`).run();
    expect(await states()).toEqual({ 'sms-link-0001': 'reversed', 'sms-cbe-00002': 'declined' });
    const other = await pairDevice(env);
    expect(await history(other)).toEqual({ messages: [], payments: [] });
    const { messages } = await history();
    for (const m of messages) expect(Object.keys(m).sort()).toEqual(['amountMinor', 'id', 'occurredAt', 'provider', 'reference', 'status']);
    expect(JSON.stringify(messages)).not.toMatch(/QA Sample|2519|8269|2065|received|https?:/);
  });
});

describe('039B: /devices describes the current capture pipeline', () => {
  const stages = { received: 95, ignored: 52, unparsed: 0, parsed: 0, notifications: 0, captured: 34, ambiguous: 9, ignSender: 30, ignNotPayment: 12, ignCaptureOff: 0, queued: 27, sent: 27, accepted: 24, duplicate: 0, rejected: 3 };
  const devices = async () => {
    await command(env, ADMIN, '/devices');
    return lastReply(ADMIN);
  };

  it('the reported incident: the totals add up, no "recognised 0", and the last credit is the real one', async () => {
    expect((await heartbeat({ stages: { ...stages, recovered: 5 }, dropped: 0, countersSince: null })).status).toBe(200);
    const out = await devices();
    expect(out).toContain('95 SMS seen = 34 payment messages captured + 9 unclear + 52 not forwarded (other sender 30, not a payment 12, payment while capture off 0, reason not recorded 10)');
    expect(out).toContain('queued 27 (5 from inbox recovery), upload attempts 27');
    expect(out).toContain('accepted 24, duplicate 0, refused 3');
    expect(out).toContain('SMS totals and upload totals began at different times');
    expect(out).not.toContain('recognised');
    expect(q(`SELECT last_credit_at FROM devices`)).toEqual({ last_credit_at: null }); // the column the old line read: still never written for these credits
    expect(out).toMatch(/last merchant credit from this phone (?!never)\S/);
    expect(out).not.toContain('never');
  });

  it('039A: the incident counters (95 seen, 34 + 9 + 48 explained) name the other 4; an equality is shown only when it is true', async () => {
    const seen = async (s: object) => {
      expect((await heartbeat({ stages: { ...stages, ignored: 48, ...s }, countersSince: null })).status).toBe(200);
      return (await devices()).split('\n').find((l) => l.includes('SMS seen ') || l.includes('SMS seen;'))!;
    };
    const four = await seen({});
    expect(four).toContain('95 SMS seen = 34 payment messages captured + 9 unclear + 48 not forwarded (other sender 30, not a payment 12, payment while capture off 0, reason not recorded 6) + 4 not classified (no result recorded on the phone; this does not mean a lost payment)');
    expect(await seen({ parsed: 1, unparsed: 2 })).toContain('+ 3 read by the old message templates + 1 not classified');
    expect(await seen({ ignored: 52 })).not.toContain('not classified');
    for (const s of [{}, { parsed: 1, unparsed: 2 }, { ignored: 52 }, { received: 200 }, { received: 91 }]) {
      const [total, parts] = (await seen(s)).replace(/ \([^)]*\)/g, '').split(' SMS seen = ') as [string, string];
      expect(parts.split(' + ').reduce((a, p) => a + Number.parseInt(p, 10), 0)).toBe(Number(/\d+$/.exec(total)![0]));
    }
    const less = await seen({ received: 40 }); // counted from another start: the parts are more than the whole
    expect(less).not.toContain('=');
    expect(less).toContain('40 SMS seen; the results below were counted from another start and do not add up to it: 34 payment messages captured, 9 unclear, 48 not forwarded');
  });

  it('messages the phone could not store are an alarm of their own, not part of the queue; the 0.5.5 report still works', async () => {
    expect((await heartbeat({ stages, dropped: 2, countersSince: new Date(T0).toISOString() })).status).toBe(200);
    const out = await devices();
    expect(out).toContain('queue 0,');
    expect(out).toContain('2 payment message(s) could not be stored on the phone');
    expect(out).not.toContain('began at different times');
    expect((await heartbeat({ appVersion: '0.5.5-diagnostic', stages })).status).toBe(200);
    expect(await devices()).not.toContain('could not be stored');
    expect((await heartbeat({ stages, dropped: -1 })).status).toBe(400);
  });
});

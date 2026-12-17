// MC-ANDROID-SMS-RECOVERY-034: the Worker side of the merchant SMS recovery fix, replaying the 17 Dec incident with FICTIONAL
// data: a linked phone is re-paired (new device id, no account link), the customer's payment SMS was missed and is recovered
// later from the inbox with its ORIGINAL arrival time, the administrator links the new device with that very message as
// evidence, and the waiting payment completes once: one credit, one allocation, one invitation, one commission. In-memory
// database, mock Telegram; no bank, Telegram, Mistral or email service is contacted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, command, inviteLinkFor, lastButtons, lastReply, makeEnv, processOutbox, startIn, T0, tap } from '../helpers/env.ts';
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
let oldPhone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number | null)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const money = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
beforeEach(async () => {
  ({ env, db } = makeEnv(STAGING));
  oldPhone = await pairDevice(env);
});
afterEach(() => vi.restoreAllMocks());

const tbBody = (ref: string, amount = '3,000.00') =>
  `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom`;
/** The phone's event id is a hash of sender|time|text, so the same SMS gets the same id from any pairing (InboxRecoveryTest). */
const tb = (ref: string, o: Record<string, unknown> = {}) => ({ eventId: `sms-034-${ref}`, type: 'sms_raw', sender: '127', parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(), body: tbBody(ref), ...o });
const heartbeat = (d: Device) => signedPost(env, d, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.5.1', lastSmsAt: null });

async function link(d: Device, ref: string) {
  await sendEvents(env, d, [tb(ref, { body: tbBody(ref, '10.00') })]);
  const { id } = q<{ id: string }>(`SELECT id FROM sms_candidates WHERE device_id = ? ORDER BY rowid DESC LIMIT 1`, d.id);
  await command(env, ADMIN, `/associate ${id} telebirr merchant app, 10 birr test payment checked`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}
async function payByReference(u: string, ref: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, BUTTONS.register.en);
  await tap(env, u, BUTTONS.complete.en);
  if (!lastButtons(u).map(([l]) => l).includes(BUTTONS.receipt.en)) await tap(env, u, BUTTONS.menu.en);
  await tap(env, u, BUTTONS.receipt.en);
  await tap(env, u, 'telebirr');
  await command(env, u, ref);
}

/** The customer's own retry after "verification timed out": the existing "Send receipt again" button, then the same reference. */
async function resubmit(u: string, ref: string) {
  await processOutbox(env); // delivers the timeout notice with its retry button
  const again = lastButtons(u).find(([l]) => l === BUTTONS.receipt_again.en || l === BUTTONS.receipt.en);
  if (!again) await tap(env, u, BUTTONS.menu.en);
  await tap(env, u, again?.[0] ?? BUTTONS.receipt.en);
  await tap(env, u, 'telebirr');
  await command(env, u, ref);
}

describe('034: re-pairing and the account link', () => {
  it('the heartbeat tells each phone whether THIS device is linked; a re-paired phone is a new device without the link', async () => {
    await link(oldPhone, 'QA034LINK1');
    expect((await heartbeat(oldPhone)).json.config).toMatchObject({ linked: ['telebirr'] });
    const newPhone = await pairDevice(env);
    expect((await heartbeat(newPhone)).json.config).toMatchObject({ linked: [] });
    expect(JSON.stringify((await heartbeat(newPhone)).json)).not.toContain('8269'); // never the account digits
  });
});

describe('034: the missed payment is recovered without a second transfer', () => {
  it('re-pair -> missed SMS -> customer waits -> inbox recovery (original time) -> /associate with it -> exactly one payment', async () => {
    await link(oldPhone, 'QA034LINK2');
    const newPhone = await pairDevice(env); // the merchant re-paired: new device id, the link stays on the old one
    const u = '7990340001';
    const paidAt = clock.now();
    await payByReference(u, 'QA034PAY01'); // the customer typed the reference; no merchant SMS reached the server
    expect(money()).toMatchObject({ credits: 1, alloc: 0 });

    clock.now = () => T0 + 2 * 3600_000; // two hours later the merchant runs "Recover missed payment messages"
    const recovered = tb('QA034PAY01', { occurredAt: new Date(paidAt + 4_000).toISOString() });
    expect((await sendEvents(env, newPhone, [recovered])).json.acks![0]).toMatchObject({ status: 'accepted' });
    const cand = q<{ id: string; occurred_at: string; verification_status: string }>(`SELECT id, occurred_at, verification_status FROM sms_candidates WHERE event_id = ?`, recovered.eventId);
    expect(cand.occurred_at).toBe(recovered.occurredAt); // the SMS's own arrival time, not the recovery time
    expect(cand.verification_status).toBe('pending'); // the new device is not linked: recovered evidence alone records nothing
    expect(money()).toMatchObject({ credits: 1, alloc: 0 });

    // Founder checks the transaction on the Telebirr merchant statement, then links the new device with THIS message as evidence.
    await command(env, ADMIN, `/associate ${cand.id} telebirr merchant app 17 Dec 13:44 ref QA034PAY01 3,000 ETB`);
    expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
    await command(env, ADMIN, `/revoke_device ${oldPhone.id}`);
    expect(lastReply(ADMIN)).toContain('revoked');
    expect(money()).toMatchObject({ credits: 2, alloc: 0 }); // the credit exists now; the customer's first claim already timed out
    expect(q(`SELECT status, review_reason FROM payment_claims`)).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });

    // Recovery for the customer: submit the SAME transaction reference again. No new transfer, no manual approval.
    await resubmit(u, 'QA034PAY01');
    await processOutbox(env);
    expect(money()).toMatchObject({ credits: 2, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(n(`allocations WHERE method <> 'auto' OR actor <> 'system'`)).toBe(0);

    // The same SMS again (a second recovery, or the old queue finally uploading): duplicate, nothing new.
    expect((await sendEvents(env, newPhone, [recovered])).json.acks![0]).toMatchObject({ status: 'duplicate' });
    await processOutbox(env);
    expect(lastButtons(u).map(([l]) => l)).not.toContain(BUTTONS.receipt_again.en); // enrolled: nothing left to resubmit
    expect(money()).toMatchObject({ credits: 2, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(n(`audit_log WHERE action = 'sms_candidate_accepted'`)).toBe(2); // link setup + this payment, nothing doubled
  });

  it('one SMS from the old and the new pairing is one candidate (cross-device duplicate); history is never deleted', async () => {
    const newPhone = await pairDevice(env);
    const sms = tb('QA034DUP01');
    expect((await sendEvents(env, oldPhone, [sms])).json.acks![0]).toMatchObject({ status: 'accepted' });
    expect((await sendEvents(env, newPhone, [sms])).json.acks![0]).toMatchObject({ status: 'duplicate' });
    expect(n('sms_candidates')).toBe(1);
    await command(env, ADMIN, `/revoke_device ${oldPhone.id}`);
    expect(n(`sms_candidates WHERE device_id = '${oldPhone.id}'`)).toBe(1); // revoking keeps the old device's evidence
    expect((await sendEvents(env, oldPhone, [tb('QA034DUP02')])).status).toBe(401); // and its key can no longer upload
  });

  it('recovery cannot bring back expired, outgoing or OTP text, nor make an unlinked device credit anything', async () => {
    const newPhone = await pairDevice(env);
    const acks = (await sendEvents(env, newPhone, [
      tb('QA034OLD01', { occurredAt: new Date(clock.now() - 31 * DAY).toISOString() }),
      tb('QA034OUT01', { body: 'You have transferred ETB 500.00 to QA Shop on 11/12/2026 10:00:00. Your transaction number is QA034OUT01.' }),
      tb('QA034OTP01', { body: 'Your telebirr verification code is 123456 for ETB 1.00' }),
    ])).json.acks!;
    expect(acks.map((a) => [a.status, a.reason ?? ''])).toEqual([['rejected', 'too_old'], ['accepted', ''], ['rejected', 'not_payment_message']]);
    expect(q(`SELECT parse_status, review_reason FROM sms_candidates`)).toMatchObject({ parse_status: 'review' }); // outgoing: review only
    expect(String(q<{ review_reason: string }>(`SELECT review_reason FROM sms_candidates`).review_reason)).toContain('not_incoming');
    expect(n('incoming_credits')).toBe(0);
  });
});

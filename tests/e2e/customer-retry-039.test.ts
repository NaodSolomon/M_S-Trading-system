// MC-039C: the customer's second attempt, as on 24 Dec 2026 (redacted): a screenshot attempt timed out, the customer tried again, typed
// the same reference, and that attempt timed out too because no merchant evidence came. Here the evidence comes, at each moment it can.
// The bot, the job queue, the processor's routes and the phone's signed route are the real ones; staging-parity flags, in-memory database,
// mock Telegram; the bank's and the screenshot reader's answers are played by the test. FICTIONAL data.
import { beforeEach, describe, expect, it } from 'vitest';
import { ATTEMPT_DEADLINE_MS, clock, type Env } from '../../apps/worker/src/core.ts';
import { app } from '../../apps/worker/src/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { expireClaimAttempts, tryMatchClaim } from '../../apps/worker/src/payments/index.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { createEnrichmentWorker, type Detail } from '../../services/receipt-processor/cbe-receipt.mjs';
import { cbeSms, FT, transactionDetail } from '../fixtures/cbe-enrichment.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { ADMIN, command, enroll, inviteLinkFor, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const STAGING: Partial<Env> = {
  DEMO_RESET_ON_START: 'false', ALLOW_SYNTHETIC_EVENTS: 'false', AUTO_MATCH_CBE_ENABLED: 'true', AUTO_MATCH_TELEBIRR_ENABLED: 'true', REFERENCE_REDEMPTION: 'true', MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', RECEIPT_PROCESSOR_TOKEN: TOKEN,
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
let seq = 0;
const S = 1000;
const at = (ms: number) => (clock.now = () => T0 + ms);
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const money = () => ({ credits: n(`incoming_credits WHERE amount_minor <> 1000`), allocations: n('allocations'), access: n('entitlements') }); // 10 ETB = the phone's link payment
type Claim = { id: string; status: string; review_reason: string | null; entry_method: string; receipt_job_id: string | null; reference_norm: string; enrollment_id: string };
/** The customer's attempts, oldest first. */
const claims = (u: string) => db.raw.prepare(`SELECT c.id, c.status, c.review_reason, c.entry_method, c.receipt_job_id, c.reference_norm, c.enrollment_id FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ? ORDER BY c.rowid`).all(u) as Claim[];
const told = (u: string, key: 'verification_timeout' | 'claim_rejected') => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u && c.params.text === t('en', key)).length;

const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
/** The processor's 2-second poll (it also ends attempts whose time is over), then the queued messages go out. */
async function poll() {
  const r = await api('/receipts/jobs/lease', { method: 'POST', headers: { 'x-cbe-retrieval': 'browser_json' } });
  await processOutbox(env);
  return r;
}
/** The screenshot reader's answer to the waiting job. */
async function read(result: { ok: true; fields: Record<string, unknown> } | { ok: false; error: string }) {
  const job = (await (await poll()).json()) as { id: string; lease: string };
  expect((await api(`/receipts/jobs/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease }, body: JSON.stringify(result) })).status).toBe(200);
  await processOutbox(env);
  return job.id;
}
const cbeFields = (o: Record<string, unknown> = {}) => ({ provider: 'cbe', reference: FT, amountMinor: 315000, receiverSuffix: '2065', status: 'completed', ...o });
const tbFields = (reference: string, o: Record<string, unknown> = {}) => ({ provider: 'telebirr', reference, amountMinor: 315000, receiverSuffix: '8269', status: 'completed', ...o });

async function register(u: string) {
  await enroll(env, u); // the 3,150 ETB direct price
  await startIn(env, u, 'en');
}
/** "Send receipt", or "Try again" after an ended attempt, then the account. */
async function pay(u: string, provider: 'CBE' | 'telebirr') {
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt_again.en, BUTTONS.receipt.en, BUTTONS.try_again.en].find((l) => labels.includes(l))!);
  await tap(env, u, provider);
}
const photo = (u: string, file: string) => {
  mockTelegram.files.set(file, PNG);
  return webhook(env, { message: { photo: [{ file_id: file, file_unique_id: file, file_size: PNG.length, width: 900, height: 700 }], chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
};

const send = (sender: string, body: string) => sendEvents(env, phone, [{ eventId: `sms-039c-${++seq}`, type: 'sms_raw', sender, occurredAt: new Date(clock.now() - 5 * S).toISOString(), body }]);
const cbeMerchantSms = () => send('CBE', cbeSms({ token: `v2-SYN039C${String(++seq).padStart(5, '0')}` }));
const telebirrSms = (ref: string, amount = '3,150.00') =>
  send('127', `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom`);
/** One official CBE receipt retrieval by the real processor loop, with the bank's side given. */
const retrieve = (d: Detail) => createEnrichmentWorker({ api, reader: { read: async () => null, close: async () => {} }, detail: async () => d, pageFallback: false }).runOnce();
const notSeen: Detail = { ok: false, error: 'unsupported', category: 'transaction_response_not_observed', observed: 'page_http_status=200 request=not_sent net_error=none responses=2 blocked_hosts=none browser_start_ms=12034' };
const official = (birr = '3150.00'): Detail => ({ ok: true, data: transactionDetail({ debitAmount: birr, amountCredited: birr, amountCreditedWithCurrency: `ETB${birr}`, amountDebited: (Number(birr) + 1.2).toFixed(2), amountDebitedWithCurrency: `ETB${(Number(birr) + 1.2).toFixed(2)}` }) });

beforeEach(async () => {
  ({ env, db } = makeEnv(STAGING));
  at(0);
  phone = await pairDevice(env);
  await poll();
  await telebirrSms('QA039CLINK', '10.00');
  await command(env, ADMIN, `/associate ${q<{ id: string }>(`SELECT id FROM sms_candidates`).id} telebirr merchant app, 10 birr test payment checked`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
});

describe('039C: a timed-out screenshot, then the same reference typed', () => {
  it('CBE, the incident: the second attempt is its own attempt and is approved when the official receipt is read during it; one payment is enough', async () => {
    const u = '7939300001';
    await register(u);
    await cbeMerchantSms();
    at(17 * S);
    await retrieve(notSeen); // the bank's page did not answer
    await pay(u, 'CBE');
    await photo(u, 'shot-1');
    at(20 * S);
    const job = await read({ ok: true, fields: cbeFields() }); // the screenshot itself was read correctly, as on 24 Dec
    at(47 * S);
    await retrieve(notSeen); // nor did the retry
    expect(claims(u)).toMatchObject([{ status: 'pending', entry_method: 'receipt', receipt_job_id: job }]);
    at(17 * S + ATTEMPT_DEADLINE_MS + S);
    await poll();
    expect(claims(u)).toMatchObject([{ status: 'rejected', review_reason: 'verification_timeout' }]);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));

    at(240 * S);
    await pay(u, 'CBE'); // "Try again"
    await command(env, u, FT); // the same reference, typed
    const [first, second] = claims(u);
    expect(claims(u)).toHaveLength(2);
    expect(second).toMatchObject({ status: 'pending', entry_method: 'manual', receipt_job_id: null, reference_norm: first!.reference_norm, enrollment_id: first!.enrollment_id });
    expect(money()).toEqual({ credits: 0, allocations: 0, access: 0 }); // neither the screenshot nor the typed reference is evidence

    at(348 * S); // the receipt's third try falls inside the second attempt
    expect(await retrieve(official())).toBe('done');
    await processOutbox(env);
    expect(claims(u).map((c) => c.status)).toEqual(['rejected', 'approved']);
    expect(money()).toEqual({ credits: 1, allocations: 1, access: 1 });
    expect(q(`SELECT claim_id FROM allocations`)).toEqual({ claim_id: second!.id });
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(told(u, 'verification_timeout')).toBe(1);
  });

  it.each([['during the second attempt', true], ['between the two attempts', false]])('Telebirr: the merchant SMS arrives %s', async (_when, during) => {
    const u = '7939300002';
    await register(u);
    await pay(u, 'telebirr');
    await photo(u, 'shot-2');
    await read({ ok: true, fields: tbFields('QA039CTB01') });
    at(ATTEMPT_DEADLINE_MS + S);
    await poll();
    expect(claims(u)).toMatchObject([{ status: 'rejected', review_reason: 'verification_timeout' }]);
    at(150 * S);
    if (!during) await telebirrSms('QA039CTB01');
    at(200 * S);
    await pay(u, 'telebirr');
    await command(env, u, 'QA039CTB01');
    at(200 * S + ATTEMPT_DEADLINE_MS - S);
    await poll(); // the second attempt keeps its full time
    if (during) {
      expect(claims(u)[1]).toMatchObject({ status: 'pending', entry_method: 'manual' });
      await telebirrSms('QA039CTB01');
    }
    expect(claims(u).map((c) => c.status)).toEqual(['rejected', 'approved']);
    expect(money()).toEqual({ credits: 1, allocations: 1, access: 1 });
  });
});

describe('039C: the same screenshot sent again', () => {
  it('after the timeout: it is not read a second time, and the attempt has its own full 120 s', async () => {
    const u = '7939300003';
    await register(u);
    await pay(u, 'telebirr');
    await photo(u, 'shot-3');
    const job = await read({ ok: true, fields: tbFields('QA039CTB03') });
    at(ATTEMPT_DEADLINE_MS + S);
    await poll();
    at(ATTEMPT_DEADLINE_MS + 5 * S);
    await pay(u, 'telebirr');
    await photo(u, 'shot-3');
    expect(n('receipt_jobs')).toBe(1);
    expect(claims(u)[1]).toMatchObject({ status: 'pending', entry_method: 'receipt', receipt_job_id: job });
    at(2 * ATTEMPT_DEADLINE_MS + 4 * S);
    await poll();
    expect(claims(u)[1]!.status).toBe('pending');
    await telebirrSms('QA039CTB03');
    expect(claims(u)[1]!.status).toBe('approved');
    expect(money()).toEqual({ credits: 1, allocations: 1, access: 1 });
  });

  it('after an attempt that ended early (somebody else typed the same reference): the new attempt does not inherit the old clock', async () => {
    const [u, other] = ['7939300004', '7939300005'];
    await register(u);
    await register(other);
    await pay(other, 'telebirr');
    await command(env, other, 'QA039CTB04');
    await pay(u, 'telebirr');
    await photo(u, 'shot-4');
    await read({ ok: true, fields: tbFields('QA039CTB04') });
    expect(claims(u)).toMatchObject([{ status: 'rejected', review_reason: 'competing_claim' }]);
    at(60 * S);
    await processOutbox(env);
    await pay(u, 'telebirr');
    await photo(u, 'shot-4');
    expect(claims(u)[1]).toMatchObject({ status: 'pending', entry_method: 'receipt' });
    at(60 * S + ATTEMPT_DEADLINE_MS - S);
    await poll();
    expect(claims(u)[1]!.status).toBe('pending');
    await telebirrSms('QA039CTB04');
    expect(claims(u)[1]!.status).toBe('approved');
    expect(claims(other)[0]!.status).toBe('rejected');
  });
});

describe('039C: a screenshot that could not be read does not stand in the way of the typed reference', () => {
  it.each([
    ['unreadable', { ok: false, error: 'unreadable' }],
    ['the reader failed', { ok: false, error: 'internal' }],
    ['read, but the reference is uncertain', { ok: true, fields: tbFields('QA039CTB0S', { uncertain: true }) }],
  ] as const)('%s: typed in the same conversation, approved, with its own 120 s', async (_name, result) => {
    const u = '7939300006';
    await register(u);
    await pay(u, 'telebirr');
    await photo(u, 'shot-5');
    at(60 * S);
    await read(result as Parameters<typeof read>[0]);
    expect(claims(u)).toEqual([]); // nothing was guessed from it
    const manual = lastButtons(u).find(([l]) => l === BUTTONS.manual.en);
    if (manual) await tap(env, u, manual[0]);
    at(110 * S);
    await command(env, u, 'QA039CTB05');
    at(110 * S + ATTEMPT_DEADLINE_MS - S);
    await poll();
    expect(claims(u)).toMatchObject([{ status: 'pending' }]);
    await telebirrSms('QA039CTB05');
    expect(claims(u)).toMatchObject([{ status: 'approved' }]);
    expect(money()).toEqual({ credits: 1, allocations: 1, access: 1 });
  });

  // An existing rule, kept as it is: a receipt whose own amount contradicts the price refuses the attempt it belongs to. The retry is free of it.
  it('uncertain AND read with a wrong amount: that attempt is refused, "Try again" with the same reference is approved without paying again', async () => {
    const u = '7939300011';
    await register(u);
    await pay(u, 'telebirr');
    await photo(u, 'shot-11');
    await read({ ok: true, fields: tbFields('QA039CTB1I', { uncertain: true, amountMinor: 815000 }) });
    await command(env, u, 'QA039CTB11');
    await telebirrSms('QA039CTB11');
    await processOutbox(env);
    expect(claims(u)).toMatchObject([{ status: 'rejected', review_reason: 'receipt_principal_mismatch', entry_method: 'receipt_partial' }]);
    await pay(u, 'telebirr');
    await command(env, u, 'QA039CTB11');
    expect(claims(u)[1]).toMatchObject({ status: 'approved', entry_method: 'manual', receipt_job_id: null });
    expect(money()).toEqual({ credits: 1, allocations: 1, access: 1 });
  });

  it('never read in time: the job ends with the timeout message, and typing the reference works', async () => {
    const u = '7939300007';
    await register(u);
    await pay(u, 'telebirr');
    await photo(u, 'shot-6');
    at(ATTEMPT_DEADLINE_MS + S);
    await poll();
    expect(q(`SELECT status, error FROM receipt_jobs`)).toEqual({ status: 'failed', error: 'timeout' });
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
    await telebirrSms('QA039CTB06');
    await tap(env, u, BUTTONS.manual.en);
    await command(env, u, 'QA039CTB06');
    expect(claims(u)).toMatchObject([{ status: 'approved', receipt_job_id: null }]);
  });
});

describe('039C: what a retry must not change', () => {
  /** Timed out by screenshot, approved by the typed retry. */
  async function approvedOnRetry(u: string, ref: string) {
    await register(u);
    await pay(u, 'telebirr');
    await photo(u, `shot-${ref}`);
    await read({ ok: true, fields: tbFields(ref) });
    at(ATTEMPT_DEADLINE_MS + S);
    await poll();
    await telebirrSms(ref);
    await pay(u, 'telebirr');
    await command(env, u, ref);
    await processOutbox(env);
    expect(claims(u).map((c) => c.status)).toEqual(['rejected', 'approved']);
  }

  it('an approved attempt stays approved however often it is processed again, also long after its deadline (MC-038)', async () => {
    const u = '7939300008';
    await approvedOnRetry(u, 'QA039CTB08');
    const before = { money: money(), claims: claims(u), audit: n(`audit_log WHERE action IN ('claim_auto_rejected', 'payment_allocated')`), said: mockTelegram.calls.length };
    at(3600 * S);
    for (const c of claims(u)) expect(await tryMatchClaim(env, c.id)).toBe('noop');
    expect(await expireClaimAttempts(env)).toBe(0);
    await telebirrSms('QA039CTB08'); // the phone sends the same payment again (another copy of the SMS)
    await runScheduled(env, '* * * * *');
    await poll();
    expect({ money: money(), claims: claims(u), audit: n(`audit_log WHERE action IN ('claim_auto_rejected', 'payment_allocated')`) }).toEqual({ money: before.money, claims: before.claims, audit: before.audit });
    expect(mockTelegram.calls.slice(before.said).filter((c) => String(c.params.chat_id) === u)).toEqual([]);
  });

  it('a used reference, a wrong amount and an invented reference are still refused on the first try and on every retry', async () => {
    await approvedOnRetry('7939300009', 'QA039CTB09');
    const settled = money();
    const u = '7939300010';
    await register(u);
    await pay(u, 'telebirr');
    await command(env, u, 'QA039CTB09'); // somebody else's payment
    await telebirrSms('QA039CTB10', '3,000.00'); // 150 ETB short
    await processOutbox(env);
    await pay(u, 'telebirr');
    await photo(u, 'shot-10');
    await read({ ok: true, fields: tbFields('QA039CTB10') }); // the screenshot claims 3,150; the merchant received 3,000
    await pay(u, 'telebirr');
    await command(env, u, 'QA039CTB10');
    await processOutbox(env);
    await pay(u, 'telebirr');
    await command(env, u, 'QA039NEVER1');
    const last = clock.now() - T0;
    at(last + ATTEMPT_DEADLINE_MS + S);
    await poll();
    expect(claims(u).map((c) => [c.status, c.review_reason])).toEqual([
      ['rejected', 'credit_allocated'], ['rejected', 'amount_mismatch'], ['rejected', 'amount_mismatch'], ['rejected', 'verification_timeout'],
    ]);
    expect(money()).toEqual({ ...settled, credits: settled.credits + 1 }); // the short payment is recorded, and gives nothing
    expect(inviteLinkFor(u)).toBeUndefined();
  });
});

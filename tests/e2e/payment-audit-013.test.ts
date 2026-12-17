// MC-CRITICAL-PAYMENT-AUDIT-013 (WO-14/15). DEPLOYMENT-PARITY end-to-end tests. The environment below is the staging Worker's
// own configuration (apps/worker/wrangler.staging.jsonc, values as of the audit): no synthetic events, no synthetic templates,
// the emergency override off. Nothing here inserts a credit, a claim, an association or any other final-state row: merchant
// evidence enters only through the phone's signed /device/events route as genuine-FORMAT SMS text, official CBE receipts
// only through the processor's enrichment worker (retrieval mocked), customer receipts only through the bot, the Worker's
// job queue and the processor's own poller and Mistral-first router (provider mocked), setup only through admin commands.
// FICTIONAL evidence, in-memory database, mock Telegram, synthetic device key. Nothing live, nothing billed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { ATTEMPT_DEADLINE_MS, clock, type Env } from '../../apps/worker/src/core.ts';
import { BUTTONS, MESSAGES, t } from '../../apps/worker/src/telegram/messages.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { createPoller } from '../../services/receipt-processor/poller.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
import { createEnrichmentWorker, type Reader, type Retrieved } from '../../services/receipt-processor/cbe-receipt.mjs';
import { ADMIN, call, command, inviteLinkFor, joinRequest, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pairDevice, sendEvents, signedPost, type Device } from '../helpers/device.ts';
import { cbeSms, receiptHtml, transactionDetail, type ReceiptOpts } from '../fixtures/cbe-enrichment.ts';
import { generateDailyReports, mockEmail } from '../../apps/worker/src/reports/daily.ts';
import { CBE_MD, cbeAnn, TB_MD, tbAnn, type Ann } from '../fixtures/mistral-012.ts';
import { headlineAnn, screen } from '../fixtures/telebirr-020.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
/** The staging Worker's configuration, as deployed for the incident (TELEGRAM_MODE is mock here; everything else is the same). */
const STAGING: Partial<Env> = {
  ENVIRONMENT: 'test',
  DEMO_RESET_ON_START: 'false',
  ALLOW_SYNTHETIC_EVENTS: 'false',
  PAYMENT_FLOW_ENABLED: 'true',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  REFERENCE_REDEMPTION: 'true',
  MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  SMS_CANDIDATE_RETENTION_DAYS: '7',
  RECEIPT_PROCESSOR_TOKEN: TOKEN,
  INFLUENCER_2_NAME: 'Bertemios',
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const money = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
/** No administrator took part in the payment: no manual command was attempted and nothing was accepted or allocated by a person. */
const noAdminStep = () => {
  expect(n(`audit_log WHERE action = 'manual_approval_refused'`)).toBe(0);
  expect(n(`audit_log WHERE action IN ('sms_candidate_accepted', 'payment_allocated') AND actor <> 'system'`)).toBe(0);
  expect(n(`allocations WHERE method <> 'auto' OR actor <> 'system'`)).toBe(0);
};
async function boot(over: Partial<Env> = {}) {
  ({ env, db } = makeEnv({ ...STAGING, ...over }));
  phone = await pairDevice(env);
}
beforeEach(() => boot());

// ---- the merchant phone (the Android app's requests, signed as the app signs them) -----------------------------------
const heartbeat = () => signedPost(env, phone, '/device/heartbeat', { smsPermission: true, queueDepth: 0, appVersion: '0.4.0', lastSmsAt: null, stages: { received: 1, ignored: 0, unparsed: 1, parsed: 0 } });
let seq = 0;
/** A genuine-FORMAT, fictional telebirr "You have received" SMS, sent as the app sends a captured message. */
const telebirrSms = (ref: string, amount = '3,000.00', device = phone) =>
  sendEvents(env, device, [{ eventId: `sms-tb-${++seq}-${ref}`, type: 'sms_raw', sender: '127', parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(),
    body: `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom` }]);
const cbeMerchantSms = (o: Parameters<typeof cbeSms>[0] = {}) =>
  sendEvents(env, phone, [{ eventId: `sms-cbe-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ amount: '3,000.00', ...o }) }]);
const labelsOf = (u: string) => lastButtons(u).map(([l]) => l);
const lastCandidate = () => q<{ id: string; verification_status: string; parse_status: string }>(`SELECT id, verification_status, parse_status FROM sms_candidates ORDER BY rowid DESC LIMIT 1`);

// ---- the receipt processor (its own modules against the in-process Worker) -------------------------------------------
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...AUTH, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const noReader: Reader = { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} };
/** The enrichment worker with the official receipt retrieval mocked (an HTML page in the assumed layout). */
const readOfficialReceipt = (o: ReceiptOpts = {}) => createEnrichmentWorker({ api, reader: noReader, retrieve: vi.fn(async (): Promise<Retrieved> => ({ ok: true, kind: 'html', body: Buffer.from(receiptHtml({ amount: '3,000.00', total: '3,005.75', ...o })) })) }).runOnce();
/** The customer-receipt poller with Mistral-first routing and a mocked provider reply. */
function readCustomerReceipts(ann: Ann, md: string, localRead: () => Promise<unknown> = async () => ({ ok: false, error: 'unreadable' })) {
  const now = () => clock.now();
  const managed = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', now, sleep: async () => {}, fetchImpl: vi.fn(async () => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(ann) }), { status: 200 })) });
  const reader = createRoutedReader({ local: { read: vi.fn(localRead), close: async () => {} }, managed, now });
  return createPoller({ api, reader, now, sleep: async () => {}, once: true }).run();
}
const poll = () => call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);

// ---- the customer (the bot) ------------------------------------------------------------------------------------------
async function register(u: string, how: 'kmoney' | 'direct' = 'kmoney') {
  await startIn(env, u, 'en', how === 'kmoney' ? 'ref_CREATOR' : undefined);
  await tap(env, u, 'Register Now');
  if (how === 'direct') await tap(env, u, 'M_S Trading');
  await tap(env, u, 'Complete Registration');
}
const PDF = new TextEncoder().encode('%PDF-1.7\n% fictional\n');
async function sendReceipt(u: string, provider: 'CBE' | 'telebirr', bytes: Uint8Array = PNG) {
  await poll(); // the processor is up
  await tap(env, u, lastReply(u) === t('en', 'verification_timeout') || lastReply(u) === t('en', 'claim_rejected') ? BUTTONS.receipt_again.en : BUTTONS.receipt.en);
  await tap(env, u, provider);
  const id = `f-${++seq}`;
  mockTelegram.files.set(id, new Uint8Array(bytes));
  const file = bytes === PDF ? { document: { file_id: id, file_unique_id: id, file_size: bytes.length, mime_type: 'application/pdf', file_name: 'receipt.pdf' } } : { photo: [{ file_id: id, file_unique_id: id, file_size: bytes.length, width: 900, height: 700 }] };
  await webhook(env, { message: { ...file, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
}
async function typeReference(u: string, provider: 'CBE' | 'telebirr', ref: string) {
  // From wherever the conversation is: the first submission, or again after an attempt was ended.
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt.en, BUTTONS.receipt_again.en, 'Try Again'].find((l) => labels.includes(l)) ?? BUTTONS.receipt.en);
  await tap(env, u, provider);
  await command(env, u, ref);
}
const tb = (ref: string, over: Ann = {}) => [tbAnn({ reference: ref, reference_visible_text: `Transaction Number: ${ref}`, ...over }), TB_MD.replace('QAS7K2M9PL', ref)] as const;
/** One-time setup for telebirr: the first payment SMS is the evidence the administrator checks on the statement. */
async function linkPhone() {
  await telebirrSms('QASETUP001', '10.00');
  await command(env, ADMIN, `/associate ${lastCandidate().id} telebirr merchant app, 11 Dec, 10 birr test payment`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}

describe('Test A: CBE, from the merchant SMS to the invitation', () => {
  it('SMS -> phone sync -> merchant transaction -> official receipt -> credit -> customer screenshot via Mistral -> claim -> automatic allocation -> invitation; no administrator', async () => {
    const hb = (await heartbeat()).json as { ok: boolean; config: { senders: string[] } };
    expect([hb.ok, [...hb.config.senders].sort()]).toEqual([true, ['127', 'CBE']]); // what the app needs before it captures anything
    const u = '7990100001';
    await register(u);
    expect((await cbeMerchantSms()).json.acks![0]).toMatchObject({ status: 'accepted' });
    expect(lastCandidate()).toMatchObject({ verification_status: 'pending' });
    expect(q(`SELECT enrichment_status FROM merchant_transactions`)).toEqual({ enrichment_status: 'pending' });
    expect(money().credits).toBe(0); // a CBE SMS alone carries no reference: no credit yet
    expect((await api('/receipts/jobs/lease', { method: 'POST' })).headers.get('x-enrichment-due')).toBe('1'); // the processor is told at once
    expect(await readOfficialReceipt()).toBe('done');
    expect(q(`SELECT enrichment_status, verification_status FROM merchant_transactions`)).toEqual({ enrichment_status: 'enriched', verification_status: 'corroborated' });
    expect(q(`SELECT provider, amount_minor, account_ref, template_id, status, source FROM incoming_credits`)).toEqual({ provider: 'cbe', amount_minor: 300000, account_ref: '2065', template_id: 'cbe-receipt-v1', status: 'available', source: 'device' });
    await sendReceipt(u, 'CBE');
    expect(await readCustomerReceipts(cbeAnn(), CBE_MD)).toBe(0);
    expect(q(`SELECT status, decided_by, entry_method FROM payment_claims`)).toEqual({ status: 'approved', decided_by: 'system', entry_method: 'receipt' });
    expect(money()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(q(`SELECT gross_minor, commission_minor, company_share_minor FROM commission_earnings`)).toEqual({ gross_minor: 300000, commission_minor: 50000, company_share_minor: 250000 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toMatch(/^https:\/\/t\.me\/\+mock/);
    noAdminStep();
  });
  it('the customer first, the merchant SMS and its receipt afterwards (inside the 60 seconds)', async () => {
    const u = '7990100002';
    await register(u);
    await sendReceipt(u, 'CBE');
    await readCustomerReceipts(cbeAnn(), CBE_MD);
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'pending' });
    clock.now = () => T0 + 20_000;
    await cbeMerchantSms();
    await readOfficialReceipt();
    expect(q(`SELECT status, decided_by FROM payment_claims`)).toEqual({ status: 'approved', decided_by: 'system' });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    noAdminStep();
  });
  it('an official receipt that prints no status line still yields the credit when it agrees with the SMS; a printed "Failed" never does', async () => {
    await cbeMerchantSms();
    await readOfficialReceipt({ status: null });
    expect(q(`SELECT verification_status, review_reason FROM merchant_transactions`)).toEqual({ verification_status: 'corroborated', review_reason: 'receipt_status_not_printed' });
    expect(money().credits).toBe(1);
    await boot();
    await cbeMerchantSms();
    await readOfficialReceipt({ status: 'Failed' });
    expect(money().credits).toBe(0);
  });
  it('wrong receiving account, or a principal that differs between SMS and receipt: no credit, so the claim ends at the deadline', async () => {
    const u = '7990100003';
    await register(u);
    await cbeMerchantSms({ receiver: '9999' });
    await readOfficialReceipt({ receiverAccount: '1****9999' });
    expect(q<{ review_reason: string }>(`SELECT review_reason FROM merchant_transactions`).review_reason).toContain('not_merchant_account');
    await cbeMerchantSms({ token: 'v2-SYNTHETICTOKEN0002' });
    await readOfficialReceipt({ amount: '3,300.00', total: '3,305.75', reference: 'FT26SYN0002B' });
    expect(money().credits).toBe(0);
    await typeReference(u, 'CBE', 'FT26SYN0001A');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll();
    expect(q(`SELECT status, review_reason FROM payment_claims`)).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
    expect(money()).toMatchObject({ alloc: 0, paid: 0 });
  });
});

describe('Test B: telebirr, from the merchant SMS to the invitation', () => {
  it('one-time /associate, then SMS -> credit by itself -> customer screenshot via Mistral -> automatic allocation -> invitation; no administrator per payment', async () => {
    await linkPhone();
    expect(q(`SELECT provider, account_suffix, status FROM merchant_account_associations`)).toEqual({ provider: 'telebirr', account_suffix: '8269', status: 'active' });
    const setupAudit = n(`audit_log WHERE actor LIKE 'admin:%'`);
    for (const [u, ref] of [['7990200001', 'QAPAY00001'], ['7990200002', 'QAPAY00002']] as const) {
      await register(u);
      expect((await telebirrSms(ref)).json.acks![0]).toMatchObject({ status: 'accepted' });
      expect(q(`SELECT amount_minor, account_ref, template_id, status FROM incoming_credits WHERE reference_norm = ?`, ref)).toEqual({ amount_minor: 300000, account_ref: null, template_id: 'backend-sms-v1', status: 'available' }); // the principal, never the 15,416.30 balance
      await sendReceipt(u, 'telebirr');
      expect(await readCustomerReceipts(...tb(ref))).toBe(0);
      expect(q(`SELECT status, decided_by FROM payment_claims WHERE reference_norm = ?`, ref)).toEqual({ status: 'approved', decided_by: 'system' });
      await processOutbox(env);
      expect(inviteLinkFor(u)).toBeTruthy();
    }
    expect(money()).toMatchObject({ alloc: 2, ent: 2, comm: 2, paid: 2 });
    expect(n(`audit_log WHERE actor LIKE 'admin:%'`)).toBe(setupAudit); // nothing by an administrator after the one-time setup
    noAdminStep();
  });
  it('the customer first, the merchant SMS afterwards; and a correct manually typed reference', async () => {
    await linkPhone();
    const [a, b] = ['7990200003', '7990200004'];
    await register(a);
    await sendReceipt(a, 'telebirr');
    await readCustomerReceipts(...tb('QAPAY00003'));
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'pending' });
    clock.now = () => T0 + 15_000;
    await telebirrSms('QAPAY00003');
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'approved' });
    await register(b);
    await telebirrSms('QAPAY00004');
    await typeReference(b, 'telebirr', ' qapay 00004 '); // case and spaces as a customer might type it
    expect(q(`SELECT status, entry_method FROM payment_claims WHERE reference_norm = 'QAPAY00004'`)).toEqual({ status: 'approved', entry_method: 'manual' });
    await processOutbox(env);
    expect(inviteLinkFor(a)).toBeTruthy();
    expect(inviteLinkFor(b)).toBeTruthy();
    noAdminStep();
  });
  it('WITHOUT the one-time link the SMS is stored but never becomes a credit, /health and /diagnose say so, and the claim ends at the deadline', async () => {
    const u = '7990200005';
    await register(u);
    await telebirrSms('QAPAY00005');
    expect(lastCandidate()).toMatchObject({ verification_status: 'pending', parse_status: 'extracted' });
    expect(money().credits).toBe(0);
    await poll();
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Automatic Telebirr verification: Enabled, NOT READY (the merchant phone is not linked to the telebirr account: /associate)');
    await typeReference(u, 'telebirr', 'QAPAY00005');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll();
    expect(q(`SELECT status, review_reason FROM payment_claims`)).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    // The one-time link later records the waiting message; the customer's retry is then approved at once.
    await command(env, ADMIN, `/associate ${lastCandidate().id} telebirr merchant app checked 11 Dec`);
    expect(money().credits).toBe(1);
    await processOutbox(env);
    await typeReference(u, 'telebirr', 'QAPAY00005');
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
  });
  it('/associate needs a real captured message of an active phone and a note; a revoked phone or link stops recognition at once', async () => {
    await command(env, ADMIN, '/associate sc_doesnotexist statement checked today');
    expect(lastReply(ADMIN)).toContain('No such captured message');
    await telebirrSms('QASETUP002', '10.00');
    await command(env, ADMIN, `/associate ${lastCandidate().id} ok`);
    expect(lastReply(ADMIN)).toMatch(/^Usage/);
    expect(n('merchant_account_associations')).toBe(0);
    await command(env, '7990200099', `/associate ${lastCandidate().id} i am not an administrator`);
    expect(n('merchant_account_associations')).toBe(0);
    await command(env, ADMIN, `/associate ${lastCandidate().id} telebirr merchant app checked`);
    await telebirrSms('QAPAY00006');
    expect(money().credits).toBe(2);
    await command(env, ADMIN, `/revoke_device ${phone.id}`);
    expect((await telebirrSms('QAPAY00007')).status).toBe(401); // the revoked phone is refused
    const u = '7990200006';
    await register(u);
    await typeReference(u, 'telebirr', 'QAPAY00006'); // its earlier credit is no longer approvable either
    expect(q<{ review_reason: string }>(`SELECT review_reason FROM payment_claims`).review_reason).toContain('wrong_or_unknown_account');
    expect(money()).toMatchObject({ alloc: 0, paid: 0 });
  });
});

describe('required decisions with evidence that came through the real ingestion path', () => {
  beforeEach(() => linkPhone());
  it('no evidence, a wrong reference, a wrong merchant principal: rejected; the enrollment survives and a correct retry is approved', async () => {
    const u = '7990300001';
    await register(u);
    await telebirrSms('QAPAY10001', '2,900.00'); // the merchant received 2,900, not 3,000
    await typeReference(u, 'telebirr', 'QAPAY10001');
    expect(q<{ review_reason: string }>(`SELECT review_reason FROM payment_claims ORDER BY rowid DESC LIMIT 1`).review_reason).toContain('amount_mismatch');
    expect(lastReply(u)).toBe(t('en', 'amount_discrepancy'));
    await typeReference(u, 'telebirr', 'QANOTPAID1'); // never paid: no evidence
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll();
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
    expect(q(`SELECT status FROM enrollments`)).toEqual({ status: 'pending_payment' });
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 10_000;
    await telebirrSms('QAPAY10002');
    await typeReference(u, 'telebirr', 'QAPAY10002');
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
    noAdminStep();
  });
  it('receipt total exactly 100 ETB above the price: approved; above that: rejected; fees never become revenue or commission', async () => {
    const [a, b] = ['7990300002', '7990300003'];
    await register(a);
    await register(b);
    await telebirrSms('QAPAY20001');
    await telebirrSms('QAPAY20002');
    await sendReceipt(a, 'telebirr');
    await readCustomerReceipts(tb('QAPAY20001', { total_debit: '3,100.00 Birr' })[0], TB_MD.replace('QAS7K2M9PL', 'QAPAY20001').replace('3,001.20', '3,100.00'));
    await sendReceipt(b, 'telebirr');
    await readCustomerReceipts(tb('QAPAY20002', { total_debit: '3,100.01 Birr' })[0], TB_MD.replace('QAS7K2M9PL', 'QAPAY20002').replace('3,001.20', '3,100.01'));
    expect(q(`SELECT status FROM payment_claims WHERE reference_norm = 'QAPAY20001'`)).toEqual({ status: 'approved' });
    expect(q(`SELECT status, review_reason FROM payment_claims WHERE reference_norm = 'QAPAY20002'`)).toEqual({ status: 'rejected', review_reason: 'receipt_total_out_of_tolerance' });
    expect(q(`SELECT gross_minor, commission_minor FROM commission_earnings`)).toEqual({ gross_minor: 300000, commission_minor: 50000 });
  });
  it('M_S Trading (3,150 ETB): a 3,000 ETB merchant payment is not enough; the exact price is approved without commission', async () => {
    const u = '7990300004';
    await register(u, 'direct');
    expect(q(`SELECT price_minor FROM enrollments`)).toEqual({ price_minor: 315000 });
    await telebirrSms('QAPAY30001');
    await typeReference(u, 'telebirr', 'QAPAY30001');
    expect(money()).toMatchObject({ alloc: 0 });
    await telebirrSms('QAPAY30002', '3,150.00');
    await typeReference(u, 'telebirr', 'QAPAY30002');
    expect(money()).toMatchObject({ alloc: 1, comm: 0, paid: 1 });
  });
  it('a used reference, the same SMS twice, the same receipt twice and two customers at once never pay twice', async () => {
    const [a, b, c, d] = ['7990300005', '7990300006', '7990300007', '7990300008'];
    for (const u of [a, b, c, d]) await register(u);
    await telebirrSms('QAPAY40001');
    await telebirrSms('QAPAY40001'); // delivered twice (second event id)
    expect(n(`incoming_credits WHERE reference_norm = 'QAPAY40001'`)).toBe(1);
    await typeReference(a, 'telebirr', 'QAPAY40001');
    await typeReference(b, 'telebirr', 'QAPAY40001'); // already allocated
    expect(lastReply(b)).toBe(t('en', 'payment_used'));
    expect(labelsOf(b)).toContain(BUTTONS.receipt_again.en); // not a dead end: the customer can submit another payment
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
    await telebirrSms('QAPAY40002');
    await Promise.all([typeReference(c, 'telebirr', 'QAPAY40002'), typeReference(d, 'telebirr', 'QAPAY40002')]);
    expect(n('allocations')).toBeLessThanOrEqual(2);
    expect(n(`allocations a JOIN incoming_credits k ON k.id = a.credit_id WHERE k.reference_norm = 'QAPAY40002'`)).toBeLessThanOrEqual(1);
    expect(n(`incoming_credits WHERE status = 'allocated'`)).toBe(n('allocations'));
  });
  it('a late processor result creates nothing; the invitation survives a Telegram failure without a second allocation', async () => {
    const [a, b] = ['7990300009', '7990300010'];
    await register(a);
    await telebirrSms('QAPAY50001');
    await sendReceipt(a, 'telebirr');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000; // the processor only gets to it after the deadline
    await readCustomerReceipts(...tb('QAPAY50001'));
    expect(n('payment_claims')).toBe(0);
    await processOutbox(env);
    expect(lastReply(a)).toBe(t('en', 'verification_timeout'));
    await register(b);
    await telebirrSms('QAPAY50002');
    mockTelegram.fail = (m) => (m === 'createChatInviteLink' ? new Error('telegram unreachable') : undefined);
    await typeReference(b, 'telebirr', 'QAPAY50002');
    await processOutbox(env);
    expect(inviteLinkFor(b)).toBeUndefined();
    mockTelegram.fail = null;
    clock.now = () => T0 + 30 * 60_000;
    await runScheduled(env, '* * * * *');
    await processOutbox(env);
    expect(inviteLinkFor(b)).toBeTruthy();
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1, paid: 1 });
  });
});

describe('the configuration states behind the incident', () => {
  it('ROOT CAUSE: /automatch off is stored in the database and overrides the deployed flags; /health now says so; the refused claim is audited', async () => {
    await linkPhone();
    await command(env, ADMIN, '/automatch off'); // as an old acceptance step told the owner to do
    await boot2SameDatabase(); // a new deployment with every flag "true"
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Automatic CBE verification: Disabled (switched off at runtime: send /automatch on)');
    expect(lastReply(ADMIN)).toContain('Automatic Telebirr verification: Disabled (switched off at runtime: send /automatch on)');
    const u = '7990400001';
    await register(u);
    await telebirrSms('QAPAY60001');
    await sendReceipt(u, 'telebirr');
    expect(await readCustomerReceipts(...tb('QAPAY60001'))).toBe(0); // the processor posts its result: HTTP 200, "submit_reference"
    expect(q(`SELECT status FROM receipt_jobs`)).toEqual({ status: 'done' });
    expect(n('payment_claims')).toBe(0); // ...and no claim exists
    expect(q(`SELECT action, detail FROM audit_log WHERE action = 'claim_refused'`)).toEqual({ action: 'claim_refused', detail: JSON.stringify({ reason: 'verification_unavailable', provider: 'telebirr' }) });
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'claim_failed'));
    await command(env, ADMIN, '/automatch on');
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Automatic Telebirr verification: Enabled\n');
    await tap(env, u, 'Try Again');
    await tap(env, u, 'telebirr');
    await command(env, u, 'QAPAY60001');
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
  });
  it('a deployed flag that is not "true", or the redemption policy off: Disabled with the name of the setting', async () => {
    await boot({ AUTO_MATCH_CBE_ENABLED: 'false', REFERENCE_REDEMPTION: undefined });
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Automatic CBE verification: Disabled (AUTO_MATCH_CBE_ENABLED is not "true" in the deployed Worker; REFERENCE_REDEMPTION is not "true" in the deployed Worker)');
    expect(lastReply(ADMIN)).toContain('Automatic Telebirr verification: Disabled (REFERENCE_REDEMPTION is not "true" in the deployed Worker)');
  });
  it('an empty ALLOWED_TEMPLATES does not switch verification off: it makes every payment unapprovable, and /health says NOT READY', async () => {
    await boot({ ALLOWED_TEMPLATES: '' });
    await linkPhone();
    await poll();
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Automatic CBE verification: Enabled, NOT READY (ALLOWED_TEMPLATES lacks cbe-receipt-v1)');
    expect(lastReply(ADMIN)).toContain('Automatic Telebirr verification: Enabled, NOT READY (ALLOWED_TEMPLATES lacks backend-sms-v1)');
    const u = '7990400002';
    await register(u);
    await telebirrSms('QAPAY70001');
    await typeReference(u, 'telebirr', 'QAPAY70001');
    expect(q(`SELECT status, review_reason FROM payment_claims`)).toEqual({ status: 'rejected', review_reason: 'unverified_template' });
    expect(money()).toMatchObject({ credits: 2, alloc: 0, paid: 0 });
  });
  it('a phone that was offline for days keeps its pairing; "Connected devices" counts recent contact only (not pairing)', async () => {
    clock.now = () => T0 + 3 * 86400_000;
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Connected devices: 0'); // paired and valid, just not seen in the last 30 minutes
    expect((await heartbeat()).status).toBe(200); // Sync now: the same key still works
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Connected devices: 1');
    expect(q(`SELECT status FROM devices`)).toEqual({ status: 'active' });
  });
  it('an SMS from a sender the owner did not authorize is refused by the server and never stored', async () => {
    const r = await sendEvents(env, phone, [{ eventId: 'sms-unauth-0001', type: 'sms_raw', sender: 'TELEBIRR-PROMO', occurredAt: new Date(clock.now() - 1000).toISOString(), body: 'You have received ETB 3,000.00. Your transaction number is QAFAKE0001.' }]);
    expect(r.json.acks![0]).toMatchObject({ status: 'rejected', reason: 'sender_not_authorized' });
    expect(n('sms_candidates')).toBe(0);
  });
});

describe('/diagnose shows where the pipeline stops, without payment content', () => {
  it('names each stage with counts and reason codes; no SMS text, payer name, reference or account number', async () => {
    const u = '7990500001';
    await register(u);
    await telebirrSms('QAPAY80001'); // captured, but the phone is not linked
    await typeReference(u, 'telebirr', 'QAPAY80001');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll();
    await command(env, ADMIN, '/diagnose');
    const out = lastReply(ADMIN);
    expect(out).toContain('1 Policy: CBE Enabled');
    expect(out).toContain('Telebirr Enabled, NOT READY (the merchant phone is not linked to the telebirr account: /associate)');
    expect(out).toMatch(/2 Merchant phones:\n {2}d_\w+ active, last contact/);
    expect(out).toContain('3 Merchant SMS received by the server: telebirr extracted pending 1');
    expect(out).toContain('5 Merchant credits: none');
    expect(out).toContain('8 Claims: rejected verification_timeout 1');
    expect(out).toContain('claim_auto_rejected');
    for (const secret of ['QA Sample Payer', 'QAPAY80001', '15,416.30', '2519', 'You have received']) expect(out).not.toContain(secret);
  });
});

describe('small corrections found by the audit', () => {
  it('a typed reference: spaces and case do not matter; punctuation is refused, never stripped (the existing no-collision rule is kept)', async () => {
    const { normalizeReference } = await import('../../packages/domain/src/index.ts');
    expect([normalizeReference(' qa pay 00004 '), normalizeReference('ft26syn0001a')]).toEqual(['QAPAY00004', 'FT26SYN0001A']);
    expect([normalizeReference('QA-PAY-00004'), normalizeReference('AB12')]).toEqual([null, null]);
  });
  it('the processor wakes its CBE receipt loop when the job poll says a receipt is waiting, with no extra request', async () => {
    let woke = 0;
    const responses = [new Response(null, { status: 204, headers: { 'x-enrichment-due': '1' } }), new Response(null, { status: 204 })];
    const p = createPoller({ api: async () => responses.shift() ?? new Response(null, { status: 204 }), reader: { read: async () => ({ ok: false, error: 'unreadable' }) }, sleep: async () => {}, once: true, onEnrichmentDue: () => void woke++ });
    await p.run();
    expect(woke).toBe(1);
    expect((await api('/receipts/jobs/lease', { method: 'POST' })).headers.get('x-enrichment-due')).toBeNull(); // nothing waiting: no hint
  });
});

/** A redeploy: new Worker environment (all flags from the staging file), same database. */
async function boot2SameDatabase() {
  env = { ...env, ...STAGING, DB: env.DB };
}

describe('MC-PRODUCTION-FINALIZATION-014: CBE ingestion blocker and retry eligibility', () => {
  it('a CBE SMS without a recognised official receipt link says so on the candidate; nothing is queued or credited (also two different links)', async () => {
    await cbeMerchantSms({ link: false });
    expect(q(`SELECT parse_status, review_reason FROM sms_candidates`)).toEqual({ parse_status: 'review', review_reason: 'reference_missing_or_ambiguous,receipt_link_not_recognized' });
    await sendEvents(env, phone, [{ eventId: `sms-cbe-two-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: `${cbeSms({ amount: '3,000.00' })} https://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0009` }]);
    expect(q<{ review_reason: string }>(`SELECT review_reason FROM sms_candidates ORDER BY rowid DESC LIMIT 1`).review_reason).toContain('receipt_link_not_recognized');
    await runScheduled(env, '* * * * *');
    expect([n('merchant_transactions'), money().credits]).toEqual([0, 0]);
  });
  it('a retained CBE SMS whose receipt was never queued is queued by the cron; its FT comes from the official receipt and the customer is approved automatically', async () => {
    const u = '7990300001';
    await register(u);
    await cbeMerchantSms();
    const sc = lastCandidate().id;
    expect(q<{ review_reason: string }>(`SELECT review_reason FROM sms_candidates`).review_reason).toBe('reference_missing_or_ambiguous'); // expected for CBE: no FT in the SMS
    db.raw.prepare('DELETE FROM merchant_transactions').run(); // as if captured by a Worker without receipt enrichment
    await runScheduled(env, '* * * * *');
    await runScheduled(env, '* * * * *'); // idempotent
    expect(q(`SELECT sms_candidate_id, enrichment_status FROM merchant_transactions`)).toEqual({ sms_candidate_id: sc, enrichment_status: 'pending' });
    expect(await readOfficialReceipt()).toBe('done');
    expect(q(`SELECT reference_norm, account_ref, status FROM incoming_credits`)).toEqual({ reference_norm: 'FT26SYN0001A', account_ref: '2065', status: 'available' });
    await typeReference(u, 'CBE', 'FT26SYN0001A');
    expect(q(`SELECT status, decided_by FROM payment_claims`)).toEqual({ status: 'approved', decided_by: 'system' });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    noAdminStep();
  });
  it('the cron never queues a retained SMS of a revoked phone, and a conflicting receipt reference still gives no credit', async () => {
    await cbeMerchantSms();
    db.raw.prepare('DELETE FROM merchant_transactions').run();
    db.raw.prepare(`UPDATE devices SET status = 'revoked'`).run();
    await runScheduled(env, '* * * * *');
    expect(n('merchant_transactions')).toBe(0);
    db.raw.prepare(`UPDATE devices SET status = 'active'`).run();
    await runScheduled(env, '* * * * *');
    await readOfficialReceipt({ extraReference: 'FT26SYN0099Z' }); // two different FT references on one receipt
    expect(q(`SELECT verification_status FROM merchant_transactions`)).not.toEqual({ verification_status: 'corroborated' });
    expect(money().credits).toBe(0);
  });
  it('attempts that timed out before the telebirr SMS arrived never lock the customer out: the retry is approved the same day (020, D-123: no claim count)', async () => {
    await linkPhone();
    const u = '7990300002';
    await register(u);
    for (let i = 0; i < 5; i++) {
      clock.now = () => T0 + i * (ATTEMPT_DEADLINE_MS + 60_000);
      await typeReference(u, 'telebirr', 'QAPAY00014');
      clock.now = () => T0 + i * (ATTEMPT_DEADLINE_MS + 60_000) + ATTEMPT_DEADLINE_MS + 1_000;
      await poll();
      await processOutbox(env);
    }
    expect(n(`payment_claims WHERE review_reason = 'verification_timeout'`)).toBe(5);
    await telebirrSms('QAPAY00014'); // the merchant SMS finally arrives
    await typeReference(u, 'telebirr', 'QAPAY00014');
    // 020: no fifth-attempt wall any more; the sixth attempt, minutes later, is matched against the SMS and approved.
    expect(q(`SELECT count(*) n FROM payment_claims WHERE status = 'approved' AND decided_by = 'system'`)).toEqual({ n: 1 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    noAdminStep();
  });
});

// MC-FINAL-E2E-015 (WO-04). The six positive journeys, each from registration to admission into the private channel, under the
// deployed policy. Mocked: Telegram, the Mistral reply, the official CBE receipt retrieval (assumed HTML layout), the phone's key.
describe('MC-FINAL-E2E-015: the six payment journeys end in admission, with no administrator', () => {
  const journeys = (['CBE', 'telebirr'] as const).flatMap((provider) => (['screenshot', 'pdf', 'typed'] as const).map((how) => [provider, how] as const));
  it.each(journeys)('%s %s', async (provider, how) => {
    const u = '7990500001';
    const ref = provider === 'CBE' ? 'FT26SYN0001A' : 'QAPAY15001';
    if (provider === 'telebirr') await linkPhone(); // one-time setup, before any customer
    await register(u);
    if (provider === 'CBE') {
      expect((await cbeMerchantSms()).json.acks![0]).toMatchObject({ status: 'accepted' });
      expect(await readOfficialReceipt()).toBe('done');
    } else expect((await telebirrSms(ref)).json.acks![0]).toMatchObject({ status: 'accepted' });
    expect(q(`SELECT status, amount_minor FROM incoming_credits WHERE reference_norm = ?`, ref)).toEqual({ status: 'available', amount_minor: 300000 });

    if (how === 'typed') await typeReference(u, provider, ref);
    else {
      await sendReceipt(u, provider, how === 'pdf' ? PDF : PNG);
      expect(await (provider === 'CBE' ? readCustomerReceipts(cbeAnn(), CBE_MD) : readCustomerReceipts(...tb(ref)))).toBe(0);
    }
    expect(q(`SELECT status, decided_by, entry_method FROM payment_claims WHERE reference_norm = ?`, ref)).toEqual({ status: 'approved', decided_by: 'system', entry_method: how === 'typed' ? 'manual' : 'receipt' });
    expect(q(`SELECT status FROM incoming_credits WHERE reference_norm = ?`, ref)).toEqual({ status: 'allocated' });
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1, paid: 1 });

    await processOutbox(env);
    const link = inviteLinkFor(u);
    expect(link).toMatch(/^https:\/\/t\.me\/\+mock/);
    await joinRequest(env, '7990599999', link); // a forwarded link admits nobody else
    expect(mockTelegram.calls.at(-1)).toMatchObject({ method: 'declineChatJoinRequest' });
    await joinRequest(env, u, link);
    expect(mockTelegram.calls.some((x) => x.method === 'approveChatJoinRequest' && x.params.user_id === u)).toBe(true);
    expect(n('joins')).toBe(1);
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 }); // exactly once
    noAdminStep();
  });
});

// MC-CUSTOMER-FLOW-AND-REPORTING-016A. /start shows the customer's current state; an ended attempt is not presented as running.
describe('MC-CUSTOMER-FLOW-AND-REPORTING-016A: /start reflects the current state', () => {
  const V = { masked_enrollment_id: 'X', fee_line: 'Y' };
  const registered = (L: 'en' | 'am') => t(L, 'registered', V).split('\n')[0]!;
  it('new customer, unpaid customer, cleared history, an attempt that timed out long ago, an attempt still running', async () => {
    const u = '7990600001';
    await startIn(env, u, 'en');
    expect(labelsOf(u)).toContain('Register Now'); // new: the normal introduction
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    expect(lastReply(u).startsWith(registered('en'))).toBe(true);
    expect(labelsOf(u)).toEqual(expect.arrayContaining([BUTTONS.payinfo.en, BUTTONS.receipt.en]));
    await command(env, u, '/start'); // the same answer after the chat history was cleared: nothing new is created
    expect(lastReply(u).startsWith(registered('en'))).toBe(true);
    expect(n('enrollments')).toBe(1);

    await linkPhone();
    await typeReference(u, 'telebirr', 'QAOLD00001'); // no merchant payment with this reference
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    expect(q(`SELECT status, review_reason FROM payment_claims`)).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout')); // told once, when it ended
    clock.now = () => T0 + 2 * 86400_000;
    const before = { claims: n('payment_claims'), jobs: n('receipt_jobs'), outbox: n('outbox') };
    await command(env, u, '/start');
    expect(lastReply(u).startsWith(registered('en'))).toBe(true); // not "verification is taking longer"
    expect(labelsOf(u)).toContain(BUTTONS.receipt.en);
    await processOutbox(env);
    expect({ claims: n('payment_claims'), jobs: n('receipt_jobs'), outbox: n('outbox') }).toEqual(before); // /start starts nothing, re-sends nothing
    expect(lastReply(u).startsWith(registered('en'))).toBe(true);

    await typeReference(u, 'telebirr', 'QANOW00001'); // a genuine attempt in progress
    await command(env, u, '/start');
    expect(lastReply(u)).toBe(t('en', 'status_awaiting_credit'));
  });
  it('neither language announces a completed registration before the payment is verified', () => {
    expect(t('en', 'registered', V)).not.toMatch(/completed|congratulations/i);
    expect(t('am', 'registered', V)).not.toMatch(/ተጠናቋል/);
    expect(t('en', 'registered', V).match(/pending payment verification/g)).toHaveLength(1);
    expect(t('am', 'registered', V).match(/የክፍያ ማረጋገጫን በመጠባበቅ ላይ ነው/g)).toHaveLength(1);
  });
});

// MC-CUSTOMER-FLOW-AND-REPORTING-016A WO-04. TEMPORARY per-payment influencer report; mock transport (nothing is sent).
describe('MC-CUSTOMER-FLOW-AND-REPORTING-016A: temporary per-payment influencer report', () => {
  const DEMO: Partial<Env> = { EMAIL_MODE: 'mock', INFLUENCER_REPORT_ENABLED: 'true', INFLUENCER_REPORT_MODE: 'per_payment', EMAIL_TEST_RECIPIENT: 'demo-recipient@mail.test', INFLUENCER_1_EMAIL: 'kmoney@mail.test' };
  beforeEach(() => mockEmail.reset());
  async function pay(u: string, how: 'kmoney' | 'bertemios' | 'direct', ref: string) {
    if (how === 'bertemios') {
      await startIn(env, u, 'en');
      await tap(env, u, 'Register Now');
      await tap(env, u, 'Bertemios');
      await tap(env, u, 'Complete Registration');
    } else await register(u, how);
    await telebirrSms(ref, how === 'direct' ? '3,150.00' : '3,000.00');
    await typeReference(u, 'telebirr', ref);
    expect(q(`SELECT status FROM payment_claims WHERE reference_norm = ?`, ref)).toEqual({ status: 'approved' });
  }
  it('a confirmed Kmoney payment sends one report, only to the test recipient, without customer details; retries never duplicate it', async () => {
    await boot(DEMO);
    await linkPhone();
    mockEmail.fail = () => new Error('provider unreachable'); // the first delivery fails
    await pay('7990700001', 'kmoney', 'QAREP00001');
    await processOutbox(env);
    expect(inviteLinkFor('7990700001')).toBeTruthy(); // the invitation does not wait for the email
    expect(mockEmail.sent).toHaveLength(0);
    mockEmail.fail = null;
    clock.now = () => T0 + 3_600_000;
    await processOutbox(env);
    await processOutbox(env);
    expect(mockEmail.sent).toHaveLength(1);
    const m = mockEmail.sent[0]!;
    expect(m.to).toBe('demo-recipient@mail.test'); // never INFLUENCER_1_EMAIL in this mode
    expect(m.subject).toMatch(/Kmoney: payment confirmed/);
    expect(m.text).toMatch(/Verified paying customers: 1/);
    expect(m.text).toMatch(/Your commission earned: 500\.00 ETB/);
    expect(`${m.text}${m.html}`).not.toMatch(/QAREP00001|7990700001/);
    expect(m.idempotencyKey).toMatch(/^influencer-report:a_/);
    expect(await generateDailyReports(env)).toBe(0); // never both modes at once
  });
  it('D-116 final (017): Bertemios, M_S Trading, rejected and duplicate attempts send nothing; an obsolete queued Bertemios job is not delivered', async () => {
    await boot(DEMO);
    await linkPhone();
    await pay('7990700002', 'bertemios', 'QAREP00002');
    await pay('7990700003', 'direct', 'QAREP00003');
    await telebirrSms('QAREP00002'); // the same merchant SMS again: no second credit, no second report
    await register('7990700004');
    await typeReference('7990700004', 'telebirr', 'QAREP00002'); // someone else's payment
    expect(q(`SELECT status FROM payment_claims WHERE enrollment_id = (SELECT e.id FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = '7990700004')`)).toEqual({ status: 'rejected' });
    expect(n(`outbox WHERE kind = 'influencer_report'`)).toBe(0); // refused when the job would be created
    // A Bertemios job queued by the 016A build before this release: refused again when the job runs.
    const { id } = q<{ id: string }>(`SELECT a.id FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id WHERE e.pricing_basis = 'influencer2'`);
    db.raw.prepare(`INSERT INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at) VALUES ('o_old016a', 'influencer_report', ?, ?, '2000-01-01', '2000-01-01')`).run(`influencer-report:${id}`, JSON.stringify({ allocationId: id }));
    await processOutbox(env);
    expect(mockEmail.sent).toHaveLength(0);
  });
  it('daily mode (the commercial policy) queues no per-payment email; switching back restores the midnight report', async () => {
    await boot({ ...DEMO, INFLUENCER_REPORT_MODE: 'daily' });
    await linkPhone();
    await pay('7990700005', 'kmoney', 'QAREP00005');
    expect(n(`outbox WHERE kind = 'influencer_report'`)).toBe(0);
    await processOutbox(env);
    expect(mockEmail.sent).toHaveLength(0);
    env.INFLUENCER_REPORT_MODE = 'per_payment'; // a payment confirmed before the switch is never reported afterwards
    await processOutbox(env);
    expect(mockEmail.sent).toHaveLength(0);
    env.INFLUENCER_REPORT_MODE = 'daily';
    clock.now = () => T0 + 86400_000; // after the next Addis midnight
    expect(await generateDailyReports(env)).toBeGreaterThan(0);
  });
  it('an email that keeps failing never reverses the payment or blocks the invitation', async () => {
    await boot(DEMO);
    await linkPhone();
    mockEmail.fail = () => new Error('provider down');
    await pay('7990700006', 'kmoney', 'QAREP00006');
    for (let i = 1; i <= 6; i++) {
      clock.now = () => T0 + i * 3_600_000;
      await processOutbox(env);
    }
    expect(q(`SELECT status FROM outbox WHERE kind = 'influencer_report'`)).toEqual({ status: 'failed' });
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    expect(inviteLinkFor('7990700006')).toBeTruthy();
    expect(mockEmail.sent).toHaveLength(0);
  });
});

// MC-LIVE-TESTING-018. DEMO_RESET_ON_START for every customer, never at the cost of a genuine financial record.
describe('MC-LIVE-TESTING-018: global demonstration reset beside real payments', () => {
  const DEMO_ON = () => {
    env = { ...env, DEMO_RESET_ON_START: 'true' };
  };
  const moneyAndMail = () => ({ ...money(), outbox: n('outbox'), enrollments: n('enrollments'), claims: n('payment_claims'), emails: mockEmail.sent.length, audit: n(`audit_log WHERE action <> 'demo_reset'`) });
  it('a paid customer replays the registration without losing the payment, entitlement or access; the reference cannot be used again; nothing is duplicated', async () => {
    await boot({ EMAIL_MODE: 'mock', INFLUENCER_REPORT_ENABLED: 'true', INFLUENCER_REPORT_MODE: 'per_payment', EMAIL_TEST_RECIPIENT: 'demo-recipient@mail.test', INFLUENCER_1_EMAIL: 'kmoney@mail.test' });
    mockEmail.reset();
    await linkPhone();
    const u = '7990900001';
    await register(u);
    await telebirrSms('QADEMO0001');
    await typeReference(u, 'telebirr', 'QADEMO0001');
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'approved' });
    await processOutbox(env);
    const link = inviteLinkFor(u);
    expect(link).toBeTruthy();
    const before = moneyAndMail();
    expect(before).toMatchObject({ alloc: 1, ent: 1, paid: 1, enrollments: 1, emails: 1 });
    const own = () => ({
      participant: q(`SELECT acquisition_source s, attribution_method m, attribution_affiliate_id a FROM participants WHERE telegram_user_id = ?`, u),
      enrollment: q(`SELECT id, price_minor, pricing_basis, affiliate_id, status, created_at FROM enrollments`),
      commission: q(`SELECT count(*) n, coalesce(sum(commission_minor), 0) m FROM commission_earnings`),
    });
    const genuine = own();
    expect(genuine.enrollment).toMatchObject({ pricing_basis: 'influencer1_link', status: 'paid' });
    DEMO_ON();
    // The paid Kmoney customer replays the journey as M_S Trading, as Bertemios and through the link: all display only.
    for (const pick of ['M_S Trading', 'Bertemios', 'link'] as const) {
      await command(env, u, pick === 'link' ? '/start ref_CREATOR' : '/start'); // repeated /start
      expect(lastReply(u)).toBe(t('en', 'welcome_language'));
      await tap(env, u, 'English');
      await tap(env, u, 'Register Now');
      if (pick === 'link') expect(lastButtons(u).some(([, d]) => d.startsWith('src:'))).toBe(false); // the link answers the question
      else {
        expect(lastButtons(u).map(([l]) => l)).toEqual(['Bertemios', 'M_S Trading']);
        await tap(env, u, pick);
        expect(lastReply(u)).toMatch(pick === 'M_S Trading' ? /3,150 Birr/ : /3,000 Birr/); // the discount of the category just chosen
      }
      await tap(env, u, 'Complete Registration');
      await processOutbox(env);
      expect(own()).toEqual(genuine); // attribution, commission, entitlement, price: the genuine record
    }
    expect(moneyAndMail()).toEqual(before); // no second enrollment, allocation, commission, invitation or influencer email
    expect(inviteLinkFor(u)).toBe(link);
    // The paid reference is not reusable by anyone, reset or not.
    const v = '7990900002';
    await register(v);
    await typeReference(v, 'telebirr', 'QADEMO0001');
    expect(q(`SELECT status FROM payment_claims WHERE enrollment_id = (SELECT e.id FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?)`, v)).toEqual({ status: 'rejected' });
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
  });
  it('a customer whose payment is being verified is not reset: the claim and the conversation about it stay', async () => {
    await boot();
    const u = '7990900003';
    await register(u);
    await typeReference(u, 'telebirr', 'QADEMO0003'); // no merchant evidence yet: the claim waits
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'pending' });
    DEMO_ON();
    await command(env, u, '/start');
    expect(lastReply(u)).not.toBe(t('en', 'welcome_language')); // not the picker: the verification is what they see
    expect(q(`SELECT language FROM participants WHERE telegram_user_id = ?`, u)).toEqual({ language: 'en' });
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'pending' });
    await linkPhone(); // the evidence arrives later: the claim is still decided normally
    await telebirrSms('QADEMO0003');
    clock.now = () => T0 + 5_000;
    await runScheduled(env, '* * * * *');
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'approved' });
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
  });
});

describe('MC-LIVE-TESTING-018B: unpaid re-selection beside real claims', () => {
  const DEMO_ON = () => {
    env = { ...env, DEMO_RESET_ON_START: 'true' };
  };
  it('an ended claim is kept as it was; after re-selecting the category the customer pays the NEW price and is admitted; the old claim is never judged again', async () => {
    await boot();
    await linkPhone();
    const u = '7990910001';
    await register(u, 'direct'); // M_S Trading: 3,150
    await typeReference(u, 'telebirr', 'QARESEL001'); // no merchant evidence: waits, then ends by the deadline
    const old = () => q(`SELECT id, status, amount_minor, review_reason, reference_norm FROM payment_claims`);
    expect(old()).toMatchObject({ status: 'pending', amount_minor: 315000 });
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    const ended = old();
    expect(ended).toMatchObject({ status: 'rejected', amount_minor: 315000, review_reason: 'verification_timeout' });
    DEMO_ON();
    await command(env, u, '/start');
    await tap(env, u, 'English');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'Bertemios');
    await tap(env, u, 'Complete Registration');
    expect(lastReply(u)).toContain('3,000 Birr');
    expect(q(`SELECT price_minor, pricing_basis, status FROM enrollments`)).toEqual({ price_minor: 300000, pricing_basis: 'influencer2', status: 'pending_payment' });
    expect(old()).toEqual(ended); // the history is untouched and keeps its own amount
    // Pays the new price: the old claim's reference is not special, a fresh one is.
    await telebirrSms('QARESEL002', '3,000.00');
    await typeReference(u, 'telebirr', 'QARESEL002');
    expect(q(`SELECT status FROM payment_claims WHERE reference_norm = 'QARESEL002'`)).toEqual({ status: 'approved' });
    await processOutbox(env);
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    expect(old()).toEqual(ended);
    expect(inviteLinkFor(u)).toBeTruthy();
    // Now paid: another reset replays only. Nothing can re-price it.
    await command(env, u, '/start');
    await tap(env, u, 'English');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    expect(q(`SELECT price_minor, pricing_basis, status FROM enrollments`)).toEqual({ price_minor: 300000, pricing_basis: 'influencer2', status: 'paid' });
  });
  it('a claim being verified blocks the change, and the enrollment is re-priced only by the demo path', async () => {
    await boot();
    const u = '7990910002';
    await register(u, 'direct');
    await typeReference(u, 'telebirr', 'QARESEL003'); // open claim
    DEMO_ON();
    await command(env, u, '/start');
    expect(lastReply(u)).not.toBe(t('en', 'welcome_language')); // no picker: nothing was reset
    expect(q(`SELECT price_minor, pricing_basis FROM enrollments`)).toEqual({ price_minor: 315000, pricing_basis: 'client_ads' });
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'pending' });
    // Setting off: the door is closed even if a customer holds an old button.
    env = { ...env, DEMO_RESET_ON_START: 'false' };
    expect(q(`SELECT count(*) n FROM settings WHERE key LIKE 'enrollment_reselect:%'`).n).toBe(0); // nothing left behind
  });
});

// MC-LIVE-CORRECTIONS-020 WO-01 (D-123, supersedes D-115). No fixed number of payment claims, in any environment: 5, 10, 50 or 100
// earlier attempts never stop the next one. What still bounds them: one open claim per enrollment, one active receipt job per customer, the
// 120-second deadline, and approval only against an unused merchant credit with the exact reference, principal and receiving account.
describe('MC-LIVE-CORRECTIONS-020: payment claims are unlimited (D-123)', () => {
  const enrollment = (u: string) => q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
  /** One attempt through the claim service; a pending one is then ended as the deadline sweep would end it. */
  const attempt = async (u: string, provider: 'cbe' | 'telebirr', ref: string) => {
    const r = await submitClaim(env, enrollment(u), provider, ref, undefined, `tg:${u}`);
    if ('claimId' in r) db.raw.prepare(`UPDATE payment_claims SET status = 'rejected', review_reason = 'verification_timeout' WHERE id = ? AND status IN ('pending','review')`).run(r.claimId);
    return r;
  };
  it('5, 10, 50 and 100 earlier attempts (both providers, repeated references) never stop the next; every earlier claim is kept', async () => {
    const u = '7990920001';
    await register(u, 'direct');
    for (let i = 1; i <= 100; i++) {
      clock.now = () => T0 + i * 1_000;
      const r = await attempt(u, i % 2 ? 'telebirr' : 'cbe', i % 3 ? `QALIM${String(i).padStart(5, '0')}` : 'QALIMREPEAT');
      expect('claimId' in r, `attempt ${i}`).toBe(true);
      if ([5, 10, 50, 100].includes(i)) expect(n(`payment_claims WHERE enrollment_id = '${enrollment(u).id}'`)).toBe(i);
    }
    expect(n(`payment_claims WHERE review_reason = 'verification_timeout'`)).toBe(100); // history untouched
    expect('too_many_claims' in MESSAGES).toBe(false); // the obsolete warning no longer exists
  });
  it('the same in a production configuration: no count, no environment switch', async () => {
    await boot({ ENVIRONMENT: 'production' });
    const u = '7990920002';
    await register(u, 'direct');
    for (let i = 1; i <= 12; i++) {
      clock.now = () => T0 + i * 1_000;
      expect('claimId' in (await attempt(u, 'telebirr', `QAPROD${String(i).padStart(4, '0')}`))).toBe(true);
    }
  });
  it('after 50 unsuccessful typed attempts in the bot the next one is approved, admitted and reported once; no limit message is ever shown', async () => {
    await linkPhone();
    const u = '7990920003';
    await register(u); // Kmoney
    for (let i = 0; i < 50; i++) {
      clock.now = () => T0 + i * (ATTEMPT_DEADLINE_MS + 5_000);
      await typeReference(u, 'telebirr', 'QAUNLIM050');
      expect(lastReply(u)).toBe(t('en', 'claim_received'));
      clock.now = () => T0 + i * (ATTEMPT_DEADLINE_MS + 5_000) + ATTEMPT_DEADLINE_MS + 1_000;
      await poll(); // the sweep ends the attempt (no merchant SMS yet)
      await processOutbox(env);
    }
    expect(n(`payment_claims WHERE review_reason = 'verification_timeout'`)).toBe(50);
    await telebirrSms('QAUNLIM050');
    await typeReference(u, 'telebirr', 'QAUNLIM050');
    expect(q(`SELECT count(*) n FROM payment_claims WHERE status = 'approved' AND decided_by = 'system'`)).toEqual({ n: 1 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1, paid: 1 });
    noAdminStep();
  });
  it('receipt-derived claims (screenshot and PDF) are unlimited too: six read-but-unmatched receipts, then the seventh is approved', async () => {
    await linkPhone();
    const u = '7990920004';
    await register(u);
    for (let i = 0; i < 6; i++) {
      clock.now = () => T0 + i * (ATTEMPT_DEADLINE_MS + 5_000);
      await sendReceipt(u, 'telebirr', i % 2 ? PDF : PNG);
      expect(await readCustomerReceipts(...tb('QARCPT0006'))).toBe(0);
      await processOutbox(env);
      expect(q(`SELECT status FROM payment_claims ORDER BY rowid DESC LIMIT 1`)).toEqual({ status: 'pending' });
      clock.now = () => T0 + i * (ATTEMPT_DEADLINE_MS + 5_000) + ATTEMPT_DEADLINE_MS + 1_000;
      await poll();
      await processOutbox(env);
    }
    await telebirrSms('QARCPT0006');
    await sendReceipt(u, 'telebirr', PDF);
    expect(await readCustomerReceipts(...tb('QARCPT0006'))).toBe(0);
    expect(q(`SELECT status, decided_by, entry_method FROM payment_claims ORDER BY rowid DESC LIMIT 1`)).toEqual({ status: 'approved', decided_by: 'system', entry_method: 'receipt' });
    expect(n('payment_claims')).toBe(7);
  });
  it('safeguards stay: one open claim at a time, an allocated reference is never reused, an ended enrollment takes no claim, another customer is unaffected', async () => {
    await linkPhone();
    const A = '7990920005';
    const B = '7990920006';
    await register(A);
    await register(B);
    expect('claimId' in (await submitClaim(env, enrollment(A), 'telebirr', 'QAOPEN0001', undefined, `tg:${A}`))).toBe(true); // stays pending
    expect(await submitClaim(env, enrollment(A), 'telebirr', 'QAOPEN0002', undefined, `tg:${A}`)).toEqual({ error: 'claim_already_open' }); // a duplicate submission
    await telebirrSms('QAOPEN0003');
    expect(await submitClaim(env, enrollment(B), 'telebirr', 'QAOPEN0003', undefined, `tg:${B}`)).toMatchObject({ outcome: 'approved' }); // B is unaffected
    expect(enrollment(B).status).toBe('paid');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll(); // A's open attempt ends
    const reuse = await submitClaim(env, enrollment(A), 'telebirr', 'QAOPEN0003', undefined, `tg:${A}`); // B's allocated reference
    expect('claimId' in reuse && reuse.outcome).toBe('rejected');
    expect(q(`SELECT review_reason FROM payment_claims ORDER BY rowid DESC LIMIT 1`)).toEqual({ review_reason: 'credit_allocated' });
    expect(money()).toMatchObject({ alloc: 1, paid: 1 }); // nothing allocated twice
    expect(await submitClaim(env, { ...enrollment(A), status: 'expired' }, 'telebirr', 'QAOPEN0004', undefined, `tg:${A}`)).toEqual({ error: 'enrollment_expired' });
    expect(await submitClaim(env, enrollment(B), 'telebirr', 'QAOPEN0005', undefined, `tg:${B}`)).toEqual({ error: 'enrollment_paid' });
  });
  it('a demonstration reset neither restores a count nor erases history', async () => {
    const A = '7990920007';
    await register(A, 'direct');
    for (let i = 1; i <= 6; i++) expect('claimId' in (await attempt(A, 'telebirr', `QARESET00${i}`))).toBe(true);
    env = { ...env, DEMO_RESET_ON_START: 'true' };
    await command(env, A, '/start');
    await tap(env, A, 'English');
    await tap(env, A, 'Register Now');
    await tap(env, A, 'Bertemios');
    await tap(env, A, 'Complete Registration');
    expect('claimId' in (await attempt(A, 'telebirr', 'QARESET007'))).toBe(true);
    expect(n('payment_claims')).toBe(7);
  });
});

// MC-LIVE-CORRECTIONS-019 WO-01. The Telebirr screen prints amounts as "-3,000.00 (ETB)". Mistral's reply carried the amount in that form,
// the processor could not read it ("(ETB)"), so a result that was complete in every other way counted as INCOMPLETE and the local OCR was
// started to fill the gap. Its reading of the reference (here a typical O/0-style disagreement) then turned a good reference into a
// conflict, and the customer was asked to type it. Every engine is mocked; every value is fictional.
describe('MC-LIVE-CORRECTIONS-019: Telebirr screenshot amounts printed as "-3,000.00 (ETB)"', () => {
  const shot = (ref: string, over: Ann = {}, fee = '-1.20 (ETB)', principal = '-3,000.00 (ETB)', total = '-3,001.20 (ETB)') =>
    [
      tbAnn({ reference: ref, reference_visible_text: `Transaction Number: ${ref}`, principal_amount: principal, total_debit: total, service_fee: fee, currency: 'ETB', ...over }),
      ['telebirr', 'Transaction information', `Transaction Number: ${ref}`, 'Transaction Time: 15/12/2026 19:58:21', 'Paid to: SAMPLE MERCHANT (2519****8269)', `Transaction Amount: ${principal}`, `Service Fee: ${fee}`, `Total Paid Amount: ${total}`, 'Transaction Status: Completed'].join('\n'),
    ] as const;
  const disagreeing = (ref: string) => async () => ({ ok: true, fields: { provider: 'telebirr', reference: ref.replace('S7', '57'), amountMinor: 300000, reasons: [] } });
  const claimOf = (ref: string) => q<{ status: string; decided_by: string | null; entry_method: string | null }>(`SELECT status, decided_by, entry_method FROM payment_claims WHERE reference_norm = ?`, ref);
  it('the screenshot is submitted by itself and approved; the local engine is never needed, so it cannot contradict a good reading', async () => {
    await linkPhone();
    const u = '7990930001';
    await register(u);
    await telebirrSms('QAS7K2M9PL');
    await sendReceipt(u, 'telebirr');
    const local = vi.fn(disagreeing('QAS7K2M9PL'));
    expect(await readCustomerReceipts(...shot('QAS7K2M9PL'), local)).toBe(0);
    expect(local).not.toHaveBeenCalled(); // complete without it
    expect(claimOf('QAS7K2M9PL')).toEqual({ status: 'approved', decided_by: 'system', entry_method: 'receipt' }); // no typing
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    expect(q(`SELECT amount_minor FROM incoming_credits WHERE reference_norm = 'QAS7K2M9PL'`)).toEqual({ amount_minor: 300000 }); // the merchant's principal, not the debit
  });
  it('principal and total debit stay apart: the claim is for the fee, the receipt amounts are evidence', async () => {
    await linkPhone();
    const u = '7990930002';
    await register(u);
    await telebirrSms('QAS7K2M9PM');
    await sendReceipt(u, 'telebirr');
    await readCustomerReceipts(...shot('QAS7K2M9PM'));
    expect(q(`SELECT amount_minor, receipt_amount_minor FROM payment_claims`)).toEqual({ amount_minor: 300000, receipt_amount_minor: 300000 }); // not 300120
  });
  it('a genuinely uncertain or conflicting reading still asks for the reference; the typed reference then completes the payment', async () => {
    await linkPhone();
    const u = '7990930003';
    await register(u);
    await telebirrSms('QAS7K2M9PN');
    await sendReceipt(u, 'telebirr');
    await readCustomerReceipts(...shot('QAS7K2M9PN', { ambiguous_characters: ['reference: S or 5'] }));
    expect(n('payment_claims')).toBe(0);
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'reference_unreadable'));
    await command(env, u, 'QAS7K2M9PN');
    expect(claimOf('QAS7K2M9PN')).toMatchObject({ status: 'approved', decided_by: 'system' }); // typed after a receipt that could not be trusted: receipt_partial
  });
  it('a wrong reference on the screenshot, no merchant evidence, and a wrong principal still end without approval', async () => {
    await linkPhone();
    const [a, b] = ['7990930004', '7990930005'];
    await register(a);
    await register(b);
    await sendReceipt(a, 'telebirr');
    await readCustomerReceipts(...shot('QAWRONG001')); // no merchant evidence at all
    expect(claimOf('QAWRONG001')).toMatchObject({ status: 'pending' });
    await telebirrSms('QAREAL0001', '3,000.00'); // the merchant received a different reference
    expect(claimOf('QAWRONG001')).toMatchObject({ status: 'pending' });
    await telebirrSms('QAPRIN0001', '2,900.00'); // right reference, wrong principal
    await sendReceipt(b, 'telebirr');
    await readCustomerReceipts(...shot('QAPRIN0001'));
    expect(claimOf('QAPRIN0001').status).not.toBe('approved');
    expect(money()).toMatchObject({ alloc: 0, paid: 0 });
  });
});

// MC-LIVE-CORRECTIONS-019 WO-02: the whole Kmoney consequence of a link is the same in Amharic: commission, report after allocation, no change on replay.
describe('MC-LIVE-CORRECTIONS-019: an Amharic customer from a valid Kmoney link pays; commission and report only after allocation', () => {
  it('3,000 ETB, 500 ETB commission, one report after the allocation (none before); a later demonstration replay changes nothing', async () => {
    await boot({ EMAIL_MODE: 'mock', INFLUENCER_REPORT_ENABLED: 'true', INFLUENCER_REPORT_MODE: 'per_payment', EMAIL_TEST_RECIPIENT: 'demo-recipient@mail.test', INFLUENCER_1_EMAIL: 'kmoney@mail.test' });
    mockEmail.reset();
    await linkPhone();
    const u = '7990940001';
    await startIn(env, u, 'am', 'ref_CREATOR');
    await tap(env, u, BUTTONS.register.am);
    await tap(env, u, BUTTONS.complete.am);
    expect(q(`SELECT price_minor, pricing_basis, (affiliate_id IS NOT NULL) a FROM enrollments`)).toEqual({ price_minor: 300000, pricing_basis: 'influencer1_link', a: 1 });
    const e = q<{ id: string; status: string; price_minor: number }>(`SELECT id, status, price_minor FROM enrollments`);
    const claim = await submitClaim(env, e, 'telebirr', 'QAAMH00001', undefined, `tg:${u}`);
    expect('claimId' in claim).toBe(true);
    await processOutbox(env);
    expect(mockEmail.sent).toHaveLength(0); // nothing is reported for a claim that is not paid
    expect(n('commission_earnings')).toBe(0);
    await telebirrSms('QAAMH00001');
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'approved' });
    await processOutbox(env);
    expect(q(`SELECT commission_minor, company_share_minor, gross_minor FROM commission_earnings`)).toEqual({ commission_minor: 50000, company_share_minor: 250000, gross_minor: 300000 });
    expect(mockEmail.sent).toHaveLength(1);
    expect(mockEmail.sent[0]!.to).toBe('demo-recipient@mail.test');
    expect(inviteLinkFor(u)).toBeTruthy();
    // Demonstration replay, paid customer, in Amharic: every record stays.
    const before = { ...money(), outbox: n('outbox'), emails: mockEmail.sent.length, enrollment: q(`SELECT * FROM enrollments`), participant: q(`SELECT acquisition_source, attribution_method, attribution_affiliate_id FROM participants`) };
    env = { ...env, DEMO_RESET_ON_START: 'true' };
    for (const payload of ['/start', '/start ref_CREATOR']) {
      await command(env, u, payload);
      await tap(env, u, 'አማርኛ');
      await tap(env, u, BUTTONS.register.am);
      if (payload === '/start') await tap(env, u, 'Bertemios');
      await tap(env, u, BUTTONS.complete.am);
      await processOutbox(env);
    }
    expect({ ...money(), outbox: n('outbox'), emails: mockEmail.sent.length, enrollment: q(`SELECT * FROM enrollments`), participant: q(`SELECT acquisition_source, attribution_method, attribution_affiliate_id FROM participants`) }).toEqual(before);
  });
});

// MC-LIVE-CORRECTIONS-019B WO-01..03. Genuine screenshots c_7isipciu4xrt / c_9gn4n52d7b5n (cases A and B) were read as principal 3,006 ETB,
// total unknown, provider unknown, reference in conflict / uncertain. Reproduced with fictional screens: the model put the printed TOTAL in
// the principal (accepted because the page printed no separate principal line), the missing provider started a local re-reading that
// contradicted the reference, and the typed reference that followed was then rejected for the 3,006 "principal". Engines mocked.
describe('MC-LIVE-CORRECTIONS-019B: Telebirr principal versus total, provider and reference', () => {
  /** A fictional Telebirr screen: `brand` adds the visible word telebirr; `lines` are the amount lines as printed. */
  const screen = (ref: string, lines: string[], ann: Ann, brand = true) =>
    [
      tbAnn({ reference: ref, reference_visible_text: `Transaction Number: ${ref}`, currency: 'ETB', service_fee: null, total_debit: null, ...(brand ? {} : { provider: 'unknown', provider_evidence: null }), ...ann }),
      [...(brand ? ['telebirr'] : []), 'Transaction information', `Transaction Number: ${ref}`, 'Transaction Time: 16/12/2026 10:31:10', 'Paid to: SAMPLE MERCHANT (2519****8269)', ...lines, 'Transaction Status: Completed'].join('\n'),
    ] as const;
  const caseLines = ['Service Charge: -6.00 (ETB)', 'Total Paid Amount: -3,006.00 (ETB)'];
  const caseAnn = { principal_amount: '-3,006.00 (ETB)', principal_label: 'Total Paid Amount', service_fee: '-6.00 (ETB)' };
  /** The local engine as it behaved: another reading of the reference, and the total as the "amount". */
  const contradicting = (ref: string) => vi.fn(async () => ({ ok: true, fields: { reference: ref.replace('S', '5'), amountMinor: 300600, reasons: ['provider_unknown'] } }));
  const job = () => q<{ result: string }>(`SELECT result FROM receipt_jobs ORDER BY rowid DESC LIMIT 1`).result;
  const claim = (ref: string) => q<{ status: string; entry_method: string; review_reason: string | null }>(`SELECT status, entry_method, review_reason FROM payment_claims WHERE reference_norm = ? ORDER BY rowid DESC LIMIT 1`, ref);
  async function shot(u: string, ref: string, s2: readonly [Ann, string], local = contradicting(ref)) {
    await sendReceipt(u, 'telebirr');
    await readCustomerReceipts(s2[0], s2[1], local);
    await processOutbox(env);
    return local;
  }

  it('cases A/B: no branding, the printed total put in the principal -> now the total is the total, the principal unknown, no re-reading, approved by the merchant SMS', async () => {
    await linkPhone();
    const u = '7990960001';
    await register(u);
    await telebirrSms('QAS6CASE01');
    const local = await shot(u, 'QAS6CASE01', screen('QAS6CASE01', caseLines, caseAnn, false));
    expect(local).not.toHaveBeenCalled(); // only the provider was missing: no second reading of the reference
    const read = JSON.parse(job());
    expect(read).toMatchObject({ reference: 'QAS6CASE01', feeMinor: 600, totalMinor: 300600 });
    expect(read.amountMinor).toBeUndefined(); // 3,006 is never the principal; nothing is subtracted to make one
    expect(read.provider).toBeUndefined(); // the route chosen by the customer does not name the receipt's provider
    expect(claim('QAS6CASE01')).toMatchObject({ status: 'approved', entry_method: 'receipt' }); // total within the fee tolerance
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
  });

  it('the same screen when the model names the total "Amount": the page\'s own label makes it the total', async () => {
    await linkPhone();
    const u = '7990960002';
    await register(u);
    await telebirrSms('QAS6CASE02');
    await shot(u, 'QAS6CASE02', screen('QAS6CASE02', caseLines, { ...caseAnn, principal_label: 'Amount' }, false));
    expect(JSON.parse(job()).amountMinor).toBeUndefined();
    expect(claim('QAS6CASE02')).toMatchObject({ status: 'approved' });
  });

  it.each([
    ['principal 3,000, fee 6, total 3,006', ['Amount: -3,000.00 (ETB)', 'Service Charge: -6.00 (ETB)', 'Total Paid Amount: -3,006.00 (ETB)'], { principal_amount: '-3,000.00 (ETB)', service_fee: '-6.00 (ETB)', total_debit: '-3,006.00 (ETB)' }, { amountMinor: 300000, feeMinor: 600, totalMinor: 300600 }],
    ['no fee', ['Amount: 3,000.00 (ETB)', 'Total Paid Amount: 3,000.00 (ETB)'], { principal_amount: '3,000.00 (ETB)', total_debit: '3,000.00 (ETB)' }, { amountMinor: 300000, totalMinor: 300000 }],
    ['another fee (15.00)', ['Amount: -3,000.00 (ETB)', 'Service Charge: -15.00 (ETB)', 'Total Paid Amount: -3,015.00 (ETB)'], { principal_amount: '-3,000.00 (ETB)', service_fee: '-15.00 (ETB)', total_debit: '-3,015.00 (ETB)' }, { amountMinor: 300000, feeMinor: 1500, totalMinor: 301500 }],
    ['a balance printed beside them', ['Amount: 3,000.00 Birr', 'Service Charge: 6.00 Birr', 'Total Paid Amount: 3,006.00 Birr', 'Balance: 12,345.67 Birr'], { principal_amount: '3,000.00 Birr', service_fee: '6.00 Birr', total_debit: '3,006.00 Birr' }, { amountMinor: 300000, feeMinor: 600, totalMinor: 300600 }],
  ])('%s: each amount in its own field; the screenshot alone completes the claim', async (_n, lines, ann, want) => {
    await linkPhone();
    const u = '7990960003';
    const ref = 'QAS6FEES01';
    await register(u);
    await telebirrSms(ref);
    const local = await shot(u, ref, screen(ref, lines, ann));
    expect(local).not.toHaveBeenCalled();
    expect(JSON.parse(job())).toMatchObject({ provider: 'telebirr', reference: ref, ...want });
    expect(claim(ref)).toMatchObject({ status: 'approved', entry_method: 'receipt' });
  });

  it('a balance offered as the principal is never used', async () => {
    await linkPhone();
    const u = '7990960004';
    await register(u);
    await shot(u, 'QAS6BAL001', screen('QAS6BAL001', ['Amount: 3,000.00 Birr', 'Balance: 12,345.67 Birr'], { principal_amount: '12,345.67 Birr', principal_label: 'Balance' }));
    expect(JSON.parse(job()).amountMinor).toBeUndefined();
  });

  it('an explicitly labelled transfer amount that differs from the fee is not accepted: no approval, whatever the merchant received', async () => {
    await linkPhone();
    const u = '7990960005';
    await register(u);
    await telebirrSms('QAS6WRONG1');
    await shot(u, 'QAS6WRONG1', screen('QAS6WRONG1', ['Amount: 2,900.00 (ETB)'], { principal_amount: '2,900.00 (ETB)' }));
    expect(claim('QAS6WRONG1')).toMatchObject({ status: 'rejected' });
    expect(claim('QAS6WRONG1').review_reason).toContain('receipt_principal_mismatch');
    expect(money()).toMatchObject({ alloc: 0 });
  });

  it('provider: named -> telebirr; a CBE document sent on the telebirr route is a conflict (no claim); unclear branding is simply unknown', async () => {
    await linkPhone();
    const u = '7990960006';
    await register(u);
    const [ann, md] = screen('FT26SYN0001A', ['Amount: 3,000.00 ETB'], { provider: 'telebirr', provider_evidence: 'telebirr', principal_amount: '3,000.00 ETB' }, false);
    await shot(u, 'FT26SYN0001A', [ann, `Commercial Bank of Ethiopia\n${md}`]);
    expect(JSON.parse(job())).toMatchObject({ conflict: true });
    expect(n('payment_claims')).toBe(0);
    expect(lastReply(u)).toBe(t('en', 'reference_unreadable')); // the customer may type it; nothing is chosen for them
  });

  it('an uncertain reference, or no reference, still goes to the second reading; a different local reading is a conflict; manual entry remains', async () => {
    await linkPhone();
    const u = '7990960007';
    await register(u);
    await telebirrSms('QAS6UNSUR1');
    const local = await shot(u, 'QAS6UNSUR1', screen('QAS6UNSUR1', ['Amount: 3,000.00 (ETB)'], { principal_amount: '3,000.00 (ETB)', ambiguous_characters: ['reference: S or 5'] }));
    expect(local).toHaveBeenCalledTimes(1);
    expect(JSON.parse(job())).toMatchObject({ conflict: true });
    expect(JSON.parse(job()).amountMinor).toBeUndefined(); // two different figures: neither is chosen (amount_conflict)
    expect(n('payment_claims')).toBe(0);
    await command(env, u, 'QAS6UNSUR1');
    expect(claim('QAS6UNSUR1')).toMatchObject({ status: 'approved' });
  });

  it('no merchant evidence: the screenshot claim waits and ends at the deadline; the same SMS twice never pays twice', async () => {
    await linkPhone();
    const [a, b] = ['7990960008', '7990960009'];
    await register(a);
    await shot(a, 'QAS6NOEV01', screen('QAS6NOEV01', ['Amount: 3,000.00 (ETB)'], { principal_amount: '3,000.00 (ETB)' }));
    expect(claim('QAS6NOEV01')).toMatchObject({ status: 'pending' });
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    expect(claim('QAS6NOEV01')).toMatchObject({ status: 'rejected', review_reason: 'verification_timeout' });
    await telebirrSms('QAS6DUP001');
    await telebirrSms('QAS6DUP001');
    await register(b);
    await shot(b, 'QAS6DUP001', screen('QAS6DUP001', ['Amount: 3,000.00 (ETB)'], { principal_amount: '3,000.00 (ETB)' }));
    expect(q(`SELECT count(*) n FROM incoming_credits WHERE reference_norm = 'QAS6DUP001'`)).toEqual({ n: 1 });
    expect(money()).toMatchObject({ alloc: 1 });
  });
});

// MC-LIVE-CORRECTIONS-019B WO-04. A CBE outage that outlasts the customer's 60 seconds. The bank is MOCKED (no request leaves the test);
// every enrichment run is a new processor instance, as after a restart: the retry state lives in the Worker's database.
describe('MC-LIVE-CORRECTIONS-019B: CBE receipt service interruptions', () => {
  const pageDown = vi.fn(async (): Promise<Retrieved> => ({ ok: false, error: 'network' }));
  const run = (detail: () => Promise<unknown>) => createEnrichmentWorker({ api, reader: noReader, retrieve: pageDown, detail: detail as never }).runOnce();
  const mt = () => q<{ enrichment_status: string; attempts: number; last_error: string | null; next_attempt_at: string }>(`SELECT enrichment_status, attempts, last_error, next_attempt_at FROM merchant_transactions`);
  it('DNS/network failure; the claim times out; CBE recovers: one credit, the ended claim stays ended, the same payment completes on resubmission', async () => {
    const u = '7990970001';
    await register(u);
    await cbeMerchantSms();
    await typeReference(u, 'CBE', 'FT26SYN0001A'); // the customer has paid and typed the FT reference
    expect(await run(async () => ({ ok: false, error: 'network' }))).toBe('done'); // e.g. the receipt host did not resolve
    expect(mt()).toMatchObject({ enrichment_status: 'pending', attempts: 1, last_error: 'network' });
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    expect(q(`SELECT status, review_reason FROM payment_claims`)).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    // 033C changed this from "idle until 5 min": the first retry is due after 30 s, so it runs here; the next waits 5 minutes.
    expect(await run(async () => ({ ok: false, error: 'unavailable', status: 503 }))).toBe('done');
    expect(mt()).toMatchObject({ enrichment_status: 'pending', attempts: 2, last_error: 'network' }); // JSON 503, then the page host down too: still transient
    expect(await run(async () => ({ ok: false, error: 'unavailable', status: 503 }))).toBe('idle'); // not before the backoff
    clock.now = () => T0 + 35 * 60_000;
    expect(await run(async () => ({ ok: true, data: transactionDetail() }))).toBe('done'); // service back
    expect(mt()).toMatchObject({ enrichment_status: 'enriched', attempts: 3 });
    expect(q(`SELECT count(*) n, min(status) s FROM incoming_credits WHERE reference_norm = 'FT26SYN0001A'`)).toEqual({ n: 1, s: 'available' });
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'rejected' }); // a terminal claim is never reopened or allocated
    expect(money()).toMatchObject({ alloc: 0 });
    await typeReference(u, 'CBE', 'FT26SYN0001A'); // no second payment: the same reference again
    expect(q(`SELECT status FROM payment_claims ORDER BY rowid DESC LIMIT 1`)).toEqual({ status: 'approved' });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(await run(async () => ({ ok: true, data: transactionDetail() }))).toBe('idle'); // nothing left to read
    expect(money()).toMatchObject({ credits: 1, alloc: 1, paid: 1 });
  });
  it('429 is retried with the same backoff; 401 and 403 end at once, no retry and no other route (never circumvented)', async () => {
    await cbeMerchantSms();
    await run(async () => ({ ok: false, error: 'unavailable', status: 429 }));
    expect(mt()).toMatchObject({ enrichment_status: 'pending', attempts: 1, next_attempt_at: new Date(T0 + 30_000).toISOString() }); // 033C: 30 s first retry
    for (const status of [401, 403]) {
      ({ env, db } = makeEnv({ ...STAGING }));
      phone = await pairDevice(env);
      await cbeMerchantSms();
      pageDown.mockClear();
      const detail = vi.fn(async () => ({ ok: false, error: 'http_error', status }));
      await run(detail);
      expect(mt()).toMatchObject({ enrichment_status: 'failed', attempts: 1, last_error: 'http_error' });
      expect(pageDown).not.toHaveBeenCalled();
      clock.now = () => T0 + 3 * 86400_000;
      expect(await run(detail)).toBe('idle');
      expect(detail).toHaveBeenCalledTimes(1);
      clock.now = () => T0;
    }
  });
  it('a contradiction is not a temporary failure: no retry, no credit', async () => {
    await cbeMerchantSms();
    await run(async () => ({ ok: true, data: transactionDetail({ amountCredited: '2900.00', amountCreditedWithCurrency: 'ETB2900.00', debitAmount: '2900.00' }) }));
    expect(mt().enrichment_status).not.toBe('pending'); // decided, not waiting for a retry
    expect(n('incoming_credits')).toBe(0);
    clock.now = () => T0 + 86400_000;
    expect(await run(async () => ({ ok: true, data: transactionDetail() }))).toBe('idle');
  });
  it('the SMS retention ends the retries: after the purge the link is gone (sms_unavailable), nothing is credited', async () => {
    await cbeMerchantSms();
    await run(async () => ({ ok: false, error: 'network' }));
    clock.now = () => T0 + 31 * 86400_000; // 024: fixed 30-day raw SMS retention
    await runScheduled(env, '*/5 * * * *');
    expect(await run(async () => ({ ok: true, data: transactionDetail() }))).toBe('idle');
    expect(mt()).toMatchObject({ enrichment_status: 'failed', last_error: 'sms_unavailable' });
    expect(n('incoming_credits')).toBe(0);
  });
});

// MC-LIVE-CORRECTIONS-019C WO-01/02/06. ONE 120-second deadline per attempt (ATTEMPT_DEADLINE_MS, D-121), counted from acceptance and never
// restarted. A fake clock moves time; nothing waits. The bank and Mistral are mocked.
describe('MC-LIVE-CORRECTIONS-019C: the 120-second verification deadline and the two approved messages', () => {
  const D = ATTEMPT_DEADLINE_MS;
  const claimBy = (ref: string) => q<{ status: string; review_reason: string | null }>(`SELECT status, review_reason FROM payment_claims WHERE reference_norm = ? ORDER BY rowid DESC LIMIT 1`, ref);
  const told = (u: string, text: string) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u && c.params.text === text).length;
  const at = (ms: number) => {
    clock.now = () => T0 + ms;
  };
  it('the constant is 120 s; the lease, the job and the claim are all counted from the same start', () => {
    expect(D).toBe(120_000);
  });

  it('verified at once is approved at once (no waiting out the deadline); evidence 60-120 s later still approves; at 119 s nothing is rejected; just after 120 s it is', async () => {
    await linkPhone();
    const [a, b, c] = ['7990980001', '7990980002', '7990980003'];
    for (const u of [a, b, c]) await register(u);
    await telebirrSms('QADL000001');
    at(0);
    await typeReference(a, 'telebirr', 'QADL000001');
    expect(claimBy('QADL000001').status).toBe('approved'); // evidence already there: immediately
    at(0);
    await typeReference(b, 'telebirr', 'QADL000002'); // no evidence yet
    expect(claimBy('QADL000002').status).toBe('pending');
    at(D - 1_000);
    await runScheduled(env, '* * * * *');
    expect(claimBy('QADL000002').status).toBe('pending'); // 119 s: still open
    at(D);
    await runScheduled(env, '* * * * *');
    expect(claimBy('QADL000002').status).toBe('pending'); // the boundary itself belongs to the attempt
    at(90_000);
    await telebirrSms('QADL000002'); // evidence 90 s in: between 60 and 120
    expect(claimBy('QADL000002').status).toBe('approved');
    at(0);
    await typeReference(c, 'telebirr', 'QADL000003');
    at(D + 1_000);
    await runScheduled(env, '* * * * *');
    expect(claimBy('QADL000003')).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    await telebirrSms('QADL000003'); // evidence after the expiry: a credit, never an allocation to the expired claim
    expect(claimBy('QADL000003').status).toBe('rejected');
    expect(q(`SELECT count(*) n FROM allocations WHERE claim_id = (SELECT id FROM payment_claims WHERE reference_norm = 'QADL000003')`)).toEqual({ n: 0 });
    expect(q(`SELECT status FROM incoming_credits WHERE reference_norm = 'QADL000003'`)).toEqual({ status: 'available' });
  });

  it('reading and evidence share ONE deadline: a screenshot read at 50 s with evidence at 100 s is approved; evidence at 125 s after the receipt is not; Check Status moves nothing', async () => {
    await linkPhone();
    const [a, b] = ['7990980004', '7990980005'];
    await register(a);
    await register(b);
    at(0);
    await sendReceipt(a, 'telebirr'); // the job is queued at 0 s
    at(50_000);
    await readCustomerReceipts(...tb('QADL000004')); // read 50 s in; the claim inherits the job's start, not its own
    expect(claimBy('QADL000004').status).toBe('pending');
    at(100_000);
    await command(env, a, '/status'); // looking restarts nothing
    expect(lastReply(a)).toBe(t('en', 'status_awaiting_credit'));
    await telebirrSms('QADL000004'); // 100 s after the receipt (50 s after the claim): inside the one deadline
    expect(claimBy('QADL000004').status).toBe('approved');
    const base = 200_000; // a second customer, later in the same test
    at(base);
    await sendReceipt(b, 'telebirr');
    at(base + 55_000);
    await readCustomerReceipts(...tb('QADL000005'));
    expect(claimBy('QADL000005').status).toBe('pending');
    at(base + D + 5_000); // 65 s after the claim, 125 s after the receipt: expired although the claim itself is young
    await command(env, b, '/status');
    await runScheduled(env, '* * * * *');
    expect(claimBy('QADL000005')).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    await telebirrSms('QADL000005');
    expect(claimBy('QADL000005').status).toBe('rejected');
  });

  it('a processor lease taken late ends at the same deadline, and a job retried or re-leased never gets a fresh 120 s', async () => {
    await linkPhone();
    const u = '7990980006';
    await register(u);
    at(0);
    await sendReceipt(u, 'telebirr'); // leased once, at 0 s, then the processor "dies"
    at(100_000);
    const again = await poll(); // re-leased by a restarted processor 100 s in: only what is left
    expect((again.json as { leaseMs: number }).leaseMs).toBe(D - 100_000);
    at(D + 1_000);
    expect((await poll()).status).toBe(204); // nothing is handed out after the deadline
    await runScheduled(env, '* * * * *');
    expect(q(`SELECT status, error FROM receipt_jobs`)).toEqual({ status: 'failed', error: 'timeout' });
  });

  it('Message A when a receipt or a typed reference is accepted; Message B once at the deadline (EN and AM); never after an allocation; /start and Status do not repeat it', async () => {
    await linkPhone();
    // English: receipt, then typed reference.
    const e = '7990980007';
    await register(e);
    at(0);
    await sendReceipt(e, 'telebirr');
    expect(lastReply(e)).toBe(t('en', 'receipt_received')); // the short file acknowledgement
    expect(lastReply(e)).not.toBe(A.en);
    await readCustomerReceipts(...tb('QADL000007')); // claim pending (no evidence)
    await processOutbox(env);
    expect(lastReply(e)).toBe(A.en); // Message A when the receipt has been read and verification is under way, once
    expect(told(e, A.en)).toBe(1);
    at(D + 1_000);
    await runScheduled(env, '* * * * *');
    await processOutbox(env);
    expect(lastReply(e)).toBe(B.en);
    expect(told(e, B.en)).toBe(1);
    expect(labelsOf(e)).toEqual([BUTTONS.receipt_again.en, BUTTONS.support.en]);
    await command(env, e, '/start');
    await command(env, e, '/status');
    await processOutbox(env);
    await runScheduled(env, '* * * * *');
    await processOutbox(env);
    expect(told(e, B.en)).toBe(1); // told once, when it ended (016A)
    // Amharic: typed reference.
    const am = '7990980008';
    await startIn(env, am, 'am');
    await tap(env, am, BUTTONS.register.am);
    await tap(env, am, 'M_S Trading');
    await tap(env, am, BUTTONS.complete.am);
    await poll();
    at(200_000);
    await tap(env, am, BUTTONS.receipt.am);
    await tap(env, am, 'telebirr');
    await command(env, am, 'QADL000008');
    expect(lastReply(am)).toBe(A.am);
    at(200_000 + D + 1_000);
    await runScheduled(env, '* * * * *');
    await processOutbox(env);
    expect(lastReply(am)).toBe(B.am);
    expect(told(am, B.am)).toBe(1);
    // No timeout message after a successful allocation.
    const ok = '7990980009';
    await register(ok);
    await telebirrSms('QADL000009');
    await typeReference(ok, 'telebirr', 'QADL000009');
    await processOutbox(env);
    at(2 * D);
    await runScheduled(env, '* * * * *');
    await processOutbox(env);
    expect(told(ok, B.en)).toBe(0);
    expect(claimBy('QADL000009').status).toBe('approved');
  });

  it('definite rejections keep their own messages: a used reference and a wrong principal are not "delayed"', async () => {
    await linkPhone();
    const [a, b] = ['7990980010', '7990980011'];
    await register(a);
    await register(b);
    await telebirrSms('QADL000010');
    await typeReference(a, 'telebirr', 'QADL000010');
    await processOutbox(env);
    await typeReference(b, 'telebirr', 'QADL000010'); // someone else's paid reference
    await processOutbox(env);
    expect(lastReply(b)).toBe(t('en', 'payment_used'));
    expect(told(b, B.en)).toBe(0);
    at(5_000);
    await telebirrSms('QADL000011', '2,900.00');
    await typeReference(b, 'telebirr', 'QADL000011');
    await processOutbox(env);
    expect(lastReply(b)).toBe(t('en', 'amount_discrepancy'));
    expect(told(b, B.en)).toBe(0);
  });

  it('the approved wording is exact, in both languages: bold through Telegram HTML, no literal Markdown, no Message 1', () => {
    expect(A.en).toBe('⏳ <b>Verifying Your Payment</b>\n\nWe are currently verifying your transaction. This may take up to 2 minutes.\n\nPlease wait while we complete the verification. You do not need to submit another receipt or make another payment.');
    expect(B.en).toBe('⚠️ <b>Payment Verification Delayed</b>\n\nWe could not complete your payment verification within 2 minutes.\n\nIf you have already transferred the money, please do not make another payment.\n\nTry submitting your existing transaction reference again later or contact our support team for assistance.');
    expect(A.am).toBe('⏳ <b>ክፍያዎ በመረጋገጥ ላይ ነው</b>\n\nግብይትዎን በአሁኑ ጊዜ እያረጋገጥን ነው። ይህ እስከ 2 ደቂቃ ድረስ ሊወስድ ይችላል።\n\nማረጋገጫውን እስክንጨርስ እባክዎ ይጠብቁ። ሌላ ደረሰኝ ማስገባት ወይም ሌላ ክፍያ መፈጸም አያስፈልግዎትም።');
    expect(B.am).toBe('⚠️ <b>የክፍያ ማረጋገጫ ዘግይቷል</b>\n\nየክፍያዎን ማረጋገጫ በ2 ደቂቃ ውስጥ ማጠናቀቅ አልቻልንም።\n\nገንዘቡን አስቀድመው አስተላልፈው ከሆነ፣ እባክዎ ሌላ ክፍያ አይፈጽሙ።\n\nያለዎትን የግብይት ማጣቀሻ (Transaction Reference) በኋላ ላይ እንደገና ለማስገባት ይሞክሩ ወይም ለእርዳታ የድጋፍ ቡድናችንን ያነጋግሩ።');
    for (const m of [A.en, A.am, B.en, B.am]) expect(m).not.toMatch(/\*\*|__|#/);
    expect(t('en', 'verification_timeout')).toBe(B.en);
    expect(t('am', 'claim_received')).toBe(A.am);
    expect(t('en', 'receipt_received')).toBe('✔️ Receipt received. We are checking your payment details.'); // the file acknowledgement is unchanged
    // The rejected pre-payment warning ("Message 1") is not anywhere in the catalogue or on the payment screens.
    expect(JSON.stringify(MESSAGES)).not.toMatch(/before you (pay|make a payment)|transfer.*2 minutes|ከመክፈልዎ በፊት/i);
  });
});
const A = { en: t('en', 'claim_received'), am: t('am', 'claim_received') };
const B = { en: t('en', 'verification_timeout'), am: t('am', 'verification_timeout') };

// MC-CBE-JSON-INTEGRATION-016. The official transaction-detail JSON (mocked: no CBE service is contacted) through the unchanged
// Worker enrichment, cross-validation, credit and automatic matching.
describe('MC-CBE-JSON-INTEGRATION-016: CBE transaction-detail JSON through the existing pipeline', () => {
  const pageNotUsed = vi.fn(async (): Promise<Retrieved> => {
    throw new Error('the receipt page must not be fetched when the JSON answers');
  });
  const readJson = (o: Record<string, unknown> = {}) => createEnrichmentWorker({ api, reader: noReader, retrieve: pageNotUsed, detail: async () => ({ ok: true, data: transactionDetail(o) }) }).runOnce();
  it('valid JSON -> corroborated merchant transaction -> credit -> typed FT approved automatically -> invitation -> admission; no OCR, no page, no administrator', async () => {
    const u = '7990800001';
    await register(u);
    await cbeMerchantSms();
    expect(await readJson()).toBe('done');
    expect(pageNotUsed).not.toHaveBeenCalled();
    expect(q(`SELECT enrichment_status, verification_status, extraction_source, reference_norm FROM merchant_transactions`)).toEqual({ enrichment_status: 'enriched', verification_status: 'corroborated', extraction_source: 'json:deterministic', reference_norm: 'FT26SYN0001A' });
    expect(q(`SELECT amount_minor, account_ref, template_id, status FROM incoming_credits`)).toEqual({ amount_minor: 300000, account_ref: '2065', template_id: 'cbe-receipt-v1', status: 'available' });
    await typeReference(u, 'CBE', 'FT26SYN0001A');
    expect(q(`SELECT status, decided_by FROM payment_claims`)).toEqual({ status: 'approved', decided_by: 'system' });
    await processOutbox(env);
    const link = inviteLinkFor(u);
    await joinRequest(env, u, link);
    expect(n('joins')).toBe(1);
    expect(money()).toMatchObject({ credits: 1, alloc: 1, ent: 1, paid: 1 });
    noAdminStep();
  });
  it.each([
    ['wrong receiving account', { creditAccountNo: '1********9999' }],
    ['principal differs from the SMS', { amountCredited: '2900.00', amountCreditedWithCurrency: 'ETB2900.00', debitAmount: '2900.00', amountDebited: '2901.20', amountDebitedWithCurrency: 'ETB2901.20' }],
    ['non-ETB credit', { creditCurrency: 'USD' }],
    ['failed status', { status: 'FAILED' }],
    ['reversed status', { status: 'REVERSED' }],
    ['missing reference', { id: undefined }],
    ['receipt number instead of an FT reference', { id: 'RC26SYN00042' }],
    ['contradicting amount fields', { amountCreditedWithCurrency: 'ETB3100.00' }],
    ['missing principal', { amountCredited: undefined, amountCreditedWithCurrency: undefined }],
  ])('%s: no credit, so the customer is never approved', async (_name, o) => {
    const u = '7990800002';
    await register(u);
    await cbeMerchantSms();
    expect(await readJson(o)).toBe('done');
    expect(q<{ v: string }>(`SELECT verification_status v FROM merchant_transactions`).v).not.toBe('corroborated');
    expect(money().credits).toBe(0);
    await typeReference(u, 'CBE', 'FT26SYN0001A');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await runScheduled(env, '* * * * *');
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'rejected' });
    expect(money()).toMatchObject({ alloc: 0, paid: 0 });
  });
  it('the same FT reference behind two different SMS links never pays twice', async () => {
    const [a, b] = ['7990800003', '7990800004'];
    for (const u of [a, b]) await register(u);
    await cbeMerchantSms();
    expect(await readJson()).toBe('done');
    await cbeMerchantSms({ token: 'v2-SYNTHETICTOKEN0002' });
    expect(await readJson()).toBe('done');
    expect(n(`incoming_credits WHERE reference_norm = 'FT26SYN0001A'`)).toBeLessThanOrEqual(1);
    await typeReference(a, 'CBE', 'FT26SYN0001A');
    await typeReference(b, 'CBE', 'FT26SYN0001A');
    expect(n('allocations')).toBeLessThanOrEqual(1);
    expect(n(`payment_claims WHERE status = 'approved'`)).toBeLessThanOrEqual(1);
  });
});

// MC-LIVE-CORRECTIONS-020 WO-02. The genuine telebirr screen (unlabelled headline "-3,006.00 (ETB)", "Service Fee: -6.00 ETB", graphical
// branding) through the real path: bot -> Worker job -> processor poller -> Mistral-first router (provider reply mocked) -> claim -> match
// against the merchant phone's SMS. FICTIONAL values; the reply is the one that reproduces the live job rj_dk8... field for field.
describe('MC-LIVE-CORRECTIONS-020: genuine telebirr layout, end to end', () => {
  const genuine = (ref = 'QAH3D5K7M2') => [headlineAnn({ reference: ref, reference_visible_text: `Transaction Number: ${ref}` }), screen({ ref })] as const;
  const claim = () => q<{ status: string; review_reason: string | null; entry_method: string | null; receipt_amount_minor: number | null }>(`SELECT status, review_reason, entry_method, receipt_amount_minor FROM payment_claims ORDER BY rowid DESC LIMIT 1`);
  it('screenshot only: the reference is read, total 3,006 - fee 6 = principal 3,000 (020B), the merchant credit decides: approved, invited, nothing typed', async () => {
    await linkPhone();
    const u = '7991020001';
    await register(u);
    await telebirrSms('QAH3D5K7M2');
    await sendReceipt(u, 'telebirr');
    expect(await readCustomerReceipts(...genuine())).toBe(0);
    expect(JSON.parse(q<{ result: string }>(`SELECT result FROM receipt_jobs`).result)).toMatchObject({ amountMinor: 300000, totalMinor: 300600, feeMinor: 600 });
    expect(claim()).toEqual({ status: 'approved', review_reason: null, entry_method: 'receipt', receipt_amount_minor: 300000 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(mockTelegram.calls.some((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u && c.params.text === t('en', 'reference_unreadable'))).toBe(false); // never asked to type it
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1, paid: 1 });
    noAdminStep();
  });
  it('an extra itemised charge leaves the principal withheld (020B), and the claim is still approved on the merchant credit, not blocked', async () => {
    await linkPhone();
    const u = '7991020007';
    await register(u);
    await telebirrSms('QAH3D5K7M7');
    await sendReceipt(u, 'telebirr');
    expect(await readCustomerReceipts(headlineAnn({ reference: 'QAH3D5K7M7', reference_visible_text: 'Transaction Number: QAH3D5K7M7', vat: '-0.90 ETB' }), screen({ ref: 'QAH3D5K7M7', extra: ['VAT: -0.90 ETB'] }))).toBe(0);
    expect(claim()).toEqual({ status: 'approved', review_reason: null, entry_method: 'receipt', receipt_amount_minor: null });
  });
  it('no merchant evidence yet: the claim waits, then ends as delayed (Message B); nothing is allocated', async () => {
    await linkPhone();
    const u = '7991020002';
    await register(u);
    await sendReceipt(u, 'telebirr');
    expect(await readCustomerReceipts(...genuine('QAH3D5K7M3'))).toBe(0);
    expect(claim()).toMatchObject({ status: 'pending' });
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll();
    await processOutbox(env);
    expect(claim()).toMatchObject({ status: 'rejected', review_reason: 'verification_timeout' });
    expect(money()).toMatchObject({ alloc: 0, paid: 0 });
  });
  it('a merchant credit of the wrong principal (3,006.00 received) never matches the 3,000.00 enrollment', async () => {
    await linkPhone();
    const u = '7991020003';
    await register(u);
    await telebirrSms('QAH3D5K7M4', '3,006.00');
    await sendReceipt(u, 'telebirr');
    expect(await readCustomerReceipts(...genuine('QAH3D5K7M4'))).toBe(0);
    expect(claim().status).not.toBe('approved');
    expect(money()).toMatchObject({ alloc: 0, paid: 0 });
  });
  it('a reference already allocated to another customer is refused; duplicate allocation is impossible', async () => {
    await linkPhone();
    const [A, B] = ['7991020004', '7991020005'];
    await register(A);
    await register(B);
    await telebirrSms('QAH3D5K7M5');
    await typeReference(A, 'telebirr', 'QAH3D5K7M5');
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
    await sendReceipt(B, 'telebirr');
    expect(await readCustomerReceipts(...genuine('QAH3D5K7M5'))).toBe(0);
    expect(claim()).toMatchObject({ status: 'rejected', review_reason: 'credit_allocated' });
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
  });
  it('an uncertain reference on the same layout still asks the customer to type it (manual fallback kept), and the typed one is approved', async () => {
    await linkPhone();
    const u = '7991020006';
    await register(u);
    await telebirrSms('QAH3D5K7M6');
    await sendReceipt(u, 'telebirr');
    const [ann, md] = genuine('QAH3D5K7M6');
    expect(await readCustomerReceipts({ ...ann, ambiguous_characters: ['reference: M'] }, md)).toBe(0);
    await processOutbox(env);
    expect(n('payment_claims')).toBe(0);
    expect(lastReply(u)).toBe(t('en', 'reference_unreadable'));
    await command(env, u, 'QAH3D5K7M6');
    expect(claim()).toMatchObject({ status: 'approved' });
  });
});

// MC-LIVE-CORRECTIONS-020 WO-04. The processor's enrichment log line: CBE's own HTTP status per route, the outcome, whether the Worker
// retries it, and the Worker's answer to the result post, kept apart; never the link, token, reference, account or amount.
describe('MC-LIVE-CORRECTIONS-020: sanitized CBE enrichment diagnostics, end to end', () => {
  const logged: string[] = [];
  const run = (detail: () => Promise<unknown>, retrieve: () => Promise<Retrieved> = async () => ({ ok: false, error: 'http_error', status: 404 } as Retrieved)) =>
    createEnrichmentWorker({ api, reader: noReader, retrieve, detail: detail as never, log: (m) => logged.push(m) }).runOnce();
  const leaks = (line: string) => [/SYNTHETICTOKEN/i, /https?:/i, /mbreciept|cbe\.com\.et/i, /FT26/i, /2065/, /3,?000/, /QA (?:Payer|Recipient)/i].filter((r) => r.test(line));
  beforeEach(() => void (logged.length = 0));
  it('403 from the JSON route: logged with its status, final (retryable=false), the page is not tried, the Worker post is reported separately', async () => {
    await cbeMerchantSms();
    expect(await run(async () => ({ ok: false, error: 'http_error', status: 403 }))).toBe('done');
    expect(logged.at(-1)).toMatch(/^CBE enrichment mt_\w{3}\.\.\. route=json cbe_http_status=403 error=http_error ms=\d+ \| outcome=http_error retryable=false \(worker_post_http_status=200\)$/);
    expect(q(`SELECT enrichment_status, last_error, attempts FROM merchant_transactions`)).toEqual({ enrichment_status: 'failed', last_error: 'http_error', attempts: 1 });
    expect(leaks(logged.join('\n'))).toEqual([]);
  });
  it('JSON 404 then the page 404: both routes with their own status, final', async () => {
    await cbeMerchantSms();
    await run(async () => ({ ok: false, error: 'http_error', status: 404 }));
    expect(logged.at(-1)).toMatch(/route=json cbe_http_status=404 error=http_error ms=\d+ \| route=page cbe_http_status=404 error=http_error ms=\d+ \| outcome=http_error retryable=false/);
  });
  it('503 is retried (retryable=true) and the merchant transaction stays pending; a success logs the route and creates exactly one credit', async () => {
    await cbeMerchantSms();
    await run(async () => ({ ok: false, error: 'unavailable', status: 503 }), async () => ({ ok: false, error: 'unavailable', status: 503 }));
    expect(logged.at(-1)).toMatch(/route=json cbe_http_status=503 error=unavailable .* route=page cbe_http_status=503 error=unavailable .* outcome=unavailable retryable=true/);
    expect(q(`SELECT enrichment_status FROM merchant_transactions`)).toEqual({ enrichment_status: 'pending' });
    db.raw.prepare(`UPDATE merchant_transactions SET next_attempt_at = ?`).run(new Date(clock.now() - 1).toISOString());
    expect(await run(async () => ({ ok: true, data: transactionDetail() }))).toBe('done');
    expect(logged.at(-1)).toMatch(/route=json cbe_http_status=200 error=none ms=\d+ \| outcome=ok source=json route=deterministic fields=\d+ \(worker_post_http_status=200\)$/);
    expect(n(`incoming_credits WHERE provider = 'cbe'`)).toBe(1);
    expect(leaks(logged.join('\n'))).toEqual([]);
  });
});

// MC-LIVE-CORRECTIONS-020B (report §10): the 72-hour window starts at the enrollment's creation (registration). A demonstration re-registration
// (DEMO_RESET_ON_START, 018B) re-creates that time, so a payment made before it falls outside the window. This pins the existing behaviour
// the retest procedure must avoid; the policy itself is unchanged. Fictional values.
describe('MC-LIVE-CORRECTIONS-020B: retesting an earlier payment', () => {
  it('straight to Submit Receipt (no re-registration): approved; after a demonstration re-registration 2 hours later: outside_payment_window', async () => {
    await boot({ DEMO_RESET_ON_START: 'true' });
    await linkPhone();
    const [A, B] = ['7991030001', '7991030002'];
    await register(A);
    await register(B);
    await telebirrSms('QARETEST01');
    await telebirrSms('QARETEST02');
    clock.now = () => T0 + 2 * 3600_000;
    await command(env, A, '/status'); // A goes back to the menu without registering again
    await typeReference(A, 'telebirr', 'QARETEST01');
    expect(q(`SELECT status FROM payment_claims WHERE reference_norm = 'QARETEST01'`)).toEqual({ status: 'approved' });
    await command(env, B, '/start'); // B replays the registration: the enrollment's time is now, after the payment
    await tap(env, B, 'English');
    await tap(env, B, 'Register Now');
    await tap(env, B, 'Bertemios'); // the same 3,000 price
    await tap(env, B, 'Complete Registration');
    await typeReference(B, 'telebirr', 'QARETEST02');
    expect(q(`SELECT status, review_reason FROM payment_claims WHERE reference_norm = 'QARETEST02'`)).toEqual({ status: 'rejected', review_reason: 'outside_payment_window' });
    expect(q(`SELECT status FROM incoming_credits WHERE reference_norm = 'QARETEST02'`)).toEqual({ status: 'available' }); // the credit is untouched
  });
});

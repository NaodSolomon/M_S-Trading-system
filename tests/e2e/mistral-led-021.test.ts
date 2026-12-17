// MC-LIVE-CORRECTIONS-021 (D-126) end to end: the Mistral-led architecture with the staging Worker's configuration plus
// MERCHANT_SMS_EXTRACTION=mistral. Merchant SMS enter only through the phone's signed /device/events route, are read by the processor's
// own SMS worker (Mistral text model MOCKED at fetch), CBE official evidence only through the JSON-only enrichment worker (bank MOCKED;
// the page retrieval is a spy that must never be called), customer receipts only through the bot and the processor's Mistral-only
// router (Mistral OCR MOCKED at fetch; the local engine is a spy that must never be called). FICTIONAL evidence, in-memory database,
// mock Telegram, synthetic device key. Nothing live, nothing billed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { ATTEMPT_DEADLINE_MS, clock, type Env } from '../../apps/worker/src/core.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { SMS_EXTRACTION_MAX_ATTEMPTS } from '../../apps/worker/src/merchant/sms-extraction.ts';
import { runOutbox } from '../../apps/worker/src/jobs/outbox.ts';
import { createPoller } from '../../services/receipt-processor/poller.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { CONTRACTS, createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
// @ts-expect-error untyped .mjs
import { createMistralText, createSmsWorker } from '../../services/receipt-processor/sms-extraction.mjs';
// @ts-expect-error untyped .mjs
import { memoryBudget } from '../../services/receipt-processor/state.mjs';
import { createEnrichmentWorker, type Reader } from '../../services/receipt-processor/cbe-receipt.mjs';
import { ADMIN, call, command, inviteLinkFor, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { cbeSms, receiptLink, transactionDetail } from '../fixtures/cbe-enrichment.ts';
import { CBE_MD, screen, TB_MD, v2Cbe, v2Headline, v2Tb } from '../fixtures/receipt-v2.ts';
import type { Ann } from '../fixtures/mistral-012.ts';
import { cbePdfPages, fictionalPdf, tbInvoicePages, v2CbePdf, v2TbInvoice } from '../fixtures/pdf-037.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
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
  MERCHANT_SMS_EXTRACTION: 'mistral',
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const money = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
async function boot(over: Partial<Env> = {}) {
  ({ env, db } = makeEnv({ ...STAGING, ...over }));
  phone = await pairDevice(env);
  smsModel.mockClear();
  ocrLocal.read.mockClear();
  pageRetrieve.mockClear();
}

// ---- Mistral, mocked at fetch: what the models "read" is set per test (they never see prices, credits or claims) ----------
let smsAnswer: (text: string) => Ann | Response;
const smsModel = vi.fn(async (_u: unknown, init: RequestInit) => {
  const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
  const a = smsAnswer(body.messages[1]!.content);
  return a instanceof Response ? a : new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(a) } }], usage: { prompt_tokens: 600, completion_tokens: 120 } }), { status: 200 });
});
const ocrLocal = { read: vi.fn(async () => ({ ok: true, fields: { reference: 'QAWRONG001' } })), close: async () => {} };
const pageRetrieve = vi.fn(async () => ({ ok: false as const, error: 'network' as const }));
const SMS_BASE = { schema_version: 'merchant-sms-v1', is_payment_notification: true, transaction_status: null, transaction_date_time: '11/12/2026 11:59:30', uncertain_fields: [], contradictions: [], embedded_instructions_detected: false };
const tbSmsAnn = (ref: string, over: Ann = {}): Ann => ({ ...SMS_BASE, provider: 'telebirr', direction: 'incoming', reference: ref, amount: '3,000.00', currency: 'ETB', receiving_account_suffix: null, official_receipt_url: null, ...over });
const cbeSmsAnn = (token = 'v2-SYNTHETICTOKEN0001', over: Ann = {}): Ann => ({ ...SMS_BASE, provider: 'cbe', direction: 'incoming', reference: null, amount: '3,000.00', currency: 'ETB', receiving_account_suffix: '2065', official_receipt_url: receiptLink(token), ...over });

// ---- the processor (its own modules against the in-process Worker) ---------------------------------------------------
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...AUTH, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const smsLog: string[] = [];
const extractSms = () =>
  createSmsWorker({ api, log: (l: string) => smsLog.push(l), extractor: createMistralText({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', budget: memoryBudget({ maxRequests: 100, maxSpendUsd: 1, pricePer1000Pages: 0.2 }), fetchImpl: smsModel, now: () => clock.now() }) }).runOnce();
const noReader: Reader = { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} };
/** JSON-only enrichment (the processor's Mistral-led mode): the transaction detail is mocked; the page retrieval must never run. */
const readOfficialJson = (detail: () => Promise<unknown> = async () => ({ ok: true, data: transactionDetail() })) =>
  createEnrichmentWorker({ api, reader: noReader, retrieve: pageRetrieve as never, detail: detail as never, pageFallback: false }).runOnce();
function readCustomerReceipts(ann: Ann, md: string) {
  const now = () => clock.now();
  const managed = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', now, sleep: async () => {}, contract: CONTRACTS.mistral, fetchImpl: vi.fn(async () => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(ann) }), { status: 200 })) });
  const reader = createRoutedReader({ local: ocrLocal, managed, fallback: 'none', mode: 'mistral', now });
  return createPoller({ api, reader, now, sleep: async () => {}, once: true }).run();
}
const poll = () => call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);

// ---- the merchant phone ------------------------------------------------------------------------------------------------
let seq = 0;
const tbBody = (ref: string, amount = '3,000.00') =>
  `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom`;
const sms = (sender: string, body: string, device = phone, eventId = `sms-021-${++seq}`) => sendEvents(env, device, [{ eventId, type: 'sms_raw', sender, parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(), body }]);
const candidate = () => q<{ id: string; parse_status: string; review_reason: string | null; extraction_status: string | null; extraction_attempts: number; reference_norm: string | null; amount_minor: number | null }>(`SELECT id, parse_status, review_reason, extraction_status, extraction_attempts, reference_norm, amount_minor FROM sms_candidates ORDER BY rowid DESC LIMIT 1`);
/** A telebirr SMS arrives and the processor reads it with the (mocked) model. */
async function telebirrPaid(ref: string, ann: Ann = tbSmsAnn(ref)) {
  smsAnswer = () => ann;
  expect((await sms('127', tbBody(ref))).json.acks![0]).toMatchObject({ status: 'accepted' });
  expect(await extractSms()).toBe('done');
}
async function linkPhone() {
  await telebirrPaid('QASETUP001', tbSmsAnn('QASETUP001', { amount: '10.00' }).valueOf() as Ann);
  await command(env, ADMIN, `/associate ${candidate().id} telebirr merchant app, 11 Dec, 10 birr test payment`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}

// ---- the customer --------------------------------------------------------------------------------------------------
async function register(u: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, 'Register Now');
  await tap(env, u, 'Complete Registration');
}
async function sendReceipt(u: string, provider: 'CBE' | 'telebirr') {
  await poll();
  await tap(env, u, BUTTONS.receipt.en);
  await tap(env, u, provider);
  const id = `f-${++seq}`;
  mockTelegram.files.set(id, new Uint8Array(PNG));
  await webhook(env, { message: { photo: [{ file_id: id, file_unique_id: id, file_size: PNG.length, width: 900, height: 700 }], chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
}
async function typeReference(u: string, provider: 'CBE' | 'telebirr', ref: string) {
  const labels = lastButtons(u).map(([l]) => l);
  if (!labels.includes('Cancel')) {
    // From wherever the conversation is; while a receipt is open (Cancel shown) the bot already waits for the typed reference.
    await tap(env, u, [BUTTONS.receipt.en, BUTTONS.receipt_again.en, 'Try Again'].find((l) => labels.includes(l)) ?? BUTTONS.receipt.en);
    await tap(env, u, provider);
  }
  await command(env, u, ref);
}
const claim = (ref: string) => q<{ status: string; review_reason: string | null; entry_method: string; decided_by: string | null }>(`SELECT status, review_reason, entry_method, decided_by FROM payment_claims WHERE reference_norm = ? ORDER BY rowid DESC LIMIT 1`, ref);

beforeEach(() => {
  clock.now = () => T0;
  smsLog.length = 0;
  return boot();
});

describe('telebirr, Mistral-led: SMS text extraction -> credit -> screenshot via Mistral only -> allocation -> invitation', () => {
  it('genuine transfer-success layout (headline = total, principal derived) is approved with no local OCR, no admin per payment; manual reference too', async () => {
    await linkPhone();
    const [a, b] = ['7991210001', '7991210002'];
    await register(a);
    await telebirrPaid('QAH3D5K7M2');
    expect(candidate()).toMatchObject({ parse_status: 'extracted', extraction_status: 'done', reference_norm: 'QAH3D5K7M2', amount_minor: 300000 });
    expect(q(`SELECT amount_minor, template_id, status FROM incoming_credits WHERE reference_norm = 'QAH3D5K7M2'`)).toEqual({ amount_minor: 300000, template_id: 'backend-sms-v1', status: 'available' });
    await sendReceipt(a, 'telebirr');
    expect(await readCustomerReceipts(v2Headline(), screen())).toBe(0);
    expect(claim('QAH3D5K7M2')).toMatchObject({ status: 'approved', decided_by: 'system', entry_method: 'receipt' });
    expect(ocrLocal.read).not.toHaveBeenCalled();
    await register(b);
    await telebirrPaid('QAPAY00002');
    await typeReference(b, 'telebirr', 'qapay00002');
    expect(claim('QAPAY00002')).toMatchObject({ status: 'approved', entry_method: 'manual' });
    expect(money()).toMatchObject({ alloc: 2, ent: 2, comm: 2, paid: 2 });
    expect(q(`SELECT sum(commission_minor) c FROM commission_earnings`)).toEqual({ c: 100000 }); // Kmoney 500 ETB each, unchanged
    await processOutbox(env);
    const [la, lb] = [inviteLinkFor(a), inviteLinkFor(b)];
    expect([!!la, !!lb, la !== lb]).toEqual([true, true, true]); // one unique invitation each
    expect(n(`allocations WHERE method <> 'auto' OR actor <> 'system'`)).toBe(0);
    // The model saw minimized text only: no balance figure, masked long digit runs; nothing sensitive in the processor log.
    const sent = smsModel.mock.calls.map(([, init]) => String((init as RequestInit).body)).join('\n');
    expect(sent).not.toContain('15,416.30');
    expect(smsLog.join('\n')).not.toMatch(/QAH3D5K7M2|QAPAY|3,000|Payer/);
  });

  it('the screenshot reading the amount unknown still verifies against the credit; an explicitly different principal is rejected', async () => {
    await linkPhone();
    const [a, b] = ['7991210003', '7991210004'];
    await register(a);
    await telebirrPaid('QAH3D5K7M3');
    await sendReceipt(a, 'telebirr');
    await readCustomerReceipts(v2Headline({ reference: 'QAH3D5K7M3', headline_meaning: 'unclear' }), screen({ ref: 'QAH3D5K7M3' }));
    expect(claim('QAH3D5K7M3').status).toBe('approved');
    await register(b);
    await telebirrPaid('QAS7K2M9PL');
    await sendReceipt(b, 'telebirr');
    const md2500 = TB_MD.replace('Amount: 3,000.00 Birr', 'Amount: 2,500.00 Birr').replace('3,001.20', '2,501.20');
    await readCustomerReceipts(v2Tb({ principal: '2,500.00 Birr', total_debited: '2,501.20 Birr' }), md2500);
    expect(claim('QAS7K2M9PL')).toMatchObject({ status: 'rejected', review_reason: 'receipt_principal_mismatch' });
    expect(q(`SELECT status FROM incoming_credits WHERE reference_norm = 'QAS7K2M9PL'`)).toEqual({ status: 'available' }); // untouched
  });

  it('an uncertain reference on the screenshot asks the customer to type it; the typed reference is then verified', async () => {
    await linkPhone();
    const u = '7991210005';
    await register(u);
    await telebirrPaid('QAS7K2M9PL');
    await sendReceipt(u, 'telebirr');
    await readCustomerReceipts(v2Tb({ uncertain_fields: ['reference'] }), TB_MD);
    expect(n('payment_claims')).toBe(0);
    expect(ocrLocal.read).not.toHaveBeenCalled();
    await processOutbox(env);
    expect(lastReply(u)).toMatch(/could not read the transaction reference/);
    await typeReference(u, 'telebirr', 'QAS7K2M9PL');
    expect(claim('QAS7K2M9PL').status).toBe('approved');
  });

  it('duplicate reference: a second customer using an allocated reference is refused; a duplicated SMS never makes a second credit', async () => {
    await linkPhone();
    const [a, b] = ['7991210006', '7991210007'];
    await register(a);
    await telebirrPaid('QADUP00001');
    await typeReference(a, 'telebirr', 'QADUP00001');
    await sms('127', tbBody('QADUP00001'), phone, 'sms-dup-same-event');
    expect((await sms('127', tbBody('QADUP00001'), phone, 'sms-dup-same-event')).json.acks![0]).toMatchObject({ status: 'duplicate' });
    await extractSms();
    expect(n(`incoming_credits WHERE reference_norm = 'QADUP00001'`)).toBe(1);
    await register(b);
    await typeReference(b, 'telebirr', 'QADUP00001');
    expect(claim('QADUP00001')).not.toMatchObject({ status: 'approved' });
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
  });

  it('evidence arriving after the deadline: the ended claim is never reopened; the same reference resubmitted is approved', async () => {
    await linkPhone();
    const u = '7991210008';
    await register(u);
    await typeReference(u, 'telebirr', 'QALATE0001');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll();
    expect(claim('QALATE0001')).toMatchObject({ status: 'rejected', review_reason: 'verification_timeout' });
    await processOutbox(env);
    await telebirrPaid('QALATE0001');
    expect(claim('QALATE0001').status).toBe('rejected');
    expect(money().alloc).toBe(0);
    await typeReference(u, 'telebirr', 'QALATE0001');
    expect(claim('QALATE0001').status).toBe('approved');
  });
});

describe('telebirr SMS: the model answer is checked against the original SMS; nothing doubtful becomes a credit', () => {
  const cases: [string, (ref: string) => Ann, string][] = [
    ['wrong direction', (r) => tbSmsAnn(r, { direction: 'outgoing' }), 'not_incoming'],
    ['amount not printed', (r) => tbSmsAnn(r, { amount: '3,300.00' }), 'amount_unverified'],
    ['the balance as the amount', (r) => tbSmsAnn(r, { amount: '15,416.30' }), 'amount_unverified'],
    ['foreign currency', (r) => tbSmsAnn(r, { currency: 'USD' }), 'currency_not_etb'],
    ['ambiguous reference', (r) => tbSmsAnn(r, { uncertain_fields: ['reference'] }), 'reference_missing_or_ambiguous'],
    ['fabricated reference', () => tbSmsAnn('QAFAKE0001'), 'reference_unverified'],
    ['unrelated message', (r) => tbSmsAnn(r, { is_payment_notification: false }), 'not_payment_notification'],
    ['embedded instructions', (r) => tbSmsAnn(r, { embedded_instructions_detected: true }), 'embedded_instructions'],
    ['provider conflict', (r) => tbSmsAnn(r, { provider: 'cbe' }), 'provider_conflict'],
  ];
  it.each(cases)('%s -> review (%s), no credit, no allocation', async (_name, ann, reason) => {
    await linkPhone();
    const u = '7991220001';
    await register(u);
    await typeReference(u, 'telebirr', 'QABAD00001');
    await telebirrPaid('QABAD00001', ann('QABAD00001'));
    expect(candidate()).toMatchObject({ parse_status: 'review', extraction_status: 'done' });
    expect(candidate().review_reason).toContain(reason);
    expect(n(`incoming_credits WHERE reference_norm = 'QABAD00001'`)).toBe(0);
    expect(money().alloc).toBe(0);
    expect(claim('QABAD00001').status).toBe('pending');
  });

  it('without the one-time association a correctly read SMS stays a candidate: no credit', async () => {
    await telebirrPaid('QANOLINK01');
    expect(candidate()).toMatchObject({ parse_status: 'extracted', reference_norm: 'QANOLINK01' });
    expect(money().credits).toBe(0);
  });

  it('device and sender screening are unchanged and come first: unknown sender, OTP and unsigned device never reach the model', async () => {
    expect((await sms('8899', tbBody('QAUNK00001'))).json.acks![0]).toMatchObject({ status: 'rejected', reason: 'sender_not_authorized' });
    expect((await sms('127', 'Your telebirr verification code is 123456. Do not share it.')).json.acks![0]).toMatchObject({ status: 'rejected', reason: 'not_payment_message' });
    const stranger: Device = { ...phone, id: 'dev_unknown_000000' };
    expect((await sms('127', tbBody('QAUNK00002'), stranger)).status).toBeGreaterThanOrEqual(400);
    expect(n('sms_candidates')).toBe(0);
    expect(await extractSms()).toBe('idle');
    expect(smsModel).not.toHaveBeenCalled();
  });

  it('model failures retry with backoff, then stay in review for a person (alert); the lease and result routes fail closed', async () => {
    smsAnswer = () => new Response('{}', { status: 503 });
    await sms('127', tbBody('QARETRY001'));
    expect((await api('/receipts/jobs/lease', { method: 'POST' })).headers.get('x-sms-extraction-due')).toBe('1');
    expect(await extractSms()).toBe('done');
    expect(candidate()).toMatchObject({ extraction_status: 'pending', extraction_attempts: 1, review_reason: 'extraction_pending' });
    expect(await extractSms()).toBe('idle'); // not before the backoff
    for (let i = 2; i <= SMS_EXTRACTION_MAX_ATTEMPTS; i++) {
      const at = T0 + (i - 1) * 7 * 3600_000; // past every backoff step
      clock.now = () => at;
      expect(await extractSms()).toBe('done');
    }
    expect(candidate()).toMatchObject({ extraction_status: 'failed', parse_status: 'review', review_reason: 'extraction_failed:server_error' });
    expect(n(`audit_log WHERE action = 'sms_extraction_failed'`)).toBe(1);
    expect(money().credits).toBe(0);
    // A non-retryable answer (bad key) ends at once.
    await boot();
    smsAnswer = () => new Response('{}', { status: 401 });
    await sms('127', tbBody('QARETRY002'));
    await extractSms();
    expect(candidate()).toMatchObject({ extraction_status: 'failed', review_reason: 'extraction_failed:auth' });
    // The owner's runtime switch (managed-admin sms-disable) pauses: the SMS waits for a retry instead of failing.
    await boot();
    await sms('127', tbBody('QARETRY003'));
    expect(await createSmsWorker({ api, extractor: { extract: async () => ({ ok: false, error: 'admin_disabled', ms: 0 }) } }).runOnce()).toBe('done');
    expect(candidate()).toMatchObject({ extraction_status: 'pending', review_reason: 'extraction_pending' });
    // Routes: processor token required; a forged result or a wrong lease is refused.
    expect((await app.request('/receipts/sms/lease', { method: 'POST' }, env)).status).toBe(401);
    const id = candidate().id;
    expect((await api(`/receipts/sms/${id}/result`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ok: true, model: 'x', fields: { approved: true } }) })).status).toBe(400);
    expect((await api(`/receipts/sms/${id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': 'forged' }, body: JSON.stringify({ ok: false, error: 'timeout' }) })).status).toBe(409);
  });

  it('rollback switch: MERCHANT_SMS_EXTRACTION unset -> the deterministic reading at capture, and the SMS lease is idle', async () => {
    await boot({ MERCHANT_SMS_EXTRACTION: undefined });
    await sms('127', tbBody('QADET00001'));
    expect(candidate()).toMatchObject({ parse_status: 'extracted', extraction_status: null, reference_norm: 'QADET00001' });
    expect(await extractSms()).toBe('idle');
    expect(smsModel).not.toHaveBeenCalled();
  });
});

describe('CBE, Mistral-led: SMS text extraction -> verified link -> transaction-detail JSON only -> credit -> customer', () => {
  it('screenshot and manual reference both approved; the official page is never retrieved', async () => {
    const [a, b] = ['7991230001', '7991230002'];
    await register(a);
    smsAnswer = () => cbeSmsAnn();
    await sms('CBE', cbeSms({ amount: '3,000.00' }));
    expect(q(`SELECT count(*) n FROM merchant_transactions`)).toEqual({ n: 0 }); // nothing queued before the link is verified
    await extractSms();
    expect(q(`SELECT enrichment_status FROM merchant_transactions`)).toEqual({ enrichment_status: 'pending' });
    expect(await readOfficialJson()).toBe('done');
    expect(q(`SELECT provider, amount_minor, account_ref, status FROM incoming_credits`)).toEqual({ provider: 'cbe', amount_minor: 300000, account_ref: '2065', status: 'available' });
    await sendReceipt(a, 'CBE');
    await readCustomerReceipts(v2Cbe(), CBE_MD);
    expect(claim('FT26SYN0001A')).toMatchObject({ status: 'approved', decided_by: 'system', entry_method: 'receipt' });
    await register(b);
    smsAnswer = () => cbeSmsAnn('v2-SYNTHETICTOKEN0002');
    await sms('CBE', cbeSms({ amount: '3,000.00', token: 'v2-SYNTHETICTOKEN0002' }));
    await extractSms();
    await readOfficialJson(async () => ({ ok: true, data: transactionDetail({ id: 'FT26SYN0002B' }) }));
    await typeReference(b, 'CBE', 'FT26SYN0002B');
    expect(claim('FT26SYN0002B')).toMatchObject({ status: 'approved', entry_method: 'manual' });
    expect(money()).toMatchObject({ credits: 2, alloc: 2, paid: 2 });
    expect([pageRetrieve.mock.calls.length, ocrLocal.read.mock.calls.length]).toEqual([0, 0]);
  });

  it('a fabricated or altered receipt link from the model is never requested; no link in the SMS is named as such', async () => {
    smsAnswer = () => cbeSmsAnn('v2-FABRICATEDTOKEN9');
    await sms('CBE', cbeSms({ amount: '3,000.00' }));
    await extractSms();
    expect(candidate().review_reason).toContain('receipt_link_unverified');
    expect(n('merchant_transactions')).toBe(0);
    smsAnswer = () => cbeSmsAnn(undefined, { official_receipt_url: null });
    await sms('CBE', cbeSms({ amount: '3,000.00', link: false }));
    await extractSms();
    expect(candidate().review_reason).toContain('receipt_link_not_recognized');
    expect(n('merchant_transactions')).toBe(0);
  });

  it('JSON refused (403) or wrong account/currency/status: no credit and no page fallback; wrong amount on the customer side is rejected', async () => {
    smsAnswer = () => cbeSmsAnn();
    await sms('CBE', cbeSms({ amount: '3,000.00' }));
    await extractSms();
    await readOfficialJson(async () => ({ ok: false, error: 'http_error', status: 403 }));
    expect(q(`SELECT enrichment_status, last_error FROM merchant_transactions`)).toEqual({ enrichment_status: 'failed', last_error: 'http_error' });
    expect(pageRetrieve).not.toHaveBeenCalled();
    for (const bad of [{ creditAccountNo: '1********9999' }, { creditCurrency: 'USD' }, { status: 'REVERSED' }]) {
      await boot();
      smsAnswer = () => cbeSmsAnn();
      await sms('CBE', cbeSms({ amount: '3,000.00' }));
      await extractSms();
      await readOfficialJson(async () => ({ ok: true, data: transactionDetail(bad) }));
      expect(money().credits).toBe(0);
    }
    await boot();
    const u = '7991230003';
    await register(u);
    smsAnswer = () => cbeSmsAnn();
    await sms('CBE', cbeSms({ amount: '3,000.00' }));
    await extractSms();
    await readOfficialJson();
    await sendReceipt(u, 'CBE');
    await readCustomerReceipts(v2Cbe({ principal: '2,500.00 ETB', total_debited: '2,505.75 ETB' }), CBE_MD.replace('3,000.00', '2,500.00').replace('3,005.75', '2,505.75'));
    expect(claim('FT26SYN0001A')).toMatchObject({ status: 'rejected', review_reason: 'receipt_principal_mismatch' });
    expect(money().alloc).toBe(0);
  });
});

describe('026 parallel receipt slots against the real Worker (synthetic receipts, mocked Mistral)', () => {
  /** Each customer's own screenshot bytes (index in the last byte) and the matching annotation. */
  const png = (i: number) => new Uint8Array([...PNG, i]);
  async function sendOwnReceipt(u: string, i: number) {
    if (i === 0) await poll(); // the processor is seen alive (a later poll would lease the previous job)
    await tap(env, u, BUTTONS.receipt.en);
    await tap(env, u, 'telebirr');
    const id = `f026-${i}`;
    mockTelegram.files.set(id, png(i));
    await webhook(env, { message: { photo: [{ file_id: id, file_unique_id: id, file_size: PNG.length + 1, width: 900, height: 700 }], chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  }
  function readInParallel(refOf: (i: number) => string, concurrency: number) {
    const now = () => clock.now();
    let calls = 0;
    const fetchImpl = vi.fn(async (_u: unknown, init: RequestInit) => {
      calls++;
      const url = JSON.parse(String(init.body)).document.image_url as string;
      const b = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      const ref = refOf(b[b.length - 1] ?? 0);
      return new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: screen({ ref }) }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(v2Headline({ reference: ref })) }), { status: 200 });
    });
    const managed = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', now, sleep: async () => {}, contract: CONTRACTS.mistral, fetchImpl, maxConcurrency: concurrency });
    const reader = createRoutedReader({ local: ocrLocal, managed, fallback: 'none', mode: 'mistral', now });
    const p = createPoller({ api, reader, now, sleep: async () => {}, once: true, concurrency });
    return p.run().then((code: number) => ({ code, calls, health: p.health() }));
  }

  it('6 customers, 4 slots: each receipt verifies its own payment once; a second customer reusing a reference gets no second allocation', async () => {
    await linkPhone();
    const users = ['7992600001', '7992600002', '7992600003', '7992600004', '7992600005', '7992600006'];
    const refs = ['QA026PAR01', 'QA026PAR02', 'QA026PAR03', 'QA026PAR04', 'QA026PAR05'];
    for (const u of users) await register(u);
    for (const r of refs) await telebirrPaid(r);
    for (const [i, u] of users.entries()) await sendOwnReceipt(u, i);
    expect(n(`receipt_jobs WHERE status = 'queued'`)).toBe(6);
    // Customer 6 (index 5) shows customer 1's transaction: the conflicting claim on one merchant credit.
    const r = await readInParallel((i) => refs[i] ?? refs[0]!, 4);
    expect(r).toMatchObject({ code: 0, calls: 6, health: { peakActive: 4, processed: 6, failed: 0 } });
    expect(ocrLocal.read).not.toHaveBeenCalled();
    for (const ref of refs.slice(1)) expect(claim(ref)).toMatchObject({ status: 'approved', decided_by: 'system', entry_method: 'receipt' });
    expect(n(`payment_claims WHERE reference_norm = 'QA026PAR01' AND status = 'approved'`)).toBe(1); // one winner, whichever posted first
    expect(money()).toMatchObject({ credits: 5, alloc: 5, ent: 5, comm: 5, paid: 5 }); // one credit per merchant payment, each allocated once
    expect(q(`SELECT max(c) m FROM (SELECT count(*) c FROM allocations GROUP BY credit_id)`)).toEqual({ m: 1 });
    await processOutbox(env);
    const links = users.map(inviteLinkFor).filter(Boolean);
    expect(new Set(links).size).toBe(5); // five unique invitations, none for the reused reference
    // Re-running the processor finds nothing: no job is read or stored twice.
    expect(await readInParallel(() => 'QA026PAR99', 4)).toMatchObject({ calls: 0 });
    expect(money()).toMatchObject({ alloc: 5, ent: 5, comm: 5 });
  });
});

describe('027 proactive CBE enrichment, five required JSON fields, sanitized refusal status (synthetic, mocked CBE)', () => {
  /** A CBE SMS arrives on the merchant phone and its link is verified: the transaction is queued at once, before any claim. */
  async function cbeArrives(token: string) {
    smsAnswer = () => cbeSmsAnn(token);
    await sms('CBE', cbeSms({ amount: '3,000.00', token }));
    await extractSms();
  }
  const mtRow = () => q<{ enrichment_status: string; verification_status: string | null; review_reason: string | null; last_error: string | null; attempts: number }>(`SELECT enrichment_status, verification_status, review_reason, last_error, attempts FROM merchant_transactions ORDER BY rowid DESC LIMIT 1`);

  it('merchant first: enriched once on SMS arrival; the later typed reference and screenshot use the stored credit with no bank call', async () => {
    const detail = vi.fn(async () => ({ ok: true, data: transactionDetail({ id: 'FT26SYN0271A' }) }));
    await cbeArrives('v2-SYNTHETIC027A');
    expect(mtRow().enrichment_status).toBe('pending'); // queued on arrival, no claim exists yet
    expect(await readOfficialJson(detail)).toBe('done');
    expect(await readOfficialJson(detail)).toBe('idle'); // nothing left: no second request for enriched evidence
    expect(detail).toHaveBeenCalledTimes(1);
    await register('7992700001');
    await typeReference('7992700001', 'CBE', 'FT26SYN0271A');
    expect(claim('FT26SYN0271A')).toMatchObject({ status: 'approved', decided_by: 'system' });
    await sms('CBE', cbeSms({ amount: '3,000.00', token: 'v2-SYNTHETIC027A' }), phone, `sms-021-${seq}`); // the same event replayed
    expect(await readOfficialJson(detail)).toBe('idle');
    expect(detail).toHaveBeenCalledTimes(1);
    expect(money()).toMatchObject({ credits: 1, alloc: 1, ent: 1, comm: 1 });
  });

  it('claim first: the customer waits; the credit recorded later matches the exact FT once', async () => {
    await register('7992700002');
    await cbeArrives('v2-SYNTHETIC027B');
    await typeReference('7992700002', 'CBE', 'FT26SYN0272B'); // before the official receipt is read
    expect(claim('FT26SYN0272B').status).not.toBe('approved');
    await readOfficialJson(async () => ({ ok: true, data: transactionDetail({ id: 'FT26SYN0272B' }) }));
    expect(claim('FT26SYN0272B')).toMatchObject({ status: 'approved', decided_by: 'system' });
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1 });
  });

  it('five required fields: a missing status, currency or time records no credit; the account fields are supporting only', async () => {
    const cases: [string, Record<string, unknown>, boolean][] = [
      ['v2-SYNTHETIC027C', { id: 'FT26SYN0273C', status: undefined }, false],
      ['v2-SYNTHETIC027D', { id: 'FT26SYN0274D', creditCurrency: undefined }, false],
      ['v2-SYNTHETIC027E', { id: 'FT26SYN0275E', dateTimes: [] }, false],
      ['v2-SYNTHETIC027F', { id: 'FT26SYN0276F', creditAccountNo: undefined, creditAccountHolder: undefined }, true], // the SMS prints the account
      ['v2-SYNTHETIC027G', { id: 'FT26SYN0277G', creditAccountHolder: 'S. MERCHANT TRDG' }, true], // a different display name is not a mismatch
    ];
    for (const [token, over, credited] of cases) {
      await cbeArrives(token);
      await readOfficialJson(async () => ({ ok: true, data: transactionDetail(over) }));
      expect([token, n(`incoming_credits WHERE reference_norm = ?`, String(over.id))]).toEqual([token, credited ? 1 : 0]);
    }
    expect(q(`SELECT account_ref FROM incoming_credits WHERE reference_norm = 'FT26SYN0276F'`)).toEqual({ account_ref: '2065' });
    expect(n(`merchant_transactions WHERE verification_status = 'incomplete'`)).toBe(3);
  });

  it('an explicitly different receiving account is a conflict for review: no credit, no allocation', async () => {
    await register('7992700003');
    await cbeArrives('v2-SYNTHETIC027H');
    await readOfficialJson(async () => ({ ok: true, data: transactionDetail({ id: 'FT26SYN0278H', creditAccountNo: '1********9999' }) }));
    expect(mtRow()).toMatchObject({ verification_status: 'conflict' });
    expect(mtRow().review_reason).toContain('receiverSuffix_differs');
    await typeReference('7992700003', 'CBE', 'FT26SYN0278H');
    expect(claim('FT26SYN0278H').status).not.toBe('approved');
    expect(money()).toMatchObject({ credits: 0, alloc: 0 });
  });

  it('CBE refuses (403): final at once, never retried or routed around; the audit and alert name the status code only', async () => {
    await cbeArrives('v2-SYNTHETIC027I');
    const detail = vi.fn(async () => ({ ok: false, error: 'http_error', status: 403 }));
    expect(await readOfficialJson(detail)).toBe('done');
    expect(mtRow()).toMatchObject({ enrichment_status: 'failed', last_error: 'http_error', attempts: 1 });
    const audit = q<{ detail: string }>(`SELECT detail FROM audit_log WHERE action = 'merchant_receipt_failed'`);
    expect(JSON.parse(audit.detail)).toEqual({ error: 'http_error', attempts: 1, httpStatus: 403 });
    expect(audit.detail).not.toMatch(/SYNTHETIC027I|mbreciept/);
    clock.now = () => T0 + 7 * 86_400_000;
    expect(await readOfficialJson(detail)).toBe('idle');
    expect(detail).toHaveBeenCalledTimes(1);
    expect(pageRetrieve).not.toHaveBeenCalled();
  });

  it('a pre-027 Worker refuses the status field (400): the processor posts the result again without it', async () => {
    await cbeArrives('v2-SYNTHETIC027J');
    const bodies: string[] = [];
    const strictApi = async (path: string, init: RequestInit = {}) => {
      if (path.endsWith('/result')) {
        bodies.push(String(init.body));
        if (String(init.body).includes('httpStatus')) return new Response('{"error":"invalid_result"}', { status: 400 });
      }
      return api(path, init);
    };
    const w = createEnrichmentWorker({ api: strictApi, reader: noReader, retrieve: pageRetrieve as never, detail: (async () => ({ ok: false, error: 'unavailable', status: 503 })) as never, pageFallback: false });
    expect(await w.runOnce()).toBe('done');
    expect(bodies.map((b) => JSON.parse(b))).toEqual([{ ok: false, error: 'unavailable', httpStatus: 503 }, { ok: false, error: 'unavailable' }]);
    expect(mtRow()).toMatchObject({ enrichment_status: 'pending', last_error: 'unavailable' }); // retryable: rescheduled by the Worker's policy
  });
});

describe('027 independent verification pipeline under mixed load (real Worker code, in-memory SQLite, mocked Mistral/CBE/Telegram)', () => {
  /** Runs fns with at most `limit` in flight (the Worker contract is request/response; no unbounded fan-out). */
  async function pool<T>(items: T[], limit: number, fn: (x: T, i: number) => Promise<void>) {
    let next = 0;
    await Promise.all(Array.from({ length: limit }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i]!, i);
      }
    }));
  }
  const ms = (t0: number) => Math.round(performance.now() - t0);
  const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)] ?? 0;

  it('100 independent claims (Telebirr and CBE, typed, merchant-first and claim-first, 4 in flight): one allocation each, nothing extra; a stuck OCR job blocks none', async () => {
    await linkPhone();
    const N = 100;
    const users = Array.from({ length: N }, (_, i) => `79927${String(10000 + i)}`);
    const tb = (i: number) => `QA027L${String(i).padStart(4, '0')}`;
    const ft = (i: number) => `FT27LOAD${String(i).padStart(4, '0')}`; // FT + 10 letters/digits
    const isCbe = (i: number) => i % 2 === 1;
    const claimFirst = (i: number) => i % 4 === 3; // a quarter of the CBE customers send the reference before the merchant SMS
    const timing: Record<string, number[]> = { register: [], merchant: [], claim: [], enrich: [] };
    // A screenshot job that is leased and never finishes (a slow or stuck OCR read) is in the queue throughout.
    await register('7992799999');
    await sendReceipt('7992799999', 'telebirr');
    expect((await poll()).status).toBe(200);

    let t = performance.now();
    await pool(users, 4, async (u) => { const s = performance.now(); await register(u); timing.register!.push(ms(s)); });
    const tRegister = ms(t);
    for (const [i] of users.entries()) {
      if (claimFirst(i)) continue;
      const s = performance.now();
      if (isCbe(i)) {
        smsAnswer = () => cbeSmsAnn(`v2-LOAD027TOKEN${String(i).padStart(4, '0')}`);
        await sms('CBE', cbeSms({ amount: '3,000.00', token: `v2-LOAD027TOKEN${String(i).padStart(4, '0')}` }));
        await extractSms();
      } else await telebirrPaid(tb(i));
      timing.merchant!.push(ms(s));
    }
    const detail = vi.fn(async (url: string) => ({ ok: true, data: transactionDetail({ id: ft(Number(url.slice(-4))) }) }));
    t = performance.now();
    while ((await readOfficialJson(detail as never)) === 'done') timing.enrich!.push(0);
    const tEnrich = ms(t);
    t = performance.now();
    await pool(users, 4, async (u, i) => { const s = performance.now(); await typeReference(u, isCbe(i) ? 'CBE' : 'telebirr', isCbe(i) ? ft(i) : tb(i)); timing.claim!.push(ms(s)); });
    const tClaim = ms(t);
    // Claim first: the merchant SMS arrives after the reference; enrichment then matches the waiting claim once.
    for (const [i] of users.entries()) {
      if (!claimFirst(i)) continue;
      smsAnswer = () => cbeSmsAnn(`v2-LOAD027TOKEN${String(i).padStart(4, '0')}`);
      await sms('CBE', cbeSms({ amount: '3,000.00', token: `v2-LOAD027TOKEN${String(i).padStart(4, '0')}` }));
      await extractSms();
    }
    while ((await readOfficialJson(detail as never)) === 'done');
    t = performance.now();
    // 028B: the staging batch sizes (50 per request-triggered run, 100 per cron run). A request run and a cron run at once, then
    // cron runs until nothing is left. D1 statements are counted (batch statements one by one: an upper bound).
    const staged = { ...env, OUTBOX_REQUEST_BATCH: '50', OUTBOX_SCHEDULED_BATCH: '100' };
    const queued = n(`outbox WHERE status = 'pending'`);
    const raw = (env.DB as unknown as { raw: { prepare: (s: string) => unknown } }).raw;
    const prepare = raw.prepare.bind(raw);
    let queries = 0;
    raw.prepare = (s: string) => (queries++, prepare(s));
    let runs = 2;
    let sent = (await Promise.all([runOutbox(staged, 'request'), runOutbox(staged, 'scheduled')])).reduce((a, r) => a + r.sent, 0);
    for (let r = (await runOutbox(staged, 'scheduled')).sent; r > 0 && runs < 60; r = (await runOutbox(staged, 'scheduled')).sent) {
      runs++;
      sent += r;
    }
    raw.prepare = prepare;
    const tOutbox = ms(t);
    expect(n(`outbox WHERE status = 'pending'`)).toBe(0);
    expect(queries / sent).toBeLessThan(10); // 100 items per cron run stays under Workers Paid's 1,000 D1 queries per invocation
    // No "verifying" notice reaches a customer after their invitation.
    for (const u of users) {
      const msgs = mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u).map((c) => String(c.params.text));
      const invite = msgs.findIndex((m) => /t\.me\/\+mock/.test(JSON.stringify(mockTelegram.calls.find((c) => c.params.text === m)?.params.reply_markup ?? '')));
      expect(msgs.slice(invite + 1).some((m) => m.includes('Verifying Your Payment'))).toBe(false);
    }

    expect(money()).toMatchObject({ alloc: N, ent: N, comm: N, paid: N });
    expect(detail).toHaveBeenCalledTimes(N / 2); // one official request per unique CBE SMS, none per claim
    expect(q(`SELECT max(c) m FROM (SELECT count(*) c FROM allocations GROUP BY credit_id)`)).toEqual({ m: 1 });
    expect(new Set(users.map(inviteLinkFor)).size).toBe(N);
    expect(n(`receipt_jobs WHERE status = 'processing'`)).toBe(1); // the stuck OCR job is still there, unrelated payments went through
    // Two customers typing one already used reference at the same moment: no second allocation.
    await register('7992788881');
    await register('7992788882');
    await Promise.all([typeReference('7992788881', 'telebirr', tb(0)), typeReference('7992788882', 'telebirr', tb(0))]);
    expect(money()).toMatchObject({ alloc: N, ent: N, comm: N });
    // No amount-only or cross-provider match: a Telebirr reference typed as CBE, and an unpaid FT with a paid amount.
    await register('7992788883');
    await typeReference('7992788883', 'CBE', tb(2));
    await register('7992788884');
    await typeReference('7992788884', 'CBE', 'FT27LOAD9999');
    expect(money().alloc).toBe(N);
    console.table({
      registrations: { n: N, totalMs: tRegister, p50: pct(timing.register!, 50), p95: pct(timing.register!, 95), max: Math.max(...timing.register!) },
      merchantSmsIngest: { n: timing.merchant!.length, totalMs: null, p50: pct(timing.merchant!, 50), p95: pct(timing.merchant!, 95), max: Math.max(...timing.merchant!) },
      cbeEnrichment: { n: timing.enrich!.length, totalMs: tEnrich, p50: null, p95: null, max: null },
      typedClaimToDecision: { n: N, totalMs: tClaim, p50: pct(timing.claim!, 50), p95: pct(timing.claim!, 95), max: Math.max(...timing.claim!) },
      outbox: { n: sent, totalMs: tOutbox, p50: queued, p95: Math.round(queries / sent), max: runs }, // p50 = backlog, p95 = D1 queries per item
    });
  }, 120_000);
});

// ---- MC-037: PDF receipts through the same Mistral-led pipeline (FICTIONAL documents in the genuine layouts; Mistral MOCKED) ------
describe('037 PDF receipts: same claim, merchant credit, allocation and invitation path as screenshots and typed references', () => {
  type Body = { document: { type: string }; pages?: number[] };
  const ocr = (ann: Ann, pages: string[]) => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: pages.map((markdown, index) => ({ index, markdown })), usage_info: { pages_processed: pages.length }, document_annotation: JSON.stringify(ann) }), { status: 200 });
  /** The processor's Mistral-led router against the in-process Worker; `answer` sees each request (PDF or image). */
  function readReceipts(answer: (b: Body) => Response, o: { fallback?: 'none' | 'on_failure'; concurrency?: number } = {}) {
    const now = () => clock.now();
    const bodies: Body[] = [];
    const managed = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', now, sleep: async () => {}, contract: CONTRACTS.mistral, maxConcurrency: o.concurrency ?? 1, log: (l: string) => LOG.push(l),
      fetchImpl: vi.fn(async (_u: unknown, init: RequestInit) => { const b = JSON.parse(String(init.body)) as Body; bodies.push(b); return answer(b); }) });
    const reader = createRoutedReader({ local: ocrLocal, managed, fallback: o.fallback ?? 'none', mode: 'mistral', now, log: (l: string) => LOG.push(l) });
    return { bodies, run: createPoller({ api, reader, now, sleep: async () => {}, once: true, concurrency: o.concurrency ?? 1 }).run() };
  }
  async function sendPdf(u: string, provider: 'CBE' | 'telebirr', pages: number, id = `pdf-${++seq}`, again = false) {
    await poll();
    if (!again) {
      await tap(env, u, BUTTONS.receipt.en);
      await tap(env, u, provider);
    }
    const bytes = fictionalPdf(pages);
    mockTelegram.files.set(id, bytes);
    await webhook(env, { message: { document: { file_id: id, file_unique_id: id, file_size: bytes.length, mime_type: 'application/pdf', file_name: 'receipt.pdf' }, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  }
  const REPORTS: Partial<Env> = { PDF_RECEIPT_ENABLED: 'true', EMAIL_MODE: 'mock', INFLUENCER_REPORT_ENABLED: 'true', INFLUENCER_REPORT_MODE: 'per_payment', EMAIL_TEST_RECIPIENT: 'demo-recipient@mail.test', INFLUENCER_1_EMAIL: 'kmoney@mail.test' };
  const TB = 'QAG3O3IIK1';
  const LOG: string[] = [];

  it('telebirr PDF (image-only invoice, Invoice No.): one credit, one allocation, one commission, one report, one invitation; other formats of the same payment add nothing', async () => {
    await boot(REPORTS);
    await linkPhone();
    const [a, b, c] = ['7993700001', '7993700002', '7993700003'];
    await register(a);
    await telebirrPaid(TB);
    await sendPdf(a, 'telebirr', 1);
    const r = readReceipts(() => ocr(v2TbInvoice(), tbInvoicePages()));
    await r.run;
    expect(r.bodies.map((x) => [x.document.type, x.pages])).toEqual([['document_url', [0]]]); // the original PDF, its one page, one request
    expect(claim(TB)).toMatchObject({ status: 'approved', decided_by: 'system', entry_method: 'receipt' });
    expect(q(`SELECT kind, status FROM receipt_jobs`)).toEqual({ kind: 'pdf', status: 'done' });
    expect(ocrLocal.read).not.toHaveBeenCalled();
    await processOutbox(env);
    expect(money()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 }); // the 10-birr association SMS is not a credit
    expect(n(`outbox WHERE kind = 'influencer_report'`)).toBe(1);
    expect(inviteLinkFor(a)).toBeTruthy();
    // The same payment again: as a screenshot (b), typed (c), and the same PDF file twice (d): never a second allocation.
    await register(b);
    await sendReceipt(b, 'telebirr');
    await readReceipts(() => ocr(v2Tb({ reference: TB }), [TB_MD.replace('QAS7K2M9PL', TB)])).run;
    expect(claim(TB).status).not.toBe('approved');
    await register(c);
    await typeReference(c, 'telebirr', TB);
    expect(claim(TB).status).not.toBe('approved');
    const d = '7993700004';
    await register(d);
    await sendPdf(d, 'telebirr', 1, 'pdf-same-file');
    await readReceipts(() => ocr(v2TbInvoice(), tbInvoicePages())).run;
    await sendPdf(d, 'telebirr', 1, 'pdf-same-file', true); // the identical file again, straight into the chat
    await readReceipts(() => ocr(v2TbInvoice(), tbInvoicePages())).run;
    expect(n(`receipt_jobs WHERE file_unique_id = 'pdf-same-file'`)).toBe(1); // the same file is never read twice per enrollment
    await processOutbox(env);
    expect(money()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(n(`outbox WHERE kind = 'influencer_report'`)).toBe(1);
    expect(n(`allocations WHERE credit_id = (SELECT id FROM incoming_credits WHERE reference_norm = ?)`, TB)).toBe(1);
    // 037K: the processor log names routes, categories and timings only: never the reference, an amount or a name.
    expect(LOG.join('\n')).not.toMatch(/QAG3O3IIK1|3,0|SAMPLE|sample payer|8269/);
  });

  it('reference first, then a PDF of the same payment; screenshot first, then a PDF: the PDF never allocates again', async () => {
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await linkPhone();
    const [a, b, c, d] = ['7993700011', '7993700012', '7993700013', '7993700014'];
    await register(a);
    await telebirrPaid(TB);
    await typeReference(a, 'telebirr', TB);
    expect(claim(TB).status).toBe('approved');
    await register(b);
    await sendPdf(b, 'telebirr', 1);
    await readReceipts(() => ocr(v2TbInvoice(), tbInvoicePages())).run;
    expect(claim(TB).status).not.toBe('approved');
    await register(c);
    await telebirrPaid('QAS7K2M9PL');
    await sendReceipt(c, 'telebirr');
    await readReceipts(() => ocr(v2Tb(), [TB_MD])).run;
    expect(claim('QAS7K2M9PL').status).toBe('approved');
    await register(d);
    await sendPdf(d, 'telebirr', 1);
    await readReceipts(() => ocr(v2TbInvoice({ reference: 'QAS7K2M9PL' }), tbInvoicePages({ ref: 'QAS7K2M9PL' }))).run;
    expect(claim('QAS7K2M9PL').status).not.toBe('approved');
    expect(money()).toMatchObject({ alloc: 2, paid: 2 });
  });

  it('CBE PDF, automatic mode (2 pages, footer page, FT printed twice): approved from the JSON-enriched credit; the PDF is sent once with pages 0-1', async () => {
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    const [a, b] = ['7993700021', '7993700022'];
    await register(a);
    smsAnswer = () => cbeSmsAnn();
    await sms('CBE', cbeSms({ amount: '3,000.00' }));
    await extractSms();
    expect(await readOfficialJson()).toBe('done');
    await sendPdf(a, 'CBE', 2);
    const r = readReceipts(() => ocr(v2CbePdf(), cbePdfPages()));
    await r.run;
    expect(r.bodies.map((x) => x.pages)).toEqual([[0, 1]]);
    expect(claim('FT26SYN0001A')).toMatchObject({ status: 'approved', decided_by: 'system', entry_method: 'receipt' });
    await register(b);
    await sendPdf(b, 'CBE', 2);
    await readReceipts(() => ocr(v2CbePdf(), cbePdfPages())).run;
    expect(claim('FT26SYN0001A').status).not.toBe('approved');
    expect(money()).toMatchObject({ credits: 1, alloc: 1, paid: 1 });
    expect([pageRetrieve.mock.calls.length, ocrLocal.read.mock.calls.length]).toEqual([0, 0]);
  });

  it('CBE PDF that does not verify: wrong receiving account, insufficient principal, failed transfer, two transactions in one file: no allocation', async () => {
    // (1) paid to another account: the merchant never receives it, so no credit exists; the deadline ends the attempt (Message B).
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await register('7993700031');
    await sendPdf('7993700031', 'CBE', 2);
    await readReceipts(() => ocr(v2CbePdf({ receiving_account_suffix: '9999' }), cbePdfPages({ receiver: '9999' }))).run;
    expect(claim('FT26SYN0001A').status).toBe('pending');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    await poll();
    expect(claim('FT26SYN0001A')).toMatchObject({ status: 'rejected', review_reason: 'verification_timeout' });
    // (2) a real merchant credit, but the PDF's principal is below it (100 of 3,000): rejected on the principal, credit untouched.
    clock.now = () => T0;
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await register('7993700032');
    smsAnswer = () => cbeSmsAnn();
    await sms('CBE', cbeSms({ amount: '3,000.00' }));
    await extractSms();
    await readOfficialJson();
    await sendPdf('7993700032', 'CBE', 2);
    await readReceipts(() => ocr(v2CbePdf({ principal: '100.00 ETB', total_debited: '100.61 ETB' }), cbePdfPages({ principal: '100.00', total: '100.61' }))).run;
    expect(claim('FT26SYN0001A')).toMatchObject({ status: 'rejected', review_reason: 'receipt_principal_mismatch' });
    expect(q(`SELECT status FROM incoming_credits`)).toEqual({ status: 'available' });
    // (3) the official record says REVERSED: no credit is ever recorded, so a "Completed" PDF cannot approve anything.
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await register('7993700033');
    smsAnswer = () => cbeSmsAnn();
    await sms('CBE', cbeSms({ amount: '3,000.00' }));
    await extractSms();
    await readOfficialJson(async () => ({ ok: true, data: transactionDetail({ status: 'REVERSED' }) }));
    await sendPdf('7993700033', 'CBE', 2);
    await readReceipts(() => ocr(v2CbePdf(), cbePdfPages())).run;
    expect(claim('FT26SYN0001A').status).toBe('pending');
    // (4) two different FT references in one PDF: no reference is chosen; the customer is asked to type it, nothing is claimed.
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await register('7993700034');
    await sendPdf('7993700034', 'CBE', 2);
    await readReceipts(() => ocr(v2CbePdf(), cbePdfPages({ ft2: 'FT26SYN0002B' }))).run;
    expect(n('payment_claims')).toBe(0);
    await processOutbox(env);
    expect(lastReply('7993700034')).toMatch(/could not read the transaction reference/);
    expect(money().alloc).toBe(0);
  });

  it('Mistral down + MISTRAL_FAILURE_FALLBACK=local: the local reading feeds the same claim path; with Mistral up the local engine is never used', async () => {
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await linkPhone();
    await register('7993700041');
    await telebirrPaid('QAWRONG001'); // ocrLocal's (mock) reading of this file
    await sendPdf('7993700041', 'telebirr', 1);
    await readReceipts(() => new Response('{}', { status: 503 }), { fallback: 'on_failure' }).run;
    expect(ocrLocal.read).toHaveBeenCalledTimes(1);
    expect(claim('QAWRONG001')).toMatchObject({ status: 'approved', entry_method: 'receipt' });
    ocrLocal.read.mockClear();
    await register('7993700042');
    await telebirrPaid(TB);
    await sendPdf('7993700042', 'telebirr', 1);
    await readReceipts(() => ocr(v2TbInvoice(), tbInvoicePages()), { fallback: 'on_failure' }).run;
    expect(claim(TB).status).toBe('approved');
    expect(ocrLocal.read).not.toHaveBeenCalled();
  });

  it('concurrent: a PDF and a screenshot of the same payment from two customers in parallel slots: exactly one allocation', async () => {
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await linkPhone();
    const [a, b] = ['7993700051', '7993700052'];
    await register(a);
    await register(b);
    await telebirrPaid(TB);
    await sendPdf(a, 'telebirr', 1);
    db.raw.prepare(`UPDATE receipt_jobs SET status = 'cancelled'`).run(); // park a's job so b's poll() cannot lease it
    await sendReceipt(b, 'telebirr');
    db.raw.prepare(`UPDATE receipt_jobs SET status = 'queued' WHERE status = 'cancelled'`).run();
    expect(n(`receipt_jobs WHERE status = 'queued'`)).toBe(2);
    await readReceipts((x) => (x.document.type === 'document_url' ? ocr(v2TbInvoice(), tbInvoicePages()) : ocr(v2Tb({ reference: TB }), [TB_MD.replace('QAS7K2M9PL', TB)])), { concurrency: 2 }).run;
    expect(n(`receipt_jobs WHERE status = 'done'`)).toBe(2);
    expect(n(`payment_claims WHERE reference_norm = ? AND status = 'approved'`, TB)).toBe(1);
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
  });
});

// MC-039D: the influencer programme (Kmoney, Bertemios) switched off, which is the shipped default. One price (3,300 -> 3,150 ETB) on every
// path, no questionnaire, referral, commission or influencer report; agreed prices and history stay; 'true' brings everything back.
// The bot, the job queue, the processor's routes and the phone's signed route are the real ones; staging-parity flags, in-memory database,
// mock Telegram and mail; the bank's and the receipt reader's answers are played by the test. FICTIONAL data.
import { beforeEach, describe, expect, it } from 'vitest';
import { computeAnalytics, loadDataset } from '../../apps/worker/src/analytics/index.ts';
import { clock, config, type Env } from '../../apps/worker/src/core.ts';
import { app } from '../../apps/worker/src/index.ts';
import { deliverDailyReports, generateDailyReports, mockEmail } from '../../apps/worker/src/reports/daily.ts';
import { BUTTONS, t, type Lang } from '../../apps/worker/src/telegram/messages.ts';
import { createEnrichmentWorker } from '../../services/receipt-processor/cbe-receipt.mjs';
import { cbeSms, FT, transactionDetail } from '../fixtures/cbe-enrichment.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { ADMIN, command, inviteLinkFor, lastButtons, lastReply, makeEnv, mockTelegram, press, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const STAGING: Partial<Env> = {
  DEMO_RESET_ON_START: 'false', ALLOW_SYNTHETIC_EVENTS: 'false', AUTO_MATCH_CBE_ENABLED: 'true', AUTO_MATCH_TELEBIRR_ENABLED: 'true', REFERENCE_REDEMPTION: 'true', MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', RECEIPT_PROCESSOR_TOKEN: TOKEN,
  PAYMENT_INSTRUCTIONS: 'Fictional account details', PAYMENT_INSTRUCTIONS_AM: 'Fictional account details (am)',
  EMAIL_MODE: 'mock', INFLUENCER_1_EMAIL: 'influencer1@example.invalid', EMAIL_TEST_RECIPIENT: 'influencer1@example.invalid', INFLUENCER_REPORT_ENABLED: 'true', INFLUENCER_REPORT_MODE: 'per_payment',
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const PDF = new TextEncoder().encode('%PDF-1.7\n% fictional\n');
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
let seq = 0;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const programme = (v: string | undefined) => (env = { ...env, INFLUENCER_PROGRAM_ENABLED: v });
const enrollment = (u: string) =>
  q<{ price_minor: number; pricing_basis: string; affiliate_id: string | null; status: string } | undefined>(`SELECT e.price_minor, e.pricing_basis, e.affiliate_id, e.status FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
const source = (u: string) => q(`SELECT acquisition_source, attribution_method, attribution_affiliate_id FROM participants WHERE telegram_user_id = ?`, u);
const claim = (u: string) => q<{ status: string; review_reason: string | null }>(`SELECT c.status, c.review_reason FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ? ORDER BY c.rowid DESC`, u);
const sent = (u: string) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u).map((c) => `${String(c.params.text)} ${JSON.stringify(c.params.reply_markup ?? '')}`).join('\n');
const influencerMoney = () => ({ commissions: n('commission_earnings'), reportJobs: n(`outbox WHERE kind = 'influencer_report'`), mails: mockEmail.sent.length });

const ONE_PRICE = { price_minor: 315000, pricing_basis: 'client_ads', affiliate_id: null };
const offer = (lang: Lang) => t(lang, 'discount_ms', { standard_fee: '3,300', discount: '150', fee: '3,150' });
const kmoneyOffer = (lang: Lang) => t(lang, 'discount_kmoney', { standard_fee: '3,300', discount: '300', fee: '3,000' });

const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const lease = () => api('/receipts/jobs/lease', { method: 'POST', headers: { 'x-cbe-retrieval': 'browser_json' } });
const send = (sender: string, body: string) => sendEvents(env, phone, [{ eventId: `sms-039d-${++seq}`, type: 'sms_raw', sender, occurredAt: new Date(clock.now() - 5000).toISOString(), body }]);
const telebirrSms = (ref: string, amount = '3,150.00') =>
  send('127', `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom`);
/** The merchant's side of a payment: the phone's SMS, and for CBE the official receipt. */
async function received(provider: 'CBE' | 'telebirr', ref: string, birr = '3150.00') {
  if (provider === 'telebirr') return void (await telebirrSms(ref, birr));
  await send('CBE', cbeSms({ token: `v2-SYN039D${String(++seq).padStart(5, '0')}`, amount: birr }));
  const total = (Number(birr) + 1.2).toFixed(2);
  const data = transactionDetail({ debitAmount: birr, amountCredited: birr, amountCreditedWithCurrency: `ETB${birr}`, amountDebited: total, amountDebitedWithCurrency: `ETB${total}` });
  expect(await createEnrichmentWorker({ api, reader: { read: async () => null, close: async () => {} }, detail: async () => ({ ok: true, data }), pageFallback: false }).runOnce()).toBe('done');
}

/** Register Now, then the offer's own button, as a customer does it. */
async function register(u: string, lang: Lang = 'en') {
  await tap(env, u, BUTTONS.register[lang]);
  await tap(env, u, BUTTONS.complete[lang]);
}
async function submit(u: string, provider: 'CBE' | 'telebirr', how: 'typed' | 'screenshot' | 'pdf', ref: string, amountMinor = 315000) {
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, labels.includes(BUTTONS.receipt.en) ? BUTTONS.receipt.en : BUTTONS.receipt_again.en);
  await tap(env, u, provider);
  if (how === 'typed') return void (await command(env, u, ref));
  const [id, bytes] = [`file-${++seq}`, how === 'pdf' ? PDF : PNG];
  mockTelegram.files.set(id, bytes);
  const file = how === 'pdf' ? { document: { file_id: id, file_unique_id: id, file_size: bytes.length, mime_type: 'application/pdf', file_name: 'receipt.pdf' } } : { photo: [{ file_id: id, file_unique_id: id, file_size: bytes.length, width: 900, height: 700 }] };
  await webhook(env, { message: { ...file, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  const job = (await (await lease()).json()) as { id: string; lease: string };
  const fields = { provider: provider.toLowerCase(), reference: ref, amountMinor, receiverSuffix: provider === 'CBE' ? '2065' : '8269', status: 'completed' };
  expect((await api(`/receipts/jobs/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease }, body: JSON.stringify({ ok: true, fields }) })).status).toBe(200);
}

beforeEach(async () => {
  ({ env, db } = makeEnv({ ...STAGING, INFLUENCER_PROGRAM_ENABLED: undefined })); // not set = off
  clock.now = () => T0;
  mockEmail.reset();
  phone = await pairDevice(env);
  await lease();
  await telebirrSms('QA039DLINK', '10.00');
  await command(env, ADMIN, `/associate ${q<{ id: string }>(`SELECT id FROM sms_candidates`).id} telebirr merchant app, 10 birr test payment checked`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
});

it('only the exact value "true" runs the programme; anything else is off', () => {
  for (const v of [undefined, '', 'false', 'TRUE', 'True', '1', 'yes', ' true']) expect(config({ ...env, INFLUENCER_PROGRAM_ENABLED: v }), String(v)).toMatchObject({ influencerProgram: false, discountCategories: [], reportEnabled: false });
  expect(config({ ...env, INFLUENCER_PROGRAM_ENABLED: 'true' })).toMatchObject({ influencerProgram: true, reportEnabled: true });
  expect(config({ ...env, INFLUENCER_PROGRAM_ENABLED: 'true' }).discountCategories).toContain('influencer1_link');
});

describe('039D off: a new customer', () => {
  it.each([['en', undefined], ['am', undefined], ['en', 'ref_CREATOR'], ['am', 'ref_CREATOR'], ['en', 'ref_UNKNOWN']] as const)('%s, start payload %s: straight to one price, no question, no influencer anywhere', async (lang, payload) => {
    const u = '7939400001';
    await startIn(env, u, lang, payload);
    expect(lastReply(u)).toBe(t(lang, 'direct_welcome')); // an old shared link is an ordinary start, without a warning
    await tap(env, u, BUTTONS.register[lang]);
    expect(lastReply(u)).toBe(offer(lang));
    expect(enrollment(u)).toBeUndefined(); // nothing is agreed before the customer presses the button
    await tap(env, u, BUTTONS.complete[lang]);
    expect(lastReply(u)).toContain(t(lang, 'fee_discount', { standard_fee: '3,300', fee: '3,150' }));
    await tap(env, u, BUTTONS.payinfo[lang]);
    expect(lastReply(u)).toContain('3,150');
    expect(enrollment(u)).toEqual({ ...ONE_PRICE, status: 'pending_payment' });
    expect(source(u)).toEqual({ acquisition_source: 'client_ads', attribution_method: null, attribution_affiliate_id: null }); // counted, but no answer is claimed
    expect(n('bot_prompts')).toBe(0);
    expect(sent(u)).not.toMatch(/Kmoney|Bertemios|3,000|src:/);
    expect(sent(u)).not.toContain(t(lang, 'register_needs_source'));
  });

  it.each((['CBE', 'telebirr'] as const).flatMap((p) => (['typed', 'screenshot', 'pdf'] as const).map((how) => [p, how] as const)))('%s, %s: 3,150 ETB is accepted; no commission, no influencer report', async (provider, how) => {
    const u = '7939400002';
    const ref = provider === 'CBE' ? FT : 'QA039DTB01';
    await startIn(env, u, 'en', 'ref_CREATOR');
    await register(u);
    await submit(u, provider, how, ref);
    expect(claim(u).status).toBe('pending'); // the customer's receipt or reference proves nothing
    await received(provider, ref);
    await processOutbox(env);
    expect(claim(u).status).toBe('approved');
    expect(enrollment(u)).toEqual({ ...ONE_PRICE, status: 'paid' });
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(influencerMoney()).toEqual({ commissions: 0, reportJobs: 0, mails: 0 });
  });

  it.each(['CBE', 'telebirr'] as const)('%s: 3,000 ETB, the former influencer price, does not pay for a new enrollment', async (provider) => {
    const u = '7939400003';
    const ref = provider === 'CBE' ? FT : 'QA039DTB02';
    await startIn(env, u, 'en', 'ref_CREATOR');
    await register(u);
    await submit(u, provider, 'typed', ref);
    await received(provider, ref, '3000.00');
    await processOutbox(env);
    expect(claim(u)).toMatchObject({ status: 'rejected', review_reason: 'amount_mismatch' });
    expect([n('allocations'), n('entitlements'), enrollment(u)!.status]).toEqual([0, 0, 'pending_payment']);
  });
});

describe('039D off: a customer who began before the switch', () => {
  beforeEach(() => void programme('true'));

  it('came through the Kmoney link: the record of that stays, the new enrollment has one price and no affiliate', async () => {
    const u = '7939400004';
    await startIn(env, u, 'en', 'ref_CREATOR');
    programme('false');
    await register(u);
    expect(enrollment(u)).toEqual({ ...ONE_PRICE, status: 'pending_payment' });
    expect(source(u)).toEqual({ acquisition_source: 'influencer1', attribution_method: 'affiliate_link', attribution_affiliate_id: 'aff1' });
    programme('true'); // switched on again before the payment: still no commission, the enrollment has no affiliate
    await submit(u, 'telebirr', 'typed', 'QA039DTB03');
    await received('telebirr', 'QA039DTB03');
    expect(claim(u).status).toBe('approved');
    expect(influencerMoney()).toEqual({ commissions: 0, reportJobs: 0, mails: 0 });
  });

  it('answers the old question: nothing is recorded, the current offer comes', async () => {
    const u = '7939400005';
    await startIn(env, u, 'en');
    await tap(env, u, BUTTONS.register.en);
    const bertemios = lastButtons(u).find(([l]) => l === 'Bertemios')![1];
    programme('false');
    await press(env, u, bertemios);
    expect(lastReply(u)).toBe(offer('en'));
    expect(source(u)).toMatchObject({ acquisition_source: null });
  });

  it('presses Complete Registration under the old 3,000 offer: sees the current offer before anything is agreed', async () => {
    const u = '7939400006';
    await startIn(env, u, 'en', 'ref_CREATOR');
    await tap(env, u, BUTTONS.register.en);
    expect(lastReply(u)).toBe(kmoneyOffer('en'));
    programme('false');
    await tap(env, u, BUTTONS.complete.en);
    expect(lastReply(u)).toBe(offer('en'));
    expect(enrollment(u)).toBeUndefined();
    await tap(env, u, BUTTONS.complete.en);
    expect(enrollment(u)).toEqual({ ...ONE_PRICE, status: 'pending_payment' });
  });

  it.each(['false', 'true'])('agreed 3,000 ETB and has not paid (demonstration reset %s): the price stays and is what verification expects', async (reset) => {
    const u = '7939400007';
    await startIn(env, u, 'en', 'ref_CREATOR');
    await register(u);
    const agreed = { price_minor: 300000, pricing_basis: 'influencer1_link', affiliate_id: 'aff1' };
    expect(enrollment(u)).toEqual({ ...agreed, status: 'pending_payment' });
    programme('false');
    env = { ...env, DEMO_RESET_ON_START: reset };
    await command(env, u, '/start');
    if (reset === 'true') await tap(env, u, 'English');
    expect(lastReply(u)).toContain('3,000');
    await press(env, u, 'n:register');
    await press(env, u, 'n:confirm');
    expect(enrollment(u)).toEqual({ ...agreed, status: 'pending_payment' });
    expect(source(u)).toMatchObject({ acquisition_source: 'influencer1', attribution_affiliate_id: 'aff1' });
    await tap(env, u, BUTTONS.payinfo.en);
    expect(lastReply(u)).toContain('3,000');
    await submit(u, 'telebirr', 'typed', 'QA039DTB04');
    await received('telebirr', 'QA039DTB04', '3,000.00');
    expect(claim(u).status).toBe('approved');
    expect(influencerMoney()).toEqual({ commissions: 0, reportJobs: 0, mails: 0 });
  });
});

describe('039D: history, reports and switching back on', () => {
  it('earlier commissions, attribution and figures are unchanged; ordinary administrator messages continue; "true" brings the programme back', async () => {
    programme('true');
    const early = '7939400008';
    await startIn(env, early, 'en', 'ref_CREATOR');
    await register(early);
    await submit(early, 'telebirr', 'typed', 'QA039DTB05');
    await received('telebirr', 'QA039DTB05', '3,000.00');
    await processOutbox(env);
    expect(influencerMoney()).toEqual({ commissions: 1, reportJobs: 1, mails: 1 });
    const ledger = q('SELECT * FROM commission_earnings');
    const day = { start: T0 - 86400_000, end: T0 + 86400_000 };
    const figures = async () => computeAnalytics((await loadDataset(env.DB))!, day, {}, T0);
    const kmoney = (await figures()).byCategory.find((c) => c.category === 'influencer1_link');

    programme('false');
    const direct = '7939400009';
    await startIn(env, direct, 'en', 'ref_CREATOR');
    await register(direct);
    await submit(direct, 'telebirr', 'typed', 'QA039DTB06');
    await received('telebirr', 'QA039DTB06');
    await processOutbox(env);
    expect(claim(direct).status).toBe('approved');
    expect(influencerMoney()).toEqual({ commissions: 1, reportJobs: 1, mails: 1 });
    expect(q('SELECT * FROM commission_earnings')).toEqual(ledger);
    const f = await figures();
    expect(f.byCategory.find((c) => c.category === 'influencer1_link')).toEqual(kmoney);
    expect(f.byCategory.find((c) => c.category === 'client_ads')).toMatchObject({ registrationCompleted: 1, verified: 1, verifiedRevenueMinor: 315000, discountMinor: 15000 });
    expect(f.activity).toMatchObject({ verifiedPayments: 2, verifiedRevenueMinor: 615000 });
    const alerts = sent(ADMIN).length;
    await send('127', 'Dear QA Recipient, ETB 3,150.00 credited. Details follow.'); // unclear: the administrator is told, as before
    await processOutbox(env);
    expect(sent(ADMIN).length).toBeGreaterThan(alerts);
    env = { ...env, TELEGRAM_BOT_USERNAME: 'qa_fictional_bot' };
    await command(env, ADMIN, '/affiliate_links');
    expect(lastReply(ADMIN)).toMatch(/influencer program is off[\s\S]*ref_CREATOR/);
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Influencer program: Disabled');

    programme('true');
    const late = '7939400010';
    await startIn(env, late, 'en', 'ref_CREATOR');
    await tap(env, late, BUTTONS.register.en);
    expect(lastReply(late)).toBe(kmoneyOffer('en'));
    await tap(env, late, BUTTONS.complete.en);
    expect(enrollment(late)).toMatchObject({ price_minor: 300000, pricing_basis: 'influencer1_link', affiliate_id: 'aff1' });
    await submit(late, 'telebirr', 'typed', 'QA039DTB07');
    await received('telebirr', 'QA039DTB07', '3,000.00');
    await processOutbox(env);
    expect(influencerMoney()).toEqual({ commissions: 2, reportJobs: 2, mails: 2 });
    const asked = '7939400011';
    await startIn(env, asked, 'en');
    await tap(env, asked, BUTTONS.register.en);
    expect(lastReply(asked)).toBe(t('en', 'register_needs_source'));
  });

  it('daily mode: no report is generated or sent while off, and a queued one waits', async () => {
    programme('true');
    env = { ...env, INFLUENCER_REPORT_MODE: 'daily' };
    clock.now = () => T0 + 86400_000;
    expect(await generateDailyReports(env)).toBeGreaterThan(0);
    const before = q('SELECT count(*) n, group_concat(status) s FROM influencer_reports');
    programme('false');
    clock.now = () => T0 + 2 * 86400_000;
    expect(await generateDailyReports(env)).toBe(0);
    expect(await deliverDailyReports(env)).toEqual({ delivered: 0, failed: 0 });
    expect(q('SELECT count(*) n, group_concat(status) s FROM influencer_reports')).toEqual(before);
    expect(mockEmail.sent).toHaveLength(0);
    programme('true');
    expect((await deliverDailyReports(env)).delivered).toBeGreaterThan(0);
  });
});

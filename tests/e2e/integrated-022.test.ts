// MC-INTEGRATED-RELEASE-022: manual CBE verification (A), the stale pending notice (C) and PDF intake (OFF by default).
// Staging-parity configuration as in payment-audit-013. FICTIONAL evidence, in-memory database, mock Telegram, synthetic
// device key, mocked Mistral. Nothing live, nothing billed, nothing sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { tryMatchClaim } from '../../apps/worker/src/payments/index.ts';
import { holdChat, releaseChat, withHoldScope } from '../../apps/worker/src/telegram/customer.ts';
import { TelegramApiError } from '../../apps/worker/src/telegram/client.ts';
import { createPoller } from '../../services/receipt-processor/poller.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
import { ADMIN, call, command, inviteLinkFor, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { cbeSms } from '../fixtures/cbe-enrichment.ts';
import { CBE_MD, cbeAnn, TB_MD, tbAnn, type Ann } from '../fixtures/mistral-012.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const PDF = new TextEncoder().encode('%PDF-1.7\n% fictional\n');
const OWNER = '9100001';
const REV = '9100002';
const REV2 = '9100003';
const SUP = '9100004';
const VIEW = '9100005';
const STAGING: Partial<Env> = {
  DEMO_RESET_ON_START: 'false',
  ALLOW_SYNTHETIC_EVENTS: 'false',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  REFERENCE_REDEMPTION: 'true',
  MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  RECEIPT_PROCESSOR_TOKEN: TOKEN,
  INFLUENCER_2_NAME: 'Bertemios',
  PDF_RECEIPT_ENABLED: 'false', // the shipped default
  DASHBOARD_ROLES: `${OWNER}:owner,${REV}:reviewer,${REV2}:reviewer,${SUP}:support,${VIEW}:viewer`,
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number | null)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const money = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
const texts = (u: string) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u).map((c) => String(c.params.text));
const at = (ms: number) => (clock.now = () => T0 + ms);
async function boot(over: Partial<Env> = {}) {
  ({ env, db } = makeEnv({ ...STAGING, ...over }));
  phone = await pairDevice(env);
}
beforeEach(() => boot());

// ---- customer, phone, processor (same requests as the real clients) --------------------------------------------------
async function register(u: string, how: 'kmoney' | 'bertemios' | 'direct' = 'kmoney', lang: 'en' | 'am' = 'en') {
  await startIn(env, u, lang, how === 'kmoney' ? 'ref_CREATOR' : undefined);
  await tap(env, u, BUTTONS.register[lang]);
  if (how !== 'kmoney') await tap(env, u, how === 'bertemios' ? 'Bertemios' : 'M_S Trading');
  await tap(env, u, BUTTONS.complete[lang]);
}
const choose = async (u: string, lang: 'en' | 'am', provider: 'CBE' | 'telebirr') => {
  let labels = lastButtons(u).map(([l]) => l);
  if (labels.includes(BUTTONS.manual[lang])) return; // still on the receipt step (e.g. after a refused file)
  if (!labels.includes(BUTTONS.receipt[lang]) && !labels.includes(BUTTONS.receipt_again[lang]) && labels.includes(BUTTONS.menu[lang])) {
    await tap(env, u, BUTTONS.menu[lang]);
    labels = lastButtons(u).map(([l]) => l);
  }
  await tap(env, u, [BUTTONS.receipt[lang], BUTTONS.receipt_again[lang]].find((l) => labels.includes(l)) ?? BUTTONS.receipt[lang]);
  await tap(env, u, provider);
};
async function typeReference(u: string, provider: 'CBE' | 'telebirr', ref: string, lang: 'en' | 'am' = 'en') {
  await choose(u, lang, provider);
  await command(env, u, ref);
}
let seq = 0;
async function sendFile(u: string, provider: 'CBE' | 'telebirr', file: 'photo' | 'pdf' | 'pdf-named-image' | 'photo-with-pdf-bytes', lang: 'en' | 'am' = 'en') {
  await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH); // the processor is up
  await choose(u, lang, provider);
  const id = `f-${++seq}`;
  const bytes = file === 'pdf' || file === 'photo-with-pdf-bytes' ? PDF : PNG;
  mockTelegram.files.set(id, new Uint8Array(bytes));
  const doc = (mime: string, name: string) => ({ document: { file_id: id, file_unique_id: id, file_size: bytes.length, mime_type: mime, file_name: name } });
  const msg = file === 'pdf' ? doc('application/pdf', 'receipt.pdf') : file === 'pdf-named-image' ? doc('image/png', 'receipt.pdf') : { photo: [{ file_id: id, file_unique_id: id, file_size: bytes.length, width: 900, height: 700 }] };
  await webhook(env, { message: { ...msg, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  return id;
}
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...AUTH, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
function readReceipts(ann: Ann, md: string) {
  const now = () => clock.now();
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(ann) }), { status: 200 }));
  const managed = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', now, sleep: async () => {}, fetchImpl });
  const reader = createRoutedReader({ local: { read: vi.fn(async () => ({ ok: false, error: 'unreadable' })), close: async () => {} }, managed, now });
  return { run: createPoller({ api, reader, now, sleep: async () => {}, once: true }).run(), fetchImpl };
}
const cbeMerchantSms = (o: Parameters<typeof cbeSms>[0] = {}) =>
  sendEvents(env, phone, [{ eventId: `sms-cbe-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ amount: '3,000.00', ...o }) }]);
const telebirrSms = (ref: string, amount = '3,000.00') =>
  sendEvents(env, phone, [{ eventId: `sms-tb-${++seq}-${ref}`, type: 'sms_raw', sender: '127', parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(),
    body: `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom` }]);
async function linkTelebirrPhone() {
  await telebirrSms('QASETUP001', '10.00');
  const { id } = q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`);
  await command(env, ADMIN, `/associate ${id} telebirr merchant app, 11 Dec, 10 birr test payment`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}

// ---- dashboard -------------------------------------------------------------------------------------------------------
async function session(tgId: string) {
  const code = await createLoginCode(env.DB, tgId);
  const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, env);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const dash = (cookie: string, method: string, path: string, body?: unknown) => call(env, method, `/dashboard/api${path}`, body, cookie);
async function manualOn() {
  const owner = await session(OWNER);
  expect((await dash(owner, 'POST', '/cbe/mode', { manual: true })).status).toBe(200);
  return owner;
}
const claimOf = (u: string) => q<{ id: string; status: string; route: string | null; queued_at: string | null; reopened_from: string | null; review_reason: string | null }>(
  `SELECT p.id, p.status, p.route, p.queued_at, p.reopened_from, p.review_reason FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = ? ORDER BY p.rowid DESC LIMIT 1`, u);
const FT = 'FT26SYN0001A';
const verifyBody = (o: Record<string, unknown> = {}) => ({ smsCandidateId: null, reference: FT, amount: '3,000.00', currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', transactionAt: new Date(T0).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true, ...o });
const smsId = () => q<{ id: string }>(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid DESC LIMIT 1`).id;

describe('023: manual CBE evidence lifecycle (MC-RELEASE-022-FINAL-CORRECTIONS-023 §2)', () => {
  const DAY = 86_400_000;
  const open = async (u: string) => {
    await register(u);
    await typeReference(u, 'CBE', FT);
    return claimOf(u);
  };
  const noMoney = () => {
    expect(money()).toEqual({ credits: 0, alloc: 0, ent: 0, comm: 0, paid: 0 });
    expect(n(`outbox WHERE kind = 'issue_invite'`)).toBe(0);
  };

  it('a case waits past 120 s, 24 h and the raw-text retention; after it, the retained provenance verifies only beside a fresh statement', async () => {
    await manualOn();
    const u = '7923000001';
    const c = await open(u);
    await cbeMerchantSms();
    const sms = smsId();
    expect(q(`SELECT reference_norm FROM sms_candidates WHERE id = ?`, sms)).toEqual({ reference_norm: null }); // a CBE SMS prints no FT: still a candidate
    for (const t of [121_000, DAY + 1_000]) {
      at(t);
      await runScheduled(env, '*/1 * * * *');
      expect(claimOf(u)).toMatchObject({ status: 'pending', route: 'manual', queued_at: c.queued_at });
    }
    // 024: the reviewer reserves the SMS for this case inside its 30 days; the text still ends on day 30, the facts stay.
    const early = await session(REV);
    await dash(early, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    expect((await dash(early, 'POST', `/cbe/sms/${sms}/reserve`, { claimId: c.id, action: 'reserve' })).status).toBe(200);
    expect(((await dash(early, 'GET', `/cbe/sms/${sms}`)).json as { body: unknown }).body).toEqual(expect.stringContaining('ETB 3,000.00'));
    at(31 * DAY);
    await runScheduled(env, '*/1 * * * *');
    expect(claimOf(u)).toMatchObject({ status: 'pending', queued_at: c.queued_at }); // never rejected because storage purged
    expect(texts(u).some((m) => /timed out|could not be verified/i.test(m))).toBe(false);
    const rev = await session(REV);
    const st = (await dash(rev, 'GET', '/cbe/state')).json as { queue: { id: string; state: string; priority: string }[]; sms: { id: string; has_text: number; selection: string }[] };
    expect(st.queue[0]).toMatchObject({ id: c.id, priority: 'critical' });
    expect(st.sms.find((s) => s.id === sms)).toMatchObject({ has_text: 0 });
    expect(((await dash(rev, 'GET', `/cbe/sms/${sms}`)).json as { body: unknown; officialReceiptUrl: unknown })).toMatchObject({ body: null, officialReceiptUrl: null });
    await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    expect((await dash(rev, 'POST', `/cbe/sms/${sms}/reserve`, { claimId: c.id, action: 'reserve' })).status).toBe(200);
    // The receipt link went with the text: SMS + official receipt is refused; the time check uses the payment time, not today.
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: sms }))).json).toEqual({ error: 'evidence_text_expired' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: sms, evidenceSource: 'sms_and_statement', transactionAt: new Date(T0 + 3 * 3_600_000).toISOString() }))).json).toEqual({ error: 'sms_time_mismatch' });
    noMoney();
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: sms, evidenceSource: 'sms_and_statement' }))).json).toMatchObject({ ok: true });
    expect(money()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(q(`SELECT evidence_source, sms_candidate_id FROM manual_verifications`)).toEqual({ evidence_source: 'sms_and_statement', sms_candidate_id: sms });
    await processOutbox(env);
    expect(n(`outbox WHERE kind = 'issue_invite'`)).toBe(1);
  });

  it('no merchant SMS and no device credit: a statement checkbox or the reviewer alone never approves; the case stays open and escalates', async () => {
    await manualOn();
    const u = '7923000002';
    const c = await open(u);
    const rev = await session(REV);
    await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    for (const evidenceSource of ['statement', 'sms_and_statement', 'sms_and_official_receipt'])
      expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ evidenceSource }))).json).toEqual({ error: 'sms_required' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: 'sc_missing00000', evidenceSource: 'sms_and_statement' }))).json).toEqual({ error: 'sms_not_available' });
    noMoney();
    expect(n(`audit_log WHERE action = 'manual_verify_refused'`)).toBe(4);
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/escalate`, { note: 'no merchant SMS: owner to obtain a fresh statement' })).status).toBe(200);
    expect(q(`SELECT status, manual_state FROM payment_claims WHERE id = ?`, c.id)).toEqual({ status: 'pending', manual_state: 'escalated' });
  });

  it('expired text without a captured amount, wrong SMS amount/account, late payment: refused with nothing written', async () => {
    await manualOn();
    const u = '7923000003';
    const c = await open(u);
    await cbeMerchantSms({ amount: '2,500.00' });
    const low = smsId();
    await cbeMerchantSms({ receiver: '7777' });
    const other = smsId();
    await cbeMerchantSms();
    const good = smsId();
    const rev = await session(REV);
    await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: low }))).json).toEqual({ error: 'sms_amount_mismatch' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: other }))).json).toEqual({ error: 'sms_account_mismatch' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: good, transactionAt: new Date(T0 - 3 * 3_600_000).toISOString() }))).json).toEqual({ error: 'outside_payment_window' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: good, transactionAt: new Date(T0 + 80 * 3_600_000).toISOString() }))).json).toEqual({ error: 'outside_payment_window' });
    // Text expired and no structured amount captured (incomplete parse): nothing left to confirm independently.
    db.raw.prepare(`UPDATE sms_candidates SET body = NULL, amount_minor = NULL WHERE id = ?`).run(good);
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: good, evidenceSource: 'sms_and_statement' }))).json).toEqual({ error: 'evidence_text_expired' });
    noMoney();
    expect(claimOf(u)).toMatchObject({ status: 'pending' });
  });

  it('the phone side: OTP, unauthorized sender and content-free "unparsed"/ambiguous notices never become candidates or credits', async () => {
    const before = n('sms_candidates');
    const r = await sendEvents(env, phone, [
      { eventId: 'otp-0000001', type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: 'Your OTP code is 123456 for ETB 3,000.00. Do not share it.' },
      { eventId: 'other-000001', type: 'sms_raw', sender: 'NOTCBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ amount: '3,000.00' }) },
      { eventId: 'unparsed-0001', type: 'unparsed', provider: 'cbe', occurredAt: new Date(clock.now() - 5_000).toISOString() },
    ]);
    expect(JSON.stringify(r)).toMatch(/not_payment_message/);
    expect(JSON.stringify(r)).toMatch(/sender_not_authorized/);
    expect(n('sms_candidates')).toBe(before);
    expect(n('incoming_credits')).toBe(0);
    expect(n(`audit_log WHERE action = 'unparsed_sms'`)).toBe(1); // diagnostics only: time and provider, no content
  });
});

describe('A: manual CBE verification (MC-CBE-MANUAL-BACKUP-001)', () => {
  it('off by default: a CBE claim takes the automatic path, exactly as before', async () => {
    await register('7922000001');
    await typeReference('7922000001', 'CBE', FT);
    expect(claimOf('7922000001')).toMatchObject({ status: 'pending', route: 'auto' });
    expect(texts('7922000001')).not.toContain(t('en', 'claim_manual'));
  });

  it('all three funnels, English and Amharic, typed reference: queued for review with one notice and no automatic matching or enrichment', async () => {
    await manualOn();
    const users = [['7922000011', 'kmoney', 'en'], ['7922000012', 'kmoney', 'am'], ['7922000013', 'bertemios', 'en'], ['7922000014', 'bertemios', 'am'], ['7922000015', 'direct', 'en'], ['7922000016', 'direct', 'am']] as const;
    for (const [i, [u, how, lang]] of users.entries()) {
      await register(u, how, lang);
      await typeReference(u, 'CBE', `FT26SYN00${10 + i}A`, lang);
      expect(claimOf(u)).toMatchObject({ status: 'pending', route: 'manual' });
      expect(texts(u).filter((x) => x === t(lang, 'claim_manual'))).toHaveLength(1);
    }
    await cbeMerchantSms();
    const lease = await api('/receipts/jobs/lease', { method: 'POST' });
    expect(lease.headers.get('x-enrichment-due')).toBeNull(); // no enrichment request in manual mode
    expect((await api('/receipts/enrichment/lease', { method: 'POST' })).status).toBe(204);
    expect(money().alloc).toBe(0);
  });

  it('manual mode accepts CBE claims even while automatic CBE is not ready', async () => {
    await boot({ AUTO_MATCH_CBE_ENABLED: 'false' });
    await manualOn();
    await register('7922000017');
    await typeReference('7922000017', 'CBE', FT);
    expect(claimOf('7922000017')).toMatchObject({ status: 'pending', route: 'manual' });
  });

  it('a screenshot is queued too; Mistral reads it for the reviewer but nothing is approved from it', async () => {
    await manualOn();
    await register('7922000021', 'kmoney', 'am');
    await sendFile('7922000021', 'CBE', 'photo', 'am');
    const r = readReceipts(cbeAnn(), CBE_MD);
    await r.run;
    expect(claimOf('7922000021')).toMatchObject({ status: 'pending', route: 'manual' });
    await processOutbox(env);
    expect(texts('7922000021').filter((x) => x === t('am', 'claim_manual'))).toHaveLength(1);
    expect(money().alloc).toBe(0);
  });

  it('no maximum wait: still open after 2 minutes and 24 hours; ages and priority at 4:59, 5:00, 5:01, 15:00 and 24h; one internal alert', async () => {
    await manualOn();
    await register('7922000031');
    await typeReference('7922000031', 'CBE', FT);
    const ages: [number, string, string][] = [[119_000, 'normal', 'queued'], [120_000, 'normal', 'waiting_evidence'], [299_000, 'normal', 'waiting_evidence'], [300_000, 'high', 'waiting_evidence'], [301_000, 'high', 'waiting_evidence'], [900_000, 'critical', 'waiting_evidence'], [86_400_000, 'critical', 'waiting_evidence'], [90_000_000, 'critical', 'waiting_evidence']];
    for (const [ms, priority, state] of ages) {
      at(ms);
      await runScheduled(env, '*/1 * * * *');
      const s = (await dash(await session(OWNER), 'GET', '/cbe/state')).json as { queue: { ageMs: number; priority: string; state: string }[] }; // sessions expire; sign in again
      expect(s.queue[0]).toMatchObject({ ageMs: ms, priority, state });
    }
    expect(claimOf('7922000031').status).toBe('pending'); // never expired by the 120-second rule
    expect(texts('7922000031')).not.toContain(t('en', 'verification_timeout'));
    expect(n(`outbox WHERE dedupe_key LIKE 'alert:manual-aged:%' OR dedupe_key LIKE '%manual-aged:%'`)).toBe(1);
  });

  it('verify: lease, reserve the SMS, server-side checks, one allocation, entitlement, invite and Kmoney commission; double clicks and a second reviewer change nothing', async () => {
    await manualOn();
    const u = '7922000041';
    await register(u);
    await typeReference(u, 'CBE', FT);
    await cbeMerchantSms();
    const rev = await session(REV);
    const rev2 = await session(REV2);
    const id = claimOf(u).id;
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId() }))).json).toEqual({ error: 'lease_required' });
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev2, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(409);
    expect((await dash(rev2, 'POST', `/cbe/sms/${smsId()}/reserve`, { claimId: id, action: 'reserve' })).json).toEqual({ error: 'lease_required' });
    expect((await dash(rev, 'POST', `/cbe/sms/${smsId()}/reserve`, { claimId: id, action: 'reserve' })).status).toBe(200);
    // Wrong facts are refused on the server, whatever the page sent.
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId(), amount: '2,999.00' }))).json).toEqual({ error: 'insufficient_amount' });
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId(), amount: '3,005.75' }))).json).toEqual({ error: 'overpayment' });
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId(), receiverSuffix: '9999' }))).json).toEqual({ error: 'wrong_receiving_account' });
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId(), currency: 'USD' }))).status).toBe(400);
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId(), reference: 'FT26OTHER01A' }))).json).toEqual({ error: 'reference_mismatch' });
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId(), statusWord: 'Failed' }))).json).toEqual({ error: 'failed_payment' });
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId(), confirmIndependent: false }))).status).toBe(400);
    expect(money().alloc).toBe(0);
    const ok = await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId() }));
    expect(ok.json).toMatchObject({ ok: true });
    const again = await dash(rev, 'POST', `/cbe/claims/${id}/verify`, verifyBody({ smsCandidateId: smsId() }));
    expect(again.status).toBe(409);
    expect(money()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 });
    expect(q(`SELECT commission_minor FROM commission_earnings`)).toEqual({ commission_minor: 50000 });
    expect(q(`SELECT method, actor FROM allocations`)).toEqual({ method: 'manual', actor: `tg:${REV}` });
    expect(q(`SELECT verification_status, credit_id IS NOT NULL used FROM sms_candidates WHERE id = ?`, smsId())).toEqual({ verification_status: 'accepted', used: 1 });
    expect(n('manual_verifications')).toBe(1);
    await processOutbox(env);
    expect(inviteLinkFor(u)).toMatch(/^https:\/\/t\.me\/\+mock/);
    expect(n(`outbox WHERE kind = 'issue_invite'`)).toBe(1);
    // The consumed SMS is read-only in the list and absent from suggestions.
    const s = (await dash(rev, 'GET', '/cbe/state')).json as { queue: unknown[]; sms: { selection: string }[] };
    expect(s.queue).toHaveLength(0);
    expect(s.sms[0]!.selection).toBe('consumed');
    expect(n(`audit_log WHERE action IN ('manual_case_taken', 'merchant_sms_reserved', 'manual_verify_refused', 'payment_allocated')`)).toBeGreaterThanOrEqual(4);
  });

  it('transaction already used and an automatic/manual race: the second customer never gets the payment; neutral wording', async () => {
    await manualOn();
    await register('7922000051');
    await register('7922000052');
    await typeReference('7922000051', 'CBE', FT);
    const rev = await session(REV);
    const first = claimOf('7922000051').id;
    expect(await tryMatchClaim(env, first)).toBe('manual'); // the automatic matcher leaves manual cases alone
    await cbeMerchantSms();
    await dash(rev, 'POST', `/cbe/claims/${first}/lease`, { action: 'take' });
    expect((await dash(rev, 'POST', `/cbe/claims/${first}/verify`, verifyBody({ smsCandidateId: smsId() }))).json).toMatchObject({ ok: true });
    await typeReference('7922000052', 'CBE', FT);
    const second = claimOf('7922000052').id;
    await dash(rev, 'POST', `/cbe/claims/${second}/lease`, { action: 'take' });
    expect((await dash(rev, 'POST', `/cbe/claims/${second}/verify`, verifyBody({ evidenceSource: 'statement' }))).json).toEqual({ error: 'transaction_already_used' });
    expect((await dash(rev, 'POST', `/cbe/claims/${second}/decision`, { code: 'transaction_already_used' })).status).toBe(200);
    await processOutbox(env);
    expect(texts('7922000052')).toContain(t('en', 'transaction_used'));
    expect(money().alloc).toBe(1);
  });

  it('payment not found needs a healthy-source confirmation; reopening waits 24 hours and keeps the original queue time; a clearer-receipt request reopens at once', async () => {
    await manualOn();
    const rev = await session(REV);
    await register('7922000061');
    await typeReference('7922000061', 'CBE', FT);
    const c1 = claimOf('7922000061');
    await dash(rev, 'POST', `/cbe/claims/${c1.id}/lease`, { action: 'take' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c1.id}/decision`, { code: 'payment_not_found' })).json).toEqual({ error: 'source_check_required' });
    expect((await dash(rev, 'POST', `/cbe/claims/${c1.id}/decision`, { code: 'payment_not_found', sourceHealthy: true })).status).toBe(200);
    await processOutbox(env);
    expect(texts('7922000061')).toContain(t('en', 'manual_not_found'));
    at(3_600_000);
    await typeReference('7922000061', 'CBE', FT);
    expect(lastReply('7922000061')).toMatch(/You can submit it again after/);
    expect(claimOf('7922000061').id).toBe(c1.id); // no new claim inside 24 hours
    at(86_400_000 + 1_000);
    await typeReference('7922000061', 'CBE', FT);
    expect(claimOf('7922000061')).toMatchObject({ route: 'manual', status: 'pending', reopened_from: c1.id, queued_at: c1.queued_at });
    // Clearer receipt requested: the customer can answer immediately; age keeps counting from the first submission.
    await register('7922000062');
    await typeReference('7922000062', 'CBE', 'FT26SYN0002B');
    const c2 = claimOf('7922000062');
    const rev1 = await session(REV); // a day later: a fresh dashboard session
    expect((await dash(rev1, 'POST', `/cbe/claims/${c2.id}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev1, 'POST', `/cbe/claims/${c2.id}/decision`, { code: 'resubmission_requested' })).status).toBe(200);
    await processOutbox(env);
    expect(texts('7922000062')).toContain(t('en', 'manual_resubmit'));
    await typeReference('7922000062', 'CBE', 'FT26SYN0002C');
    expect(claimOf('7922000062')).toMatchObject({ status: 'pending', reopened_from: c2.id, queued_at: c2.queued_at });
  });

  it('permissions: viewers and support agents cannot see the queue; reviewers cannot flip the switch; unchanged state answers 304', async () => {
    await manualOn();
    const [rev, sup, view] = [await session(REV), await session(SUP), await session(VIEW)];
    expect((await dash(view, 'GET', '/cbe/state')).status).toBe(403);
    expect((await dash(sup, 'GET', '/cbe/state')).status).toBe(403);
    expect((await dash(view, 'GET', '/customers')).status).toBe(403);
    expect((await dash(sup, 'GET', '/customers')).status).toBe(200);
    expect((await dash(rev, 'POST', '/cbe/mode', { manual: false })).status).toBe(403);
    const first = await app.request('/dashboard/api/cbe/state', { headers: { cookie: rev } }, env);
    const tag = first.headers.get('etag')!;
    at(2_000); // only ages moved
    expect((await app.request('/dashboard/api/cbe/state', { headers: { cookie: rev, 'if-none-match': tag } }, env)).status).toBe(304);
    await register('7922000071');
    await typeReference('7922000071', 'CBE', FT);
    expect((await app.request('/dashboard/api/cbe/state', { headers: { cookie: rev, 'if-none-match': tag } }, env)).status).toBe(200);
  });

  it('only the lease holder releases or escalates; raw text ends 30 days after arrival whatever the case; only a reserved SMS keeps its facts', async () => {
    await manualOn();
    await register('7922000081');
    await typeReference('7922000081', 'CBE', FT);
    await cbeMerchantSms();
    const unreserved = smsId();
    await cbeMerchantSms();
    const [rev, rev2] = [await session(REV), await session(REV2)];
    const id = claimOf('7922000081').id;
    await dash(rev, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' });
    await dash(rev, 'POST', `/cbe/sms/${smsId()}/reserve`, { claimId: id, action: 'reserve' });
    expect((await dash(rev2, 'POST', `/cbe/claims/${id}/lease`, { action: 'release' })).json).toEqual({ error: 'not_holder' });
    expect((await dash(rev2, 'POST', `/cbe/claims/${id}/escalate`, { note: 'not mine' })).json).toEqual({ error: 'lease_required' });
    expect(q(`SELECT reserved_by FROM sms_candidates WHERE id = ?`, smsId())).toEqual({ reserved_by: `tg:${REV}` });
    expect(q(`SELECT assigned_to FROM payment_claims WHERE id = ?`, id)).toEqual({ assigned_to: `tg:${REV}` });
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/escalate`, { note: 'amount unclear' })).status).toBe(200);
    // 024 retention: 30 x 24 h from first arrival (T0 - 5 s here), never extended by the case, the escalation or a reservation.
    const sms = smsId();
    at(29 * 86_400_000);
    await runScheduled(env, '*/1 * * * *');
    expect(q(`SELECT count(*) n, sum(body IS NOT NULL) txt FROM sms_candidates`)).toEqual({ n: 2, txt: 2 });
    const keeper = await session(OWNER); // escalation released the reservation: the owner takes the case and reserves the SMS again
    await dash(keeper, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' });
    expect((await dash(keeper, 'POST', `/cbe/sms/${sms}/reserve`, { claimId: id, action: 'reserve' })).status).toBe(200);
    // Past day 30 the text is never shown, even before the purge has run.
    at(30 * 86_400_000 + 1_000);
    const late = await session(OWNER);
    expect(((await dash(late, 'GET', `/cbe/sms/${sms}`)).json as { body: unknown; officialReceiptUrl: unknown })).toMatchObject({ body: null, officialReceiptUrl: null });
    expect(q<{ txt: number }>(`SELECT sum(body IS NOT NULL) txt FROM sms_candidates`).txt).toBe(2); // not purged yet: the read guard hid it
    await runScheduled(env, '*/1 * * * *');
    // The reserved SMS keeps only its captured facts; the unreserved one is gone; the case is untouched.
    expect(q(`SELECT id, body, amount_minor, account_ref IS NOT NULL acc, device_id IS NOT NULL dev FROM sms_candidates`)).toEqual({ id: sms, body: null, amount_minor: 300000, acc: 1, dev: 1 });
    expect(n(`sms_candidates WHERE id = '${unreserved}'`)).toBe(0);
    expect(claimOf('7922000081')).toMatchObject({ status: 'pending', route: 'manual' });
    // A repeated upload of the same SMS (same event id) never restarts the clock.
    const ev = q<{ event_id: string; device_id: string }>(`SELECT event_id, device_id FROM sms_candidates WHERE id = ?`, sms);
    await sendEvents(env, phone, [{ eventId: ev.event_id, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ amount: '3,000.00' }) }]);
    expect(q(`SELECT count(*) n, sum(body IS NOT NULL) txt FROM sms_candidates WHERE event_id = ?`, ev.event_id)).toEqual({ n: 1, txt: 0 });
    // Once the case closes, the normal purge removes the row.
    const owner = await session(OWNER);
    await dash(owner, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' });
    expect((await dash(owner, 'POST', `/cbe/claims/${id}/decision`, { code: 'payment_not_found', sourceHealthy: true })).status).toBe(200);
    await runScheduled(env, '*/1 * * * *');
    expect(n('sms_candidates')).toBe(0);
  });

  it('the customer list stays fast with 3,000 customers and pages by 50', async () => {
    const ins = db.raw.prepare(`INSERT INTO participants (id, telegram_user_id, created_at) VALUES (?, ?, ?)`);
    const enr = db.raw.prepare(`INSERT INTO enrollments (id, campaign_id, participant_id, price_minor, currency, status, web_key_hash, created_at, pricing_basis) VALUES (?, 'mc1', ?, 300000, 'ETB', 'pending_payment', ?, ?, 'influencer2')`);
    for (let i = 0; i < 3000; i++) { ins.run(`p_perf${i}`, String(8_000_000_000 + i), new Date(T0 - i * 1000).toISOString()); enr.run(`e_perf${i}`, `p_perf${i}`, `h${i}`, new Date(T0 - i * 1000).toISOString()); }
    const sup = await session(SUP);
    const t0 = performance.now();
    const r = await dash(sup, 'GET', '/customers?page=3');
    const s = await dash(sup, 'GET', '/customers?q=8000002999');
    expect(performance.now() - t0).toBeLessThan(1500);
    expect((r.json as { customers: unknown[]; more: boolean }).customers).toHaveLength(50);
    expect((s.json as { customers: { telegram_user_id: string }[] }).customers.map((c) => c.telegram_user_id)).toEqual(['8000002999']);
  });
});

describe('C: no stale "verifying" notice after verification or the invitation (MC-TELEGRAM-RACE-001)', () => {
  it('typed reference approved at once: the invitation is the only answer, no pending message before or after it', async () => {
    await linkTelebirrPhone();
    await register('7922000101');
    await telebirrSms('QAR022T001');
    await typeReference('7922000101', 'telebirr', 'QAR022T001');
    expect(claimOf('7922000101').status).toBe('approved');
    await processOutbox(env);
    at(10_000);
    await processOutbox(env);
    expect(inviteLinkFor('7922000101')).toBeTruthy();
    expect(texts('7922000101')).not.toContain(t('en', 'claim_received'));
  });

  it('screenshot approved while the processor reports: the queued pending notice is dropped, the invitation is sent', async () => {
    await linkTelebirrPhone();
    await register('7922000102');
    await telebirrSms('QAR022T002');
    await sendFile('7922000102', 'telebirr', 'photo');
    await readReceipts(tbAnn({ reference: 'QAR022T002', reference_visible_text: 'Transaction Number: QAR022T002' }), TB_MD.replace('QAS7K2M9PL', 'QAR022T002')).run;
    expect(claimOf('7922000102').status).toBe('approved');
    await processOutbox(env);
    at(10_000);
    await processOutbox(env);
    expect(inviteLinkFor('7922000102')).toBeTruthy();
    expect(texts('7922000102').filter((x) => x === t('en', 'claim_received'))).toHaveLength(0);
  });

  it('a pending notice queued before the SMS arrives is skipped at send time once the payment is verified', async () => {
    await linkTelebirrPhone();
    await register('7922000103');
    await sendFile('7922000103', 'telebirr', 'photo');
    await readReceipts(tbAnn({ reference: 'QAR022T003', reference_visible_text: 'Transaction Number: QAR022T003' }), TB_MD.replace('QAS7K2M9PL', 'QAR022T003')).run;
    expect(claimOf('7922000103').status).toBe('pending');
    await telebirrSms('QAR022T003'); // verified before the outbox ran
    expect(claimOf('7922000103').status).toBe('approved');
    await processOutbox(env);
    at(10_000);
    await processOutbox(env);
    expect(inviteLinkFor('7922000103')).toBeTruthy();
    expect(texts('7922000103').filter((x) => x === t('en', 'claim_received'))).toHaveLength(0);
  });

  it('the invitation waits while a reply to the same chat is in flight, then goes once', async () => {
    await linkTelebirrPhone();
    await register('7922000104');
    await telebirrSms('QAR022T004');
    await typeReference('7922000104', 'telebirr', 'QAR022T004');
    mockTelegram.calls.length = 0;
    db.raw.prepare(`UPDATE outbox SET status = 'pending', next_attempt_at = ? WHERE kind = 'issue_invite'`).run(new Date(T0).toISOString());
    await holdChat(env.DB, '7922000104').run();
    await processOutbox(env);
    expect(inviteLinkFor('7922000104')).toBeUndefined(); // deferred, not dropped
    at(31_000); // the hold lapses even if the reply never released it
    await processOutbox(env);
    expect(inviteLinkFor('7922000104')).toBeTruthy();
    expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink')).toHaveLength(1);
  });
});

describe('023: Telegram concurrency (MC-RELEASE-022-FINAL-CORRECTIONS-023 §4)', () => {
  const RECEIVED = t('en', 'claim_received');
  const order = (u: string) =>
    mockTelegram.calls
      .filter((c) => String(c.params.chat_id) === u || (c.method === 'createChatInviteLink'))
      .map((c) => (c.method === 'createChatInviteLink' ? 'invite' : String(c.params.text) === RECEIVED ? 'pending' : c.method === 'sendMessage' && /t\.me\/\+mock/.test(JSON.stringify(c.params)) ? 'invite_msg' : 'other'))
      .filter((x) => x !== 'other');
  const pendingScreenshot = async (u: string, ref: string) => {
    await register(u);
    await sendFile(u, 'telebirr', 'photo');
    await readReceipts(tbAnn({ reference: ref, reference_visible_text: `Transaction Number: ${ref}` }), TB_MD.replace('QAS7K2M9PL', ref)).run;
    expect(claimOf(u).status).toBe('pending');
  };

  it('a pending notice already in flight with a slow Telegram: the invitation waits for it and follows; one link, one allocation', async () => {
    await linkTelebirrPhone();
    const u = '7923000201';
    await pendingScreenshot(u, 'QAR023T201');
    mockTelegram.calls.length = 0;
    let reached!: () => void;
    let release!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    const open = new Promise<void>((r) => (release = r));
    mockTelegram.gate = async (m, p) => {
      if (m === 'sendMessage' && String(p.chat_id) === u && String(p.text) === RECEIVED) { reached(); await open; }
    };
    const first = processOutbox(env); // renders "being verified" while still true, then waits on Telegram
    await atGate;
    await telebirrSms('QAR023T201'); // the payment is verified while that message is in flight
    expect(claimOf(u).status).toBe('approved');
    await processOutbox(env); // a concurrent run (cron) finds the invitation: it must wait behind the in-flight message
    expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink')).toHaveLength(0);
    release();
    await first;
    at(10_000);
    await processOutbox(env);
    expect(order(u)).toEqual(['pending', 'invite', 'invite_msg']); // never "being verified" after the invitation
    expect(money()).toMatchObject({ alloc: 1, ent: 1 });
  });

  it('two outbox runs at once (cron + waitUntil) handle the invitation once; an already-paid customer gets no pending message', async () => {
    await linkTelebirrPhone();
    const u = '7923000202';
    await register(u);
    await telebirrSms('QAR023T202');
    await typeReference(u, 'telebirr', 'QAR023T202');
    db.raw.prepare(`UPDATE outbox SET status = 'pending', next_attempt_at = ?, sending_until = NULL WHERE kind = 'issue_invite'`).run(new Date(T0).toISOString());
    mockTelegram.calls.length = 0;
    at(5_000);
    await Promise.all([processOutbox(env), processOutbox(env)]);
    expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink')).toHaveLength(1);
    expect(lastButtons(u).map(([l]) => l)).not.toContain(BUTTONS.receipt.en); // paid: no receipt step is offered
    await command(env, u, 'QAR023T202'); // the same reference typed again after payment
    await processOutbox(env);
    expect(texts(u)).not.toContain(RECEIVED);
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1 });
  });

  it("an earlier attempt's retried notice is never sent for a later attempt (scoped to its own claim)", async () => {
    const u = '7923000203';
    await pendingScreenshot(u, 'QAR023T203');
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && String(p.chat_id) === u && String(p.text) === RECEIVED ? new TelegramApiError('sendMessage', 'Too Many Requests', 429) : undefined);
    await processOutbox(env); // the first "being verified" fails and waits for a retry
    mockTelegram.fail = null;
    db.raw.prepare(`UPDATE outbox SET next_attempt_at = ? WHERE dedupe_key LIKE 'claim:%'`).run(new Date(T0 + 600_000).toISOString());
    at(121_000);
    await runScheduled(env, '*/1 * * * *'); // the attempt ends at its deadline
    expect(claimOf(u).status).not.toBe('pending');
    await typeReference(u, 'telebirr', 'QAR023T2B3'); // a new attempt: its own inline "being verified"
    expect(claimOf(u).status).toBe('pending');
    const before = texts(u).filter((x) => x === RECEIVED).length;
    at(601_000);
    await processOutbox(env);
    expect(texts(u).filter((x) => x === RECEIVED).length).toBe(before);
    expect(q(`SELECT status FROM outbox WHERE dedupe_key LIKE 'claim:%'`)).toEqual({ status: 'skipped' });
  });

  it('manual approval while the "awaiting review" notice is still queued: the notice is dropped, one invitation', async () => {
    await manualOn();
    const u = '7923000204';
    await register(u);
    await typeReference(u, 'CBE', FT);
    const c = claimOf(u);
    await cbeMerchantSms();
    // An awaiting-review notice for this attempt that has not gone out yet (as a finished screenshot would queue it).
    db.raw.prepare(`INSERT INTO outbox (id, kind, dedupe_key, payload, status, next_attempt_at, created_at, chat_id) VALUES ('o_manualnote01', 'customer', 'claim:manual-test', ?, 'pending', ?, ?, ?)`)
      .run(JSON.stringify({ chatId: u, view: 'claim_manual', claimId: c.id }), new Date(T0).toISOString(), new Date(T0).toISOString(), u);
    const rev = await session(REV);
    await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    const before = texts(u).filter((x) => x === t('en', 'claim_manual')).length; // the inline answer at submission is kept
    expect(before).toBe(1);
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/verify`, verifyBody({ smsCandidateId: smsId() }))).json).toMatchObject({ ok: true });
    await processOutbox(env);
    expect(texts(u).filter((x) => x === t('en', 'claim_manual')).length).toBe(before);
    expect(q(`SELECT status FROM outbox WHERE id = 'o_manualnote01'`)).toEqual({ status: 'skipped' });
    expect(mockTelegram.calls.filter((c2) => c2.method === 'createChatInviteLink')).toHaveLength(1);
  });

  it('an invitation that fails is retried without a second allocation; the customer gets one link', async () => {
    await linkTelebirrPhone();
    const u = '7923000205';
    await register(u);
    await telebirrSms('QAR023T205');
    let failOnce = true;
    mockTelegram.fail = (m) => (m === 'createChatInviteLink' && failOnce ? ((failOnce = false), new TelegramApiError('createChatInviteLink', 'Internal Server Error', 500)) : undefined);
    await typeReference(u, 'telebirr', 'QAR023T205');
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeUndefined();
    at(10 * 60_000);
    await processOutbox(env);
    expect(inviteLinkFor(u)).toMatch(/^https:\/\/t\.me\/\+mock/);
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1 });
    expect(n(`outbox WHERE kind = 'issue_invite'`)).toBe(1);
    expect(texts(u)).not.toContain(RECEIVED);
  });

  it("an unrelated reply to the same customer does not free another request's hold (holds are per request)", async () => {
    await linkTelebirrPhone();
    const u = '7923000206';
    await register(u);
    await telebirrSms('QAR023T206');
    await typeReference(u, 'telebirr', 'QAR023T206');
    db.raw.prepare(`UPDATE outbox SET status = 'pending', next_attempt_at = ?, sending_until = NULL WHERE kind = 'issue_invite'`).run(new Date(T0).toISOString());
    mockTelegram.calls.length = 0;
    await withHoldScope(async () => {
      await holdChat(env.DB, u).run(); // request A: its reply is still being sent
      await command(env, u, 'hello'); // request B (same customer) answers and releases only its own holds
      await processOutbox(env);
      expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink')).toHaveLength(0);
      await releaseChat(env.DB, u); // A finished
    });
    at(5_000);
    await processOutbox(env);
    expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink')).toHaveLength(1);
  });
});

describe('PDF intake control (PDF_RECEIPT_ENABLED, default OFF)', () => {
  const nothing = () => ({ jobs: n('receipt_jobs'), claims: n('payment_claims'), downloads: mockTelegram.calls.filter((c) => c.method === 'getFile').length });
  it('a PDF is refused before download: localized message, no job, no claim, no OCR; the prompt does not ask for PDFs', async () => {
    for (const lang of ['en', 'am'] as const) {
      await boot();
      const u = lang === 'en' ? '7922000201' : '7922000202';
      await register(u, 'kmoney', lang);
      await choose(u, lang, 'telebirr');
      expect(lastReply(u)).not.toMatch(/PDF/);
      const id = `pdf-${lang}`;
      mockTelegram.files.set(id, PDF);
      await webhook(env, { message: { document: { file_id: id, file_unique_id: id, file_size: PDF.length, mime_type: 'application/pdf', file_name: 'r.pdf' }, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
      expect(lastReply(u)).toBe(t(lang, 'pdf_not_supported'));
      expect(nothing()).toEqual({ jobs: 0, claims: 0, downloads: 0 });
    }
  });
  it('a PDF named as an image, or PDF bytes sent as a photo, are blocked too; the screenshot and typed paths keep working', async () => {
    await register('7922000203');
    await sendFile('7922000203', 'telebirr', 'pdf-named-image');
    expect(lastReply('7922000203')).toBe(t('en', 'pdf_not_supported'));
    expect(n('receipt_jobs')).toBe(0);
    await sendFile('7922000203', 'telebirr', 'photo-with-pdf-bytes');
    const r = readReceipts(tbAnn(), TB_MD);
    await r.run;
    expect(r.fetchImpl).not.toHaveBeenCalled(); // nothing reached OCR
    expect(q(`SELECT status, error FROM receipt_jobs`)).toEqual({ status: 'failed', error: 'pdf_disabled' });
    await processOutbox(env);
    expect(texts('7922000203')).toContain(t('en', 'pdf_not_supported'));
    expect(n('payment_claims')).toBe(0);
    // Screenshot and typed reference still work with PDF off.
    await linkTelebirrPhone();
    await telebirrSms('QAR022P001');
    await typeReference('7922000203', 'telebirr', 'QAR022P001');
    expect(claimOf('7922000203').status).toBe('approved');
  });
  it('enabled explicitly, PDFs are accepted as before', async () => {
    await boot({ PDF_RECEIPT_ENABLED: 'true' });
    await register('7922000204');
    await sendFile('7922000204', 'telebirr', 'pdf');
    expect(n('receipt_jobs')).toBe(1);
  });
});

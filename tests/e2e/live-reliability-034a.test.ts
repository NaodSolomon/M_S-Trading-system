// MC-FINAL-INTEGRATION-AND-LIVE-RELIABILITY-034A. (1) The two production SMS wordings of 17 Dec 2026 (sanitized, FICTIONAL
// names, numbers, tokens and links) through the real Worker path: signed upload -> screening -> extraction -> candidate ->
// account link -> credit (Telebirr) or official-receipt enrichment -> credit (CBE) -> claim -> allocation. (2) The owner's
// Testing tools reset: every server-side gate, and that payments, references, evidence and devices survive it.
// In-memory database; mock Telegram; the CBE transaction-detail response is mocked. No bank, Telegram, Mistral or email
// service is contacted, and the fixture links are never fetched.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { createEnrichmentWorker, type Reader } from '../../services/receipt-processor/cbe-receipt.mjs';
import { ADMIN, call, command, lastButtons, lastReply, makeEnv, processOutbox, startIn, tap } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { transactionDetail } from '../fixtures/cbe-enrichment.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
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
  RECEIPT_PROCESSOR_TOKEN: TOKEN,
  INFLUENCER_2_NAME: 'Bertemios',
};
const NOW = Date.parse('2026-12-17T10:45:00.000Z'); // 13:45 in Addis Ababa, one minute after the fixture SMS
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const money = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
async function boot(over: Partial<Env> = {}) {
  ({ env, db } = makeEnv({ ...STAGING, ...over }));
  clock.now = () => NOW;
  phone = await pairDevice(env);
}
beforeEach(() => boot());

// ---- the exact production wordings (sanitized; fictional) --------------------------------------------------------------
const TELEBIRR = (ref = 'DLH4OT6UXC', amount = '3,150.00') =>
  `Dear TEST MERCHANT\nYou have received ETB ${amount} from Test Customer(2519****1234)  on 17/12/2026 13:44:33. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 3,276.85.\nThank you for using telebirr\nEthio telecom`;
const OFFICIAL = 'https://mbreciept.cbe.com.et/v2-FICTIONALTESTTOKEN';
const FEEDBACK = 'https://forms.gle/FICTIONALTEST';
const CBE = (token = 'v2-FICTIONALTESTTOKEN') =>
  `Dear TEST MERCHANT You have received ETB 3,150.00 from account 1****1234 (Test Customer) to your account 1****2065. Your current balance is ETB 3,206.94. Thanks for Banking with CBE. https://mbreciept.cbe.com.et/${token} for feedback: ${FEEDBACK}`;
let seq = 0;
const sms = (sender: '127' | 'CBE', body: string, device = phone, eventId = `sms-034a-${++seq}`) =>
  sendEvents(env, device, [{ eventId, type: 'sms_raw', sender, parts: 2, occurredAt: new Date(clock.now() - 27_000).toISOString(), body }]);
const lastCandidate = () => q<Record<string, unknown>>(`SELECT * FROM sms_candidates ORDER BY rowid DESC LIMIT 1`);

async function linkTelebirr(device = phone) {
  await sms('127', TELEBIRR('LINKTEST01', '10.00'), device);
  await command(env, ADMIN, `/associate ${lastCandidate().id} telebirr merchant app, 10 birr test payment checked on the statement`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}
async function register(u: string) {
  await startIn(env, u, 'en');
  await tap(env, u, 'Register Now');
  await tap(env, u, 'M_S Trading'); // 3,150 ETB in the seed
  await tap(env, u, 'Complete Registration');
}
async function typeReference(u: string, provider: 'CBE' | 'telebirr', ref: string) {
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt.en, BUTTONS.receipt_again.en, 'Try Again'].find((l) => labels.includes(l)) ?? BUTTONS.receipt.en);
  await tap(env, u, provider);
  await command(env, u, ref);
}
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...AUTH, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const noReader: Reader = { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} };
const pageRetrieve = vi.fn(async () => ({ ok: false, error: 'network' }));

describe('034A: the exact 17 Dec merchant SMS wordings, end to end', () => {
  it('Telebirr: extracted exactly (reference letters kept, principal not balance, payer number not an account); one credit; O and 0 are different references', async () => {
    await linkTelebirr();
    expect((await sms('127', TELEBIRR())).json.acks![0]).toMatchObject({ status: 'accepted' });
    expect(lastCandidate()).toMatchObject({ provider: 'telebirr', direction: 'incoming', amount_minor: 315000, currency: 'ETB', reference_norm: 'DLH4OT6UXC', account_ref: null, parse_status: 'extracted' });
    expect(q(`SELECT reference_norm, amount_minor, currency FROM incoming_credits WHERE reference_norm LIKE 'DLH4%'`)).toEqual({ reference_norm: 'DLH4OT6UXC', amount_minor: 315000, currency: 'ETB' });

    const wrong = '7990340001';
    await register(wrong);
    await typeReference(wrong, 'telebirr', 'DLH40T6UXC'); // digit zero: a different reference, never substituted
    expect(money()).toMatchObject({ alloc: 0, paid: 0 });
    const right = '7990340002';
    await register(right);
    await typeReference(right, 'telebirr', 'DLH4OT6UXC');
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    expect(q(`SELECT p.telegram_user_id tg FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE e.status = 'paid'`)).toEqual({ tg: right });
  });

  it('a re-paired phone without its account link: the same SMS is kept as a pending candidate and the owner is told; never a credit by itself', async () => {
    await linkTelebirr();
    const repaired = await pairDevice(env); // a new device id: no link
    expect((await sms('127', TELEBIRR('DLH4OT6UXD'), repaired)).json.acks![0]).toMatchObject({ status: 'accepted' });
    expect(lastCandidate()).toMatchObject({ device_id: repaired.id, parse_status: 'extracted', verification_status: 'pending', credit_id: null });
    expect(n(`incoming_credits WHERE reference_norm = 'DLH4OT6UXD'`)).toBe(0);
    expect(n(`outbox WHERE payload LIKE '%SMS payment candidate%'`)).toBeGreaterThan(0);
  });

  it('CBE: amount and receiving account read, no FT guessed, one enrichment job for the official link only (the feedback link is never read); the JSON makes one credit; a duplicate SMS is a duplicate', async () => {
    const urls: string[] = [];
    const detail = vi.fn(async (url: string) => {
      urls.push(url);
      return { ok: true, data: transactionDetail({ id: 'FT26SYN0034A', amountCredited: '3150.00', amountCreditedWithCurrency: 'ETB3150.00', debitAmount: '3150.00', amountDebited: '3151.20', amountDebitedWithCurrency: 'ETB3151.20', debitAccountHolder: 'Test Customer', debitAccountNo: '1********1234', dateTimes: ['2026-12-17T10:44:20Z'] }) };
    });
    const id = `sms-034a-cbe-${++seq}`;
    expect((await sms('CBE', CBE(), phone, id)).json.acks![0]).toMatchObject({ status: 'accepted' });
    const c = lastCandidate();
    expect(c).toMatchObject({ provider: 'cbe', direction: 'incoming', amount_minor: 315000, currency: 'ETB', account_ref: '2065', reference_norm: null, review_reason: 'reference_missing_or_ambiguous' });
    expect(n(`merchant_transactions WHERE sms_candidate_id = ?`, c.id as string)).toBe(1); // eligible for enrichment despite no printed FT
    expect((await sms('CBE', CBE(), phone, id)).json.acks![0]).toMatchObject({ status: 'duplicate' });
    expect(n('merchant_transactions')).toBe(1);

    await createEnrichmentWorker({ api, reader: noReader, retrieve: pageRetrieve as never, detail: detail as never, pageFallback: false }).runOnce();
    expect(urls).toEqual([OFFICIAL]); // the opaque token went only to the official receipt route; never the feedback link
    expect(pageRetrieve).not.toHaveBeenCalled();
    expect(q(`SELECT reference_norm, amount_minor, account_ref FROM incoming_credits WHERE provider = 'cbe'`)).toEqual({ reference_norm: 'FT26SYN0034A', amount_minor: 315000, account_ref: '2065' });
    expect(q(`SELECT reference_norm FROM merchant_transactions`)).toEqual({ reference_norm: 'FT26SYN0034A' }); // never the token

    const u = '7990340003';
    await register(u);
    await typeReference(u, 'CBE', 'FT26SYN0034A');
    expect(money()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 0, paid: 1 });
  });

  it('outgoing and one-time-code variants of the same senders never become credits', async () => {
    await linkTelebirr();
    const before = money().credits;
    await sms('127', TELEBIRR('DLH4OT6UXE').replace('You have received ETB 3,150.00 from', 'You have sent ETB 3,150.00 to'));
    await sms('127', 'Your telebirr verification code is 123456. Do not share it. ETB 0.00');
    expect(money().credits).toBe(before);
  });

  it('two genuine payments for one enrollment: one allocation, one entitlement, one invitation; the second credit stays available for reconciliation', async () => {
    await linkTelebirr();
    await sms('127', TELEBIRR('DLH4OT6UX1'));
    await sms('127', TELEBIRR('DLH4OT6UX2'));
    const u = '7990340004';
    await register(u);
    await typeReference(u, 'telebirr', 'DLH4OT6UX1');
    await processOutbox(env);
    expect(lastButtons(u).map(([l]) => l)).not.toContain(BUTTONS.receipt.en); // a paid customer is not asked to pay or claim again
    expect(money()).toMatchObject({ alloc: 1, ent: 1, paid: 1 });
    expect(n(`invites`)).toBe(1);
    expect(q(`SELECT status FROM incoming_credits WHERE reference_norm = 'DLH4OT6UX2'`)).toEqual({ status: 'available' }); // not discarded, not allocated
  });
});

// ---- Testing tools ------------------------------------------------------------------------------------------------------
async function session(tgId: string) {
  const code = await createLoginCode(env.DB, tgId);
  const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, env);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const markTestDb = () => db.raw.prepare(`INSERT INTO settings (key, value) VALUES ('test_reset_database', 'authorized')`).run();
const preview = (cookie: string, body: unknown) => call(env, 'POST', '/dashboard/api/testing/preview', body, cookie);
const reset = (cookie: string, body: unknown) => call(env, 'POST', '/dashboard/api/testing/reset', body, cookie);
const REVIEWER = '9000077';

describe('034A: Testing tools reset', () => {
  beforeEach(() => boot({ TEST_RESET_ENABLED: 'true', DASHBOARD_ROLES: `${REVIEWER}:reviewer` }));

  it('refused unless every server-side gate holds: environment, flag, database marker, owner, recent sign-in (a hand-made request too)', async () => {
    const owner = await session(ADMIN);
    expect((await preview(owner, { scope: 'all' })).json).toMatchObject({ error: 'test_reset_unavailable', failed: ['database'] });
    markTestDb();
    expect((await preview(owner, { scope: 'all' })).status).toBe(200);
    expect((await preview(await session(REVIEWER), { scope: 'all' })).status).toBe(403); // not the owner
    clock.now = () => NOW + 16 * 60_000;
    expect((await reset(owner, { scope: 'all', confirm: true, expectEligible: 0 })).json).toMatchObject({ failed: ['recent_sign_in'] });
    for (const over of [{ TEST_RESET_ENABLED: 'false' }, { ENVIRONMENT: 'production' }, { ENVIRONMENT: 'local' }] as Partial<Env>[]) {
      await boot({ TEST_RESET_ENABLED: 'true', ...over });
      markTestDb();
      const s = await session(ADMIN);
      const r = await reset(s, { scope: 'all', confirm: true, expectEligible: 0 });
      expect(r.status, JSON.stringify(over)).toBe(403);
      expect((await call(env, 'GET', '/dashboard/api/me', undefined, s)).json).toMatchObject({ testing: false });
    }
    expect(n(`audit_log WHERE action = 'test_reset_refused'`)).toBeGreaterThan(0);
  });

  it('unpaid and new accounts restart; a paid account is only replayed; payments, references, evidence, devices and audit history survive; the used reference stays used', async () => {
    markTestDb();
    await linkTelebirr();
    await sms('127', TELEBIRR('DLH4OT6UXP'));
    const paid = '7990340010';
    await register(paid);
    await typeReference(paid, 'telebirr', 'DLH4OT6UXP');
    const unpaid = '7990340011';
    await register(unpaid);
    await startIn(env, '7990340012', 'en'); // started, never registered
    const keep = () => ({ ...money(), devices: n('devices'), assoc: n('merchant_account_associations'), smsc: n('sms_candidates'), claims: n('payment_claims'), audit: n('audit_log WHERE action <> ?', 'test_reset') });
    const before = keep();
    expect(before).toMatchObject({ alloc: 1, paid: 1 });

    const owner = await session(ADMIN);
    const p = (await preview(owner, { scope: 'all' })).json as { eligible: number; counts: Record<string, number> };
    expect(p.counts).toMatchObject({ reselect: 1, replay: 1 });
    expect((await reset(owner, { scope: 'all', confirm: true, expectEligible: p.eligible + 1 })).status).toBe(409); // stale preview: nothing done
    const r = (await reset(owner, { scope: 'all', confirm: true, expectEligible: p.eligible })).json as { done: Record<string, number> };
    expect(r.done).toMatchObject({ new: 1, reselect: 1, replay: 0, busy: 0 }); // "all" never touches the paid account
    expect(q(`SELECT acquisition_source s FROM participants WHERE telegram_user_id = ?`, unpaid)).toEqual({ s: null });
    expect(q(`SELECT e.status FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, unpaid)).toEqual({ status: 'pending_payment' });

    const one = (await reset(owner, { scope: 'one', telegramUserId: paid, confirm: true, expectEligible: 1 })).json as { done: Record<string, number> };
    expect(one.done).toMatchObject({ replay: 1 });
    const after = keep();
    expect({ ...after, audit: 0 }).toEqual({ ...before, audit: 0 }); // nothing financial, no evidence, no device, no association removed
    expect(after.audit).toBeGreaterThanOrEqual(before.audit); // history only grows (sign-in and run records)
    expect(n(`audit_log WHERE action = 'test_reset'`)).toBe(3);

    // The used reference stays used: a fresh account cannot redeem it.
    const fresh = '7990340013';
    await register(fresh);
    await typeReference(fresh, 'telebirr', 'DLH4OT6UXP');
    expect(money()).toMatchObject({ alloc: 1, paid: 1 });
  });

  it('a customer whose claim is being verified is skipped, atomically; nothing is sent by a reset', async () => {
    markTestDb();
    const u = '7990340020';
    await register(u);
    await typeReference(u, 'telebirr', 'DLH4OT6UXQ'); // no merchant credit yet: the claim waits (pending)
    expect(n(`payment_claims WHERE status = 'pending'`)).toBe(1);
    const owner = await session(ADMIN);
    const outboxBefore = n('outbox');
    const p = (await preview(owner, { scope: 'one', telegramUserId: u })).json as { eligible: number; counts: Record<string, number> };
    expect(p).toMatchObject({ eligible: 0, counts: { busy: 1 } });
    const r = (await reset(owner, { scope: 'one', telegramUserId: u, confirm: true, expectEligible: 0 })).json as { done: Record<string, number> };
    expect(r.done).toMatchObject({ new: 0, reselect: 0, replay: 0 });
    expect(n(`audit_log WHERE action = 'test_reset'`)).toBe(0);
    expect(n('outbox')).toBe(outboxBefore);
  });
});

// ---- 034B: Reset all testing data ---------------------------------------------------------------------------------------
const wipePreview = (cookie: string) => call(env, 'POST', '/dashboard/api/testing/wipe/preview', {}, cookie);
const wipe = (cookie: string, body: unknown = { confirm: true, phrase: 'RESET' }) => call(env, 'POST', '/dashboard/api/testing/wipe', body, cookie);
const ACTIVITY = ['joins', 'invites', 'entitlements', 'commission_earnings', 'manual_verifications', 'allocations', 'credit_observations', 'sms_candidates', 'merchant_transactions', 'incoming_credits', 'payment_claims', 'receipt_jobs', 'bot_conversations', 'bot_flows', 'bot_prompts', 'support_tickets', 'attribution_corrections', 'enrollments', 'participants', 'influencer_reports', 'outbox'];
const cbeDetail = (id: string) => vi.fn(async () => ({ ok: true, data: transactionDetail({ id, amountCredited: '3150.00', amountCreditedWithCurrency: 'ETB3150.00', debitAmount: '3150.00', amountDebited: '3151.20', amountDebitedWithCurrency: 'ETB3151.20', debitAccountHolder: 'Test Customer', debitAccountNo: '1********1234', dateTimes: [new Date(clock.now() - 40_000).toISOString()] }) }));
const enrich = (detail: ReturnType<typeof vi.fn>) => createEnrichmentWorker({ api, reader: noReader, retrieve: pageRetrieve as never, detail: detail as never, pageFallback: false }).runOnce();

describe('034B: Reset all testing data', () => {
  beforeEach(() => boot({ TEST_RESET_ENABLED: 'true', DASHBOARD_ROLES: `${REVIEWER}:reviewer` }));

  it('034C: the test database refuses compound SELECTs over D1\'s 5-term limit, as live D1 does', async () => {
    const terms = (k: number) => Array.from({ length: k }, (_, i) => `SELECT ${i}`).join(' UNION ALL ');
    expect((await env.DB.prepare(terms(5)).all()).results).toHaveLength(5);
    expect(() => env.DB.prepare(terms(6))).toThrow(/too many terms in compound SELECT/);
  });

  it('same gates as the Testing tools: reviewer, production, missing marker and a malformed confirmation are refused and nothing is deleted', async () => {
    await register('7990340020');
    const owner = await session(ADMIN);
    expect((await wipe(owner)).json).toMatchObject({ error: 'test_reset_unavailable', failed: ['database'] });
    markTestDb();
    expect((await wipe(await session(REVIEWER))).status).toBe(403);
    expect((await wipe(owner, { confirm: true })).status).toBe(400); // the typed phrase is required
    expect(n('participants')).toBe(1);
    await boot({ TEST_RESET_ENABLED: 'true', ENVIRONMENT: 'production' });
    markTestDb();
    await register('7990340021');
    expect((await wipe(await session(ADMIN))).status).toBe(403);
    expect(n('participants')).toBe(1);
  });

  it('clears Telebirr and CBE activity (commissions included), keeps the paired phone, its link, prices, affiliates, settings and the owner session; old SMS and an in-flight retrieval cannot bring anything back; fresh Telebirr and CBE payments then work', async () => {
    markTestDb();
    await linkTelebirr();
    // Previous testing activity: an affiliate Telebirr payment (commission), a CBE payment, an unpaid registration, notifications.
    await sms('127', TELEBIRR('DLH4OT6UXA', '3,000.00'));
    const aff = '7990340030';
    await startIn(env, aff, 'en', 'ref_CREATOR');
    await tap(env, aff, BUTTONS.register.en);
    await tap(env, aff, BUTTONS.complete.en);
    await typeReference(aff, 'telebirr', 'DLH4OT6UXA');
    await sms('CBE', CBE('v2-FICTIONALOLD0001'));
    await enrich(cbeDetail('FT26SYN0034B'));
    const cbeUser = '7990340031';
    await register(cbeUser);
    await typeReference(cbeUser, 'CBE', 'FT26SYN0034B');
    await register('7990340032');
    expect(money()).toMatchObject({ alloc: 2, ent: 2, comm: 1, paid: 2 });
    // A queued CBE SMS whose retrieval is in flight when the reset happens.
    await sms('CBE', CBE('v2-FICTIONALOLD0002'));
    const queuedOld = { eventId: 'sms-034b-old-queued', type: 'sms_raw', sender: '127', parts: 2, occurredAt: new Date(clock.now() - 60_000).toISOString(), body: TELEBIRR('DLH4OT6UXQ') };

    const owner = await session(ADMIN);
    const p = await wipePreview(owner);
    expect(p.status).toBe(200); // 034C: the preview reached the confirmation step (it failed live on D1's 5-term compound SELECT limit)
    expect(Object.keys(p.json.counts as object).sort()).toEqual([...ACTIVITY, 'support_compose', 'support_messages', 'rate_events', 'customer_settings'].sort());
    expect(p.json.counts).toMatchObject({ participants: 3, enrollments: 3, incoming_credits: 3, allocations: 2, commission_earnings: 1, merchant_transactions: 2 });
    const keep = () => ({ devices: n('devices'), links: n(`merchant_account_associations WHERE status = 'active'`), campaigns: q('SELECT * FROM campaigns'), affiliates: q('SELECT * FROM affiliates'), marker: n(`settings WHERE key = 'test_reset_database'`), nonces: n('device_nonces') });
    const kept = keep();
    const auditBefore = n('audit_log');

    clock.now = () => NOW + 60_000;
    let wiped: { status: number; json: Record<string, unknown> } | undefined;
    const inFlight = vi.fn(async () => {
      wiped = await wipe(owner); // the owner resets while the processor is reading the old receipt
      return (await cbeDetail('FT26SYN0034Z')()) as never;
    });
    await enrich(inFlight);
    expect(wiped!.status).toBe(200);
    expect(wiped!.json).toMatchObject({ deleted: { participants: 3, commission_earnings: 1 } });
    for (const t of ACTIVITY) expect(n(t), t).toBe(0); // the late result found no leased row: nothing was recreated
    expect(n(`settings WHERE key LIKE 'demo_%' OR key LIKE 'intro_video:%'`)).toBe(0);
    expect(keep()).toEqual(kept);
    expect(n('audit_log')).toBe(auditBefore + 1); // append-only history kept; the reset itself is recorded
    expect(q(`SELECT count(*) n FROM sqlite_master WHERE type = 'trigger' AND name IN ('commission_no_delete', 'manual_verifications_no_delete', 'corrections_no_delete')`)).toEqual({ n: 3 });
    expect((await call(env, 'GET', '/dashboard/api/me', undefined, owner)).status).toBe(200); // the owner stays signed in
    expect((await call(env, 'GET', '/dashboard/api/testing', undefined, owner)).json).toMatchObject({ lastResetAt: new Date(NOW + 60_000).toISOString() });

    // The phone's old queued SMS (received before the reset) is refused for good; nothing reappears.
    expect((await sendEvents(env, phone, [queuedOld])).json.acks![0]).toMatchObject({ status: 'rejected', reason: 'before_test_reset' });
    expect(n('sms_candidates')).toBe(0);

    // The same Telegram account starts again from the beginning, and fresh payments work without re-pairing or re-linking.
    clock.now = () => NOW + 120_000;
    await startIn(env, aff, 'en', 'ref_CREATOR');
    await tap(env, aff, BUTTONS.register.en);
    await tap(env, aff, BUTTONS.complete.en);
    expect(q(`SELECT price_minor, status FROM enrollments`)).toEqual({ price_minor: 300000, status: 'pending_payment' });
    expect((await sms('127', TELEBIRR('DLH4OT6UXN', '3,000.00'))).json.acks![0]).toMatchObject({ status: 'accepted' });
    await typeReference(aff, 'telebirr', 'DLH4OT6UXN');
    expect(money()).toMatchObject({ alloc: 1, ent: 1, comm: 1, paid: 1 });

    expect((await sms('CBE', CBE('v2-FICTIONALNEW0001'))).json.acks![0]).toMatchObject({ status: 'accepted' });
    await enrich(cbeDetail('FT26SYN0034N'));
    await register(cbeUser);
    await typeReference(cbeUser, 'CBE', 'FT26SYN0034N');
    expect(money()).toMatchObject({ alloc: 2, ent: 2, paid: 2 });
    await processOutbox(env);
    expect(n('invites')).toBe(2);
  });
});

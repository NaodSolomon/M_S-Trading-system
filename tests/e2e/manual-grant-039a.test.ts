// MC-039A: one-click Grant / Deny for manual CBE payments, and reopening a payment that timed out. The bot, the dashboard routes, the
// phone's signed route and the processor's routes are the real ones; in-memory database, mock Telegram, the bank's answers played by the
// test; races use a barrier (helpers/paused.ts). The last part drives the real page in headless Chromium. FICTIONAL data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import { app } from '../../apps/worker/src/index.ts';
import { ATTEMPT_DEADLINE_MS, clock, type Env } from '../../apps/worker/src/core.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { CLAIM_LEASE_MS } from '../../apps/worker/src/payments/manual.ts';
import { expireClaimAttempts, onCreditRecorded, rejectClaim, tryMatchClaim } from '../../apps/worker/src/payments/index.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { createEnrichmentWorker, type Detail } from '../../services/receipt-processor/cbe-receipt.mjs';
import { cbeSms, FT, transactionDetail } from '../fixtures/cbe-enrichment.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { call, command, enroll, inviteLinkFor, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap } from '../helpers/env.ts';
import { pausedAt } from '../helpers/paused.ts';

const OWNER = '9390001';
const REV = '9390002';
const REV2 = '9390003';
const VIEWER = '9390004';
const SUPPORT = '9390005';
const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const FEE = 315000;
const S = 1000;
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
let rev: string;
let seq = 0;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const at = (ms: number) => (clock.now = () => T0 + ms);
async function session(tgId: string) {
  const code = await createLoginCode(env.DB, tgId);
  const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, env);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const dash = (cookie: string | undefined, method: string, path: string, body?: unknown, on: Env = env) => call(on, method, `/dashboard/api${path}`, body, cookie);
const grant = (id: string, cookie: string | undefined = rev, on: Env = env) => dash(cookie, 'POST', `/cbe/claims/${id}/grant`, { confirmed: true }, on);
const deny = (id: string, code: string, extra: object = {}, cookie: string | undefined = rev, on: Env = env) => dash(cookie, 'POST', `/cbe/claims/${id}/deny`, { code, ...(code === 'payment_not_found' ? { sourceHealthy: true } : {}), ...extra }, on);
const manualMode = async (manual = true) => expect((await dash(await session(OWNER), 'POST', '/cbe/mode', { manual })).status).toBe(200);
const claimsOf = (u: string) => db.raw.prepare(`SELECT c.* FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ? ORDER BY c.rowid`).all(u) as { id: string; status: string; route: string; review_reason: string | null; reopened_from: string | null; amount_minor: number; reference_norm: string; enrollment_id: string }[];
const last = (u: string) => claimsOf(u).at(-1)!;
const caseState = async () => (await dash(rev, 'GET', '/cbe/state')).json as unknown as { queue: { id: string }[]; timedOut: { id: string; telegram_user_id: string }[] };
/** The customer sends (or sends again) a typed CBE reference through the bot. */
async function submit(u: string, ref: string, lang: 'en' | 'am' = 'en') {
  const labels = lastButtons(u).map(([l]) => l);
  if (!labels.includes(BUTTONS.receipt[lang]) && !labels.includes(BUTTONS.receipt_again[lang])) await startIn(env, u, lang);
  const now = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt_again[lang], BUTTONS.receipt[lang]].find((l) => now.includes(l))!);
  await tap(env, u, 'CBE');
  await command(env, u, ref);
  return last(u);
}
async function customer(u: string, ref: string, lang: 'en' | 'am' = 'en') {
  await enroll(env, u); // the 3,150 ETB direct price
  await startIn(env, u, lang);
  return submit(u, ref, lang);
}
/** A customer of the retained influencer price: 3,000 ETB, a commission and an influencer report per payment. */
async function kmoneyCustomer(u: string, ref: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, BUTTONS.register.en);
  await tap(env, u, BUTTONS.complete.en);
  return submit(u, ref);
}
const sms = (o: Parameters<typeof cbeSms>[0] = {}, ageMs = 5 * S) => sendEvents(env, phone, [{ eventId: `sms-039a-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - ageMs).toISOString(), body: cbeSms({ token: `v2-SYN039A${String(seq).padStart(5, '0')}`, ...o }) }]);
const lastSms = () => q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`).id;
const credit = (ref: string, o: { amount?: number; account?: string | null; status?: string } = {}) => {
  const id = `k_synthetic${String(++seq).padStart(4, '0')}`;
  const when = new Date(clock.now() - 60_000).toISOString();
  db.raw.prepare(`INSERT INTO incoming_credits (id, source, device_id, event_id, provider, reference_norm, amount_minor, currency, account_ref, template_id, occurred_at, received_at, status) VALUES (?, 'device', ?, ?, 'cbe', ?, ?, 'ETB', ?, 'cbe-receipt-v1', ?, ?, ?)`)
    .run(id, phone.id, id, ref, o.amount ?? FEE, o.account === undefined ? '2065' : o.account, when, when, o.status ?? 'available');
  return id;
};
/** The official receipt the system read for the newest SMS, with this reference. */
const official = (ref: string, o: { amount?: number | null; receiver?: string; status?: string; verdict?: string } = {}) => {
  const now = new Date(clock.now()).toISOString();
  const r = db.raw.prepare(`UPDATE merchant_transactions SET reference_norm = ?, amount_minor = ?, receiver_suffix = ?, status_word = ?, transaction_at = ?, enrichment_status = 'enriched', verification_status = ? WHERE sms_candidate_id = ?`)
    .run(ref, o.amount === undefined ? FEE : o.amount, o.receiver ?? '2065', o.status ?? 'completed', now, o.verdict ?? 'corroborated', lastSms());
  expect(r.changes).toBe(1);
};
const money = () => ({ allocations: n('allocations'), access: n('entitlements'), invites: n(`outbox WHERE kind = 'issue_invite'`), paid: n(`enrollments WHERE status = 'paid'`), commissions: n('commission_earnings'), reports: n(`outbox WHERE kind = 'influencer_report'`) });
const NOTHING = { allocations: 0, access: 0, invites: 0, paid: 0, commissions: 0, reports: 0 };
const ONCE = { ...NOTHING, allocations: 1, access: 1, invites: 1, paid: 1 };
const rejections = (id: string) => ({ notice: n(`outbox WHERE dedupe_key = ?`, `rejected:${id}`), audit: n(`audit_log WHERE subject = ? AND action IN ('manual_claim_rejected', 'manual_resubmission_requested', 'claim_rejected', 'claim_auto_rejected')`, id) });
const auditOf = (action: string, subject: string) => JSON.parse(q<{ detail: string }>(`SELECT detail FROM audit_log WHERE action = ? AND subject = ? ORDER BY rowid DESC LIMIT 1`, action, subject).detail) as Record<string, unknown>;

beforeEach(async () => {
  ({ env, db } = makeEnv({
    DEMO_RESET_ON_START: 'false', ALLOW_SYNTHETIC_EVENTS: 'false', AUTO_MATCH_CBE_ENABLED: 'true', AUTO_MATCH_TELEBIRR_ENABLED: 'true', REFERENCE_REDEMPTION: 'true', MANUAL_APPROVAL_OVERRIDE: 'false',
    ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', RECEIPT_PROCESSOR_TOKEN: TOKEN, INFLUENCER_REPORT_MODE: 'per_payment',
    DASHBOARD_ROLES: `${OWNER}:owner,${REV}:reviewer,${REV2}:reviewer,${VIEWER}:viewer,${SUPPORT}:support`,
  }));
  at(0);
  phone = await pairDevice(env);
  rev = await session(REV);
});

describe('039A: Grant Access', () => {
  it('nothing is typed: one confirmation approves, gives access and sends the invitation; the record says it is an attestation', async () => {
    await manualMode();
    const u = '7939400001';
    const c = await customer(u, FT);
    expect([c.route, c.status]).toEqual(['manual', 'pending']);
    const d = (await dash(rev, 'GET', `/cbe/claims/${c.id}`)).json as { evidence: Record<string, unknown> };
    expect(d.evidence).toMatchObject({ blocked: null, basis: 'attestation', warnings: ['no_merchant_evidence'], official: null, linked: [], suggested: [] });
    for (const bad of [{}, { confirmed: false }, { confirmed: true, amount: '3150' }]) expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/grant`, bad)).status).toBe(400);
    expect(money()).toEqual(NOTHING);
    expect((await grant(c.id)).json).toMatchObject({ ok: true, basis: 'attestation' });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(money()).toEqual(ONCE);
    expect(last(u).status).toBe('approved');
    // No SMS, account, bank receipt or reviewer reading is invented; the amount is marked as attested, not observed.
    expect(q(`SELECT source, template_id, account_ref, device_id, event_id, payer_hint, amount_minor, recorded_by FROM incoming_credits`)).toEqual({ source: 'manual_statement', template_id: 'human_attestation', account_ref: null, device_id: null, event_id: null, payer_hint: null, amount_minor: FEE, recorded_by: `tg:${REV}` });
    expect([n('sms_candidates'), n('merchant_transactions'), n('manual_verifications')]).toEqual([0, 0, 0]);
    expect(auditOf('manual_access_granted', c.id)).toMatchObject({ approvalSource: 'human_verification', basis: 'attestation', amountBasis: 'attested_enrollment_fee_not_observed', smsCandidateId: null, merchantTransactionId: null, warnings: ['no_merchant_evidence'] });
    expect(q(`SELECT method, actor FROM allocations`)).toEqual({ method: 'manual', actor: `tg:${REV}` });
    // An attestation is not money seen by the merchant side: the dashboard and /health keep saying that none was.
    expect(((await dash(await session(OWNER), 'GET', '/operations')).json as { lastCreditAt: string | null }).lastCreditAt).toBeNull();
  });

  it('recorded merchant evidence is used instead: an available credit, or the SMS a reviewer reserved; a similar SMS is only suggested', async () => {
    await manualMode();
    const a = await customer('7939400011', 'FT26SYN0011A');
    const k = credit('FT26SYN0011A');
    expect((await grant(a.id)).json).toMatchObject({ basis: 'merchant_credit' });
    expect(q(`SELECT credit_id FROM allocations WHERE claim_id = ?`, a.id)).toEqual({ credit_id: k });

    await sms();
    const sid = lastSms();
    const b = await customer('7939400012', 'FT26SYN0012B');
    const d = (await dash(rev, 'GET', `/cbe/claims/${b.id}`)).json as { evidence: { basis: string; suggested: { id: string; officialReceiptUrl: string }[] } };
    expect(d.evidence.basis).toBe('attestation');
    expect(d.evidence.suggested).toMatchObject([{ id: sid, officialReceiptUrl: expect.stringMatching(/^https:\/\/mbreciept\.cbe\.com\.et\//) }]);
    expect((await dash(rev, 'POST', `/cbe/claims/${b.id}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev, 'POST', `/cbe/sms/${sid}/reserve`, { claimId: b.id, action: 'reserve' })).status).toBe(200);
    expect((await grant(b.id)).json).toMatchObject({ basis: 'merchant_sms' });
    expect(q(`SELECT s.verification_status, k.source, k.template_id, k.account_ref FROM sms_candidates s JOIN incoming_credits k ON k.id = s.credit_id WHERE s.id = ?`, sid)).toEqual({ verification_status: 'accepted', source: 'device', template_id: 'manual_cbe_review', account_ref: '2065' });

    await sms();
    const c = await customer('7939400013', 'FT26SYN0013C');
    expect((await grant(c.id)).json).toMatchObject({ basis: 'attestation' });
    expect(q(`SELECT verification_status, credit_id FROM sms_candidates WHERE id = ?`, lastSms())).toEqual({ verification_status: 'pending', credit_id: null }); // same fee and time is not proof: the SMS stays free
  });

  it('refuses when recorded evidence says otherwise, and leaves the case open', async () => {
    await manualMode();
    const cases: [string, string, (ref: string) => unknown][] = [
      ['insufficient_amount', 'FT26SYN0101A', (r) => credit(r, { amount: 300000 })],
      ['overpayment', 'FT26SYN0102A', (r) => credit(r, { amount: 400000 })],
      ['wrong_receiving_account', 'FT26SYN0103A', (r) => credit(r, { account: '9999' })],
      ['failed_payment', 'FT26SYN0104A', (r) => credit(r, { status: 'reversed' })],
      ['transaction_already_used', 'FT26SYN0105A', async (r) => { const o = await customer('7939400190', r); expect((await grant(o.id)).status).toBe(200); }],
      ['insufficient_amount', 'FT26SYN0106A', async (r) => { await sms({ amount: '3,000.00' }); official(r, { amount: 300000 }); }],
      ['wrong_receiving_account', 'FT26SYN0107A', async (r) => { await sms(); official(r, { receiver: '9999', verdict: 'ineligible' }); }],
      ['failed_payment', 'FT26SYN0108A', async (r) => { await sms(); official(r, { status: 'failed', verdict: 'conflict' }); }],
      ['evidence_disputed', 'FT26SYN0109A', async (r) => { await sms(); official(r, { verdict: 'conflict' }); }],
      ['evidence_disputed', 'FT26SYN0110A', async (r) => { await sms(); official(r); db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'rejected' WHERE id = ?`).run(lastSms()); }],
      ['competing_claim', 'FT26SYN0111A', (r) => customer('7939400191', r)],
      ['reference_not_official', 'ZZ26SYN0112A', () => undefined],
    ];
    let k = 0;
    for (const [want, ref, evidence] of cases) {
      await evidence(ref);
      const c = await customer(`79394001${String(++k).padStart(2, '0')}`, ref);
      const before = [money(), n('incoming_credits')];
      const label = `${ref} ${want}`;
      expect(((await dash(rev, 'GET', `/cbe/claims/${c.id}`)).json as { evidence: { blocked: string } }).evidence.blocked, label).toBe(want);
      expect([(await grant(c.id)).json.error, last(`79394001${String(k).padStart(2, '0')}`).status], label).toEqual([want, 'pending']);
      expect([money(), n('incoming_credits')], label).toEqual(before);
      expect(auditOf('manual_grant_refused', c.id), label).toEqual({ error: want });
    }
  });

  it('an SMS the reviewer reserved with another amount blocks the grant', async () => {
    await manualMode();
    await sms({ amount: '2,000.00' });
    const c = await customer('7939400021', FT);
    await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    expect((await dash(rev, 'POST', `/cbe/sms/${lastSms()}/reserve`, { claimId: c.id, action: 'reserve' })).status).toBe(200);
    expect((await grant(c.id)).json).toEqual({ error: 'insufficient_amount' });
    expect(money()).toEqual(NOTHING);
  });

  it('a reserved SMS whose official receipt shows another payment blocks the grant; an SMS of a revoked phone is not used as evidence', async () => {
    await manualMode();
    await sms();
    official('FT26SYN0999Z', { verdict: 'incomplete' });
    const c = await customer('7939400022', FT);
    await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    const reserve = () => dash(rev, 'POST', `/cbe/sms/${lastSms()}/reserve`, { claimId: c.id, action: 'reserve' });
    await reserve();
    expect((await grant(c.id)).json).toEqual({ error: 'reference_mismatch' });
    expect(money()).toEqual(NOTHING);
    db.raw.prepare(`UPDATE sms_candidates SET reserved_until = NULL`).run();
    await sms();
    await reserve();
    db.raw.prepare(`UPDATE devices SET status = 'revoked'`).run();
    expect((await grant(c.id)).json).toMatchObject({ basis: 'attestation' });
    expect(n(`sms_candidates WHERE credit_id IS NOT NULL`)).toBe(0);
  });

  it('only a signed-in reviewer or owner can grant, deny or reopen', async () => {
    await manualMode();
    const c = await customer('7939400031', FT);
    for (const [who, want] of [[undefined, 401], [await session(VIEWER), 403], [await session(SUPPORT), 403]] as const)
      for (const path of ['grant', 'deny', 'reopen'])
        expect((await call(env, 'POST', `/dashboard/api/cbe/claims/${c.id}/${path}`, path === 'grant' ? { confirmed: true } : path === 'deny' ? { code: 'other' } : {}, who)).status, `${path} ${want}`).toBe(want);
    const form = await app.request(`/dashboard/api/cbe/claims/${c.id}/grant`, { method: 'POST', headers: { cookie: rev, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirmed=true' }, env);
    expect(form.status).toBe(415); // what a form on another site could send
    expect([last('7939400031').status, money()]).toEqual(['pending', NOTHING]);
    expect((await grant(c.id, await session(OWNER))).status).toBe(200);
  });

  it('a perfect screenshot approves nothing by itself; a contradicting one is shown as a warning, not as evidence', async () => {
    await manualMode();
    const u = '7939400041';
    const c = await customer(u, FT);
    const job = (result: object) => db.raw.prepare(`INSERT OR REPLACE INTO receipt_jobs (id, telegram_user_id, enrollment_id, provider, file_id, file_unique_id, kind, status, result, created_at, finished_at) VALUES ('rj_synthetic0001', ?, ?, 'cbe', 'f', 'f', 'photo', 'done', ?, ?, ?)`).run(u, c.enrollment_id, JSON.stringify(result), new Date(T0).toISOString(), new Date(T0).toISOString());
    job({ reference: FT, amountMinor: FEE, receiverSuffix: '2065', status: 'completed' });
    db.raw.prepare(`UPDATE payment_claims SET receipt_job_id = 'rj_synthetic0001', entry_method = 'receipt', receipt_amount_minor = ?, receipt_reference = ?, receipt_receiver_suffix = '2065', receipt_status = 'completed' WHERE id = ?`).run(FEE, FT, c.id);
    at(10 * 60 * S);
    await runScheduled(env, '* * * * *');
    expect(await tryMatchClaim(env, c.id)).toBe('manual');
    expect([last(u).status, money()]).toEqual(['pending', NOTHING]);
    job({ amountMinor: 200000 });
    db.raw.prepare(`UPDATE payment_claims SET receipt_reference = 'FT26SYN9999Z', receipt_receiver_suffix = '1111' WHERE id = ?`).run(c.id);
    const d = (await dash(rev, 'GET', `/cbe/claims/${c.id}`)).json as { evidence: { blocked: string | null; warnings: string[] } };
    expect(d.evidence).toMatchObject({ blocked: null, warnings: ['no_merchant_evidence', 'receipt_principal_mismatch', 'receipt_reference_differs', 'receipt_account_differs'] });
    expect((await grant(c.id)).status).toBe(200);
    expect(auditOf('manual_access_granted', c.id).warnings).toEqual(d.evidence.warnings);
  });
});

describe('039A: a payment that timed out', () => {
  it('is listed, approved by nobody, reopened at its own fee without a second payment, then granted', async () => {
    const u = '7939400201';
    const c = await kmoneyCustomer(u, FT); // an older customer: 3,000 ETB
    expect([c.route, c.amount_minor]).toEqual(['auto', 300000]);
    at(ATTEMPT_DEADLINE_MS + S);
    expect(await expireClaimAttempts(env)).toBe(1);
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
    expect((await caseState()).timedOut).toMatchObject([{ id: c.id, telegram_user_id: u }]);
    await runScheduled(env, '* * * * *');
    expect([(await caseState()).queue, money()]).toEqual([[], NOTHING]); // the button approves nothing on its own
    expect((await grant(c.id)).json).toEqual({ error: 'not_open' }); // the ended attempt itself stays ended

    const r = (await dash(rev, 'POST', `/cbe/claims/${c.id}/reopen`, {})).json as { claimId: string };
    expect(last(u)).toMatchObject({ id: r.claimId, route: 'manual', status: 'pending', reopened_from: c.id, reference_norm: FT, amount_minor: 300000 });
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/reopen`, {})).json).toEqual({ error: 'not_reopenable' });
    const s = await caseState();
    expect([s.timedOut, s.queue.map((x) => x.id)]).toEqual([[], [r.claimId]]);
    at(ATTEMPT_DEADLINE_MS * 5);
    await runScheduled(env, '* * * * *');
    expect(last(u).status).toBe('pending'); // a reviewer's case has no deadline
    expect((await grant(r.claimId)).status).toBe(200);
    await processOutbox(env);
    expect(inviteLinkFor(u)).toBeTruthy();
    expect(q(`SELECT amount_minor FROM incoming_credits`)).toEqual({ amount_minor: 300000 });
    expect(claimsOf(u).map((x) => [x.status, x.review_reason])).toEqual([['rejected', 'verification_timeout'], ['approved', null]]); // history kept
    expect(money()).toEqual({ ...ONCE, commissions: 1, reports: n(`outbox WHERE kind = 'influencer_report'`) });
  });

  it('is not offered when the customer is trying again, has paid, or their fee changed; a simultaneous retry leaves one open attempt', async () => {
    const [a, b, d] = ['7939400211', '7939400212', '7939400213'];
    for (const [k, u] of [a, b, d].entries()) await customer(u!, `FT26SYN021${k}A`);
    at(ATTEMPT_DEADLINE_MS + S);
    await expireClaimAttempts(env);
    await processOutbox(env);
    const [ca, cb, cd] = [last(a!), last(b!), last(d!)];
    expect((await caseState()).timedOut).toHaveLength(3);
    await submit(a!, ca.reference_norm); // a's own retry is running
    expect((await dash(rev, 'POST', `/cbe/claims/${ca.id}/reopen`, {})).json).toEqual({ error: 'not_reopenable' });
    db.raw.exec('DROP TRIGGER IF EXISTS enrollments_price_frozen');
    for (const { name } of db.raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'enrollments'`).all() as { name: string }[]) db.raw.exec(`DROP TRIGGER ${name}`);
    db.raw.prepare(`UPDATE enrollments SET price_minor = 300000 WHERE id = ?`).run(cd.enrollment_id);
    expect((await dash(rev, 'POST', `/cbe/claims/${cd.id}/reopen`, {})).json).toEqual({ error: 'not_reopenable' });
    const B = pausedAt(env, /manual_case_reopened|reopened_from/);
    const reopening = dash(rev, 'POST', `/cbe/claims/${cb.id}/reopen`, {}, B.env);
    await B.reached;
    await submit(b!, cb.reference_norm);
    B.release();
    expect((await reopening).json).toEqual({ error: 'not_reopenable' });
    expect(claimsOf(b!).filter((x) => x.status === 'pending')).toHaveLength(1);
    expect(money()).toEqual(NOTHING);
  });
});

describe('039A: Deny', () => {
  const REASONS = {
    insufficient_amount: 'amount_discrepancy', merchant_sms_not_received: 'verification_timeout', payment_not_found: 'manual_not_found', incorrect_reference: 'claim_rejected', wrong_receiving_account: 'manual_wrong_account',
    resubmission_requested: 'manual_resubmit', failed_payment: 'manual_failed', transaction_already_used: 'transaction_used', suspicious_receipt: 'claim_rejected', other: 'claim_rejected',
  } as const;
  it('each of the ten reasons needs only its selection and sends its own message in the customer’s language', async () => {
    await manualMode();
    let k = 0;
    for (const lang of ['en', 'am'] as const)
      for (const [code, view] of Object.entries(REASONS)) {
        const u = `79394003${String(++k).padStart(2, '0')}`;
        const c = await customer(u, `FT26SYN03${String(k).padStart(2, '0')}A`, lang);
        expect((await deny(c.id, code)).json, code).toEqual({ ok: true });
        await processOutbox(env);
        expect(lastReply(u), `${lang} ${code}`).toBe(t(lang, view));
        expect(last(u)).toMatchObject({ status: 'rejected', review_reason: code });
        expect(rejections(c.id)).toEqual({ notice: 1, audit: 1 });
      }
    expect(money()).toEqual(NOTHING);
    const c = await customer('7939400399', FT);
    expect((await deny(c.id, 'made_up')).status).toBe(400);
    expect((await dash(rev, 'POST', `/cbe/claims/${c.id}/deny`, { code: 'payment_not_found' })).json).toEqual({ error: 'source_check_required' });
    expect((await deny(c.id, 'other', { note: 'called the customer' })).status).toBe(200);
    await processOutbox(env);
    expect(mockTelegram.calls.some((x) => JSON.stringify(x.params).includes('called the customer'))).toBe(false); // the note stays with the team
    expect(auditOf('manual_claim_rejected', c.id)).toMatchObject({ code: 'other', note: 'called the customer' });
  });

  it('"Merchant SMS not received": the same reference is accepted again at once, with a fresh deadline, and approved when the money shows', async () => {
    await manualMode();
    const u = '7939400401';
    const c = await customer(u, FT);
    await deny(c.id, 'merchant_sms_not_received');
    await processOutbox(env);
    const again = await submit(u, FT); // still manual: the case keeps its place
    expect(again).toMatchObject({ route: 'manual', status: 'pending', reopened_from: c.id });
    await deny(again.id, 'merchant_sms_not_received');
    await processOutbox(env);
    db.raw.prepare(`UPDATE settings SET value = 'off' WHERE key = 'manual_cbe'`).run(); // back on Automatic
    at(3600 * S);
    const third = await submit(u, FT);
    expect(third).toMatchObject({ route: 'auto', status: 'pending' });
    at(3600 * S + ATTEMPT_DEADLINE_MS - S); // 039C: this attempt has its own 120 seconds
    await runScheduled(env, '* * * * *');
    expect(last(u).status).toBe('pending');
    credit(FT);
    await onCreditRecorded(env, 'cbe', FT);
    expect(last(u).status).toBe('approved');
    expect(money()).toEqual(ONCE);
  });
});

describe('039A: simultaneous decisions (barrier, not timing luck)', () => {
  const ALLOCATE = /INSERT INTO allocations/;
  const REJECT = /SET status = 'rejected'/;
  it('five presses and two reviewers: one allocation, one access, one invitation, one report, one commission', async () => {
    await manualMode();
    const u = '7939400501';
    const c = await kmoneyCustomer(u, FT);
    const rev2 = await session(REV2);
    const all = await Promise.all([rev, rev, rev, rev2, rev2].map((who) => grant(c.id, who)));
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await grant(c.id)).json).toEqual({ error: 'already_paid' });
    await processOutbox(env);
    await processOutbox(env);
    expect(money()).toEqual({ allocations: 1, access: 1, invites: 1, paid: 1, commissions: 1, reports: 1 });
    expect([n('incoming_credits'), n(`audit_log WHERE action = 'manual_access_granted'`)]).toEqual([1, 1]);
    expect(rejections(c.id)).toEqual({ notice: 0, audit: 0 });
  });

  it('Grant and Grant, both past every check: the second writes nothing', async () => {
    await manualMode();
    const c = await customer('7939400502', FT);
    const B = pausedAt(env, ALLOCATE);
    const late = grant(c.id, rev, B.env);
    await B.reached;
    expect((await grant(c.id)).status).toBe(200);
    B.release();
    expect((await late).json).toEqual({ error: 'already_paid' });
    expect([money(), n('incoming_credits'), n(`audit_log WHERE action = 'manual_access_granted'`)]).toEqual([ONCE, 1, 1]);
  });

  it('Deny wins while Grant is about to write: no money, no access, one notice', async () => {
    await manualMode();
    const c = await customer('7939400503', FT);
    const B = pausedAt(env, ALLOCATE);
    const late = grant(c.id, rev, B.env);
    await B.reached;
    expect((await deny(c.id, 'incorrect_reference')).status).toBe(200);
    B.release();
    expect((await late).json).toEqual({ error: 'not_open' });
    expect([money(), n('incoming_credits'), rejections(c.id)]).toEqual([NOTHING, 0, { notice: 1, audit: 1 }]);
  });

  it('Grant wins while a denial (dashboard, or the /reject command) is about to write: no rejection notice, ever', async () => {
    await manualMode();
    for (const [k, stale] of [(e: Env, id: string) => deny(id, 'payment_not_found', {}, rev, e).then((r) => r.json.error), (e: Env, id: string) => rejectClaim(e, 'tg:9000001', id, 'stale decision')].entries()) {
      const u = `793940051${k}`;
      const c = await customer(u, `FT26SYN051${k}A`);
      const B = pausedAt(env, REJECT);
      const late = stale(B.env, c.id);
      await B.reached;
      expect((await grant(c.id)).status).toBe(200);
      B.release();
      expect(await late).toMatch(/not_open|nothing changed/);
      await processOutbox(env);
      expect([last(u).status, rejections(c.id)]).toEqual(['approved', { notice: 0, audit: 0 }]);
      expect(inviteLinkFor(u)).toBeTruthy();
    }
  });

  it('the merchant credit arrives while Grant is about to write: the real credit is used, none is attested', async () => {
    await manualMode();
    const c = await customer('7939400521', FT);
    const B = pausedAt(env, ALLOCATE);
    const late = grant(c.id, rev, B.env);
    await B.reached;
    const k = credit(FT);
    await onCreditRecorded(env, 'cbe', FT);
    B.release();
    expect((await late).json).toMatchObject({ ok: true, basis: 'merchant_credit' });
    expect([q(`SELECT credit_id FROM allocations`), n('incoming_credits'), money()]).toEqual([{ credit_id: k }, 1, ONCE]);
  });

  it('Deny and automatic verification: the denial stands, the money stays available, and the customer’s next attempt is approved with it', async () => {
    await manualMode();
    const u = '7939400531';
    const c = await customer(u, FT);
    const B = pausedAt(env, REJECT);
    const late = deny(c.id, 'merchant_sms_not_received', {}, rev, B.env);
    await B.reached;
    credit(FT);
    await onCreditRecorded(env, 'cbe', FT);
    expect(last(u).status).toBe('pending'); // automatic verification never decides a reviewer's case
    B.release();
    expect((await late).status).toBe(200);
    expect([money(), q(`SELECT status FROM incoming_credits`)]).toEqual([NOTHING, { status: 'available' }]);
    await processOutbox(env);
    db.raw.prepare(`UPDATE settings SET value = 'off' WHERE key = 'manual_cbe'`).run();
    expect((await submit(u, FT)).status).toBe('approved');
    expect(money()).toEqual(ONCE);
  });

  it('a case with a reviewer is never ended by automatic verification, also when somebody else submits its reference on Automatic', async () => {
    const [u, other] = ['7939400533', '7939400534'];
    const c = await customer(u, FT);
    at(ATTEMPT_DEADLINE_MS + S);
    await expireClaimAttempts(env);
    const { claimId } = (await dash(rev, 'POST', `/cbe/claims/${c.id}/reopen`, {})).json as { claimId: string };
    credit(FT);
    const rival = await customer(other, FT);
    expect([rival.route, rival.status, rival.review_reason]).toEqual(['auto', 'rejected', 'competing_claim']); // still no first-come approval
    expect([last(u).id, last(u).status, rejections(claimId)]).toEqual([claimId, 'pending', { notice: 0, audit: 0 }]);
    expect(n(`audit_log WHERE subject LIKE ? AND action = 'claim_auto_rejected'`, `%${claimId}%`)).toBe(0);
    // The reviewer is told, on the case and in the confirmation, and the audit keeps it.
    expect(((await dash(rev, 'GET', `/cbe/claims/${claimId}`)).json as { evidence: object }).evidence).toMatchObject({ blocked: null, warnings: ['claimed_by_another_customer'] });
    expect((await grant(claimId)).json).toMatchObject({ ok: true, basis: 'merchant_credit' });
    expect(auditOf('manual_access_granted', claimId)).toMatchObject({ warnings: ['claimed_by_another_customer'] });
    expect(money()).toEqual(ONCE);
    expect((await submit(other, FT)).review_reason).toBe('credit_allocated'); // a used payment is not reused
  });

  it('the hold is lost while a decision is about to write: a denial or escalation by the former holder leaves no trace; a grant after the other reviewer’s denial neither', async () => {
    await manualMode();
    const [owner, rev2] = [await session(OWNER), await session(REV2)];
    const moveToRev2 = async (id: string) => {
      expect((await dash(owner, 'POST', `/cbe/claims/${id}/lease`, { action: 'reassign' })).status).toBe(200);
      expect((await dash(rev2, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    };
    const a = await customer('7939400551', 'FT26SYN0551A');
    let B = pausedAt(env, REJECT);
    let late = deny(a.id, 'suspicious_receipt', {}, rev, B.env);
    await B.reached;
    await moveToRev2(a.id);
    B.release();
    expect([(await late).json, last('7939400551').status, rejections(a.id)]).toEqual([{ error: 'not_open' }, 'pending', { notice: 0, audit: 0 }]);

    B = pausedAt(env, ALLOCATE);
    late = grant(a.id, rev2, B.env);
    await B.reached;
    expect((await dash(owner, 'POST', `/cbe/claims/${a.id}/lease`, { action: 'reassign' })).status).toBe(200);
    expect((await deny(a.id, 'failed_payment')).status).toBe(200);
    B.release();
    expect([(await late).json, money(), n('incoming_credits'), n(`audit_log WHERE action = 'manual_access_granted'`), rejections(a.id)]).toEqual([{ error: 'not_open' }, NOTHING, 0, 0, { notice: 1, audit: 1 }]);

    const b = await customer('7939400552', 'FT26SYN0552A');
    await dash(rev, 'POST', `/cbe/claims/${b.id}/lease`, { action: 'take' });
    B = pausedAt(env, /manual_state = 'escalated'/);
    late = dash(rev, 'POST', `/cbe/claims/${b.id}/escalate`, { note: 'not sure' }, B.env);
    await B.reached;
    expect((await grant(b.id)).status).toBe(200);
    B.release();
    expect([(await late).json, n(`audit_log WHERE action = 'manual_case_escalated'`), n(`outbox WHERE dedupe_key LIKE 'alert:manual-escalated:%'`)]).toEqual([{ error: 'not_open' }, 0, 0]);
  });

  it('checked again inside the write: another reviewer took the case, a rival claimed the reference, or the SMS turned out to be another payment', async () => {
    await manualMode();
    const [owner, rev2] = [await session(OWNER), await session(REV2)];
    const untouched = () => [money(), n('incoming_credits'), n(`audit_log WHERE action = 'manual_access_granted'`), n(`sms_candidates WHERE credit_id IS NOT NULL`)];
    const during = async (id: string, change: () => Promise<unknown>) => {
      const B = pausedAt(env, ALLOCATE);
      const late = grant(id, rev, B.env);
      await B.reached;
      await change();
      B.release();
      return (await late).json;
    };
    const a = await customer('7939400571', 'FT26SYN0571A');
    expect(await during(a.id, async () => {
      await dash(owner, 'POST', `/cbe/claims/${a.id}/lease`, { action: 'reassign' });
      expect((await dash(rev2, 'POST', `/cbe/claims/${a.id}/lease`, { action: 'take' })).status).toBe(200);
    })).toEqual({ error: 'held_by_another_reviewer_or_closed' });
    expect(untouched()).toEqual([NOTHING, 0, 0, 0]);

    const b = await customer('7939400572', 'FT26SYN0572A');
    expect(await during(b.id, () => customer('7939400573', 'FT26SYN0572A'))).toEqual({ error: 'competing_claim' });
    expect(untouched()).toEqual([NOTHING, 0, 0, 0]);

    const d = await customer('7939400575', 'FT26SYN0575A'); // the merchant credit is already there: the allocation itself must refuse
    const k = credit('FT26SYN0575A');
    expect(await during(d.id, async () => {
      await dash(owner, 'POST', `/cbe/claims/${d.id}/lease`, { action: 'reassign' });
      await dash(rev2, 'POST', `/cbe/claims/${d.id}/lease`, { action: 'take' });
    })).toEqual({ error: 'held_by_another_reviewer_or_closed' });
    expect([untouched(), q(`SELECT status FROM incoming_credits WHERE id = ?`, k)]).toEqual([[NOTHING, 1, 0, 0], { status: 'available' }]);

    await sms({ amount: '3,000.00' });
    const f = await customer('7939400576', 'FT26SYN0576A'); // the bank receipt of this very reference is read meanwhile: too little money
    expect(await during(f.id, async () => official('FT26SYN0576A', { amount: 300000, verdict: 'incomplete' }))).toEqual({ error: 'insufficient_amount' });
    expect(untouched()).toEqual([NOTHING, 1, 0, 0]);

    await sms();
    const g = await customer('7939400577', 'FT26SYN0577A'); // the reserved SMS's own receipt is disputed meanwhile, without a reference
    await dash(rev, 'POST', `/cbe/claims/${g.id}/lease`, { action: 'take' });
    await dash(rev, 'POST', `/cbe/sms/${lastSms()}/reserve`, { claimId: g.id, action: 'reserve' });
    expect(await during(g.id, async () => db.raw.prepare(`UPDATE merchant_transactions SET verification_status = 'conflict' WHERE sms_candidate_id = ?`).run(lastSms()))).toEqual({ error: 'evidence_disputed' });
    expect(untouched()).toEqual([NOTHING, 1, 0, 0]);

    await sms();
    const c = await customer('7939400574', 'FT26SYN0574A');
    await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    await dash(rev, 'POST', `/cbe/sms/${lastSms()}/reserve`, { claimId: c.id, action: 'reserve' });
    expect(await during(c.id, async () => official('FT26SYN0998Z'))).toEqual({ error: 'reference_mismatch' }); // the reviewer is told, instead of a grant on their word alone
    expect(untouched()).toEqual([NOTHING, 1, 0, 0]);
  });

  it('checked again inside the write: every SMS tied to the case, not only the one the grant uses, and one that arrives meanwhile', async () => {
    await manualMode();
    const smsRow = (sql: string, ...b: (string | number)[]) => db.raw.prepare(`UPDATE sms_candidates SET ${sql} WHERE id = ?`).run(...b, lastSms());
    const FT = (i: number) => `FT26SYN06${String(i).padStart(2, '0')}A`;
    /** What changes about the newest SMS while the grant is about to write, and the reason the reviewer then sees. */
    const cases: [string, 'tied' | 'arrives', (ref: string) => unknown][] = [
      ['evidence_disputed', 'tied', () => db.raw.prepare(`UPDATE merchant_transactions SET verification_status = 'conflict' WHERE sms_candidate_id = ?`).run(lastSms())],
      ['evidence_disputed', 'tied', () => smsRow(`verification_status = 'rejected'`)],
      ['insufficient_amount', 'arrives', (r) => smsRow(`reference_norm = ?, amount_minor = 300000`, r)],
      ['wrong_receiving_account', 'arrives', (r) => smsRow(`reference_norm = ?, account_ref = '9999'`, r)],
      ['evidence_disputed', 'arrives', (r) => smsRow(`reference_norm = ?, direction = 'outgoing'`, r)],
      ['reference_mismatch', 'tied', () => official('FT26SYN0997Z')],
      ['sms_already_used', 'arrives', (r) => smsRow(`reference_norm = ?, credit_id = ?`, r, credit('FT26SYN0996Z', { status: 'allocated' }))],
    ];
    for (const [i, [reason, kind, change]] of cases.entries()) {
      const ref = FT(i);
      const c = await customer(`79394006${String(i).padStart(2, '0')}`, ref);
      const k = credit(ref); // the grant uses this credit, so no SMS is "the" SMS
      await sms();
      if (kind === 'tied') {
        await dash(rev, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
        await dash(rev, 'POST', `/cbe/sms/${lastSms()}/reserve`, { claimId: c.id, action: 'reserve' });
      }
      const B = pausedAt(env, ALLOCATE);
      const late = grant(c.id, rev, B.env);
      await B.reached;
      change(ref);
      B.release();
      expect([i, (await late).json, money(), q(`SELECT status FROM incoming_credits WHERE id = ?`, k)]).toEqual([i, { error: reason }, NOTHING, { status: 'available' }]);
    }
    expect(n(`audit_log WHERE action = 'manual_access_granted'`)).toBe(0);

    const c = await customer('7939400699', FT(99)); // two SMS tied to the case, nothing against it: the write's own changes do not stop it
    credit(FT(99));
    await sms();
    smsRow(`reference_norm = ?`, FT(99));
    await sms();
    smsRow(`reference_norm = ?`, FT(99));
    expect((await grant(c.id, rev)).json).toMatchObject({ ok: true });
    expect([money(), n(`audit_log WHERE action = 'manual_access_granted'`)]).toEqual([ONCE, 1]);
  });

  describe('039A-FINAL: the deciding write holds only with a valid hold and valid SMS, judged once by the database clock', () => {
    const verify = (id: string, smsCandidateId: string, ref: string, on: Env = env) =>
      dash(rev, 'POST', `/cbe/claims/${id}/verify`, { smsCandidateId, reference: ref, amount: '3,150.00', currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', transactionAt: new Date(clock.now()).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true }, on);
    const lease = (id: string, action: string, cookie = rev) => dash(cookie, 'POST', `/cbe/claims/${id}/lease`, { action });
    const reserve = async (id: string, smsId = lastSms(), cookie = rev) => expect((await dash(cookie, 'POST', `/cbe/sms/${smsId}/reserve`, { claimId: id, action: 'reserve' })).status).toBe(200);
    /** Everything any decision leaves behind. */
    const traces = () => [money(), n('incoming_credits'), n('sms_candidates WHERE credit_id IS NOT NULL'), n('manual_verifications'), n('outbox WHERE dedupe_key LIKE ? OR dedupe_key LIKE ?', 'rejected:%', 'alert:manual-escalated:%'),
      n(`audit_log WHERE action IN ('manual_access_granted', 'manual_payment_verified', 'manual_claim_rejected', 'manual_case_escalated', 'payment_allocated')`)];
    const NO_TRACE = [NOTHING, 0, 0, 0, 0, 0];
    const race = async (re: RegExp, act: (on: Env) => Promise<{ json: unknown }>, meanwhile: () => unknown) => {
      const B = pausedAt(env, re);
      const late = act(B.env);
      await B.reached;
      await meanwhile();
      B.release();
      return (await late).json;
    };

    it('a contradictory SMS without a reference is reserved for the case after the check: refused, nothing is written', async () => {
      await manualMode();
      const c = await customer('7939400701', FT);
      await sms({ amount: '3,000.00' });
      expect(q(`SELECT reference_norm FROM sms_candidates`)).toEqual({ reference_norm: null });
      expect(await race(ALLOCATE, (on) => grant(c.id, rev, on), () => reserve(c.id))).toEqual({ error: 'insufficient_amount' });
      expect(traces()).toEqual(NO_TRACE);
      expect(last('7939400701').status).toBe('pending');

      const d = await customer('7939400702', 'FT26SYN0702A'); // the right amount, but its own receipt shows another payment
      await sms();
      official('FT26SYN0995Z');
      expect(await race(ALLOCATE, (on) => grant(d.id, rev, on), () => reserve(d.id))).toEqual({ error: 'reference_mismatch' });
      expect(traces()).toEqual(NO_TRACE);
    });

    it('the grant’s own steps do not disturb its check: the reserved SMS is used up, every other reservation of the case is released', async () => {
      await manualMode();
      const c = await customer('7939400703', FT);
      await lease(c.id, 'take');
      await sms();
      const used = lastSms();
      db.raw.prepare(`UPDATE sms_candidates SET reference_norm = ? WHERE id = ?`).run(FT, used);
      await reserve(c.id);
      await sms();
      await reserve(c.id);
      expect((await grant(c.id)).json).toMatchObject({ ok: true, basis: 'merchant_sms' });
      expect([money(), n('sms_candidates WHERE credit_id IS NOT NULL'), n('sms_candidates WHERE reserved_for IS NOT NULL')]).toEqual([ONCE, 1, 0]);
      expect(auditOf('manual_access_granted', c.id)).toMatchObject({ smsCandidateId: used });
    });

    it('the hold expires before the write: Grant, Deny, Escalate and the Advanced form write nothing; pressing again works', async () => {
      await manualMode();
      const c = await customer('7939400704', FT);
      await sms();
      const id = lastSms();
      let now = 0;
      const expire = () => at((now += CLAIM_LEASE_MS + S));
      for (const [name, re, act] of [
        ['grant', ALLOCATE, (on) => grant(c.id, rev, on)],
        ['deny', REJECT, (on) => deny(c.id, 'suspicious_receipt', {}, rev, on)],
        ['escalate', /manual_state = 'escalated'/, (on) => dash(rev, 'POST', `/cbe/claims/${c.id}/escalate`, { note: 'not sure' }, on)],
        ['advanced', ALLOCATE, (on) => verify(c.id, id, FT, on)],
      ] as [string, RegExp, (on: Env) => Promise<{ json: unknown }>][]) {
        await lease(c.id, 'take');
        expect([name, await race(re, act, expire)]).toEqual([name, { error: 'lease_required' }]);
        expect([name, traces(), last('7939400704').status]).toEqual([name, NO_TRACE, 'pending']);
      }
      expect((await grant(c.id)).status).toBe(200);
      expect(money()).toEqual(ONCE);
    });

    it('the hold expires while the decision is being written: the decision is whole, never half of it', async () => {
      await manualMode();
      const [a, b] = [await customer('7939400705', FT), await customer('7939400706', 'FT26SYN0706A')];
      const decided = () => n(`audit_log WHERE action IN ('manual_access_granted', 'manual_claim_rejected')`);
      let before = 0;
      db.raw.function('unixepoch', () => Math.floor(clock.now() / 1000) + (decided() > before ? 3600 : 0)); // an hour passes after the first statement
      expect((await grant(a.id)).status).toBe(200);
      expect([money(), n('incoming_credits'), n(`audit_log WHERE action = 'payment_allocated'`)]).toEqual([ONCE, 1, 1]);
      before = decided();
      expect((await deny(b.id, 'suspicious_receipt')).status).toBe(200);
      expect([last('7939400706').status, rejections(b.id)]).toEqual(['rejected', { notice: 1, audit: 1 }]);
    });

    it('the SMS the grant uses must still be usable at the write: revoked phone, released or lapsed reservation, held for another case', async () => {
      await manualMode();
      const [c, other, rev2] = [await customer('7939400707', FT), await customer('7939400708', 'FT26SYN0708A'), await session(REV2)];
      await lease(other.id, 'take', rev2);
      await sms();
      const id = lastSms();
      const set = (sql: string, table = 'sms_candidates') => db.raw.prepare(`UPDATE ${table} SET ${sql}`).run();
      const elsewhere = `reserved_by = 'tg:${REV2}', reserved_for = '${other.id}', reserved_until = '${new Date(clock.now() + 60 * S).toISOString()}'`;
      const cases: [string, () => unknown][] = [
        ['revoked', () => set(`status = 'revoked'`, 'devices')],
        ['released', () => dash(rev, 'POST', `/cbe/sms/${id}/reserve`, { claimId: c.id, action: 'release' })],
        ['lapsed', () => set(`reserved_until = '${new Date(clock.now() - S).toISOString()}'`)],
        ['held for another case', () => set(elsewhere)],
      ];
      for (const [name, change] of cases) {
        set(`status = 'active'`, 'devices');
        set(`reserved_by = NULL, reserved_for = NULL, reserved_until = NULL`);
        await lease(c.id, 'take');
        await reserve(c.id, id);
        // Never quietly turned into a grant on the reviewer's word alone.
        expect([name, await race(ALLOCATE, (on) => grant(c.id, rev, on), change)]).toEqual([name, { error: 'sms_not_available' }]);
        expect([name, traces()]).toEqual([name, NO_TRACE]);
      }
      // An SMS that carries the reference needs no reservation, but it must not be held for another case, before or at the write.
      set(`reserved_by = NULL, reserved_for = NULL, reserved_until = NULL, reference_norm = '${FT}'`);
      expect(await race(ALLOCATE, (on) => grant(c.id, rev, on), () => set(elsewhere))).toEqual({ error: 'sms_not_available' });
      expect((await grant(c.id)).json).toEqual({ error: 'sms_not_available' });
      // The Advanced form: the same.
      for (const [reason, change] of [['allocation_refused', () => set(`status = 'revoked'`, 'devices')], ['sms_not_available', () => set(elsewhere)]] as const) {
        set(`status = 'active'`, 'devices');
        set(`reserved_by = NULL, reserved_for = NULL, reserved_until = NULL`);
        expect(await race(ALLOCATE, (on) => verify(c.id, id, FT, on), change)).toEqual({ error: reason });
      }
      expect(traces()).toEqual(NO_TRACE);
      set(`reserved_by = NULL, reserved_for = NULL, reserved_until = NULL`);
      const k = credit('FT26SYN0994Z', { status: 'allocated' }); // the SMS pays for somebody else meanwhile: never twice
      const used = () => set(`verification_status = 'accepted', credit_id = '${k}'`);
      expect(await race(ALLOCATE, (on) => verify(c.id, id, FT, on), used)).toEqual({ error: 'sms_already_used' });
      set(`verification_status = 'pending', credit_id = NULL, reserved_by = NULL, reserved_for = NULL, reserved_until = NULL`);
      expect(await race(ALLOCATE, (on) => grant(c.id, rev, on), used)).toEqual({ error: 'sms_already_used' });
      expect([money(), n('incoming_credits'), n('manual_verifications')]).toEqual([NOTHING, 1, 0]);
      set(`verification_status = 'pending', credit_id = NULL`);
      db.raw.prepare(`DELETE FROM incoming_credits`).run();
      expect((await verify(c.id, id, FT)).json).toMatchObject({ ok: true });
      expect([money(), n('manual_verifications'), n('sms_candidates WHERE credit_id IS NOT NULL'), auditOf('manual_payment_verified', c.id)]).toMatchObject([ONCE, 1, 1, { smsCandidateId: id, evidenceSource: 'sms_and_official_receipt' }]);
    });

    it('the Advanced form refuses what Grant refuses: recorded evidence that contradicts what the reviewer typed', async () => {
      await manualMode();
      const cases: [string, (ref: string) => unknown][] = [
        ['insufficient_amount', (ref) => official(ref, { amount: 300000, verdict: 'incomplete' })], // the bank's own receipt says 3,000
        ['wrong_receiving_account', (ref) => official(ref, { receiver: '9999', verdict: 'incomplete' })],
        ['failed_payment', (ref) => official(ref, { status: 'reversed', verdict: 'incomplete' })],
        ['evidence_disputed', (ref) => official(ref, { verdict: 'ineligible' })],
        ['reference_mismatch', () => official('FT26SYN0993Z')], // the selected SMS's receipt is another payment
        ['evidence_disputed', () => db.raw.prepare(`UPDATE sms_candidates SET direction = 'outgoing' WHERE id = ?`).run(lastSms())],
      ];
      for (const [i, [reason, record]] of cases.entries()) {
        const ref = `FT26SYN074${i}A`;
        const c = await customer(`793940074${i}`, ref);
        await lease(c.id, 'take');
        await sms();
        record(ref);
        expect([i, (await verify(c.id, lastSms(), ref)).json]).toEqual([i, { error: reason }]);
        expect([i, traces()]).toEqual([i, NO_TRACE]);
      }
    });

    it('the Advanced form checks the same at the write: a rival claim, a disputed or changed bank record, an SMS that turns out to be different', async () => {
      await manualMode();
      const cases: [string, (ref: string, u: string) => unknown][] = [
        ['competing_claim', (ref, u) => customer(u, ref)],
        ['evidence_disputed', (ref) => official(ref, { verdict: 'conflict' })],
        ['insufficient_amount', (ref) => official(ref, { amount: 300000, verdict: 'incomplete' })],
        ['insufficient_amount', () => db.raw.prepare(`UPDATE sms_candidates SET amount_minor = 300000 WHERE id = ?`).run(lastSms())],
        ['reference_mismatch', () => official('FT26SYN0992Z')],
        ['wrong_receiving_account', () => db.raw.prepare(`UPDATE sms_candidates SET account_ref = '9999' WHERE id = ?`).run(lastSms())],
      ];
      for (const [i, [reason, change]] of cases.entries()) {
        const ref = `FT26SYN072${i}A`;
        const c = await customer(`793940072${i}`, ref);
        await lease(c.id, 'take');
        await sms();
        expect([i, await race(ALLOCATE, (on) => verify(c.id, lastSms(), ref, on), () => change(ref, `793940073${i}`))]).toEqual([i, { error: reason }]);
        expect([i, traces()]).toEqual([i, NO_TRACE]);
      }
    });
  });

  it('a rejection notice still waiting to be sent is dropped once the payment is approved, whoever queued it; without approval it is sent', async () => {
    const texts = (u: string) => mockTelegram.calls.filter((x) => x.method === 'sendMessage' && String(x.params.chat_id) === u).map((x) => String(x.params.text));
    const timeouts = (u: string) => texts(u).filter((x) => x === t('en', 'verification_timeout')).length;
    const [a, b, d] = ['7939400561', '7939400562', '7939400563'] as const;
    for (const [k, u] of [a, b, d].entries()) await customer(u, `FT26SYN056${k}A`);
    at(ATTEMPT_DEADLINE_MS + S);
    await expireClaimAttempts(env); // three automatic timeouts; their notices wait (Telegram is slow)
    for (const u of [a, b]) {
      const { claimId } = (await dash(rev, 'POST', `/cbe/claims/${last(u).id}/reopen`, {})).json as { claimId: string };
      if (u === b) {
        await manualMode();
        expect((await deny(claimId, 'merchant_sms_not_received')).status).toBe(200); // a second waiting notice, from a reviewer
        const again = (await dash(rev, 'POST', `/cbe/claims/${claimId}/reopen`, {})).json as { claimId: string };
        expect((await grant(again.claimId)).status).toBe(200);
      } else expect((await grant(claimId)).status).toBe(200);
    }
    db.raw.prepare(`UPDATE outbox SET payload = json_remove(payload, '$.claimId') WHERE dedupe_key = ?`).run(`rejected:${claimsOf(a)[0]!.id}`); // a row queued by the previous release
    await processOutbox(env);
    expect([timeouts(a), timeouts(b), timeouts(d)]).toEqual([0, 0, 1]);
    expect([!!inviteLinkFor(a), !!inviteLinkFor(b), !!inviteLinkFor(d)]).toEqual([true, true, false]);
    expect(n(`outbox WHERE dedupe_key LIKE 'rejected:%' AND status = 'skipped'`)).toBe(3);
  });

  it('another reviewer’s case is not decided over their head; a free case needs no separate step', async () => {
    await manualMode();
    const c = await customer('7939400541', FT);
    const rev2 = await session(REV2);
    await dash(rev2, 'POST', `/cbe/claims/${c.id}/lease`, { action: 'take' });
    for (const r of [await grant(c.id), await deny(c.id, 'other')]) expect(r.json).toEqual({ error: 'held_by_another_reviewer_or_closed' });
    expect(rejections(c.id)).toEqual({ notice: 0, audit: 0 });
    at(6 * 60 * S); // the hold ends after 5 minutes
    expect((await grant(c.id)).status).toBe(200);
  });
});

describe('039A: the official receipt is read after a grant', () => {
  const retrieve = (birr: string, on: Env = env) => {
    const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, on) as Promise<Response>;
    const d: Detail = { ok: true, data: transactionDetail({ debitAmount: birr, amountCredited: birr, amountCreditedWithCurrency: `ETB${birr}`, amountDebited: (Number(birr) + 1.2).toFixed(2), amountDebitedWithCurrency: `ETB${(Number(birr) + 1.2).toFixed(2)}` }) };
    return createEnrichmentWorker({ api, reader: { read: async () => null, close: async () => {} }, detail: async () => d, pageFallback: false }).runOnce();
  };
  const alerts = () => n(`outbox WHERE kind = 'notify' AND dedupe_key LIKE 'alert:attested:%'`);
  /** Timed out on Automatic, reopened and granted on the reviewer's confirmation; the SMS receipt is still unread. */
  async function attestedGrant(u: string) {
    const c = await customer(u, FT);
    at(ATTEMPT_DEADLINE_MS + S);
    await expireClaimAttempts(env);
    const r = (await dash(rev, 'POST', `/cbe/claims/${c.id}/reopen`, {})).json as { claimId: string };
    expect((await grant(r.claimId)).json).toMatchObject({ basis: 'attestation' });
  }
  it('same payment: the SMS is tied to the granted payment and cannot pay for anybody else', async () => {
    await sms();
    await attestedGrant('7939400601');
    expect(await retrieve('3150.00')).toBe('done');
    expect(q(`SELECT s.verification_status, k.template_id FROM sms_candidates s JOIN incoming_credits k ON k.id = s.credit_id`)).toEqual({ verification_status: 'accepted', template_id: 'human_attestation' });
    expect([n('incoming_credits'), money(), alerts(), n(`audit_log WHERE action = 'attested_payment_confirmed'`)]).toEqual([1, ONCE, 0, 1]);
    const other = await customer('7939400602', FT);
    expect([other.status, other.review_reason]).toEqual(['rejected', 'credit_allocated']);
  });
  it('the receipt’s credit is about to be written when the reviewer grants: one credit, the SMS is still tied to it', async () => {
    const u = '7939400621';
    await sms();
    const c = await customer(u, FT);
    at(ATTEMPT_DEADLINE_MS + S);
    await expireClaimAttempts(env);
    const { claimId } = (await dash(rev, 'POST', `/cbe/claims/${c.id}/reopen`, {})).json as { claimId: string };
    const B = pausedAt(env, /INSERT OR IGNORE INTO incoming_credits/);
    const reading = retrieve('3150.00', B.env);
    await B.reached;
    db.raw.prepare(`UPDATE merchant_transactions SET reference_norm = NULL`).run(); // the grant sees nothing of the receipt yet: the narrowest overlap
    expect((await grant(claimId)).json).toMatchObject({ basis: 'attestation' });
    B.release();
    expect(await reading).toBe('done');
    expect([n('incoming_credits'), n(`sms_candidates WHERE credit_id = (SELECT id FROM incoming_credits)`), money(), alerts()]).toEqual([1, 1, ONCE, 0]);
  });
  it('another amount: the administrators are told; access is not taken away automatically', async () => {
    await sms({ amount: '2,000.00' });
    await attestedGrant('7939400611');
    expect(await retrieve('2000.00')).toBe('done');
    expect([n('incoming_credits'), money(), n(`audit_log WHERE action = 'attested_payment_contradicted'`)]).toEqual([1, ONCE, 1]);
    expect(alerts()).toBeGreaterThan(0);
  });
});

// ---- the page ----
const available = await chromium.launch().then((b) => (b.close(), true), () => false);
if (!available) console.warn('manual-grant-039a browser tests SKIPPED: no Chromium for playwright-core (npx playwright-core install chromium-headless-shell)');
const tb = available ? it : it.skip;
const ORIGIN = 'https://dash.test';
describe('039A: the page', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  const native: string[] = [];
  beforeAll(async () => {
    if (available) browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  async function open(viewport = { width: 1280, height: 900 }) {
    const ctx = await browser.newContext({ viewport });
    const [name, value] = rev.split('=') as [string, string];
    await ctx.addCookies([{ name, value, url: ORIGIN }]);
    page = await ctx.newPage();
    native.length = 0;
    page.on('dialog', (d) => (native.push(d.message()), void d.accept()));
    await page.route(`${ORIGIN}/**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const r = await app.request(url.pathname + url.search, { method: req.method(), headers: await req.allHeaders(), body: req.postData() ?? undefined }, env);
      return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
    });
    await page.goto(`${ORIGIN}/dashboard#desk`);
    await page.locator('#desk-body table, #desk-body .empty.panel').first().waitFor();
  }
  const shot = (name: string) => (process.env.SHOTS_039A ? page.screenshot({ path: `${process.env.SHOTS_039A}/${name}.png`, fullPage: true }) : null);

  tb('Grant: the evidence in separate boxes, the exact question, no field to fill, the result on the page', async () => {
    await manualMode();
    await sms();
    const c = await customer('7939400701', FT);
    await open();
    await page.getByRole('button', { name: 'Review' }).click();
    const link = page.locator('#ws-official a[data-official]');
    await link.waitFor();
    expect(await link.getAttribute('href')).toMatch(/^https:\/\/mbreciept\.cbe\.com\.et\//);
    expect([await link.getAttribute('rel'), await link.getAttribute('target')]).toEqual(['noopener noreferrer', '_blank']);
    for (const h of ['Customer-submitted evidence (not bank-verified)', 'Merchant-side evidence', 'Official bank receipt', 'Missing or unverified']) expect(await page.getByRole('heading', { name: h }).isVisible(), h).toBe(true);
    expect(await page.locator('#ws-verify, #ws-ref').first().isVisible()).toBe(false); // the detailed form is there, closed
    await shot('case');
    await page.getByRole('button', { name: 'Grant Access' }).click();
    const dlg = page.getByRole('dialog');
    expect(await dlg.textContent()).toContain('I have independently confirmed that the correct payment was received in our designated account. Grant this customer access?');
    expect(await dlg.locator('input, textarea, select').count()).toBe(0);
    expect(await dlg.getByRole('button').allTextContents()).toEqual(['Confirm Grant', 'Cancel']);
    await shot('grant');
    await page.keyboard.press('Enter'); // Cancel has the focus: an accidental Enter grants nothing
    await dlg.waitFor({ state: 'detached' });
    expect([last('7939400701').status, money()]).toEqual(['pending', NOTHING]);
    await page.getByRole('button', { name: 'Grant Access' }).click();
    await dlg.getByRole('button', { name: 'Confirm Grant' }).click();
    await page.locator('#ws-delivery', { hasText: 'Access granted.' }).waitFor();
    expect(await page.getByRole('button', { name: 'Grant Access' }).isDisabled()).toBe(true);
    expect([last('7939400701').id, last('7939400701').status, money(), native]).toEqual([c.id, 'approved', ONCE, []]);
    await shot('granted');
  });

  tb('Deny: ten reasons, only a selection; the note appears for Other only', async () => {
    await manualMode();
    await customer('7939400711', FT);
    await open({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Review' }).click();
    await page.getByRole('button', { name: 'Deny', exact: true }).click();
    const dlg = page.getByRole('dialog');
    expect((await dlg.locator('.opt').allTextContents()).map((x) => x.trim())).toEqual(['Incorrect payment amount', 'Merchant SMS not received', 'Payment not found', 'Incorrect transaction reference', 'Wrong receiving account', 'Unclear or unreadable receipt', 'Transaction pending or unsuccessful', 'Transaction already used', 'Suspicious or manipulated receipt', 'Other']);
    const ok = dlg.getByRole('button', { name: 'Confirm Deny' });
    expect([await ok.isDisabled(), await dlg.locator('textarea').isVisible()]).toEqual([true, false]);
    await dlg.getByLabel('Other', { exact: true }).check();
    expect(await dlg.locator('textarea').isVisible()).toBe(true);
    await dlg.getByLabel('Merchant SMS not received').check();
    expect([await ok.isDisabled(), await dlg.locator('textarea').isVisible()]).toEqual([false, false]);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')).toBe(true);
    await shot('deny-phone');
    await ok.click();
    await page.locator('#ws-delivery', { hasText: 'Denied: Merchant SMS not received.' }).waitFor();
    expect(last('7939400711')).toMatchObject({ status: 'rejected', review_reason: 'merchant_sms_not_received' });
  });

  tb('a blocked grant says why and stays off; a timed-out payment is reopened from its own list', async () => {
    const c = await customer('7939400721', FT);
    at(ATTEMPT_DEADLINE_MS + S);
    await expireClaimAttempts(env);
    credit(FT, { amount: 300000 }); // the money that arrived was too little
    await open();
    await page.getByRole('button', { name: 'Timed out' }).click();
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const b = (await page.getByRole('button', { name: 'Reopen for review' }).boundingBox())!;
      expect([b.x >= 0, b.x + b.width <= width, await page.locator('[data-t=timedout]').evaluate((x) => x.scrollWidth <= x.clientWidth + 1)], `${width}: the button is on screen`).toEqual([true, true, true]);
    }
    await shot('timed-out');
    await page.getByRole('button', { name: 'Reopen for review' }).click();
    await page.locator('#ws-blocked').waitFor();
    expect(await page.locator('#ws-blocked').textContent()).toContain('The credited amount is less than the required enrollment fee.');
    expect([await page.getByRole('button', { name: 'Grant Access' }).isDisabled(), await page.getByRole('button', { name: 'Deny', exact: true }).isDisabled()]).toEqual([true, false]);
    expect(await page.locator('#desk-ws').textContent()).not.toContain('Same reference on other claims'); // the customer's own timed-out attempt is no rival
    await shot('blocked');
    expect([last('7939400721').reopened_from, money(), native]).toEqual([c.id, NOTHING, []]);
  });
});

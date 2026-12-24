// MC-PAYMENT-PERFORMANCE-FINALIZATION-033 (033F): the unified CBE verification mode (Automatic | Manual), its readiness, the latched
// manual fallback and the existing claims and jobs across switches. Staging-parity configuration (AUTO_MATCH_CBE_ENABLED=true).
// FICTIONAL evidence, in-memory database, mock Telegram, synthetic device key. Nothing reaches CBE: the processor is played by the
// test over the same authenticated routes.
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { ADMIN, call, command, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { cbeSms } from '../fixtures/cbe-enrichment.ts';
import { cbePdfPages, fictionalPdf, v2CbePdf } from '../fixtures/pdf-037.ts';
// @ts-expect-error untyped .mjs
import { contractFields } from '../../services/receipt-processor/contract.mjs';
// @ts-expect-error untyped .mjs
import { markdownText } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { workerResult } from '../../services/receipt-processor/fields.mjs';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const OWNER = '9330001';
const REV = '9330002';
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
  DASHBOARD_ROLES: `${OWNER}:owner,${REV}:reviewer`,
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number | null)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const at = (ms: number) => (clock.now = () => T0 + ms);
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...AUTH, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
/** The processor's 2-second poll, reporting its CBE retrieval (033F). */
const poll = (cbe = 'browser_json') => api('/receipts/jobs/lease', { method: 'POST', headers: { 'x-cbe-retrieval': cbe } });
async function session(tgId: string) {
  const code = await createLoginCode(env.DB, tgId);
  const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, env);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const dash = (cookie: string, method: string, path: string, body?: unknown) => call(env, method, `/dashboard/api${path}`, body, cookie);
const mode = async (cookie: string, m: 'automatic' | 'manual', confirm?: boolean) => dash(cookie, 'POST', '/cbe/mode', confirm === undefined ? { mode: m } : { mode: m, confirm });
const state = async (cookie: string) => ((await dash(cookie, 'GET', '/cbe/state')).json as { cbeMode: { requested: string; effective: string; status: string; hold: string | null; confirmRequired: boolean } }).cbeMode;
const setting = (k: string) => q<{ value: string } | undefined>(`SELECT value FROM settings WHERE key = ?`, k)?.value ?? null;

let seq = 0;
async function register(u: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, BUTTONS.register.en);
  await tap(env, u, BUTTONS.complete.en);
}
async function typeReference(u: string, provider: 'CBE' | 'telebirr', ref: string) {
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt.en, BUTTONS.receipt_again.en].find((l) => labels.includes(l)) ?? BUTTONS.receipt.en);
  await tap(env, u, provider);
  await command(env, u, ref);
}
const claimOf = (u: string) =>
  q<{ id: string; status: string; route: string | null }>(`SELECT p.id, p.status, p.route FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = ? ORDER BY p.rowid DESC LIMIT 1`, u);
const cbeMerchantSms = (o: Parameters<typeof cbeSms>[0] = {}) =>
  sendEvents(env, phone, [{ eventId: `sms-cbe-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ amount: '3,000.00', token: `v2-SYN033${String(seq).padStart(6, '0')}`, ...o }) }]);
const telebirrSms = (ref: string, amount = '3,000.00') =>
  sendEvents(env, phone, [{ eventId: `sms-tb-${++seq}-${ref}`, type: 'sms_raw', sender: '127', parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(),
    body: `Dear QA Recipient\n\nYou have received ETB ${amount} from QA Sample Payer(2519****0001) 100209 on 11/12/2026 11:59:30. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom` }]);
async function linkTelebirrPhone() {
  await telebirrSms('QASETUP033', '10.00');
  const { id } = q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`);
  await command(env, ADMIN, `/associate ${id} telebirr merchant app, 11 Dec, 10 birr test payment`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}
/** One CBE retrieval job leased and answered the way the processor answers it. */
async function enrichmentAnswer(result: Record<string, unknown>) {
  const l = await api('/receipts/enrichment/lease', { method: 'POST' });
  if (l.status !== 200) return l.status;
  const job = (await l.json()) as { id: string; lease: string; ageMs: number };
  expect(job.ageMs).toBeGreaterThanOrEqual(0);
  return (await api(`/receipts/enrichment/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease }, body: JSON.stringify(result) })).status;
}

beforeEach(async () => {
  ({ env, db } = makeEnv(STAGING));
  at(0);
  phone = await pairDevice(env);
});

describe('033F unified CBE verification mode', { timeout: 60_000 }, () => {
  it('1+2: Manual -> Automatic (fully configured) -> Manual; new claims follow the mode in effect, existing claims keep their route', async () => {
    const owner = await session(OWNER);
    expect((await mode(owner, 'manual')).status).toBe(200);
    await register('7933000001');
    await typeReference('7933000001', 'CBE', 'FT26SYN3301A');
    expect(claimOf('7933000001').route).toBe('manual');
    expect((await poll()).status).toBe(204); // the processor reports browser_json
    await cbeMerchantSms(); // the merchant phone is in contact (a phone never heard from is shown as 'needs attention')
    const r = await mode(owner, 'automatic');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ manualMode: false, cbeMode: { requested: 'automatic', effective: 'automatic', status: 'automatic_validation_pending', hold: null } });
    expect(setting('manual_cbe')).toBe('off');
    await register('7933000002');
    await typeReference('7933000002', 'CBE', 'FT26SYN3302A');
    expect(claimOf('7933000002').route).toBe('auto');
    expect(claimOf('7933000001')).toMatchObject({ route: 'manual', status: 'pending' }); // the open manual case stays with reviewers
    expect((await mode(owner, 'manual')).json).toMatchObject({ manualMode: true, cbeMode: { requested: 'manual', effective: 'manual', status: 'manual' } });
    expect(claimOf('7933000002').route).toBe('auto'); // not converted
    await cbeMerchantSms();
    expect((await api('/receipts/enrichment/lease', { method: 'POST' })).status).toBe(204); // Manual: no new bank retrieval starts
    const audit = db.raw.prepare(`SELECT action, detail FROM audit_log WHERE action IN ('manual_cbe_on', 'manual_cbe_off') ORDER BY rowid`).all() as { action: string; detail: string }[];
    expect(audit.map((a) => a.action)).toEqual(['manual_cbe_on', 'manual_cbe_off', 'manual_cbe_on']);
    expect(JSON.parse(audit[1]!.detail)).toMatchObject({ requested: 'automatic', effective: 'automatic', reason: null });
  });

  it('3: Automatic requested while retrieval is unavailable: Manual stays in effect, the reason is shown, nothing resumes by itself', async () => {
    const owner = await session(OWNER);
    expect((await mode(owner, 'manual')).status).toBe(200);
    const notPolled = await mode(owner, 'automatic');
    expect(notPolled.status).toBe(200);
    expect(notPolled.json).toMatchObject({ manualMode: true, cbeMode: { requested: 'automatic', effective: 'manual', status: 'manual_fallback', hold: 'processor_disconnected' } });
    await poll('off'); // the processor runs no CBE retrieval (for example, browser image missing)
    expect((await mode(owner, 'automatic')).json).toMatchObject({ cbeMode: { effective: 'manual', hold: 'retrieval_not_configured' } });
    await register('7933000003');
    await typeReference('7933000003', 'CBE', 'FT26SYN3303A');
    expect(claimOf('7933000003').route).toBe('manual'); // the customer still has a verification route
    at(60_000);
    await poll('browser_json'); // fixed: still Manual until the owner chooses Automatic again
    await runScheduled(env, '* * * * *');
    expect(await state(owner)).toMatchObject({ requested: 'automatic', effective: 'manual', status: 'manual_fallback' });
    expect((await mode(owner, 'automatic')).json).toMatchObject({ cbeMode: { effective: 'automatic', hold: null } }); // 5: authorized return
  });

  it('4+7: a processor silent for 3 minutes while Automatic is in effect -> latched manual fallback, audited, owners told; not on a short gap', async () => {
    const owner = await session(OWNER);
    await poll();
    expect((await mode(owner, 'automatic')).json).toMatchObject({ cbeMode: { effective: 'automatic' } });
    at(90_000);
    await runScheduled(env, '* * * * *');
    expect(setting('manual_cbe')).toBe('off'); // 90 s: a short gap does not switch
    at(4 * 60_000);
    await runScheduled(env, '* * * * *');
    expect(await state(owner)).toMatchObject({ requested: 'automatic', effective: 'manual', status: 'manual_fallback', hold: 'processor_disconnected' });
    expect(n(`audit_log WHERE action = 'cbe_mode_fallback'`)).toBe(1);
    await runScheduled(env, '* * * * *');
    expect(n(`audit_log WHERE action = 'cbe_mode_fallback'`)).toBe(1); // idempotent
    await processOutbox(env);
    expect(mockTelegram.calls.some((c) => c.method === 'sendMessage' && /CBE verification switched to MANUAL automatically \(processor disconnected\)/.test(String(c.params.text)))).toBe(true);
    await poll(); // back: no automatic resumption
    expect((await state(owner)).effective).toBe('manual');
  });

  it('10: a bank refusal latches Manual at once; Automatic again needs the explicit confirmation', async () => {
    const owner = await session(OWNER);
    await poll();
    await mode(owner, 'automatic');
    await cbeMerchantSms();
    expect(await enrichmentAnswer({ ok: false, error: 'http_error', httpStatus: 403, refused: true })).toBe(200);
    expect(await state(owner)).toMatchObject({ effective: 'manual', hold: 'access_refused', confirmRequired: true });
    expect(n(`merchant_transactions WHERE enrichment_status = 'failed'`)).toBe(1); // final: never retried
    const refused = await mode(owner, 'automatic');
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'confirmation_required', manualMode: true });
    expect((await mode(owner, 'automatic', true)).json).toMatchObject({ cbeMode: { effective: 'automatic', hold: null } });
    const audit = JSON.parse(q<{ detail: string }>(`SELECT detail FROM audit_log WHERE action = 'manual_cbe_off' ORDER BY rowid DESC LIMIT 1`).detail);
    expect(audit).toMatchObject({ confirmedAfterRefusal: true });
    // a 401/403 from a pre-033 processor (no refused flag) is the same refusal
    await cbeMerchantSms();
    expect(await enrichmentAnswer({ ok: false, error: 'http_error', httpStatus: 401 })).toBe(200);
    expect((await state(owner)).hold).toBe('access_refused');
  });

  it('repeated final retrieval failures (3 within an hour) latch the fallback; retryable ones do not', async () => {
    const owner = await session(OWNER);
    await poll();
    await mode(owner, 'automatic');
    for (let i = 0; i < 3; i++) await cbeMerchantSms();
    expect(await enrichmentAnswer({ ok: false, error: 'timeout' })).toBe(200); // retryable: the Worker's own retry schedule
    expect((await state(owner)).effective).toBe('automatic');
    expect(await enrichmentAnswer({ ok: false, error: 'unreadable' })).toBe(200);
    expect(await enrichmentAnswer({ ok: false, error: 'unsupported' })).toBe(200);
    expect((await state(owner)).effective).toBe('automatic');
    await cbeMerchantSms();
    expect(await enrichmentAnswer({ ok: false, error: 'unreadable' })).toBe(200);
    expect(await state(owner)).toMatchObject({ effective: 'manual', hold: 'retrieval_failures', confirmRequired: false });
  });

  it('6: switching during an active case keeps its route, reviewer, lease and SMS reservation; it can still be verified once', async () => {
    const owner = await session(OWNER);
    const rev = await session(REV);
    await mode(owner, 'manual');
    await register('7933000006');
    await typeReference('7933000006', 'CBE', 'FT26SYN3306A');
    const id = claimOf('7933000006').id;
    await cbeMerchantSms();
    const sid = q<{ id: string }>(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid DESC LIMIT 1`).id;
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev, 'POST', `/cbe/sms/${sid}/reserve`, { claimId: id, action: 'reserve' })).status).toBe(200);
    await poll();
    expect((await mode(owner, 'automatic')).json).toMatchObject({ cbeMode: { effective: 'automatic' } });
    expect(q(`SELECT route, assigned_to FROM payment_claims WHERE id = ?`, id)).toMatchObject({ route: 'manual', assigned_to: `tg:${REV}` });
    expect(q(`SELECT reserved_for FROM sms_candidates WHERE id = ?`, sid)).toMatchObject({ reserved_for: id });
    // this SMS is reserved for the manual case; its receipt may be read (no money moves from a read), but it is not double-used
    const v = await dash(rev, 'POST', `/cbe/claims/${id}/verify`, { smsCandidateId: sid, reference: 'FT26SYN3306A', amount: '3,000.00', currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', transactionAt: new Date(T0).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true });
    expect(v.status).toBe(200);
    expect(n(`allocations WHERE claim_id = ?`, id)).toBe(1);
    // an SMS already used is never sent to the bank afterwards (no blind replay of queued work)
    expect((await api('/receipts/enrichment/lease', { method: 'POST' })).status).toBe(204);
    expect(q(`SELECT enrichment_status, last_error FROM merchant_transactions WHERE sms_candidate_id = ?`, sid)).toMatchObject({ enrichment_status: 'failed', last_error: 'sms_already_used' });
  });

  it('8+9: only the owner may switch; simultaneous requests end in one consistent state, each audited', async () => {
    const owner = await session(OWNER);
    const rev = await session(REV);
    expect((await mode(rev, 'automatic')).status).toBe(403);
    expect((await dash(rev, 'POST', '/cbe/mode', { manual: false })).status).toBe(403);
    await poll();
    const before = n(`audit_log WHERE action IN ('manual_cbe_on', 'manual_cbe_off')`);
    const rs = await Promise.all([mode(owner, 'automatic'), mode(owner, 'manual'), mode(owner, 'automatic'), mode(owner, 'manual')]);
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const s = await state(owner);
    expect(s.requested).toBe(s.effective); // never "Manual requested, Automatic in effect" or the reverse
    expect(setting('manual_cbe')).toBe(s.effective === 'manual' ? 'on' : 'off');
    expect(n(`audit_log WHERE action IN ('manual_cbe_on', 'manual_cbe_off')`) - before).toBe(4);
    expect((await dash(owner, 'POST', '/cbe/mode', { mode: 'auto' })).status).toBe(400);
  });

  it('11: a Telebirr payment during CBE mode changes is verified automatically, once', async () => {
    const owner = await session(OWNER);
    await linkTelebirrPhone();
    await poll();
    await register('7933000011');
    await mode(owner, 'manual');
    await typeReference('7933000011', 'telebirr', 'QAT0330011');
    await mode(owner, 'automatic');
    await telebirrSms('QAT0330011');
    await mode(owner, 'manual');
    await runScheduled(env, '* * * * *');
    expect(claimOf('7933000011')).toMatchObject({ status: 'approved', route: 'auto' });
    expect(n(`allocations WHERE claim_id = ?`, claimOf('7933000011').id)).toBe(1);
    expect(n(`entitlements`)).toBe(1);
  });
});

// MC-037: a CBE PDF in Manual mode goes to the same reviewer case as a screenshot. FICTIONAL PDF in the genuine layout; the fields
// are what the processor's receipt-v2 contract returns for it (Mistral MOCKED), posted on the processor's own result route.
describe('037G manual CBE: a PDF receipt joins the existing review case and decision rules', { timeout: 60_000 }, () => {
  it('the reviewer sees the PDF read fields and kind (no broken image), the account rule still holds, one verified decision allocates once', async () => {
    const owner = await session(OWNER);
    const rev = await session(REV);
    await mode(owner, 'manual');
    const u = '7933700001';
    await register(u);
    await poll();
    await tap(env, u, BUTTONS.receipt.en);
    await tap(env, u, 'CBE');
    const pdf = fictionalPdf(2);
    mockTelegram.files.set('pdf-037-manual', pdf);
    await webhook(env, { message: { document: { file_id: 'pdf-037-manual', file_unique_id: 'pdf-037-manual', file_size: pdf.length, mime_type: 'application/pdf', file_name: 'receipt.pdf' }, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
    const job = (await (await poll()).json()) as { id: string; lease: string; kind: string };
    expect(job.kind).toBe('pdf');
    expect((await api(`/receipts/jobs/${job.id}/file`, { headers: { 'x-receipt-lease': job.lease } })).status).toBe(200);
    const read = workerResult({ ok: true, ...contractFields(v2CbePdf(), markdownText(cbePdfPages().map((markdown) => ({ markdown })))) });
    expect((await api(`/receipts/jobs/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease }, body: JSON.stringify(read) })).status).toBe(200);
    const { id, route, status } = claimOf(u);
    expect([route, status]).toEqual(['manual', 'pending']);
    const c = (await dash(rev, 'GET', `/cbe/claims/${id}`)).json as { claim: Record<string, unknown> };
    expect(c.claim).toMatchObject({ entry_method: 'receipt', receipt_kind: 'pdf', receipt_reference: 'FT26SYN0001A', receipt_amount_minor: 300000, receipt_receiver_suffix: '2065' });
    const file = await app.request(`/dashboard/api/cbe/claims/${id}/receipt`, { headers: { cookie: rev } }, env); // MC-039A: the reviewer can open the customer's PDF itself (was 404)
    expect([file.status, file.headers.get('content-type'), file.headers.get('x-content-type-options'), file.headers.get('cache-control')]).toEqual([200, 'application/pdf', 'nosniff', 'no-store']);
    expect((await file.arrayBuffer()).byteLength).toBe(pdf.length);
    expect((await app.request(`/dashboard/api/cbe/claims/${id}/receipt`, {}, env)).status).toBe(401);
    await cbeMerchantSms();
    const sid = q<{ id: string }>(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid DESC LIMIT 1`).id;
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    const verify = (receiverSuffix: string) => dash(rev, 'POST', `/cbe/claims/${id}/verify`, { smsCandidateId: sid, reference: 'FT26SYN0001A', amount: '3,000.00', currency: 'ETB', receiverSuffix, statusWord: 'Completed', transactionAt: new Date(T0).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true });
    expect((await verify('9999')).json).toMatchObject({ error: 'wrong_receiving_account' }); // not a configured CBE account
    expect(n(`allocations`)).toBe(0);
    expect((await verify('2065')).status).toBe(200);
    expect((await verify('2065')).status).not.toBe(200); // decided once
    expect([n(`allocations WHERE claim_id = ?`, id), n(`entitlements`), claimOf(u).status]).toEqual([1, 1, 'approved']);
  });
});

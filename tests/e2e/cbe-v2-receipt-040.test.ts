// MC-040: a CBE V2 receipt from the merchant phone's SMS to the customer's approval. The Worker's routes, the bot, the dashboard and the
// processor loop are the real ones, with the staging flags; in-memory database, mock Telegram, the bank's answer played by the test; races
// use a barrier. FICTIONAL data. The browser part of the same path is tests/unit/cbe-v2-receipt-040.test.ts.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { app } from '../../apps/worker/src/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { requeueEnrichment } from '../../apps/worker/src/merchant/index.ts';
import { cbeModeState, requestCbeMode } from '../../apps/worker/src/payments/cbe-mode.ts';
import { createEnrichmentWorker, type Detail } from '../../services/receipt-processor/cbe-receipt.mjs';
import { cbeSms, FT, receiptV2, transactionDetail, VAT_RECEIPT_NO } from '../fixtures/cbe-enrichment.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { call, enroll, inviteLinkFor, lastButtons, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pausedAt } from '../helpers/paused.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const OWNER = '9400001';
const REV = '9400002';
const HOUR = 3600_000;
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
let seq = 0;
const at = (ms: number) => (clock.now = () => T0 + ms);
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const tick = async () => {
  await api('/receipts/jobs/lease', { method: 'POST', headers: { 'x-cbe-retrieval': 'browser_json' } });
  await runScheduled(env, '* * * * *');
};
const answer = (payment: Record<string, unknown> = {}): Detail => ({ ok: true, version: 'v2', data: receiptV2(payment) });
const notAsked: Detail = { ok: false, error: 'unsupported', category: 'transaction_response_not_observed' };
const timedOut: Detail = { ok: false, error: 'timeout', category: 'transaction_response_timeout' };
const retrieve = (d: Detail) => createEnrichmentWorker({ api, reader: { read: async () => null, close: async () => {} }, detail: async () => d, pageFallback: false }).runOnce();
async function sms(o: Parameters<typeof cbeSms>[0] = {}) {
  const r = await sendEvents(env, phone, [{ eventId: `sms-040-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ token: `v2-SYN040${String(seq).padStart(6, '0')}`, ...o }) }]);
  expect(r.json.acks![0]!.status).toBe('accepted');
  return q<{ id: string; sms_candidate_id: string }>(`SELECT id, sms_candidate_id FROM merchant_transactions ORDER BY rowid DESC LIMIT 1`);
}
const tx = (id: string) => q<Record<string, unknown>>(`SELECT * FROM merchant_transactions WHERE id = ?`, id);
/** A new enrollment (3,150 ETB), or one agreed at 3,000 ETB while the influencer price existed; the fee is frozen in the database. */
const enrollment = async (u: string, fee = 315000) => {
  if (!q(`SELECT 1 FROM participants WHERE telegram_user_id = ?`, u)) await (fee === 300000 ? enroll({ ...env, INFLUENCER_PROGRAM_ENABLED: 'true' }, u, 'CREATOR') : enroll(env, u));
  const e = q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
  expect(e.price_minor).toBe(fee);
  return e;
};
const claim = async (u: string, ref = FT, fee?: number) => (await submitClaim(env, await enrollment(u, fee), 'cbe', ref, undefined, `tg:${u}`)) as { claimId: string; outcome: string };
const status = (id: string) => q<{ status: string }>(`SELECT status FROM payment_claims WHERE id = ?`, id).status;
const money = () => ({ credits: n('incoming_credits'), allocations: n('allocations'), access: n('entitlements'), invites: n(`outbox WHERE kind = 'issue_invite'`) });
const NOTHING = { credits: 0, allocations: 0, access: 0, invites: 0 };
const ONCE = { credits: 1, allocations: 1, access: 1, invites: 1 };
async function dash(u: string, method: string, path: string, body?: unknown) {
  const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${await createLoginCode(env.DB, u)}` }, env);
  return call(env, method, `/dashboard/api${path}`, body, r.headers.get('set-cookie')!.split(';')[0]!);
}

/** A receipt document sent in the bot and read (the reader's answer is played), as its customer would send it. */
async function upload(u: string, kind: 'pdf' | 'screenshot') {
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt_again.en, BUTTONS.receipt.en].find((l) => labels.includes(l))!);
  await tap(env, u, 'CBE');
  const id = `file-040-${++seq}`;
  const bytes = kind === 'pdf' ? new TextEncoder().encode('%PDF-1.4\n%synthetic 040\n%%EOF') : Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seq]);
  mockTelegram.files.set(id, bytes);
  const file = { file_id: id, file_unique_id: id, file_size: bytes.length };
  await webhook(env, { message: { ...(kind === 'pdf' ? { document: { ...file, mime_type: 'application/pdf', file_name: 'receipt.pdf' } } : { photo: [{ ...file, width: 900, height: 700 }] }), chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  const job = (await (await api('/receipts/jobs/lease', { method: 'POST', headers: { 'x-cbe-retrieval': 'browser_json' } })).json()) as { id: string; lease: string };
  const fields = { provider: 'cbe', reference: FT, amountMinor: 315000, receiverSuffix: '2065', status: 'completed' };
  expect((await api(`/receipts/jobs/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease }, body: JSON.stringify({ ok: true, fields }) })).status).toBe(200);
  await processOutbox(env);
}
const claimsOf = (u: string) => (db.raw.prepare(`SELECT c.status FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ? ORDER BY c.rowid`).all(u) as { status: string }[]).map((c) => c.status);

beforeEach(async () => {
  ({ env, db } = makeEnv({
    DEMO_RESET_ON_START: 'false', ALLOW_SYNTHETIC_EVENTS: 'false', AUTO_MATCH_CBE_ENABLED: 'true', AUTO_MATCH_TELEBIRR_ENABLED: 'true', REFERENCE_REDEMPTION: 'true', MANUAL_APPROVAL_OVERRIDE: 'false', INFLUENCER_PROGRAM_ENABLED: 'false',
    ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', RECEIPT_PROCESSOR_TOKEN: TOKEN, DASHBOARD_ROLES: `${OWNER}:owner,${REV}:reviewer`,
  }));
  at(0);
  phone = await pairDevice(env);
  await tick();
});

describe('040 C: a V2 receipt and the payment it proves', () => {
  it('27, 28. it corroborates the merchant SMS; the waiting claim gets one allocation and one invitation', async () => {
    const c = await claim('7940000001');
    expect(c.outcome).toBe('awaiting_credit');
    const m = await sms();
    expect(await retrieve(answer())).toBe('done');
    expect(tx(m.id)).toMatchObject({ enrichment_status: 'enriched', verification_status: 'corroborated', reference_norm: FT, amount_minor: 315000, fee_minor: 500, vat_minor: 75, total_minor: 315600, receiver_suffix: '2065', payer_suffix: '4321', receipt_id: null, transaction_at: '2026-12-11T08:58:00.000Z', extraction_source: 'json:deterministic' });
    expect(status(c.claimId)).toBe('approved');
    await processOutbox(env);
    expect(inviteLinkFor('7940000001')).toBeTruthy();
    expect(await retrieve(answer())).toBe('idle');
    await tick();
    expect(money()).toEqual(ONCE);
    expect(q(`SELECT count(*) n FROM incoming_credits WHERE reference_norm = ?`, VAT_RECEIPT_NO)).toEqual({ n: 0 });
  });

  it('14. a customer who sends the VAT receipt number is not matched by it', async () => {
    await sms();
    await retrieve(answer());
    expect((await claim('7940000002', VAT_RECEIPT_NO)).outcome).toBe('awaiting_credit');
    expect(money()).toEqual({ ...NOTHING, credits: 1 });
  });

  it.each([
    ['2,800', '2,800.00', '2800.00 ETB', 315000, 'rejected'], // 29
    ['3,000 against 3,150, with 150 of charges', '3,000.00', '3000.00 ETB', 315000, 'rejected'],
    ['3,000 against an agreed 3,000', '3,000.00', '3000.00 ETB', 300000, 'approved'], // 30
    ['3,150 against an agreed 3,000', '3,150.00', '3150.00 ETB', 300000, 'rejected'],
  ])('29, 30. %s ETB is judged by the enrollment’s own frozen fee', async (_name, inSms, amount, fee, want) => {
    await sms({ amount: inSms });
    await retrieve(answer({ amount, totalDebited: '3150.00 ETB' }));
    expect((await claim('7940000003', FT, fee)).outcome).toBe(want);
    expect(money()).toEqual(want === 'approved' ? ONCE : { ...NOTHING, credits: 1 });
  });

  it('31. a reference that was already used is refused; the same transaction from a second link records nothing', async () => {
    await sms();
    await retrieve(answer());
    expect((await claim('7940000004')).outcome).toBe('approved');
    const second = await claim('7940000005').catch((e: Error) => e);
    expect(second instanceof Error || (second as { outcome?: string }).outcome !== 'approved').toBe(true);
    const again = await sms();
    await retrieve(answer());
    expect(tx(again.id)).toMatchObject({ enrichment_status: 'duplicate', verification_status: 'conflict' });
    expect(money()).toEqual(ONCE);
  });

  it('32. the same receipt as a PDF and as a screenshot: one payment, one allocation, whoever sends it', async () => {
    const [a, b] = ['7940000040', '7940000041'];
    for (const u of [a, b]) {
      await enrollment(u);
      await startIn(env, u, 'en');
    }
    await upload(a, 'pdf');
    expect([claimsOf(a), money()]).toEqual([['pending'], NOTHING]); // the document alone proves nothing
    await sms();
    await retrieve(answer());
    await processOutbox(env);
    expect(claimsOf(a)).toEqual(['approved']);
    await upload(b, 'screenshot');
    expect(claimsOf(b)).not.toContain('approved');
    expect(money()).toEqual(ONCE);
  });

  it('33. two customers claim one transaction at the same moment (barrier): at most one is approved, one allocation', async () => {
    await enrollment('7940000006');
    await enrollment('7940000007');
    await sms();
    await retrieve(answer());
    const e6 = await enrollment('7940000006');
    const p = pausedAt(env, /INSERT INTO allocations/);
    const first = submitClaim(p.env, e6, 'cbe', FT, undefined, 'tg:7940000006').catch((e: Error) => e);
    await p.reached;
    await claim('7940000007').catch(() => null);
    p.release();
    await first;
    expect(money().allocations).toBeLessThanOrEqual(1);
    expect(n(`payment_claims WHERE status = 'approved'`)).toBe(money().allocations);
    expect(money().credits).toBe(1);
  });

  it('34. without the merchant phone’s SMS there is nothing to retrieve and nothing to approve', async () => {
    const c = await claim('7940000008');
    expect(await retrieve(answer())).toBe('idle');
    const forged = await api('/receipts/enrichment/mt_forged/result', { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': 'x' }, body: JSON.stringify({ ok: true, source: 'json', fields: { provider: 'cbe', reference: FT, amountMinor: 315000 } }) });
    expect([forged.status, status(c.claimId)]).toEqual([409, 'pending']);
    expect(money()).toEqual(NOTHING);
  });

  it.each([
    ['another account', { receiverAccount: '1****9999' }],
    ['another amount than the SMS', { amount: '3000.00 ETB' }],
    ['a failed transfer', { status: 'FAILED' }],
    ['a reversed transfer', { status: 'REVERSED' }],
    ['another currency', { amount: '3150.00 USD', totalDebited: '3156.00 USD' }],
    ['no reference', { referenceNo: undefined }],
    ['no amount', { amount: undefined }],
    ['no status', { status: undefined }],
    ['no readable time', { dateTime: '24/12/26' }],
    ['a payment of another day', { dateTime: 'Dec 5, 2026, 11:58 AM' }],
    ['another payer than the SMS', { payerAccount: '1****0000' }],
  ])('a V2 receipt with %s credits nothing', async (_name, change) => {
    const m = await sms();
    const c = await claim('7940000009');
    await retrieve(answer(change));
    expect(tx(m.id).verification_status).not.toBe('corroborated');
    expect(status(c.claimId)).toBe('pending');
    expect(money()).toEqual(NOTHING);
  });

  it('35, 36. Grant uses the V2 credit, and refuses when the V2 receipt says otherwise', async () => {
    expect((await dash(OWNER, 'POST', '/cbe/mode', { manual: true })).status).toBe(200);
    const good = await claim('7940000010');
    const bad = await claim('7940000011', 'FT26SYN0011A');
    expect((await requestCbeMode(env, 'tg:test', 'automatic')).state.effective).toBe('automatic');
    await sms();
    await retrieve(answer());
    await sms({ amount: '2,800.00' });
    await retrieve(answer({ referenceNo: 'FT26SYN0011A', amount: '2800.00 ETB' }));
    expect([status(good.claimId), status(bad.claimId)]).toEqual(['pending', 'pending']); // a reviewer's case stays the reviewer's
    expect((await dash(REV, 'POST', `/cbe/claims/${bad.claimId}/grant`, { confirmed: true })).json).toEqual({ error: 'insufficient_amount' });
    expect((await dash(REV, 'POST', `/cbe/claims/${good.claimId}/grant`, { confirmed: true })).json).toMatchObject({ ok: true, basis: 'merchant_credit' });
    expect(money()).toEqual({ ...ONCE, credits: 2 });
  });

  it('36. a payment granted earlier on the reviewer’s word: the late V2 receipt confirms it, or its contradiction is reported; never a second credit', async () => {
    await dash(OWNER, 'POST', '/cbe/mode', { manual: true });
    const c = await claim('7940000012');
    expect((await dash(REV, 'POST', `/cbe/claims/${c.claimId}/grant`, { confirmed: true })).json).toMatchObject({ ok: true, basis: 'attestation' });
    await requestCbeMode(env, 'tg:test', 'automatic');
    await sms();
    await retrieve(answer());
    expect(n(`audit_log WHERE action = 'attested_payment_confirmed'`)).toBe(1);
    expect(money()).toEqual(ONCE);
  });
});

const giveUp = (id: string, error: string, attempts: number) => db.raw.prepare(`UPDATE merchant_transactions SET enrichment_status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ?`).run(attempts, error, new Date(clock.now()).toISOString(), id);
const states = (rows: { id: string }[]) => rows.map((m) => `${tx(m.id).enrichment_status as string}:${tx(m.id).attempts as number}`);

describe('040: recovery of the receipts given up before', () => {
  /** The live state: three receipts given up within the hour, CBE in manual fallback. */
  async function incident() {
    const all = [];
    for (let i = 0; i < 3; i++) {
      at(i * 1000);
      all.push(await sms());
    }
    for (const ms of [10_000, 40_000, 340_000]) {
      at(ms);
      for (let i = 0; i < 3; i++) await retrieve(notAsked);
    }
    expect(await cbeModeState(env)).toMatchObject({ effective: 'manual', hold: 'retrieval_failures' });
    return all;
  }

  it('40. nothing leaves the manual fallback by itself, and no receipt is taken up again while it lasts', async () => {
    const rows = await incident();
    for (const ms of [HOUR, 2 * HOUR, 30 * HOUR]) {
      at(ms);
      await tick();
      expect(await retrieve(answer())).toBe('idle');
    }
    expect(await cbeModeState(env)).toMatchObject({ requested: 'automatic', effective: 'manual', hold: 'retrieval_failures' });
    expect(states(rows)).toEqual(['failed:3', 'failed:3', 'failed:3']);
    expect(money()).toEqual(NOTHING);
    await requestCbeMode(env, 'tg:test', 'automatic');
    await requestCbeMode(env, 'tg:test', 'manual');
    await tick();
    expect(states(rows)).toEqual(['failed:3', 'failed:3', 'failed:3']); // nor after a change of mind
  });

  it('39. after the owner chose Automatic again: one at a time, one more try each, audited; the customer types the same reference and is approved', async () => {
    const early = await claim('7940000020');
    const rows = await incident();
    at(2 * HOUR);
    await tick();
    expect(status(early.claimId)).toBe('rejected'); // timed out, as on 24 December
    await requestCbeMode(env, 'tg:test', 'automatic');
    await tick();
    expect(states(rows)).toEqual(['failed:3', 'failed:3', 'pending:3']); // the newest first; its count is not reset
    await tick();
    expect(states(rows)).toEqual(['failed:3', 'failed:3', 'pending:3']);
    await retrieve(answer());
    await tick();
    await retrieve(answer({ referenceNo: 'FT26SYN0021A' }));
    await tick();
    expect(await retrieve(notAsked)).toBe('done'); // still unreadable: final again at once
    expect(states(rows)).toEqual(['failed:4', 'enriched:4', 'enriched:4']);
    at(30 * HOUR);
    await tick();
    expect(states(rows)).toEqual(['failed:4', 'enriched:4', 'enriched:4']);
    await requestCbeMode(env, 'tg:test', 'manual');
    await requestCbeMode(env, 'tg:test', 'automatic');
    await tick();
    expect(states(rows)[0]).toBe('failed:4'); // choosing Automatic again and again gives no further tries
    expect(n(`audit_log WHERE action = 'merchant_receipt_requeued'`)).toBe(3);
    expect(money()).toEqual({ ...NOTHING, credits: 2 }); // evidence only: recovery approves nobody
    expect((await claim('7940000020')).outcome).toBe('approved');
    expect(status(early.claimId)).toBe('rejected'); // history stays
    expect(money()).toEqual({ ...ONCE, credits: 2 });
  });

  it('39. only unresolved receipts: not a used, rejected or reserved SMS, not a deleted text, not another failure, not one given up afterwards', async () => {
    const [used, rejected, reserved, purged, unreadable, refused, early, spent, timeout] = [await sms(), await sms(), await sms(), await sms(), await sms(), await sms(), await sms(), await sms(), await sms()];
    for (const m of [used, rejected, reserved, purged]) giveUp(m.id, 'response_not_observed', 3);
    giveUp(unreadable.id, 'unreadable', 1);
    giveUp(refused.id, 'http_error', 1);
    giveUp(early.id, 'timeout', 4); // not a state the Worker leaves: only exhausted receipts count
    giveUp(spent.id, 'response_not_observed', 4);
    giveUp(timeout.id, 'timeout', 9);
    db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at) VALUES ('k_used', 'manual_statement', 'cbe', 'FT26SYNUSED1', 315000, 'ETB', ?, ?)`).run(new Date(T0).toISOString(), new Date(T0).toISOString());
    db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = 'k_used' WHERE id = ?`).run(used.sms_candidate_id);
    db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'rejected' WHERE id = ?`).run(rejected.sms_candidate_id);
    db.raw.prepare(`UPDATE sms_candidates SET reserved_by = 'tg:1', reserved_for = 'c_x', reserved_until = ? WHERE id = ?`).run(new Date(T0 + 90 * HOUR).toISOString(), reserved.sms_candidate_id);
    db.raw.prepare(`UPDATE sms_candidates SET body = NULL WHERE id = ?`).run(purged.sms_candidate_id);
    await requestCbeMode(env, 'tg:test', 'manual');
    at(2 * HOUR);
    await tick();
    await requestCbeMode(env, 'tg:test', 'automatic');
    await tick();
    expect(tx(timeout.id)).toMatchObject({ enrichment_status: 'pending', attempts: 9 });
    expect(await retrieve(timedOut)).toBe('done');
    expect(tx(timeout.id)).toMatchObject({ enrichment_status: 'failed', attempts: 10 }); // one more try, then final
    const later = await sms();
    at(2 * HOUR + 1000);
    giveUp(later.id, 'response_not_observed', 3);
    at(5 * HOUR);
    await tick();
    expect([used, rejected, reserved, purged, unreadable, refused, early, spent, timeout, later].map((m) => tx(m.id).enrichment_status)).toEqual(Array(10).fill('failed'));
  });

  it('receipts still waiting for their next try are read by themselves once Automatic is back', async () => {
    const m = await sms();
    await retrieve(timedOut);
    await requestCbeMode(env, 'tg:test', 'manual');
    at(HOUR);
    expect(await retrieve(answer())).toBe('idle');
    await tick();
    await requestCbeMode(env, 'tg:test', 'automatic');
    expect(await retrieve(answer())).toBe('done');
    expect(tx(m.id)).toMatchObject({ enrichment_status: 'enriched', attempts: 2 });
  });

  it('the legacy receipt is still credited as before', async () => {
    await sms({ amount: '3,000.00' });
    await retrieve({ ok: true, data: transactionDetail() });
    expect((await claim('7940000030', FT, 300000)).outcome).toBe('approved');
    expect(money()).toEqual(ONCE);
  });
});

describe('040-closure: recovery is decided at the moment of the write, gives one more try, and always ends', () => {
  const poll = (cbe = 'browser_json') => api('/receipts/jobs/lease', { method: 'POST', headers: { 'x-cbe-retrieval': cbe } });
  const lease = () => api('/receipts/enrichment/lease', { method: 'POST' });
  const requeued = () => n(`audit_log WHERE action = 'merchant_receipt_requeued'`);
  /** The owner chooses Automatic again (nothing is recovered yet: no cron tick). */
  async function automaticAgain(ms = 2 * HOUR) {
    at(ms);
    await poll();
    expect((await requestCbeMode(env, 'tg:test', 'automatic')).state.effective).toBe('automatic');
    at(ms + 1000);
  }
  const consume = (m: { sms_candidate_id: string }) => {
    db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at) VALUES ('k_used', 'manual_statement', 'cbe', 'FT26SYNUSED1', 315000, 'ETB', ?, ?)`).run(new Date(T0).toISOString(), new Date(T0).toISOString());
    db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = 'k_used' WHERE id = ?`).run(m.sms_candidate_id);
  };
  const KINDS = [['unsupported', 1], ['response_not_observed', 3], ['timeout', 9]] as const;
  type Between = (m: { id: string; sms_candidate_id: string }, other: { id: string }, claimId: string) => unknown;
  const CHANGES: [string, Between][] = [
    ['a reviewer reserved the SMS', async (m, _o, claimId) => {
      expect((await dash(REV, 'POST', `/cbe/claims/${claimId}/lease`, { action: 'take' })).status).toBe(200);
      expect((await dash(REV, 'POST', `/cbe/sms/${m.sms_candidate_id}/reserve`, { claimId, action: 'reserve' })).status).toBe(200);
    }],
    ['the SMS was used for a payment', (m) => consume(m)],
    ['the SMS was linked to a credit, its status not yet changed', (m) => { consume(m); db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'pending' WHERE id = ?`).run(m.sms_candidate_id); }],
    ['the SMS was rejected', (m) => db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'rejected' WHERE id = ?`).run(m.sms_candidate_id)],
    ['the SMS text was deleted', (m) => db.raw.prepare(`UPDATE sms_candidates SET body = NULL WHERE id = ?`).run(m.sms_candidate_id)],
    ['the merchant transaction was rejected', (m) => db.raw.prepare(`UPDATE merchant_transactions SET verification_status = 'rejected' WHERE id = ?`).run(m.id)],
    ['the owner chose Manual', () => requestCbeMode(env, 'tg:test', 'manual')],
    ['the processor stopped reading CBE pages', () => db.raw.prepare(`UPDATE settings SET value = 'off' WHERE key = 'receipt_processor_cbe'`).run()],
    ['another receipt is being retried', (_m, o) => db.raw.prepare(`UPDATE merchant_transactions SET enrichment_status = 'pending', last_error = 'timeout', next_attempt_at = '2099-01-01T00:00:00.000Z' WHERE id = ?`).run(o.id)],
    ['another receipt was given up', (_m, o) => giveUp(o.id, 'unreadable', 1)],
    ['the owner’s permission is gone', () => db.raw.prepare(`DELETE FROM settings WHERE key = 'cbe_retry_given_up_before'`).run()],
  ];
  async function given(error: string, attempts: number) {
    await requestCbeMode(env, 'tg:test', 'manual');
    const c = await claim('7940000040');
    const other = await sms();
    giveUp(other.id, 'unreadable', 1);
    const m = await sms();
    giveUp(m.id, error, attempts);
    await automaticAgain();
    return { m, other, c };
  }

  describe.each(KINDS)('%s after %i tries', (error, attempts) => {
    it.each(CHANGES.filter(([name]) => error !== 'unsupported' || !name.includes('permission')))('is not taken up when, between the check and the write, %s', async (_name, change) => {
      const { m, other, c } = await given(error, attempts);
      const p = pausedAt(env, /UPDATE merchant_transactions SET enrichment_status = 'pending'/);
      const run = requeueEnrichment(p.env);
      await p.reached;
      await change(m, other, c.claimId);
      const before = tx(m.id);
      p.release();
      await run;
      expect(tx(m.id)).toEqual(before);
      expect(tx(m.id)).toMatchObject({ enrichment_status: 'failed', attempts });
      expect(requeued()).toBe(0);
    });

    it('is taken up, and audited once with its old error, when nothing changed', async () => {
      const { m } = await given(error, attempts);
      await Promise.all([requeueEnrichment(env), requeueEnrichment(env)]);
      expect(tx(m.id)).toMatchObject({ enrichment_status: 'pending', attempts });
      expect(requeued()).toBe(1);
      expect(JSON.parse(q<{ detail: string }>(`SELECT detail FROM audit_log WHERE action = 'merchant_receipt_requeued'`).detail)).toEqual({ error, attempts });
    });

    it('two recovery runs that chose different receipts take up one', async () => {
      const { m } = await given(error, attempts);
      at(0);
      const older = await sms();
      giveUp(older.id, error, attempts);
      db.raw.prepare(`UPDATE merchant_transactions SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`).run(older.id);
      at(2 * HOUR + 1000);
      const p = pausedAt(env, /UPDATE merchant_transactions SET enrichment_status = 'pending'/);
      const first = requeueEnrichment(p.env); // chose the newer
      await p.reached;
      const mark = (status: string) => db.raw.prepare(`UPDATE sms_candidates SET verification_status = ? WHERE id = ?`).run(status, m.sms_candidate_id);
      mark('rejected');
      await requeueEnrichment(env); // chooses the older
      mark('pending');
      p.release();
      await first;
      expect(states([older, m])).toEqual([`pending:${attempts}`, `failed:${attempts}`]);
      expect(requeued()).toBe(1);
    });
  });

  it('a reviewer’s open case keeps its SMS: the receipt stays with them, and Grant works as before', async () => {
    const { m, c } = await given('response_not_observed', 3);
    await CHANGES[0]![1](m, m, c.claimId);
    await tick();
    expect(states([m])).toEqual(['failed:3']);
    expect(q(`SELECT status, route FROM payment_claims WHERE id = ?`, c.claimId)).toEqual({ status: 'pending', route: 'manual' });
    expect((await dash(REV, 'POST', `/cbe/claims/${c.claimId}/grant`, { confirmed: true })).json).toMatchObject({ ok: true });
    at(3 * HOUR + 5000);
    await tick();
    expect(states([m])).toEqual(['failed:3']);
    expect(money()).toEqual(ONCE);
  });

  const failures: [string, Detail][] = [['response_not_observed', notAsked], ['timeout', timedOut], ['network', { ok: false, error: 'network' } as Detail], ['unavailable', { ok: false, error: 'unavailable' } as Detail]];
  /** Days of ticks, the owner choosing Automatic again and again: how often the bank is asked. */
  async function askedAgain(from: number) {
    let asked = 0;
    for (let h = 1; h <= 100; h += 3) {
      at(from + h * HOUR);
      await poll();
      if (h % 2) await requestCbeMode(env, 'tg:test', 'automatic');
      await tick();
      if ((await retrieve(timedOut)) === 'done') asked++;
    }
    return asked;
  }

  it.each(KINDS.slice(1).flatMap(([was, attempts]) => failures.map(([then, d]) => [was, attempts, then, d] as const)))('one more try only: %s after %i tries, then %s', async (was, attempts, then, d) => {
    const m = await sms();
    giveUp(m.id, was, attempts);
    await automaticAgain();
    await tick();
    expect(await retrieve(d)).toBe('done');
    expect(tx(m.id)).toMatchObject({ enrichment_status: 'failed', attempts: attempts + 1, last_error: then });
    expect(await askedAgain(2 * HOUR)).toBe(0);
    expect(tx(m.id)).toMatchObject({ enrichment_status: 'failed', attempts: attempts + 1 });
    expect(requeued()).toBe(1);
    expect(n(`audit_log WHERE action = 'merchant_receipt_failed'`)).toBe(1);
  }, 20_000);

  it.each([
    ['the next poll', async () => expect((await lease()).status).toBe(204)],
    ['the minute cron, with no processor', () => runScheduled(env, '* * * * *')],
    ['the minute cron, in Manual', async () => { await requestCbeMode(env, 'tg:test', 'manual'); await runScheduled(env, '* * * * *'); }],
  ])('a processor that dies during the extra try: %s ends it; the late answer is refused', async (_name, ends) => {
    const m = await sms();
    giveUp(m.id, 'response_not_observed', 3);
    await automaticAgain();
    await tick();
    const job = (await (await lease()).json()) as { id: string; lease: string };
    at(2 * HOUR + 1000 + 3 * 60_000 - 1000);
    await poll();
    await runScheduled(env, '* * * * *');
    expect(states([m])).toEqual(['processing:4']); // still its lease
    at(2 * HOUR + 1000 + 3 * 60_000 + 1000);
    await ends();
    expect(tx(m.id)).toMatchObject({ enrichment_status: 'failed', attempts: 4, last_error: 'lease_expired', lease_token: null, lease_expires_at: null });
    const late = await api(`/receipts/enrichment/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease }, body: JSON.stringify({ ok: false, error: 'timeout' }) });
    expect(late.status).toBe(409);
    expect(await askedAgain(2 * HOUR)).toBe(0);
    expect(states([m])).toEqual(['failed:4']);
    expect(n(`audit_log WHERE action = 'merchant_receipt_failed' AND subject = '${m.id}'`)).toBe(1);
    expect(money()).toEqual(NOTHING);
  }, 20_000);

  it('the last ordinary try ends in Manual too; an earlier one is leased again as before', async () => {
    const [last, early] = [await sms(), await sms()];
    db.raw.prepare(`UPDATE merchant_transactions SET attempts = 8, last_error = 'timeout' WHERE id = ?`).run(last.id);
    await lease();
    await lease();
    expect(states([last, early])).toEqual(['processing:9', 'processing:1']);
    await requestCbeMode(env, 'tg:test', 'manual');
    at(4 * 60_000);
    await runScheduled(env, '* * * * *');
    expect(states([last, early])).toEqual(['failed:9', 'processing:1']);
    await poll();
    await requestCbeMode(env, 'tg:test', 'automatic');
    expect(await retrieve(answer())).toBe('done');
    expect(tx(early.id)).toMatchObject({ enrichment_status: 'enriched', attempts: 2, last_error: null });
  });
});

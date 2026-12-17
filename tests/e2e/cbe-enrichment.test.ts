// MC-CBE-ENRICHMENT-008: genuine-format CBE merchant SMS -> official receipt retrieval (MOCKED) -> enriched merchant
// transaction -> historical reference lookup, through the real Worker routes, D1 schema and processor worker loop.
// Sanitized fictional fixtures; mock Telegram; synthetic device. No live CBE service or managed OCR is contacted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { allocate } from '../../apps/worker/src/payments/index.ts';
import { ENRICHMENT_MAX_ATTEMPTS, ENRICHMENT_RETRY_MS, lookupMerchantTransaction, merchantTransactionForSms, paymentHistoryEntry } from '../../apps/worker/src/merchant/index.ts';
import { createEnrichmentWorker, type Reader, type Retrieved } from '../../services/receipt-processor/cbe-receipt.mjs';
import { ADMIN, command, makeEnv, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pairDevice, sendEvents, signedPost, type Device } from '../helpers/device.ts';
import { FT, MERCHANT_SUFFIX, cbeSms, receiptHtml, receiptLink, type ReceiptOpts, type SmsOpts } from '../fixtures/cbe-enrichment.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let device: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const safe = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
/** MC-FINAL-PAYMENT-010: the one credit a corroborated transaction records. */
const credit = () => q<Record<string, unknown>>(`SELECT * FROM incoming_credits WHERE provider = 'cbe' AND reference_norm = ?`, FT);
const alerts = () => (db.raw.prepare(`SELECT payload FROM outbox WHERE kind = 'notify'`).all() as { payload: string }[]).map((r) => JSON.parse(r.payload).text as string);

beforeEach(async () => {
  ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', RECEIVING_ACCOUNTS: `cbe:${MERCHANT_SUFFIX},telebirr:8269`, MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', RECEIPT_PROCESSOR_TOKEN: TOKEN }));
  device = await pairDevice(env);
});

let seq = 0;
const smsEvent = (body: string, eventId = `sms-cbe-${++seq}`) => ({ eventId, type: 'sms_raw', sender: 'CBE', body, occurredAt: new Date(clock.now() - 30_000).toISOString() });
async function capture(o: SmsOpts = {}) {
  const body = cbeSms(o);
  const r = await sendEvents(env, device, [smsEvent(body)]);
  expect(r.json.acks![0]!.status).toBe('accepted');
  return { body, candidateId: q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`).id };
}
/** The processor's API client against the in-process Worker, with the processor token. */
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const noReader: Reader = { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} };
const serving = (o: ReceiptOpts = {}) => vi.fn(async (): Promise<Retrieved> => ({ ok: true, kind: 'html', body: Buffer.from(receiptHtml(o)) }));
const failing = (error: 'unavailable' | 'unsupported' | 'timeout') => vi.fn(async (): Promise<Retrieved> => ({ ok: false, error }));
const enrichOnce = (retrieve = serving()) => createEnrichmentWorker({ api, reader: noReader, retrieve }).runOnce();
const tx = (candidateId: string) => q<Record<string, unknown>>(`SELECT * FROM merchant_transactions WHERE sms_candidate_id = ?`, candidateId);

describe('merchant SMS capture queues its official receipt', () => {
  it('a CBE SMS with a receipt link queues one enrichment; the original SMS is stored unchanged; nothing financial happens', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { body, candidateId } = await capture();
    expect(fetchSpy).not.toHaveBeenCalled(); // the Worker never retrieves receipts itself
    fetchSpy.mockRestore();
    expect(q(`SELECT body FROM sms_candidates WHERE id = ?`, candidateId)).toEqual({ body });
    expect(tx(candidateId)).toMatchObject({ provider: 'cbe', device_id: device.id, sms_sender: 'CBE', enrichment_status: 'pending', verification_status: 'pending', reference_norm: null, attempts: 0 });
    expect(JSON.stringify(tx(candidateId))).not.toContain('mbreciept'); // the link is not copied into the ledger
    expect(safe()).toEqual({ credits: 0, alloc: 0, ent: 0, comm: 0, paid: 0 });
  });
  it('no link, a Telebirr SMS or an unauthorized sender queues nothing', async () => {
    await capture({ link: false });
    await sendEvents(env, device, [{ ...smsEvent(`Dear Abebe, You have received ETB 3,150.00 from Kebede Bekele (2519****1234) on 11/12/2026 11:58:12. Your transaction number is DLA1B2C3D4. ${receiptLink()}`), sender: '127' }]);
    await sendEvents(env, device, [{ ...smsEvent(cbeSms()), sender: 'CBE-FAKE' }]);
    expect(n('merchant_transactions')).toBe(0);
  });
  it('an unauthenticated request cannot submit merchant evidence', async () => {
    const res = await app.request('/device/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events: [smsEvent(cbeSms())] }) }, env);
    expect(res.status).toBe(401);
    expect(n('merchant_transactions')).toBe(0);
  });
  it('the same SMS delivered twice (replay, second event id) never yields a second transaction', async () => {
    const body = cbeSms();
    const e = smsEvent(body);
    await sendEvents(env, device, [e]);
    await sendEvents(env, device, [e]);
    await sendEvents(env, device, [smsEvent(body)]);
    expect(n('sms_candidates')).toBe(2);
    expect(n('merchant_transactions')).toBe(1);
  });
});

describe('lease and result routes', () => {
  it('fail closed without the processor token', async () => {
    await capture();
    expect((await app.request('/receipts/enrichment/lease', { method: 'POST' }, env)).status).toBe(401);
    const { env: off } = makeEnv({ RECEIVING_ACCOUNTS: `cbe:${MERCHANT_SUFFIX}` });
    expect((await app.request('/receipts/enrichment/lease', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } }, off)).status).toBe(404);
  });
  it('one lease at a time, with the link re-read from the original SMS', async () => {
    await capture();
    const first = await api('/receipts/enrichment/lease', { method: 'POST' });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(await first.json()).toMatchObject({ url: receiptLink(), leaseMs: 180_000 });
    expect((await api('/receipts/enrichment/lease', { method: 'POST' })).status).toBe(204); // duplicate retrieval prevented
  });
  it('a stale, wrong or repeated lease cannot post; a malformed or over-sharing result is refused', async () => {
    const { candidateId } = await capture();
    const job = (await (await api('/receipts/enrichment/lease', { method: 'POST' })).json()) as { id: string; lease: string };
    const post = (body: unknown, lease = job.lease) => api(`/receipts/enrichment/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': lease }, body: JSON.stringify(body) });
    expect((await post({ ok: true, source: 'html', fields: { reference: FT, body: 'raw text' } })).status).toBe(400);
    expect((await post({ ok: true, source: 'html', fields: {} }, 'wrong-lease')).status).toBe(409);
    expect((await post({ ok: true, source: 'html', fields: { reference: FT, amountMinor: 315000 } })).status).toBe(200);
    expect((await post({ ok: true, source: 'html', fields: { reference: 'FT26OTHER01A', amountMinor: 315000 } })).status).toBe(409); // idempotent
    expect(tx(candidateId)).toMatchObject({ reference_norm: FT });
  });
});

describe('enrichment outcomes', () => {
  it('successful enrichment: corroborated, every field with provenance, original SMS unchanged, one available credit, no money moved', async () => {
    const { body, candidateId } = await capture();
    expect(await enrichOnce()).toBe('done');
    const row = tx(candidateId);
    expect(row).toMatchObject({ enrichment_status: 'enriched', verification_status: 'corroborated', reference_norm: FT, receipt_id: 'RC26SYN00042', amount_minor: 315000, currency: 'ETB', payer_name: 'KEBEDE BEKELE', payer_suffix: '4321', receiver_suffix: MERCHANT_SUFFIX, recipient_name: 'SAMPLE MERCHANT TRADING', transaction_at: '2026-12-11T08:58:12.000Z', status_word: 'completed', fee_minor: 500, vat_minor: 75, total_minor: 315575, extraction_source: 'html:deterministic', review_reason: null, lease_token: null });
    expect(JSON.parse(String(row.provenance))).toMatchObject({ amountMinor: 'sms+receipt', reference: 'receipt', payerName: 'sms+receipt' });
    // MC-FINAL-PAYMENT-010 (WO-11): one available device credit with the corroborated reference, amount and receiving account.
    const k = credit();
    expect(k).toMatchObject({ source: 'device', device_id: device.id, amount_minor: 315000, currency: 'ETB', account_ref: MERCHANT_SUFFIX, payer_hint: '4321', template_id: 'cbe-receipt-v1', synthetic: 0, status: 'available', occurred_at: '2026-12-11T08:58:12.000Z', time_source: 'message', channel: 'sms' });
    expect(q(`SELECT body, reference_norm, verification_status, credit_id FROM sms_candidates WHERE id = ?`, candidateId)).toEqual({ body, reference_norm: null, verification_status: 'accepted', credit_id: k.id });
    expect(safe()).toEqual({ credits: 1, alloc: 0, ent: 0, comm: 0, paid: 0 });
    expect(n(`audit_log WHERE action = 'merchant_credit_recorded'`)).toBe(1);
    expect(q(`SELECT detail FROM audit_log WHERE action = 'merchant_transaction_enriched'`).detail).not.toMatch(/KEBEDE|FT26|mbreciept/);
  });
  it('partial enrichment: no reference on the receipt -> recorded as partial and incomplete, never searchable', async () => {
    const { candidateId } = await capture();
    await enrichOnce(serving({ reference: null }));
    expect(tx(candidateId)).toMatchObject({ enrichment_status: 'partial', verification_status: 'incomplete', reference_norm: null, receipt_id: 'RC26SYN00042', amount_minor: 315000 });
    expect(String(tx(candidateId).review_reason)).toContain('reference_missing');
  });
  it('a conflicting receiving account keeps the transaction in review and out of lookup', async () => {
    const { candidateId } = await capture();
    await enrichOnce(serving({ receiverAccount: '1****9999' }));
    expect(tx(candidateId)).toMatchObject({ enrichment_status: 'enriched', verification_status: 'conflict', receiver_suffix: null });
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toBeNull();
  });
  it("a personal account's genuine-format SMS is format evidence only: ineligible, never a commercial payment", async () => {
    const { candidateId } = await capture({ receiver: '7777' });
    await enrichOnce(serving({ receiverAccount: '1****7777' }));
    expect(tx(candidateId)).toMatchObject({ verification_status: 'ineligible', review_reason: expect.stringContaining('not_merchant_account') });
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toBeNull();
  });
  it('transient failures retry with backoff, bounded inside the SMS retention; then manual review with an admin alert', async () => {
    const { candidateId } = await capture();
    const down = failing('unavailable');
    expect(await enrichOnce(down)).toBe('done');
    expect(tx(candidateId)).toMatchObject({ enrichment_status: 'pending', attempts: 1, last_error: 'unavailable', next_attempt_at: new Date(T0 + 30_000).toISOString() }); // 033C: a quick first retry
    expect(await enrichOnce(down)).toBe('idle'); // not before the backoff
    let at = T0;
    for (const [i, wait] of ENRICHMENT_RETRY_MS.entries()) {
      at += wait;
      clock.now = () => at - 1;
      expect(await enrichOnce(down)).toBe('idle'); // never early
      clock.now = () => at;
      await enrichOnce(down);
      const last = i === ENRICHMENT_RETRY_MS.length - 1;
      expect(tx(candidateId)).toMatchObject({ enrichment_status: last ? 'failed' : 'pending', attempts: i + 2 });
    }
    expect(at - T0).toBe((68 * 60 + 35) * 60_000 + 30_000); // 033C added 30 s first: 30 s, 5 m, 30 m, 2 h, 6 h, 12 h, 24 h, 24 h
    expect(at - T0).toBeLessThan(7 * 86400_000); // inside the SMS retention
    expect(tx(candidateId)).toMatchObject({ enrichment_status: 'failed', attempts: ENRICHMENT_MAX_ATTEMPTS, last_error: 'unavailable' });
    expect(down).toHaveBeenCalledTimes(ENRICHMENT_MAX_ATTEMPTS);
    expect(alerts().some((t) => t.includes('could not be read (unavailable)') && t.includes('merchant statement'))).toBe(true);
    expect(await enrichOnce(down)).toBe('idle');
  });
  it('an unsupported format fails at once to manual review; a retry after recovery still succeeds', async () => {
    const { candidateId } = await capture();
    await enrichOnce(failing('unsupported'));
    expect(tx(candidateId)).toMatchObject({ enrichment_status: 'failed', attempts: 1 });
    const second = await capture({ token: 'v2-SYNTHETICTOKEN0002' });
    await enrichOnce(failing('timeout'));
    clock.now = () => T0 + 5 * 60_000;
    await enrichOnce(serving());
    expect(tx(second.candidateId)).toMatchObject({ enrichment_status: 'enriched', verification_status: 'corroborated', attempts: 2 });
  });
  it('a processor that dies mid-job: the lease expires, the work is re-offered, and exhausted leases fail', async () => {
    const { candidateId } = await capture();
    for (let i = 1; i <= ENRICHMENT_MAX_ATTEMPTS; i++) {
      expect((await api('/receipts/enrichment/lease', { method: 'POST' })).status).toBe(200); // leased, never answered
      clock.now = () => T0 + i * 181_000;
    }
    expect((await api('/receipts/enrichment/lease', { method: 'POST' })).status).toBe(204);
    expect(tx(candidateId)).toMatchObject({ enrichment_status: 'failed', last_error: 'lease_expired', attempts: ENRICHMENT_MAX_ATTEMPTS });
  });
  it('a rejected SMS: its receipt is never retrieved; the transaction stays ineligible after the SMS row is purged', async () => {
    const { candidateId } = await capture();
    await command(env, ADMIN, `/sms_reject ${candidateId} not ours`);
    const r = serving();
    expect(await enrichOnce(r)).toBe('idle');
    expect(r).not.toHaveBeenCalled();
    expect(tx(candidateId)).toMatchObject({ enrichment_status: 'failed', last_error: 'sms_unavailable' });
    clock.now = () => T0 + 31 * 86400_000; // 024: fixed 30-day raw SMS retention from first arrival
    await runScheduled(env, '*/5 * * * *');
    expect(n('sms_candidates')).toBe(0);
    expect(tx(candidateId)).toMatchObject({ verification_status: 'rejected' });
  });
});

describe('ledger: duplicates, collisions, lookup and allocation protection', () => {
  it('historical reference lookup: found days later without a new SMS, scoped to provider and merchant account', async () => {
    const { candidateId } = await capture();
    await enrichOnce();
    clock.now = () => T0 + 5 * 86400_000;
    const m = await lookupMerchantTransaction(env, 'cbe', ' ft26syn0001a ');
    expect(m).toMatchObject({ smsCandidateId: candidateId, reference: FT, amountMinor: 315000, receiverSuffix: MERCHANT_SUFFIX, verification: 'corroborated', allocation: 'recorded', eligible: true, creditId: credit().id });
    expect(await lookupMerchantTransaction(env, 'telebirr', FT)).toBeNull();
    const { env: other } = makeEnv({ RECEIVING_ACCOUNTS: 'cbe:1111' });
    expect(await lookupMerchantTransaction({ ...other, DB: env.DB }, 'cbe', FT)).toBeNull(); // another merchant account
    expect(await lookupMerchantTransaction(env, 'cbe', 'RC26SYN00042')).toBeNull(); // a receipt number is not a reference
  });
  it('reference collision: a second receipt with the same reference is a duplicate; both stay in review', async () => {
    const a = await capture();
    await enrichOnce();
    const b = await capture({ token: 'v2-SYNTHETICTOKEN0002' });
    await enrichOnce();
    expect(tx(b.candidateId)).toMatchObject({ enrichment_status: 'duplicate', verification_status: 'conflict', reference_norm: null });
    expect(tx(a.candidateId)).toMatchObject({ verification_status: 'conflict', reference_norm: FT });
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toMatchObject({ eligible: false });
    expect(alerts().some((t) => t.includes('Two CBE receipts carry the same reference'))).toBe(true);
  });
  it('previously allocated or reversed credits make the transaction ineligible; its history is kept', async () => {
    await capture();
    await enrichOnce();
    const k = credit().id as string;
    db.raw.prepare(`UPDATE incoming_credits SET status = 'allocated' WHERE id = ?`).run(k);
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toMatchObject({ allocation: 'allocated', creditId: k, eligible: false });
    db.raw.prepare(`UPDATE incoming_credits SET status = 'reversed' WHERE id = ?`).run(k);
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toMatchObject({ allocation: 'reversed', eligible: false, reference: FT });
  });
  it('an available credit with the reference is "recorded" and still eligible for the matching engine', async () => {
    await capture();
    await enrichOnce();
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toMatchObject({ allocation: 'recorded', eligible: true, creditId: credit().id });
  });
  it('a credit already recorded for the reference (statement entry) is kept; enrichment records no second one', async () => {
    db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at, recorded_by) VALUES ('k_avail', 'manual_statement', 'cbe', ?, 315000, 'ETB', ?, ?, 'admin:test')`).run(FT, new Date(T0).toISOString(), new Date(T0).toISOString());
    const { candidateId } = await capture();
    await enrichOnce();
    expect(n('incoming_credits')).toBe(1);
    expect(q(`SELECT verification_status, credit_id FROM sms_candidates WHERE id = ?`, candidateId)).toEqual({ verification_status: 'pending', credit_id: null });
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toMatchObject({ allocation: 'recorded', creditId: 'k_avail', eligible: true });
  });
  it('Payment History: only an allocated transaction gets an entry, in the existing contract shape plus additive fields', async () => {
    const { candidateId } = await capture();
    await enrichOnce();
    expect(paymentHistoryEntry((await merchantTransactionForSms(env, candidateId))!)).toBeNull(); // recorded, not allocated
    const k = credit().id as string;
    db.raw.prepare(`UPDATE incoming_credits SET status = 'allocated' WHERE id = ?`).run(k);
    expect(paymentHistoryEntry((await merchantTransactionForSms(env, candidateId))!)).toMatchObject({ id: k, provider: 'cbe', reference: FT, amountMinor: 315000, currency: 'ETB', occurredAt: '2026-12-11T08:58:12.000Z', status: 'verified', body: null, payerName: 'KEBEDE BEKELE', receiptId: 'RC26SYN00042', timeSource: 'receipt' });
  });
  it('retention: payer and recipient names are cleared at the SMS deadline unless allocated; reference and amount stay', async () => {
    const { candidateId } = await capture();
    await enrichOnce();
    clock.now = () => T0 + 31 * 86400_000; // 024: fixed 30-day raw SMS retention from first arrival
    await runScheduled(env, '*/5 * * * *');
    expect(tx(candidateId)).toMatchObject({ payer_name: null, recipient_name: null, reference_norm: FT, amount_minor: 315000 });
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toMatchObject({ eligible: true }); // still found for duplicate protection and matching
  });
});

describe('customer evidence vs merchant evidence', () => {
  async function claimWithReference(u: string, reference: string) {
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    await tap(env, u, 'Submit Receipt');
    await tap(env, u, 'CBE');
    await tap(env, u, 'Enter Reference Manually');
    await webhook(env, { message: { text: reference, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
    return q<{ id: string; status: string; reference_norm: string }>(`SELECT c.id, c.status, c.reference_norm FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
  }

  it('customer first: merchant evidence arriving later records the credit and sends the claim to review (P1); nothing is approved until /approve', async () => {
    const claim = await claimWithReference('7100001', FT);
    expect(claim.reference_norm).toBe(FT);
    expect(await lookupMerchantTransaction(env, 'cbe', FT)).toBeNull(); // no merchant evidence yet: nothing is manufactured
    expect(n('merchant_transactions')).toBe(0);
    await capture();
    await enrichOnce();
    // AUTO_MATCH is off: the existing matcher puts the claim in review. The account is known, so it is not a reason.
    const c = q<{ status: string; review_reason: string }>(`SELECT status, review_reason FROM payment_claims WHERE id = ?`, claim.id);
    expect(c.status).toBe('review');
    expect(c.review_reason).toContain('auto_match_disabled');
    expect(c.review_reason).not.toContain('wrong_or_unknown_account');
    expect(JSON.parse(q<{ detail: string }>(`SELECT detail FROM audit_log WHERE action = 'sms_match' AND subject = ? ORDER BY id DESC LIMIT 1`, claim.id).detail)).toMatchObject({ outcome: 'unique', basis: 'merchant', priority: 1 });
    expect(alerts().filter((t) => t.startsWith(`P1 claim ${claim.id}`))).toHaveLength(1);
    expect(safe()).toEqual({ credits: 1, alloc: 0, ent: 0, comm: 0, paid: 0 });
    // A repeated result for the same receipt changes nothing and alerts nobody again.
    const before = alerts().length;
    await enrichOnce();
    expect(alerts().length).toBe(before);
    expect(safe()).toEqual({ credits: 1, alloc: 0, ent: 0, comm: 0, paid: 0 });
    // The reviewer approves with the recorded credit: the account is the configured one, so /approve works.
    await command(env, ADMIN, `/approve ${claim.id} official receipt and statement checked`);
    expect(q(`SELECT status FROM payment_claims WHERE id = ?`, claim.id)).toEqual({ status: 'approved' });
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 0, paid: 1 });
    // WO-20: Payment History keeps its contract and adds the enriched fields.
    const [h] = (await signedPost(env, device, '/device/payments', {})).json.payments!;
    expect(h).toMatchObject({ id: credit().id, provider: 'cbe', reference: FT, amountMinor: 315000, currency: 'ETB', occurredAt: '2026-12-11T08:58:12.000Z', status: 'verified', sender: 'CBE', payerName: 'KEBEDE BEKELE', receiptId: 'RC26SYN00042', timeSource: 'receipt' });
    expect(typeof h!.body).toBe('string'); // the original SMS, as before
  });
  it('readiness (WO-18, isolated, fictional): with every gate enabled and a payer binding, the corroborated credit is auto-allocated once', async () => {
    ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', RECEIVING_ACCOUNTS: `cbe:${MERCHANT_SUFFIX},telebirr:8269`, MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', RECEIPT_PROCESSOR_TOKEN: TOKEN, AUTO_MATCH_CBE_ENABLED: 'true', ALLOWED_TEMPLATES: 'cbe-receipt-v1' }));
    device = await pairDevice(env);
    const claim = await claimWithReference('7100003', FT);
    expect(claim.status).toBe('pending'); // waiting for merchant evidence
    // Simulates a FUTURE approved payer-binding policy (claims never carry one today) in this isolated database only.
    db.raw.prepare(`UPDATE payment_claims SET payer_hint = '4321' WHERE id = ?`).run(claim.id);
    await capture();
    await enrichOnce();
    expect(q(`SELECT status FROM payment_claims WHERE id = ?`, claim.id)).toEqual({ status: 'approved' });
    expect(q(`SELECT method, actor FROM allocations`)).toEqual({ method: 'auto', actor: 'system' });
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 0, paid: 1 });
    await enrichOnce();
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 0, paid: 1 });
  });
  it('a credit whose merchant transaction is disputed after recording (second receipt, same reference) is never auto-allocated', async () => {
    await capture();
    await enrichOnce();
    await capture({ token: 'v2-SYNTHETICTOKEN0002' });
    await enrichOnce();
    const claim = await claimWithReference('7100004', FT);
    expect(claim.status).toBe('review');
    await expect(allocate(env, { claimId: claim.id, creditId: credit().id as string, method: 'auto', actor: 'system', reason: 'test' })).rejects.toThrow('merchant_disputed');
    expect(safe()).toMatchObject({ alloc: 0, ent: 0, paid: 0 });
  });
  it('merchant first: a later customer reference finds the recorded transaction; nothing is approved', async () => {
    await capture();
    await enrichOnce();
    const claim = await claimWithReference('7100002', FT);
    expect(await lookupMerchantTransaction(env, 'cbe', claim.reference_norm)).toMatchObject({ eligible: true, amountMinor: 315000 });
    expect(q(`SELECT status FROM payment_claims WHERE id = ?`, claim.id)).toEqual({ status: 'review' }); // found at submission, not approved
    expect(alerts().some((t) => t.startsWith(`P1 claim ${claim.id}`))).toBe(true);
    expect(safe()).toEqual({ credits: 1, alloc: 0, ent: 0, comm: 0, paid: 0 });
  });
});

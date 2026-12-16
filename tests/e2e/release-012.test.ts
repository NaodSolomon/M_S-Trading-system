// MC-FINAL-RELEASE-012 (WO-14). The integrated release, end to end in one process: a customer's receipt in the bot ->
// the Worker queue -> the processor's poller -> Mistral-first routing (MOCKED provider) -> the Worker result -> the claim ->
// automatic approval against independent merchant evidence -> the personal invitation. Plus the absolute 60-second deadline
// across queue waiting, late leases, late results, restarts and the claim's evidence wait. Automatic policy on, override off.
// FICTIONAL evidence, in-memory database, mock Telegram, synthetic merchant device, no key and nothing billed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { ATTEMPT_DEADLINE_MS, clock, type Env } from '../../apps/worker/src/core.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { createPoller } from '../../services/receipt-processor/poller.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
import { call, command, inviteLinkFor, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { creditEvent, pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { CBE_MD, cbeAnn, TB_MD, tbAnn, type Ann } from '../fixtures/mistral-012.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const KEY = 'test-mistral-key-NOT-REAL-0123456789';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const PDF = new TextEncoder().encode('%PDF-1.7\n% fictional\n');
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let device: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const safe = () => ({ alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
const sent = (u: string, key: Parameters<typeof t>[1]) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u && c.params.text === t('en', key)).length;

beforeEach(async () => {
  ({ env, db } = makeEnv({
    MANUAL_APPROVAL_OVERRIDE: 'false',
    REFERENCE_REDEMPTION: 'true',
    AUTO_MATCH_CBE_ENABLED: 'true',
    AUTO_MATCH_TELEBIRR_ENABLED: 'true',
    ALLOWED_TEMPLATES: 'synthetic-cbe-v1,synthetic-telebirr-v1,cbe-receipt-v1,backend-sms-v1',
    RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
    RECEIPT_PROCESSOR_TOKEN: TOKEN,
    INFLUENCER_2_NAME: 'Bertemios',
  }));
  device = await pairDevice(env);
});

/** The processor's Worker client, in process. */
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...AUTH, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const lease = () => call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);
/** Mistral-first routing with a mocked provider and a local engine that must not be needed. */
function processor(ann: Ann, md: string, local = { read: vi.fn(async () => ({ ok: false, error: 'unreadable' })), close: async () => {} }) {
  const now = () => clock.now();
  const managed = createMistralOcr({ apiKey: KEY, now, sleep: async () => {}, fetchImpl: vi.fn(async () => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(ann) }), { status: 200 })) });
  const reader = createRoutedReader({ local, managed, now });
  return { run: () => createPoller({ api, reader, now, sleep: async () => {}, once: true }).run(), reader, local };
}
let seq = 0;
async function receipt(u: string, provider: 'CBE' | 'telebirr', bytes: Uint8Array = PNG) {
  await startIn(env, u, 'en', 'ref_CREATOR'); // Kmoney: 3,000 ETB
  await tap(env, u, 'Register Now');
  await tap(env, u, 'Complete Registration');
  await lease(); // the processor is up (it polls every 2 s)
  await tap(env, u, BUTTONS.receipt.en);
  await tap(env, u, provider);
  const id = `f-${++seq}`;
  mockTelegram.files.set(id, new Uint8Array(bytes));
  const pdf = bytes[0] === 0x25;
  await webhook(env, { message: { ...(pdf ? { document: { file_id: id, file_unique_id: id, file_size: bytes.length, mime_type: 'application/pdf', file_name: 'receipt.pdf' } } : { photo: [{ file_id: id, file_unique_id: id, file_size: bytes.length, width: 900, height: 700 }] }), chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  expect(lastReply(u)).toBe(t('en', 'receipt_received'));
}
const credit = (provider: 'cbe' | 'telebirr', reference: string, accountRef: string) =>
  sendEvents(env, device, [creditEvent({ provider, reference, amountMinor: 300000, accountRef, templateId: `synthetic-${provider}-v1`, payerHint: null })]);

describe('mocked Mistral -> processor -> Worker -> automatic approval -> invitation', () => {
  it('CBE screenshot printing an FT reference, a receipt number, an invoice id and a balance: the FT is matched and the customer invited, no administrator', async () => {
    const u = '7980100001';
    await credit('cbe', 'FT26SYN0001A', '2065');
    await receipt(u, 'CBE');
    const p = processor(cbeAnn(), CBE_MD);
    expect(await p.run()).toBe(0);
    expect(p.local.read).not.toHaveBeenCalled(); // Mistral was complete
    expect(q(`SELECT reference_norm, receipt_reference, receipt_amount_minor, status, decided_by FROM payment_claims`)).toEqual({ reference_norm: 'FT26SYN0001A', receipt_reference: 'FT26SYN0001A', receipt_amount_minor: 300000, status: 'approved', decided_by: 'system' });
    expect(safe()).toEqual({ alloc: 1, ent: 1, comm: 1, paid: 1 });
    await processOutbox(env);
    expect(inviteLinkFor(u)).toMatch(/^https:\/\/t\.me\/\+mock/);
  });
  it('telebirr screenshot whose total is exactly 100 ETB above the price: approved; 100.01 ETB above: rejected and told, nothing allocated', async () => {
    const [a, b] = ['7980100002', '7980100003'];
    await credit('telebirr', 'QAS7K2M9PL', '8269');
    await credit('telebirr', 'QAS7K2M9PM', '8269');
    const boundary = (ref: string, total: string) => [tbAnn({ reference: ref, reference_visible_text: `Transaction Number: ${ref}`, total_debit: `${total} Birr` }), TB_MD.replace('QAS7K2M9PL', ref).replace('3,001.20', total)] as const;
    await receipt(a!, 'telebirr');
    expect(await processor(...boundary('QAS7K2M9PL', '3,100.00')).run()).toBe(0);
    await receipt(b!, 'telebirr');
    expect(await processor(...boundary('QAS7K2M9PM', '3,100.01')).run()).toBe(0);
    expect(q(`SELECT status FROM payment_claims WHERE reference_norm = 'QAS7K2M9PL'`)).toEqual({ status: 'approved' });
    expect(q(`SELECT status, review_reason FROM payment_claims WHERE reference_norm = 'QAS7K2M9PM'`)).toEqual({ status: 'rejected', review_reason: 'receipt_total_out_of_tolerance' });
    expect(safe()).toEqual({ alloc: 1, ent: 1, comm: 1, paid: 1 });
    await processOutbox(env);
    expect(inviteLinkFor(a!)).toBeTruthy();
    expect(inviteLinkFor(b!)).toBeUndefined();
    expect(lastReply(b!)).toBe(t('en', 'claim_rejected'));
  });
  it('a PDF (native text or scanned: Mistral reads both the same way) is matched the same way', async () => {
    const u = '7980100004';
    await credit('cbe', 'FT26SYN0001A', '2065');
    await receipt(u, 'CBE', PDF);
    expect(await processor(cbeAnn(), CBE_MD).run()).toBe(0);
    expect(safe()).toMatchObject({ alloc: 1, paid: 1 });
  });
  it('no merchant evidence: the receipt is read, the claim waits, and the attempt ends at the deadline FROM THE RECEIPT, on a processor poll, with the timeout message once', async () => {
    const u = '7980100005';
    await receipt(u, 'CBE');
    clock.now = () => T0 + 45_000; // a slow queue: the reading starts 45 s in
    expect(await processor(cbeAnn(), CBE_MD).run()).toBe(0);
    expect(q(`SELECT status FROM payment_claims`)).toEqual({ status: 'pending' });
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000; // 61 s after the receipt, 16 s after the claim: the absolute deadline counts
    await lease(); // the processor's next poll (no cron needed)
    await lease();
    expect(q(`SELECT status, review_reason FROM payment_claims`)).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    await processOutbox(env);
    await processOutbox(env);
    expect(sent(u, 'verification_timeout')).toBe(1);
    // The customer retries once the merchant evidence exists: approved at once.
    await credit('cbe', 'FT26SYN0001A', '2065');
    await tap(env, u, BUTTONS.receipt_again.en);
    await tap(env, u, 'CBE');
    await command(env, u, 'FT26SYN0001A');
    expect(safe()).toMatchObject({ alloc: 1, paid: 1 });
  });
});

describe('the absolute deadline across the queue, leases, results and restarts', () => {
  it('queue waiting: a job with less than 15 s left is never handed out; at the deadline (120 s) it fails and the customer gets the timeout message once', async () => {
    const u = '7980200001';
    await receipt(u, 'CBE');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS - 14_000;
    expect((await lease()).status).toBe(204);
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    expect((await lease()).status).toBe(204);
    expect((await lease()).status).toBe(204);
    expect(q(`SELECT status, error FROM receipt_jobs`)).toEqual({ status: 'failed', error: 'timeout' });
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
    expect(sent(u, 'verification_timeout')).toBe(1);
    expect(n('payment_claims')).toBe(0);
  });
  it('a job acquired late gets no fresh allowance: its lease ends at the deadline', async () => {
    await receipt('7980200002', 'CBE');
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS - 20_000;
    const r = await lease();
    expect(r.json).toMatchObject({ leaseMs: 20_000 });
    expect(q(`SELECT lease_expires_at FROM receipt_jobs`)).toEqual({ lease_expires_at: new Date(T0 + ATTEMPT_DEADLINE_MS).toISOString() });
  });
  it('a result that lands after the deadline is refused and creates nothing, even with merchant evidence present', async () => {
    const u = '7980200003';
    await credit('cbe', 'FT26SYN0001A', '2065');
    await receipt(u, 'CBE');
    const slow = { read: vi.fn(async () => ({ ok: false, error: 'unreadable' })), close: async () => {} };
    const p = processor(cbeAnn(), CBE_MD, slow);
    const managedRead = p.reader.read.bind(p.reader);
    p.reader.read = async (b: Uint8Array, o: object) => {
      const r = await managedRead(b, o);
      clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000; // the read finished after the deadline
      return r;
    };
    expect(await p.run()).toBe(0);
    expect(n('payment_claims')).toBe(0);
    expect(safe()).toEqual({ alloc: 0, ent: 0, comm: 0, paid: 0 });
    await lease();
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
  });
  it('processor restart mid-job and Worker restart: the job is not handed out again, and the deadline still ends it (it lives in the database)', async () => {
    const u = '7980200004';
    await receipt(u, 'CBE');
    expect((await lease()).status).toBe(200); // a processor takes the job, then dies
    clock.now = () => T0 + 30_000;
    expect((await lease()).status).toBe(204); // the restarted processor gets nothing: the lease runs to the deadline
    const restarted = { ...env }; // a fresh Worker instance: no in-memory state is involved
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    expect((await call(restarted, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH)).status).toBe(204);
    expect(q(`SELECT status, error FROM receipt_jobs`)).toEqual({ status: 'failed', error: 'timeout' });
    await processOutbox(env);
    expect(sent(u, 'verification_timeout')).toBe(1);
  });
});

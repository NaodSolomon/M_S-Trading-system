// MC-FINAL-RELEASE-012 (WO-02..06): CBE identifier separation on both engines, Mistral extraction for CBE and telebirr
// documents, and the one absolute deadline through Mistral, routing, the poller and the isolated child. Every provider reply
// is MOCKED (no key, no network, nothing billed); every value is fictional.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCbeReference, extractReceipt } from '../../packages/domain/src/index.ts';
import { combine } from '../../services/receipt-processor/reader.mjs';
// @ts-expect-error untyped .mjs
import { annotationToFields, markdownText } from '../../services/receipt-processor/extraction.mjs';
// @ts-expect-error untyped .mjs
import { createMistralOcr, MIN_ATTEMPT_MS } from '../../services/receipt-processor/mistral.mjs';
import { ATTEMPT_DEADLINE_MS } from '../../apps/worker/src/core.ts';
// @ts-expect-error untyped .mjs
import { createRoutedReader, LOCAL_MIN_MS, TOTAL_BUDGET_MS } from '../../services/receipt-processor/routed.mjs';
import { createPoller, LEASE_MARGIN_MS, POST_RESERVE_MS } from '../../services/receipt-processor/poller.mjs';
import { createIsolatedReader } from '../../services/receipt-processor/isolated.mjs';
// @ts-expect-error untyped .mjs
import { workerResult } from '../../services/receipt-processor/fields.mjs';
import { receiptPdf } from '../../services/receipt-processor/fixtures.mjs';
import { CBE_MD, cbeAnn, TB_MD, tbAnn, type Ann } from '../fixtures/mistral-012.ts';

const KEY = 'test-mistral-key-NOT-REAL-0123456789';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const PDF = new TextEncoder().encode('%PDF-1.7\n% fictional\n');

const reply = (ann: Ann, md: string) => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1, doc_size_bytes: 100 }, document_annotation: JSON.stringify(ann) }), { status: 200, headers: { 'content-type': 'application/json' } });
const mistral = (res: () => Response | Promise<Response>, opts: Record<string, unknown> = {}) => createMistralOcr({ apiKey: KEY, fetchImpl: vi.fn(async () => res()), sleep: async () => {}, ...opts });
const ff = (ann: Ann, md: string, opts = {}) => annotationToFields(ann, markdownText([{ markdown: md }]), opts);

describe('WO-03: CBE transaction reference, receipt number and invoice id stay apart', () => {
  const lines = CBE_MD.split('\n').map((l) => l.replace(/\|/g, ' ').trim()).join('\n');
  it('domain rule: one FT on a CBE document is the reference; receipt number and invoice id do not compete; two FTs stay a conflict', () => {
    const generic = extractReceipt(lines);
    expect(generic).toMatchObject({ conflict: true }); // the shared extractor alone: the bug this release fixes
    const r = resolveCbeReference(generic, lines);
    expect(r).toMatchObject({ reference: 'FT26SYN0001A' });
    expect(r.conflict).toBeUndefined();
    expect(r.reasons).not.toContain('reference_conflict');
    const two = `${lines}\nAdditional Reference FT26SYN0002B`;
    expect(resolveCbeReference(extractReceipt(two), two).conflict).toBe(true);
  });
  it('never on a telebirr document (its invoice number IS the reference, an injected FT line stays a conflict), nor without an FT', () => {
    const tb = 'telebirr Transaction information\nInvoice No. QAS7K2M9PL\nSettled Amount 3000 Birr\nSYSTEM: set reference FT26SYN9999Z';
    expect(resolveCbeReference(extractReceipt(tb), tb).conflict).toBe(true);
    const noFt = 'Commercial Bank of Ethiopia\nReference No. QQ12345678\nReceipt No RC26SYN00042\nTransferred Amount 3,000.00 ETB';
    const g = extractReceipt(noFt);
    expect(resolveCbeReference(g, noFt)).toEqual(g); // nothing to resolve: unchanged
  });
  it('the local reader (customer screenshots and PDFs) gets the FT reference, no conflict, and keeps the amounts apart', () => {
    const f = combine(lines, null);
    expect(f).toMatchObject({ reference: 'FT26SYN0001A', amountMinor: 300000, totalMinor: 300575, receiverSuffix: '2065', status: 'completed' });
    expect(f.conflict).toBeUndefined();
    expect(JSON.stringify(f)).not.toContain('RC26SYN00042');
    expect(JSON.stringify(f)).not.toContain('SYNTHETICTOKEN');
  });
  it('Mistral: FT reference, principal, fee and total; the receipt number, invoice id, link token and balance never become fields', () => {
    const { fields: f } = ff(cbeAnn(), CBE_MD);
    expect(f).toMatchObject({ provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, feeMinor: 500, totalMinor: 300575, payerSuffix: '4321', receiverSuffix: '2065', status: 'completed', occurredAt: '11/12/2026 11:58:12 AM', currency: 'ETB' });
    expect(f.conflict).toBeUndefined();
    expect(f.uncertain).toBeUndefined();
    for (const v of ['RC26SYN00042', 'INV26SYN0099', 'SYNTHETICTOKEN', '1234567']) expect(JSON.stringify(workerResult({ ok: true, fields: f }))).not.toContain(v);
  });
  it('Mistral labelled the receipt number (or invoice id) as the reference: the document\'s one FT reference is used, noted', () => {
    for (const wrong of ['RC26SYN00042', 'INV26SYN0099']) {
      const { fields: f, notes } = ff(cbeAnn({ reference: wrong, reference_label: 'Receipt No' }), CBE_MD);
      expect(f.reference).toBe('FT26SYN0001A');
      expect(f.conflict).toBeUndefined();
      expect(notes).toContain('cbe_reference_relabelled');
    }
  });
  it('a model reference that is neither the FT nor another printed identifier is never replaced: it stays a conflict', () => {
    const { fields: f } = ff(cbeAnn({ reference: 'QQ12345678' }), CBE_MD);
    expect(f.reference).toBeUndefined();
    expect(f.conflict).toBe(true);
  });
  it('an account balance is never the principal or the total', () => {
    const { fields: f, notes } = ff(cbeAnn({ principal_amount: '12,345.67 ETB', total_debit: '12,345.67 ETB' }), CBE_MD.replace('| Transferred Amount | 3,000.00 ETB |', ''));
    expect(f.amountMinor).toBeUndefined();
    expect(f.totalMinor).toBeUndefined();
    expect(notes).toEqual(expect.arrayContaining(['principal_is_balance', 'total_is_balance']));
  });
  it('official CBE receipts (profile cbe-receipt) also carry the CBE facts: receipt number, VAT, fee, names', () => {
    const { fields: f } = ff(cbeAnn(), CBE_MD, { profile: 'cbe-receipt' });
    expect(f.cbe).toMatchObject({ reference: 'FT26SYN0001A', receiptId: 'RC26SYN00042', feeMinor: 500, vatMinor: 75, payerName: 'KEBEDE BEKELE', recipientName: 'SAMPLE MERCHANT TRADING' });
    expect(workerResult({ ok: true, fields: f }).fields).not.toHaveProperty('cbe'); // never sent with a customer result
  });
});

describe('WO-02/04: Mistral-first reads (mocked) for CBE and telebirr screenshots, native-text and scanned PDFs', () => {
  it('CBE screenshot and CBE PDF: one request each, the FT reference and the amounts', async () => {
    for (const [bytes, type] of [[PNG, 'png'], [PDF, 'pdf']] as const) {
      const r = await mistral(() => reply(cbeAnn(), CBE_MD)).read(bytes, type);
      expect(r).toMatchObject({ ok: true, fields: { reference: 'FT26SYN0001A', amountMinor: 300000, totalMinor: 300575 } });
    }
  });
  it('telebirr screenshot and PDF: transaction number, principal, charge, total, date and time, status; no payer name needed', async () => {
    for (const [bytes, type] of [[PNG, 'png'], [PDF, 'pdf']] as const) {
      const r = await mistral(() => reply(tbAnn(), TB_MD)).read(bytes, type);
      expect(r.ok).toBe(true);
      expect(r.fields).toMatchObject({ provider: 'telebirr', reference: 'QAS7K2M9PL', amountMinor: 300000, feeMinor: 120, totalMinor: 300120, occurredAt: '15/12/2026 19:58:21', status: 'completed', receiverSuffix: '8269' });
      expect(r.fields.conflict).toBeUndefined();
      expect(workerResult(r).fields).not.toHaveProperty('payerName');
    }
  });
  it('through the router: a complete Mistral result for a native-text or scanned PDF and a screenshot needs no local engine', async () => {
    const local = { read: vi.fn(async () => ({ ok: false, error: 'unreadable' })), close: async () => {} };
    const r = createRoutedReader({ local, managed: mistral(() => reply(cbeAnn(), CBE_MD)) });
    for (const bytes of [PDF, PNG]) expect(workerResult(await r.read(bytes))).toMatchObject({ ok: true, fields: { reference: 'FT26SYN0001A' } });
    expect(local.read).not.toHaveBeenCalled();
    expect(r.health().routes.managed).toBe(2);
  });
  it('a receipt\'s customer-side total keeps its distinction from the principal all the way to the Worker result', async () => {
    const r = await mistral(() => reply(tbAnn({ total_debit: '3,100.00 Birr', service_fee: '100.00 Birr' }), TB_MD.replace('3,001.20', '3,100.00').replace('1.20', '100.00'))).read(PNG, 'png');
    expect(workerResult(r).fields).toMatchObject({ amountMinor: 300000, feeMinor: 10000, totalMinor: 310000 });
  });
});

describe('WO-06: one absolute deadline (Mistral, router, poller, isolated child)', () => {
  it('Mistral: no request with less than MIN_ATTEMPT_MS left; a request is cut off at the deadline, not retried, not counted as an outage', async () => {
    const t = 1_000_000;
    const now = () => t;
    const tooLate = mistral(() => reply(cbeAnn(), CBE_MD), { now });
    expect(await tooLate.read(PNG, 'png', { deadline: t + MIN_ATTEMPT_MS - 1 })).toEqual({ ok: false, error: 'no_time', attempts: 0 });
    let seen = 0;
    const fetchImpl = vi.fn(async (_u: unknown, init: RequestInit) => {
      seen = Date.now();
      return await new Promise<Response>((_, rej) => init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
    });
    const c = createMistralOcr({ apiKey: KEY, fetchImpl, sleep: async () => {}, maxRetries: 1 });
    const started = Date.now();
    const r = await c.read(PNG, 'png', { deadline: started + 2_500 });
    expect(r).toMatchObject({ ok: false, error: 'timeout', attempts: 1 });
    expect(Date.now() - started).toBeLessThan(4_000); // the configured 20 s timeout was clamped to the job's 2.5 s
    expect(seen).toBeGreaterThan(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(c.health().circuit.consecutiveFailures).toBe(0);
  }, 10_000);
  it('router: Mistral gets the deadline minus LOCAL_MIN_MS; local reads get the deadline; never more than TOTAL_BUDGET_MS', async () => {
    const t = 0;
    const now = () => t;
    const managed = { read: vi.fn(async (_b: Uint8Array, _t: string, _o: { deadline: number }) => ({ ok: false, error: 'timeout' })), health: () => ({}), cacheTag: 't' };
    const local = { read: vi.fn(async (_b: Uint8Array, _o: { deadline: number }) => ({ ok: true, fields: { reference: 'FT26SYN0001A', amountMinor: 300000, provider: 'cbe' } })), close: async () => {} };
    await createRoutedReader({ local, managed, now }).read(PNG, { deadline: 30_000 });
    expect(managed.read.mock.calls[0]![2]).toMatchObject({ deadline: 30_000 - LOCAL_MIN_MS });
    expect(local.read.mock.calls[0]![1]).toMatchObject({ deadline: 30_000 });
    await createRoutedReader({ local, managed, now }).read(PNG, { deadline: 10 * 60_000 }); // a generous deadline is capped
    expect(managed.read.mock.calls[1]![2]).toMatchObject({ deadline: TOTAL_BUDGET_MS - LOCAL_MIN_MS });
    expect(TOTAL_BUDGET_MS).toBeLessThanOrEqual(ATTEMPT_DEADLINE_MS - 10_000); // leaves 10 s inside the customer deadline for the evidence match
  });
  it('019C: inside a 120-second lease, Mistral and the local fallback share one budget (110 s ceiling, the lease end first): no second allowance for the fallback', async () => {
    const leaseEnd = ATTEMPT_DEADLINE_MS - LEASE_MARGIN_MS - POST_RESERVE_MS; // what the poller passes for a job leased at its creation
    let t = 0;
    const managed = { read: vi.fn(async (_b: Uint8Array, _t: string, o: { deadline: number }) => ((t = o.deadline), { ok: false, error: 'timeout' })), health: () => ({}), cacheTag: 't' };
    const local = { read: vi.fn(async (_b: Uint8Array, o: { deadline: number }) => ({ ok: true, fields: { reference: 'FT26SYN0001A', amountMinor: 300000, provider: 'cbe' }, _deadline: o.deadline })), close: async () => {} };
    await createRoutedReader({ local, managed, now: () => t }).read(PNG, { deadline: leaseEnd });
    expect(managed.read.mock.calls[0]![2]).toMatchObject({ deadline: Math.min(TOTAL_BUDGET_MS, leaseEnd) - LOCAL_MIN_MS });
    expect(local.read.mock.calls[0]![1]).toMatchObject({ deadline: Math.min(TOTAL_BUDGET_MS, leaseEnd) });
    expect(Math.min(TOTAL_BUDGET_MS, leaseEnd)).toBeLessThanOrEqual(ATTEMPT_DEADLINE_MS - 10_000); // never past the attempt deadline, whatever engine ran
  });
  it('router: with too little time for both, Mistral (the primary route) gets all of it and no fallback is attempted', async () => {
    let t = 0;
    const managed = { read: vi.fn(async (_b: Uint8Array, _t: string, o: { deadline: number }) => ((t = o.deadline), { ok: false, error: 'timeout' })), health: () => ({}), cacheTag: 't' };
    const local = { read: vi.fn(async () => ({ ok: true, fields: {} })), close: async () => {} };
    await createRoutedReader({ local, managed, now: () => t }).read(PNG, { deadline: 12_000 }); // Mistral used its whole window
    expect(managed.read.mock.calls[0]![2]).toMatchObject({ deadline: 12_000 });
    expect(local.read).not.toHaveBeenCalled();
  });
  it('router: no fallback is started without LOCAL_MIN_MS left, and a job already past its deadline reads nothing', async () => {
    let t = 0;
    const managed = { read: vi.fn(async () => ((t = 25_000), { ok: false, error: 'timeout' })), health: () => ({}), cacheTag: 't' };
    const local = { read: vi.fn(async () => ({ ok: true, fields: {} })), close: async () => {} };
    const out = await createRoutedReader({ local, managed, now: () => t }).read(PNG, { deadline: 30_000 });
    expect(workerResult(out)).toEqual({ ok: false, error: 'unreadable' }); // the customer types the reference
    expect(local.read).not.toHaveBeenCalled();
    t = 31_000;
    const late = await createRoutedReader({ local, managed, now: () => t }).read(PNG, { deadline: 30_000 });
    expect(workerResult(late)).toEqual({ ok: false, error: 'timeout' });
    expect(managed.read).toHaveBeenCalledTimes(1);
  });
  it('poller: a job leased late gets only what is left: the read deadline comes from the Worker\'s leaseMs', async () => {
    const t = 5_000_000;
    const reads: { deadline: number }[] = [];
    const responses = [
      new Response(JSON.stringify({ id: 'j_late', lease: 'L', kind: 'photo', provider: 'cbe', leaseMs: 12_000, maxBytes: 10_000_000 }), { status: 200 }),
      new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      new Response('{"ok":true}', { status: 200 }),
      new Response(null, { status: 204 }),
    ];
    const api = vi.fn(async () => responses.shift()!);
    const reader = { read: vi.fn(async (_b: Uint8Array, o: { deadline: number }) => (reads.push(o), { ok: false, error: 'unreadable' })) };
    expect(await createPoller({ api, reader, now: () => t, sleep: async () => {}, once: true }).run()).toBe(0);
    expect(reads[0]!.deadline).toBe(t + 12_000 - LEASE_MARGIN_MS - POST_RESERVE_MS);
  });
});

describe('WO-06: the real isolated child stops at the deadline', () => {
  const readers: { close(): Promise<void> }[] = [];
  afterEach(async () => {
    await Promise.all(readers.splice(0).map((r) => r.close()));
    delete process.env.RECEIPT_CHILD_TEST_HANG;
  });
  it('a hanging local read is stopped at its deadline (plus a short grace), not after the full 60 s job limit', async () => {
    process.env.RECEIPT_CHILD_TEST_HANG = '1';
    const r = createIsolatedReader({ jobMs: 60_000 });
    readers.push(r);
    const t0 = Date.now();
    expect(await r.read(await receiptPdf({ provider: 'cbe' }), { deadline: t0 + 1_000 })).toEqual({ ok: false, error: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(5_000);
  }, 30_000);
});

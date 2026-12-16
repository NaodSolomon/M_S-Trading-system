// 007F: currency evidence (MC-OCR-007), routing diagnostics (MC-OCR-009) and benchmark usage accounting (MC-OCR-008).
// Every provider reply is MOCKED and every value fictional: no key, no network, nothing billed.
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error untyped .mjs
import { currencyEvidence, mergeCurrency, printedCurrency, readerFields, workerResult } from '../../services/receipt-processor/fields.mjs';
// @ts-expect-error untyped .mjs
import { annotationToFields } from '../../services/receipt-processor/extraction.mjs';
import { combine } from '../../services/receipt-processor/reader.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader, mergeRecovery, workerAction } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { memoryBudget } from '../../services/receipt-processor/state.mjs';
// @ts-expect-error untyped .mjs
import { pagesText, renderSummary, score, summarize, usageDelta, usageLine, usageOf } from '../../scripts/receipt-benchmark.mjs';
import { outcomeOf, receiptResult } from '../../apps/worker/src/receipts/index.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const PDF = new TextEncoder().encode('%PDF-1.7\n% fictional\n');
const full = { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 300000, status: 'completed', occurredAt: '11/12/2026 10:15', receiverSuffix: '9876', currency: 'ETB' };
const omit = (o: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

describe('MC-OCR-007 currency evidence', () => {
  it('explicit ETB / Birr / ብር, unsupported (USD, $), absent, unclear, conflicting', () => {
    expect([currencyEvidence('Transferred Amount: 3,000.00 ETB'), currencyEvidence('Settled 3,300.00 Birr'), currencyEvidence('3,000.00 ብር')]).toEqual(['ETB', 'ETB', 'ETB']);
    expect([currencyEvidence('Amount USD 3,000.00'), currencyEvidence('3000 euros'), currencyEvidence('3,000.00', '$')]).toEqual(['foreign', 'foreign', 'foreign']);
    // OCR noise: a glyph read as $ or € beside digits on a genuine ETB receipt is not a currency (symbols count only as printed).
    expect([currencyEvidence('Settled Amount $3,000.00 ETB'), currencyEvidence('Total 9€ 3,000.00 Birr')]).toEqual(['ETB', 'ETB']);
    expect(currencyEvidence('Amount 3,000.00')).toBeUndefined(); // absent: never assumed to be ETB
    expect(currencyEvidence('Amount 3,000.00', 'B1rr')).toBe('unclear'); // printed but not recognisable
    expect(currencyEvidence('Amount 3,000.00 ETB (rate 1 USD)')).toBe('conflict');
    expect(currencyEvidence('Amount 3,000.00 ETB', 'USD')).toBe('conflict'); // printed value disagrees with the text
    expect(currencyEvidence('Amount 3,000.00', 'USD')).toBe('foreign');
    // Not foreign: telebirr (contains "birr"), English words that look like codes, markdown maths delimiters.
    expect([currencyEvidence('telebirr Try again 3000'), currencyEvidence('Try $x$ again 3,000.00 ETB')]).toEqual([undefined, 'ETB']);
    expect([printedCurrency('(ETB)'), printedCurrency('Br.'), printedCurrency(''), printedCurrency(null), printedCurrency('KES')]).toEqual(['ETB', 'ETB', undefined, undefined, 'foreign']);
    expect([mergeCurrency('ETB', undefined), mergeCurrency(undefined, 'ETB'), mergeCurrency('ETB', 'ETB'), mergeCurrency('ETB', 'foreign')]).toEqual(['ETB', 'ETB', 'ETB', 'conflict']);
  });

  it('a non-ETB amount is never reported as an ETB amount: every amount withheld, the reason says why', () => {
    const base = { reference: 'FT26SYN1001A', amountMinor: 300000, feeMinor: 50, totalMinor: 300050, reasons: [] };
    expect(readerFields({ ...base, currency: 'foreign' })).toEqual({ reference: 'FT26SYN1001A', reasons: ['amount_missing'], currency: 'foreign' });
    expect(readerFields({ ...base, currency: 'conflict' })).toEqual({ reference: 'FT26SYN1001A', reasons: ['amount_conflict'], currency: 'conflict' });
    expect(readerFields({ ...base, currency: 'unclear' }).amountMinor).toBeUndefined();
    expect(readerFields({ ...base, currency: 'ETB' })).toMatchObject({ amountMinor: 300000, currency: 'ETB' });
    expect(readerFields(base)).toMatchObject({ amountMinor: 300000 }); // absent: the amount stays evidence, currency unknown
    expect(readerFields(base).currency).toBeUndefined();
    expect(readerFields({ ...base, currency: 'GBP' }).currency).toBeUndefined(); // only the four internal values exist
  });

  it('currency never reaches the Worker: its strict schema refuses it, the projection removes it', () => {
    const internal = readerFields({ reference: 'FT26SYN1001A', amountMinor: 300000, currency: 'ETB' });
    expect(receiptResult.safeParse({ ok: true, fields: internal }).success).toBe(false); // why the projection matters
    expect(receiptResult.safeParse(workerResult({ ok: true, fields: internal, diagnostics: { route: 'managed' } })).success).toBe(true);
    expect(workerResult({ ok: true, fields: internal, timingsMs: { total: 3 }, diagnostics: {} })).toEqual({ ok: true, fields: { reference: 'FT26SYN1001A', amountMinor: 300000 }, timingsMs: { total: 3 } });
    expect(workerResult({ ok: false, error: 'unreadable', diagnostics: {} })).toEqual({ ok: false, error: 'unreadable' });
  });

  const MD = ['Commercial Bank of Ethiopia', 'Status: Completed', 'Payment Date: 11/12/2026 10:15', 'Reference No: FT26SYN1001A', 'Transferred Amount: 3,000.00 USD'].join('\n');
  const ann = (over: Record<string, unknown> = {}) => ({
    schema_version: 'receipt-v1', provider: 'cbe', provider_evidence: 'Commercial Bank of Ethiopia', document_type: 'transfer_receipt', stated_status: 'Completed', source_page_count: 1,
    reference: 'FT26SYN1001A', reference_label: 'Reference No', reference_visible_text: 'Reference No: FT26SYN1001A', transaction_date: '11/12/2026', transaction_time: '10:15', date_label: 'Payment Date', currency: 'USD',
    principal_amount: '3,000.00', principal_label: 'Transferred Amount', service_fee: null, vat: null, levy: null, total_debit: null, other_charges: [],
    payer_name: null, payer_account_suffix: null, receiver_name: null, receiver_account_suffix: null, source_page: 0,
    supporting_text: [], missing_fields: [], contradictory_fields: [], ambiguous_characters: [], warnings: [], embedded_instructions_detected: false, ...over,
  });

  it('managed reader: a USD receipt keeps its reference but reports no amount; printed ETB over USD text is a conflict', () => {
    const usd = annotationToFields(ann(), MD);
    expect(usd.fields).toMatchObject({ reference: 'FT26SYN1001A', provider: 'cbe', currency: 'foreign' });
    expect(usd.fields.amountMinor).toBeUndefined();
    expect(usd.fields.reasons).toContain('amount_missing');
    expect(usd.notes).toContain('currency_foreign');
    const clash = annotationToFields(ann({ currency: 'ETB' }), MD);
    expect(clash.fields).toMatchObject({ currency: 'conflict', reasons: expect.arrayContaining(['amount_conflict']) });
    expect(clash.fields.amountMinor).toBeUndefined();
    const etb = annotationToFields(ann({ currency: 'ETB' }), MD.replace('USD', 'ETB'));
    expect(etb.fields).toMatchObject({ amountMinor: 300000, currency: 'ETB' });
  });

  it('local reader: the same rule on the text it read', () => {
    expect(combine(MD.replace('USD', 'ETB'), null)).toMatchObject({ amountMinor: 300000, currency: 'ETB' });
    const usd = combine(MD, null);
    expect(usd).toMatchObject({ reference: 'FT26SYN1001A', currency: 'foreign' });
    expect(usd.amountMinor).toBeUndefined();
    expect(combine(MD.replace(' USD', ''), null).currency).toBeUndefined();
  });

  it('quality recovery: two engines with different currency evidence are a conflict, and the amount is withheld', () => {
    const m = mergeRecovery({ reference: 'FT26SYN1001A', amountMinor: 300000, currency: 'ETB' }, { provider: 'cbe', currency: 'foreign' });
    expect(m).toMatchObject({ reference: 'FT26SYN1001A', provider: 'cbe', currency: 'conflict', reasons: expect.arrayContaining(['amount_conflict']) });
    expect(m.amountMinor).toBeUndefined();
    expect(mergeRecovery({ reference: 'FT26SYN1001A' }, { reference: 'FT26SYN1001A', amountMinor: 300000, currency: 'ETB' })).toMatchObject({ amountMinor: 300000, currency: 'ETB' });
  });
});

describe('MC-OCR-009 routing diagnostics', () => {
  type R = Record<string, unknown>;
  function setup({ managedRes, native, localFull }: { managedRes: R; native?: R; localFull?: R }) {
    const local = { read: vi.fn(async (_b: Uint8Array, o?: { nativeOnly?: boolean }) => (o?.nativeOnly ? (native ?? { ok: false, error: 'no_text_layer' }) : (localFull ?? { ok: false, error: 'unreadable' }))), close: vi.fn() };
    const managed = { read: vi.fn(async () => managedRes), health: () => ({}), cacheTag: 't' };
    const logs: string[] = [];
    return { r: createRoutedReader({ local, managed, log: (x: string) => logs.push(x) }), local, logs };
  }

  it('a complete supported-provider extraction finishes through managed, without any local read', async () => {
    const s = setup({ managedRes: { ok: true, fields: full, attempts: 1 } });
    const out = await s.r.read(PNG);
    expect(s.local.read).not.toHaveBeenCalled();
    expect(out.diagnostics).toMatchObject({ route: 'managed', source: 'managed', complete: true, missing: [], workerAction: 'submit_reference', currency: 'ETB', managed: { attempted: true, responded: true, validated: true, kept: ['provider', 'reference', 'amountMinor', 'status', 'occurredAt', 'receiverSuffix'] }, recovery: { attempted: false }, fallback: { attempted: false } });
  });

  it('fictional/unknown provider: Mistral\'s reference and amount are kept and visible; not hidden behind manual review; no provider is invented', async () => {
    const managedRes = { ok: true, fields: { ...omit(full, 'provider'), reasons: ['provider_unknown'] }, attempts: 1 };
    const s = setup({ managedRes, localFull: { ok: true, fields: { reference: 'FT26SYN1001A', reasons: ['provider_unknown'] } } });
    const out = await s.r.read(PNG);
    expect(out.fields.provider).toBeUndefined();
    expect(out.fields.reasons).toEqual(['provider_unknown']);
    // 019B: a missing provider alone starts no second reading (the local engine names a provider from the same visible text only).
    expect(out.diagnostics).toMatchObject({ route: 'managed', complete: false, missing: ['provider'], workerAction: 'submit_reference', recovery: { attempted: false } });
    expect(s.local.read).not.toHaveBeenCalled();
    expect(out.diagnostics.managed.kept).toEqual(expect.arrayContaining(['reference', 'amountMinor', 'occurredAt']));
    expect(s.r.health().routes).toMatchObject({ managed: 1, manual_review: 0 });
    expect(s.logs.join('\n')).not.toMatch(/FT26SYN1001A|300000/);
  });

  it('recovery that fills a gap is quality_recovery; one that adds nothing keeps the managed route', async () => {
    const filled = setup({ managedRes: { ok: true, fields: omit(full, 'occurredAt'), attempts: 1 }, localFull: { ok: true, fields: { occurredAt: '11/12/2026 10:15' } } });
    expect((await filled.r.read(PNG)).diagnostics).toMatchObject({ route: 'quality_recovery', recovery: { filled: ['occurredAt'] }, complete: true });
    const nothing = setup({ managedRes: { ok: true, fields: omit(full, 'occurredAt'), attempts: 1 }, localFull: { ok: true, fields: {} } });
    expect((await nothing.r.read(PNG)).diagnostics).toMatchObject({ route: 'managed', complete: false, missing: ['occurredAt'] });
  });

  it('missing currency alone triggers nothing and is reported as absent', async () => {
    const s = setup({ managedRes: { ok: true, fields: omit(full, 'currency'), attempts: 1 } });
    const out = await s.r.read(PNG);
    expect(s.local.read).not.toHaveBeenCalled();
    expect(out.diagnostics).toMatchObject({ route: 'managed', currency: null, complete: true });
  });

  it('a conflict, or no usable reference, is manual_review; the managed fields are still listed', async () => {
    const clash = setup({ managedRes: { ok: true, fields: { ...omit(full, 'amountMinor'), reasons: ['amount_missing'] }, attempts: 1 }, localFull: { ok: true, fields: { reference: 'FT26SYN7777B', amountMinor: 300000 } } });
    const out = await clash.r.read(PNG);
    expect(out.diagnostics).toMatchObject({ route: 'manual_review', source: 'quality_recovery', flagged: ['conflict'], workerAction: 'ask_reference' });
    expect(out.diagnostics.managed.fields).toEqual(expect.arrayContaining(['reference', 'provider']));
    const noRef = setup({ managedRes: { ok: true, fields: { ...omit(full, 'reference'), reasons: ['no_reference'] }, attempts: 1 } });
    expect((await noRef.r.read(PDF)).diagnostics).toMatchObject({ route: 'manual_review', source: 'managed', missing: ['reference'], recovery: { attempted: true, source: 'ocr' } });
  });

  it('managed failure: the stages say Mistral failed and which fallback ran', async () => {
    const s = setup({ managedRes: { ok: false, error: 'auth', attempts: 1, responded: true }, native: { ok: true, fields: full } });
    expect((await s.r.read(PDF)).diagnostics).toMatchObject({ route: 'local_native_fallback', managed: { attempted: true, responded: true, validated: false, error: 'auth', fields: [] }, fallback: { attempted: true, source: 'native' } });
  });

  it('workerAction mirrors the Worker: a usable reference is submitted; otherwise the Worker outcome decides', () => {
    expect(workerAction({ ok: true, fields: { reference: 'AB12CD34' } })).toBe('submit_reference');
    expect(workerAction({ ok: true, fields: { reference: 'AB12CD34', uncertain: true } })).toBe('ask_reference');
    const map: Record<string, string> = { found: 'ask_reference', unreadable: 'ask_reference', unsupported: 'file_unsupported', unavailable: 'processing_unavailable' };
    for (const r of [{ ok: true, fields: { reference: 'AB12CD34', amountMinor: 1, conflict: true } }, { ok: true, fields: {} }, { ok: false, error: 'encrypted' }, { ok: false, error: 'too_large' }, { ok: false, error: 'unreadable' }, { ok: false, error: 'timeout' }, { ok: false, error: 'download' }] as const) {
      expect(workerAction(r)).toBe(map[outcomeOf(r as never)]);
    }
  });

  it('a failing cache is a miss (counted), never a crash; the request still goes through the budget', async () => {
    const local = { read: vi.fn(), close: vi.fn() };
    const managed = { read: vi.fn(async () => ({ ok: true, fields: full, attempts: 1 })), health: () => ({}), cacheTag: 't' };
    const boom = () => {
      throw new Error('disk I/O error');
    };
    const r = createRoutedReader({ local, managed, cache: { get: boom, set: boom } });
    expect((await r.read(PNG)).diagnostics.route).toBe('managed');
    expect(r.health().outcomes.cacheErrors).toBe(2);
  });
});

describe('MC-OCR-008 benchmark usage accounting', () => {
  it('run budget: measured, estimated, refused-before-processing and unknown outcomes are kept apart', () => {
    const b = memoryBudget({ maxRequests: 5, maxSpendUsd: 1, pricePer1000Pages: 5 });
    const empty = b.snapshot().run;
    b.settle(b.reserve(1).id, 1); // PNG, 1 page reported
    b.settle(b.reserve(3).id, 1); // PDF: 3 reserved, 1 reported
    expect(b.snapshot().run).toMatchObject({ requests: 2, accepted: 2, pages: { measured: 2, estimated: 0, total: 2 }, estimatedUsd: 0.01 });
    b.settle(b.reserve(1).id, undefined); // answered, no page count: estimated
    b.release(b.reserve(1).id); // 401: not billed
    b.reserve(3); // timeout: unknown, kept at its estimate
    const s = b.snapshot().run;
    expect(s).toMatchObject({ requests: 5, accepted: 3, rejected: 1, unresolved: 1, pages: { measured: 2, estimated: 4, total: 6 }, estimatedUsd: 0.03 });
    expect(b.reserve(1)).toEqual({ refused: 'run_requests' }); // the run guard, independent of any state file
    expect(b.snapshot().run.refusedByGuard).toBe(1);
    expect(usageDelta(empty, s)).toEqual({ requests: 5, accepted: 3, rejected: 1, unresolved: 1, refusedByGuard: 0, measuredPages: 2, estimatedPages: 4, estimatedUsd: 0.03 });
    expect(memoryBudget({ maxRequests: 10, maxSpendUsd: 0.004, pricePer1000Pages: 5 }).reserve(1)).toEqual({ refused: 'run_spend' });
  });

  it('per-engine and combined totals: one-page PNG + one-page PDF = 2 requests, 2 pages; nothing undefined, NaN or a false zero', () => {
    const u = (o: Record<string, number>) => ({ requests: 1, accepted: 1, rejected: 0, unresolved: 0, refusedByGuard: 0, measuredPages: 1, estimatedPages: 0, estimatedUsd: 0.005, ...o });
    const exp = { reference: 'FT26SYN1001A' };
    const rows = [
      { engine: 'mistral', ok: true, transaction: 'T1', ms: 3, usage: u({}), score: score({ reference: 'FT26SYN1001A' }, exp) },
      { engine: 'mistral', ok: true, transaction: 'T1', ms: 4, usage: u({}), score: score({ reference: 'FT26SYN1001A' }, exp) },
      { engine: 'routed', ok: false, error: 'auth', transaction: 'T1', ms: 1, usage: u({ accepted: 0, rejected: 1, measuredPages: 0, estimatedUsd: 0 }), score: score({}, exp) },
      { engine: 'native', ok: true, transaction: 'T1', ms: 1, score: score({ reference: 'FT26SYN1001A' }, exp) },
    ];
    const sum = summarize(rows);
    expect(sum.mistral.usage).toMatchObject({ paid: true, requests: 2, accepted: 2, pages: { measured: 2, estimated: 0 }, estimatedUsd: 0.01, retries: 0 });
    expect(sum.routed.usage).toMatchObject({ requests: 1, accepted: 0, rejected: 1, pages: { measured: 0, estimated: 0 } });
    expect(sum.routed).toMatchObject({ errors: 1, reference: { missing: 1, of: 1 } }); // a failed read misses the field; it is not "not in truth"
    expect(sum.native.usage.paid).toBe(false);
    expect([pagesText(sum.mistral.usage), pagesText(sum.native.usage), pagesText({ paid: true, pages: { measured: 1, estimated: 3 } })]).toEqual(['2', '-', '4 (3 estimated)']);
    expect(usageLine(sum.routed.usage)).toBe('1 request(s) sent (0 answered, 1 refused before processing, 0 unknown outcome), 0 page(s) measured, estimated $0.0000');
    const md = renderSummary({ generated: 'now', documents: 2, transactions: 1, engines: sum, managedUsage: { requests: 3, accepted: 2, rejected: 1, unresolved: 0, refusedByGuard: 0, pages: { measured: 2, estimated: 0, total: 2 }, estimatedUsd: 0.01 }, model: 'mistral-ocr-4-1' }, (x: { correct: number; of: number }) => `${x.correct}/${x.of}`, true);
    expect(md).not.toMatch(/undefined|NaN/);
    expect(md).toMatch(/whole run, model mistral-ocr-4-1\): 3 request\(s\) sent \(2 answered, 1 refused before processing, 0 unknown outcome\), 2 page\(s\) measured/);
    expect(usageOf([]).requests).toBe(0);
  });
});

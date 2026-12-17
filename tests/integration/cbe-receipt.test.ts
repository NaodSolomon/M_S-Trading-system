// MC-CBE-ENRICHMENT-008: official CBE receipt retrieval (SSRF rules, redirects, limits, formats) and reading, with MOCKED
// HTTP and fake DNS only. No live CBE service, receipt link or managed OCR request is ever contacted.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  RetrievalError,
  contentKind,
  enrichReceipt,
  fromReaderResult,
  fromTransactionDetail,
  retrieveTransactionDetail,
  transactionDetailUrl,
  htmlToText,
  httpsGet,
  isApprovedRedirect,
  isPublicAddress,
  retrieveReceipt,
  safeLookup,
  serialReader,
  type Getter,
  type HttpResponse,
  type Reader,
} from '../../services/receipt-processor/cbe-receipt.mjs';
import { createReader } from '../../services/receipt-processor/reader.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error textPdf is not in fixtures.d.mts (as in receipt-benchmark.test.ts)
import { textPdf } from '../../services/receipt-processor/fixtures.mjs';
import { FT, MERCHANT_SUFFIX, RECEIPT_NO, jsRenderedHtml, receiptHtml, receiptLink, receiptRows, transactionDetail } from '../fixtures/cbe-enrichment.ts';

const LINK = receiptLink();
const PDF_MAGIC = Buffer.from('%PDF-1.7\n% fictional\n');
// PNG signature + IHDR header (768 x 1536): enough for type and size checks, never decoded here.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const res = (status: number, headers: Record<string, string> = {}, body: Buffer | string = ''): HttpResponse => ({ status, headers, body: Buffer.isBuffer(body) ? body : Buffer.from(body) });
const html = (body = receiptHtml()) => res(200, { 'content-type': 'text/html; charset=utf-8' }, body);
/** A mocked network: one response (or error) per hop, recording the URLs requested. */
function net(...hops: (HttpResponse | RetrievalError)[]) {
  const seen: string[] = [];
  const get: Getter = vi.fn(async (url: string) => {
    seen.push(url);
    const h = hops.shift();
    if (!h) throw new Error('unexpected request');
    if (h instanceof RetrievalError) throw h;
    return h;
  });
  return { get, seen };
}
const fakeReader = (result: unknown): Reader & { read: ReturnType<typeof vi.fn> } => ({ read: vi.fn(async () => result), close: vi.fn(async () => {}) });

describe('retrieval: only official CBE links, every hop checked', () => {
  it('a valid receipt link returning HTML is retrieved', async () => {
    const n = net(html());
    expect(await retrieveReceipt(LINK, { get: n.get })).toMatchObject({ ok: true, kind: 'html' });
    expect(n.seen).toEqual([LINK]);
  });
  it('an invalid host, a customer-style link and the feedback link are refused without any request', async () => {
    for (const url of ['https://mbreciept.cbe.com.et.attacker.example/v2-SYNTHETICTOKEN0001', 'https://receipts.example.invalid/FT26SYN0001A', 'https://feedback.example.invalid/cbe-survey', 'https://mbreciept.cbe.com.et/feedback-form', 'http://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001']) {
      const n = net();
      expect(await retrieveReceipt(url, { get: n.get })).toEqual({ ok: false, error: 'host_not_allowed' });
      expect(n.seen).toEqual([]);
    }
  });
  it('a redirect to an approved official resource is followed (inferred PDF endpoint)', async () => {
    const n = net(res(302, { location: 'https://apps.cbe.com.et:100/?id=FT26SYN0001A12345678' }), res(200, { 'content-type': 'application/pdf' }, PDF_MAGIC));
    expect(await retrieveReceipt(LINK, { get: n.get })).toMatchObject({ ok: true, kind: 'pdf' });
    expect(n.seen[1]).toBe('https://apps.cbe.com.et:100/?id=FT26SYN0001A12345678');
  });
  it.each([
    'https://attacker.example/receipt',
    'http://apps.cbe.com.et:100/?id=FT26SYN0001A12345678',
    'https://127.0.0.1/receipt',
    'https://169.254.169.254/latest/meta-data/',
    'https://www.cbe.com.et/anything',
    'https://apps.cbe.com.et:8080/?id=FT26SYN0001A1234',
    'https://apps.cbe.com.et:100/admin?id=FT26SYN0001A1234',
    'https://user:pass@apps.cbe.com.et:100/?id=FT26SYN0001A1234',
    'file:///etc/passwd',
  ])('an unexpected redirect to %s is refused', async (location) => {
    const n = net(res(301, { location }));
    expect(await retrieveReceipt(LINK, { get: n.get })).toEqual({ ok: false, error: 'redirect_not_allowed', status: 301 });
    expect(n.seen).toHaveLength(1);
  });
  it('a redirect without a location, or a loop, stops', async () => {
    expect(await retrieveReceipt(LINK, { get: net(res(302)).get })).toEqual({ ok: false, error: 'redirect_not_allowed', status: 302 });
    const loop = res(302, { location: LINK });
    expect(await retrieveReceipt(LINK, { get: net(loop, loop, loop, loop).get })).toEqual({ ok: false, error: 'too_many_redirects', status: 302 });
  });
  it('timeout, oversized response, private destination and network failure come back as their codes', async () => {
    for (const code of ['timeout', 'too_large', 'private_destination', 'network'] as const) expect(await retrieveReceipt(LINK, { get: net(new RetrievalError(code)).get })).toEqual({ ok: false, error: code });
  });
  it('the total time budget covers every hop', async () => {
    let t = 0;
    const get: Getter = async () => ((t += 20_000), res(302, { location: 'https://apps.cbe.com.et:100/?id=FT26SYN0001A1234' }));
    expect(await retrieveReceipt(LINK, { get, now: () => t, totalMs: 25_000 })).toEqual({ ok: false, error: 'timeout' });
  });
  it('service unavailability (5xx, 429) is transient; other statuses are not', async () => {
    expect(await retrieveReceipt(LINK, { get: net(res(503)).get })).toEqual({ ok: false, error: 'unavailable', status: 503 });
    expect(await retrieveReceipt(LINK, { get: net(res(429)).get })).toEqual({ ok: false, error: 'unavailable', status: 429 });
    expect(await retrieveReceipt(LINK, { get: net(res(404)).get })).toEqual({ ok: false, error: 'http_error', status: 404 });
    expect(await retrieveReceipt(LINK, { get: net(res(403)).get })).toEqual({ ok: false, error: 'http_error', status: 403 }); // an access restriction is never bypassed
  });
  it('unsupported or disguised content types are refused', async () => {
    expect(await retrieveReceipt(LINK, { get: net(res(200, { 'content-type': 'application/json' }, '{}')).get })).toEqual({ ok: false, error: 'unsupported', status: 200 });
    expect(contentKind({ 'content-type': 'application/pdf' }, Buffer.from('<html>'))).toBeNull(); // declared PDF, not a PDF
    expect(contentKind({ 'content-type': 'text/html' }, PDF_MAGIC)).toBeNull(); // declared HTML, binary PDF
    expect(contentKind({ 'content-type': 'image/png' }, PNG_MAGIC)).toBe('image');
    expect(contentKind({ 'content-type': 'image/jpeg' }, PNG_MAGIC)).toBeNull();
    expect(contentKind({ 'content-type': 'application/octet-stream' }, PDF_MAGIC)).toBe('pdf');
    expect(contentKind({ 'content-type': 'text/html', 'content-encoding': 'gzip' }, Buffer.from('x'))).toBeNull();
  });
  it('approved redirect targets are exact', () => {
    expect(isApprovedRedirect('https://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001/pdf')).toBe(true);
    expect(isApprovedRedirect('https://apps.cbe.com.et/?id=FT26SYN0001A1234')).toBe(true);
    expect(isApprovedRedirect('https://evilcbe.com.et/?id=FT26SYN0001A1234')).toBe(false);
  });
});

describe('destination checks (DNS answers, checked by the socket itself)', () => {
  it.each(['10.1.2.3', '127.0.0.1', '172.16.0.9', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '64:ff9b::a00:1', 'not-an-ip'])('%s is not public', (ip) => expect(isPublicAddress(ip)).toBe(false));
  it.each(['196.188.1.10', '8.8.8.8', '2a00:1450:4001::1'])('%s is public', (ip) => expect(isPublicAddress(ip)).toBe(true));

  const resolver = (addrs: string[]) => (_h: string, _o: unknown, cb: (e: Error | null, a?: { address: string; family: number }[]) => void) => cb(null, addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  it('a name resolving to any private address is refused; a public one connects', async () => {
    const run = (addrs: string[], all = false) => new Promise((resolve) => safeLookup(resolver(addrs))('x', { all }, (err, a) => resolve(err ? (err as RetrievalError).code : a)));
    expect(await run(['10.0.0.5'])).toBe('private_destination');
    expect(await run(['196.188.1.10', '127.0.0.1'])).toBe('private_destination');
    expect(await run(['196.188.1.10'])).toBe('196.188.1.10');
    expect(await run(['196.188.1.10'], true)).toEqual([{ address: '196.188.1.10', family: 4 }]);
  });
  it('the real HTTPS client refuses before connecting when DNS points inside the network (no live request is made)', async () => {
    await expect(httpsGet(LINK, { lookup: safeLookup(resolver(['127.0.0.1'])) })).rejects.toMatchObject({ code: 'private_destination' });
    await expect(httpsGet('https://10.0.0.1/x')).rejects.toMatchObject({ code: 'host_not_allowed' }); // a literal address is never fetched
  });
});

describe('reading: HTML deterministically, documents through the existing reader', () => {
  it('a structured HTML receipt: fields read without OCR; scripts, comments and links are ignored', async () => {
    const reader = fakeReader(null);
    const r = await enrichReceipt(LINK, { reader, retrieve: async () => ({ ok: true, kind: 'html', body: Buffer.from(receiptHtml()) }) });
    expect(r).toEqual({ ok: true, source: 'html', route: 'deterministic', fields: { provider: 'cbe', reference: FT, receiptId: RECEIPT_NO, amountMinor: 315000, currency: 'ETB', occurredAt: '11/12/2026, 11:58:12 AM', payerName: 'KEBEDE BEKELE', payerSuffix: '4321', receiverSuffix: MERCHANT_SUFFIX, recipientName: 'SAMPLE MERCHANT TRADING', status: 'completed', feeMinor: 500, vatMinor: 75, totalMinor: 315575 } });
    expect(reader.read).not.toHaveBeenCalled();
    expect(htmlToText(receiptHtml())).not.toMatch(/FT99SCRIPT99|FT88COMMENT8|FT77URLTRAP/);
  });
  it('a JavaScript-rendered page yields nothing and fails safely to manual review (no browser)', async () => {
    expect(await enrichReceipt(LINK, { reader: fakeReader(null), retrieve: async () => ({ ok: true, kind: 'html', body: Buffer.from(jsRenderedHtml) }) })).toEqual({ ok: false, error: 'unreadable' });
  });
  it('a PDF receipt is read by the existing local reader (text layer); the document buffer is zeroed afterwards', async () => {
    const reader = await createReader();
    const pdfOf = (o = {}) => Buffer.from(textPdf([['Commercial Bank of Ethiopia', ...receiptRows(o).map(([k, v]) => `${k}  ${v}`)]]));
    try {
      const pdf = pdfOf({ receiptNo: null });
      const r = await enrichReceipt(LINK, { reader, retrieve: async () => ({ ok: true, kind: 'pdf', body: pdf }) });
      expect(r).toMatchObject({ ok: true, source: 'pdf', route: 'local', fields: { reference: FT, amountMinor: 315000, receiverSuffix: MERCHANT_SUFFIX } });
      expect(pdf.every((b: number) => b === 0)).toBe(true);
      // MC-FINAL-PAYMENT-010 (WO-05): with the 'cbe-receipt' profile a separately printed receipt number is kept apart
      // from the FT reference (no false conflict), exactly as on the HTML path.
      const both = await enrichReceipt(LINK, { reader, retrieve: async () => ({ ok: true, kind: 'pdf', body: pdfOf() }) });
      expect(both).toMatchObject({ ok: true, fields: { reference: FT, receiptId: 'RC26SYN00042', amountMinor: 315000, payerName: 'KEBEDE BEKELE', status: 'completed' } });
      expect(both.ok && both.fields.conflict).toBeFalsy();
      // Two different FT numbers on one receipt are a real conflict: no reference is chosen.
      const two = await enrichReceipt(LINK, { reader, retrieve: async () => ({ ok: true, kind: 'pdf', body: pdfOf({ extraReference: 'FT26SYN0002B' }) }) });
      expect(two).toMatchObject({ ok: true, fields: { conflict: true, amountMinor: 315000 } });
      expect(two.ok && two.fields.reference).toBeFalsy();
      // The same reader without the profile (customer receipts) is unchanged: no CBE facts, nothing extra.
      const plain = await reader.read(new Uint8Array(pdfOf()));
      expect(plain.ok && 'cbe' in plain.fields).toBe(false);
    } finally {
      await reader.close();
    }
  }, 60_000);
  it('an image receipt goes to the reader; only an FT reference counts, a non-ETB currency is not passed', async () => {
    const reader = fakeReader({ ok: true, fields: { provider: 'cbe', reference: 'AB1234567', amountMinor: 315000, currency: 'foreign', receiverSuffix: MERCHANT_SUFFIX, payerName: 'not a reader field', reasons: ['no_reference'] }, diagnostics: { route: 'local_ocr_fallback' } });
    const r = await enrichReceipt(LINK, { reader, retrieve: async () => ({ ok: true, kind: 'image', body: Buffer.from(PNG_MAGIC) }) });
    expect(r).toEqual({ ok: true, source: 'image', route: 'local_ocr_fallback', fields: { provider: 'cbe', amountMinor: 315000, receiverSuffix: MERCHANT_SUFFIX, payerName: 'not a reader field' } });
    expect(fromReaderResult({ fields: { reference: FT, currency: 'ETB', uncertain: true } })).toEqual({ reference: FT, currency: 'ETB', uncertain: true });
    // WO-05: with the CBE reading, the identifiers come from it; a withheld non-ETB amount stays withheld.
    expect(fromReaderResult({ fields: { reference: 'RC26SYN00042', conflict: true, amountMinor: 315000, currency: 'ETB', cbe: { reference: FT, receiptId: 'RC26SYN00042', feeMinor: 500, amountMinor: 315000 } } })).toEqual({ reference: FT, receiptId: 'RC26SYN00042', amountMinor: 315000, currency: 'ETB', feeMinor: 500 });
    expect(fromReaderResult({ fields: { currency: 'foreign', cbe: { reference: FT, amountMinor: 315000, feeMinor: 500 } } })).toEqual({ reference: FT });
  });
  it('reader failures map to safe errors', async () => {
    const run = (error: string) => enrichReceipt(LINK, { reader: fakeReader({ ok: false, error }), retrieve: async () => ({ ok: true, kind: 'pdf', body: Buffer.from(PDF_MAGIC) }) });
    expect(await run('encrypted')).toEqual({ ok: false, error: 'unsupported' });
    expect(await run('timeout')).toEqual({ ok: false, error: 'timeout' });
    expect(await run('weird')).toEqual({ ok: false, error: 'internal' });
    const throwing: Reader = { read: async () => Promise.reject(new Error('boom')), close: async () => {} };
    expect(await enrichReceipt(LINK, { reader: throwing, retrieve: async () => ({ ok: true, kind: 'pdf', body: Buffer.from(PDF_MAGIC) }) })).toEqual({ ok: false, error: 'internal' });
  });
  it('Mistral failure falls back to the existing local reader (fake managed client: no paid request)', async () => {
    const full = { provider: 'cbe', reference: FT, amountMinor: 315000, status: 'completed', occurredAt: '11/12/2026, 11:58:12 AM', reasons: [] };
    const local = { read: vi.fn(async (_b: Uint8Array, o?: { nativeOnly?: boolean }) => (o?.nativeOnly ? { ok: false, error: 'no_text_layer' } : { ok: true, fields: full })), close: vi.fn() };
    const managed = { read: vi.fn(async () => ({ ok: false, error: 'unavailable', category: 'outage' })), health: () => ({ provider: 'mistral' }), cacheTag: 'test' };
    const routed = createRoutedReader({ local, managed, fallback: 'local' });
    const r = await enrichReceipt(LINK, { reader: routed, retrieve: async () => ({ ok: true, kind: 'image', body: Buffer.from(PNG_MAGIC) }) });
    expect(managed.read).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: true, source: 'image', route: 'local_ocr_fallback', fields: { reference: FT, amountMinor: 315000 } });
  });
  it('one document at a time through the shared reader', async () => {
    let active = 0;
    let peak = 0;
    const slow: Reader = { read: async () => (active++, (peak = Math.max(peak, active)), await new Promise((r) => setTimeout(r, 5)), active--, { ok: true, fields: {} }), close: async () => {} };
    const s = serialReader(slow);
    await Promise.all([s.read(new Uint8Array(1)), s.read(new Uint8Array(1)), s.read(new Uint8Array(1))]);
    expect(peak).toBe(1);
  });
});

// MC-CBE-JSON-INTEGRATION-016: the transaction-detail JSON, mocked network only.
describe('transaction-detail JSON (off by default; CBE_RECEIPT_JSON=on)', () => {
  const json = (body: unknown, type = 'application/json; charset=utf-8') => res(200, { 'content-type': type }, typeof body === 'string' ? body : JSON.stringify(body));
  it('one GET on the fixed official host and path with the token of the validated link; anything else is never requested', async () => {
    expect(transactionDetailUrl(LINK)).toBe('https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/v2-SYNTHETICTOKEN0001');
    const n = net(json(transactionDetail()));
    expect(await retrieveTransactionDetail(LINK, { get: n.get })).toEqual({ ok: true, data: transactionDetail() });
    expect(n.seen).toEqual(['https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/v2-SYNTHETICTOKEN0001']);
    expect(vi.mocked(n.get).mock.calls[0]![1]).toMatchObject({ accept: 'application/json', maxBytes: 256 * 1024 }); // no browser headers, cookies or keys
    for (const bad of ['https://evil.example/v2-SYNTHETICTOKEN0001', 'http://mbreciept.cbe.com.et/v2-SYNTHETICTOKEN0001', 'https://mbreciept.cbe.com.et/../x', 'https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/x']) {
      const none = net();
      expect(await retrieveTransactionDetail(bad, { get: none.get })).toEqual({ ok: false, error: 'host_not_allowed' });
      expect(none.seen).toEqual([]);
    }
  });
  it('redirects are refused (never followed); access refused, unknown, unavailable, timeout, wrong type and malformed JSON fail safely', async () => {
    const r = net(res(302, { location: 'https://mb.cbe.com.et/elsewhere' }));
    expect(await retrieveTransactionDetail(LINK, { get: r.get })).toEqual({ ok: false, error: 'redirect_not_allowed', status: 302 });
    expect(r.seen).toHaveLength(1);
    expect(await retrieveTransactionDetail(LINK, { get: net(res(401)).get })).toEqual({ ok: false, error: 'http_error', status: 401 });
    expect(await retrieveTransactionDetail(LINK, { get: net(res(403)).get })).toEqual({ ok: false, error: 'http_error', status: 403 });
    expect(await retrieveTransactionDetail(LINK, { get: net(res(404)).get })).toEqual({ ok: false, error: 'http_error', status: 404 });
    expect(await retrieveTransactionDetail(LINK, { get: net(res(503)).get })).toEqual({ ok: false, error: 'unavailable', status: 503 });
    for (const code of ['timeout', 'too_large', 'private_destination', 'network'] as const) expect(await retrieveTransactionDetail(LINK, { get: net(new RetrievalError(code)).get })).toEqual({ ok: false, error: code });
    expect(await retrieveTransactionDetail(LINK, { get: net(html()).get })).toEqual({ ok: false, error: 'unsupported', status: 200 });
    expect(await retrieveTransactionDetail(LINK, { get: net(json('{"id": "FT26')).get })).toEqual({ ok: false, error: 'unreadable', status: 200 });
    expect(await retrieveTransactionDetail(LINK, { get: net(json([transactionDetail()])).get })).toEqual({ ok: false, error: 'unreadable', status: 200 });
  });
  it('017: disabled by default: only CBE_RECEIPT_JSON=on (with enrichment on) passes a JSON reader; the shipped template leaves it off', () => {
    const server = readFileSync('services/receipt-processor/server.mjs', 'utf8');
    expect(server).toContain("const ENRICH_JSON = ENRICH && process.env.CBE_RECEIPT_JSON === 'on';");
    expect(server).toContain('ENRICH_JSON ? (url) => retrieveTransactionDetail(url) : null'); // 002: after the browser_json choice (cbe-browser-retrieval.test.ts)
    expect(readFileSync('deploy/receipt-processor/processor.env.example', 'utf8')).not.toMatch(/^\s*CBE_RECEIPT_JSON\s*=\s*on/m);
  });
  it('017: gzip JSON (a server may ignore "identity") is decoded within bounds; corrupt, truncated, bombs and other encodings are refused', async () => {
    const gz = (body: Buffer | Record<string, unknown>, enc = 'gzip') => res(200, { 'content-type': 'application/json', 'content-encoding': enc }, Buffer.isBuffer(body) ? (body as Buffer) : gzipSync(JSON.stringify(body)));
    expect(await retrieveTransactionDetail(LINK, { get: net(gz(transactionDetail())).get })).toEqual({ ok: true, data: transactionDetail() });
    expect(await retrieveTransactionDetail(LINK, { get: net(gz(transactionDetail(), 'GZIP')).get })).toEqual({ ok: true, data: transactionDetail() });
    const whole = gzipSync(JSON.stringify(transactionDetail()));
    expect(await retrieveTransactionDetail(LINK, { get: net(gz(whole.subarray(0, whole.length - 12))).get })).toEqual({ ok: false, error: 'unreadable', status: 200 }); // truncated
    expect(await retrieveTransactionDetail(LINK, { get: net(gz(Buffer.from('not gzip at all'))).get })).toEqual({ ok: false, error: 'unreadable', status: 200 });
    expect(await retrieveTransactionDetail(LINK, { get: net(gz(gzipSync('{"a":"' + 'x'.repeat(300 * 1024) + '"}'))).get })).toEqual({ ok: false, error: 'too_large', status: 200 }); // 300 KiB out of a ~1 KiB body
    expect(await retrieveTransactionDetail(LINK, { get: net(gz(gzipSync('[1]'))).get })).toEqual({ ok: false, error: 'unreadable', status: 200 });
    for (const enc of ['br', 'deflate', 'gzip, br', 'x-gzip']) expect(await retrieveTransactionDetail(LINK, { get: net(gz(transactionDetail(), enc)).get }), enc).toEqual({ ok: false, error: 'unsupported', status: 200 });
    expect(await retrieveTransactionDetail(LINK, { get: net(res(200, { 'content-type': 'application/json', 'content-encoding': 'identity' }, JSON.stringify(transactionDetail()))).get })).toEqual({ ok: true, data: transactionDetail() });
  });
  it('field mapping: id -> FT, amountCredited -> principal, amountDebited -> total, creditAccountNo -> account, dateTimes -> Addis time, status', () => {
    expect(fromTransactionDetail(transactionDetail())).toEqual({
      provider: 'cbe', reference: FT, amountMinor: 300000, totalMinor: 300120, currency: 'ETB', receiverSuffix: MERCHANT_SUFFIX, payerSuffix: '4321',
      payerName: 'KEBEDE BEKELE', recipientName: 'SAMPLE MERCHANT TRADING', occurredAt: '11/12/2026 11:58:12', status: 'completed',
    });
    expect(fromTransactionDetail(transactionDetail({ amountCredited: '3,000.00', amountCreditedWithCurrency: 'ETB 3,000.00' })).amountMinor).toBe(300000);
  });
  it('contradictions are a conflict; a non-ETB credit carries no amount; a bad reference, time or status is not used', () => {
    for (const o of [{ amountCreditedWithCurrency: 'ETB2900.00' }, { amountDebitedWithCurrency: 'USD3001.20' }, { debitAmount: '2900.00' }, { amountDebited: '2999.00', amountDebitedWithCurrency: undefined }, { dateTimes: ['2026-12-11T08:58:12Z', '2026-12-10T08:58:12Z'] }, { status: 'PENDING APPROVAL' }])
      expect(fromTransactionDetail(transactionDetail(o)), JSON.stringify(o)).toMatchObject({ conflict: true });
    const usd = fromTransactionDetail(transactionDetail({ creditCurrency: 'USD' }));
    expect([usd.currency, usd.amountMinor, usd.totalMinor]).toEqual(['USD', undefined, undefined]);
    expect(fromTransactionDetail(transactionDetail({ id: 'RC26SYN00042' })).reference).toBeUndefined();
    expect(fromTransactionDetail(transactionDetail({ id: 12345 })).reference).toBeUndefined();
    expect(fromTransactionDetail(transactionDetail({ dateTimes: ['2026-12-11 08:58:12'] })).occurredAt).toBeUndefined(); // no zone: not guessed
    expect(fromTransactionDetail(transactionDetail({ status: 'REVERSED' })).status).toBe('reversed'); // the Worker refuses it
  });
  it('JSON first and the reader is never called; without the JSON the page path runs, and its "unreadable" gives way to the JSON reason', async () => {
    const reader = fakeReader(null);
    const page = vi.fn(async () => ({ ok: true as const, kind: 'html' as const, body: Buffer.from(jsRenderedHtml) }));
    const ok = await enrichReceipt(LINK, { reader, retrieve: page, detail: async () => ({ ok: true, data: transactionDetail() }) });
    expect(ok).toMatchObject({ ok: true, source: 'json', route: 'deterministic', fields: { reference: FT, amountMinor: 300000 } });
    expect(page).not.toHaveBeenCalled();
    expect(reader.read).not.toHaveBeenCalled();
    const denied = await enrichReceipt(LINK, { reader, retrieve: page, detail: async () => ({ ok: false, error: 'http_error', status: 403 }) });
    expect(denied).toEqual({ ok: false, error: 'http_error' });
    expect(await enrichReceipt(LINK, { reader, retrieve: page, detail: async () => ({ ok: false, error: 'http_error', status: 401 }) })).toEqual({ ok: false, error: 'http_error' });
    expect(page).not.toHaveBeenCalled(); // 017: a refusal by CBE is final, no other route is tried
    expect(await enrichReceipt(LINK, { reader, retrieve: page, detail: async () => ({ ok: false, error: 'http_error', status: 404 }) })).toEqual({ ok: false, error: 'http_error' });
    expect(page).toHaveBeenCalledTimes(1); // anything else (here: unknown token) still lets the page path try
    const fallback = await enrichReceipt(LINK, { reader, retrieve: async () => ({ ok: true, kind: 'html', body: Buffer.from(receiptHtml()) }), detail: async () => ({ ok: false, error: 'timeout' }) });
    expect(fallback).toMatchObject({ ok: true, source: 'html' }); // existing formats still read
    expect(await enrichReceipt(LINK, { reader, retrieve: page, detail: async () => ({ ok: true, data: { message: 'not found' } }) })).toEqual({ ok: false, error: 'unreadable' });
  });
});

// MC-LIVE-CORRECTIONS-019B: how an interruption is classified (the Worker retries timeout, unavailable and network only).
describe('CBE interruption classification (019B)', () => {
  it('a DNS failure is "network" (retried); a private answer is refused; 429/5xx are "unavailable" (retried); 401/403 are final', async () => {
    const { safeLookup } = await import('../../services/receipt-processor/cbe-receipt.mjs');
    const dnsFail = await new Promise<unknown>((r) => safeLookup((_h: string, _o: unknown, cb: (e: Error | null) => void) => cb(new Error('getaddrinfo EAI_AGAIN')))('mb.cbe.com.et', {}, (e: unknown) => r(e)));
    expect(dnsFail).toMatchObject({ code: 'network' });
    const priv = await new Promise<unknown>((r) => safeLookup((_h: string, _o: unknown, cb: (e: Error | null, a?: { address: string; family: number }[]) => void) => cb(null, [{ address: '10.0.0.5', family: 4 }]))('mb.cbe.com.et', {}, (e: unknown) => r(e)));
    expect(priv).toMatchObject({ code: 'private_destination' });
    for (const status of [429, 500, 502, 503, 504]) expect(await retrieveTransactionDetail(LINK, { get: net(res(status)).get }), String(status)).toEqual({ ok: false, error: 'unavailable', status });
    for (const status of [401, 403]) expect(await retrieveTransactionDetail(LINK, { get: net(res(status)).get })).toEqual({ ok: false, error: 'http_error', status });
    expect(await retrieveTransactionDetail(LINK, { get: net(new RetrievalError('timeout')).get })).toEqual({ ok: false, error: 'timeout' });
  });
});

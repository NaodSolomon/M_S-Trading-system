// MC-040: CBE's V2 receipt API. The bank's page for a `v2-` link now asks https://mbreciept.cbe.com.et/api/receipt/<token> and gets another
// JSON than the legacy transaction detail. Real headless Chromium through the production path (lease -> persistent pool -> mapper -> result
// post); the bank's site is played by Playwright's route layer and DNS is injected, so nothing reaches CBE. FICTIONAL data. These tests
// prove the processor's logic for the structure the founder observed, NOT that the live site answers this server.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { cbeReceiptUrl, crossValidate, parseMerchantSms, type CbeReceiptFacts } from '@mc/domain';
import { createBrowserPool } from '../../services/receipt-processor/cbe-browser.mjs';
import { createEnrichmentWorker, enrichReceipt, type Detail } from '../../services/receipt-processor/cbe-receipt.mjs';
// @ts-expect-error untyped .mjs
import { probeReceipt } from '../../scripts/cbe-browser-probe.mjs';
import { cbeSms, FT, MERCHANT_SUFFIX, receiptLink, receiptV2, transactionDetail, VAT_RECEIPT_NO } from '../fixtures/cbe-enrichment.ts';

const TMP = mkdtempSync(join(tmpdir(), 'cbe-v2-040-'));
for (const k of ['TMP', 'TEMP', 'TMPDIR']) process.env[k] = TMP;

const LEGACY_API = '/api/v1/transactions/public/transaction-detail/';
const V2_API = '/api/receipt/';
const TOKEN = 'v2-SynthV2_Token-aB3xYz0001'; // mixed case, `_` and `-`: the token is opaque and must arrive unchanged
const OTHER = 'v2-SynthV2_Token-aB3xYz0002';
const PLAIN = 'SYNTHLEGACYTOKEN0001'; // a link without the v2- prefix
const V2 = (t = TOKEN) => `https://mbreciept.cbe.com.et${V2_API}${t}`;
const LEGACY = (t = TOKEN) => `https://mb.cbe.com.et${LEGACY_API}${t}`;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
const get = (url: string, init = '') => `await fetch('${url}'${init}).then((r) => r.text()).catch(() => {});`;
const page = (...js: string[]) => `<!doctype html><html><body><div id="r">loading</div><script>(async () => { ${js.join(' ')} })();</script></body></html>`;

type Resp = { status?: number; headers?: Record<string, string>; contentType?: string; body?: string; hang?: boolean };
interface Site {
  link?: string;
  page: string;
  api?: (u: URL) => Resp | undefined;
  opts?: Record<string, unknown>;
}
const official = (u: URL): Resp | undefined => (u.href === V2() ? { body: JSON.stringify(receiptV2()) } : u.href.startsWith(LEGACY('')) ? { body: JSON.stringify(transactionDetail()) } : undefined);
function site(s: Site) {
  const asked: string[] = [];
  const fulfill = async (u: URL, req: { method(): string }) => {
    if (u.hostname === 'mbreciept.cbe.com.et' && u.pathname.split('/').length === 2) return { status: 200, contentType: 'text/html', body: s.page };
    if (req.method() === 'OPTIONS') return { status: 204, headers: CORS };
    asked.push(`${req.method()} ${u.href}`);
    const r = (s.api ?? official)(u) ?? { status: 404, body: '{}' };
    if (r.hang) await new Promise(() => {});
    return { status: r.status ?? 200, headers: { ...CORS, ...r.headers }, contentType: r.contentType ?? 'application/json', body: r.body ?? '' };
  };
  return { asked, fulfill };
}
const dns = async () => [{ address: '93.184.216.34', family: 4 }];
const pool = createBrowserPool({ concurrency: 4 });
const available = await chromium.launch().then(async (b) => (await b.close(), true), () => false);
const t = available ? it : it.skip;

interface Out { r: Detail; post: { ok: boolean; error?: string; fields?: CbeReceiptFacts; [k: string]: unknown }; line: string; asked: string[] }
/** One receipt through the production path. */
async function read(s: Site): Promise<Out> {
  const { asked, fulfill } = site(s);
  const out = { asked } as Out;
  const api = async (path: string, init?: RequestInit) => {
    if (path.endsWith('/lease')) return new Response(JSON.stringify({ id: 'mt_abcdef123', url: s.link ?? receiptLink(TOKEN), lease: 'l' }), { status: 200 });
    out.post = JSON.parse(String(init?.body));
    return new Response('{}', { status: 200 });
  };
  const detail = async (url: string) => (out.r = await pool.retrieve(url, { authorized: true, resolve: dns, fulfill, graceMs: 400, ...s.opts } as never));
  await createEnrichmentWorker({ api, reader: { read: async () => null, close: async () => {} }, detail, pageFallback: false, log: (m) => (out.line = m) }).runOnce();
  return out;
}
afterAll(async () => {
  await pool.close();
  rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const V2_FACTS = { provider: 'cbe', reference: FT, amountMinor: 315000, totalMinor: 315600, feeMinor: 500, vatMinor: 75, currency: 'ETB', receiverSuffix: MERCHANT_SUFFIX, payerSuffix: '4321', payerName: 'KEBEDE BEKELE', recipientName: 'SAMPLE MERCHANT TRADING', occurredAt: '2026-12-11 11:58:00', status: 'completed' };

describe('040 A: which response is read', { timeout: 30_000 }, () => {
  t('1. a page that asks the legacy address is read as before, for both kinds of link', async () => {
    for (const token of [TOKEN, PLAIN]) {
      const o = await read({ link: receiptLink(token), page: page(get(LEGACY(token))) });
      expect(o.r).toEqual({ ok: true, data: transactionDetail() });
      expect(o.post).toMatchObject({ ok: true, source: 'json', fields: { reference: FT, amountMinor: 300000, totalMinor: 300120, occurredAt: '11/12/2026 11:58:12' } });
      expect(o.asked).toEqual([`GET ${LEGACY(token)}`]);
    }
  });

  t('2, 3. THE INCIDENT: a page that asks the V2 address is read, with the token exactly as in the link', async () => {
    const o = await read({ page: page(get(V2())) });
    expect(o.post).toEqual({ ok: true, source: 'json', route: 'deterministic', fields: V2_FACTS });
    expect(o.asked).toEqual([`GET ${V2()}`]); // the page's one request; none of ours, and no second address tried
    expect(o.line).toMatch(/^CBE enrichment mt_abc\.\.\. route=json cbe_http_status=200 error=none api=v2 ms=\d+ \| outcome=ok source=json route=deterministic fields=13 \(worker_post_http_status=200\)$/);
  });

  t('3. a token in another case is another receipt', async () => {
    const o = await read({ page: page(get(V2(TOKEN.toLowerCase()))), api: () => ({ body: JSON.stringify(receiptV2()) }) });
    expect(o.r).toMatchObject({ ok: false, category: 'transaction_response_not_observed' });
  });

  t('4. the answer for another token is ignored, before or instead of ours', async () => {
    const api = (u: URL) => ({ body: JSON.stringify(u.href === V2() ? receiptV2() : receiptV2({ referenceNo: 'FT26SYN0009Z', amount: '9999.00 ETB' })) });
    expect((await read({ page: page(get(V2(OTHER)), get(V2())), api })).post.fields).toEqual(V2_FACTS);
    expect((await read({ page: page(get(V2(OTHER))), api })).r).toMatchObject({ ok: false, category: 'transaction_response_not_observed' });
  });

  t('5. other JSON of the same bank hosts is ignored, even with a receipt inside', async () => {
    const urls = ['/api/config', `/api/receipt/${TOKEN}/pdf`, `/api/v2/receipt/${TOKEN}`, `/api/receipt?id=${TOKEN}`, `/x/api/receipt/${TOKEN}`].map((p) => `https://mbreciept.cbe.com.et${p}`);
    const o = await read({ page: page(...[...urls, `https://mb.cbe.com.et${V2_API}${TOKEN}`].map((u) => get(u))), api: () => ({ body: JSON.stringify(receiptV2()) }) });
    expect(o.asked).toHaveLength(6);
    expect(o.r).toMatchObject({ ok: false, category: 'transaction_response_not_observed' });
  });

  t('5. the V2 address is expected for v2- links only (nothing else was observed)', async () => {
    const o = await read({ link: receiptLink(PLAIN), page: page(get(V2(PLAIN))), api: () => ({ body: JSON.stringify(receiptV2()) }) });
    expect(o.r).toMatchObject({ ok: false, category: 'transaction_response_not_observed' });
  });

  t('6. another HTTP method is not the receipt', async () => {
    const o = await read({ page: page(get(V2(), `, { method: 'POST', body: '{}' }`)) });
    expect(o.asked).toEqual([`POST ${V2()}`]);
    expect(o.r).toMatchObject({ ok: false, category: 'transaction_response_not_observed' });
  });

  t('7, 8. another host, port or private address is never reached, and a redirect of the receipt request is final', async () => {
    const urls = [`https://evil.example${V2_API}${TOKEN}`, `https://mbreciept.cbe.com.et:8443${V2_API}${TOKEN}`, `https://169.254.169.254${V2_API}${TOKEN}`, `https://10.0.0.5${V2_API}${TOKEN}`, `https://mbreciept.cbe.com.et.evil.example${V2_API}${TOKEN}`];
    const o = await read({ page: page(...urls.map((u) => get(u))), api: () => ({ body: JSON.stringify(receiptV2()) }) });
    expect(o.asked).toEqual([]);
    expect(o.r).toMatchObject({ ok: false, category: 'transaction_response_not_observed' });
    const red = await read({ page: page(get(V2())), api: (u) => (u.href === V2() ? { status: 302, headers: { location: 'https://evil.example/r' } } : undefined) });
    expect(red.r).toMatchObject({ ok: false, error: 'redirect_not_allowed', status: 302 });
    const priv = await read({ page: page(get(V2())), opts: { resolve: async () => [{ address: '10.0.0.5', family: 4 }] } });
    expect(priv.r).toEqual({ ok: false, error: 'private_destination', category: 'destination_blocked' });
  });

  t('9, 10. broken JSON, a non-JSON type, a non-object and an oversized answer are refused', async () => {
    for (const r of [{ body: '{"payment": {' }, { contentType: 'text/html', body: JSON.stringify(receiptV2()) }, { body: '[1]' }, { body: 'null' }]) {
      const o = await read({ page: page(get(V2())), api: () => r });
      expect(o.r).toMatchObject({ ok: false, error: 'unreadable', category: 'invalid_json' });
    }
    const big = await read({ page: page(get(V2())), api: () => ({ body: JSON.stringify(receiptV2({}, { qrCodeBase64: 'A'.repeat(300 * 1024) })) }) });
    expect(big.r).toMatchObject({ ok: false, error: 'too_large', category: 'response_too_large' });
  });

  t('11. a refusal or an access challenge ends the run: no retry, no other address', async () => {
    for (const status of [401, 403]) {
      const o = await read({ page: page(get(V2())), api: () => ({ status, body: '{}' }) });
      expect(o.r).toMatchObject({ ok: false, error: 'http_error', status, refused: true });
      expect(o.post).toEqual({ ok: false, error: 'http_error', httpStatus: status, refused: true });
      expect(o.asked).toHaveLength(1);
    }
    const c = await read({ page: '<html><title>Just a moment...</title><body>Verify you are human</body></html>' });
    expect(c.r).toMatchObject({ ok: false, category: 'access_challenge', refused: true });
  });

  t('12. the categories of a missing answer: not asked, asked and failed, asked and never answered, bank unavailable', async () => {
    expect((await read({ page: page() })).r).toMatchObject({ error: 'unsupported', category: 'transaction_response_not_observed', observed: expect.stringContaining('request=not_sent') });
    expect((await read({ page: page(get(V2())), api: () => ({ hang: true }), opts: { totalMs: 2500 } })).r).toMatchObject({ error: 'timeout', category: 'transaction_response_timeout', observed: expect.stringContaining('request=sent') });
    expect((await read({ page: page(get(V2())), api: () => ({ status: 503 }) })).r).toMatchObject({ error: 'unavailable', category: 'http_5xx' });
  });

  t('an answer in an unknown structure is read as nothing and named in the log; the legacy structure is not accepted at the V2 address', async () => {
    for (const body of [{ success: true }, transactionDetail(), { payment: null }, { payment: [] }]) {
      const o = await read({ page: page(get(V2())), api: () => ({ body: JSON.stringify(body) }) });
      expect(o.post).toMatchObject({ ok: false, error: 'unreadable' });
      expect(o.line).toContain('category=schema_not_recognized');
    }
  });

  t('nothing about the payment or the link is logged', async () => {
    const lines = [(await read({ page: page(get(V2())) })).line, (await read({ page: page(get(V2())), api: () => ({ body: '{"x":1}' }) })).line];
    for (const l of lines) for (const s of ['SynthV2', 'https:', 'mbreciept', 'FT26', '2065', '4321', '3150', 'KEBEDE']) expect(l).not.toContain(s);
  });
});

describe('040 B: what is read from the V2 receipt', () => {
  const reader = { read: async () => { throw new Error('no reader for structured JSON'); }, close: async () => {} };
  const facts = async (payment: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => {
    const r = await enrichReceipt(receiptLink(TOKEN), { reader, detail: async () => ({ ok: true, data: receiptV2(payment, top), version: 'v2' }) as Detail, pageFallback: false });
    return r.ok ? r.fields : null;
  };
  const RECEIVED = '2026-12-11T09:00:00.000Z'; // 12:00 in Addis Ababa
  const verdict = async (payment: Record<string, unknown> = {}, o: { sms?: Parameters<typeof cbeSms>[0]; at?: string } = {}) => {
    const cv = crossValidate(parseMerchantSms(cbeSms(o.sms), 'cbe'), o.at ?? RECEIVED, (await facts(payment))!, MERCHANT_SUFFIX, { json: true });
    return { v: cv.verification, why: cv.reasons, f: cv.fields };
  };

  it('the merchant SMS link is recognised, token unchanged', () => {
    expect(cbeReceiptUrl(cbeSms({ token: TOKEN }))).toBe(receiptLink(TOKEN));
  });

  it('13, 14. the reference is payment.referenceNo; the VAT receipt number is never used, not even when the reference is missing', async () => {
    expect(await facts()).toEqual(V2_FACTS);
    for (const referenceNo of [undefined, null, '', 'pending', `${FT} ${VAT_RECEIPT_NO}`, `${FT}/1`, 'FT26SYN', 1234567890]) {
      const f = await facts({ referenceNo });
      expect(f, String(referenceNo)).not.toHaveProperty('reference');
      expect(JSON.stringify(f)).not.toContain(VAT_RECEIPT_NO);
      expect(await verdict({ referenceNo })).toMatchObject({ v: 'incomplete', why: expect.arrayContaining(['reference_missing']) }); // 20
    }
  });

  it('15, 16. the principal is payment.amount, never the total debited; charges are recorded and decide nothing', async () => {
    const a = await verdict();
    expect([a.v, a.f.amountMinor, a.f.totalMinor, a.f.feeMinor, a.f.vatMinor]).toEqual(['corroborated', 315000, 315600, 500, 75]);
    const b = await verdict({ commission: '0.00 ETB', vatOnCommission: 'n/a', disasterRecovery: undefined, totalCharge: undefined, totalDebited: undefined });
    expect([b.v, b.f.amountMinor, b.f.totalMinor, b.f.feeMinor]).toEqual(['corroborated', 315000, null, null]);
    // 3,000 paid with 150 of charges is not 3,150.
    expect((await verdict({ amount: '3000.00 ETB', totalDebited: '3150.00 ETB' })).v).toBe('conflict');
    expect(await verdict({ totalDebited: '3000.00 ETB' })).toMatchObject({ v: 'conflict' }); // less debited than received: contradictory
    expect(await verdict({ totalDebited: '3156.00 USD' })).toMatchObject({ v: 'conflict' });
  });

  it('17, 18. the payer is not the receiver; another receiving account is refused', async () => {
    expect(await facts({ payerAccount: '1****7777' })).toMatchObject({ payerSuffix: '7777', receiverSuffix: MERCHANT_SUFFIX });
    expect((await verdict({ payerAccount: `1****${MERCHANT_SUFFIX}`, receiverAccount: '1****4321' })).v).toBe('conflict');
    expect((await verdict({ receiverAccount: '1****9999' })).v).toBe('conflict'); // the SMS says 2065
    expect(await verdict({ receiverAccount: '1****9999' }, { sms: { receiver: '9999' } })).toMatchObject({ v: 'ineligible', why: expect.arrayContaining(['not_merchant_account']) });
    for (const receiverAccount of ['1****', '1****65', '****2065X', undefined]) expect(await facts({ receiverAccount }), String(receiverAccount)).not.toHaveProperty('receiverSuffix'); // no digit is invented
  });

  it('19, 21, 22. another currency, a missing amount and every malformed amount are withheld', async () => {
    expect(await verdict({ amount: '3150.00 USD', totalDebited: '3156.00 USD' })).toMatchObject({ v: 'ineligible', why: expect.arrayContaining(['currency_not_etb']) });
    expect(await facts({ amount: '3150.00 USD' })).not.toHaveProperty('amountMinor');
    for (const amount of [undefined, null, '', '3150.00', 'ETB', '3150 .00 ETB', '3.150,00 ETB', '3150.0 ETB', '3150.005 ETB', '-3150.00 ETB', '31,50.00 ETB', '3150.00 ETB 1.00 ETB', '0.00 ETB', '3e3 ETB', 3150, '99999999999999999999.00 ETB', '3150.00 etb']) {
      expect(await facts({ amount }), String(amount)).not.toHaveProperty('amountMinor');
      expect((await verdict({ amount })).v, String(amount)).not.toBe('corroborated');
    }
    expect(await facts({ amount: '3,150.00 ETB' })).toMatchObject({ amountMinor: 315000 });
    expect(await facts({ amount: '1150.29 ETB', totalDebited: undefined })).toMatchObject({ amountMinor: 115029 }); // exact cents
  });

  it('23, 24. only a completed transaction counts', async () => {
    expect((await verdict()).f.status).toBe('completed');
    for (const status of ['FAILED', 'REVERSED', 'PENDING', 'NOT COMPLETED', 'COMPLETED/REVERSED', 'IN_PROGRESS']) expect((await verdict({ status })).v, status).toBe('conflict');
    for (const status of [undefined, null, '', 200]) expect(await verdict({ status }), String(status)).toMatchObject({ v: 'incomplete', why: expect.arrayContaining(['receipt_status_missing']) });
  });

  it('25. the printed time is Addis Ababa time, whatever the server’s own time zone', async () => {
    const before = process.env.TZ;
    try {
      for (const tz of ['UTC', 'Africa/Addis_Ababa', 'America/Los_Angeles', 'Asia/Tokyo']) {
        process.env.TZ = tz;
        const a = await verdict();
        expect([a.v, a.f.transactionAt], tz).toEqual(['corroborated', '2026-12-11T08:58:00.000Z']);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
    const time = async (dateTime: string) => (await facts({ dateTime }))?.occurredAt;
    expect(await time('Dec 11, 2026, 12:05 AM')).toBe('2026-12-11 00:05:00');
    expect(await time('Dec 11, 2026, 12:05 PM')).toBe('2026-12-11 12:05:00');
    expect(await time('Dec 11, 2026, 7:45\u202fPM')).toBe('2026-12-11 19:45:00'); // the narrow space current date formatters print before AM/PM
    // Paid 23:59, SMS after midnight: the day before is accepted, two days before is not.
    expect((await verdict({ dateTime: 'Dec 10, 2026, 11:59 PM' }, { at: '2026-12-10T21:01:00.000Z' })).v).toBe('corroborated');
    expect(await verdict({ dateTime: 'Dec 9, 2026, 11:59 PM' })).toMatchObject({ v: 'conflict', why: expect.arrayContaining(['transaction_date_differs']) });
    expect((await verdict({ dateTime: 'Nov 12, 2026, 11:58 AM' })).v).toBe('conflict'); // never re-read as 11 December
  });

  it('26. a missing, impossible or differently written time is never guessed', async () => {
    for (const dateTime of [undefined, null, '', 'Feb 30, 2026, 7:45 PM', 'Dec 11, 2026, 13:45 PM', 'Dec 11, 2026, 0:45 AM', 'Dec 11, 2026, 7:61 PM', 'Dec 11, 2026, 7:45', 'Dec 11, 2026', '11/12/2026, 7:45 PM', 'Foo 11, 2026, 7:45 PM', 'Dec 11, 2026, 7:45 PM or Dec 12, 2026, 7:45 PM', 1765443480000]) {
      expect(await facts({ dateTime }), String(dateTime)).not.toHaveProperty('occurredAt');
      expect(await verdict({ dateTime }), String(dateTime)).toMatchObject({ v: 'incomplete', why: expect.arrayContaining(['transaction_time_unresolved']) });
    }
  });
});

describe('040: the owner’s probe', { timeout: 30_000 }, () => {
  const reports: Record<string, unknown>[] = [];
  const probe = async (s: Site, extra: Record<string, unknown> = {}) => {
    const r = (await probeReceipt(s.link ?? receiptLink(TOKEN), { authorized: true, resolve: dns, fulfill: site(s).fulfill, graceMs: 400, expectedReceiverSuffix: MERCHANT_SUFFIX, ...extra })) as Record<string, unknown>;
    reports.push(r);
    return r;
  };

  t('names the version, the address asked, the structure and the missing fields; nothing else', async () => {
    expect(await probe({ page: page(get(V2())) })).toMatchObject({
      linkVersion: 'v2', endpointVersion: 'v2', schema: 'v2', transactionRequestSent: true, transactionHttpStatus: 200, validJson: true, financialSchemaCompatible: true, issues: [], errorCategory: null, cleanedUp: true,
      referenceIsFT: true, principalAvailable: true, currencyAvailable: true, receivingAccountAvailable: true, transactionStatusAvailable: true, timestampAvailable: true,
      browserStartMs: expect.any(Number), elapsedMs: expect.any(Number),
    });
    expect((reports[0]!.fieldNames as string[])).toEqual(expect.arrayContaining(['company', 'payment', 'payment.referenceNo', 'payment.amount']));
    expect(await probe({ link: receiptLink(PLAIN), page: page(get(LEGACY(PLAIN))) })).toMatchObject({ linkVersion: 'legacy', endpointVersion: 'legacy', schema: 'legacy', financialSchemaCompatible: true });
    expect(await probe({ page: page(get(V2())), api: () => ({ body: '{"payment":[]}' }) })).toMatchObject({ endpointVersion: 'v2', schema: 'unrecognized', financialSchemaCompatible: false, errorCategory: 'financial_schema_incompatible', issues: ['schema_not_recognized'] });
    expect(await probe({ page: page(get(V2())), api: () => ({ body: JSON.stringify(receiptV2({ dateTime: 'soon', amount: undefined, status: 'FAILED' })) }) })).toMatchObject({ schema: 'v2', financialSchemaCompatible: false, issues: expect.arrayContaining(['status_not_success', 'timestamp_missing']) });
  });

  t('when the page asks something else, says where (known words only), never the token', async () => {
    const r = await probe({ page: page(get(`https://mbreciept.cbe.com.et/api/receipt/v3/${TOKEN}`), get(V2(OTHER))), api: () => ({ body: '{}' }) });
    expect(r).toMatchObject({ linkVersion: 'v2', endpointVersion: null, schema: null, transactionRequestSent: false, errorCategory: 'transaction_response_not_observed' });
    expect((r.observed as { otherJson: string[] }).otherJson.sort()).toEqual(['mbreciept.cbe.com.et/api/receipt/*', 'mbreciept.cbe.com.et/api/receipt/v3/*']);
  });

  it('no report carries a token, reference, name, account digit or amount', () => {
    if (available) expect(reports).toHaveLength(5);
    for (const r of reports) for (const s of ['SynthV2', 'SYNTHLEGACY', 'FT26', 'KEBEDE', 'SAMPLE', '2065', '4321', '3150', '315000', 'https:']) expect(JSON.stringify(r)).not.toContain(s);
  });
});

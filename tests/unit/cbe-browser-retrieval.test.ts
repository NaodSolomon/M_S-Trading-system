// MC-CBE-BROWSER-002: the processor's browser transport for the official transaction-detail JSON (services/receipt-processor/
// cbe-browser.mjs) against a local stand-in for the official CBE site. Real headless Chromium; every page and API response is
// fulfilled by Playwright's route layer from this file and DNS is an injected answer, so nothing reaches CBE, the Worker or any
// network. All financial data is fictional. These tests prove the transport's logic, NOT that CBE's real site behaves this way.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';
import { retrieveTransactionDetailViaBrowser } from '../../services/receipt-processor/cbe-browser.mjs';
import { createEnrichmentWorker, enrichReceipt, fromTransactionDetail, retrieveTransactionDetail, type HttpResponse, type Reader } from '../../services/receipt-processor/cbe-receipt.mjs';
// @ts-expect-error untyped .mjs
import { probeReceipt } from '../../scripts/cbe-browser-probe.mjs';
import { FT, MERCHANT_SUFFIX, receiptLink, transactionDetail } from '../fixtures/cbe-enrichment.ts';

// This file's own temp directory (Playwright puts each browser profile under os.tmpdir()): cbe-browser-probe.test.ts, which vitest
// may run at the same time, compares the shared temp directory before and after, and here leftovers are checked in isolation.
const TMP = mkdtempSync(join(tmpdir(), 'cbe-browser-002-'));
for (const k of ['TMP', 'TEMP', 'TMPDIR']) process.env[k] = TMP;
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const TOKEN = 'v2-SYNTHETICTOKEN0001';
const OTHER = 'v2-SYNTHETICTOKEN0002';
const LINK = receiptLink(TOKEN);
const API_PREFIX = '/api/v1/transactions/public/transaction-detail/';
const CORS = { 'access-control-allow-origin': 'https://mbreciept.cbe.com.et', 'access-control-allow-headers': 'x-app-id' };
/** The receipt page: fetches the detail of each token in turn, as the real page's JavaScript does for its own token. */
const pageFor = (tokens: string[] = [TOKEN]) => `<!doctype html><html><body><div id="r">loading</div><script>
(async () => { for (const t of ${JSON.stringify(tokens)}) await fetch('https://mb.cbe.com.et${API_PREFIX}' + t, { headers: { 'x-app-id': 'qa-mock' } }).then((r) => r.text()).catch(() => {}); })();
</script></body></html>`;

type Resp = { status?: number; headers?: Record<string, string>; contentType?: string; body?: string };
interface Cfg {
  pageStatus?: number;
  pageBody?: string;
  pageRedirect?: string;
  tokens?: string[];
  hang?: 'page' | 'api';
  api?: (token: string, n: number) => Resp;
}
function site(cfg: Cfg = {}) {
  const seen: URL[] = [];
  let n = 0;
  const fulfill = async (u: URL, req: { method(): string }): Promise<Resp & { status: number }> => {
    seen.push(u);
    if (u.hostname === 'mbreciept.cbe.com.et') {
      if (cfg.hang === 'page') await new Promise(() => {});
      if (cfg.pageRedirect) return { status: 302, headers: { location: cfg.pageRedirect } };
      return { status: cfg.pageStatus ?? 200, contentType: 'text/html', body: cfg.pageBody ?? pageFor(cfg.tokens) };
    }
    if (u.hostname === 'mb.cbe.com.et') {
      if (req.method() === 'OPTIONS') return { status: 204, headers: CORS };
      if (u.pathname.startsWith(API_PREFIX)) {
        if (cfg.hang === 'api') await new Promise(() => {});
        const r = cfg.api?.(u.pathname.slice(API_PREFIX.length), n++) ?? {};
        return { status: r.status ?? 200, headers: { ...CORS, ...r.headers }, contentType: r.contentType ?? 'application/json', body: r.body ?? JSON.stringify(transactionDetail()) };
      }
    }
    return { status: 404, body: '' };
  };
  return { seen, fulfill, apiRequests: (t = TOKEN) => seen.filter((u) => u.pathname === API_PREFIX + t).length };
}

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]; // pinned only; the route layer answers before any network
const viaBrowser = (s: ReturnType<typeof site>, extra: Record<string, unknown> = {}) => retrieveTransactionDetailViaBrowser(LINK, { authorized: true, resolve: publicDns, fulfill: s.fulfill, ...extra });
const browse = async (cfg: Cfg = {}, extra: Record<string, unknown> = {}) => {
  const s = site(cfg);
  return { r: await viaBrowser(s, extra), s };
};
/** The direct transport with a mocked network: one response. */
const direct = (status: number, body: string, contentType = 'application/json') =>
  retrieveTransactionDetail(LINK, { get: async (): Promise<HttpResponse> => ({ status, headers: { 'content-type': contentType }, body: Buffer.from(body) }) });
const fakeReader = (): Reader & { read: ReturnType<typeof vi.fn> } => ({ read: vi.fn(async () => null), close: vi.fn(async () => {}) });
const RETRYABLE = new Set(['timeout', 'unavailable', 'network']); // apps/worker/src/merchant/index.ts

const available = await chromium.launch().then(
  (b) => (b.close(), true),
  () => false,
);
if (!available) console.warn('cbe-browser-retrieval tests SKIPPED: no Chromium for playwright-core (npx playwright-core install chromium-headless-shell)');
const t = available ? it : it.skip;

describe('browser_json transport: same contract as the direct JSON transport', { timeout: 45_000 }, () => {
  t('a compatible receipt: the page’s own response, the mapper reads the CREDIT side as the receiver, principal and total kept apart', async () => {
    const { r, s } = await browse();
    expect(r).toEqual({ ok: true, data: transactionDetail() });
    expect(s.apiRequests()).toBe(1); // the page's own request; none of the transport's
    expect(s.seen.some((u) => u.hostname === 'example.invalid')).toBe(false); // encodedReceipt never followed
    const f = fromTransactionDetail((r as { data: Record<string, unknown> }).data);
    expect(f).toMatchObject({ reference: FT, receiverSuffix: MERCHANT_SUFFIX, payerSuffix: '4321', recipientName: 'SAMPLE MERCHANT TRADING', currency: 'ETB', status: 'completed' });
    expect([f.amountMinor, f.totalMinor]).toEqual([300000, 300120]); // credited principal vs debited total (principal + 1.20 charges)
  });

  t('parity: the same JSON through the direct and the browser transport gives identical results and identical mapper output', async () => {
    for (const body of [transactionDetail(), transactionDetail({ status: 'REVERSED' }), transactionDetail({ creditCurrency: undefined, dateTimes: undefined })]) {
      const d = await direct(200, JSON.stringify(body));
      const { r: b } = await browse({ api: () => ({ body: JSON.stringify(body) }) });
      expect(b).toEqual(d);
      expect(fromTransactionDetail((b as { data: Record<string, unknown> }).data)).toEqual(fromTransactionDetail((d as { data: Record<string, unknown> }).data));
    }
  });

  t('parity through the enrichment worker: the Worker receives the same result post from either transport', async () => {
    const posts: unknown[] = [];
    const api = async (path: string, init?: RequestInit) => {
      if (path.endsWith('/lease')) return new Response(JSON.stringify({ id: 'job000001', url: LINK, lease: 'l' }), { status: 200 });
      posts.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    };
    const s = site();
    await createEnrichmentWorker({ api, reader: fakeReader(), detail: (u) => retrieveTransactionDetailViaBrowser(u, { authorized: true, resolve: publicDns, fulfill: s.fulfill }), pageFallback: false }).runOnce();
    await createEnrichmentWorker({ api, reader: fakeReader(), detail: () => direct(200, JSON.stringify(transactionDetail())), pageFallback: false }).runOnce();
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual(posts[1]);
    expect(posts[0]).toMatchObject({ ok: true, source: 'json', route: 'deterministic', fields: { reference: FT, receiverSuffix: MERCHANT_SUFFIX, amountMinor: 300000 } });
  });

  t('a failed or reversed transaction, or one without currency or date, is passed as read (never made positive here)', async () => {
    for (const status of ['FAILED', 'REVERSED']) {
      const { r } = await browse({ api: () => ({ body: JSON.stringify(transactionDetail({ status })) }) });
      expect(fromTransactionDetail((r as { data: Record<string, unknown> }).data).status).toBe(status.toLowerCase()); // the Worker refuses it
    }
    const { r } = await browse({ api: () => ({ body: JSON.stringify(transactionDetail({ creditCurrency: undefined, dateTimes: [] })) }) });
    const f = fromTransactionDetail((r as { data: Record<string, unknown> }).data);
    expect([f.currency, f.amountMinor, f.totalMinor, f.occurredAt]).toEqual([undefined, undefined, undefined, undefined]);
  });

  t('only the response for the SAME token is correlated: another token’s detail is ignored', async () => {
    const other = transactionDetail({ id: 'FT26SYN0009Z', creditAccountNo: '1********7777' });
    const api = (token: string) => ({ body: JSON.stringify(token === TOKEN ? transactionDetail() : other) });
    const onlyOther = await browse({ tokens: [OTHER], api }, { graceMs: 500 });
    expect(onlyOther.r).toMatchObject({ ok: false, error: 'unsupported', category: 'transaction_response_not_observed' });
    const otherFirst = await browse({ tokens: [OTHER, TOKEN], api });
    expect(otherFirst.r).toEqual({ ok: true, data: transactionDetail() });
  });

  t('a duplicate response for the token: the first is used, a later different one changes nothing', async () => {
    const { r } = await browse({ tokens: [TOKEN, TOKEN], api: (_t, n) => ({ body: JSON.stringify(n === 0 ? transactionDetail() : transactionDetail({ amountCredited: '9999.00' })) }) });
    expect(r).toEqual({ ok: true, data: transactionDetail() });
  });

  // Refusals: stop, final, no retry, no other transport.
  t.each([
    [401, 'http_401'],
    [403, 'http_403'],
  ])('transaction-detail %i: final http_error, refused, one request, no page or direct fallback', async (status, category) => {
    const s = site({ api: () => ({ status, body: '{}' }) });
    const page = vi.fn();
    const r = await enrichReceipt(LINK, { reader: fakeReader(), retrieve: page, detail: (u) => retrieveTransactionDetailViaBrowser(u, { authorized: true, resolve: publicDns, fulfill: s.fulfill }), pageFallback: true });
    expect(r).toEqual({ ok: false, error: 'http_error' });
    expect(RETRYABLE.has(r.ok ? '' : r.error)).toBe(false);
    expect(page).not.toHaveBeenCalled();
    expect(s.apiRequests()).toBe(1);
    expect(await viaBrowser(site({ api: () => ({ status, body: '{}' }) }))).toEqual({ ok: false, error: 'http_error', status, category, refused: true });
  });

  t('an access challenge (403 or 200 page) or a refused page: stopped before any transaction request, final, no fallback', async () => {
    const challenge = '<html><title>Just a moment...</title><body>Verify you are human <div class="cf-turnstile"></div></body></html>';
    for (const [pageStatus, pageBody, category] of [[403, challenge, 'access_challenge'], [200, challenge, 'access_challenge'], [403, 'Access denied', 'http_403'], [401, 'Unauthorized', 'http_401']] as const) {
      const s = site({ pageStatus, pageBody });
      const page = vi.fn();
      const detail = vi.fn((u: string) => retrieveTransactionDetailViaBrowser(u, { authorized: true, resolve: publicDns, fulfill: s.fulfill }));
      const r = await enrichReceipt(LINK, { reader: fakeReader(), retrieve: page, detail, pageFallback: true });
      expect(r, category).toEqual({ ok: false, error: 'http_error' });
      expect(await detail.mock.results[0]!.value).toEqual({ ok: false, error: 'http_error', status: pageStatus, category, refused: true });
      expect(page).not.toHaveBeenCalled();
      expect(s.apiRequests()).toBe(0);
    }
  });

  t('404 is final; 429 and 5xx are the retryable "unavailable", each with one request only', async () => {
    for (const [status, error] of [[404, 'http_error'], [429, 'unavailable'], [500, 'unavailable'], [503, 'unavailable']] as const) {
      const { r, s } = await browse({ api: () => ({ status, body: '{}' }) });
      expect(r).toMatchObject({ ok: false, error, status });
      expect(r).not.toHaveProperty('refused');
      expect(await direct(status, '{}')).toEqual({ ok: false, error, status }); // the direct transport's code
      expect(s.apiRequests()).toBe(1);
    }
  });

  t('malformed, non-object and oversized JSON are refused', async () => {
    for (const body of ['{"id": "FT26', '[1,2]', 'null']) expect((await browse({ api: () => ({ body }) })).r).toMatchObject({ ok: false, error: 'unreadable', status: 200, category: 'invalid_json' });
    expect((await browse({ api: () => ({ contentType: 'text/html', body: JSON.stringify(transactionDetail()) }) })).r).toMatchObject({ ok: false, error: 'unreadable' });
    const big = JSON.stringify(transactionDetail({ padding: 'x'.repeat(300 * 1024) }));
    expect((await browse({ api: () => ({ body: big }) })).r).toMatchObject({ ok: false, error: 'too_large', category: 'response_too_large' });
  });

  t('a page that never requests the detail is final "unsupported"; timeouts are the retryable "timeout"', async () => {
    // 039: the outcome also says what the run did see (log line only)
    const observed = (request: string) => expect.stringMatching(new RegExp(`^page_http_status=200 request=${request} net_error=none responses=1 blocked_hosts=none browser_start_ms=\\d+$`));
    expect((await browse({ pageBody: '<!doctype html><body>static shell</body>' }, { graceMs: 500 })).r).toEqual({ ok: false, error: 'unsupported', category: 'transaction_response_not_observed', observed: observed('not_sent') });
    expect((await browse({ hang: 'api' }, { totalMs: 3000 })).r).toEqual({ ok: false, error: 'timeout', category: 'transaction_response_timeout', observed: observed('sent') });
    expect((await browse({ hang: 'page' }, { navMs: 1500, totalMs: 10_000 })).r).toEqual({ ok: false, error: 'timeout', category: 'navigation_timeout' });
  });

  t('a redirect from the receipt page outside the official hosts is refused and never followed', async () => {
    const { r, s } = await browse({ pageRedirect: 'https://evil.example/receipt' });
    expect(r).toMatchObject({ ok: false, error: 'redirect_not_allowed', category: 'redirect_blocked' });
    expect(s.seen.some((u) => u.hostname === 'evil.example')).toBe(false);
  });

  t('every browser is closed afterwards, on success and on failure; one at a time', async () => {
    const browsers: { isConnected(): boolean }[] = [];
    let overlap = false;
    const onBrowser = (b: { isConnected(): boolean }) => {
      if (browsers.some((x) => x.isConnected())) overlap = true;
      browsers.push(b);
    };
    await Promise.all([
      browse({}, { onBrowser }),
      browse({ api: () => ({ status: 503, body: '{}' }) }, { onBrowser }),
      browse({ pageBody: '<body>x</body>' }, { onBrowser, graceMs: 500 }),
      browse({ hang: 'api' }, { onBrowser, totalMs: 3000 }), // timeout
    ]);
    expect(browsers).toHaveLength(4);
    expect(overlap).toBe(false);
    expect(browsers.every((b) => !b.isConnected())).toBe(true);
    expect(readdirSync(TMP).filter((n) => n.startsWith('playwright'))).toEqual([]); // no temporary profile left behind
  });
});

describe('browser_json gates: nothing is resolved or launched', () => {
  it('a customer-supplied or forged URL is refused before DNS or browser', async () => {
    const resolve = vi.fn(publicDns);
    const onBrowser = vi.fn();
    for (const bad of ['https://evil.example/' + TOKEN, 'https://mbreciept.cbe.com.et.evil.example/' + TOKEN, LINK + '?x=1', 'http://mbreciept.cbe.com.et/' + TOKEN, 'https://mb.cbe.com.et' + API_PREFIX + TOKEN, '', undefined])
      expect(await retrieveTransactionDetailViaBrowser(bad, { authorized: true, resolve, onBrowser }), String(bad)).toEqual({ ok: false, error: 'host_not_allowed', category: 'invalid_link' });
    expect(resolve).not.toHaveBeenCalled();
    expect(onBrowser).not.toHaveBeenCalled();
  });

  it('without the authorization flag: a final, non-positive "internal" result', async () => {
    const resolve = vi.fn(publicDns);
    const onBrowser = vi.fn();
    for (const authorized of [undefined, false, 'yes']) expect(await retrieveTransactionDetailViaBrowser(LINK, { authorized, resolve, onBrowser } as never)).toEqual({ ok: false, error: 'internal', category: 'authorization_not_confirmed' });
    expect(resolve).not.toHaveBeenCalled();
    expect(onBrowser).not.toHaveBeenCalled();
  });

  it('a browser that cannot start, or a missing playwright, is a safe "internal" failure', async () => {
    const broken = { launch: async () => Promise.reject(new Error('no browser')) };
    expect(await retrieveTransactionDetailViaBrowser(LINK, { authorized: true, resolve: publicDns, chromium: broken })).toEqual({ ok: false, error: 'internal', category: 'browser_start_failed' });
    expect(await retrieveTransactionDetailViaBrowser(LINK, { authorized: true, resolve: publicDns, executablePath: 'Z:\\no\\such\\browser.exe' })).toEqual({ ok: false, error: 'internal', category: 'browser_start_failed' });
  });

  it('an error after launch (context cannot open) is a safe "internal" failure and the browser is still closed', async () => {
    const close = vi.fn(async () => {});
    const fake = { launch: async () => ({ newContext: async () => Promise.reject(new Error('context failed')), close, isConnected: () => false }) };
    expect(await retrieveTransactionDetailViaBrowser(LINK, { authorized: true, resolve: publicDns, chromium: fake })).toEqual({ ok: false, error: 'internal', category: 'internal' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('private official-host answers and DNS failures map to the direct transport’s codes', async () => {
    expect(await retrieveTransactionDetailViaBrowser(LINK, { authorized: true, resolve: async () => [{ address: '10.0.0.5', family: 4 }] })).toEqual({ ok: false, error: 'private_destination', category: 'destination_blocked' });
    expect(await retrieveTransactionDetailViaBrowser(LINK, { authorized: true, resolve: async () => Promise.reject(new Error('ENOTFOUND')) })).toEqual({ ok: false, error: 'network', category: 'dns_failure' });
  });
});

describe('receiving account: the credit side only, never relaxed (receiving_account_mismatch investigation)', { timeout: 45_000 }, () => {
  it('masked or formatted credit account numbers give their last 4 digits; a masked tail is missing, never a different suffix', () => {
    for (const creditAccountNo of ['1********2065', '1000****2065', ' 1000 0000 2065 ', '1000-0000-2065', '1000000002065']) expect(fromTransactionDetail(transactionDetail({ creditAccountNo })).receiverSuffix, creditAccountNo).toBe(MERCHANT_SUFFIX);
    for (const creditAccountNo of ['100000000****', '1000000002065 ETB', '', undefined]) expect(fromTransactionDetail(transactionDetail({ creditAccountNo })).receiverSuffix, String(creditAccountNo)).toBeUndefined();
  });

  it('debit vs credit: the payer (debit) account is never the receiver', () => {
    const swapped = fromTransactionDetail(transactionDetail({ debitAccountNo: `1********${MERCHANT_SUFFIX}`, creditAccountNo: '1********4321', debitAccountHolder: 'SAMPLE MERCHANT TRADING', creditAccountHolder: 'KEBEDE BEKELE' }));
    expect([swapped.receiverSuffix, swapped.payerSuffix, swapped.recipientName]).toEqual(['4321', MERCHANT_SUFFIX, 'KEBEDE BEKELE']);
  });

  t('the genuine probe’s shape: page 200, detail 200, every field present, incompatible only for receiving_account_mismatch', async () => {
    const s = site();
    const r = await probeReceipt(LINK, { authorized: true, resolve: publicDns, fulfill: s.fulfill, expectedReceiverSuffix: '0000' });
    expect(r).toMatchObject({
      browserStarted: true, navigationSucceeded: true, pageHttpStatus: 200, transactionResponseObserved: true, transactionHttpStatus: 200, validJson: true,
      referenceIsFT: true, principalAvailable: true, currencyAvailable: true, receivingAccountAvailable: true, transactionStatusAvailable: true, timestampAvailable: true,
      financialSchemaCompatible: false, errorCategory: 'financial_schema_incompatible', issues: ['receiving_account_mismatch'],
    });
    const ok = await probeReceipt(LINK, { authorized: true, resolve: publicDns, fulfill: site().fulfill, expectedReceiverSuffix: MERCHANT_SUFFIX });
    expect([ok.errorCategory, ok.issues]).toEqual([null, []]);
  });

  t('a receipt of a payment the merchant SENT (its account on the debit side) is named as such', async () => {
    const sent = transactionDetail({ debitAccountNo: `1********${MERCHANT_SUFFIX}`, creditAccountNo: '1********4321' });
    const r = await probeReceipt(LINK, { authorized: true, resolve: publicDns, fulfill: site({ api: () => ({ body: JSON.stringify(sent) }) }).fulfill, expectedReceiverSuffix: MERCHANT_SUFFIX });
    expect(r).toMatchObject({ errorCategory: 'financial_schema_incompatible', issues: ['receiving_account_mismatch', 'expected_account_is_payer_side'] });
  });
});

describe('selection (server.mjs): direct_json by default, browser_json only on request and only when authorized', () => {
  const freePort = () =>
    new Promise<number>((res) => {
      const srv = createServer().listen(0, '127.0.0.1', () => {
        const p = (srv.address() as { port: number }).port;
        srv.close(() => res(p));
      });
    });
  /** Starts the real processor against an unreachable Worker (nothing is leased, nothing is retrieved) and returns its CBE lines. */
  async function startupLines(env: Record<string, string>) {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CBE_|MANAGED_OCR|MISTRAL|RECEIPT_|MERCHANT_SMS)/.test(k)));
    const child = spawn(process.execPath, ['--no-warnings', 'services/receipt-processor/server.mjs', '--worker', 'http://127.0.0.1:9', '--health-port', String(await freePort())], {
      env: { ...base, RECEIPT_PROCESSOR_TOKEN: 'synthetic-receipt-processor-token-0123456789', CBE_RECEIPT_ENRICHMENT: 'on', ...env },
    });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    try {
      for (let i = 0; i < 150 && !/CBE receipt enrichment (ON|waiting)/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
      return out.split('\n').filter((l) => /CBE/.test(l)).join('\n');
    } finally {
      child.kill();
    }
  }

  it.each([
    [{ CBE_RECEIPT_JSON: 'on' }, /CBE receipt enrichment ON .*transaction-detail JSON ON via direct_json; page fallback on/],
    [{ CBE_RECEIPT_JSON: 'on', CBE_RECEIPT_RETRIEVAL: 'browser' }, /ON via direct_json/],
    [{ CBE_RECEIPT_JSON: 'on', CBE_RECEIPT_RETRIEVAL: 'direct_json', CBE_AUTOMATED_ACCESS_AUTHORIZED: 'yes' }, /ON via direct_json/],
    [{ CBE_RECEIPT_RETRIEVAL: 'browser_json', CBE_AUTOMATED_ACCESS_AUTHORIZED: 'yes' }, /transaction-detail JSON off/],
    [{ CBE_RECEIPT_JSON: 'on', CBE_RECEIPT_RETRIEVAL: 'browser_json' }, /needs CBE_AUTOMATED_ACCESS_AUTHORIZED=yes: CBE receipt enrichment not started[\s\S]*CBE receipt enrichment waiting/],
    [{ CBE_RECEIPT_JSON: 'on', CBE_RECEIPT_RETRIEVAL: 'browser_json', CBE_AUTOMATED_ACCESS_AUTHORIZED: 'YES' }, /not started/],
    [{ CBE_RECEIPT_JSON: 'on', CBE_RECEIPT_RETRIEVAL: 'browser_json', CBE_AUTOMATED_ACCESS_AUTHORIZED: 'yes' }, /CBE receipt enrichment ON .*ON via browser_json; page fallback off/],
  ])('%o', async (env, expected) => {
    expect(await startupLines(env)).toMatch(expected);
  }, 30_000);

  it('the wiring: browser only for browser_json, the direct transport otherwise, never both', async () => {
    const { readFileSync } = await import('node:fs');
    const server = readFileSync('services/receipt-processor/server.mjs', 'utf8');
    expect(server).toContain("const BROWSER_JSON = ENRICH_JSON && process.env.CBE_RECEIPT_RETRIEVAL === 'browser_json';");
    // 033A: browser_json now goes through the persistent pool (or, with CBE_BROWSER_MODE=per_receipt, the per-call browser); still never the direct transport.
    expect(server).toContain('const detail = BROWSER_JSON ? (url) => (pool ? pool.retrieve(url, { authorized: BROWSER_AUTHORIZED }) : retrieveViaBrowserOnce(url, { authorized: BROWSER_AUTHORIZED })) : ENRICH_JSON ? (url) => retrieveTransactionDetail(url) : null;');
    expect(server).toContain('pageFallback: !jsonOnly && !BROWSER_JSON');
    expect(readFileSync('services/receipt-processor/cbe-browser.mjs', 'utf8')).not.toMatch(/^import .*playwright/m); // loaded on first use only
  });
});

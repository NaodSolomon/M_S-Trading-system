// MC-CBE-BROWSER-001 WO-08: the standalone Playwright diagnostic against a local stand-in for the official CBE receipt site.
// Real headless Chromium, but every page and API response is fulfilled by Playwright's route layer from this file: nothing is
// sent to CBE, the Worker, D1, Telegram or any network. All financial data below is fictional.
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';
// @ts-expect-error untyped .mjs
import { hostRules, probeReceipt } from '../../scripts/cbe-browser-probe.mjs';

const TOKEN = 'qaTKNa7Zk3Pm9XwR2sVb';
const LINK = `https://mbreciept.cbe.com.et/${TOKEN}`;
const API_PATH = `/api/v1/transactions/public/transaction-detail/${TOKEN}`;
const GOOD = {
  id: 'FTQA73918462',
  transactionType: 'ACNX',
  debitAccountNo: '1********9402',
  debitAccountHolder: 'QA PAYER ZEBRA',
  creditAccountNo: '1********5731',
  creditAccountHolder: 'QA MERCHANT OKAPI',
  debitCurrency: 'ETB',
  creditCurrency: 'ETB',
  debitAmount: '3417.25',
  amountCredited: '3417.25',
  amountCreditedWithCurrency: 'ETB3417.25',
  amountDebited: '3418.45',
  amountDebitedWithCurrency: 'ETB3418.45',
  totalChargeAmount: '1.20',
  dateTimes: ['2026-12-16T05:00:00Z'],
  platformTransactionType: 'A2A',
  status: 'COMPLETED',
  encodedReceipt: 'https://receipt.invalid/not-followed',
};
const SENSITIVE = [TOKEN, 'FTQA73918462', 'QA PAYER ZEBRA', 'QA MERCHANT OKAPI', '5731', '9402', '3417', '341725', '3418', 'receipt.invalid'];
const CORS = { 'access-control-allow-origin': 'https://mbreciept.cbe.com.et', 'access-control-allow-headers': 'x-app-id' };
const FETCH_PAGE = `<!doctype html><html><body><div id="r">loading</div><script>
fetch('https://mb.cbe.com.et${API_PATH.replace(TOKEN, '')}'+location.pathname.slice(1), { headers: { 'x-app-id': 'qa-mock' } }).then((r) => r.text()).then(() => { document.getElementById('r').textContent = 'done'; }).catch(() => {});
</script></body></html>`;
const pageWith = (extra: string) => FETCH_PAGE.replace('</script>', `${extra}\n</script>`);

type Resp = { status: number; headers?: Record<string, string>; contentType?: string; body?: string };
interface Cfg {
  pageStatus?: number;
  pageBody?: string;
  pageRedirect?: string;
  hang?: 'page' | 'api';
  detailStatus?: number;
  detailBody?: string;
  detailType?: string;
  detailHeaders?: Record<string, string>;
}
/** The stand-in official site. `seen` is every request the browser's allowlist let through. */
function site(cfg: Cfg = {}) {
  const seen: URL[] = [];
  const fulfill = async (u: URL, req: { method(): string }): Promise<Resp> => {
    seen.push(u);
    if (u.hostname === 'mbreciept.cbe.com.et') {
      if (cfg.hang === 'page') await new Promise(() => {});
      if (cfg.pageRedirect) return { status: 302, headers: { location: cfg.pageRedirect } };
      return { status: cfg.pageStatus ?? 200, contentType: 'text/html', body: cfg.pageBody ?? FETCH_PAGE };
    }
    if (u.hostname === 'mb.cbe.com.et') {
      if (req.method() === 'OPTIONS') return { status: 204, headers: CORS };
      if (u.pathname === API_PATH) {
        if (cfg.hang === 'api') await new Promise(() => {});
        return { status: cfg.detailStatus ?? 200, headers: { ...CORS, ...cfg.detailHeaders }, contentType: cfg.detailType ?? 'application/json', body: cfg.detailBody ?? JSON.stringify(GOOD) };
      }
    }
    return { status: 404, body: '' };
  };
  return { seen, fulfill, hosts: () => [...new Set(seen.map((u) => u.hostname))], apiRequests: () => seen.filter((u) => u.pathname === API_PATH).length };
}

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }]; // pinned only; the route layer answers before any network
const reports: unknown[] = [];
const run = async (cfg: Cfg | ReturnType<typeof site>, extra: Record<string, unknown> = {}) => {
  const s = 'fulfill' in cfg ? cfg : site(cfg);
  const r = await probeReceipt(LINK, { authorized: true, resolve: publicDns, fulfill: s.fulfill, ...extra });
  reports.push(r);
  return { r, s };
};
const profileDirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith('playwright'));

const available = await chromium.launch().then(
  (b) => (b.close(), true),
  () => false,
);
if (!available) console.warn('cbe-browser-probe tests SKIPPED: no Chromium for playwright-core (npx playwright-core install chromium-headless-shell)');
const t = available ? it : it.skip;

describe('CBE browser diagnostic against a local mock of the receipt site', { timeout: 45_000 }, () => {
  // 1-3
  t('loads the receipt page, captures the JavaScript-driven JSON and the pipeline mapper accepts it', async () => {
    const { r, s } = await run({});
    expect(r).toMatchObject({
      browserStarted: true,
      navigationSucceeded: true,
      pageHttpStatus: 200,
      transactionResponseObserved: true,
      transactionHttpStatus: 200,
      validJson: true,
      referenceIsFT: true,
      principalAvailable: true,
      currencyAvailable: true,
      receivingAccountAvailable: true,
      transactionStatusAvailable: true,
      timestampAvailable: true,
      financialSchemaCompatible: true,
      errorCategory: null,
      issues: [],
    });
    expect(r.fieldNames).toContain('amountCredited');
    expect(s.apiRequests()).toBe(1); // the page's own request; the probe made none of its own
    expect(s.seen.some((u) => u.hostname === 'receipt.invalid')).toBe(false); // encodedReceipt is never followed
  });

  it('exposes only booleans, names of fields and timings', async () => {
    const r = reports[0] as Record<string, unknown>;
    expect(Object.keys(r).sort()).toEqual(
      ['browserStartMs', 'browserStarted', 'cleanedUp', 'currencyAvailable', 'elapsedMs', 'endpointVersion', 'errorCategory', 'fieldNames', 'financialSchemaCompatible', 'issues', 'linkVersion', 'navigationSucceeded', 'observed', 'pageHttpStatus', 'principalAvailable', 'receivingAccountAvailable', 'referenceIsFT', 'schema', 'timestampAvailable', 'transactionContentType', 'transactionHttpStatus', 'transactionRequestError', 'transactionRequestSent', 'transactionResponseObserved', 'transactionStatusAvailable', 'validJson'].sort(),
    );
  });

  // 4
  t('reports a page that never requests the transaction detail', async () => {
    const { r } = await run({ pageBody: '<!doctype html><body>static receipt shell</body>' }, { graceMs: 500 });
    expect(r).toMatchObject({ navigationSucceeded: true, transactionResponseObserved: false, errorCategory: 'transaction_response_not_observed', financialSchemaCompatible: false });
  });

  // 5-8
  t.each([
    [401, 'http_401'],
    [403, 'http_403'],
    [404, 'http_404'],
    [429, 'http_429'],
    [500, 'http_5xx'],
    [503, 'http_5xx'],
  ])('transaction-detail HTTP %i is categorised %s and not retried', async (status, category) => {
    const { r, s } = await run({ detailStatus: status, detailBody: '{}' });
    expect(r).toMatchObject({ transactionResponseObserved: true, transactionHttpStatus: status, validJson: false, errorCategory: category });
    expect(s.apiRequests()).toBe(1);
  });

  t('an access refusal of the page itself stops the run before any transaction request', async () => {
    const { r, s } = await run({ pageStatus: 403, pageBody: 'Access denied' });
    expect(r).toMatchObject({ pageHttpStatus: 403, errorCategory: 'http_403', transactionResponseObserved: false });
    expect(s.apiRequests()).toBe(0);
  });

  t('recognises an access challenge and stops without working around it', async () => {
    const challenge = '<html><title>Just a moment...</title><body>Verify you are human <div class="cf-turnstile"></div></body></html>';
    const a = await run({ pageStatus: 403, pageBody: challenge });
    expect(a.r.errorCategory).toBe('access_challenge');
    expect(a.s.apiRequests()).toBe(0);
    const b = await run({ pageStatus: 200, pageBody: challenge }); // a 200 challenge page looks like "response never observed"
    expect(b.r.errorCategory).toBe('access_challenge');
  });

  // 9-10
  t('navigation timeout', async () => {
    const { r } = await run({ hang: 'page' }, { navMs: 1500, totalMs: 10_000 });
    expect(r).toMatchObject({ navigationSucceeded: false, errorCategory: 'navigation_timeout' });
  });

  t('transaction response timeout (the page loads, its request never completes)', async () => {
    const { r } = await run({ hang: 'api' }, { totalMs: 3000 });
    expect(r).toMatchObject({ transactionResponseObserved: false, errorCategory: 'transaction_response_timeout' });
  });

  // 11
  t('invalid JSON, a non-JSON content type and a non-object body', async () => {
    for (const cfg of [{ detailBody: '{"id": "FT' }, { detailType: 'text/html', detailBody: JSON.stringify(GOOD) }, { detailBody: '[1,2]' }, { detailBody: 'null' }]) {
      const { r } = await run(cfg);
      expect(r).toMatchObject({ transactionResponseObserved: true, validJson: false, errorCategory: 'invalid_json', financialSchemaCompatible: false });
    }
  });

  // 12-15
  t('a missing or non-FT transaction reference', async () => {
    const noId: Record<string, unknown> = { ...GOOD };
    delete noId.id;
    for (const body of [noId, { ...GOOD, id: 'ABC123' }, { ...GOOD, id: 'FTQA73918462X' }]) {
      const { r } = await run({ detailBody: JSON.stringify(body) });
      expect(r).toMatchObject({ validJson: true, referenceIsFT: false, errorCategory: 'missing_financial_fields', financialSchemaCompatible: false });
      expect(r.issues).toContain('reference_missing');
    }
  });

  t('missing principal, receiving account or status are reported as missing fields', async () => {
    for (const [drop, issue] of [['amountCredited', 'principal_missing'], ['creditAccountNo', 'receiving_account_missing'], ['status', 'status_missing']] as const) {
      const body: Record<string, unknown> = { ...GOOD };
      delete body[drop];
      if (drop === 'amountCredited') {
        delete body.amountCreditedWithCurrency;
        delete body.debitAmount; // the mapper treats a debit amount without its principal as a conflict, not as a gap
      }
      const { r } = await run({ detailBody: JSON.stringify(body) });
      expect(r.errorCategory).toBe('missing_financial_fields');
      expect(r.issues).toContain(issue);
    }
  });

  t('the wrong receiving account is incompatible when the merchant suffix is supplied', async () => {
    const ok = await run({}, { expectedReceiverSuffix: '5731' });
    expect(ok.r.errorCategory).toBeNull();
    const { r } = await run({}, { expectedReceiverSuffix: '0000' });
    expect(r).toMatchObject({ validJson: true, financialSchemaCompatible: false, errorCategory: 'financial_schema_incompatible' });
    expect(r.issues).toEqual(['receiving_account_mismatch']);
  });

  t('a currency other than ETB is incompatible', async () => {
    const { r } = await run({ detailBody: JSON.stringify({ ...GOOD, creditCurrency: 'USD' }) });
    expect(r).toMatchObject({ errorCategory: 'financial_schema_incompatible', principalAvailable: false });
    expect(r.issues).toContain('currency_not_etb');
  });

  t('a failed, reversed or oddly shaped status is incompatible', async () => {
    for (const status of ['FAILED', 'REVERSED', 'Pending']) {
      const { r } = await run({ detailBody: JSON.stringify({ ...GOOD, status }) });
      expect(r.errorCategory).toBe('financial_schema_incompatible');
      expect(r.issues).toContain('status_not_success');
    }
  });

  t('contradictory amounts are incompatible (the mapper marks a conflict)', async () => {
    const { r } = await run({ detailBody: JSON.stringify({ ...GOOD, amountCreditedWithCurrency: 'ETB9.99' }) });
    expect(r.errorCategory).toBe('financial_schema_incompatible');
    expect(r.issues).toContain('conflicting_values');
  });

  // 16
  t('an oversized transaction response is refused', async () => {
    const big = JSON.stringify({ ...GOOD, padding: 'x'.repeat(300 * 1024) });
    const { r } = await run({ detailBody: big });
    expect(r).toMatchObject({ errorCategory: 'response_too_large', validJson: false });
  });

  t('a page that downloads more than the total budget is stopped', async () => {
    const { r } = await run({ pageBody: `<!doctype html><body><!--${'x'.repeat(6 * 1024 * 1024)}--></body>` });
    expect(r.errorCategory).toBe('response_too_large');
  });

  // 17-18
  t('requests to unofficial, private, metadata and non-standard destinations never leave the browser', async () => {
    const extra = `
    fetch('https://evil.example/steal').catch(() => {});
    fetch('http://127.0.0.1:8080/').catch(() => {});
    fetch('http://169.254.169.254/latest/meta-data/').catch(() => {});
    fetch('https://mb.cbe.com.et:8443/x').catch(() => {});
    fetch('http://mb.cbe.com.et/downgrade').catch(() => {});
    new WebSocket('wss://evil.example/ws');`;
    const s = site({ pageBody: pageWith(extra) });
    const { r } = await run(s);
    expect(r.errorCategory).toBeNull(); // the legitimate retrieval is unaffected
    expect(s.hosts().sort()).toEqual(['mb.cbe.com.et', 'mbreciept.cbe.com.et']);
    expect(s.seen.every((u) => u.protocol === 'https:' && u.port === '')).toBe(true);
    expect(r.observed.blockedRequests).toBeGreaterThanOrEqual(4);
    expect(r.observed.blockedHosts).toEqual(expect.arrayContaining(['evil.example', '127.0.0.1', '169.254.169.254']));
  });

  t('drops images, media and fonts unless asked not to', async () => {
    const extra = `new Image().src = 'https://mbreciept.cbe.com.et/logo.png';`;
    const a = site({ pageBody: pageWith(extra) });
    await run(a);
    expect(a.seen.some((u) => u.pathname === '/logo.png')).toBe(false);
    const b = site({ pageBody: pageWith(extra) });
    await run(b, { blockResources: false });
    expect(b.seen.some((u) => u.pathname === '/logo.png')).toBe(true);
  });

  t('a redirect from the receipt page to another host is refused', async () => {
    const s = site({ pageRedirect: 'https://evil.example/receipt' });
    const { r } = await run(s);
    expect(r).toMatchObject({ navigationSucceeded: false, errorCategory: 'redirect_blocked' });
    expect(s.hosts()).not.toContain('evil.example');
    expect(r.observed.blockedHosts).toEqual(['evil.example']);
  });

  // Inputs and gates: nothing is launched.
  t('refuses links that are not exact official receipt links, without starting a browser', async () => {
    const onBrowser = vi.fn();
    for (const bad of [undefined, '', 'http://mbreciept.cbe.com.et/' + TOKEN, LINK + '?x=1', LINK + '#f', 'https://evil.example/' + TOKEN, 'https://mbreciept.cbe.com.et.evil.example/' + TOKEN, 'https://mbreciept.cbe.com.et/short', 'https://mb.cbe.com.et/' + TOKEN, 'https://user@mbreciept.cbe.com.et/' + TOKEN]) {
      const r = await probeReceipt(bad, { authorized: true, resolve: publicDns, onBrowser });
      expect(r.errorCategory, String(bad)).toBe('invalid_link');
    }
    expect(onBrowser).not.toHaveBeenCalled();
  });

  t('does nothing without the explicit authorization flag', async () => {
    const onBrowser = vi.fn();
    const r = await probeReceipt(LINK, { resolve: publicDns, fulfill: site().fulfill, onBrowser });
    expect(r).toMatchObject({ browserStarted: false, errorCategory: 'authorization_not_confirmed' });
    expect(onBrowser).not.toHaveBeenCalled();
  });

  t('refuses to start when an official host resolves to a private, loopback, metadata or mixed answer', async () => {
    const onBrowser = vi.fn();
    for (const answers of [[{ address: '10.0.0.5', family: 4 }], [{ address: '127.0.0.1', family: 4 }], [{ address: '169.254.169.254', family: 4 }], [{ address: '::1', family: 6 }], [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.9', family: 4 }]]) {
      const r = await probeReceipt(LINK, { authorized: true, resolve: async () => answers, onBrowser });
      expect(r.errorCategory).toBe('destination_blocked');
    }
    const dns = await probeReceipt(LINK, { authorized: true, resolve: async () => Promise.reject(new Error('ENOTFOUND')), onBrowser });
    expect(dns.errorCategory).toBe('dns_failure');
    expect(onBrowser).not.toHaveBeenCalled();
  });

  t('reports a browser that cannot start', async () => {
    const r = await probeReceipt(LINK, { authorized: true, resolve: publicDns, executablePath: 'Z:\\no\\such\\browser.exe' });
    expect(r).toMatchObject({ browserStarted: false, errorCategory: 'browser_start_failed' });
  });

  // 19
  t('closes the browser and removes its temporary profile on success, failure and cancellation', async () => {
    const before = profileDirs();
    const browsers: { isConnected(): boolean }[] = [];
    const onBrowser = (b: { isConnected(): boolean }) => browsers.push(b);
    const ok = await run({}, { onBrowser });
    const failed = await run({ detailStatus: 403, detailBody: '{}' }, { onBrowser });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 1200);
    const cancelled = await run({ hang: 'api' }, { onBrowser, signal: ac.signal, totalMs: 20_000 });
    expect([ok.r.errorCategory, failed.r.errorCategory, cancelled.r.errorCategory]).toEqual([null, 'http_403', 'cancelled']);
    expect(browsers).toHaveLength(3);
    expect(browsers.every((b) => !b.isConnected())).toBe(true);
    expect([ok.r.cleanedUp, failed.r.cleanedUp, cancelled.r.cleanedUp]).toEqual([true, true, true]);
    expect(profileDirs().sort()).toEqual(before.sort());
  });

  t('runs one browser at a time even when started concurrently', async () => {
    const live: { isConnected(): boolean }[] = [];
    let overlap = false;
    const onBrowser = (b: { isConnected(): boolean }) => {
      if (live.some((x) => x.isConnected())) overlap = true;
      live.push(b);
    };
    await Promise.all([run({}, { onBrowser }), run({}, { onBrowser })]);
    expect(live).toHaveLength(2);
    expect(overlap).toBe(false);
  });

  // The pin: Chromium itself cannot resolve any other name.
  t('the host-resolver rule maps official names to the checked address and nothing else, not even an IP literal, resolves', async () => {
    const server = createServer((_q, s) => s.end('pinned')).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    const browser = await chromium.launch({ args: [`--host-resolver-rules=${hostRules(new Map([['mapped.test', `127.0.0.1:${port}`]]))}`, '--no-proxy-server'] });
    try {
      const page = await browser.newPage();
      await page.goto('http://mapped.test/');
      expect(await page.textContent('body')).toBe('pinned');
      await expect(page.goto('http://unmapped.test/')).rejects.toThrow(/ERR_NAME_NOT_RESOLVED/);
      await expect(page.goto('http://127.0.0.1:' + port + '/')).rejects.toThrow(/ERR_NAME_NOT_RESOLVED/); // even a literal address is refused
    } finally {
      await browser.close();
      server.close();
    }
  });

  // Isolation proofs
  it('imports nothing from the Worker, D1, Telegram, email or payment code', () => {
    const src = readFileSync(new URL('../../scripts/cbe-browser-probe.mjs', import.meta.url), 'utf8');
    const specifiers = [...src.matchAll(/(?:from|import\()\s*'([^']+)'/g)].map((m) => m[1]).sort();
    expect(specifiers).toEqual(['../services/receipt-processor/cbe-receipt.mjs', 'node:dns/promises', 'node:url', 'playwright-core']);
    expect(src).not.toMatch(/\bfetch\(|XMLHttpRequest|process\.env\.(?!CBE_)/);
  });

  t('the browser reached only the two official hosts and Node made no HTTP request of its own', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const s = site();
    await run(s);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(s.hosts().sort()).toEqual(['mb.cbe.com.et', 'mbreciept.cbe.com.et']);
    fetchSpy.mockRestore();
  });

  // 20
  it('no report from any run above contains the token, reference, names, account digits or amounts', () => {
    expect(reports.length).toBeGreaterThan(20);
    for (const r of reports as Record<string, unknown>[]) {
      const rest = { ...r };
      delete rest.elapsedMs; // a timing, not data
      delete rest.browserStartMs;
      const text = JSON.stringify(rest);
      for (const s of SENSITIVE) expect(text, s).not.toContain(s);
      expect(text).not.toMatch(/https?:\/\//);
    }
  });
});

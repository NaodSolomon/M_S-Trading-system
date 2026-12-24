// MC-039A: live incident of 24 Dec 2026 (redacted): "route=json cbe_http_status=none error=unsupported
// category=transaction_response_not_observed ... retryable=false", one attempt, customer timed out. Several different faults produced that
// same line; a slow page and a dropped connection must not be a final verdict. Production settings: the persistent browser pool. Real
// headless Chromium, every answer local (route layer), DNS injected: nothing reaches CBE. FICTIONAL data. What the bank's site really did
// on that day is NOT shown by these tests.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { createBrowserPool } from '../../services/receipt-processor/cbe-browser.mjs';
import { createEnrichmentWorker, type Detail } from '../../services/receipt-processor/cbe-receipt.mjs';
import { receiptLink, transactionDetail } from '../fixtures/cbe-enrichment.ts';

const TMP = mkdtempSync(join(tmpdir(), 'cbe-live-039-'));
for (const k of ['TMP', 'TEMP', 'TMPDIR']) process.env[k] = TMP;

const API = '/api/v1/transactions/public/transaction-detail/';
const CORS = { 'access-control-allow-origin': 'https://mbreciept.cbe.com.et', 'access-control-allow-headers': 'x-app-id' };
const ask = (t: string, signal = '') => `fetch('https://mb.cbe.com.et${API}${t}', { headers: { 'x-app-id': 'qa-mock' }${signal} }).catch(() => {})`;
const html = (js: string, head = '') => `<!doctype html><html><head>${head}</head><body><div id="r">loading</div><script>${js}</script></body></html>`;

interface Fault {
  page: (token: string) => string;
  abort?: string; // Chromium error for the page's own request: a real network-level failure
  brokenBody?: boolean; // the connection breaks while the answer is being read
  firstAnswerMs?: number; // delay of the first answer only
  scriptStatus?: number;
  graceMs?: number;
}
const FAULTS = {
  control: { page: (t) => html(ask(t)) },
  slowPage: { page: (t) => html(`setTimeout(() => ${ask(t)}, 1500)`) }, // quiet for longer than 500 ms before it asks; default graceMs
  cancelAndResend: { page: (t) => html(`const c = new AbortController(); ${ask(t, ', signal: c.signal')}; setTimeout(() => c.abort(), 300); setTimeout(() => ${ask(t)}, 1500)`), firstAnswerMs: 5_000 },
  reset: { page: (t) => html(ask(t)), abort: 'connectionreset', graceMs: 1_000 },
  timedOut: { page: (t) => html(ask(t)), abort: 'timedout', graceMs: 1_000 },
  brokenBody: { page: (t) => html(ask(t)), brokenBody: true, graceMs: 1_000 },
  scriptFailed: { page: () => html('', '<script src="https://mbreciept.cbe.com.et/app.js"></script>'), scriptStatus: 503, graceMs: 1_000 },
  neverAsks: { page: () => html(''), graceMs: 1_000 },
  challenge: { page: () => '<html><title>Just a moment...</title><body>Verify you are human</body></html>' }, // default graceMs: must not be waited for
} satisfies Record<string, Fault>;
type Name = keyof typeof FAULTS;

const available = await chromium.launch().then(async (b) => (await b.close(), true), () => false);
const t = available ? it : it.skip;
const pool = createBrowserPool({ concurrency: 4 });
const out = {} as Record<Name, { r: Detail; ms: number; line: string; post: Record<string, unknown>; asked: number }>;

/** One receipt through the production path: lease -> pool -> result post -> log line. */
async function run(name: Name, i: number) {
  const f: Fault = FAULTS[name];
  const token = `v2-SYNTHLIVE${String(i).padStart(6, '0')}`;
  let asked = 0;
  const fulfill = async (u: URL, req: { method(): string }) => {
    if (u.hostname === 'mbreciept.cbe.com.et') return u.pathname === '/app.js' ? { status: f.scriptStatus ?? 200, contentType: 'text/javascript', body: '' } : { status: 200, contentType: 'text/html', body: f.page(token) };
    if (req.method() === 'OPTIONS') return { status: 204, headers: CORS };
    if (asked++ === 0 && f.firstAnswerMs) await new Promise((r) => setTimeout(r, f.firstAnswerMs));
    return { status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(transactionDetail()) };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Playwright objects, reached only through the test seam
  const onBrowser = (b: any) => {
    if (!f.abort && !f.brokenBody) return;
    const open = b.newContext.bind(b);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    b.newContext = async (o: any) => {
      b.newContext = open;
      const ctx = await open(o);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ctx.on('page', (p: any) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (f.abort) p.route((u: URL) => u.pathname.startsWith(API), (r: any) => (r.request().method() === 'OPTIONS' ? r.fallback() : r.abort(f.abort)));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (f.brokenBody) p.on('response', (r: any) => r.url().includes(API) && (r.body = () => Promise.reject(new Error('net::ERR_CONTENT_LENGTH_MISMATCH'))));
      });
      return ctx;
    };
  };
  let r!: Detail;
  let line = '';
  let post!: Record<string, unknown>;
  const api = async (path: string, init?: RequestInit) => {
    if (path.endsWith('/lease')) return new Response(JSON.stringify({ id: 'mt_abcdef123', url: receiptLink(token), lease: 'l' }), { status: 200 });
    post = JSON.parse(String(init?.body));
    return new Response('{}', { status: 200 });
  };
  const t0 = Date.now();
  const detail = async (url: string) => (r = await pool.retrieve(url, { authorized: true, resolve: async () => [{ address: '93.184.216.34', family: 4 }], fulfill, onBrowser, ...(f.graceMs ? { graceMs: f.graceMs } : {}) }));
  await createEnrichmentWorker({ api, reader: { read: async () => null, close: async () => {} }, detail, pageFallback: false, log: (m) => (line = m) }).runOnce();
  out[name] = { r, ms: Date.now() - t0, line, post, asked };
}

beforeAll(async () => {
  if (available) await Promise.all((Object.keys(FAULTS) as Name[]).map(run));
}, 60_000);
afterAll(async () => {
  await pool.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe('039A: the official page loaded and no transaction response was seen', () => {
  t('a page that asks at once is read as before', () => {
    expect(out.control.r).toEqual({ ok: true, data: transactionDetail() });
    expect(out.control.post).toMatchObject({ ok: true, source: 'json' });
  });

  t('a page that pauses for 1.5 s before it asks is read in the same attempt (it was a final failure)', () => {
    expect(out.slowPage.r).toEqual({ ok: true, data: transactionDetail() });
    expect(out.slowPage.asked).toBe(1); // the page's own request; none of ours
  });

  t('a page that cancels its request and sends it again is read: one failed request ends nothing', () => {
    expect(out.cancelAndResend.r).toEqual({ ok: true, data: transactionDetail() });
    expect(out.cancelAndResend.asked).toBe(2);
  });

  t.each([['reset', 'ERR_CONNECTION_RESET'], ['timedOut', 'ERR_TIMED_OUT']] as const)('the bank connection fails (%s): the retryable "network", with Chromium’s reason in the log', (name, reason) => {
    expect(out[name].r).toMatchObject({ ok: false, error: 'network', category: 'transaction_request_failed' });
    expect(out[name].post).toEqual({ ok: false, error: 'network' });
    expect(out[name].line).toMatch(new RegExp(`^CBE enrichment mt_abc\\.\\.\\. route=json cbe_http_status=none error=network category=transaction_request_failed page_http_status=200 request=failed net_error=${reason} responses=1 blocked_hosts=none browser_start_ms=\\d+ ms=\\d+ \\| outcome=network retryable=true \\(worker_post_http_status=200\\)$`));
  });

  t('the connection breaks while the answer is being read: retryable, never "invalid JSON" (final)', () => {
    expect(out.brokenBody.r).toMatchObject({ ok: false, error: 'network', category: 'transaction_request_failed' });
  });

  t.each(['scriptFailed', 'neverAsks'] as const)('the page never asks (%s): not observed, and the Worker is asked for its short retry only', (name) => {
    expect(out[name].r).toMatchObject({ ok: false, error: 'unsupported', category: 'transaction_response_not_observed' });
    expect(out[name].post).toEqual({ ok: false, error: 'unsupported', notObserved: true });
    expect(out[name].line).toMatch(/category=transaction_response_not_observed page_http_status=200 request=not_sent net_error=none responses=[12] blocked_hosts=none browser_start_ms=\d+ ms=\d+ \| outcome=unsupported retryable=limited /);
  });

  t('an access challenge is still refused at once: never waited on, never retried', () => {
    expect(out.challenge.r).toEqual({ ok: false, error: 'http_error', status: 200, category: 'access_challenge', refused: true });
    expect(out.challenge.post).toEqual({ ok: false, error: 'http_error', httpStatus: 200, refused: true });
    expect(out.challenge.ms).toBeLessThan(9_000); // under the 10 s a silent page is given
  });

  t('the log lines carry no link, token, reference, account or amount', () => {
    for (const { line } of Object.values(out)) for (const secret of ['SYNTHLIVE', 'https:', 'mbreciept', 'FT26', '2065', '4321', '3000', 'abcdef123']) expect(line).not.toContain(secret);
  });

  t('one persistent browser served every receipt, and a failed one leaves nothing behind that stops the next', async () => {
    await run('control', 99);
    expect(out.control.r).toMatchObject({ ok: true });
    expect(pool.health()).toMatchObject({ browserStarts: 1, browserCrashes: 0, contextCleanupFailures: 0, active: 0 });
  });
});

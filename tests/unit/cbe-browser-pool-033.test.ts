// MC-PAYMENT-PERFORMANCE-FINALIZATION-033 (033A/B): the persistent CBE browser pool against the same local stand-in for the official
// site as cbe-browser-retrieval.test.ts. Real headless Chromium; every page and API response is answered by Playwright's route layer,
// DNS is an injected answer, so nothing reaches CBE. Timings are local measurements of the mock, not of CBE.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { createBrowserPool, retrievalConcurrencyFromEnv, retrieveTransactionDetailViaBrowser } from '../../services/receipt-processor/cbe-browser.mjs';
import { receiptLink, transactionDetail } from '../fixtures/cbe-enrichment.ts';

const TMP = mkdtempSync(join(tmpdir(), 'cbe-pool-033-'));
for (const k of ['TMP', 'TEMP', 'TMPDIR']) process.env[k] = TMP;
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const API_PREFIX = '/api/v1/transactions/public/transaction-detail/';
const CORS = { 'access-control-allow-origin': 'https://mbreciept.cbe.com.et', 'access-control-allow-headers': 'x-app-id' };
const token = (i: number) => `v2-SYNTHPOOL${String(i).padStart(6, '0')}`;
/** The receipt page sets a cookie and localStorage, then fetches its own token's detail (as the real page does). */
const page = (t: string) => `<!doctype html><body><script>
document.cookie = 'seen=' + ${JSON.stringify(t)} + '; path=/'; try { localStorage.setItem('last', ${JSON.stringify(t)}); } catch {}
fetch('https://mb.cbe.com.et${API_PREFIX}${t}', { headers: { 'x-app-id': 'qa-mock' } }).then((r) => r.text()).catch(() => {});
</script></body>`;
type Hit = { token: string; cookie: string | undefined };
function site(o: { hang?: string; apiDelayMs?: number } = {}) {
  const hits: Hit[] = [];
  const pages: Hit[] = [];
  const fulfill = async (u: URL, req: { method(): string; headers(): Record<string, string> }) => {
    if (u.hostname === 'mbreciept.cbe.com.et') {
      pages.push({ token: u.pathname.slice(1), cookie: req.headers().cookie }); // a cookie here could only come from an earlier receipt
      return { status: 200, contentType: 'text/html', body: page(u.pathname.slice(1)) };
    }
    if (req.method() === 'OPTIONS') return { status: 204, headers: CORS };
    const t = u.pathname.slice(API_PREFIX.length);
    hits.push({ token: t, cookie: req.headers().cookie });
    if (o.hang === t) await new Promise(() => {});
    if (o.apiDelayMs) await new Promise((r) => setTimeout(r, o.apiDelayMs));
    return { status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(transactionDetail({ id: 'FT26SYN' + t.slice(-5) })) };
  };
  return { hits, pages, fulfill };
}
const dns = (addr = '93.184.216.34') => async () => [{ address: addr, family: 4 }];
const opts = (s: ReturnType<typeof site>, extra: Record<string, unknown> = {}) => ({ authorized: true, resolve: dns(), fulfill: s.fulfill, ...extra });

const available = await chromium.launch().then(
  async (b) => (await b.close(), true), // awaited: its temporary profile must be gone before the leftover check below
  () => false,
);
const t = available ? it : it.skip;
const EVIDENCE = 'docs/evidence/mc-payment-performance-finalization-033/06-measurements';

describe('033A persistent browser pool', { timeout: 90_000 }, () => {
  t('one launch for many receipts; each receipt a fresh context: no cookie or storage crosses receipts; same results as per-receipt', async () => {
    const s = site();
    const pool = createBrowserPool({ concurrency: 1 });
    const out = [];
    for (let i = 0; i < 6; i++) out.push(await pool.retrieve(receiptLink(token(i)), opts(s)));
    expect(out.every((r) => r.ok)).toBe(true);
    const h = pool.health();
    expect([h.browserStarts, h.coldMs.n, h.warmMs.n, h.contextCleanupFailures, h.browsersAlive]).toEqual([1, 1, 5, 0, 1]);
    expect(s.pages.map((x) => x.cookie ?? null)).toEqual(Array(6).fill(null)); // each receipt page set a cookie; none reached the next receipt
    // identical to the per-receipt (pre-033) transport for the same receipt
    const once = await retrieveTransactionDetailViaBrowser(receiptLink(token(0)), opts(site()));
    expect(out[0]).toEqual(once);
    expect(await pool.close()).toBe(true);
    expect(pool.health().browsersAlive).toBe(0);
    expect(readdirSync(TMP).filter((n) => n.startsWith('playwright'))).toEqual([]);
  });

  t('cold vs warm, same local mock receipt (measured here; not CBE)', async () => {
    const s = site();
    const perReceipt: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      expect((await retrieveTransactionDetailViaBrowser(receiptLink(token(100 + i)), opts(s))).ok).toBe(true);
      perReceipt.push(Math.round(performance.now() - t0));
    }
    const pool = createBrowserPool({ concurrency: 1 });
    const pooled: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      expect((await pool.retrieve(receiptLink(token(200 + i)), opts(s))).ok).toBe(true);
      pooled.push(Math.round(performance.now() - t0));
    }
    const h = pool.health();
    await pool.close();
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const warm = pooled.slice(1);
    expect(h.browserStarts).toBe(1);
    expect(med(warm)).toBeLessThan(med(perReceipt)); // the launch is no longer paid per receipt
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(`${EVIDENCE}/cbe-browser-cold-warm.json`, JSON.stringify({ note: 'Local headless Chromium against a local mock receipt page (route layer). Not CBE, not the VPS.', perReceiptMs: perReceipt, pooledMs: pooled, perReceiptMedianMs: med(perReceipt), warmMedianMs: med(warm), firstPooledMs: pooled[0], browserStarts: { perReceipt: perReceipt.length, pooled: h.browserStarts } }, null, 2));
  });

  t('033B: concurrency 2 runs two contexts in one browser, never more; a slow receipt does not hold the other slot', async () => {
    const s = site({ hang: token(300) });
    const pool = createBrowserPool({ concurrency: 2 });
    const t0 = Date.now();
    const slow = pool.retrieve(receiptLink(token(300)), opts(s, { totalMs: 4000 }));
    const fast = [];
    for (let i = 1; i <= 4; i++) fast.push(await pool.retrieve(receiptLink(token(300 + i)), opts(s)));
    const fastDone = Date.now() - t0;
    expect(fast.every((r) => r.ok)).toBe(true);
    expect(fastDone).toBeLessThan(4000); // all four finished in the other slot while the slow one waited
    expect(await slow).toMatchObject({ ok: false, error: 'timeout' }); // retryable: the Worker retries it later
    const h = pool.health();
    expect([h.browserStarts, h.peakActive]).toEqual([1, 2]);
    await pool.close();
  });

  t('033B: more callers than slots wait for a slot (bounded): concurrency 2, 6 at once', async () => {
    const s = site({ apiDelayMs: 150 });
    const pool = createBrowserPool({ concurrency: 2 });
    const r = await Promise.all(Array.from({ length: 6 }, (_, i) => pool.retrieve(receiptLink(token(400 + i)), opts(s))));
    expect(r.every((x) => x.ok)).toBe(true);
    expect(pool.health().peakActive).toBe(2);
    expect(pool.health().browserStarts).toBe(1);
    await pool.close();
  });

  t('a changed DNS answer retires the browser and launches one pinned to the new address (never widened); the old one closes', async () => {
    const s = site();
    const pool = createBrowserPool({ concurrency: 1 });
    const browsers: { isConnected(): boolean }[] = [];
    await pool.retrieve(receiptLink(token(500)), opts(s, { onBrowser: (b: never) => browsers.push(b) }));
    await pool.retrieve(receiptLink(token(501)), opts(s, { resolve: dns('93.184.216.35'), onBrowser: (b: never) => browsers.push(b) }));
    const h = pool.health();
    expect([h.browserStarts, h.browserRecycles]).toEqual([2, 1]);
    expect(browsers[0]).not.toBe(browsers[1]);
    await new Promise((r) => setTimeout(r, 200));
    expect(browsers[0]!.isConnected()).toBe(false);
    // a private answer is still refused before any browser work
    expect(await pool.retrieve(receiptLink(token(502)), opts(s, { resolve: dns('10.0.0.5') }))).toMatchObject({ ok: false, error: 'private_destination' });
    expect(pool.health().browserStarts).toBe(2);
    await pool.close();
  });

  t('a browser crash ends only the receipts open in it (retryable); the next receipt launches a new browser', async () => {
    const s = site({ hang: token(600) });
    const pool = createBrowserPool({ concurrency: 2 });
    let b: { close(): Promise<void> } | null = null;
    const open = pool.retrieve(receiptLink(token(600)), opts(s, { onBrowser: (x: never) => { b = x; }, totalMs: 20_000 }));
    while (!b || s.hits.length === 0) await new Promise((r) => setTimeout(r, 50));
    // simulate a crash: the process goes away under the pool (the pool did not close it)
    await (b as unknown as { close(): Promise<void> }).close();
    const r = await open;
    expect(r.ok).toBe(false);
    expect(['timeout', 'network', 'internal']).toContain((r as { error: string }).error);
    expect((await pool.retrieve(receiptLink(token(601)), opts(s))).ok).toBe(true);
    const h = pool.health();
    expect([h.browserStarts, h.browserCrashes]).toEqual([2, 1]);
    await pool.close();
  });

  t('failed launches back off (no restart loop): after 3 failures no launch is tried for the back-off period', async () => {
    let launches = 0;
    const broken = { launch: async () => (launches++, Promise.reject(new Error('no browser'))) };
    let now = 0;
    const pool = createBrowserPool({ chromium: broken, maxLaunchFailures: 3, launchBackoffMs: 60_000, now: () => now });
    for (let i = 0; i < 6; i++) expect(await pool.retrieve(receiptLink(token(700 + i)), opts(site()))).toMatchObject({ ok: false, error: 'internal', category: 'browser_start_failed' });
    expect(launches).toBe(3);
    expect(pool.health().launchBackoff).toBe(true);
    now = 61_000;
    await pool.retrieve(receiptLink(token(710)), opts(site()));
    expect(launches).toBe(4); // one bounded try after the back-off
  });

  t('recycled after N receipts and closed when idle; graceful close waits for an open receipt', async () => {
    const s = site({ apiDelayMs: 300 });
    const pool = createBrowserPool({ concurrency: 1, recycleAfter: 2, idleCloseMs: 300 });
    for (let i = 0; i < 3; i++) await pool.retrieve(receiptLink(token(800 + i)), opts(s));
    expect(pool.health().browserStarts).toBe(2);
    await new Promise((r) => setTimeout(r, 600));
    expect(pool.health().browsersAlive).toBe(0); // idle: closed, memory back
    const open = pool.retrieve(receiptLink(token(810)), opts(s));
    await new Promise((r) => setTimeout(r, 100));
    expect(await pool.close()).toBe(true); // waited for the open receipt, then closed everything
    expect((await open).ok).toBe(true);
    expect(await pool.retrieve(receiptLink(token(811)), opts(s))).toMatchObject({ ok: false, category: 'browser_start_failed' }); // closed: no new work
  });
});

describe('033B CBE_RETRIEVAL_CONCURRENCY', () => {
  it('1..4, default 1; anything else refuses to start', () => {
    expect(retrievalConcurrencyFromEnv({})).toBe(1);
    expect(retrievalConcurrencyFromEnv({ CBE_RETRIEVAL_CONCURRENCY: ' 2 ' })).toBe(2);
    expect(retrievalConcurrencyFromEnv({ CBE_RETRIEVAL_CONCURRENCY: '4' })).toBe(4);
    for (const bad of ['0', '5', '8', '1.5', 'two', '-1']) expect(() => retrievalConcurrencyFromEnv({ CBE_RETRIEVAL_CONCURRENCY: bad }), bad).toThrow(/1 to 4/);
    expect(() => createBrowserPool({ concurrency: 9 })).toThrow();
  });
});

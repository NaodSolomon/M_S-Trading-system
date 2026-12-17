// MC-PAYMENT-PERFORMANCE-FINALIZATION-033 (033B): local benchmark of the CBE browser pool at CBE_RETRIEVAL_CONCURRENCY 1, 2 and 4,
// and of the pre-033 per-receipt browser, against a LOCAL mock receipt site with a MODELED 2 s official-API delay. Real headless
// Chromium; nothing reaches CBE. Chromium memory is sampled from the OS process list (Windows: Get-Process). Run: npm run bench:033
import { it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createBrowserPool, retrieveTransactionDetailViaBrowser } from '../../../services/receipt-processor/cbe-browser.mjs';
import { receiptLink, transactionDetail } from '../../fixtures/cbe-enrichment.ts';

const API_DELAY_MS = 2_000; // modeled bank response time; the one live VPS probe took 24.5 s in total (12.1 s of it browser start)
const N = 12;
const API_PREFIX = '/api/v1/transactions/public/transaction-detail/';
const CORS = { 'access-control-allow-origin': 'https://mbreciept.cbe.com.et', 'access-control-allow-headers': 'x-app-id' };
const page = (t: string) => `<!doctype html><body><script>fetch('https://mb.cbe.com.et${API_PREFIX}${t}', { headers: { 'x-app-id': 'qa-mock' } }).catch(() => {});</script></body>`;
const fulfill = async (u: URL, req: { method(): string }) => {
  if (u.hostname === 'mbreciept.cbe.com.et') return { status: 200, contentType: 'text/html', body: page(u.pathname.slice(1)) };
  if (req.method() === 'OPTIONS') return { status: 204, headers: CORS };
  await new Promise((r) => setTimeout(r, API_DELAY_MS));
  return { status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(transactionDetail({ id: 'FT26SYN' + u.pathname.slice(-5) })) };
};
const opts = { authorized: true, resolve: async () => [{ address: '93.184.216.34', family: 4 }], fulfill };
const token = (i: number) => `v2-SYNTHBENCH${String(i).padStart(6, '0')}`;
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;

/** Working set (MB) of every Chromium headless process, summed; null where the OS list is unavailable. */
function chromiumMb(): Promise<number | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((ok) =>
    execFile('powershell', ['-NoProfile', '-Command', "(Get-Process chrome-headless-shell,headless_shell,chrome -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum"], (e, out) => ok(e ? null : Math.round(Number(out.trim() || 0) / 1048576))),
  );
}
async function measure(label: string, run: (url: string) => Promise<{ ok: boolean }>, health?: () => Record<string, unknown>) {
  const base = await chromiumMb();
  let peakMb = 0;
  let sampling = true;
  const sampler = (async () => { while (sampling) { const m = await chromiumMb(); if (m !== null) peakMb = Math.max(peakMb, m - (base ?? 0)); await new Promise((r) => setTimeout(r, 250)); } })();
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  // All N receipts arrive at once; each latency includes its wait for a slot (queue age).
  const lat = await Promise.all(Array.from({ length: N }, async (_, i) => { const r = await run(receiptLink(token(i))); if (!r.ok) throw new Error('retrieval failed'); return Math.round(performance.now() - t0); }));
  const wall = performance.now() - t0;
  sampling = false;
  await sampler;
  const cpu = process.cpuUsage(cpu0);
  return { label, receipts: N, modeledApiDelayMs: API_DELAY_MS, wallMs: Math.round(wall), receiptsPerMinute: Math.round((N / wall) * 60_000), latencyIncludingQueueMs: { p50: pct(lat, 50), p95: pct(lat, 95), max: Math.max(...lat) }, chromiumPeakExtraMb: base === null ? 'not measured' : peakMb, nodeCpuMs: Math.round((cpu.user + cpu.system) / 1000), ...(health ? { pool: health() } : {}) };
}

it('033B local browser benchmark (mock site, modeled API delay)', { timeout: 600_000 }, async () => {
  const rows: Record<string, unknown>[] = [];
  // Pre-033: one browser per receipt, one at a time (the old enrichment loop had one slot).
  let chain = Promise.resolve();
  rows.push(await measure('per_receipt (pre-033), 1 slot', (url) => { const p = chain.then(() => retrieveTransactionDetailViaBrowser(url, opts)); chain = p.then(() => {}, () => {}); return p; }));
  for (const c of [1, 2, 4]) {
    const pool = createBrowserPool({ concurrency: c });
    rows.push(await measure(`persistent pool, CBE_RETRIEVAL_CONCURRENCY=${c}`, (url) => pool.retrieve(url, opts), () => { const h = pool.health(); return { browserStarts: h.browserStarts, peakActive: h.peakActive, contextCleanupFailures: h.contextCleanupFailures, coldMs: h.coldMs, warmMs: h.warmMs }; }));
    await pool.close();
  }
  mkdirSync('docs/evidence/mc-payment-performance-finalization-033/06-measurements', { recursive: true });
  writeFileSync('docs/evidence/mc-payment-performance-finalization-033/06-measurements/cbe-browser-concurrency-bench.json', JSON.stringify({ generatedAt: new Date().toISOString(), note: 'LOCAL Windows workstation, headless Chromium, mock receipt site, modeled 2 s API delay. Not CBE, not the VPS.', rows }, null, 2));
});

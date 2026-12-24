// MC-040 measurements: the legacy and V2 readers, the response matching, and both kinds of receipt through the persistent browser. LOCAL
// headless Chromium with a stand-in site and FICTIONAL receipts: it says nothing about CBE's speed or the VPS. Run (about 30 s):
//   node tests/evidence/cbe-v2-040/bench.mjs
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBrowserPool } from '../../../services/receipt-processor/cbe-browser.mjs';
import { officialReceiptFacts, receiptEndpoints } from '../../../services/receipt-processor/cbe-receipt.mjs';
import { receiptLink, receiptV2, transactionDetail } from '../../fixtures/cbe-enrichment.ts';

const API_MS = 65; // the bank's answer time the founder saw in the browser
const N = 12;
const qr = { qrCodeBase64: 'A'.repeat(2_000) }; // about the observed size
const perCallUs = (fn, n = 20_000) => {
  for (let i = 0; i < 2_000; i++) fn();
  const t0 = performance.now();
  for (let i = 0; i < n; i++) fn();
  return Number((((performance.now() - t0) / n) * 1000).toFixed(2));
};
const [legacyText, v2Text] = [JSON.stringify(transactionDetail()), JSON.stringify(receiptV2({}, qr))];
const link = receiptLink('v2-SYNTHBENCH000001');
const ends = receiptEndpoints(link);
const urls = ['https://mbreciept.cbe.com.et/app.js', 'https://mbreciept.cbe.com.et/api/config', ends[1].url];

const chromiumMb = () => {
  if (process.platform !== 'win32') return null;
  return Math.round(Number(execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Process chrome-headless-shell -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum']).toString().trim() || 0) / 1048576);
};
async function browser(version, concurrency) {
  const body = version === 'v2' ? v2Text : legacyText;
  const fulfill = async (u) => {
    if (u.pathname.split('/').length === 2) return { status: 200, contentType: 'text/html', body: `<!doctype html><body><script>fetch('${receiptEndpoints(u.href).at(version === 'v2' ? 1 : 0).url}').catch(() => {})</script></body>` };
    await sleep(API_MS);
    return { status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body };
  };
  const pool = createBrowserPool({ concurrency });
  const get = (i) => pool.retrieve(receiptLink(`v2-SYNTHBENCH${String(i).padStart(6, '0')}`), { authorized: true, resolve: async () => [{ address: '93.184.216.34', family: 4 }], fulfill });
  const before = chromiumMb();
  if (!(await get(0)).ok) throw new Error('retrieval failed');
  const t0 = performance.now();
  const ok = await Promise.all(Array.from({ length: N }, (_, i) => get(i + 1)));
  const wallMs = Math.round(performance.now() - t0);
  if (!ok.every((r) => r.ok && r.version === (version === 'v2' ? 'v2' : undefined))) throw new Error('retrieval failed');
  const row = { version, concurrency, receipts: N, wallMs, warmMs: pool.health().warmMs, chromiumMb: before === null ? null : chromiumMb() - before, browserStarts: pool.health().browserStarts };
  await pool.close();
  return row;
}
const rows = [];
for (const c of [1, 3]) for (const v of ['legacy', 'v2']) rows.push(await browser(v, c));
globalThis.gc?.();
console.log(JSON.stringify({
  note: 'LOCAL workstation, stand-in site, modeled 65 ms answer. Not CBE, not the VPS.',
  node: process.version,
  parseAndMapUs: { legacy: perCallUs(() => officialReceiptFacts(JSON.parse(legacyText))), v2: perCallUs(() => officialReceiptFacts(JSON.parse(v2Text), 'v2')) },
  jsonBytes: { legacy: legacyText.length, v2: v2Text.length },
  responseMatchingUsPer3Requests: { oneAddress: perCallUs(() => urls.map((u) => u.split(/[?#]/)[0] === ends[0].url)), twoAddresses: perCallUs(() => urls.map((u) => ends.find((e) => e.url === u.split(/[?#]/)[0])?.version)) },
  browser: rows,
  processorRssMb: Math.round(process.memoryUsage().rss / 1048576),
}, null, 2));
process.exit(0);

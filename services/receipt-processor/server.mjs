// Receipt processor (WO-072): polls the Worker for receipt jobs, reads each file in memory, posts the permitted
// fields back. Pull model: the processor needs no inbound port from the internet; the Worker never calls it.
//
//   node services/receipt-processor/server.mjs [--worker http://127.0.0.1:8787] [--vars apps/worker/.dev.vars] [--once]
//     [--ocr-engine tesseract|paddle|hybrid]   (or OCR_ENGINE; default tesseract; trusted deployment config, never per customer)
//   Managed OCR (007D, off by default): MANAGED_OCR=mistral + MISTRAL_API_KEY in this process's environment (never in the
//   reader child, which gets no key-like variable). Settings: docs/runbooks/mistral-ocr-acceptance.md.
//
// Token: RECEIPT_PROCESSOR_TOKEN from the environment, else from the vars file. Never printed or logged.
// Single instance: the health port (127.0.0.1:8790, loopback only) is the lock; a second start exits.
// Stop: Ctrl+C (finishes the current job first). --once: process until the queue is empty, then exit.
// Transient failures retry every 4 s without a give-up count (poller.mjs); a rejected token stops polling.
// Reading happens in a child process (isolated.mjs): a runaway file is killed, the processor keeps polling.
// CBE receipt enrichment (MC-CBE-ENRICHMENT-008, off by default): CBE_RECEIPT_ENRICHMENT=on also leases official CBE receipt
// links from merchant SMS and retrieves them (cbe-receipt.mjs). Enable only after the owner acceptance test in
// docs/runbooks/cbe-receipt-enrichment.md.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createIsolatedReader } from './isolated.mjs';
import { concurrencyFromEnv, createPoller } from './poller.mjs';
import { extractionModeFromEnv, managedFromEnv } from './mistral.mjs';
import { ManagedStateError } from './state.mjs';
import { createRoutedReader, noLocalEngine } from './routed.mjs';
import { createSmsWorker, smsFromEnv } from './sms-extraction.mjs';
import { createEnrichmentWorker, retrieveTransactionDetail, serialReader } from './cbe-receipt.mjs';
import { createBrowserPool, retrievalConcurrencyFromEnv, retrieveTransactionDetailViaBrowser as retrieveViaBrowserOnce } from './cbe-browser.mjs';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const WORKER = new URL(arg('--worker', process.env.RECEIPT_WORKER_URL ?? 'http://127.0.0.1:8787'));
const VARS = arg('--vars', fileURLToPath(new URL('../../apps/worker/.dev.vars', import.meta.url)));
const HEALTH_PORT = Number(arg('--health-port', process.env.RECEIPT_HEALTH_PORT ?? 8790));
const ONCE = process.argv.includes('--once');
const ENRICH = process.env.CBE_RECEIPT_ENRICHMENT === 'on';
// MC-CBE-JSON-INTEGRATION-016: the official transaction-detail JSON first. OFF until the owner probe confirms access from this server.
const ENRICH_JSON = ENRICH && process.env.CBE_RECEIPT_JSON === 'on';
// MC-CBE-BROWSER-002: how that JSON is retrieved. direct_json (default; any other value) or browser_json (the receipt page's own
// request in headless Chromium, browser image only). Exclusive: never a fallback from one to the other, and no page fallback.
const BROWSER_JSON = ENRICH_JSON && process.env.CBE_RECEIPT_RETRIEVAL === 'browser_json';
const BROWSER_AUTHORIZED = process.env.CBE_AUTOMATED_ACCESS_AUTHORIZED === 'yes';
const ENRICH_IDLE_MS = 30_000; // fallback only: the Worker announces due CBE work on the 2-second job poll (x-enrichment-due), which wakes every slot
// 033B: CBE receipts retrieved at once (1..4, default 1), separate from the customer-receipt slots. 033A: browser_json keeps one Chromium
// and opens a fresh context per receipt (CBE_BROWSER_MODE=per_receipt restores a browser per receipt, the pre-033 behaviour).
let CBE_CONCURRENCY;
try {
  CBE_CONCURRENCY = retrievalConcurrencyFromEnv(process.env);
  if (!['', 'persistent', 'per_receipt'].includes((process.env.CBE_BROWSER_MODE ?? '').trim())) throw new Error('CBE_BROWSER_MODE must be persistent or per_receipt');
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const PERSISTENT = (process.env.CBE_BROWSER_MODE ?? '').trim() !== 'per_receipt';
let pool = null; // set once enrichment is known to run (read by /health before that)
let cbeRunning = false;
const enrichStats = { leased: 0, done: 0, failed: 0, waits: [] };
const OCR_ENGINE = arg('--ocr-engine', process.env.OCR_ENGINE ?? 'tesseract');
if (!['tesseract', 'paddle', 'hybrid'].includes(OCR_ENGINE)) {
  console.error('--ocr-engine / OCR_ENGINE must be tesseract, paddle or hybrid');
  process.exit(2);
}
process.env.OCR_ENGINE = OCR_ENGINE; // inherited by the reader child (isolated.mjs strips only secrets)
const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);
// MC-LIVE-CORRECTIONS-021 (D-126): RECEIPT_EXTRACTION_MODE=mistral (default with MANAGED_OCR=mistral): Mistral alone reads customer
// receipts and CBE receipts come only from the transaction-detail JSON. legacy: the route-v6 layered reading (rollback). Without
// managed OCR (local development) the local reader runs as before; asking for mistral without it is a configuration error.
const wantsManaged = (process.env.MANAGED_OCR ?? 'off').trim().toLowerCase() === 'mistral';
let MODE;
try {
  MODE = extractionModeFromEnv(process.env) ?? (wantsManaged ? 'mistral' : 'local');
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
// MC-037: opt-in local reading in the Mistral-led mode, only when Mistral itself fails (unset / none = D-126: no local engine).
const FAILURE_FALLBACK = (process.env.MISTRAL_FAILURE_FALLBACK ?? '').trim().toLowerCase() || 'none';
if (!['none', 'local'].includes(FAILURE_FALLBACK) || (FAILURE_FALLBACK === 'local' && MODE !== 'mistral')) {
  console.error('MISTRAL_FAILURE_FALLBACK must be none or local, and applies to RECEIPT_EXTRACTION_MODE=mistral only');
  process.exit(2);
}
const LOCAL_ON_FAILURE = MODE === 'mistral' && FAILURE_FALLBACK === 'local';
if (MODE === 'mistral' && !wantsManaged) {
  console.error('RECEIPT_EXTRACTION_MODE=mistral needs MANAGED_OCR=mistral and MISTRAL_API_KEY');
  process.exit(2);
}
// MC-RECEIPT-PROCESSOR-CONCURRENCY-026: customer receipts read at once (1..8, default 1 = the pre-026 behaviour). Invalid: refuse to start.
let CONCURRENCY;
try {
  CONCURRENCY = concurrencyFromEnv(process.env);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
let managed = null;
let managedOff = { enabled: false };
try {
  managed = managedFromEnv(process.env, { log });
  if (managed?.store.initialized === 'first') log(`managed OCR: new usage ledger created (first start for environment ${managed.store.environment})`);
} catch (e) {
  // 007F: a lost or corrupt usage ledger never becomes a fresh budget: managed OCR stays off, local reading continues.
  if (e instanceof ManagedStateError) {
    managedOff = { enabled: false, reason: e.code };
    log(`MANAGED OCR OFF: ${e.message}`);
  } else {
    console.error(`Managed OCR configuration: ${e.message}`); // names settings only, never values
    process.exit(2);
  }
}
const REQUEST_MS = 30_000;
let sms = null;
try {
  sms = smsFromEnv(process.env, { store: managed?.store });
} catch (e) {
  if (!managedOff.reason) {
    console.error(`Merchant SMS extraction configuration: ${e.message}`);
    process.exit(2);
  }
  log(`MERCHANT SMS EXTRACTION OFF: the usage ledger is unavailable (${managedOff.reason})`);
}


function readToken() {
  let t = process.env.RECEIPT_PROCESSOR_TOKEN ?? '';
  if (!t) {
    try {
      const line = readFileSync(VARS, 'utf8').split(/\r?\n/).find((l) => l.trim().startsWith('RECEIPT_PROCESSOR_TOKEN='));
      t = line ? line.slice(line.indexOf('=') + 1).trim() : '';
    } catch {
      // missing file: reported below without the path's contents
    }
  }
  if (t.length < 32) throw new Error('RECEIPT_PROCESSOR_TOKEN (32+ characters) is not set in the environment or the vars file');
  return t;
}

// The token travels in a header: plain http only to this machine.
const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(WORKER.hostname);
if (WORKER.protocol !== 'https:' && !(WORKER.protocol === 'http:' && loopback)) {
  console.error('Refusing to send the processor token over plain http to a non-local address. Use https.');
  process.exit(2);
}

const TOKEN = readToken();
const headers = { authorization: `Bearer ${TOKEN}` };
// A caller's own signal (the poller's lease-bounded download) is honoured as well as the request timeout.
const api = (path, init = {}) => fetch(new URL(path, WORKER), { ...init, headers: { ...headers, ...init.headers }, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_MS)]) : AbortSignal.timeout(REQUEST_MS) });

let reader = null;
let poller; // set below; the health port is bound first because it is the single-instance lock
const health = createServer((req, res) => {
  // /health: liveness (always 200 while the process runs; the container health check uses it).
  // /ready: 200 only when polling the Worker works, 503 while reconnecting, disconnected or misconfigured.
  const h = { ...(poller?.health() ?? { ok: true, alive: true, ready: false, status: 'starting' }), extractionMode: MODE, ocrEngine: MODE === 'mistral' ? (LOCAL_ON_FAILURE ? `${OCR_ENGINE} (on Mistral failure only)` : 'none') : OCR_ENGINE, managedOcr: reader?.health?.() ?? managedOff, merchantSms: sms?.health() ?? { enabled: false }, cbeEnrichment: cbeHealth() };
  if (req.url === '/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(h));
  if (req.url === '/ready') return void res.writeHead(h.ready ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify(h));
  res.writeHead(404).end();
});
await new Promise((resolve) => {
  health.once('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Another receipt processor is running (health port ${HEALTH_PORT} is taken). Stop it first.` : `Health port failed: ${e.code}`);
    process.exit(1);
  });
  health.listen(HEALTH_PORT, '127.0.0.1', resolve);
});

if (MODE === 'mistral') {
  // No local engine is created at all (default). A lost or corrupt ledger means no reading: every customer is asked for the reference.
  // MC-037 (MISTRAL_FAILURE_FALLBACK=local): the isolated local reader, spawned on its first use only, reads when Mistral failed;
  // serialized because it is one child process (a timed-out job kills it for every job in it). Mistral replies stay parallel.
  const local = LOCAL_ON_FAILURE ? serialReader(createIsolatedReader({ onEvent: (e) => log(e) })) : null;
  // MC-037P: telebirr PDF receipts get a local QR / printed-number check after Mistral's answer; the same lazily spawned child.
  const verifier = local ?? serialReader(createIsolatedReader({ onEvent: (e) => log(e) }));
  reader = managed
    ? createRoutedReader({ local: local ?? noLocalEngine(), managed: managed.client, fallback: local ? 'on_failure' : 'none', cache: managed.cache, log, mode: 'mistral', verifier })
    : (local ?? { read: async () => ({ ok: false, error: 'unreadable' }), close: async () => {}, health: () => ({ extractionMode: 'mistral', ...managedOff }) });
} else {
  const isolated = createIsolatedReader({ onEvent: (e) => log(e) }); // OCR/PDF run in a child process that can be killed
  reader = managed ? createRoutedReader({ local: isolated, managed: managed.client, fallback: managed.fallback, cache: managed.cache, log, mode: 'legacy' }) : isolated;
  // Customer receipts and CBE receipts share one reader, one document at a time. 026: the legacy local reader is one child process
  // (a timed-out job kills it for every job in it), so with parallel slots it stays serialized too; only the Mistral-led mode reads in parallel.
  if (ENRICH || CONCURRENCY > 1) reader = serialReader(reader);
}
const wakers = new Set(); // 033B: every idle CBE slot, so one announcement wakes them all
const wake = () => {
  for (const w of wakers) w();
  wakers.clear();
};
let wakeSms = () => {};
poller = createPoller({ api, reader, log, once: ONCE, concurrency: CONCURRENCY, onEnrichmentDue: () => wake(), onSmsDue: () => wakeSms() });
// In the Mistral-led mode the official CBE receipt is the transaction-detail JSON or nothing: without CBE_RECEIPT_JSON=on no
// retrieval runs and the queued receipts wait (no page, PDF or image is fetched).
const jsonOnly = MODE === 'mistral';
if (ENRICH && jsonOnly && !ENRICH_JSON) log('CBE receipt enrichment needs CBE_RECEIPT_JSON=on in RECEIPT_EXTRACTION_MODE=mistral: not started, queued receipts wait');
let enriching = ENRICH && !ONCE && (!jsonOnly || ENRICH_JSON);
// browser_json fails closed: without the owner's authorization flag, or without the browser image, nothing is retrieved at all
// (no switch to direct_json); queued receipts wait. Each retrieval checks the flag again (cbe-browser.mjs).
if (enriching && BROWSER_JSON && !BROWSER_AUTHORIZED) {
  log('CBE_RECEIPT_RETRIEVAL=browser_json needs CBE_AUTOMATED_ACCESS_AUTHORIZED=yes: CBE receipt enrichment not started, queued receipts wait');
  enriching = false;
} else if (enriching && BROWSER_JSON && !(await import('playwright-core').then(() => true, () => false))) {
  log('CBE_RECEIPT_RETRIEVAL=browser_json needs the browser image (Dockerfile --target browser): CBE receipt enrichment not started, queued receipts wait');
  enriching = false;
}
let smsRunning = !!sms && !ONCE;
const stop = () => {
  enriching = false;
  cbeRunning = false;
  smsRunning = false;
  wake();
  wakeSms();
  poller.stop();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// 033A/B: the browser pool exists only when browser_json retrieval actually runs.
pool = enriching && BROWSER_JSON && PERSISTENT ? createBrowserPool({ concurrency: CBE_CONCURRENCY }) : null;
cbeRunning = enriching;
// 033F: the Worker's readiness check reads which CBE retrieval runs here (a fixed word; nothing else about the configuration).
headers['x-cbe-retrieval'] = enriching ? (BROWSER_JSON ? 'browser_json' : ENRICH_JSON ? 'direct_json' : 'page') : 'off';
function cbeHealth() {
  if (!ENRICH) return { enabled: false };
  const w = [...enrichStats.waits].sort((a, b) => a - b);
  const pct = (p) => (w.length ? w[Math.min(w.length - 1, Math.ceil((p / 100) * w.length) - 1)] : null);
  // Counts and milliseconds only. smsToLeaseMs: merchant SMS recorded -> retrieval leased (needs a 033 Worker).
  return { enabled: cbeRunning, transport: BROWSER_JSON ? 'browser_json' : ENRICH_JSON ? 'direct_json' : 'page', concurrency: CBE_CONCURRENCY, browser: pool ? 'persistent' : BROWSER_JSON ? 'per_receipt' : 'none', jobs: { leased: enrichStats.leased, done: enrichStats.done, failed: enrichStats.failed }, smsToLeaseMs: { n: w.length, p50: pct(50), p95: pct(95), max: w.at(-1) ?? null }, pool: pool?.health() ?? null };
}
async function enrichLoop() {
  const detail = BROWSER_JSON ? (url) => (pool ? pool.retrieve(url, { authorized: BROWSER_AUTHORIZED }) : retrieveViaBrowserOnce(url, { authorized: BROWSER_AUTHORIZED })) : ENRICH_JSON ? (url) => retrieveTransactionDetail(url) : null;
  const worker = createEnrichmentWorker({ api, reader, detail, log, pageFallback: !jsonOnly && !BROWSER_JSON, onLease: (job) => (enrichStats.leased++, Number.isFinite(job.ageMs) && (enrichStats.waits.push(job.ageMs), enrichStats.waits.length > 200 && enrichStats.waits.shift())) });
  while (enriching) {
    const r = await worker.runOnce();
    if (r === 'done') enrichStats.done++;
    else if (r === 'error') enrichStats.failed++;
    // Idle or failed: wait (an announcement or a stop wakes it). Retries of a receipt are paced by the Worker, not here.
    if (r !== 'done' && enriching) await new Promise((res) => (wakers.add(res), setTimeout(res, ENRICH_IDLE_MS).unref()));
  }
}

async function smsLoop() {
  const worker = createSmsWorker({ api, extractor: sms, log });
  while (smsRunning) {
    const r = await worker.runOnce();
    if (r !== 'done' && smsRunning) await new Promise((res) => ((wakeSms = res), setTimeout(res, ENRICH_IDLE_MS).unref()));
  }
}

const engine = MODE === 'mistral' ? `extraction mode mistral (${managed ? `${managed.client.health().model}, contract ${managed.client.health().contract}, ${LOCAL_ON_FAILURE ? `local ${OCR_ENGINE} only when Mistral fails` : 'no local engine'}` : LOCAL_ON_FAILURE ? 'managed OCR unavailable: local reading' : 'managed OCR unavailable: customers type the reference'})` : `OCR engine ${OCR_ENGINE}${managed ? `, extraction mode legacy, managed OCR ${managed.client.health().model} first (fallback ${managed.fallback})` : ''}`;
log(`receipt processor polling ${WORKER.origin} with ${engine}, ${CONCURRENCY} receipt slot${CONCURRENCY > 1 ? 's' : ''}${CONCURRENCY > 1 && MODE !== 'mistral' ? ' (legacy reading stays one at a time)' : ''}${managed ? `, environment ${managed.store.environment}` : ''} (health http://127.0.0.1:${HEALTH_PORT}/health, readiness /ready)`);
if (ENRICH) log(ONCE ? 'CBE receipt enrichment: not run with --once' : `CBE receipt enrichment ${enriching ? 'ON' : 'waiting'} (${CBE_CONCURRENCY} retrieval slot${CBE_CONCURRENCY > 1 ? 's' : ''}${BROWSER_JSON ? `, ${PERSISTENT ? 'persistent browser' : 'browser per receipt'}` : ''}; announced on the 2 s job poll, idle fallback ${ENRICH_IDLE_MS / 1000} s; transaction-detail JSON ${ENRICH_JSON ? `ON via ${BROWSER_JSON ? 'browser_json' : 'direct_json'}` : 'off'}; page fallback ${jsonOnly || BROWSER_JSON ? 'off' : 'on'})`);
if (sms) log(ONCE ? 'merchant SMS extraction: not run with --once' : `merchant SMS extraction ON (${sms.health().model})`);
const enrichment = enriching ? Promise.all(Array.from({ length: CBE_CONCURRENCY }, enrichLoop)) : null; // 033B: one loop per CBE slot; each leases only when free
const smsWork = smsRunning ? smsLoop() : null;
process.exitCode = await poller.run();
enriching = false;
smsRunning = false;
wake();
wakeSms();
await enrichment;
await smsWork;
if (pool) log(`CBE browser closed: ${await pool.close()}`); // 033A: graceful shutdown, no orphan Chromium
await reader.close();
managed?.store.close();
await new Promise((r) => health.close(r));
log('stopped');

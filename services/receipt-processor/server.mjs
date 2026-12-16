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
import { createPoller } from './poller.mjs';
import { managedFromEnv } from './mistral.mjs';
import { ManagedStateError } from './state.mjs';
import { createRoutedReader } from './routed.mjs';
import { createEnrichmentWorker, retrieveTransactionDetail, serialReader } from './cbe-receipt.mjs';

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
const ENRICH_IDLE_MS = 30_000;
const OCR_ENGINE = arg('--ocr-engine', process.env.OCR_ENGINE ?? 'tesseract');
if (!['tesseract', 'paddle', 'hybrid'].includes(OCR_ENGINE)) {
  console.error('--ocr-engine / OCR_ENGINE must be tesseract, paddle or hybrid');
  process.exit(2);
}
process.env.OCR_ENGINE = OCR_ENGINE; // inherited by the reader child (isolated.mjs strips only secrets)
const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);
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
  const h = { ...(poller?.health() ?? { ok: true, alive: true, ready: false, status: 'starting' }), ocrEngine: OCR_ENGINE, managedOcr: reader?.health?.() ?? managedOff };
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

const isolated = createIsolatedReader({ onEvent: (e) => log(e) }); // OCR/PDF run in a child process that can be killed
reader = managed ? createRoutedReader({ local: isolated, managed: managed.client, fallback: managed.fallback, cache: managed.cache, log }) : isolated;
if (ENRICH) reader = serialReader(reader); // customer receipts and CBE receipts share one reader, one document at a time
let wake = () => {};
poller = createPoller({ api, reader, log, once: ONCE, onEnrichmentDue: () => wake() });
let enriching = ENRICH && !ONCE;
const stop = () => {
  enriching = false;
  wake();
  poller.stop();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
async function enrichLoop() {
  const worker = createEnrichmentWorker({ api, reader, detail: ENRICH_JSON ? (url) => retrieveTransactionDetail(url) : null, log });
  while (enriching) {
    const r = await worker.runOnce();
    // Idle or failed: wait (a stop wakes it). Retries of a receipt are paced by the Worker, not here.
    if (r !== 'done' && enriching) await new Promise((res) => ((wake = res), setTimeout(res, ENRICH_IDLE_MS).unref()));
  }
}

log(`receipt processor polling ${WORKER.origin} with OCR engine ${OCR_ENGINE}${managed ? `, managed OCR ${managed.client.health().model} first (fallback ${managed.fallback}, environment ${managed.store.environment})` : ''} (health http://127.0.0.1:${HEALTH_PORT}/health, readiness /ready)`);
if (ENRICH) log(ONCE ? 'CBE receipt enrichment: not run with --once' : `CBE receipt enrichment ON (idle poll ${ENRICH_IDLE_MS / 1000} s; transaction-detail JSON ${ENRICH_JSON ? 'ON' : 'off'})`);
const enrichment = enriching ? enrichLoop() : null;
process.exitCode = await poller.run();
enriching = false;
wake();
await enrichment;
await reader.close();
managed?.store.close();
await new Promise((r) => health.close(r));
log('stopped');

// Receipt processor (WO-072): polls the Worker for receipt jobs, reads each file in memory, posts the permitted
// fields back. Pull model: the processor needs no inbound port from the internet; the Worker never calls it.
//
//   node services/receipt-processor/server.mjs [--worker http://127.0.0.1:8787] [--vars apps/worker/.dev.vars] [--once]
//
// Token: RECEIPT_PROCESSOR_TOKEN from the environment, else from the vars file. Never printed or logged.
// Single instance: the health port (127.0.0.1:8790, loopback only) is the lock; a second start exits.
// Stop: Ctrl+C (finishes the current job first). --once: process until the queue is empty, then exit.
// Reading happens in a child process (isolated.mjs): a runaway file is killed, the processor keeps polling.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createIsolatedReader } from './isolated.mjs';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const WORKER = new URL(arg('--worker', process.env.RECEIPT_WORKER_URL ?? 'http://127.0.0.1:8787'));
const VARS = arg('--vars', fileURLToPath(new URL('../../apps/worker/.dev.vars', import.meta.url)));
const HEALTH_PORT = Number(arg('--health-port', process.env.RECEIPT_HEALTH_PORT ?? 8790));
const ONCE = process.argv.includes('--once');
const IDLE_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_FAILURES = Number(process.env.RECEIPT_MAX_FAILURES) || 20; // failed polls in a row -> exit
const REQUEST_MS = 30_000;

const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (id) => String(id).slice(0, 6) + '...';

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
const api = (path, init = {}) => fetch(new URL(path, WORKER), { ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(REQUEST_MS) });

const stats = { startedAt: new Date().toISOString(), processed: 0, failed: 0, busy: false, lastPollOk: null };
let stopping = false;

const health = createServer((req, res) => {
  if (req.url !== '/health') return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, ...stats }));
});
await new Promise((resolve) => {
  health.once('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Another receipt processor is running (health port ${HEALTH_PORT} is taken). Stop it first.` : `Health port failed: ${e.code}`);
    process.exit(1);
  });
  health.listen(HEALTH_PORT, '127.0.0.1', resolve);
});

const reader = createIsolatedReader({ onEvent: (e) => log(e) }); // OCR/PDF run in a child process that can be killed
const stop = () => {
  if (stopping) return;
  stopping = true;
  log(stats.busy ? 'stopping after the current job…' : 'stopping…');
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

/** Reads the job's file with a size cap (the Worker also enforces it). */
async function download(job) {
  const res = await api(`/receipts/jobs/${job.id}/file`, { headers: { 'x-receipt-lease': job.lease ?? '' } });
  if (res.status === 413) return { error: 'too_large' };
  if (res.status === 409) return { gone: true };
  if (!res.ok) return { error: 'download' };
  const chunks = [];
  let n = 0;
  for await (const c of res.body) {
    n += c.length;
    if (n > job.maxBytes) return { error: 'too_large' };
    chunks.push(c);
  }
  return { bytes: Buffer.concat(chunks) };
}

async function postResult(job, result) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await api(`/receipts/jobs/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease ?? '' }, body: JSON.stringify(result) });
      if (res.ok || res.status === 409 || res.status === 400) return res.status; // 409: cancelled/expired; 400: never retry a rejected body
    } catch {
      // network: retry below
    }
    await sleep(1000 * (i + 1));
  }
  return 0; // lease expires; the Worker re-offers the job once, then times it out
}

async function processJob(job) {
  stats.busy = true;
  try {
    const file = await download(job);
    if (file.gone) return log(`job ${short(job.id)} no longer leased`);
    const result = file.error ? { ok: false, error: file.error } : await reader.read(file.bytes);
    file.bytes?.fill(0); // drop our copy of the receipt now
    const status = await postResult(job, result);
    if (result.ok) stats.processed++;
    else stats.failed++;
    // Never the fields themselves: only the outcome and timings.
    log(`job ${short(job.id)} ${job.kind} -> ${result.ok ? `fields:${Object.keys(result.fields).length}${result.fields.conflict ? ' conflict' : ''}` : result.error} (${result.timingsMs?.total ?? '-'} ms, post ${status})`);
  } finally {
    stats.busy = false;
  }
}

log(`receipt processor polling ${WORKER.origin} (health http://127.0.0.1:${HEALTH_PORT}/health)`);
let failures = 0;
while (!stopping) {
  let res;
  try {
    res = await api('/receipts/jobs/lease', { method: 'POST' });
  } catch (e) {
    res = { status: 0, name: e.name };
  }
  if (res.status === 200) {
    failures = 0;
    stats.lastPollOk = new Date().toISOString();
    await processJob(await res.json());
    continue;
  }
  if (res.status === 204) {
    failures = 0;
    stats.lastPollOk = new Date().toISOString();
    if (ONCE) break;
    await sleep(IDLE_MS);
    continue;
  }
  failures++;
  const why = res.status === 401 ? 'token rejected (401)' : res.status === 404 ? 'receipt routes off (404: token not set in the Worker?)' : res.status ? `HTTP ${res.status}` : `Worker unreachable (${res.name})`;
  if (failures >= MAX_FAILURES || res.status === 401) {
    log(`giving up: ${why}`);
    process.exitCode = 1;
    break;
  }
  const wait = Math.min(MAX_BACKOFF_MS, IDLE_MS * 2 ** failures);
  log(`poll failed: ${why}; retry in ${Math.round(wait / 1000)} s (${failures}/${MAX_FAILURES})`);
  await sleep(wait);
}
await reader.close();
await new Promise((r) => health.close(r));
log('stopped');

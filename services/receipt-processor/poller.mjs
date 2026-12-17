// The receipt processor's poll/download/post loop (WO-118..121), with timing injected so tests run on a fake clock.
// server.mjs wires it to fetch, the isolated reader, the health port and signals.
//
// Retry policy (owner decision 2026-12-14): every transient failure (Worker down, network, timeout, HTTP 5xx) is
// retried after a fixed 4 s, counted from the end of the failed attempt; one request at a time; no give-up count.
// 429 waits for Retry-After (at least 4 s, at most 5 min). A rejected token (401/403) is a configuration error:
// the processor stops polling and stays up reporting it (no restart loop); with --once it exits 1.

import { workerResult } from './fields.mjs';

/** Result fields added in 007C; older Workers reject them (strict schema). */
const NEW_FIELDS = ['feeMinor', 'totalMinor', 'direction', 'reasons'];
export const RETRY_INTERVAL_MS = 4_000;
export const IDLE_MS = 2_000; // empty healthy queue: unchanged from before
export const MAX_RETRY_AFTER_MS = 5 * 60_000;
export const LEASE_MARGIN_MS = 5_000; // stop retrying a job this long before its lease ends
// MC-FINAL-RELEASE-012 (WO-06): the Worker's lease ends at the customer's verification deadline (120 s since 019C), so a job leased late has a short
// lease. Reading must end this long before the poller's lease end, leaving time to post the result.
export const POST_RESERVE_MS = 2_000;
export const DISCONNECTED_AFTER = 15; // failed polls in a row (about 1 min) before "reconnecting" becomes "disconnected"
// MC-RECEIPT-PROCESSOR-CONCURRENCY-026: independent receipt jobs processed at once. 1 (the default) is the pre-026 behaviour.
// 8 is the validated ceiling (tests); the VPS (2 vCPU / 4 GB) only waits on Mistral, so slots cost memory, not CPU.
export const MAX_CONCURRENCY = 8;
const LATENCY_WINDOW = 200; // recent job durations kept for the health percentiles (numbers only)

/** RECEIPT_PROCESSOR_CONCURRENCY -> 1..MAX_CONCURRENCY (unset or empty = 1). Throws on anything else: the processor refuses to start. */
export function concurrencyFromEnv(env) {
  const raw = String(env.RECEIPT_PROCESSOR_CONCURRENCY ?? '').trim();
  if (raw === '') return 1;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(n) || n < 1 || n > MAX_CONCURRENCY) throw new Error(`RECEIPT_PROCESSOR_CONCURRENCY must be a whole number from 1 to ${MAX_CONCURRENCY}`);
  return n;
}

const TRANSIENT = new Set([500, 502, 503, 504]);

/** Retry-After (seconds or HTTP date) -> ms, clamped to [4 s, 5 min]; absent or unreadable -> 4 s. */
export function retryAfterMs(value, nowMs) {
  let ms = NaN;
  if (value != null && /^\d+$/.test(String(value).trim())) ms = Number(value) * 1000;
  else if (value) ms = Date.parse(value) - nowMs;
  if (!Number.isFinite(ms)) return RETRY_INTERVAL_MS;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(RETRY_INTERVAL_MS, ms));
}

/** A request outcome -> what to do next. Never carries bodies or headers other than Retry-After. */
function classify(res, err) {
  if (err) return { transient: true, category: err.name === 'TimeoutError' || err.name === 'AbortError' ? 'timeout' : 'worker_unreachable', why: `Worker unreachable (${err.name})` };
  const s = res.status;
  if (s === 401 || s === 403) return { config: true, category: 'auth_rejected', why: `token rejected (${s})` };
  if (s === 429) return { transient: true, category: 'rate_limited', why: 'HTTP 429', retryAfter: res.headers?.get?.('retry-after') };
  if (TRANSIENT.has(s)) return { transient: true, category: 'server_error', why: `HTTP ${s}` };
  if (s === 404) return { transient: true, category: 'routes_off', why: 'receipt routes off (404: token not set in the Worker?)' };
  return { transient: true, category: 'http_error', why: `HTTP ${s}` };
}

const defaultSleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = ms === Infinity ? null : setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

const short = (id) => String(id).slice(0, 6) + '...';

/**
 * @param {object} o
 * @param {(path: string, init?: RequestInit) => Promise<Response>} o.api  request to the Worker (auth added by caller)
 * @param {{ read(bytes: Uint8Array): Promise<any> }} o.reader
 * @param {() => number} [o.now]
 * @param {(ms: number, signal: AbortSignal) => Promise<void>} [o.sleep]
 * @param {(msg: string) => void} [o.log]
 * @param {boolean} [o.once]  exit when the queue is empty (or on a configuration error)
 * @param {number} [o.concurrency]  jobs processed at once (1..MAX_CONCURRENCY); a job is leased only when a slot is free
 */
export function createPoller({ api, reader, now = Date.now, sleep = defaultSleep, log = () => {}, once = false, onEnrichmentDue = () => {}, onSmsDue = () => {}, concurrency = 1 }) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) throw new Error(`concurrency must be 1..${MAX_CONCURRENCY}`);
  const ac = new AbortController();
  const iso = () => new Date(now()).toISOString();
  const s = {
    status: 'starting',
    busy: false,
    startedAt: iso(),
    lastPollOk: null,
    consecutiveFailures: 0,
    lastFailureCategory: null,
    nextRetryAt: null,
    processed: 0,
    failed: 0,
    // 026: slot metrics (counts and milliseconds only; never ids, names, references or file contents)
    concurrency,
    active: 0,
    peakActive: 0,
    leaseLost: 0, // cancelled, superseded, expired or lease ended before the result was stored
  };
  const durations = []; // lease -> result posted, ms, last LATENCY_WINDOW jobs
  const waits = []; // 027: screenshot arrival -> lease (Worker ageMs), ms
  const totals = []; // 027: screenshot arrival -> result posted, ms (only jobs that reached a post)
  const keep = (a, v) => (a.push(v), a.length > LATENCY_WINDOW && a.shift());
  const stopping = () => ac.signal.aborted;
  const wait = async (ms) => {
    s.nextRetryAt = ms === Infinity ? null : new Date(now() + ms).toISOString();
    await sleep(ms, ac.signal);
    s.nextRetryAt = null;
  };
  const request = async (path, init) => {
    try {
      return { res: await api(path, init) };
    } catch (err) {
      return { err };
    }
  };

  /** Liveness vs readiness: a processor riding out a Worker outage is alive but not ready. No secrets or receipt data. */
  function health() {
    const stats = (xs) => {
      const sorted = [...xs].sort((a, b) => a - b);
      const pct = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);
      return { jobs: sorted.length, avg: sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null, p50: pct(50), p95: pct(95), max: sorted.at(-1) ?? null };
    };
    // latencyMs: lease -> result (processing only). queueWaitMs / endToEndMs need a 027 Worker (ageMs); jobs that timed out before any
    // lease never reach this process: count them in D1 (runbook), not here.
    return { ok: true, alive: true, ready: s.status === 'operational' || s.status === 'busy', ...s, slotsFree: concurrency - s.active, latencyMs: stats(durations), queueWaitMs: stats(waits), endToEndMs: stats(totals) };
  }

  function configError(why) {
    s.status = 'configuration_error';
    s.lastFailureCategory = 'auth_rejected';
    log(`configuration error: ${why}. Fix RECEIPT_PROCESSOR_TOKEN on both sides and restart the processor; not retrying.`);
  }

  /** Transient-failure bookkeeping for the poll loop; logs the first 3 failures, then once a minute. */
  function pollFailed(c) {
    s.consecutiveFailures++;
    s.lastFailureCategory = c.category;
    s.status = s.consecutiveFailures >= DISCONNECTED_AFTER ? 'disconnected' : 'reconnecting';
    const ms = c.category === 'rate_limited' ? retryAfterMs(c.retryAfter, now()) : RETRY_INTERVAL_MS;
    if (s.consecutiveFailures <= 3 || s.consecutiveFailures % 15 === 0) log(`poll failed: ${c.why}; retry in ${Math.round(ms / 1000)} s (failure ${s.consecutiveFailures})`);
    return ms;
  }

  function pollOk() {
    if (s.consecutiveFailures) log(`reconnected after ${s.consecutiveFailures} failed poll(s)`);
    s.consecutiveFailures = 0;
    s.status = 'operational';
    s.lastPollOk = iso();
  }

  /** The job's file, retried every 4 s on transient failures while the lease lasts. */
  async function download(job, leaseOk, leaseLeft) {
    for (;;) {
      const { res, err } = await request(`/receipts/jobs/${job.id}/file`, { headers: { 'x-receipt-lease': job.lease ?? '' }, signal: AbortSignal.timeout(Math.max(1, leaseLeft())) });
      let c;
      if (!err) {
        if (res.status === 409) return { gone: true }; // cancelled, superseded by manual entry, or lease gone
        if (res.status === 413) return { error: 'too_large' };
        if (res.status === 200) {
          try {
            const chunks = [];
            let n = 0;
            for await (const chunk of res.body) {
              n += chunk.length;
              if (n > job.maxBytes) return { error: 'too_large' };
              chunks.push(chunk);
            }
            return { bytes: Buffer.concat(chunks) };
          } catch (e) {
            c = classify(null, e); // connection lost mid-download
          }
        } else c = classify(res);
      } else c = classify(null, err);
      if (c.config) return configError(c.why), { gone: true };
      if (!c.transient || c.category === 'routes_off' || c.category === 'http_error') return { error: 'download' }; // permanent
      const ms = c.category === 'rate_limited' ? retryAfterMs(c.retryAfter, now()) : RETRY_INTERVAL_MS;
      if (!leaseOk(ms)) return log(`job ${short(job.id)} download: ${c.why}; lease ending, left to the Worker`), { gone: true };
      log(`job ${short(job.id)} download: ${c.why}; retry in ${Math.round(ms / 1000)} s`);
      await wait(ms);
      if (stopping()) return { gone: true };
    }
  }

  /** Posts the result (kept in memory, never re-read) every 4 s on transient failures while the lease lasts. */
  async function post(job, read, leaseOk) {
    const result = workerResult(read); // 007F: only the Worker's schema leaves the processor (no currency, no diagnostics)
    let body = JSON.stringify(result);
    let legacy = !result.ok || !NEW_FIELDS.some((k) => k in result.fields);
    for (;;) {
      const { res, err } = await request(`/receipts/jobs/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease ?? '' }, body });
      if (!err && res.status === 400 && !legacy) {
        // A pre-007C Worker refuses the new evidence fields: resend once with the 007B shape.
        legacy = true;
        body = JSON.stringify({ ...result, fields: Object.fromEntries(Object.entries(result.fields).filter(([k]) => !NEW_FIELDS.includes(k))) });
        continue;
      }
      if (!err && (res.ok || res.status === 409 || res.status === 400)) return res.status; // 409: already stored/cancelled/superseded/expired; 400: never resend a rejected body
      const c = classify(err ? null : res, err);
      if (c.config) return configError(c.why), res.status;
      const ms = c.category === 'rate_limited' ? retryAfterMs(c.retryAfter, now()) : RETRY_INTERVAL_MS;
      if (!leaseOk(ms) || stopping()) return 0; // the Worker re-offers the job once, then times it out
      log(`job ${short(job.id)} post: ${c.why}; retry in ${Math.round(ms / 1000)} s`);
      await wait(ms);
      if (stopping()) return 0;
    }
  }

  async function processJob(job) {
    s.active++;
    s.peakActive = Math.max(s.peakActive, s.active);
    s.busy = true;
    if (s.status !== 'configuration_error') s.status = 'busy';
    const started = now();
    const age = Number.isFinite(job.ageMs) && job.ageMs >= 0 ? job.ageMs : null;
    if (age !== null) keep(waits, age);
    const leaseEnd = now() + (Number(job.leaseMs) || 120_000) - LEASE_MARGIN_MS;
    const leaseOk = (ms) => now() + ms < leaseEnd;
    try {
      const file = await download(job, leaseOk, () => leaseEnd - now());
      if (file.gone) return s.leaseLost++, log(`job ${short(job.id)} no longer leased`);
      let result;
      try {
        result = file.error ? { ok: false, error: file.error } : await reader.read(file.bytes, { deadline: leaseEnd - POST_RESERVE_MS });
      } finally {
        file.bytes?.fill(0); // drop our copy of the receipt now
      }
      const status = await post(job, result, leaseOk);
      if (result.ok) s.processed++;
      else s.failed++;
      if (status === 409 || status === 0) s.leaseLost++; // the Worker did not take it as current (expired, superseded) or never got it
      keep(durations, now() - started);
      if (age !== null) keep(totals, age + now() - started);
      // Never the fields themselves: only the outcome and timings.
      log(`job ${short(job.id)} ${job.kind} -> ${result.ok ? `fields:${Object.keys(workerResult(result).fields).length}${result.fields.conflict ? ' conflict' : ''}` : result.error}${result.diagnostics ? ` [${result.diagnostics.route}, worker ${result.diagnostics.workerAction}]` : ''} (${result.timingsMs?.total ?? '-'} ms, post ${status})`);
    } catch (e) {
      s.failed++;
      // 027 (verified): a lease ends at the job's 120 s deadline, so an abandoned job is not re-offered in practice; it times out and
      // the customer gets the existing typed-reference message.
      log(`job ${short(job.id)} failed unexpectedly (${e?.name ?? 'error'}); left to its lease (the Worker times it out at the deadline)`);
    } finally {
      s.active--;
      s.busy = s.active > 0;
      if (s.status === 'busy' && !s.busy) s.status = 'operational';
    }
  }

  /** Runs until stop() (or, with once, an empty queue). Resolves to the exit code. */
  async function run() {
    // 026: a bounded set of slots. A job is leased only when a slot is free (no idle backlog whose leases would run out); a free
    // slot polls again at once. Each job has its own lease, deadline, bytes and result; one job's failure never touches another.
    const active = new Set();
    while (!stopping() && s.status !== 'configuration_error') {
      if (active.size >= concurrency) {
        await Promise.race(active);
        continue;
      }
      const { res, err } = await request('/receipts/jobs/lease', { method: 'POST' });
      // The Worker says an official CBE receipt is waiting: wake the enrichment loop now (server.mjs), not on its timer.
      if (!err && res.headers?.get?.('x-enrichment-due') === '1') onEnrichmentDue();
      // MC-LIVE-CORRECTIONS-021: a merchant SMS waits for Mistral text extraction (MERCHANT_SMS_EXTRACTION=mistral): wake that loop now.
      if (!err && res.headers?.get?.('x-sms-extraction-due') === '1') onSmsDue();
      if (!err && res.status === 200) {
        pollOk();
        let job;
        try {
          job = await res.json();
        } catch (e) {
          await wait(pollFailed(classify(null, e)));
          continue;
        }
        const p = processJob(job).finally(() => active.delete(p));
        active.add(p);
        if (concurrency === 1) await p; // exactly the pre-026 sequence
        continue;
      }
      if (!err && res.status === 204) {
        pollOk();
        if (once && active.size === 0) break;
        if (once) {
          await Promise.race(active); // --once: finish what is running, then look again
          continue;
        }
        await wait(IDLE_MS);
        continue;
      }
      const c = classify(err ? null : res, err);
      if (c.config) {
        configError(c.why);
        break;
      }
      await wait(pollFailed(c));
    }
    await Promise.allSettled(active); // stop and --once finish the jobs already leased (their own waits end on stop)
    if (s.status === 'configuration_error') {
      if (!once) await wait(Infinity); // stay up and visible on /health until stopped; no restart loop
      s.status = 'stopping';
      return 1;
    }
    s.status = 'stopping';
    return 0;
  }

  function stop() {
    if (stopping()) return;
    log(s.busy ? `stopping after the current job${s.active > 1 ? `s (${s.active})` : ''}…` : 'stopping…');
    s.status = 'stopping';
    ac.abort();
  }

  return { run, stop, health, state: s };
}

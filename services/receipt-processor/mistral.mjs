// Mistral OCR client (007D WO-007D-09/14/15; 007E WO-007E-04/05). Server-side only: the key lives in the processor's
// parent process, never in the reader child, the Worker, the bot, the Android app or a browser. Disabled unless
// MANAGED_OCR=mistral. Documents go as base64 data URLs in one stateless request: no public URL, no Files API upload.
//
// Contract checked against Mistral's documentation on 2026-12-15 (docs.mistral.ai, "Document processing", OCR API):
// POST /v1/ocr; document {type:"document_url", document_url:"data:application/pdf;base64,..."} or
// {type:"image_url", image_url:"data:image/png;base64,..."}; pages 0-based; document_annotation_format
// {type:"json_schema", json_schema:{name, schema, strict}} with document_annotation_prompt; the reply carries pages[].markdown,
// usage_info.pages_processed and document_annotation (a JSON string). Errors: 401 key, 402 billing, 422 validation,
// 429 rate limit (Retry-After). The docs disagree on "schema" vs "schema_definition" inside json_schema; "schema" is
// what Mistral's SDK sends. The owner's first fictional smoke test confirms it (D-84).
//
// Money: an application-side counter, NOT a provider billing limit (state.mjs). A timed-out request may have been
// billed: it is never retried and stays counted.
import { createHash } from 'node:crypto';
import { annotationToFields, ANNOTATION_PROMPT, markdownText, RECEIPT_SCHEMA, SCHEMA_VERSION, validateAgainst } from './extraction.mjs';
import { CONTRACT_PDF_PROMPT, CONTRACT_PROMPT, CONTRACT_SCHEMA, CONTRACT_VERSION, contractFields } from './contract.mjs';
import { memoryBudget, openState } from './state.mjs';
import { concurrencyFromEnv } from './poller.mjs';
import { pdfPageCount } from './sniff.mjs';

export const MISTRAL = {
  endpoint: 'https://api.mistral.ai/v1/ocr',
  model: 'mistral-ocr-4-1',
  timeoutMs: 20_000,
  maxRetries: 1,
  maxPages: 3,
  maxConcurrency: 1,
  pricePer1000Pages: 5, // published 2026-12-15: $4 per 1,000 pages for OCR 4.1; budgeted at the package's $5 (annotations)
  maxRetryAfterMs: 5_000,
};
/** Everything that changes what a cached extraction means (WO-007E-06): a change here never reuses an older result. */
export const POLICY_VERSION = 'route-v6'; // 020B: telebirr transfer-success principal = total - fee; 020: an unlabelled headline is never the principal; older entries are never reused
const promptHash = (prompt, schema) => createHash('sha256').update(prompt).update(JSON.stringify(schema)).digest('hex').slice(0, 12);
export const PROMPT_HASH = promptHash(ANNOTATION_PROMPT, RECEIPT_SCHEMA);
/**
 * What a reply means (schema + prompt + interpretation). MC-LIVE-CORRECTIONS-021 (D-126): `mistral` is the Mistral-led contract
 * (contract.mjs, receipt-v2, policy mistral-led-v1); `legacy` is route-v6 (extraction.mjs), kept for rollback only. Each has its
 * own cache tag, so a result of one is never reused by the other.
 */
export const CONTRACTS = {
  legacy: { name: 'legacy', version: SCHEMA_VERSION, schema: RECEIPT_SCHEMA, prompt: ANNOTATION_PROMPT, policy: POLICY_VERSION, interpret: (a, text, opts) => annotationToFields(a, text, opts) },
  mistral: { name: 'mistral', version: CONTRACT_VERSION, schema: CONTRACT_SCHEMA, prompt: CONTRACT_PROMPT, pdfPrompt: CONTRACT_PDF_PROMPT, policy: 'mistral-led-v1', interpret: (a, text) => contractFields(a, text) },
};
/** Upper bound of the configured attempts (timeouts x attempts + waits). Each job is further clamped to its own deadline. */
export const MANAGED_MAX_MS = 47_000;
/** MC-FINAL-RELEASE-012 (WO-06): no request (first or retry) is started with less time than this before the job's deadline. */
export const MIN_ATTEMPT_MS = 2_000;
const MIME = { pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
/** Dated or numbered model ids only: "latest" aliases move under you (WO-007D-09 asks for an explicit pin). */
export const PINNED_MODEL = /^mistral-ocr-(?!latest)[0-9][0-9a-z-]*$/;
const ALLOWED_HOSTS = new Set(['api.mistral.ai', 'api.eu.mistral.ai', 'api.us.mistral.ai']);
/** Retry-After (seconds or HTTP date) -> ms the provider asked for; absent or unreadable -> 1 s (the previous default). */
export function retryAfterAskedMs(value, nowMs) {
  const v = String(value ?? '').trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = v ? Date.parse(v) : NaN;
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : 1000;
}
/** Provider unavailable (counted by the circuit breaker), as opposed to configuration problems that disable the client. */
const TRANSIENT = new Set(['timeout', 'network', 'server_error', 'rate_limited']);

/** Status/body -> category. Reads only short error codes from the body; the body itself is never logged or kept. */
export function classifyResponse(status, body) {
  const text = typeof body === 'string' ? body.slice(0, 2000) : '';
  if (status === 401 || status === 403) return { category: 'auth', disable: true };
  if (status === 402) return { category: 'billing', disable: true };
  if (status === 404 || ((status === 400 || status === 422) && /model/i.test(text))) return { category: 'model_unavailable', disable: true };
  if (status === 413 || /\b3730\b|too many pages/i.test(text)) return { category: 'too_large' };
  if (status === 400 || status === 422) return { category: 'rejected' };
  if (status === 429) return { category: 'rate_limited', retry: true };
  if (status >= 500) return { category: 'server_error', retry: true };
  return { category: `http_${status}` };
}

/**
 * WO-007E-05: after `threshold` consecutive transient failures the circuit opens for `cooldownMs` (doubling up to
 * `maxCooldownMs` while probes keep failing). Then exactly one probe request is let through; success closes it.
 * Open circuit = no request at all (local fallback). In memory: a restart closes it (documented).
 */
export function createBreaker({ threshold = 3, cooldownMs = 120_000, maxCooldownMs = 15 * 60_000, now = Date.now } = {}) {
  const s = { state: 'closed', failures: 0, openUntil: 0, cooldown: cooldownMs, opened: 0, probing: false };
  return {
    allow() {
      if (s.state === 'closed') return true;
      if (s.state === 'open' && now() >= s.openUntil && !s.probing) {
        s.state = 'half_open';
        s.probing = true;
        return true;
      }
      return false;
    },
    success() {
      Object.assign(s, { state: 'closed', failures: 0, cooldown: cooldownMs, probing: false });
    },
    failure() {
      s.failures++;
      const wasProbe = s.state === 'half_open';
      if (wasProbe || s.failures >= threshold) {
        if (wasProbe) s.cooldown = Math.min(maxCooldownMs, s.cooldown * 2);
        Object.assign(s, { state: 'open', openUntil: now() + s.cooldown, probing: false });
        s.opened++;
      }
    },
    /** A probe that ended without a transient failure (e.g. budget refusal) frees the half-open slot. */
    neutral() {
      if (s.state === 'half_open') Object.assign(s, { state: 'open', openUntil: now(), probing: false });
    },
    status: () => ({ state: s.state, consecutiveFailures: s.failures, openUntil: s.state === 'open' ? new Date(s.openUntil).toISOString() : null, timesOpened: s.opened }),
  };
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @returns {{ read(bytes: Uint8Array, type: string): Promise<object>, health(): object, cacheTag: string }}
 * read() never throws. Success: { ok: true, fields, notes, annotation, pages, attempts, ms }. Failure: { ok: false, error, attempts }.
 */
export function createMistralOcr({
  apiKey,
  model = MISTRAL.model,
  endpoint = MISTRAL.endpoint,
  timeoutMs = MISTRAL.timeoutMs,
  maxRetries = MISTRAL.maxRetries,
  maxPages = MISTRAL.maxPages,
  maxConcurrency = MISTRAL.maxConcurrency,
  maxRetryAfterMs = MISTRAL.maxRetryAfterMs,
  budget = memoryBudget({ maxRequests: 500, maxSpendUsd: 2, pricePer1000Pages: MISTRAL.pricePer1000Pages }),
  breaker = createBreaker(),
  adminDisabled = () => false,
  fetchImpl = globalThis.fetch,
  sleep = sleepFor,
  log = () => {},
  now = Date.now,
  contract = CONTRACTS.legacy,
} = {}) {
  if (!PINNED_MODEL.test(model)) throw new Error('MISTRAL_OCR_MODEL must be a pinned OCR model id (for example mistral-ocr-4-1), not an alias');
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname)) throw new Error('MISTRAL_OCR_ENDPOINT must be an https Mistral API host');
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 8) throw new Error('MANAGED_OCR_MAX_PAGES must be 1..8');
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) throw new Error('MANAGED_OCR_MAX_RETRIES must be 0..3');
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 8) throw new Error('MANAGED_OCR_MAX_CONCURRENCY must be 1..8');
  if ((maxRetries + 1) * timeoutMs + maxRetries * maxRetryAfterMs > MANAGED_MAX_MS) throw new Error(`MANAGED_OCR_TIMEOUT_MS x attempts must stay within ${MANAGED_MAX_MS} ms (the Worker lease must leave room for local fallback)`);
  const state = { disabled: apiKey ? null : 'not_configured', inFlight: 0, attempts: 0, responses: 0, validated: 0, failures: {} };
  const fail = (error) => {
    state.failures[error] = (state.failures[error] ?? 0) + 1;
  };

  async function attempt(body, pages, ms) {
    let r;
    try {
      r = budget.reserve(pages);
    } catch {
      // 007F: the durable ledger failed (disk, lock, corruption): no request without accounting, for the rest of the run.
      return { error: 'state_unavailable', disable: true };
    }
    if (!r.id) return { error: 'budget_exhausted', limit: r.refused };
    state.attempts++;
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body, signal: AbortSignal.timeout(ms) });
    } catch (e) {
      // A timeout may have been billed: kept in the budget, not retried. A refused connection is retried.
      return e?.name === 'TimeoutError' || e?.name === 'AbortError' ? { error: 'timeout' } : { error: 'network', retry: true };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if ([400, 401, 402, 403, 422, 429].includes(res.status)) budget.release(r.id); // refused before processing: not billed
      return { ...classifyResponse(res.status, text), status: res.status, retryAfter: res.headers.get('retry-after') };
    }
    state.responses++;
    let json;
    try {
      json = await res.json();
    } catch {
      return { error: 'invalid_response', responded: true };
    }
    budget.settle(r.id, json?.usage_info?.pages_processed);
    return { json };
  }

  /** opts.deadline (epoch ms): the job's absolute deadline; opts.profile: 'cbe-receipt' for official CBE receipts. */
  async function read(bytes, type, opts = {}) {
    const started = now();
    const end = Number.isFinite(opts.deadline) ? opts.deadline : Infinity;
    const left = () => end - now();
    let off;
    try {
      off = adminDisabled() ? 'admin_disabled' : null;
    } catch {
      off = state.disabled = 'state_unavailable'; // the switch cannot be read: off for this run (fail closed to local)
    }
    if (off) return { ok: false, error: off, attempts: 0 };
    if (state.disabled) return { ok: false, error: state.disabled, attempts: 0 };
    if (!MIME[type]) return { ok: false, error: 'unsupported', attempts: 0 };
    if (left() < MIN_ATTEMPT_MS) return { ok: false, error: 'no_time', attempts: 0 }; // too late to start: the router decides what is left
    if (state.inFlight >= maxConcurrency) return { ok: false, error: 'concurrency_limit', attempts: 0 };
    if (!breaker.allow()) {
      fail('circuit_open');
      return { ok: false, error: 'circuit_open', attempts: 0 };
    }
    state.inFlight++;
    try {
      // MC-037: only pages that exist (a 1- or 2-page receipt is not asked for page 3; out-of-range behaviour is undocumented).
      const pages = type === 'pdf' ? Math.min(maxPages, pdfPageCount(bytes) ?? maxPages) : 1;
      const document = type === 'pdf' ? { type: 'document_url', document_url: `data:${MIME.pdf};base64,${Buffer.from(bytes).toString('base64')}` } : { type: 'image_url', image_url: `data:${MIME[type]};base64,${Buffer.from(bytes).toString('base64')}` };
      const body = JSON.stringify({
        model,
        document,
        ...(type === 'pdf' ? { pages: Array.from({ length: pages }, (_, i) => i) } : {}),
        include_image_base64: false,
        document_annotation_format: { type: 'json_schema', json_schema: { name: contract.version.replace(/-/g, '_'), schema: contract.schema, strict: true } },
        document_annotation_prompt: type === 'pdf' && contract.pdfPrompt ? `${contract.prompt}\n${contract.pdfPrompt}` : contract.prompt, // MC-037P: PDFs only
      });
      let r;
      let attempts = 0;
      let clamped = false;
      for (;;) {
        attempts++;
        const ms = Math.min(timeoutMs, left());
        clamped = ms < timeoutMs;
        r = await attempt(body, pages, ms);
        if (r.json || !r.retry || attempts > maxRetries) break;
        // 027: Retry-After is honoured, never shortened. A wait the provider asks for that is longer than the configured cap (or than
        // the job has left) ends the attempt instead: the customer is asked for the reference (the existing fallback).
        const asked = r.category === 'rate_limited' ? retryAfterAskedMs(r.retryAfter, now()) : null;
        if (asked !== null && asked > maxRetryAfterMs) {
          log(`managed OCR attempt ${attempts} failed (rate_limited); the provider asks to wait ${Math.ceil(asked / 1000)} s, longer than the ${maxRetryAfterMs / 1000} s limit: not retried`);
          break;
        }
        const wait = asked !== null ? Math.max(1000, asked) : 1000 * 2 ** (attempts - 1);
        if (left() - wait < MIN_ATTEMPT_MS) {
          log(`managed OCR attempt ${attempts} failed (${r.category ?? r.error}); no time left for a retry before the deadline`);
          break;
        }
        log(`managed OCR attempt ${attempts} failed (${r.category ?? r.error}); retry in ${wait} ms`);
        await sleep(wait);
      }
      if (!r.json) {
        const error = r.category ?? r.error;
        if (r.disable) state.disabled = error; // a bad key, empty balance or missing model fails every job: stop spending attempts
        if (error === 'timeout' && clamped) breaker.neutral(); // cut short by the job's deadline: not evidence of an outage
        else if (TRANSIENT.has(error)) breaker.failure();
        else if (r.status || r.responded) breaker.success(); // the provider answered: it is up
        else breaker.neutral();
        fail(error);
        log(`managed OCR failed: ${error}${r.limit ? ` (${r.limit})` : ''}${r.status ? ` (HTTP ${r.status})` : ''} after ${attempts} attempt(s)`);
        // `attempts` counts requests actually sent (a budget or ledger refusal sends nothing).
        const sent = ['budget_exhausted', 'state_unavailable'].includes(error) ? attempts - 1 : attempts;
        return { ok: false, error, attempts: sent, responded: !!r.responded || !!r.status };
      }
      breaker.success(); // the provider answered: it is available, whatever the content
      const ocrPages = Array.isArray(r.json.pages) ? r.json.pages.filter((p) => p && typeof p.markdown === 'string') : [];
      const v = r.json.document_annotation == null ? { ok: false, errors: ['annotation missing'] } : validateAgainst(contract.schema, r.json.document_annotation);
      if (!ocrPages.length || !v.ok) {
        fail('invalid_response');
        log(`managed OCR reply rejected: ${ocrPages.length ? v.errors.join('; ') : 'no page text'}`);
        return { ok: false, error: 'invalid_response', attempts, responded: true };
      }
      const { fields, notes } = contract.interpret(v.value, markdownText(ocrPages), { profile: opts.profile });
      state.validated++;
      // `annotation` (validated, may hold names) is for the private benchmark only; the router forwards `fields` alone.
      return { ok: true, fields, notes, annotation: v.value, pages: r.json.usage_info?.pages_processed ?? null, attempts, ms: now() - started };
    } finally {
      state.inFlight--;
    }
  }

  return {
    read,
    /** Cache keys include everything that changes a result's meaning (WO-007E-06). */
    cacheTag: `${model}|${contract.version}|${promptHash(contract.prompt + (contract.pdfPrompt ?? ''), contract.schema)}|${contract.policy}|p${maxPages}`,
    /** Field-free status for /health and the benchmark. */
    health: () => ({
      provider: 'mistral',
      model,
      contract: `${contract.version}/${contract.policy}`,
      adminDisabled: (() => {
        try {
          return adminDisabled();
        } catch {
          return null; // unknown: the state file cannot be read
        }
      })(),
      disabled: state.disabled,
      circuit: breaker.status(),
      attempts: state.attempts,
      responses: state.responses,
      validatedReplies: state.validated,
      failures: { ...state.failures },
      budget: (() => {
        try {
          return budget.snapshot();
        } catch {
          return { unavailable: true };
        }
      })(),
    }),
  };
}

/** Administrative switch name in the state file (managed-admin.mjs disable / enable). */
export const ADMIN_FLAG = 'managed_ocr_disabled';

const numberFrom = (env) => (name, dflt) => {
  const v = env[name] === undefined || env[name] === '' ? dflt : Number(env[name]);
  if (!Number.isFinite(v) || v < 0) throw new Error(`${name} must be a non-negative number`);
  return v;
};
/** Daily and monthly limits (UTC periods) and the price used for estimates. Defaults fit the funded $10 credit. */
export function budgetSettings(env) {
  const num = numberFrom(env);
  const pricePer1000Pages = num('MANAGED_OCR_PRICE_PER_1000_PAGES', MISTRAL.pricePer1000Pages);
  // 028: founder-authorized unlimited mode, only when set explicitly; unset / empty = the capped mode below.
  const mode = (env.MANAGED_OCR_BUDGET_MODE ?? '').trim().toLowerCase() || 'capped';
  if (mode !== 'capped' && mode !== 'unlimited') throw new Error('MANAGED_OCR_BUDGET_MODE must be capped or unlimited');
  if (mode === 'unlimited') {
    const caps = BUDGET_CAP_VARS.filter((n) => env[n] !== undefined && env[n] !== '');
    if (caps.length) throw new Error(`MANAGED_OCR_BUDGET_MODE=unlimited conflicts with ${caps.join(', ')} (remove them or use capped)`);
    return { mode, limits: null, pricePer1000Pages };
  }
  return {
    mode,
    limits: {
      day: { requests: num('MANAGED_OCR_DAILY_MAX_REQUESTS', 400), pages: num('MANAGED_OCR_DAILY_MAX_PAGES', 400), usd: num('MANAGED_OCR_DAILY_MAX_USD', 2) },
      month: { requests: num('MANAGED_OCR_MONTHLY_MAX_REQUESTS', 2000), pages: num('MANAGED_OCR_MONTHLY_MAX_PAGES', 2000), usd: num('MANAGED_OCR_MONTHLY_MAX_USD', 10) },
    },
    pricePer1000Pages,
  };
}
const BUDGET_CAP_VARS = ['DAILY', 'MONTHLY'].flatMap((p) => ['REQUESTS', 'PAGES', 'USD'].map((k) => `MANAGED_OCR_${p}_MAX_${k}`));

/**
 * MC-LIVE-CORRECTIONS-021: RECEIPT_EXTRACTION_MODE. 'mistral' (the default whenever MANAGED_OCR=mistral): Mistral is the only engine
 * that reads a customer receipt; no local OCR, no native-PDF reading, no recovery, no reconciliation (a failure asks the customer for
 * the reference). 'legacy': the route-v6 layered reading, for rollback only. Null when it is not set and managed OCR is off.
 */
export function extractionModeFromEnv(env) {
  const raw = (env.RECEIPT_EXTRACTION_MODE ?? '').trim().toLowerCase();
  if (raw && !['mistral', 'legacy'].includes(raw)) throw new Error('RECEIPT_EXTRACTION_MODE must be mistral or legacy');
  return raw || null;
}

/**
 * Processor configuration from the environment. Null (managed OCR off) unless MANAGED_OCR=mistral. Throws on an
 * unsafe or malformed setting so the processor refuses to start rather than run with a silent surprise.
 */
export function managedFromEnv(env, { log, fetchImpl, now } = {}) {
  const mode = (env.MANAGED_OCR ?? 'off').trim().toLowerCase();
  if (mode === 'off' || mode === '') return null;
  if (mode !== 'mistral') throw new Error('MANAGED_OCR must be off or mistral');
  if (!env.MISTRAL_API_KEY) throw new Error('MANAGED_OCR=mistral needs MISTRAL_API_KEY in the processor environment');
  const num = numberFrom(env);
  const configured = (env.MANAGED_OCR_FALLBACK ?? 'local').trim().toLowerCase();
  if (!['local', 'none'].includes(configured)) throw new Error('MANAGED_OCR_FALLBACK must be local or none');
  const extraction = extractionModeFromEnv(env) ?? 'mistral';
  // The Mistral-led mode has no second engine, whatever MANAGED_OCR_FALLBACK says (reported, never silently honoured).
  const fallback = extraction === 'mistral' ? 'none' : configured;
  if (extraction === 'mistral' && configured === 'local' && env.MANAGED_OCR_FALLBACK) log?.('MANAGED_OCR_FALLBACK=local is ignored in RECEIPT_EXTRACTION_MODE=mistral (no local engine runs)');
  const settings = budgetSettings(env);
  const processorSlots = concurrencyFromEnv(env);
  if (env.MANAGED_OCR_MAX_CONCURRENCY && num('MANAGED_OCR_MAX_CONCURRENCY', 1) < processorSlots) throw new Error('MANAGED_OCR_MAX_CONCURRENCY must not be below RECEIPT_PROCESSOR_CONCURRENCY (a parallel receipt would be refused and the customer asked to type the reference)');
  let ledger; // opened after every setting is validated: a bad setting stops the processor, a bad ledger only managed OCR
  const client = createMistralOcr({
    apiKey: env.MISTRAL_API_KEY,
    model: env.MISTRAL_OCR_MODEL || MISTRAL.model,
    endpoint: env.MISTRAL_OCR_ENDPOINT || MISTRAL.endpoint,
    timeoutMs: num('MANAGED_OCR_TIMEOUT_MS', MISTRAL.timeoutMs),
    maxRetries: num('MANAGED_OCR_MAX_RETRIES', MISTRAL.maxRetries),
    maxPages: num('MANAGED_OCR_MAX_PAGES', MISTRAL.maxPages),
    // 026: unset = the processor's own slot count (RECEIPT_PROCESSOR_CONCURRENCY), so a parallel job is never refused locally.
    maxConcurrency: num('MANAGED_OCR_MAX_CONCURRENCY', processorSlots),
    breaker: createBreaker({ threshold: num('MANAGED_OCR_CIRCUIT_THRESHOLD', 3), cooldownMs: num('MANAGED_OCR_CIRCUIT_COOLDOWN_MS', 120_000), ...(now ? { now } : {}) }),
    adminDisabled: () => store.flag(ADMIN_FLAG) === '1',
    budget: { reserve: (p) => ledger.reserve(p), settle: (id, n) => ledger.settle(id, n), release: (id) => ledger.release(id), snapshot: () => ledger.snapshot() },
    log,
    contract: CONTRACTS[extraction],
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const cacheHours = num('MANAGED_OCR_CACHE_HOURS', 24);
  // Throws ManagedStateError when the ledger was lost or is corrupt (server.mjs then reads locally, managed OCR off).
  const store = openState({ dir: env.MANAGED_OCR_STATE_DIR, environment: (env.MANAGED_OCR_ENVIRONMENT ?? '').trim(), ...(now ? { now } : {}) });
  ledger = store.budget(settings);
  const cache = store.cache({ ttlMs: cacheHours * 3_600_000 });
  return { client, fallback, cache, store, mode: extraction };
}

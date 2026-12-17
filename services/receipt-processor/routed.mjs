// Mistral-first recognition routing (007E WO-007E-02/03, founder decision D-85). Runs in the processor's parent process
// around the isolated local reader, with the same interface (read(bytes) -> result, never throws; close()). Used only when
// MANAGED_OCR=mistral; otherwise the processor runs the local reader exactly as before.
//
//   every supported file (PDF of any kind, PNG, JPEG, WebP) -> type/size checked locally -> cache -> Mistral
//     complete (unflagged reference, amount, provider, date)           -> managed / managed_cached
//     validated but incomplete or flagged, no conflict                 -> quality recovery: PDF text layer (native) or
//                                                                         local OCR fills GAPS only; agreement may clear
//                                                                         an uncertain reference; disagreement = conflict
//     validated with a conflict                                         -> manual_review (no engine may override it)
//   Mistral failed (outage, circuit open, budget, invalid reply, admin off)
//     PDF with a text layer -> local_native_fallback; otherwise          -> local_ocr_fallback (MANAGED_OCR_FALLBACK=local)
//   nothing usable / no time left before the job's deadline             -> manual_review (the customer types the reference)
//
// MC-FINAL-RELEASE-012 (WO-06): one absolute deadline per job. The Worker's lease ends at the customer's verification deadline (120 s);
// the poller passes `deadline` (lease end minus its margins); this router never spends more than TOTAL_BUDGET_MS and never
// past that deadline. Mistral gets the time minus LOCAL_MIN_MS (room for a fallback), each request clamped (mistral.mjs);
// a local read starts only with LOCAL_MIN_MS left and is stopped at the deadline (isolated.mjs). Nothing gets a fresh allowance.
//
// 007F (D-89): the route names where the FINAL fields came from, and manual_review means exactly what the Worker does
// with them: no unflagged, unconflicted reference, so the customer types it. A result with a usable reference but no
// provider, amount or date keeps its source route and says what is missing in `diagnostics` (never hidden behind
// manual_review, never completed by guessing). `diagnostics` and the internal `currency` field stay in this process:
// the poller posts workerResult() (fields.mjs), the Worker receiptResult schema unchanged since 9471aa1.
// Logs and metrics carry routes, categories, counts and durations only: never field values, text, names or keys.
import { telebirrPdfReference } from './contract.mjs';
import { mergeCurrency, readerFields } from './fields.mjs';
import { LIMITS } from './limits.mjs';
import { sniff } from './sniff.mjs';
import { createHash } from 'node:crypto';

/**
 * The most one receipt may take here, whatever time the job has left. MC-LIVE-CORRECTIONS-019C: 110 s inside the Worker's 120-second
 * customer deadline (ATTEMPT_DEADLINE_MS), keeping the same 10 s for the merchant-evidence match as before (50 of 60). It is a ceiling,
 * not a wait: a job ends as soon as it is read, and the real limit is always the lease the Worker hands out.
 */
export const TOTAL_BUDGET_MS = 110_000;
/** A local read (text layer or OCR) is started only with at least this much time left; it is cut off at the deadline. */
export const LOCAL_MIN_MS = 10_000;
/** Below LOCAL_MIN_MS + this, Mistral gets all the remaining time instead of sharing it with a fallback. */
export const MANAGED_MIN_MS = 5_000;

const confusable = (s) => s.replace(/O/g, '0').replace(/[IL]/g, '1');
/** Complete enough to need no other engine: an unflagged reference, an amount, a provider and a date. */
export const complete = (f) => !!(f?.reference && !f.uncertain && !f.conflict && f.amountMinor && f.provider);
// MC-LIVE-CORRECTIONS-019B: a missing provider alone does not start a second reading. Both engines name the provider only from visible
// text (a logo is not evidence), so the local OCR cannot supply it; it could only re-read the reference and turn a good one into a conflict.
// An amount deliberately withheld (amount_inconsistent: a total or fee in the principal's place; amount_conflict) is not a gap to fill either.
const withheld = (f) => (f?.reasons ?? []).some((r) => r === 'amount_inconsistent' || r === 'amount_conflict');
const needsRecovery = (f) => !(f?.reference && !f.uncertain && !f.conflict) || (!f.amountMinor && !withheld(f)) || !f.occurredAt;

/**
 * Quality recovery merge (deterministic). The managed result stays primary; the local result may only fill a missing
 * field. Two different values for the same field are never resolved by preference: a critical disagreement is a
 * conflict, a non-critical one drops the field. An uncertain managed reference becomes certain only when the local
 * reading is identical and itself unflagged (two independent engines, the same string), or matches a QR code.
 */
export function mergeRecovery(managed, local) {
  const out = {};
  const keep = new Set(['reasons', 'uncertain', 'conflict', 'currency']);
  const keys = new Set([...Object.keys(managed), ...Object.keys(local)].filter((k) => !keep.has(k)));
  let conflict = !!(managed.conflict || local.conflict);
  const extra = new Set();
  for (const k of keys) {
    const a = managed[k];
    const b = local[k];
    if (a === undefined) {
      // 019B: the local amount fills a gap only when the local engine identified the same transaction (same, unflagged reference) and the
      // number is not one the managed engine already read as the TOTAL. Otherwise the principal stays unknown.
      if (k === 'amountMinor' && (b === managed.totalMinor || !local.reference || local.uncertain || local.reference !== managed.reference)) extra.add('amount_unconfirmed');
      else out[k] = b;
    } else if (b === undefined || a === b) out[k] = a;
    else if (k === 'reference') {
      conflict = true;
      extra.add('reference_conflict');
    } else if (k === 'amountMinor') extra.add('amount_conflict');
    else if (k === 'provider') conflict = true;
    // other fields (date, status, suffixes, fee, total, qr): dropped on disagreement
  }
  let uncertain = false;
  if (out.reference) {
    // Different readings never reach here (conflict above), so each engine either read this exact string or nothing.
    const sure = (r) => r.reference === out.reference && !r.uncertain;
    uncertain = !(out.qrReference === out.reference || sure(managed) || sure(local));
    if (out.qrReference && out.qrReference !== out.reference && confusable(out.qrReference) !== confusable(out.reference)) {
      delete out.reference;
      conflict = true;
      extra.add('reference_conflict');
      uncertain = false;
    }
  }
  const reasons = new Set();
  const carried = new Set([...(managed.reasons ?? []), ...(local.reasons ?? [])]);
  if (!out.reference) reasons.add(extra.has('reference_conflict') || carried.has('reference_conflict') ? 'reference_conflict' : carried.has('reference_unsupported_format') ? 'reference_unsupported_format' : 'no_reference');
  if (uncertain) reasons.add('reference_uncertain');
  if (!out.provider) reasons.add('provider_unknown');
  if (!out.amountMinor) reasons.add(extra.has('amount_conflict') || carried.has('amount_conflict') ? 'amount_conflict' : carried.has('amount_inconsistent') ? 'amount_inconsistent' : 'amount_missing');
  if (!out.status) reasons.add(carried.has('status_conflict') ? 'status_conflict' : 'status_missing');
  // Currency: two engines that disagree are a conflict; readerFields withholds the amounts for anything but ETB.
  const currency = mergeCurrency(managed.currency, local.currency);
  return readerFields({ ...out, currency, ...(conflict ? { conflict: true } : {}), ...(uncertain ? { uncertain: true } : {}), reasons: [...reasons] });
}

/** What the Worker does with a result (apps/worker/src/telegram/customer.ts afterReceipt + receipts outcomeOf, 9471aa1). */
export const usableReference = (f) => !!(f?.reference && !f.uncertain && !f.conflict);
export function workerAction(r) {
  if (r.ok) return usableReference(r.fields) ? 'submit_reference' : 'ask_reference';
  if (['unsupported', 'too_large', 'encrypted', 'malformed'].includes(r.error)) return 'file_unsupported';
  return r.error === 'unreadable' ? 'ask_reference' : 'processing_unavailable';
}
const CRITICAL = ['reference', 'amountMinor', 'provider', 'occurredAt'];
const valueKeys = (f) => Object.keys(f ?? {}).filter((k) => !['reasons', 'conflict', 'uncertain', 'currency'].includes(k));

/** Rolling duration stats (last 200), counts only. */
function timer() {
  const xs = [];
  return {
    add(ms) {
      xs.push(ms);
      if (xs.length > 200) xs.shift();
    },
    stats() {
      if (!xs.length) return { n: 0 };
      const s = [...xs].sort((a, b) => a - b);
      return { n: s.length, p50: s[Math.floor((s.length - 1) / 2)], p95: s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)], max: s.at(-1) };
    },
  };
}

/**
 * @param {object} o
 * @param {{ read(bytes: Uint8Array, opts?: object): Promise<any>, close(): Promise<void> }} o.local  isolated reader
 * @param {{ read(bytes: Uint8Array, type: string): Promise<any>, health(): object, cacheTag?: string }} o.managed
 * @param {'local'|'none'|'on_failure'} [o.fallback]  on_failure: Mistral-led mode only, local reading when Mistral failed
 * @param {{ get(k): any, set(k, v): void, stats?(): object }} [o.cache]  persistent cache (state.mjs); in-memory map if absent
 * @param {{ read(bytes: Uint8Array, opts?: object): Promise<any>, close(): Promise<void> }} [o.verifier]  MC-037P: isolated reader for the telebirr PDF check (QR + printed number); none = format check only
 */
export function createRoutedReader({ local, managed, fallback = 'local', log = () => {}, cache = memoryCache(), now = Date.now, mode = 'legacy', verifier = null }) {
  // MC-LIVE-CORRECTIONS-021: the Mistral-led mode runs no second engine on a Mistral answer. MC-037: 'on_failure' (opt-in,
  // MISTRAL_FAILURE_FALLBACK=local) reads locally only when Mistral itself failed (outage, timeout, invalid reply, circuit, budget);
  // never as a recovery or second opinion on a reply Mistral gave. 'local' (layered recovery) stays refused in this mode.
  if (mode === 'mistral' && fallback !== 'none' && fallback !== 'on_failure') throw new Error('RECEIPT_EXTRACTION_MODE=mistral runs no local engine on a Mistral answer (fallback must be none or on_failure)');
  const routes = { managed: 0, managed_cached: 0, quality_recovery: 0, local_native_fallback: 0, local_ocr_fallback: 0, manual_review: 0 };
  const counts = { managedComplete: 0, managedIncomplete: 0, managedConflict: 0, managedFailed: 0, recoveryAttempted: 0, recoverySkippedNoTime: 0, singleflightJoined: 0, cacheErrors: 0, localReads: 0 };
  const actions = { submit_reference: 0, ask_reference: 0, file_unsupported: 0, processing_unavailable: 0 };
  const t = { managed: timer(), fallback: timer(), total: timer() };
  const inflight = new Map(); // identical bytes processed concurrently share one managed request
  const tag = managed.cacheTag ?? 'default';
  const keyOf = (bytes) => `${createHash('sha256').update(bytes).digest('hex')}|${tag}`;
  // A cache that fails (disk, lock) is a miss, never a crash; the budget still guards every request.
  const safe = (fn, dflt) => {
    try {
      return fn();
    } catch {
      counts.cacheErrors++;
      return dflt;
    }
  };

  /**
   * Final step. `source` is where the fields came from; the route is that source unless the Worker will ask the
   * customer for the reference (manual_review). Diagnostics: field names, categories and booleans only.
   */
  const done = (source, r, started, d) => {
    const route = r.ok && usableReference(r.fields) ? source : 'manual_review';
    routes[route]++;
    const action = workerAction(r);
    actions[action]++;
    const ms = now() - started;
    t.total.add(ms);
    const f = r.ok ? r.fields : {};
    const diagnostics = {
      ...d,
      route,
      source,
      complete: r.ok && complete(f) && !!f.occurredAt,
      missing: CRITICAL.filter((k) => f[k] === undefined),
      flagged: [f.uncertain && 'uncertain', f.conflict && 'conflict'].filter(Boolean),
      reasons: f.reasons ?? [],
      currency: f.currency ?? null,
      workerAction: action,
    };
    if (d.managed.fields.length) diagnostics.managed.kept = d.managed.fields.filter((k) => f[k] !== undefined && f[k] === d.managed.values[k]);
    delete diagnostics.managed.values;
    log(`receipt route: ${route}${source !== route ? ` (from ${source})` : ''}${r.ok ? '' : ` (${r.error})`}; worker: ${action}; ${ms} ms`);
    return r.ok ? { ok: true, fields: r.fields, timingsMs: { ...(r.timingsMs ?? {}), total: ms }, diagnostics } : { ok: false, error: r.error, diagnostics };
  };
  /** Enough time left before this job's end for a local read worth starting. */
  const timeForLocal = (end) => end - now() >= LOCAL_MIN_MS;
  /**
   * MC-037P (founder decision): telebirr PDF receipt in the Mistral-led mode. The isolated reader decodes the receipt's QR and, unless
   * it already equals Mistral's reference, reads the printed number; contract.mjs decides. A failed or skipped check = format check only.
   */
  async function telebirrPdf(bytes, m, d, end) {
    const t0 = now();
    const c = verifier && timeForLocal(end) ? await verifier.read(bytes, { telebirrPdf: { confirm: m.fields.reference ?? null }, deadline: end }) : null;
    const r = telebirrPdfReference(m.fields, c?.ok ? c.telebirrPdf : null);
    d.telebirrPdf = { checked: !!c?.ok, qrDecoded: !!c?.telebirrPdf?.qr, printedRead: !!c?.telebirrPdf?.printed, outcome: r.notes[0], ms: now() - t0 };
    return { ...m, fields: r.fields, notes: [...(m.notes ?? []), ...r.notes] };
  }
  async function localRead(bytes, opts, end) {
    counts.localReads++; // a real local reading (text layer or OCR); always 0 in the Mistral-led mode
    const t0 = now();
    const r = await local.read(bytes, { ...opts, deadline: end });
    t.fallback.add(now() - t0);
    return r;
  }
  async function managedRead(bytes, type, opts) {
    const key = `${keyOf(bytes)}${opts.profile ? `|${opts.profile}` : ''}`;
    const hit = safe(() => cache.get(key), undefined);
    if (hit) return { ...hit, ok: true, cached: true };
    if (inflight.has(key)) {
      counts.singleflightJoined++;
      return inflight.get(key);
    }
    const p = (async () => {
      const t0 = now();
      const m = await managed.read(bytes, type, opts);
      t.managed.add(now() - t0);
      if (m.ok) safe(() => cache.set(key, { fields: m.fields, notes: m.notes ?? [] })); // internal fields + check names only
      return m;
    })();
    inflight.set(key, p);
    try {
      return await p;
    } finally {
      inflight.delete(key);
    }
  }

  /** Managed unavailable: the previous local behaviour (text layer, then OCR). */
  async function localFallback(bytes, type, started, d, p, end) {
    if (fallback === 'none') return done('manual_review', { ok: false, error: 'unreadable' }, started, d);
    d.fallback.attempted = true;
    if (type === 'pdf') {
      if (!timeForLocal(end)) return done('manual_review', { ok: false, error: 'unreadable' }, started, d);
      d.fallback.source = 'native';
      const n = await localRead(bytes, { nativeOnly: true, ...p }, end);
      if (n.ok) return done('local_native_fallback', n, started, d);
      if (n.error !== 'no_text_layer') return done('local_native_fallback', n, started, d); // encrypted, malformed, too many pages
    }
    if (!timeForLocal(end)) {
      counts.recoverySkippedNoTime++;
      d.fallback.skipped = 'no_time_in_lease';
      return done('manual_review', { ok: false, error: 'unreadable' }, started, d);
    }
    log(`managed OCR unavailable (${d.managed.error}): local OCR`);
    d.fallback.source = 'ocr';
    return done('local_ocr_fallback', await localRead(bytes, p, end), started, d);
  }

  return {
    async read(input, opts = {}) {
      const started = now();
      const end = Math.min(started + TOTAL_BUDGET_MS, Number.isFinite(opts.deadline) ? opts.deadline : Infinity);
      const p = opts.profile ? { profile: opts.profile } : {}; // 'cbe-receipt' for official CBE receipts: both engines apply it
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      const type = bytes.length <= LIMITS.maxBytes ? sniff(bytes) : null;
      if (!type) return local.read(bytes, { ...p, deadline: end }); // too large or unknown: never sent; the local reader returns the proper error
      const d = { managed: { attempted: false, cached: false, responded: false, validated: false, error: null, fields: [], values: {} }, recovery: { attempted: false, source: null, filled: [], skipped: null }, fallback: { attempted: false, source: null, skipped: null } };
      // Mistral (the primary route) keeps LOCAL_MIN_MS for a fallback only when there is room for both; with less, it gets all
      // that is left and there is no fallback. A job with no time left at all is not read (the customer is told).
      if (end - now() <= 0) return done('manual_review', { ok: false, error: 'timeout' }, started, d);
      const roomForBoth = fallback !== 'none' && end - now() >= LOCAL_MIN_MS + MANAGED_MIN_MS;
      let m = await managedRead(bytes, type, { ...p, deadline: roomForBoth ? end - LOCAL_MIN_MS : end });
      d.managed.cached = !!m.cached;
      d.managed.attempted = (m.attempts ?? 0) > 0;
      d.managed.responded = !!(m.ok && !m.cached) || !!m.responded;
      if (!m.ok) {
        counts.managedFailed++;
        d.managed.error = m.error;
        return localFallback(bytes, type, started, d, p, end);
      }
      d.managed.validated = true;
      d.managed.fields = valueKeys(m.fields);
      d.managed.values = m.fields;
      if (mode === 'mistral' && type === 'pdf' && m.fields.provider === 'telebirr') m = await telebirrPdf(bytes, m, d, end);
      if (m.notes?.length) log(`managed OCR checks: ${m.notes.join(', ')}`);
      const timings = { managed: m.ms ?? 0 };
      const source = m.cached ? 'managed_cached' : 'managed';
      if (m.fields.conflict) {
        counts.managedConflict++;
        return done(source, { ok: true, fields: m.fields, timingsMs: timings }, started, d);
      }
      if (!needsRecovery(m.fields)) {
        counts.managedComplete++;
        return done(source, { ok: true, fields: m.fields, timingsMs: timings }, started, d);
      }
      counts.managedIncomplete++;
      // Quality recovery: a PDF's text layer is exact and quick; OCR only for images and scanned PDFs, only if time allows.
      if (fallback === 'none' || fallback === 'on_failure' || !timeForLocal(end)) {
        if (fallback === 'local') counts.recoverySkippedNoTime++;
        d.recovery.skipped = fallback === 'none' ? 'fallback_none' : fallback === 'on_failure' ? 'failure_only' : 'no_time_in_lease';
        return done(source, { ok: true, fields: m.fields, timingsMs: timings }, started, d);
      }
      counts.recoveryAttempted++;
      d.recovery.attempted = true;
      let l = null;
      if (type === 'pdf') {
        d.recovery.source = 'native';
        l = await localRead(bytes, { nativeOnly: true, ...p }, end);
      }
      if ((!l || l.error === 'no_text_layer') && timeForLocal(end)) {
        d.recovery.source = 'ocr';
        l = await localRead(bytes, p, end);
      }
      if (!l?.ok) return done(source, { ok: true, fields: m.fields, timingsMs: timings }, started, d);
      const merged = mergeRecovery(m.fields, l.fields);
      d.recovery.filled = valueKeys(merged).filter((k) => m.fields[k] === undefined);
      // Local reading changed the result (filled a gap, confirmed an uncertain reference, raised a conflict).
      const changed = d.recovery.filled.length || (m.fields.uncertain && !merged.uncertain) || (!m.fields.conflict && merged.conflict) || merged.currency !== m.fields.currency;
      return done(changed ? 'quality_recovery' : source, { ok: true, fields: merged, timingsMs: timings }, started, d);
    },
    close: () => Promise.all([local.close(), verifier && verifier !== local ? verifier.close() : null]),
    /** Privacy-safe metrics (WO-007E-07): routes, outcome counts, failure categories, circuit, usage, cache, latency. */
    health: () => ({
      extractionMode: mode,
      routes: { ...routes },
      outcomes: { ...counts },
      workerActions: { ...actions },
      latencyMs: { managed: t.managed.stats(), fallback: t.fallback.stats(), total: t.total.stats() },
      cache: cache.stats?.() ?? null,
      managed: managed.health(),
    }),
    pid: () => local.pid?.() ?? null,
    usage: () => local.usage?.() ?? null,
  };
}

/**
 * MC-LIVE-CORRECTIONS-021: the local engine of the Mistral-led mode. It never reads a document: called only for a file that is
 * not sent to Mistral at all (unknown type or over the size limit), it returns the reason, exactly as the isolated reader would.
 */
export function noLocalEngine() {
  return { read: async (bytes) => ({ ok: false, error: bytes.length > LIMITS.maxBytes ? 'too_large' : 'unsupported' }), close: async () => {}, pid: () => null, usage: () => null };
}

/** In-memory cache with the persistent cache's interface (tests, benchmark). */
export function memoryCache(ttlMs = 60 * 60_000, now = Date.now, max = 200) {
  const m = new Map();
  const stats = { hits: 0, misses: 0, stores: 0 };
  return {
    get(k) {
      const e = m.get(k);
      if (!e || now() - e.at > ttlMs) {
        m.delete(k);
        stats.misses++;
        return undefined;
      }
      stats.hits++;
      return e.value;
    },
    set(k, value) {
      m.delete(k);
      m.set(k, { at: now(), value });
      stats.stores++;
      if (m.size > max) m.delete(m.keys().next().value);
    },
    stats: () => ({ ...stats, entries: m.size }),
  };
}

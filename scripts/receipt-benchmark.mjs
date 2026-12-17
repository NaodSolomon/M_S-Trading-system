// Standalone receipt recognition benchmark (007D WO-007D-17). Owner-operated. Reads an explicitly given receipt folder
// and a SEPARATE ground-truth manifest, runs the chosen engines and scores them. It never imports the Worker, D1,
// Telegram, the Android receiver or reconciliation, so it cannot create a financial or enrollment record.
//
//   node scripts/receipt-benchmark.mjs --dir <receipts> --init-truth           (writes a truth template)
//   node scripts/receipt-benchmark.mjs --dir <receipts> --truth <manifest.json> \
//        [--engines native,tesseract,paddle,hybrid,mistral,routed,mistral-led] [--local-engine tesseract] [--out <private dir>] \
//        [--allow-paid --max-requests 30 --max-spend 0.50 --max-pages 3] [--timeout-ms 20000 --max-retries 1] [--estimate-only]
//
// Detailed results (field values) go to a private, git-ignored folder (default private-qa/benchmark-results/<time>);
// summary.json / summary.md hold counts and rates only, with documents named D01, D02... (no file names, no values).
// Paid engines (mistral, routed) run only with --allow-paid, MISTRAL_API_KEY in the environment, and an estimated
// cost within --max-spend; the estimate is printed first. Application counters are not provider billing limits.
// MC-LIVE-CORRECTIONS-021: `routed` = route-v6 (legacy contract, Mistral first then local recovery/fallback, row A); `mistral-led` = the
// receipt-v2 contract on the Mistral-only route (row C). Each mistral-led request also yields row `mistral-raw` (row B: the annotation's
// values before any check) at no extra cost.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONTRACTS, createMistralOcr, MISTRAL } from '../services/receipt-processor/mistral.mjs';
import { annotationAsRead } from '../services/receipt-processor/contract.mjs';
import { memoryBudget } from '../services/receipt-processor/state.mjs';
import { createRoutedReader, noLocalEngine } from '../services/receipt-processor/routed.mjs';
import { sniff } from '../services/receipt-processor/sniff.mjs';

const REPO = resolve(fileURLToPath(new URL('../', import.meta.url)));
const ENGINES = ['native', 'tesseract', 'paddle', 'hybrid', 'mistral', 'routed', 'mistral-led'];
const PAID = new Set(['mistral', 'routed', 'mistral-led']);
const argv = process.argv.slice(2);
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const flag = (n) => argv.includes(n);

/** Printed date/time -> { date: 'YYYY-MM-DD', time: 'HH:MM' } (day-first for d-m-y, the order on Ethiopian receipts). */
export function parsePrinted(s) {
  if (!s) return {};
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const pad = (n) => String(n).padStart(2, '0');
  let y, m, d, x;
  if ((x = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s))) [y, m, d] = [x[1], x[2], x[3]];
  else if ((x = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s))) [d, m, y] = [x[1], x[2], x[3]];
  else if ((x = /([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/.exec(s))) [m, d, y] = [MON[x[1].toLowerCase()], x[2], x[3]];
  else if ((x = /(\d{1,2})[ -]([A-Za-z]{3})[a-z]*\.?,?[ -](\d{4})/.exec(s))) [d, m, y] = [x[1], MON[x[2].toLowerCase()], x[3]];
  const t = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i.exec(s);
  let time;
  if (t) {
    let h = Number(t[1]) % (t[3] ? 12 : 24);
    if (t[3]?.toUpperCase() === 'PM') h += 12;
    time = `${pad(h)}:${t[2]}`;
  }
  return { ...(y && m && d ? { date: `${y}-${pad(m)}-${pad(d)}` } : {}), ...(time ? { time } : {}) };
}

const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] : null);
const p95 = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(0.95 * xs.length) - 1)] : null);

/** One document's fields vs its truth. Critical fields: reference, principal, provider, receiver. */
export function score(fields, exp, extra = {}) {
  const f = fields ?? {};
  const flagged = !!(f.uncertain || f.conflict);
  const when = parsePrinted(f.occurredAt);
  // 007E: 'not_in_truth' only when the document does not show the field; an engine that does not return a visible field
  // MISSES it (it is not unscorable).
  const cmp = (got, want) => (want == null ? 'not_in_truth' : got == null ? 'missing' : got === want ? 'correct' : 'wrong');
  const s = {
    reference: cmp(f.reference, exp.reference),
    referenceConfident: exp.reference == null ? 'not_in_truth' : f.reference === exp.reference && !flagged ? 'correct' : f.reference == null ? 'missing' : 'no',
    principal: cmp(f.amountMinor, exp.amountMinor),
    // 007F: every engine reports currency evidence ('ETB', 'foreign', 'conflict', 'unclear'); a non-ETB truth is 'foreign'.
    currency: cmp(f.currency ?? extra.currency ?? undefined, exp.currency == null ? null : String(exp.currency).toUpperCase() === 'ETB' ? 'ETB' : 'foreign'),
    provider: cmp(f.provider, exp.provider),
    receiver: cmp(f.receiverSuffix, exp.receiverSuffix),
    date: cmp(when.date, exp.date),
    time: cmp(when.time, exp.time),
    status: cmp(f.status, exp.status),
  };
  const critical = ['reference', 'principal', 'provider', 'receiver'];
  s.missingCritical = critical.filter((k) => s[k] === 'missing').length;
  s.ambiguousCritical = flagged ? 1 : 0;
  // The safety number: a critical value that is present, NOT flagged, and wrong.
  s.confidentlyIncorrect = critical.filter((k) => s[k] === 'wrong' && !(k === 'reference' && flagged)).length;
  return s;
}

export function summarize(rows) {
  const out = {};
  for (const engine of [...new Set(rows.map((r) => r.engine))]) {
    const rs = rows.filter((r) => r.engine === engine && r.score);
    const rate = (k) => {
      const applicable = rs.filter((r) => r.score[k] !== 'not_in_truth');
      const n = (v) => applicable.filter((r) => r.score[k] === v).length;
      return { correct: n('correct'), wrong: n('wrong') + n('no'), missing: n('missing'), of: applicable.length, notInTruth: rs.length - applicable.length };
    };
    const ms = rs.map((r) => r.ms).filter((x) => Number.isFinite(x));
    const tx = [...new Set(rs.map((r) => r.transaction))];
    out[engine] = {
      documents: rs.length,
      reference: rate('reference'),
      referenceConfident: rate('referenceConfident'),
      principal: rate('principal'),
      currency: rate('currency'),
      provider: rate('provider'),
      receiver: rate('receiver'),
      date: rate('date'),
      time: rate('time'),
      status: rate('status'),
      missingCritical: rs.reduce((n, r) => n + r.score.missingCritical, 0),
      ambiguousCritical: rs.reduce((n, r) => n + r.score.ambiguousCritical, 0),
      confidentlyIncorrect: rs.reduce((n, r) => n + r.score.confidentlyIncorrect, 0),
      transactionsWithConfidentReference: tx.filter((t) => rs.some((r) => r.transaction === t && r.score.referenceConfident === 'correct')).length,
      transactions: tx.length,
      errors: rows.filter((r) => r.engine === engine && r.ok === false).length,
      latencyMs: { median: median(ms), p95: p95(ms), n: ms.length, note: ms.length < 20 ? 'p95 of fewer than 20 documents is close to the maximum; not a stable percentile' : undefined },
      usage: usageOf(rows.filter((r) => r.engine === engine)),
      routes: rs.reduce((acc, r) => (r.route ? { ...acc, [r.route]: (acc[r.route] ?? 0) + 1 } : acc), {}),
      conflicts: rs.filter((r) => r.fields?.conflict).length,
      // Mistral-first routed engine: documents whose final fields came from Mistral alone (not local recovery or fallback).
      managedOnly: rs.filter((r) => r.route === 'managed' || r.route === 'managed_cached').length,
      ...(rows.some((r) => r.engine === engine && r.diagnostics) ? { diagnostics: diagnosticsOf(rows.filter((r) => r.engine === engine && r.diagnostics)) } : {}),
    };
  }
  return out;
}

/**
 * 007F MC-OCR-008: usage per engine from each document's own requests (the difference in the run budget before and after
 * that document), so nothing is counted twice. `paid: false` (local engines) means usage does not apply.
 */
export function usageOf(rows) {
  const paid = rows.some((r) => r.usage);
  const sum = (k) => rows.reduce((n, r) => n + (r.usage?.[k] ?? 0), 0);
  const out = { paid, requests: sum('requests'), accepted: sum('accepted'), rejected: sum('rejected'), unresolved: sum('unresolved'), refusedByGuard: sum('refusedByGuard'), pages: { measured: sum('measuredPages'), estimated: sum('estimatedPages') }, estimatedUsd: Math.round(rows.reduce((n, r) => n + (r.usage?.estimatedUsd ?? 0), 0) * 1e6) / 1e6 };
  out.retries = rows.reduce((n, r) => n + Math.max(0, (r.usage?.requests ?? 0) - 1), 0);
  return out;
}
/** Budget snapshot difference for one document. */
export function usageDelta(a, b) {
  return {
    requests: b.requests - a.requests,
    accepted: b.accepted - a.accepted,
    rejected: b.rejected - a.rejected,
    unresolved: b.unresolved - a.unresolved,
    refusedByGuard: b.refusedByGuard - a.refusedByGuard,
    measuredPages: b.pages.measured - a.pages.measured,
    estimatedPages: b.pages.estimated - a.pages.estimated,
    estimatedUsd: Math.round((b.estimatedUsd - a.estimatedUsd) * 1e6) / 1e6,
  };
}
/** Routed engine (WO-007F-03): what happened at each stage, as counts and field names, never values. */
export function diagnosticsOf(rows) {
  const n = (fn) => rows.filter((r) => fn(r.diagnostics)).length;
  const tally = (pick) => rows.reduce((acc, r) => { for (const k of pick(r.diagnostics) ?? []) acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
  return {
    managedAttempted: n((d) => d.managed?.attempted),
    managedCached: n((d) => d.managed?.cached),
    managedResponded: n((d) => d.managed?.responded),
    managedValidated: n((d) => d.managed?.validated),
    managedFailures: tally((d) => (d.managed?.error ? [d.managed.error] : [])),
    managedFieldsKept: tally((d) => d.managed?.kept),
    recoveryAttempted: n((d) => d.recovery?.attempted),
    recoveryFilled: tally((d) => d.recovery?.filled),
    fallbackAttempted: n((d) => d.fallback?.attempted),
    complete: n((d) => d.complete),
    missing: tally((d) => d.missing),
    reasons: tally((d) => d.reasons),
    workerActions: tally((d) => [d.workerAction]),
    currency: tally((d) => [d.currency ?? 'absent']),
  };
}

async function pdfPages(bytes) {
  const require = createRequire(import.meta.url);
  const pdfjs = await import(pathToFileURL(join(dirname(require.resolve('pdfjs-dist/package.json')), 'legacy/build/pdf.mjs')).href);
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  try {
    return (await task.promise).numPages;
  } catch {
    return 1;
  } finally {
    await task.destroy().catch(() => {});
  }
}

async function main() {
  const dir = arg('--dir');
  if (!dir || !existsSync(dir)) throw new Error('--dir <receipt folder> is required');
  const files = readdirSync(dir).filter((f) => ['.pdf', '.png', '.jpg', '.jpeg', '.webp'].includes(extname(f).toLowerCase())).sort();
  const outDir = resolve(arg('--out', join(REPO, 'private-qa', 'benchmark-results', new Date().toISOString().replace(/[:.]/g, '-'))));
  const rel = relative(REPO, outDir);
  if (!rel.startsWith('..') && !/^private-(qa|evidence)([\\/]|$)/.test(rel)) throw new Error('--out must be under private-qa/ or private-evidence/ (git-ignored) or outside the repository');

  if (flag('--init-truth')) {
    mkdirSync(outDir, { recursive: true });
    const tpl = { version: 1, note: 'Fill expected values from the documents. amountMinor in cents (3,000.00 ETB = 300000). date YYYY-MM-DD, time HH:MM (24 h). Same transaction id for a screenshot and its invoice.', documents: files.map((file, i) => ({ file, transaction: `T${String(i + 1).padStart(2, '0')}`, kind: '', expected: { provider: null, reference: null, amountMinor: null, currency: 'ETB', receiverSuffix: null, date: null, time: null, status: null } })) };
    writeFileSync(join(outDir, 'ground-truth.template.json'), JSON.stringify(tpl, null, 2));
    return console.log(`truth template for ${files.length} files: ${join(outDir, 'ground-truth.template.json')}`);
  }

  const truthFile = arg('--truth');
  if (!truthFile || !existsSync(truthFile)) throw new Error('--truth <ground-truth manifest> is required (create one with --init-truth)');
  const truth = JSON.parse(readFileSync(truthFile, 'utf8'));
  const docs = truth.documents.map((d, i) => ({ ...d, id: `D${String(i + 1).padStart(2, '0')}`, bytes: new Uint8Array(readFileSync(join(dir, basename(d.file)))) }));
  const engines = arg('--engines', 'native,tesseract').split(',').map((e) => e.trim());
  for (const e of engines) if (!ENGINES.includes(e)) throw new Error(`unknown engine ${e} (${ENGINES.join(', ')})`);

  const paid = engines.filter((e) => PAID.has(e));
  const maxPages = Number(arg('--max-pages', MISTRAL.maxPages));
  const maxRequests = Number(arg('--max-requests', 0));
  const maxSpend = Number(arg('--max-spend', 0.5));
  const price = Number(arg('--price-per-1000-pages', MISTRAL.pricePer1000Pages));
  if (paid.length) {
    let pages = 0;
    for (const d of docs) pages += sniff(d.bytes) === 'pdf' ? Math.min(maxPages, await pdfPages(d.bytes)) : 1;
    const requests = docs.length * paid.length;
    const estimate = (pages * paid.length * price) / 1000;
    console.log(`Paid engines ${paid.join(', ')}: up to ${requests} request(s), about ${pages * paid.length} page(s), estimated $${estimate.toFixed(4)} at $${price}/1,000 pages (Mistral-first: routed sends every document too; retries can add more).`);
    if (flag('--estimate-only')) return;
    if (!flag('--allow-paid')) throw new Error('paid engines need --allow-paid (and the privacy checkpoint in docs/runbooks/mistral-ocr-acceptance.md for genuine receipts)');
    if (!process.env.MISTRAL_API_KEY) throw new Error('MISTRAL_API_KEY is not set in this PowerShell window');
    if (estimate > maxSpend) throw new Error(`estimated $${estimate.toFixed(4)} is above --max-spend ${maxSpend}`);
    if (requests > maxRequests) throw new Error(`up to ${requests} requests needed; raise --max-requests (currently ${maxRequests})`);
  }

  mkdirSync(outDir, { recursive: true });
  const budget = memoryBudget({ maxRequests, maxSpendUsd: maxSpend, pricePer1000Pages: price });
  const run = () => budget.snapshot().run;
  // MC-037O: per-run request timeout and retries; the adapter still refuses (retries + 1) x timeout above MANAGED_MAX_MS.
  const timeoutMs = Number(arg('--timeout-ms', MISTRAL.timeoutMs));
  const maxRetries = Number(arg('--max-retries', MISTRAL.maxRetries));
  const mistral = paid.length ? createMistralOcr({ apiKey: process.env.MISTRAL_API_KEY, model: process.env.MISTRAL_OCR_MODEL || MISTRAL.model, endpoint: process.env.MISTRAL_OCR_ENDPOINT || MISTRAL.endpoint, maxPages, timeoutMs, maxRetries, budget, log: (m) => console.log(`  ${m}`) }) : null;
  const led = engines.includes('mistral-led') ? createMistralOcr({ apiKey: process.env.MISTRAL_API_KEY, model: process.env.MISTRAL_OCR_MODEL || MISTRAL.model, endpoint: process.env.MISTRAL_OCR_ENDPOINT || MISTRAL.endpoint, maxPages, timeoutMs, maxRetries, budget, contract: CONTRACTS.mistral, log: (m) => console.log(`  ${m}`) }) : null;
  const { createReader } = await import('../services/receipt-processor/reader.mjs'); // after the paid checks: loading OCR takes a moment
  const local = {};
  const readerFor = async (engine) => (local[engine] ??= await createReader({ engine }));
  const rows = [];
  for (const engine of engines) {
    for (const d of docs) {
      const type = sniff(d.bytes);
      const started = Date.now();
      const before = run();
      let r;
      let route;
      if (engine === 'native') {
        if (type !== 'pdf') continue;
        r = await (await readerFor('tesseract')).read(d.bytes, { nativeOnly: true });
      } else if (engine === 'mistral') r = await mistral.read(d.bytes, type);
      else if (engine === 'routed') {
        const lr = await readerFor(arg('--local-engine', 'tesseract'));
        // No cache: each document is measured on its own merits (the production cache would only hide repeats).
        const routed = createRoutedReader({ local: lr, managed: mistral, cache: { get: () => undefined, set() {} } });
        r = await routed.read(d.bytes);
        route = r.diagnostics?.route;
      } else if (engine === 'mistral-led') {
        let last = null; // the one Mistral reply, kept for row B
        const managed = { ...led, read: async (...a) => (last = await led.read(...a)) };
        r = await createRoutedReader({ local: noLocalEngine(), managed, fallback: 'none', mode: 'mistral', cache: { get: () => undefined, set() {} } }).read(d.bytes);
        route = r.diagnostics?.route;
        r = { ...r, annotation: last?.annotation };
        if (last?.annotation) rows.push({ id: d.id, file: d.file, transaction: d.transaction, kind: d.kind, engine: 'mistral-raw', ok: true, ms: Date.now() - started, fields: annotationAsRead(last.annotation), score: score(annotationAsRead(last.annotation), d.expected) });
      } else r = await (await readerFor(engine)).read(d.bytes);
      const ms = Date.now() - started;
      const ok = r.ok;
      const usage = PAID.has(engine) ? usageDelta(before, run()) : undefined;
      rows.push({ id: d.id, file: d.file, transaction: d.transaction, kind: d.kind, engine, ok, error: ok ? undefined : r.error, ms, usage, route, diagnostics: r.diagnostics, notes: r.notes, fields: ok ? r.fields : undefined, annotation: r.annotation, score: score(ok ? r.fields : {}, d.expected) }); // a failed read MISSES every visible field
      console.log(`${engine.padEnd(9)} ${d.id} ${ok ? 'ok' : r.error} ${ms} ms${route ? ` (${route}, worker ${r.diagnostics.workerAction})` : ''}${usage ? ` [${usage.requests} request(s), ${usage.measuredPages + usage.estimatedPages} page(s)]` : ''}`);
    }
  }
  for (const r of Object.values(local)) await r.close();

  const summary = { generated: new Date().toISOString(), documents: docs.length, transactions: new Set(docs.map((d) => d.transaction)).size, engines: summarize(rows), managedUsage: mistral ? run() : null, model: mistral?.health().model ?? null };
  writeFileSync(join(outDir, 'results.private.json'), JSON.stringify({ truthFile: basename(truthFile), rows }, null, 2));
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  const pct = (x) => (x.of ? `${x.correct}/${x.of}${x.missing || x.wrong ? ` (${x.missing} missing, ${x.wrong} wrong)` : ''}` : 'not in truth');
  const md = renderSummary(summary, pct, !!mistral);
  writeFileSync(join(outDir, 'summary.md'), md + '\n');
  console.log(`\n${md}\n\nPrivate results: ${join(outDir, 'results.private.json')}`);
}

/** Pages as known: measured, with any estimated part said; '-' where usage does not apply. Never undefined or NaN. */
export const pagesText = (u) => (!u.paid ? '-' : u.pages.estimated ? `${u.pages.measured + u.pages.estimated} (${u.pages.estimated} estimated)` : String(u.pages.measured));
export const usageLine = (u) =>
  `${u.requests} request(s) sent (${u.accepted} answered, ${u.rejected} refused before processing, ${u.unresolved} unknown outcome${u.refusedByGuard ? `, ${u.refusedByGuard} stopped by the run limits` : ''}), ${u.pages.measured} page(s) measured${u.pages.estimated ? ` + ${u.pages.estimated} estimated` : ''}, estimated $${u.estimatedUsd.toFixed(4)}`;
const tallyText = (t) => (Object.keys(t).length ? Object.entries(t).map(([k, v]) => `${k} ${v}`).join(', ') : 'none');

export function renderSummary(summary, pct, paidRun) {
  return [
    `# Receipt benchmark summary (${summary.generated})`,
    '',
    `${summary.documents} documents, ${summary.transactions} unique transactions. Counts only; no file names or values. Estimated cost is an application estimate, not a bill. "missing" = the document shows the field but the engine returned none.`,
    '',
    '| Engine | Ref (any) | Ref (confident) | Principal | Currency | Provider | Receiver | Date | Time | Status | Missing crit. | Flagged | **Confidently wrong** | Failed reads | Median ms | P95 ms (n) | Requests | Retries | Pages |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...Object.entries(summary.engines).map(([e, s]) => `| ${e} | ${pct(s.reference)} | ${pct(s.referenceConfident)} | ${pct(s.principal)} | ${pct(s.currency)} | ${pct(s.provider)} | ${pct(s.receiver)} | ${pct(s.date)} | ${pct(s.time)} | ${pct(s.status)} | ${s.missingCritical} | ${s.ambiguousCritical} | **${s.confidentlyIncorrect}** | ${s.errors} | ${s.latencyMs.median ?? '-'} | ${s.latencyMs.p95 ?? '-'} (${s.latencyMs.n}) | ${s.usage.paid ? s.usage.requests : '-'} | ${s.usage.paid ? s.usage.retries : '-'} | ${pagesText(s.usage)} |`),
    '',
    ...Object.entries(summary.engines).filter(([, s]) => s.usage.paid).map(([e, s]) => `Managed usage (${e}): ${usageLine(s.usage)}.`),
    paidRun && summary.managedUsage ? `Managed usage (whole run, model ${summary.model}): ${usageLine(summary.managedUsage)}. Application estimate, not a bill: compare with the Mistral console.` : 'No paid engine was run.',
    ...Object.entries(summary.engines).filter(([, s]) => s.diagnostics).flatMap(([e, s]) => {
      const d = s.diagnostics;
      return [
        `Routes (${e}): ${tallyText(s.routes)}; final fields from Mistral alone: ${s.managedOnly}/${s.documents}; conflicts: ${s.conflicts}.`,
        `Stages (${e}): Mistral attempted ${d.managedAttempted}, cached ${d.managedCached}, answered ${d.managedResponded}, validated ${d.managedValidated}; failures: ${tallyText(d.managedFailures)}. Mistral fields kept in the final result: ${tallyText(d.managedFieldsKept)}. Recovery attempted ${d.recoveryAttempted} (filled: ${tallyText(d.recoveryFilled)}); local fallback ${d.fallbackAttempted}. Complete ${d.complete}/${s.documents}; missing: ${tallyText(d.missing)}; reasons: ${tallyText(d.reasons)}; currency: ${tallyText(d.currency)}.`,
        `What the Worker would do (${e}): ${tallyText(d.workerActions)}. submit_reference = the claim is created with this reference and still waits for independent receiving evidence and review; ask_reference = the customer types the reference. The benchmark never reconciles or approves anything.`,
      ];
    }),
    'The mistral row counts Mistral replies only: a failed request is an error there, never a local result.',
  ].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(`benchmark: ${e.message}`);
    process.exit(1);
  });
}

// 007D WO-007D-17: the standalone benchmark. Scoring rules, isolation from the Worker/D1/Telegram, the paid-run guards
// and an end-to-end run on a SYNTHETIC text PDF (native engine only: no OCR model, no network, no key).
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs
import { parsePrinted, score, summarize } from '../../scripts/receipt-benchmark.mjs';
// @ts-expect-error untyped .mjs
import { receiptImage, SYNTHETIC, textPdf } from '../../services/receipt-processor/fixtures.mjs';

const BENCH = 'scripts/receipt-benchmark.mjs';
const run = (...args: string[]) => spawnSync(process.execPath, [BENCH, ...args], { encoding: 'utf8', env: { ...process.env, MISTRAL_API_KEY: '' } });
/** 032B: the same child, started without blocking, so independent refusal checks run side by side instead of one after another. */
const runAsync = (args: string[], key = '') =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
    const c = spawn(process.execPath, [BENCH, ...args], { env: { ...process.env, MISTRAL_API_KEY: key } });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (b) => (stdout += b));
    c.stderr.on('data', (b) => (stderr += b));
    c.on('close', (status) => ok({ status, stdout, stderr }));
  });

describe('benchmark scoring', () => {
  it('printed dates in the receipt formats seen so far -> ISO date and 24 h time', () => {
    expect(parsePrinted('Dec 5, 2026, 9:41 PM')).toEqual({ date: '2026-12-05', time: '21:41' });
    expect(parsePrinted('21-11-2026 12:30:45')).toEqual({ date: '2026-11-21', time: '12:30' });
    expect(parsePrinted('2026/11/21 08:05:00')).toEqual({ date: '2026-11-21', time: '08:05' });
    expect(parsePrinted('5 Dec 2026')).toEqual({ date: '2026-12-05' });
    expect(parsePrinted('12:00 AM')).toEqual({ time: '00:00' });
    expect(parsePrinted(undefined)).toEqual({});
  });

  it('a flagged wrong reference is ambiguous, not confidently incorrect; an unflagged wrong one is', () => {
    const exp = { reference: 'FT26SYN1001A', amountMinor: 300000, provider: 'cbe', receiverSuffix: '5678' };
    const flagged = score({ reference: 'FT26SYN1O01A', uncertain: true, amountMinor: 300000, provider: 'cbe', receiverSuffix: '5678' }, exp);
    expect(flagged).toMatchObject({ reference: 'wrong', referenceConfident: 'no', confidentlyIncorrect: 0, ambiguousCritical: 1 });
    const silent = score({ reference: 'FT26SYN1O01A', amountMinor: 330000, provider: 'cbe' }, exp);
    expect(silent).toMatchObject({ confidentlyIncorrect: 2, missingCritical: 1, receiver: 'missing' });
    expect(score({}, { reference: null }).reference).toBe('not_in_truth');
    // 007E: a field the document shows but the engine did not return is MISSING, not unscorable (currency from a local engine).
    expect(score({ reference: 'A1B2C3' }, { reference: 'A1B2C3', currency: 'ETB' }).currency).toBe('missing');
    expect(score({}, { reference: 'A1B2C3' }).referenceConfident).toBe('missing');
  });

  it('summaries count per engine and per unique transaction; small samples say their p95 is not stable', () => {
    const s = summarize([
      { engine: 'x', transaction: 'T1', ms: 10, score: score({ reference: 'A1B2C3' }, { reference: 'A1B2C3' }) },
      { engine: 'x', transaction: 'T1', ms: 30, score: score({}, { reference: 'A1B2C3' }) },
      { engine: 'x', transaction: 'T2', ms: 20, score: score({}, { reference: 'Z9Y8X7' }) },
    ]).x;
    expect(s).toMatchObject({ documents: 3, transactions: 2, transactionsWithConfidentReference: 1, reference: { correct: 1, of: 3, missing: 2, wrong: 0 }, latencyMs: { median: 20, p95: 30, n: 3 } });
    expect(s.latencyMs.note).toMatch(/not a stable percentile/);
  });
});

describe('benchmark isolation', () => {
  it('its import graph never reaches the Worker, D1, Telegram, Android or reconciliation code', () => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:from |import\()'(\.{1,2}\/[^']+)'/g)) walk(resolve(dirname(file), m[1]!));
    };
    walk(resolve(BENCH));
    const files = [...seen].map((f) => relative(process.cwd(), f).replace(/\\/g, '/')); // repo-relative (the folder name holds "enrollment")
    expect(files.some((f) => /apps\/worker|apps\/android|telegram|payments|enrollment/.test(f))).toBe(false);
    expect(files.filter((f) => f.includes('receipt-processor')).length).toBeGreaterThan(3);
    expect(readFileSync(BENCH, 'utf8')).not.toMatch(/D1Database|wrangler|\/telegram\/|\/claims|\/device\//);
  });
});

describe('benchmark command line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-'));
  writeFileSync(join(dir, 'a.pdf'), textPdf([['Commercial Bank of Ethiopia', 'Status: COMPLETED', 'VAT Registration Date: 01/01/2020', 'Payment Date & Time: Dec 5, 2026, 9:41 AM', 'Reference No. (VAT Invoice No): FT26SYN1001A', 'Transferred Amount: 3000.00 ETB', 'Receiver Account: 1****5678']]));
  writeFileSync(join(dir, 'truth.json'), JSON.stringify({ version: 1, documents: [{ file: 'a.pdf', transaction: 'T1', kind: 'cbe_pdf', expected: { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 300000, currency: 'ETB', receiverSuffix: '5678', date: '2026-12-05', time: '09:41', status: 'completed' } }] }));

  it('runs the native engine end to end and writes a values-free summary', () => {
    const out = join(dir, 'out');
    const r = run('--dir', dir, '--truth', join(dir, 'truth.json'), '--engines', 'native', '--out', out);
    expect(r.status, r.stderr).toBe(0);
    const s = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
    expect(s.engines.native).toMatchObject({ documents: 1, reference: { correct: 1, of: 1 }, principal: { correct: 1, of: 1 }, date: { correct: 1, of: 1 }, time: { correct: 1, of: 1 }, provider: { correct: 1, of: 1 }, currency: { correct: 1, of: 1 }, confidentlyIncorrect: 0, usage: { paid: false, requests: 0 } }); // 007F: local engines report currency evidence
    const md = readFileSync(join(out, 'summary.md'), 'utf8');
    expect(md).not.toMatch(/FT26SYN1001A|a\.pdf|5678/);
    expect(readFileSync(join(out, 'results.private.json'), 'utf8')).toContain('FT26SYN1001A'); // the private file keeps values
  });

  it('paid engines: estimate first; refused without --allow-paid, without a key, or above the spend limit', async () => {
    // 032B: four independent refusal checks (no OCR work). They used to start four Node processes one after another inside the
    // 5 s test limit, which a loaded machine (browser tests running beside it) could exceed. Same checks, started together.
    const base = ['--dir', dir, '--truth', join(dir, 'truth.json'), '--engines', 'mistral'];
    const [est, noFlag, noKey, over] = await Promise.all([
      runAsync([...base, '--estimate-only', '--out', join(dir, 'o1')]),
      runAsync([...base, '--out', join(dir, 'o2')]),
      runAsync([...base, '--allow-paid', '--max-requests', '5', '--out', join(dir, 'o3')]),
      runAsync([...base, '--allow-paid', '--max-requests', '5', '--max-spend', '0.001', '--out', join(dir, 'o4')], 'x'),
    ]);
    expect(est.status).toBe(0);
    expect(est.stdout).toMatch(/up to 1 request\(s\), about 1 page\(s\), estimated \$0\.0050/);
    expect(noFlag.status).toBe(1);
    expect(noFlag.stderr).toMatch(/--allow-paid/);
    expect(noKey.stderr).toMatch(/MISTRAL_API_KEY is not set/);
    expect(over.stderr).toMatch(/above --max-spend/);
  });

  it('refuses an output folder inside the repository that git would track', () => {
    const r = run('--dir', dir, '--truth', join(dir, 'truth.json'), '--engines', 'native', '--out', 'docs/evidence/leak');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/private-qa/);
  });

  it('--init-truth writes a template with one entry per receipt and no guessed values', () => {
    const out = join(dir, 'tpl');
    expect(run('--dir', dir, '--init-truth', '--out', out).status).toBe(0);
    const t = JSON.parse(readFileSync(join(out, 'ground-truth.template.json'), 'utf8'));
    expect(t.documents).toEqual([{ file: 'a.pdf', transaction: 'T01', kind: '', expected: { provider: null, reference: null, amountMinor: null, currency: 'ETB', receiverSuffix: null, date: null, time: null, status: null } }]);
  });
});

// 007F WO-007F-02: the whole benchmark against a MOCKED Mistral (test-only fetch preload: no key, no network, no bill).
describe('benchmark usage accounting end to end (mocked provider)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-mock-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'bench-state-'));
  const exp = { provider: 'cbe', reference: 'FT26SYN0001A', amountMinor: 300000, currency: 'ETB', receiverSuffix: '9876', date: '2026-12-11', time: '10:15', status: 'completed' };
  const ready = (async () => {
    writeFileSync(join(dir, 'a.png'), Buffer.from(await receiptImage({ provider: 'cbe' })));
    writeFileSync(join(dir, 'b.pdf'), textPdf([SYNTHETIC.cbe.lines]));
    writeFileSync(join(dir, 'truth.json'), JSON.stringify({ version: 1, documents: [{ file: 'a.png', transaction: 'T1', kind: 'png', expected: exp }, { file: 'b.pdf', transaction: 'T1', kind: 'pdf', expected: exp }] }));
  })();
  const mocked = (mode: string, out: string, engines = 'mistral,routed') =>
    spawnSync(process.execPath, ['--import', './tests/fixtures/mock-mistral-fetch.mjs', BENCH, '--dir', dir, '--truth', join(dir, 'truth.json'), '--engines', engines, '--allow-paid', '--max-requests', '10', '--max-spend', '0.5', '--out', join(dir, out)], {
      encoding: 'utf8',
      env: { ...process.env, MISTRAL_API_KEY: 'test-key-not-real', MOCK_MISTRAL_MODE: mode, MANAGED_OCR_STATE_DIR: stateDir, MANAGED_OCR_ENVIRONMENT: 'staging' },
    });

  it('one-page PNG + one-page PDF: two requests and two measured pages per engine, four for the run, no undefined', async () => {
    await ready;
    const r = mocked('ok', 'ok');
    expect(r.status, r.stderr).toBe(0);
    const s = JSON.parse(readFileSync(join(dir, 'ok', 'summary.json'), 'utf8'));
    for (const e of ['mistral', 'routed']) expect(s.engines[e].usage).toMatchObject({ paid: true, requests: 2, accepted: 2, rejected: 0, unresolved: 0, pages: { measured: 2, estimated: 0 }, estimatedUsd: 0.01, retries: 0 });
    expect(s.managedUsage).toMatchObject({ requests: 4, accepted: 4, pages: { measured: 4, estimated: 0 } });
    expect(s.engines.routed).toMatchObject({ currency: { correct: 2, of: 2 }, routes: { managed: 2 }, managedOnly: 2, diagnostics: { managedValidated: 2, workerActions: { submit_reference: 2 } } });
    const md = readFileSync(join(dir, 'ok', 'summary.md'), 'utf8');
    expect(md).not.toMatch(/undefined|NaN/);
    expect(md).toMatch(/whole run, model mistral-ocr-4-1\): 4 request\(s\) sent \(4 answered/);
    expect(readdirSync(stateDir)).toEqual([]); // the benchmark never opens the processor's durable ledger
  }, 60_000);

  it('rejected authentication: one refused request, no document reported as read by Mistral, local results stay local', async () => {
    await ready;
    const r = mocked('auth', 'auth');
    expect(r.status, r.stderr).toBe(0);
    const s = JSON.parse(readFileSync(join(dir, 'auth', 'summary.json'), 'utf8'));
    expect(s.engines.mistral).toMatchObject({ errors: 2, reference: { correct: 0, missing: 2 }, usage: { requests: 1, accepted: 0, rejected: 1, pages: { measured: 0, estimated: 0 } } });
    expect(s.engines.routed).toMatchObject({ managedOnly: 0, usage: { requests: 0 }, diagnostics: { managedValidated: 0, fallbackAttempted: 2 } });
    expect(readFileSync(join(dir, 'auth', 'summary.md'), 'utf8')).not.toMatch(/undefined|NaN/);
  }, 60_000);

  it('no page count from Mistral: pages shown as estimated, never as a measured zero', async () => {
    await ready;
    expect(mocked('nopages', 'np', 'mistral').status).toBe(0);
    const s = JSON.parse(readFileSync(join(dir, 'np', 'summary.json'), 'utf8'));
    // MC-037: 1 (PNG) + 1 (the PDF's own page count; it was the 3-page cap before Mistral was asked only for pages that exist)
    expect(s.engines.mistral.usage.pages).toEqual({ measured: 0, estimated: 2 });
    expect(readFileSync(join(dir, 'np', 'summary.md'), 'utf8')).toMatch(/\| 2 \(2 estimated\) \|/);
  }, 60_000);
});


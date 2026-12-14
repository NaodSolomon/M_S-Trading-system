// MC-AUDIT-001 diagnostic (audit only). Bounded capacity measurement with the PRODUCTION isolated reader
// (services/receipt-processor/isolated.mjs: one child process per slot, as the processor runs it).
//   node docs/audits/MC-AUDIT-001/diagnostics/capacity.mjs --dir <folder> [--slots 1|2] [--ext png,pdf] [--repeat 1] [--out file.json]
// Reports cold start, per-file wall time, CPU time and peak memory of each reader child. No fields are printed.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, freemem } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '../../../..');
const { createIsolatedReader } = await import(pathToFileURL(join(ROOT, 'services/receipt-processor/isolated.mjs')).href);
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const DIR = resolve(arg('--dir', '.'));
const SLOTS = Number(arg('--slots', 1));
const EXT = arg('--ext', 'png,jpg,pdf').split(',').map((e) => '.' + e);
const REPEAT = Number(arg('--repeat', 1));
const OUT = arg('--out', null);

const names = readdirSync(DIR).filter((f) => EXT.includes(extname(f).toLowerCase())).sort();
const files = Array.from({ length: REPEAT }, () => names).flat().map((f) => ({ f, bytes: new Uint8Array(readFileSync(join(DIR, f))) }));
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];

// Cold start: a fresh child, first file (process start + library import + OCR model load + the read itself).
const cold = createIsolatedReader({});
let t = performance.now();
const first = await cold.read(files[0].bytes);
const coldMs = Math.round(performance.now() - t);
t = performance.now();
await cold.read(files[0].bytes);
const warmSameMs = Math.round(performance.now() - t);
await cold.close();

const readers = Array.from({ length: SLOTS }, () => createIsolatedReader({}));
const queue = [...files];
const per = [];
const started = performance.now();
await Promise.all(
  readers.map(async (r, slot) => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const t0 = performance.now();
      const res = await r.read(job.bytes);
      per.push({ slot, file: job.f.slice(0, 8), type: extname(job.f).slice(1), ms: Math.round(performance.now() - t0), waitedMs: Math.round(t0 - started), ok: res.ok, fields: res.ok ? Object.keys(res.fields).length : 0, error: res.ok ? undefined : res.error });
    }
  }),
);
const wallMs = Math.round(performance.now() - started);
const usage = readers.map((r) => r.usage());
for (const r of readers) await r.close();
const msAll = per.map((p) => p.ms);
const cpuMs = usage.reduce((s, u) => s + (u?.cpuMs ?? 0), 0);
const report = {
  host: { cpus: cpus().length, cpuModel: cpus()[0]?.model, totalMemMb: Math.round(totalmem() / 1048576), freeMemMbAtEnd: Math.round(freemem() / 1048576), node: process.version, platform: process.platform },
  dir: DIR.split(/[\\/]/).slice(-2).join('/'), slots: SLOTS, files: files.length,
  coldStartFirstReadMs: coldMs, sameFileWarmMs: warmSameMs, firstOk: first.ok,
  wallMs, throughputPerMinute: Number(((files.length / wallMs) * 60000).toFixed(1)),
  perFileMs: { median: pct(msAll, 0.5), p95: pct(msAll, 0.95), max: Math.max(...msAll), min: Math.min(...msAll) },
  cpuMsAllChildren: cpuMs, cpuCoresBusyAverage: Number((cpuMs / wallMs).toFixed(2)),
  childPeakRssMb: usage.map((u) => (u ? Math.round(u.maxRssKb / 1024) : null)),
  per,
};
console.log(JSON.stringify({ ...report, per: undefined }, null, 1));
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 1));

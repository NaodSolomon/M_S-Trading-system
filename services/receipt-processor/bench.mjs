// Receipt processor benchmark (WO-078) on generated SYNTHETIC fixtures. Sequential, one reader, like the server.
//   node services/receipt-processor/bench.mjs [--runs 5] [--json out.json]
// Reports wall times (median / max), CPU time, peak RSS. Synthetic layouts only: real receipts may be slower.
import { writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { receiptImage, receiptPdf } from './fixtures.mjs';
import { createReader } from './reader.mjs';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const RUNS = Number(arg('--runs', 5));
let peak = process.memoryUsage().rss;
const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20);
const mb = (b) => Math.round(b / 1048576);
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

const fixtures = {
  'image PNG (CBE, with QR)': await receiptImage({ provider: 'cbe' }),
  'image JPEG (telebirr)': await receiptImage({ provider: 'telebirr', format: 'jpeg' }),
  'compressed photo (45%)': await receiptImage({ provider: 'telebirr', format: 'jpeg', scale: 0.45 }),
  'rotated photo (90°)': await receiptImage({ provider: 'cbe', rotate: 90 }),
  'PDF text layer + QR': await receiptPdf({ provider: 'cbe' }),
  'PDF scanned (OCR)': await receiptPdf({ provider: 'telebirr', mode: 'scanned' }),
  'PDF encrypted (refused)': await receiptPdf({ mode: 'encrypted' }),
};

const rssBefore = process.memoryUsage().rss;
let t = Date.now();
const reader = await createReader();
await reader.read(fixtures['image JPEG (telebirr)']); // first job loads the OCR model
const startupMs = Date.now() - t;

const rows = [];
for (const [name, bytes] of Object.entries(fixtures)) {
  const wall = [];
  const cpu = [];
  let last;
  for (let i = 0; i < RUNS; i++) {
    const c0 = process.cpuUsage();
    t = Date.now();
    last = await reader.read(bytes);
    wall.push(Date.now() - t);
    const c = process.cpuUsage(c0);
    cpu.push(Math.round((c.user + c.system) / 1000));
  }
  rows.push({ name, kb: Math.round(bytes.length / 1024), medianMs: median(wall), maxMs: Math.max(...wall), cpuMedianMs: median(cpu), outcome: last.ok ? `ok (${Object.keys(last.fields).length} fields)` : last.error, timings: last.timingsMs ?? null });
}

// Five receipts arriving together: the server queues them and reads one at a time.
t = Date.now();
for (const b of Object.values(fixtures).slice(0, 5)) await reader.read(b);
const burst5Ms = Date.now() - t;

// Restart: a fresh reader (model reload) after the old one is closed.
await reader.close();
t = Date.now();
const again = await createReader();
await again.read(fixtures['image JPEG (telebirr)']);
const restartMs = Date.now() - t;
await again.close();

// Timeout path: a 1 ms limit always times out; the worker is replaced and the next read still works.
const slow = await createReader({ jobMs: 1 });
t = Date.now();
const timeout = await slow.read(fixtures['image PNG (CBE, with QR)']);
const timeoutMs = Date.now() - t;
await slow.close();

clearInterval(sampler);
const out = {
  when: new Date().toISOString(),
  machine: { cpus: cpus().length, cpuModel: cpus()[0]?.model, totalRamMb: mb(totalmem()), node: process.version },
  runs: RUNS,
  startupMs,
  restartMs,
  burst5Ms,
  timeout: { result: timeout, ms: timeoutMs },
  rssBeforeMb: mb(rssBefore),
  peakRssMb: mb(peak),
  rows,
};
console.table(rows.map(({ timings: _t, ...r }) => r));
console.log(JSON.stringify({ ...out, rows: undefined }, null, 2));
const json = arg('--json');
if (json) writeFileSync(json, JSON.stringify(out, null, 2));

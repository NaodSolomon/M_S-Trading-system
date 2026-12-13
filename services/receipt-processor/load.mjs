// Receipt processor load test (WO-087) on generated SYNTHETIC fixtures, through the same isolated reader the
// server uses. Jobs are read one at a time, like the server (it leases one job, reads it, posts, leases the next).
//   node services/receipt-processor/load.mjs [--json out.json] [--heap 384]
// Stages grow step by step; malformed and oversized stages run last. Latency for "simultaneous" and "queued"
// stages counts from submission (all at once) to the result, so it includes queue waiting.
// Synthetic layouts only: real receipts may be slower. Numbers are for this machine, not a capacity guarantee.
import { writeFileSync } from 'node:fs';
import { cpus, totalmem, freemem } from 'node:os';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SYNTHETIC, receiptImage, receiptPdf } from './fixtures.mjs';
import { createIsolatedReader } from './isolated.mjs';
import { LIMITS } from './limits.mjs';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const HEAP = Number(arg('--heap', 384));
const QUEUE_TIMEOUT_S = 180; // the Worker fails a job nobody leased within 3 minutes (apps/worker/src/receipts)
const mb = (b) => Math.round(b / 1048576);
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
const r1 = (n) => Math.round(n);

// ---- fixtures ---------------------------------------------------------------------------------------------
const base = {
  'PNG CBE + QR': { bytes: await receiptImage({ provider: 'cbe' }), expect: 'cbe' },
  'JPEG telebirr': { bytes: await receiptImage({ provider: 'telebirr', format: 'jpeg' }), expect: 'telebirr' },
  'compressed photo 45%': { bytes: await receiptImage({ provider: 'telebirr', format: 'jpeg', scale: 0.45 }), expect: 'telebirr' },
  'PDF text + QR': { bytes: await receiptPdf({ provider: 'cbe' }), expect: 'cbe' },
  'PDF scanned 1 page': { bytes: await receiptPdf({ provider: 'telebirr', mode: 'scanned' }), expect: 'telebirr' },
  'rotated photo 90°': { bytes: await receiptImage({ provider: 'cbe', rotate: 90 }), expect: 'cbe' },
};
const cycle = (names, n) => Array.from({ length: n }, (_, i) => ({ name: names[i % names.length], ...base[names[i % names.length]] }));
const FIVE = Object.keys(base).slice(0, 5);
const SIX = Object.keys(base);

/** The receipt drawn onto a large canvas; `noise` fills the background so PNG files approach the byte limit. */
async function big(w, h, format, noise = 0) {
  const src = await loadImage(Buffer.from(base['PNG CBE + QR'].bytes));
  const c = createCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  if (noise) {
    const img = g.getImageData(0, 0, w, Math.round(h * noise));
    const rnd = randomBytes(img.data.length);
    for (let i = 0; i < img.data.length; i += 4) img.data[i] = img.data[i + 1] = img.data[i + 2] = 200 + (rnd[i] % 56);
    g.putImageData(img, 0, 0);
  }
  const s = Math.min(w / src.width, (h * (1 - noise)) / src.height);
  g.drawImage(src, (w - src.width * s) / 2, h * noise, src.width * s, src.height * s);
  return format === 'png' ? c.encode('png') : c.encode('jpeg', 90);
}
/** A real PNG whose header claims a size past the limits (checked before any decode). */
function hugeHeader() {
  const b = Buffer.from(base['PNG CBE + QR'].bytes);
  b.writeUInt32BE(20_000, 16);
  b.writeUInt32BE(20_000, 20);
  return new Uint8Array(b);
}

let maxBytesPng = await big(1700, 2300, 'png', 0.55);
for (let tries = 0; maxBytesPng.length > LIMITS.maxBytes && tries < 5; tries++) maxBytesPng = await big(1600 - tries * 100, 2200, 'png', 0.5);
const large = [
  { name: 'high-res PNG (scale 3)', bytes: await receiptImage({ provider: 'cbe', scale: 3 }), expect: 'cbe' },
  { name: 'max-pixel JPEG (~24.8 MP)', bytes: await big(4280, 5800, 'jpeg'), expect: 'cbe' },
  { name: 'large noisy PNG (about 3 MB)', bytes: maxBytesPng, expect: 'cbe' },
  { name: 'PDF scanned 3 pages', bytes: await receiptPdf({ provider: 'telebirr', mode: 'scanned', pages: 3 }), expect: 'telebirr' },
  { name: 'PDF scanned 10 pages (3 read)', bytes: await receiptPdf({ provider: 'telebirr', mode: 'scanned', pages: 10 }), expect: 'telebirr' },
  { name: 'JPEG over the pixel limit (~39.6 MP)', bytes: await big(5400, 7330, 'jpeg'), expect: null },
];
const refused = [
  { name: 'PDF 11 pages', bytes: await receiptPdf({ mode: 'pages', pages: 11 }), expect: null },
  { name: 'file over 10 MB', bytes: new Uint8Array(LIMITS.maxBytes + 1).fill(7), expect: null },
  { name: 'PNG header 20000×20000', bytes: hugeHeader(), expect: null },
  { name: 'encrypted PDF', bytes: await receiptPdf({ mode: 'encrypted' }), expect: null },
];
const junkPdf = () => new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(200_000)]));
const truncPng = () => base['PNG CBE + QR'].bytes.slice(0, 5000);
const malformed = [
  ...Array.from({ length: 15 }, () => ({ name: 'random bytes after %PDF', bytes: junkPdf(), expect: null })),
  ...Array.from({ length: 5 }, () => ({ name: 'truncated PNG', bytes: truncPng(), expect: null })),
  ...(await Promise.all([1, 2, 3].map(async () => ({ name: 'PDF bomb (128 MB content)', bytes: await receiptPdf({ mode: 'bomb', mb: 128 }), expect: null })))),
  { name: 'valid PNG after the bad files', ...base['PNG CBE + QR'] },
];

// ---- measurement ------------------------------------------------------------------------------------------
const events = [];
const reader = createIsolatedReader({ heapMb: HEAP, onEvent: (e) => events.push(e) });
let parentPeak = process.memoryUsage().rss;
const sampler = setInterval(() => (parentPeak = Math.max(parentPeak, process.memoryUsage().rss)), 25);
let childPeakKb = 0;
let childCpuMs = 0;
let last = { pid: null, cpuMs: 0 };
const children = new Set();
function sampleChild() {
  const u = reader.usage();
  if (!u) return;
  children.add(u.pid);
  childPeakKb = Math.max(childPeakKb, u.maxRssKb);
  childCpuMs += u.pid === last.pid ? u.cpuMs - last.cpuMs : u.cpuMs;
  last = u;
}
function correct(r, expect) {
  if (!expect) return !r.ok;
  const s = SYNTHETIC[expect];
  return r.ok && r.fields.reference === s.reference && r.fields.amountMinor === s.amountMinor;
}

async function stage(name, files, mode) {
  childPeakKb = 0;
  childCpuMs = 0;
  parentPeak = process.memoryUsage().rss;
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const lat = [];
  const service = [];
  const outcomes = {};
  let right = 0;
  const wrong = [];
  for (const f of files) {
    const s = performance.now();
    const r = await reader.read(f.bytes);
    const e = performance.now();
    sampleChild();
    service.push(e - s);
    lat.push(mode === 'consecutive' ? e - s : e - t0);
    const key = r.ok ? (r.fields.uncertain ? 'ok (reference flagged for checking)' : 'ok') : r.error;
    outcomes[key] = (outcomes[key] ?? 0) + 1;
    if (correct(r, f.expect)) right++;
    else wrong.push({ file: f.name, got: r.ok ? { reference: r.fields.reference, amountMinor: r.fields.amountMinor, flagged: !!r.fields.uncertain } : r.error });
  }
  const wallMs = performance.now() - t0;
  const pc = process.cpuUsage(cpu0);
  const row = {
    stage: name,
    mode,
    jobs: files.length,
    wallS: +(wallMs / 1000).toFixed(1),
    medianMs: r1(pct(lat, 50)),
    p95Ms: files.length >= 20 ? r1(pct(lat, 95)) : null,
    maxMs: r1(Math.max(...lat)),
    serviceMedianMs: r1(pct(service, 50)),
    serviceMaxMs: r1(Math.max(...service)),
    expectedResults: `${right}/${files.length}`,
    outcomes,
    overQueueTimeout: mode === 'consecutive' ? 0 : lat.filter((x) => x > QUEUE_TIMEOUT_S * 1000).length,
    childPeakRssMb: Math.round(childPeakKb / 1024),
    parentPeakRssMb: mb(parentPeak),
    cpuPercentOfOneCore: Math.round(((childCpuMs + (pc.user + pc.system) / 1000) / wallMs) * 100),
    wrong: wrong.slice(0, 5),
  };
  console.log(`${name}: ${row.expectedResults} as expected, median ${row.medianMs} ms, max ${row.maxMs} ms, child peak ${row.childPeakRssMb} MB`);
  return row;
}

const t = performance.now();
await reader.read(base['JPEG telebirr'].bytes); // first job starts the child and loads the OCR model
const startupMs = r1(performance.now() - t);
sampleChild();

const rows = [];
rows.push(await stage('10 consecutive', cycle(FIVE, 10), 'consecutive'));
rows.push(await stage('25 simultaneous', cycle(FIVE, 25), 'simultaneous'));
rows.push(await stage('50 queued (with rotated photos)', cycle(SIX, 50), 'queued'));
rows.push(await stage('large files (last one over the pixel limit)', large, 'consecutive'));
rows.push(await stage('refused inputs', refused, 'consecutive'));
rows.push(await stage('repeated malformed + bombs, then a valid file', malformed, 'consecutive'));

// Restart: the processor is stopped and started again (fresh child, model reload).
await reader.close();
const t2 = performance.now();
const after = await reader.read(base['PNG CBE + QR'].bytes);
const restartMs = r1(performance.now() - t2);
await reader.close();
clearInterval(sampler);

const out = {
  when: new Date().toISOString(),
  machine: { cpus: cpus().length, cpuModel: cpus()[0]?.model?.trim(), totalRamMb: mb(totalmem()), freeRamMbAtEnd: mb(freemem()), node: process.version, platform: process.platform },
  heapCapMb: HEAP,
  limits: LIMITS,
  fileSizesKb: Object.fromEntries([...Object.entries(base).map(([k, v]) => [k, v.bytes.length]), ...large.map((f) => [f.name, f.bytes.length])].map(([k, v]) => [k, Math.round(v / 1024)])),
  startupMs,
  restart: { ms: restartMs, ok: correct(after, 'cbe') },
  readerChildrenUsed: children.size,
  events,
  rows,
};
console.table(rows.map(({ wrong: _w, outcomes: _o, ...r }) => r));
const json = arg('--json');
if (json) writeFileSync(json, JSON.stringify(out, null, 2));

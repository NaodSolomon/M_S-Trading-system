// Runs INSIDE the receipt-processor container: the production reader on mounted SYNTHETIC stress receipts.
// node /bench/run.mjs <engine> <parallel> ; prints one JSON line per file and a summary.
import { readdirSync, readFileSync } from 'node:fs';
import { createReader } from '/app/services/receipt-processor/reader.mjs';
const [engine = 'hybrid', parallel = '1'] = process.argv.slice(2);
const files = readdirSync('/bench/fx').sort().map((f) => ({ f, bytes: new Uint8Array(readFileSync('/bench/fx/' + f)) }));
const t0 = Date.now();
const readers = await Promise.all(Array.from({ length: Number(parallel) }, () => createReader({ engine })));
const coldMs = Date.now() - t0;
const ms = [];
let next = 0, refs = 0;
await Promise.all(readers.map(async (r) => {
  while (next < files.length) {
    const { f, bytes } = files[next++];
    const a = Date.now();
    const res = await r.read(bytes);
    ms.push(Date.now() - a);
    if (res.ok && res.fields.reference && !res.fields.uncertain) refs++;
    console.log(JSON.stringify({ f, ms: Date.now() - a, ok: res.ok, auto: !!(res.ok && res.fields.reference && !res.fields.uncertain) }));
  }
}));
const wall = Date.now() - t0;
for (const r of readers) await r.close();
ms.sort((a, b) => a - b);
console.log(JSON.stringify({ summary: true, engine, parallel: Number(parallel), files: files.length, coldMs, wallMs: wall, medianMs: ms[ms.length >> 1], p95Ms: ms[Math.min(ms.length - 1, Math.floor(0.95 * ms.length))], maxMs: ms.at(-1), automaticReferences: refs, receiptsPerMinute: +(files.length / (wall / 60000)).toFixed(1) }));

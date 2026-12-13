// Reads one receipt file locally and prints the permitted fields (owner checks with private evidence).
//   node services/receipt-processor/cli.mjs <file> [--show]
// Without --show the reference is masked, so terminal history and screenshots do not carry it.
import { readFileSync } from 'node:fs';
import { createReader } from './reader.mjs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node services/receipt-processor/cli.mjs <image-or-pdf> [--show]');
  process.exit(2);
}
const show = process.argv.includes('--show');
const reader = await createReader();
const r = await reader.read(readFileSync(file));
await reader.close();
if (r.ok && !show) for (const k of ['reference', 'qrReference']) if (r.fields[k]) r.fields[k] = '*'.repeat(r.fields[k].length - 4) + r.fields[k].slice(-4);
console.log(JSON.stringify(r, null, 2));

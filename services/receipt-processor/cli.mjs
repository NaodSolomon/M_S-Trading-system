// Local receipt tools (no network).
//   node services/receipt-processor/cli.mjs <file> [--show]       read one receipt, print the permitted fields
//   node services/receipt-processor/cli.mjs --write-fixtures <dir> write SYNTHETIC test receipts for live bot tests
// Without --show the reference is masked, so terminal history and screenshots do not carry it.
// Fixtures carry a "SYNTHETIC TEST FIXTURE - NOT A RECEIPT" banner; keep them out of the repository.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (process.argv[2] === '--write-fixtures') {
  const dir = process.argv[3];
  if (!dir) throw new Error('usage: --write-fixtures <dir>');
  const { receiptImage, receiptPdf } = await import('./fixtures.mjs');
  mkdirSync(dir, { recursive: true });
  const files = {
    'synthetic-cbe-3000.png': await receiptImage({ provider: 'cbe' }),
    'synthetic-telebirr-3300.jpg': await receiptImage({ provider: 'telebirr', format: 'jpeg' }),
    'synthetic-cbe-3000.pdf': await receiptPdf({ provider: 'cbe' }),
    'synthetic-telebirr-3300-scanned.pdf': await receiptPdf({ provider: 'telebirr', mode: 'scanned' }),
    'synthetic-cbe-qr-mismatch.png': await receiptImage({ provider: 'cbe', qr: 'FT26OTHER999' }),
    'synthetic-protected.pdf': await receiptPdf({ mode: 'encrypted' }),
  };
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
  console.log(`wrote ${Object.keys(files).length} synthetic files to ${dir}`);
  process.exit(0);
}

const file = process.argv[2];
if (!file) {
  console.error('usage: node services/receipt-processor/cli.mjs <image-or-pdf> [--show] | --write-fixtures <dir>');
  process.exit(2);
}
const { createReader } = await import('./reader.mjs');
const show = process.argv.includes('--show');
const reader = await createReader();
const r = await reader.read(readFileSync(file));
await reader.close();
if (r.ok && !show) for (const k of ['reference', 'qrReference']) if (r.fields[k]) r.fields[k] = '*'.repeat(r.fields[k].length - 4) + r.fields[k].slice(-4);
console.log(JSON.stringify(r, null, 2));

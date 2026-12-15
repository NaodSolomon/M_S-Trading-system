// Writes a clearly FICTIONAL receipt specimen (PNG screen + text PDF) and its ground-truth manifest, for the managed-OCR
// smoke test (007D WO-007D-24). Every value is invented; the files carry "SYNTHETIC TEST - NOT PROOF OF PAYMENT" and a
// fictional app name, and name no real bank, wallet, person or account.
//   node scripts/fictional-receipt.mjs <empty folder>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { profileImage, QA_LABEL, textPdf } from '../services/receipt-processor/fixtures.mjs';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/fictional-receipt.mjs <folder>');
mkdirSync(dir, { recursive: true });
const rows = [['Transaction No.', 'QAFX7D2601'], ['Payment date', '15-12-2026 10:30:00'], ['Settled Amount', '3,000.00 ETB'], ['Service fee', '1.00 ETB'], ['Total Paid Amount', '3,001.00 ETB'], ['Status', 'Completed']];
writeFileSync(join(dir, 'fictional-screen.png'), await profileImage({ profile: 'B', headline: 'Payment details', rows }));
writeFileSync(join(dir, 'fictional-invoice.pdf'), textPdf([['QA Wallet (fictional)', QA_LABEL, 'Payment details', ...rows.map(([l, v]) => `${l}: ${v}`), 'Fictional QA document. Values are test data only.']]));
const expected = { provider: null, reference: 'QAFX7D2601', amountMinor: 300000, currency: 'ETB', receiverSuffix: null, date: '2026-12-15', time: '10:30', status: 'completed' };
writeFileSync(join(dir, 'truth.json'), JSON.stringify({ version: 1, documents: [{ file: 'fictional-screen.png', transaction: 'F1', kind: 'fictional_screen', expected }, { file: 'fictional-invoice.pdf', transaction: 'F1', kind: 'fictional_pdf', expected }] }, null, 2));
console.log(`fictional specimen written to ${dir} (fictional-screen.png, fictional-invoice.pdf, truth.json)`);

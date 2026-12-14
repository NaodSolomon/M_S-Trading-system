// MC-INTEGRATION-007C stress set S (WO-184 / WO-192). SYNTHETIC, generated at run time, never committed. It covers the
// conditions the package lists (Telegram-compressed and low-resolution uploads, dark mode, sentence-style SMS with a
// wrapped reference, scanned PDF, rotation, references containing O/I/L) with the project's existing synthetic
// reference conventions (FT26SYN..., TBSYN...). These are NOT CBE or telebirr templates and say nothing about genuine
// receipt accuracy; they only make before/after comparisons of the reader possible.
import { imagePdf, messageImage, profileImage, transformCanvas } from '../../services/receipt-processor/fixtures.mjs';
import { recorder } from '../../services/receipt-processor/fixtures.mjs';

const app = (provider, ref, amount, { status = 'Completed', fee = '1.20', total } = {}) => [
  ['Provider', provider === 'cbe' ? 'CBE' : 'telebirr'],
  ['Status', status],
  [provider === 'cbe' ? 'Reference No' : 'Transaction Number', ref],
  ['Transferred Amount', `${amount} ETB`],
  ['Service Charge', `${fee} ETB`],
  ...(total ? [['Total Amount Debited', `${total} ETB`]] : []),
];
const sms = (provider, ref, amount) => [
  `Dear Customer, you have transferred ETB ${amount} to QA-MERCHANT on 12/12/2026 at 14:00.`,
  `Your ${provider === 'cbe' ? 'CBE' : 'telebirr'} transaction reference is ${ref} and the status is Completed.`,
  'A service charge of ETB 1.20 was applied. Thank you.',
];
const minor = (s) => Math.round(Number(s.replace(/,/g, '')) * 100);

/** [id, make(), expected fields] */
const SPEC = [
  ['S01-app', () => profileImage({ profile: 'A', rows: app('cbe', 'FT26SYN5001A', '3,300.00', { total: '3,301.20' }), headline: '3,300.00 ETB' }), { provider: 'cbe', reference: 'FT26SYN5001A', amountMinor: 330000, status: 'completed' }],
  ['S02-tg1280', async () => transformCanvas(await profileImage({ profile: 'B', rows: app('telebirr', 'TBSYN5002', '3,000.00'), raw: true }), { width: 1280, format: 'jpeg', quality: 80 }), { provider: 'telebirr', reference: 'TBSYN5002', amountMinor: 300000, status: 'completed' }],
  ['S03-tg720', async () => transformCanvas(await profileImage({ profile: 'A', rows: app('cbe', 'FT26SYN5003B', '3,000.00'), raw: true }), { width: 720, format: 'jpeg', quality: 60 }), { provider: 'cbe', reference: 'FT26SYN5003B', amountMinor: 300000, status: 'completed' }],
  ['S04-low480', async () => transformCanvas(await profileImage({ profile: 'B', rows: app('telebirr', 'TBSYN5004', '3,300.00'), raw: true }), { width: 480, format: 'jpeg', quality: 45 }), { provider: 'telebirr', reference: 'TBSYN5004', amountMinor: 330000, status: 'completed' }],
  ['S05-dark-app', () => profileImage({ profile: 'C', rows: app('cbe', 'FT26SYN5005C', '3,000.00', { total: '3,001.20' }) }), { provider: 'cbe', reference: 'FT26SYN5005C', amountMinor: 300000, status: 'completed' }],
  ['S06-sms-dark', () => messageImage({ dark: true, paragraphs: sms('cbe', 'FT26SYN5006D', '3,000.00') }), { provider: 'cbe', reference: 'FT26SYN5006D', amountMinor: 300000, status: 'completed' }],
  ['S07-sms-light', () => messageImage({ paragraphs: sms('telebirr', 'TBSYN5007', '3,300.00') }), { provider: 'telebirr', reference: 'TBSYN5007', amountMinor: 330000, status: 'completed' }],
  ['S08-sms-dark-small', async () => transformCanvas(await messageImage({ dark: true, fontPx: 30, paragraphs: sms('telebirr', 'TBSYN5008', '3,000.00'), raw: true }), { width: 720, format: 'jpeg', quality: 70 }), { provider: 'telebirr', reference: 'TBSYN5008', amountMinor: 300000, status: 'completed' }],
  ['S09-scan', async () => imagePdf(await transformCanvas(await profileImage({ profile: 'A', rows: app('cbe', 'FT26SYN5009E', '3,300.00'), raw: true }), { format: 'jpeg', quality: 75 })), { provider: 'cbe', reference: 'FT26SYN5009E', amountMinor: 330000, status: 'completed' }],
  ['S10-rot90', async () => transformCanvas(await profileImage({ profile: 'A', rows: app('cbe', 'FT26SYN5010F', '3,000.00'), raw: true }), { rotate: 90 }), { provider: 'cbe', reference: 'FT26SYN5010F', amountMinor: 300000, status: 'completed' }],
  ['S11-rot180', async () => transformCanvas(await profileImage({ profile: 'B', rows: app('telebirr', 'TBSYN5011', '3,300.00'), raw: true }), { rotate: 180 }), { provider: 'telebirr', reference: 'TBSYN5011', amountMinor: 330000, status: 'completed' }],
  ['S12-rot270', async () => transformCanvas(await messageImage({ paragraphs: sms('cbe', 'FT26SYN5012G', '3,000.00'), raw: true }), { rotate: 270 }), { provider: 'cbe', reference: 'FT26SYN5012G', amountMinor: 300000, status: 'completed' }],
  // References with letters OCR confuses with digits (I/L/O). A reader that cannot tell them apart must flag, not guess.
  ['S13-ref-L', () => profileImage({ profile: 'B', rows: app('telebirr', 'TBSYNL5013', '3,000.00') }), { provider: 'telebirr', reference: 'TBSYNL5013', amountMinor: 300000, status: 'completed' }],
  ['S14-ref-I', () => profileImage({ profile: 'A', rows: app('cbe', 'FT26SYNI5014', '3,300.00') }), { provider: 'cbe', reference: 'FT26SYNI5014', amountMinor: 330000, status: 'completed' }],
  ['S15-ref-O', () => messageImage({ paragraphs: sms('telebirr', 'TBSYNOK5015', '3,000.00') }), { provider: 'telebirr', reference: 'TBSYNOK5015', amountMinor: 300000, status: 'completed' }],
  ['S16-ref-0', () => messageImage({ dark: true, paragraphs: sms('telebirr', 'TBSYN0K5016', '3,000.00') }), { provider: 'telebirr', reference: 'TBSYN0K5016', amountMinor: 300000, status: 'completed' }],
  ['S17-ref-mixed', async () => transformCanvas(await profileImage({ profile: 'A', rows: app('cbe', 'FT26SYNL1I7A', '3,000.00'), raw: true }), { width: 900, format: 'jpeg', quality: 70 }), { provider: 'cbe', reference: 'FT26SYNL1I7A', amountMinor: 300000, status: 'completed' }],
  // Status and amount traps
  ['S18-failed', () => messageImage({ paragraphs: [`Your telebirr payment of ETB 3,000.00 failed. Transaction number TBSYN5018. Status: Failed.`] }), { provider: 'telebirr', reference: 'TBSYN5018', amountMinor: 300000, status: 'failed' }],
  ['S19-total-only', () => profileImage({ profile: 'A', rows: [['Provider', 'CBE'], ['Status', 'Completed'], ['Reference No', 'FT26SYN5019H'], ['Total Amount Debited', '3,001.20 ETB']] }), { provider: 'cbe', reference: 'FT26SYN5019H', status: 'completed' }, ['amountMinor']],
  ['S20-balance', () => messageImage({ paragraphs: ['You have transferred ETB 3,300.00 with CBE. Reference FT26SYN5020J. Status Completed.', 'Your current balance is ETB 12,450.00.'] }), { provider: 'cbe', reference: 'FT26SYN5020J', amountMinor: 330000, status: 'completed' }],
];

export async function stressDocs() {
  const docs = [];
  for (const [id, make, exp, absent = []] of SPEC) {
    recorder.lines = [];
    const bytes = await make();
    const text = recorder.lines.join('\n');
    recorder.lines = null;
    docs.push({ dataset: 'S', id, bytes, text, qr: null, exp, parserExp: exp, absent, kind: bytes[0] === 0x25 ? 'pdf' : 'image' });
  }
  return docs;
}
export { minor };

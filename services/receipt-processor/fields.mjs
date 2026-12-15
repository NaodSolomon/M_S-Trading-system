// The permitted result fields (the Worker's strict receipt result schema), shared by the reader child and the parent
// process's managed-OCR route (007D). Light on purpose: no OCR, canvas or PDF libraries, so the parent can load it.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { FALLBACK_REASONS } = await import(pathToFileURL(require.resolve('@mc/domain')).href);

const RESULT_PATTERNS = {
  provider: /^(cbe|telebirr)$/,
  reference: /^[A-Z0-9]{6,32}$/,
  payerSuffix: /^\d{4}$/,
  receiverSuffix: /^\d{4}$/,
  status: /^[a-z]{3,12}$/,
  occurredAt: /^[\w ,:/.-]{6,40}$/,
  qrReference: /^[A-Z0-9]{6,32}$/,
  direction: /^(outgoing|incoming)$/,
};
const MINOR_FIELDS = ['amountMinor', 'feeMinor', 'totalMinor'];

/** Only the permitted fields, in the shapes the Worker accepts; anything else (names, balances, raw text) is dropped. */
export function permittedFields(d) {
  const out = {};
  for (const [k, re] of Object.entries(RESULT_PATTERNS)) if (typeof d[k] === 'string' && re.test(d[k])) out[k] = d[k];
  for (const k of MINOR_FIELDS) if (Number.isSafeInteger(d[k]) && d[k] > 0 && d[k] <= 100_000_000) out[k] = d[k];
  if (d.conflict) out.conflict = true;
  if (d.uncertain) out.uncertain = true;
  const reasons = [...new Set((d.reasons ?? []).filter((r) => FALLBACK_REASONS.includes(r)))];
  if (reasons.length) out.reasons = reasons;
  return out;
}

// ---- 007F MC-OCR-007: currency evidence, internal to the processor -------------------------------------------------
// The Worker's strict schema has no currency field (unchanged since 9471aa1), so currency never leaves the processor.
// It decides one thing here: a receipt amount is reported only when the document does not point to another currency.
// The receipt amount is review evidence (the admin sees "RECEIPT AMOUNT DIFFERS from the order price"), so a USD
// 3,000.00 must never arrive as 300000 and look like a matching 3,000 ETB. Absent currency is not turned into ETB.
export const CURRENCIES = ['ETB', 'foreign', 'conflict', 'unclear'];
const ETB_TEXT = /\bETB\b|\bBirr\b|ብር/i;
// Text evidence: ISO codes in capitals only (no "try", "sos" as words) and currency words. NOT symbols: on genuine
// telebirr receipts local OCR reads glyphs as "$9" / "9€" beside digits (007F check on the 11 genuine documents, classes
// only), which would wrongly withhold their amounts. A symbol counts only as the managed reader's printed currency.
const FOREIGN_CODE = /\b(?:USD|EUR|GBP|KES|AED|SAR|CNY|INR|JPY|CAD|AUD|CHF|SDG|DJF|ZAR)\b/;
const FOREIGN_WORD = /\b(?:dollars?|euros?|pounds? sterling)\b/i;
const foreignIn = (t) => FOREIGN_CODE.test(t) || FOREIGN_WORD.test(t);

/** Printed currency (managed annotation) -> 'ETB' | 'foreign' | 'unclear' | undefined (not printed). */
export function printedCurrency(printed) {
  const p = String(printed ?? '').replace(/[()[\].:\s]/g, '');
  if (!p) return undefined;
  if (/^(?:ETB|birr|br|ብር)$/i.test(p)) return 'ETB';
  return /^[A-Z]{3}$/i.test(p) || /^[$€£¥]$/.test(p) || /^(?:dollars?|euros?)$/i.test(p) ? 'foreign' : 'unclear';
}

/**
 * Document text (+ the currency the managed reader says is printed) -> 'ETB' | 'foreign' | 'conflict' | 'unclear' |
 * undefined. Two different currencies anywhere, or a printed value that disagrees with the text, is a conflict.
 */
export function currencyEvidence(text, printed) {
  const t = String(text ?? '').replace(/\$([^$\n]{0,80})\$/g, ' $1 '); // markdown maths ($...$), not dollars
  const seen = new Set();
  if (ETB_TEXT.test(t)) seen.add('ETB');
  if (foreignIn(t)) seen.add('foreign');
  const p = printedCurrency(printed);
  if (seen.size > 1) return 'conflict';
  if (p === 'unclear') return seen.has('foreign') ? 'foreign' : 'unclear';
  if (p && seen.size && !seen.has(p)) return 'conflict';
  return p ?? [...seen][0];
}

/** Two engines' currency evidence -> one; different evidence is a conflict, never a preference. */
export function mergeCurrency(a, b) {
  if (!a || a === b) return b ?? a;
  if (!b) return a;
  return 'conflict';
}

/**
 * Processor-internal fields: the permitted (Worker) fields plus `currency`. A currency other than ETB withholds every
 * amount (they are evidence only; the claim is always for the enrollment fee) and says why in the existing reasons.
 */
export function readerFields(d) {
  const currency = CURRENCIES.includes(d.currency) ? d.currency : undefined;
  if (!currency || currency === 'ETB') return { ...permittedFields(d), ...(currency ? { currency } : {}) };
  const reasons = (d.reasons ?? []).filter((r) => r !== 'amount_missing' && r !== 'amount_inconsistent');
  reasons.push(currency === 'foreign' ? 'amount_missing' : 'amount_conflict');
  return { ...permittedFields({ ...d, amountMinor: undefined, feeMinor: undefined, totalMinor: undefined, reasons }), currency };
}

/** The one shape the Worker accepts (receiptResult): internal fields and diagnostics never leave the processor. */
export function workerResult(r) {
  if (!r?.ok) return { ok: false, error: r?.error ?? 'internal' };
  return { ok: true, fields: permittedFields(r.fields ?? {}), ...(r.timingsMs ? { timingsMs: r.timingsMs } : {}) };
}

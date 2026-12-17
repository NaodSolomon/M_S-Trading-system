// MC-CBE-ENRICHMENT-008. Pure rules for enriching an independently received CBE merchant SMS with the official digital
// receipt its link points to: strict receipt-link recognition, deterministic receipt-text extraction, and cross-validation
// of the two. No I/O. Nothing here approves a payment: a 'corroborated' transaction is evidence a human or the existing
// allocation guard still has to act on.
// The receipt link's opaque token is a retrieval handle (third-party tools call it CBE's "receipt ID"): it is never a
// transaction reference. The FT rule is the provisional D02 one, unverified against genuine receipts.
import { addisDateOf, namesMatch, parsePrintedDate, type MerchantSms } from './merchant-sms.ts';
import { extractReceipt } from './receipt.ts';

export const CBE_RECEIPT_HOST = 'mbreciept.cbe.com.et'; // the provider's own spelling, as observed in genuine SMS
const RECEIPT_PATH = /^\/[A-Za-z0-9_-]{8,128}$/;
/** A CBE financial transaction reference on a receipt (provisional D02 rule): FT + 10 letters/digits, at least one digit. */
export const CBE_FT_REFERENCE = /^FT(?=[A-Z0-9]{0,9}\d)[A-Z0-9]{10}$/;
const FT_IN_TEXT = /\bFT(?=[A-Z0-9]{0,9}\d)[A-Z0-9]{10}\b/g;
const URLS = /https?:\/\/[^\s<>"']+/gi;

/** True only for https://mbreciept.cbe.com.et/<token>: default port, one path segment, no credentials, query or fragment. */
export function isCbeReceiptUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  // href equality refuses anything the URL parser had to rewrite (case, backslashes, dot segments, percent forms).
  return u.href === raw && u.protocol === 'https:' && u.hostname === CBE_RECEIPT_HOST && u.port === '' && !u.username && !u.password && !u.search && !u.hash && RECEIPT_PATH.test(u.pathname) && !/feedback/i.test(u.pathname);
}

/** The one official receipt link in a merchant SMS, or null (none, or two different ones). Feedback links are never returned. */
export function cbeReceiptUrl(body: string): string | null {
  const found = new Set<string>();
  for (const m of body.matchAll(URLS)) {
    if (/feedback\W*$/i.test(body.slice(Math.max(0, m.index - 24), m.index))) continue; // "for feedback: <link>"
    const url = m[0].replace(/[.,;:!?)\]]+$/, '');
    if (isCbeReceiptUrl(url)) found.add(url);
  }
  return found.size === 1 ? [...found][0]! : null;
}

export interface CbeReceiptFacts {
  provider?: 'cbe' | 'telebirr';
  /** The financial transaction reference (FT...). */
  reference?: string;
  /** An invoice/receipt number printed separately from the FT reference. Never used as the reference. */
  receiptId?: string;
  amountMinor?: number;
  currency?: string;
  /** Payment date/time as printed. */
  occurredAt?: string;
  payerName?: string;
  payerSuffix?: string;
  receiverSuffix?: string;
  recipientName?: string;
  status?: string;
  feeMinor?: number;
  vatMinor?: number;
  totalMinor?: number;
  /** Two different references on the receipt: none is chosen. */
  conflict?: boolean;
  /** An OCR-only reference that may be misread. */
  uncertain?: boolean;
}

const NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{1,79}$/u;
const PAYER_LABEL = /^(?:payer|sender)(?:'s)?(?:\s*(?:full\s*)?name)?\s*[:-]?\s*(.*)$/i;
const RECEIVER_LABEL = /^(?:receiver|beneficiary|recipient)(?:'s)?(?:\s*(?:full\s*)?name)?\s*[:-]?\s*(.*)$/i;
const RECEIPT_ID = /\b(?:receipt|invoice)\s*(?:no\b\.?|number|id)\s*[:#]?\s*([A-Za-z0-9]{6,40})\b/i;
const MONEY = /(?<![\d.,])((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?![\d%])/;

/** The one amount printed on lines with this label (and not the excluded words); two different ones: none. Zero: none. */
function labeledAmount(lines: string[], label: RegExp, not: RegExp): number | undefined {
  const values = new Set<number>();
  for (const l of lines) {
    const m = label.test(l) && !not.test(l) ? MONEY.exec(l.slice(l.search(label))) : null;
    if (m) values.add(Math.round(Number(m[1]!.replace(/,/g, '')) * 100));
  }
  const v = values.size === 1 ? [...values][0]! : 0;
  return v > 0 ? v : undefined;
}

function nameAfter(lines: string[], label: RegExp): string | undefined {
  for (const [i, line] of lines.entries()) {
    const m = label.exec(line);
    if (!m) continue;
    const value = (m[1] || lines[i + 1] || '').trim();
    if (NAME.test(value) && !/\d/.test(value) && !/\b(?:account|bank|name)\b/i.test(value)) return value;
  }
  return undefined;
}

/**
 * Deterministic extraction from the text of an official CBE receipt (an HTML page's text). Amount, total, status,
 * payment date and account suffixes come from the shared receipt extractor; fee and VAT from their own labels; the reference is only a CBE FT reference
 * found in the receipt text itself (links are removed first, so the URL token can never be read as one); names and a
 * separate receipt number come from their labels. A field that is missing or ambiguous stays undefined.
 */
export function extractCbeReceiptText(text: string): CbeReceiptFacts {
  const clean = text.replace(URLS, ' ');
  const r = extractReceipt(clean);
  const lines = clean.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const fts = new Set(clean.match(FT_IN_TEXT) ?? []);
  const reference = fts.size === 1 ? [...fts][0] : undefined;
  const receiptId = RECEIPT_ID.exec(clean)?.[1]?.toUpperCase();
  // Fee and VAT from their own labels: the shared extractor reads "VAT on Commission" as a second fee.
  const feeMinor = labeledAmount(lines, /service\s*charge|commission|\bfee\b/i, /\bvat\b|\btax\b|total|balance/i);
  const vatMinor = labeledAmount(lines, /\bvat\b/i, /invoice|reg(?:istration|\.)?\s*(?:no|date)|total|balance/i);
  const out: CbeReceiptFacts = {
    provider: r.provider,
    reference,
    receiptId: receiptId && !CBE_FT_REFERENCE.test(receiptId) ? receiptId : undefined,
    amountMinor: r.amountMinor,
    currency: r.currency,
    occurredAt: r.occurredAt,
    payerName: nameAfter(lines, PAYER_LABEL),
    payerSuffix: r.payerSuffix,
    receiverSuffix: r.receiverSuffix,
    recipientName: nameAfter(lines, RECEIVER_LABEL),
    status: r.status,
    feeMinor,
    vatMinor,
    totalMinor: r.totalMinor,
    conflict: fts.size > 1 || undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as CbeReceiptFacts;
}

const CBE_NAMED = /\bCBE\b|commercial\s*bank\s*of\s*ethiopia/i;
const TELEBIRR_NAMED = /tele\s?birr|ethio\s?telecom/i;

/**
 * MC-FINAL-RELEASE-012 (WO-03). A CBE receipt prints its FT transaction reference next to other identifiers: a receipt
 * number, sometimes an invoice id or an "additional reference", and a link with an opaque token. The shared extractor
 * counts each labelled identifier as a reference and reports a conflict, so a genuine CBE receipt could never yield its
 * reference. For a document that names CBE (and not telebirr) with exactly ONE FT reference in its text (links removed),
 * that FT is the transaction reference and the other identifiers do not compete with it. Two different FT references stay
 * a conflict; nothing else is touched; nothing is invented. Never applied to a telebirr document, whose invoice number IS
 * the transaction reference (an injected "FT..." line there must stay a conflict).
 */
export function resolveCbeReference<T extends { reference?: string; conflict?: boolean; reasons?: string[]; provider?: string; candidates?: { value?: string; label?: string; outcome?: string }[] }>(r: T, text: string): T {
  if (!r.conflict || !(r.reasons ?? []).includes('reference_conflict')) return r;
  const clean = text.replace(URLS, ' ');
  const fts = new Set(clean.match(FT_IN_TEXT) ?? []);
  if (fts.size !== 1) return r;
  const ft = [...fts][0]!;
  const others = (r.candidates ?? []).filter((c) => c.outcome === 'accepted' && c.value !== ft);
  if (others.some((c) => CBE_FT_REFERENCE.test(c.value ?? ''))) return r;
  if (r.provider === 'telebirr' || TELEBIRR_NAMED.test(clean) || !(r.provider === 'cbe' || CBE_NAMED.test(clean))) return r;
  const reasons = (r.reasons ?? []).filter((x) => x !== 'reference_conflict' && x !== 'no_reference');
  const out = { ...r, reference: ft, reasons };
  delete out.conflict;
  return out;
}

// ---- Cross-validation of the two independent merchant-side sources ----------------------------------------------
export type Verification = 'corroborated' | 'incomplete' | 'conflict' | 'ineligible';
export type Provenance = 'sms' | 'receipt' | 'sms+receipt';
export interface EnrichedFields {
  reference: string | null;
  receiptId: string | null;
  amountMinor: number | null;
  currency: string | null;
  payerName: string | null;
  payerSuffix: string | null;
  receiverSuffix: string | null;
  recipientName: string | null;
  transactionTimeText: string | null;
  /** ISO instant, only when the printed date reads one way near the SMS reception and a time is printed. */
  transactionAt: string | null;
  status: string | null;
  feeMinor: number | null;
  vatMinor: number | null;
  totalMinor: number | null;
}
export interface CrossValidation {
  verification: Verification;
  /** Blocking reasons first (conflict, ineligible, incomplete), then non-blocking notes on missing optional fields. */
  reasons: string[];
  fields: EnrichedFields;
  provenance: Partial<Record<keyof EnrichedFields, Provenance>>;
}

const OK_STATUS = /^(complete|completed|success|successful)$/;
const ymdShift = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);

/** Printed "dd/mm/yyyy[, ]hh:mm[:ss][ AM|PM]" on a known Addis date -> ISO instant (Addis is UTC+3, no daylight saving). */
function addisInstant(ymd: string, printed: string): string | null {
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?/i.exec(printed.replace(/^\S*\d{4}\S*/, ''));
  if (!t) return null;
  let h = Number(t[1]);
  if (t[4]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (/p/i.test(t[4]) ? 12 : 0);
  }
  if (h > 23 || Number(t[2]) > 59 || Number(t[3] ?? 0) > 59) return null;
  const pad = (n: number | string) => String(n).padStart(2, '0');
  return new Date(Date.parse(`${ymd}T${pad(h)}:${t[2]}:${pad(t[3] ?? 0)}+03:00`)).toISOString();
}

/**
 * Compares the official receipt with the SMS that carried its link. Any material disagreement is a conflict; consistent
 * evidence for another account, a non-incoming message or another currency is ineligible; a missing reference, amount,
 * receiving account or status is incomplete. Only 'corroborated' evidence may later be found by reference lookup.
 * The receipt's own direction is not compared: it is written for the payer (an outgoing transfer).
 */
/**
 * MC-CBE-PROACTIVE-ENRICHMENT-027 (founder field policy) for the official transaction-detail JSON (`json: true`): id (FT reference),
 * amountCredited, creditCurrency (ETB), status (a success word) and dateTimes (one unambiguous instant within the window) are all
 * REQUIRED; a missing one leaves the transaction incomplete (no credit). creditAccountNo / creditAccountHolder are supporting only:
 * when neither the SMS nor the JSON prints the receiving account, the credit is recorded WITHOUT an account and allocation then
 * requires the owner-verified association of the merchant phone (payments/index.ts), as for Telebirr. An account that IS printed
 * and differs stays a conflict (review), never an approval or a silent rejection. Other sources keep the pre-027 rules.
 */
export function crossValidate(sms: MerchantSms, smsReceivedAtIso: string, r: CbeReceiptFacts, merchantSuffix: string | null, { json = false }: { json?: boolean } = {}): CrossValidation {
  const conflict: string[] = [];
  const ineligible: string[] = [];
  const incomplete: string[] = [];
  const notes: string[] = [];
  const provenance: CrossValidation['provenance'] = {};
  function both<T>(name: keyof EnrichedFields, a: T | null | undefined, b: T | null | undefined, eq: (x: T, y: T) => boolean = (x, y) => x === y): T | null {
    if (a != null && b != null) {
      if (!eq(a, b)) return conflict.push(`${name}_differs`), null;
      provenance[name] = 'sms+receipt';
      return b;
    }
    if (b != null) return (provenance[name] = 'receipt'), b;
    if (a != null) return (provenance[name] = 'sms'), a;
    return null;
  }
  const fromReceipt = <K extends keyof EnrichedFields>(name: K, v: EnrichedFields[K] | undefined): EnrichedFields[K] | null => {
    if (v === undefined || v === null) return null;
    provenance[name] = 'receipt';
    return v;
  };

  if (sms.provider !== 'cbe' || (r.provider && r.provider !== 'cbe')) conflict.push('provider_differs');
  if (sms.direction === null) incomplete.push('direction_unclear');
  else if (sms.direction !== 'incoming') ineligible.push('not_incoming');

  const amountMinor = both('amountMinor', sms.amountMinor, r.amountMinor);
  if (r.amountMinor == null) incomplete.push('receipt_amount_missing');
  else if (sms.amountMinor == null) incomplete.push('sms_amount_missing');
  if (r.currency && r.currency !== 'ETB') ineligible.push('currency_not_etb');
  else if (json && !r.currency) incomplete.push('receipt_currency_missing');
  if (amountMinor) provenance.currency = r.currency ? 'sms+receipt' : 'sms'; // the SMS prints "ETB"

  const payerName = both('payerName', sms.payerName, r.payerName, namesMatch);
  const payerSuffix = both('payerSuffix', sms.payerSuffix, r.payerSuffix);
  const receiverSuffix = both('receiverSuffix', sms.receiverSuffix, r.receiverSuffix);
  if (!conflict.includes('receiverSuffix_differs')) {
    if (!receiverSuffix) {
      if (json && merchantSuffix) notes.push('receiving_account_not_printed');
      else incomplete.push('receiving_account_missing');
    }
    else if (!merchantSuffix) incomplete.push('merchant_account_not_configured');
    else if (receiverSuffix !== merchantSuffix) ineligible.push('not_merchant_account');
  }
  if (!payerName && !conflict.includes('payerName_differs')) notes.push('payer_name_unresolved');
  if (!payerSuffix && !conflict.includes('payerSuffix_differs')) notes.push('payer_account_unresolved');

  let reference: string | null = null;
  if (r.conflict) conflict.push('receipt_reference_conflict');
  else if (!r.reference) incomplete.push('reference_missing');
  else if (!CBE_FT_REFERENCE.test(r.reference)) incomplete.push('reference_unsupported_format');
  else if (r.uncertain) incomplete.push('reference_uncertain');
  else reference = fromReceipt('reference', r.reference);

  // MC-CRITICAL-PAYMENT-AUDIT-013 (decision D-104): a receipt that prints NO status no longer blocks by itself. The status of
  // the credit is established by the bank's own "received" SMS on the merchant phone; the receipt must still agree with it
  // on the amount and the receiving account and carry one FT reference (every check above and below), or nothing is
  // recorded. A status that IS printed and is not a success word remains a conflict.
  if (!r.status) (json ? incomplete : notes).push(json ? 'receipt_status_missing' : 'receipt_status_not_printed');
  else if (!OK_STATUS.test(r.status)) conflict.push(`receipt_status_${r.status}`);

  // Timing: the transaction happened on the SMS reception day or the day before (late delivery across midnight).
  let transactionAt: string | null = null;
  const printed = parsePrintedDate(r.occurredAt);
  const reception = addisDateOf(smsReceivedAtIso);
  const timeIssue = json ? incomplete : notes; // 027: the JSON's dateTimes is a required field
  if (!r.occurredAt) timeIssue.push('transaction_time_unresolved');
  else if (!printed || !reception) timeIssue.push('transaction_time_unparsed');
  else {
    const near = printed.dates.filter((d) => d === reception || d === ymdShift(reception, -1));
    if (!near.length) conflict.push('transaction_date_differs');
    else if (near.length === 1) transactionAt = addisInstant(near[0]!, r.occurredAt);
    else timeIssue.push('transaction_date_ambiguous');
  }
  if (!r.receiptId) notes.push('receipt_id_unresolved');

  const fields: EnrichedFields = {
    reference,
    receiptId: fromReceipt('receiptId', r.receiptId),
    amountMinor,
    currency: amountMinor ? (r.currency ?? 'ETB') : null,
    payerName,
    payerSuffix,
    receiverSuffix,
    recipientName: fromReceipt('recipientName', r.recipientName),
    transactionTimeText: fromReceipt('transactionTimeText', r.occurredAt),
    transactionAt: fromReceipt('transactionAt', transactionAt),
    status: fromReceipt('status', r.status),
    feeMinor: fromReceipt('feeMinor', r.feeMinor),
    vatMinor: fromReceipt('vatMinor', r.vatMinor),
    totalMinor: fromReceipt('totalMinor', r.totalMinor),
  };
  const verification: Verification = conflict.length ? 'conflict' : ineligible.length ? 'ineligible' : incomplete.length ? 'incomplete' : 'corroborated';
  return { verification, reasons: [...conflict, ...ineligible, ...incomplete, ...notes], fields, provenance };
}

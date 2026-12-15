// ---- Receipt reading (untrusted). Patterns are SYNTHETIC until real paired evidence exists. ----
// Data-entry assistance only (QR text, OCR text, PDF text layer): nothing extracted here is proof of payment.
// Names and balances are never returned. MC-INTEGRATION-007C: a shared document representation (WO-186), layout
// lines (WO-187), reference candidates with provenance (WO-189), fee/total/direction (WO-190) and fallback reasons
// (WO-191). Provider templates stay generic: no CBE or telebirr layout is assumed beyond the provisional FT rule (D02).
import { CURRENCY, normalizeReference, parseEtbToMinor, type Provider } from './index.ts';

export interface ReceiptHints {
  provider?: Provider;
  reference?: string;
  amountMinor?: number;
  /** Last 4 digits of the account/phone the receipt labels as the payer's. */
  payerSuffix?: string;
}
export interface ReceiptDetails extends ReceiptHints {
  currency?: typeof CURRENCY;
  /** Lower-cased status word as printed ("completed", "success", "failed", ...). */
  status?: string;
  /** Date/time text exactly as printed; not parsed (format and time zone unverified). */
  occurredAt?: string;
  receiverSuffix?: string;
}

/** Longest text the extractor looks at; callers should not send more. */
export const RECEIPT_TEXT_MAX = 20_000;

// ---- WO-186: one document representation for every text source ----------------------------------------------
export interface DocBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export interface DocLine {
  text: string;
  page: number;
  box?: DocBox;
  /** Engine-specific (Tesseract 0-100, PaddleOCR 0-1): never compared across engines. */
  confidence?: number;
}
export type DocEngine = 'tesseract' | 'paddleocr' | 'pdf-text' | 'text';
export interface ReceiptDocument {
  engine: DocEngine;
  lines: DocLine[];
  pages?: { page: number; width: number; height: number }[];
  quality?: { meanConfidence?: number; dark?: boolean; rotatedDeg?: number; scale?: number };
}

export const textDocument = (text: string, engine: DocEngine = 'text'): ReceiptDocument => ({
  engine,
  lines: text.split(/\r\n?|\n/).map((t) => ({ text: t, page: 1 })),
});

/**
 * WO-187: reading-order lines. Lines with boxes on the same page whose vertical extents overlap by at least half the
 * shorter height form one row, left to right ("Principal" + "3,300.00 ETB" from a two-column screen become one
 * line, as printed). Lines without boxes keep their order. Characters are never changed here.
 */
export function layoutLines(doc: ReceiptDocument): string[] {
  const boxed = doc.lines.every((l) => l.box);
  if (!boxed) return doc.lines.map((l) => l.text);
  const out: string[] = [];
  const pages = [...new Set(doc.lines.map((l) => l.page))].sort((a, b) => a - b);
  for (const p of pages) {
    const ls = doc.lines.filter((l) => l.page === p && l.text.trim()).sort((a, b) => a.box!.y0 + a.box!.y1 - (b.box!.y0 + b.box!.y1));
    const rows: { y0: number; y1: number; items: DocLine[] }[] = [];
    for (const l of ls) {
      const b = l.box!;
      const row = rows.find((r) => Math.min(r.y1, b.y1) - Math.max(r.y0, b.y0) >= 0.5 * Math.min(r.y1 - r.y0, b.y1 - b.y0));
      if (row) {
        row.items.push(l);
        row.y0 = Math.min(row.y0, b.y0);
        row.y1 = Math.max(row.y1, b.y1);
      } else rows.push({ y0: b.y0, y1: b.y1, items: [l] });
    }
    rows.sort((a, b) => a.y0 + a.y1 - (b.y0 + b.y1));
    for (const r of rows) out.push(r.items.sort((a, b) => a.box!.x0 - b.box!.x0).map((l) => l.text.trim()).join(' '));
  }
  return out;
}

// ---- Field patterns ------------------------------------------------------------------------------------------
// A fee/total/balance label always beats "amount" ("Total amount debited", "Service charge amount").
const NOT_PRINCIPAL = /total|debit|charge|fee|\bvat\b|tax|lev(?:y|ies)|disaster|risk|recovery|ba[l1I]ance|commission|stamp|discount|penalty|cash\s*back/i;
// OCR: "arnount", "am0unt"; "Principal" (006C); "payment of ETB 3,300.00 has been made" (sentence receipts, 007A / AUD-07).
const PRINCIPAL = /a(?:m|rn)[o0]unt|principal|you\s*(?:have\s*)?(?:paid|sent|transferred)|payment\s+of/i;
// "ብር" is the Amharic word for birr (currency name, not a provider template).
const CURRENCY_WORD = /ETB|Birr|Br\b|ብር/gi;
const CURRENCY_BEFORE = /(?:ETB|Birr|Br\.?|ብር)\s*[:.]?\s*$/i;
const CURRENCY_AFTER = /^\s*(?:ETB|Birr|Br\b|ብር)/i;
// Standalone number: never glued to letters/digits (so "0CK7ABC123" yields none); OCR "1, 100.00" allowed.
const NUMBER = /(?<![\w.,])(\d{1,3}(?:\s?,\s?\d{3})+|\d+)(?:\.(\d{2}))?(?=$|[^\w,.]|\.(?!\d)|ETB|Birr|Br|ብር)/gi;
// PROVISIONAL (D02/D03): CBE FT reference = "FT" + 10 alphanumerics; may be followed by account digits in URLs.
const FT_REF = /\bFT(?=[A-Z0-9]{0,9}\d)[A-Z0-9]{10}(?![A-Z])/;
const FT_REF_ALL = /\bFT(?=[A-Z0-9]{0,9}\d)[A-Z0-9]{10}(?![A-Z])/g;
const REF_LABEL =
  /\b(?:trans(?:action|\.)?\s*(?:[il1]d|number|no\b\.?|ref(?:erence)?(?:\s*no\b\.?)?)|reference(?:\s*(?:no\b\.?|number|[il1]d))?|ref\b\.?(?:\s*no\b\.?)?|txn\s*(?:[il1]d|no\b\.?|ref)|receipt\s*(?:no\b\.?|number)|invoice\s*(?:no\b\.?|number))\s*\)?\s*[:#.]?\s*/gi;
const PAYER = /payer|sender|\bfrom\b|debit(?:ed)?\s*(?:from|account|a\/c)|source|your\s*account/i;
const RECEIVER = /receiver|beneficiary|recipient|credit(?:ed)?\s*(?:to|account|a\/c|party)|\bto\b/i;
// Masked ("1000****1234", "9** *** 1234") or long plain (8+ digits) account/phone; yields the last 4 digits.
// A single character-class run, judged in code: the previous one-regex form backtracked cubically on long runs of
// x/X/* without trailing digits (SEC-01: 2,000 chars took 3 s, 20,000 would block for about an hour).
const ACCOUNT_RUN = /[\d*•xX]+/g;
function* accountsIn(line: string): Generator<{ index: number; length: number; suffix: string }> {
  for (const m of line.matchAll(ACCOUNT_RUN)) {
    const run = m[0];
    const digits = /\d+$/.exec(run)?.[0] ?? '';
    if (digits.length < 4) continue;
    const masked = /[*•xX]{2}/.test(run.slice(0, -4));
    if (masked || digits.length >= 8) {
      const start = masked ? run.search(/[*•xX]{2}/) : run.length - digits.length;
      yield { index: m.index + start, length: run.length - start, suffix: digits.slice(-4) };
    }
  }
}
const STATUS_WORD = /\b(completed?|successful|success|failed|pending|reversed|cancell?ed|declined)\b/i;
const STATUS_LINE = /^(?:(?:transfer|transaction|payment)\s+)?(completed?|successful|success|failed|pending|reversed|cancell?ed|declined)(?:\s+(?:transfer|transaction|payment))?[.!]?$/i;
const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const DATE = new RegExp(
  String.raw`\b(?:\d{4}-\d{2}-\d{2}|\d{4}[/.]\d{1,2}[/.]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[ -](?:${MONTHS})[a-z]*\.?,?[ -]\d{4}|(?:${MONTHS})[a-z]*\.? \d{1,2},? \d{4})(?:[ ,T]+\d{1,2}:\d{2}(?::\d{2})?(?: ?[AP]M)?)?`,
  'i',
);
const DATE_ALL = new RegExp(DATE.source, 'gi');
// 007D WO-007D-08: which printed date is the payment's. Registration, VAT, issue and expiry dates never are (genuine CBE
// and telebirr receipts print the merchant's VAT registration date above the payment date).
const PAYMENT_DATE_LABEL = /pa(?:y(?:ment)?|id)\s*(?:date|time|on)|transaction\s*(?:date|time)|date\s*(?:&|and)\s*time|transfer(?:red)?\s*(?:date|on)|value\s*date/i;
const OTHER_DATE_LABEL = /reg(?:istration|\b|\.)|\bvat\b|\btin\b|issue|print|expir|valid|birth/i;

/**
 * 007D WO-007D-08: a header row of labels over a row of values (the telebirr invoice table "Invoice No. | Payment date |
 * Settled Amount", then "<ref> <date> <amount> Birr"). Each label is given the one value of its own shape in the row
 * below: a reference-like token, a date, or a currency amount (amounts left to right when several labels and values
 * match in number). Nothing is emitted for a kind whose value is missing or ambiguous. The returned "label: value"
 * lines are added after the value row; characters are never changed.
 */
function headerRows(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const head = lines[i]!;
    const row = lines[i + 1]!;
    if (DATE.test(head) || labeledNumbers([head]).some((n) => n.etb)) continue; // label: value line, not a header
    const ref = [...head.matchAll(REF_LABEL)].map((m) => m[0].replace(/[\s:#.)]+$/, ''));
    const date = PAYMENT_DATE_LABEL.exec(head)?.[0];
    const amounts = [...head.matchAll(/(?:\b[A-Za-z]+[ \t]+){0,2}a(?:m|rn)[o0]unt\b/gi)].map((m) => m[0]);
    if ((ref.length ? 1 : 0) + (date ? 1 : 0) + (amounts.length ? 1 : 0) < 2) continue;
    const dates = row.match(DATE_ALL) ?? [];
    const rest = dates.reduce((r, d) => r.replace(d, ' '), row);
    const tokens = rest.split(/\s+/).filter((w) => /^[A-Za-z0-9]{6,32}$/.test(w) && /\d/.test(w) && /[A-Za-z]/.test(w));
    const values = labeledNumbers([rest]).filter((n) => n.etb);
    if (ref.length === 1 && tokens.length === 1) out.push(`${ref[0]}: ${tokens[0]}`);
    if (date && dates.length === 1) out.push(`${date}: ${dates[0]}`);
    if (amounts.length && amounts.length === values.length) amounts.forEach((a, k) => out.push(`${a}: ${(values[k]!.minor / 100).toFixed(2)} ETB`));
    if (out.length) return out;
  }
  return out;
}

/**
 * The payment date as printed: a date labelled as the payment or transaction date wins; otherwise the first date with
 * no label of its own; a date labelled as anything else (VAT registration, issue, expiry) is never used. Two
 * different payment-labelled dates: none.
 */
function paymentDate(lines: string[]): string | undefined {
  const labelled: string[] = [];
  const bare: string[] = [];
  let pending = '';
  for (const line of lines) {
    let prev = 0;
    let any = false;
    for (const m of line.matchAll(DATE_ALL)) {
      any = true;
      let label = line.slice(prev, m.index);
      if (prev === 0 && !/[a-z]/i.test(label)) label = `${pending} ${label}`;
      prev = m.index + m[0].length;
      if (OTHER_DATE_LABEL.test(label) && !PAYMENT_DATE_LABEL.test(label)) continue;
      if (PAYMENT_DATE_LABEL.test(label)) labelled.push(m[0]);
      else if (!/[a-z]/i.test(label.replace(pending, ''))) bare.push(m[0]);
    }
    pending = any || /\d/.test(line) ? '' : line;
  }
  if (labelled.length) return new Set(labelled).size === 1 ? labelled[0] : undefined;
  return bare[0];
}

const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const hasLetters = (s: string) => /[a-z]/i.test(s.replace(CURRENCY_WORD, ''));
/** OCR reads 0 as O inside numbers ("3,3O0", "1,100.OO"); only touches O/o glued to a digit. Never applied to references. */
const fixOcrDigits = (s: string) => s.replace(/(?<=\d[.,]?)[Oo]+|[Oo]+(?=[.,]?\d)/g, (m) => '0'.repeat(m.length));

type Labeled = { minor: number; etb: boolean; label: string };
/** Every number with the label text before it (or on the line above when the value line has no words of its own). */
function labeledNumbers(lines: string[]): Labeled[] {
  const out: Labeled[] = [];
  let pending = ''; // previous line had text but no number: it may be the label of this line's first value
  for (const line of lines.map(fixOcrDigits)) {
    let prev = 0;
    for (const m of line.matchAll(NUMBER)) {
      let label = line.slice(prev, m.index);
      if (prev === 0 && pending && !hasLetters(label)) label = `${pending} ${label}`;
      prev = m.index + m[0].length;
      const minor = parseEtbToMinor(m[1]!.replace(/\s/g, '') + (m[2] ? `.${m[2]}` : ''));
      if (!minor) continue;
      out.push({ minor, label, etb: CURRENCY_BEFORE.test(label) || CURRENCY_AFTER.test(line.slice(prev)) });
    }
    pending = prev === 0 ? line : '';
  }
  return out;
}

/** One value for a label family, or a conflict when the receipt prints different ones. */
function single(cands: { minor: number; etb?: boolean }[]): { minor?: number; conflict: boolean; etb: boolean } {
  const values = new Set(cands.map((c) => c.minor));
  if (values.size === 1) return { minor: cands[0]!.minor, conflict: false, etb: cands.some((c) => c.etb) };
  return { conflict: values.size > 1, etb: false };
}

/**
 * Principal (transferred/paid) amount. A number counts only with a principal label ("Transferred amount",
 * "Payment amount", "Amount", "Principal", "You have paid") or, failing any and only on fee-free text, an adjacent ETB/Birr
 * marker; fee, VAT, levy, total and balance labels never count. Labels may sit on the line above.
 * Disagreeing candidates → none (a conflict).
 */
function principalAmount(lines: string[], nums: Labeled[]) {
  const principal = nums.filter((n) => !NOT_PRINCIPAL.test(n.label) && PRINCIPAL.test(n.label));
  const marked = nums.filter((n) => !NOT_PRINCIPAL.test(n.label) && !PRINCIPAL.test(n.label) && n.etb);
  // Unlabeled ETB amounts only count on fee-free text (QR payloads, short notes): on a full receipt an
  // unlabeled value may belong to a fee label printed elsewhere (OCR split columns).
  const pick = principal.length ? principal : lines.some((l) => NOT_PRINCIPAL.test(l)) ? [] : marked;
  return single(pick);
}

const FEE = /service\s*(?:charge|fee)|\bfee\b|\bcharge\b|commission/i;
const TOTAL = /total/i;
/** WO-190: fee and total debit, kept apart from the principal; never counted as merchant revenue. */
function feeAndTotal(nums: Labeled[]) {
  const fee = single(nums.filter((n) => FEE.test(n.label) && !TOTAL.test(n.label) && !/ba[l1I]ance/i.test(n.label)));
  const total = single(nums.filter((n) => TOTAL.test(n.label) && !/ba[l1I]ance/i.test(n.label)));
  return { feeMinor: fee.minor, totalMinor: total.minor };
}

// ---- WO-189: reference candidates ----------------------------------------------------------------------------
export type ReferenceSource = 'label' | 'sentence' | 'next_line' | 'ft_pattern';
export type ReferenceOutcome = 'accepted' | 'unsupported_format' | 'no_digit';
export interface ReferenceCandidate {
  /** As printed (after trimming): characters are never substituted. */
  raw: string;
  /** Normalized ([A-Z0-9]{6,32}) when the outcome is accepted. */
  value?: string;
  source: ReferenceSource;
  label?: string;
  line: number;
  outcome: ReferenceOutcome;
}
// A value token after a reference label: letters/digits, optionally joined by - or / (kept so it can be reported as an
// unsupported format instead of being cut short or silently dropped). Ends at a space or sentence punctuation.
const VALUE_TOKEN = /^([A-Za-z0-9](?:[A-Za-z0-9/-]{0,62}[A-Za-z0-9])?)(?=$|[\s.,;:)])/;

function candidate(raw: string, source: ReferenceSource, line: number, label?: string): ReferenceCandidate {
  if (/[-/]/.test(raw)) return { raw, source, line, label, outcome: 'unsupported_format' };
  if (!/\d/.test(raw)) return { raw, source, line, label, outcome: 'no_digit' };
  const value = normalizeReference(raw);
  return value ? { raw, value, source, line, label, outcome: 'accepted' } : { raw, source, line, label, outcome: 'unsupported_format' };
}

function referenceCandidates(lines: string[], text: string): ReferenceCandidate[] {
  const out: ReferenceCandidate[] = [];
  for (const [i, line] of lines.entries()) {
    for (const m of line.matchAll(REF_LABEL)) {
      const label = m[0].trim();
      // "... reference is X" (sentence receipts, AUD-08). After "... is" at a line end the sentence continues on the
      // next line ("TBSYN12345 and the status is"); after a bare label only a next line holding the value alone counts
      // (two-column OCR lists labels, then values).
      const after = line.slice(m.index + m[0].length);
      const sentence = /^is\b/i.test(after);
      const rest = after.replace(/^is\b\s*/i, '');
      const next = lines[i + 1] ?? '';
      const here = VALUE_TOKEN.exec(rest)?.[1];
      if (here) out.push(candidate(here, sentence ? 'sentence' : 'label', i, label));
      else if (!rest.trim()) {
        const nxt = sentence ? VALUE_TOKEN.exec(next)?.[1] : /^[A-Za-z0-9][A-Za-z0-9/-]{4,62}[A-Za-z0-9]$/.exec(next.trim())?.[0];
        if (nxt) out.push(candidate(nxt, sentence ? 'sentence' : 'next_line', i + 1, label));
      }
    }
  }
  for (const m of text.matchAll(FT_REF_ALL)) out.push({ raw: m[0], value: m[0], source: 'ft_pattern', line: -1, outcome: 'accepted' });
  return out;
}

const OCR_CONFUSABLE = (ref: string) => ref.replace(/O/g, '0').replace(/[IL]/g, '1');

// ---- WO-191: why a reference could not be used automatically --------------------------------------------------
export const FALLBACK_REASONS = [
  'no_reference',
  'reference_unsupported_format',
  'reference_conflict',
  'reference_uncertain',
  'provider_unknown',
  'amount_missing',
  'amount_conflict',
  'amount_inconsistent',
  'status_missing',
  'status_conflict',
] as const;
export type FallbackReason = (typeof FALLBACK_REASONS)[number];

export interface ReceiptExtraction extends ReceiptDetails {
  feeMinor?: number;
  totalMinor?: number;
  direction?: 'outgoing' | 'incoming';
  /** Two different references on one receipt: nothing is chosen silently. */
  conflict?: boolean;
  candidates: ReferenceCandidate[];
  reasons: FallbackReason[];
}

function receiptStatuses(lines: string[]): string[] {
  const out: string[] = [];
  for (const [i, line] of lines.entries()) {
    // "... and the status is" / "COMPLETED. ..." on the next line (wrapped sentence, AUD-09).
    const labeled = /\bstatus\b\s*(?:(?:is|was)\b)?\s*[:-]?\s*(.*)$/i.exec(line);
    const m = labeled ? STATUS_WORD.exec(labeled[1] || (lines[i + 1] ?? '')) : STATUS_LINE.exec(line);
    if (m) out.push(m[1]!.toLowerCase());
  }
  return out;
}
/** "completed", "complete", "success", "successful" say the same thing; a status conflict needs different meanings. */
const statusMeaning = (s: string) => (/^(complete|completed|success|successful)$/.test(s) ? 'ok' : s.replace(/^cancell?ed$/, 'cancelled'));

function direction(text: string): 'outgoing' | 'incoming' | undefined {
  const out = /\boutgoing\b|you\s*have\s*(?:paid|sent|transferred)/i.test(text);
  const inc = /\bincoming\b|you\s*have\s*received/i.test(text);
  return out === inc ? undefined : out ? 'outgoing' : 'incoming';
}

/**
 * Everything a receipt text may suggest, with the reference candidates and the reasons a field is missing.
 * Input is untrusted; only the first RECEIPT_TEXT_MAX chars are read. Accepts a document (layout lines are used) or
 * plain text.
 */
export function extractReceipt(input: string | ReceiptDocument): ReceiptExtraction {
  const doc = typeof input === 'string' ? textDocument(input.slice(0, RECEIPT_TEXT_MAX)) : input;
  const lines = layoutLines(doc)
    .join('\n')
    .slice(0, RECEIPT_TEXT_MAX)
    .replace(/[\u00a0\t]/g, ' ')
    .split('\n')
    .map((l) => l.replace(/ {2,}/g, ' ').trim())
    .filter(Boolean);
  lines.push(...headerRows(lines));
  const t = lines.join('\n');
  const ft = FT_REF.exec(t)?.[0];
  const cbe = /\bCBE\b|commercial\s*bank\s*of\s*ethiopia/i.test(t);
  const tele = /tele\s?birr|ethio\s?telecom/i.test(t);
  // A CBE transfer *to* a telebirr wallet mentions telebirr; the FT reference says it is a CBE receipt.
  const provider: Provider | undefined = tele && !(cbe && ft) ? 'telebirr' : cbe ? 'cbe' : undefined;
  const nums = labeledNumbers(lines);
  const amount = principalAmount(lines, nums);
  const { feeMinor, totalMinor } = feeAndTotal(nums);
  const accounts = accountSuffixes(lines);
  const candidates = referenceCandidates(lines, t);
  const reasons: FallbackReason[] = [];

  // Reference: a CBE FT reference first (provisional D02 rule), else the labelled one. Two different accepted values
  // (OCR-confusable pairs count as the same reading) are a conflict: the customer types the reference.
  const accepted = candidates.filter((c) => c.outcome === 'accepted');
  const distinct = new Set(accepted.map((c) => OCR_CONFUSABLE(c.value!)));
  const conflict = distinct.size > 1;
  let reference: string | undefined;
  if (!conflict) reference = (provider === 'cbe' && ft) || accepted.find((c) => c.source !== 'ft_pattern')?.value || ft;
  if (conflict) reasons.push('reference_conflict');
  else if (!reference) reasons.push(candidates.some((c) => c.outcome === 'unsupported_format') ? 'reference_unsupported_format' : 'no_reference');
  if (!provider) reasons.push('provider_unknown');

  // WO-190: a principal larger than the total debit cannot both be right; neither is used as the amount.
  let amountMinor = amount.minor;
  if (amount.conflict) reasons.push('amount_conflict');
  else if (amountMinor && totalMinor && amountMinor > totalMinor) {
    reasons.push('amount_inconsistent');
    amountMinor = undefined;
  } else if (!amountMinor) reasons.push('amount_missing');

  const statuses = receiptStatuses(lines);
  const meanings = new Set(statuses.map(statusMeaning));
  let status: string | undefined;
  // Disagreeing statuses ("Transaction Failed" over "status is COMPLETED"): no status, never a guess. The reference is
  // not affected, so this is not a receipt conflict.
  if (meanings.size > 1) reasons.push('status_conflict');
  else status = statuses[0];
  if (!statuses.length) reasons.push('status_missing');

  return {
    ...defined({
      provider,
      reference,
      amountMinor,
      currency: amountMinor && (amount.etb || /\b(?:ETB|Birr)\b|ብር/i.test(t)) ? CURRENCY : undefined,
      status,
      occurredAt: paymentDate(lines),
      payerSuffix: accounts.payer,
      receiverSuffix: accounts.receiver,
      feeMinor,
      totalMinor,
      direction: direction(t),
      conflict: conflict || undefined,
    }),
    candidates,
    reasons,
  };
}

function accountSuffixes(lines: string[]): { payer?: string; receiver?: string } {
  const out: { payer?: string; receiver?: string } = {};
  const roleOf = (s: string) => (PAYER.test(s) === RECEIVER.test(s) ? undefined : PAYER.test(s) ? 'payer' : 'receiver');
  let pending = '';
  let section: 'payer' | 'receiver' | undefined; // PDF layout: "Payer" / name / "Account" / "1****5512"
  for (const raw of lines) {
    const line = raw.replace(/(?<=[*•xX])\s+(?=[\d*•xX])|(?<=\d)\s+(?=[*•xX])/g, ''); // "9** *** 1234"
    let prev = 0;
    for (const m of accountsIn(line)) {
      let label = line.slice(prev, m.index);
      if (prev === 0 && pending && !hasLetters(label)) label = `${pending} ${label}`;
      prev = m.index + m.length;
      const role = roleOf(label) ?? (/account|a\/c|phone/i.test(label) ? section : undefined);
      if (role) out[role] ??= m.suffix;
    }
    if (prev === 0) section = roleOf(line) ?? section;
    pending = prev === 0 ? line : '';
  }
  return out;
}

/** The fields only (the 007B shape), for callers that do not need candidates or reasons. */
export function extractReceiptDetails(text: string): ReceiptDetails {
  const { provider, reference, amountMinor, currency, status, occurredAt, payerSuffix, receiverSuffix } = extractReceipt(text);
  return defined({ provider, reference, amountMinor, currency, status, occurredAt, payerSuffix, receiverSuffix });
}

/** The subset that pre-fills the claim form (provider, reference, amount, payer suffix). */
export function extractReceiptHints(text: string): ReceiptHints {
  const { provider, reference, amountMinor, payerSuffix } = extractReceiptDetails(text);
  return defined({ provider, reference, amountMinor, payerSuffix });
}

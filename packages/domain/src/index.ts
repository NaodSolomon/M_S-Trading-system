// Pure domain rules. No I/O. Everything money-related is integer minor units (ETB cents).

export const PROVIDERS = ['cbe', 'telebirr'] as const;
export type Provider = (typeof PROVIDERS)[number];
export const CURRENCY = 'ETB';

/**
 * PROVISIONAL normalization (no real paired evidence yet — decision D02/D03):
 * trim, drop internal whitespace, uppercase. Leading zeros and all other characters are preserved;
 * anything outside [A-Z0-9] is rejected rather than stripped, so two different references never collide.
 */
export function normalizeReference(raw: string): string | null {
  const ref = raw.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{6,32}$/.test(ref) ? ref : null;
}

/**
 * Placeholder reference for a credit whose SMS carries no provider reference (CBE incoming: opaque receipt
 * link only). Derived from the receipt hash so the same SMS deduplicates; never matches a customer claim.
 */
export const UNRESOLVED_PREFIX = 'RCPTX';
export const unresolvedReference = (receiptKeyHex: string) => UNRESOLVED_PREFIX + receiptKeyHex.slice(0, 27).toUpperCase();
export const isUnresolvedReference = (ref: string) => ref.startsWith(UNRESOLVED_PREFIX);

export * from './attribution.ts';

/** Whole-birr amount text ("3,000", "3000.00") to minor units; rejects fractions of a birr and junk. */
export function parseEtbToMinor(text: string): number | null {
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  const birr = Number(m[1]!.replace(/,/g, ''));
  const cents = m[2] ? Number(m[2]) : 0;
  const minor = birr * 100 + cents;
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

/** Same normalization on the claim side and the SMS side, or payer binding silently never matches. */
export function normalizePayerHint(raw: string | null | undefined): string | null {
  return raw?.replace(/\s+/g, '').toUpperCase() || null;
}

export function priceFor(c: { direct_price_minor: number; referral_price_minor: number }, hasAffiliate: boolean): number {
  return hasAffiliate ? c.referral_price_minor : c.direct_price_minor;
}

// ---- Affiliate commission (MC-INTEGRATION-007B, WO-168): the single place the rule lives ----
/** Founder-approved: a fixed 500 ETB per eligible verified Influencer 1 payment (not a percentage). */
export const AFFILIATE_COMMISSION_MINOR = 50_000;

/**
 * Commission terms for one verified payment's enrollment, or null when it earns none. Only a validated Influencer 1
 * affiliate-link enrollment (frozen pricing basis + frozen affiliate) earns; direct, Influencer 2, invalid-link and
 * legacy enrollments never do. The gross is the enrollment's frozen price (the allocation guard makes it equal to the
 * verified credit).
 */
export function affiliateCommission(e: { pricing_basis: string | null; affiliate_id: string | null; price_minor: number }): { grossMinor: number; commissionMinor: number; companyShareMinor: number } | null {
  if (e.pricing_basis !== 'influencer1_link' || !e.affiliate_id || !Number.isSafeInteger(e.price_minor) || e.price_minor <= AFFILIATE_COMMISSION_MINOR) return null;
  return { grossMinor: e.price_minor, commissionMinor: AFFILIATE_COMMISSION_MINOR, companyShareMinor: e.price_minor - AFFILIATE_COMMISSION_MINOR };
}

/** Totals over ledger rows (integer minor units). on_hold rows still count as commission attributable to the payment. */
export function commissionTotals(rows: readonly { gross_minor: number; commission_minor: number; status: string }[]) {
  let grossMinor = 0;
  let commissionMinor = 0;
  let onHoldMinor = 0;
  for (const r of rows) {
    grossMinor += r.gross_minor;
    commissionMinor += r.commission_minor;
    if (r.status === 'on_hold') onHoldMinor += r.commission_minor;
  }
  return { payments: rows.length, grossMinor, commissionMinor, companyShareMinor: grossMinor - commissionMinor, onHoldMinor };
}

export interface MatchClaim {
  provider: Provider;
  reference_norm: string;
  amount_minor: number;
  payer_hint: string | null;
}
export interface MatchCredit {
  provider: string;
  reference_norm: string;
  amount_minor: number;
  currency: string;
  account_ref: string | null;
  payer_hint: string | null;
  template_id: string | null;
  synthetic: number;
  occurred_at: string;
  status: string;
}
export interface MatchContext {
  expectedAmountMinor: number;
  enrollmentCreatedAt: string;
  receivingAccounts: string[]; // "provider:suffix"
  allowedTemplates: string[];
  autoMatchEnabled: boolean; // env flag for provider AND runtime switch
  allowSynthetic: boolean;
  windowHours: number;
  otherOpenClaimsForReference: number;
}

export type MatchDecision = { kind: 'auto' } | { kind: 'review'; reasons: string[] } | { kind: 'reject'; reasons: string[] };

const CLOCK_SKEW_MS = 60 * 60 * 1000;

/**
 * Decides whether a claim/credit pair may be allocated automatically.
 * Hard mismatches (provider/reference/amount/currency) are 'reject' — they are never the same payment.
 * Anything that is merely unverified becomes 'review' for an authorized human with merchant evidence.
 */
export function evaluateMatch(claim: MatchClaim, credit: MatchCredit, ctx: MatchContext): MatchDecision {
  const hard: string[] = [];
  if (credit.provider !== claim.provider) hard.push('provider_mismatch');
  if (credit.reference_norm !== claim.reference_norm) hard.push('reference_mismatch');
  if (credit.currency !== CURRENCY) hard.push('currency_mismatch');
  if (credit.amount_minor !== ctx.expectedAmountMinor || claim.amount_minor !== ctx.expectedAmountMinor) hard.push('amount_mismatch');
  if (credit.status !== 'available') hard.push(`credit_${credit.status}`);
  if (hard.length) return { kind: 'reject', reasons: hard };

  const soft: string[] = [];
  if (!credit.account_ref || !ctx.receivingAccounts.includes(`${credit.provider}:${credit.account_ref}`)) soft.push('wrong_or_unknown_account');
  if (!credit.template_id || !ctx.allowedTemplates.includes(credit.template_id)) soft.push('unverified_template');
  if (credit.synthetic && !ctx.allowSynthetic) soft.push('synthetic_credit');
  const occurred = Date.parse(credit.occurred_at);
  const opened = Date.parse(ctx.enrollmentCreatedAt) - CLOCK_SKEW_MS;
  if (!(occurred >= opened && occurred <= opened + CLOCK_SKEW_MS + ctx.windowHours * 3600_000)) soft.push('outside_payment_window');
  if (!claim.payer_hint || !credit.payer_hint || claim.payer_hint.toUpperCase() !== credit.payer_hint.toUpperCase()) soft.push('payer_not_bound');
  if (ctx.otherOpenClaimsForReference > 0) soft.push('duplicate_claim_for_reference');
  if (!ctx.autoMatchEnabled) soft.push('auto_match_disabled');
  return soft.length ? { kind: 'review', reasons: soft } : { kind: 'auto' };
}

// ---- Affiliate report windows: 6h buckets aligned to 00/06/12/18 Africa/Addis_Ababa (UTC+3, no DST) ----
export const REPORT_PERIOD_MS = 6 * 3600_000;
const ADDIS_OFFSET_MS = 3 * 3600_000;

/** The [start, end) window containing `t`. */
export function reportWindowAt(t: number): { start: number; end: number } {
  const start = Math.floor((t + ADDIS_OFFSET_MS) / REPORT_PERIOD_MS) * REPORT_PERIOD_MS - ADDIS_OFFSET_MS;
  return { start, end: start + REPORT_PERIOD_MS };
}

/** Completed windows overlapping [from, now), oldest first, capped to avoid unbounded catch-up. */
export function completedWindows(from: number, now: number, max = 8): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let w = reportWindowAt(now - REPORT_PERIOD_MS); w.end > from && out.length < max; w = reportWindowAt(w.start - 1)) out.unshift(w);
  return out;
}

export function formatAddis(t: number): string {
  return new Date(t + ADDIS_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') + ' (Addis Ababa)';
}

// ---- Receipt hints (untrusted). Patterns are SYNTHETIC until real paired evidence exists. ----
// Data-entry assistance only (QR text, OCR text, PDF text layer): the customer confirms every field, and
// nothing extracted here is proof of payment. Names and balances are never returned.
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

// A fee/total/balance label always beats "amount" ("Total amount debited", "Service charge amount").
const NOT_PRINCIPAL = /total|debit|charge|fee|\bvat\b|tax|lev(?:y|ies)|disaster|risk|recovery|ba[l1I]ance|commission|stamp|discount|penalty|cash\s*back/i;
// OCR: "arnount", "am0unt"; "Principal" (006C); "payment of ETB 3,300.00 has been made" (sentence receipts, 007A / AUD-07).
const PRINCIPAL = /a(?:m|rn)[o0]unt|principal|you\s*(?:have\s*)?(?:paid|sent|transferred)|payment\s+of/i;
const CURRENCY_WORD = /ETB|Birr|Br\b/gi;
const CURRENCY_BEFORE = /(?:ETB|Birr|Br\.?)\s*[:.]?\s*$/i;
const CURRENCY_AFTER = /^\s*(?:ETB|Birr|Br\b)/i;
// Standalone number: never glued to letters/digits (so "0CK7ABC123" yields none); OCR "1, 100.00" allowed.
const NUMBER = /(?<![\w.,])(\d{1,3}(?:\s?,\s?\d{3})+|\d+)(?:\.(\d{2}))?(?=$|[^\w,.]|\.(?!\d)|ETB|Birr|Br)/gi;
// PROVISIONAL (D02/D03): CBE FT reference = "FT" + 10 alphanumerics; may be followed by account digits in URLs.
const FT_REF = /\bFT(?=[A-Z0-9]{0,9}\d)[A-Z0-9]{10}(?![A-Z])/;
const REF_LABEL =
  /\b(?:trans(?:action|\.)?\s*(?:[il1]d|number|no\b\.?|ref(?:erence)?(?:\s*no\b\.?)?)|reference(?:\s*(?:no\b\.?|number|[il1]d))?|ref\b\.?(?:\s*no\b\.?)?|txn\s*(?:[il1]d|no\b\.?|ref)|receipt\s*(?:no\b\.?|number))\s*[:#.]?\s*/i;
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
  String.raw`\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[ -](?:${MONTHS})[a-z]*\.?,?[ -]\d{4}|(?:${MONTHS})[a-z]*\.? \d{1,2},? \d{4})(?:[ ,T]+\d{1,2}:\d{2}(?::\d{2})?(?: ?[AP]M)?)?`,
  'i',
);

const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const hasLetters = (s: string) => /[a-z]/i.test(s.replace(CURRENCY_WORD, ''));
/** OCR reads 0 as O inside numbers ("3,3O0", "1,100.OO"); only touches O/o glued to a digit. */
const fixOcrDigits = (s: string) => s.replace(/(?<=\d[.,]?)[Oo]+|[Oo]+(?=[.,]?\d)/g, (m) => '0'.repeat(m.length));

/**
 * Principal (transferred/paid) amount. A number counts only with a principal label ("Transferred amount",
 * "Payment amount", "Amount", "Principal", "You have paid") or, failing any and only on fee-free text, an adjacent ETB/Birr
 * marker; fee, VAT, levy, total and balance labels never count. Labels may sit on the line above.
 * Disagreeing candidates → none.
 */
function principalAmount(lines: string[]): { minor: number; etb: boolean } | undefined {
  const principal: { minor: number; etb: boolean }[] = [];
  const marked: { minor: number; etb: boolean }[] = [];
  let pending = ''; // previous line had text but no number: it may be the label of this line's first value
  for (const line of lines.map(fixOcrDigits)) {
    let prev = 0;
    for (const m of line.matchAll(NUMBER)) {
      let label = line.slice(prev, m.index);
      if (prev === 0 && pending && !hasLetters(label)) label = `${pending} ${label}`;
      prev = m.index + m[0].length;
      const minor = parseEtbToMinor(m[1]!.replace(/\s/g, '') + (m[2] ? `.${m[2]}` : ''));
      if (!minor || NOT_PRINCIPAL.test(label)) continue;
      const etb = CURRENCY_BEFORE.test(label) || CURRENCY_AFTER.test(line.slice(prev));
      if (PRINCIPAL.test(label)) principal.push({ minor, etb });
      else if (etb) marked.push({ minor, etb });
    }
    pending = prev === 0 ? line : '';
  }
  // Unlabeled ETB amounts only count on fee-free text (QR payloads, short notes): on a full receipt an
  // unlabeled value may belong to a fee label printed elsewhere (OCR split columns).
  const pick = principal.length ? principal : lines.some((l) => NOT_PRINCIPAL.test(l)) ? [] : marked;
  if (new Set(pick.map((c) => c.minor)).size !== 1) return undefined;
  return { minor: pick[0]!.minor, etb: pick.some((c) => c.etb) };
}

function labeledReference(lines: string[]): string | undefined {
  for (const [i, line] of lines.entries()) {
    const m = REF_LABEL.exec(line);
    if (!m) continue;
    // "... reference is X" (sentence receipts, AUD-08). The value must end there: "ABC123-45" is never cut to "ABC123".
    // After "... is" at a line end the sentence continues on the next line ("TBSYN12345 and the status is"); after a bare
    // label only a next line holding the value alone counts (two-column OCR lists labels, then values).
    const after = line.slice(m.index + m[0].length);
    const sentence = /^is\b/i.test(after);
    const rest = after.replace(/^is\b\s*/i, '');
    const VALUE = /^([A-Za-z0-9]{6,32})(?![-/A-Za-z0-9])/;
    const next = lines[i + 1] ?? '';
    const raw = VALUE.exec(rest)?.[1] ?? (rest.trim() ? undefined : sentence ? VALUE.exec(next)?.[1] : /^[A-Za-z0-9]{6,32}$/.exec(next)?.[0]);
    const ref = raw && /\d/.test(raw) ? normalizeReference(raw) : null;
    if (ref) return ref;
  }
  return undefined;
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

function receiptStatus(lines: string[]): string | undefined {
  for (const [i, line] of lines.entries()) {
    // "... and the status is" / "COMPLETED. ..." on the next line (wrapped sentence, AUD-09).
    const labeled = /\bstatus\b\s*(?:(?:is|was)\b)?\s*[:-]?\s*(.*)$/i.exec(line);
    const m = labeled ? STATUS_WORD.exec(labeled[1] || (lines[i + 1] ?? '')) : STATUS_LINE.exec(line);
    if (m) return m[1]!.toLowerCase();
  }
  return undefined;
}

/** All fields a receipt text may suggest. Input is untrusted; only the first RECEIPT_TEXT_MAX chars are read. */
export function extractReceiptDetails(text: string): ReceiptDetails {
  const t = text.slice(0, RECEIPT_TEXT_MAX).replace(/[\u00a0\t]/g, ' ');
  const lines = t
    .split(/\r\n?|\n/)
    .map((l) => l.replace(/ {2,}/g, ' ').trim())
    .filter(Boolean);
  const ft = FT_REF.exec(t)?.[0];
  const cbe = /\bCBE\b|commercial\s*bank\s*of\s*ethiopia/i.test(t);
  const tele = /tele\s?birr|ethio\s?telecom/i.test(t);
  // A CBE transfer *to* a telebirr wallet mentions telebirr; the FT reference says it is a CBE receipt.
  const provider: Provider | undefined = tele && !(cbe && ft) ? 'telebirr' : cbe ? 'cbe' : undefined;
  const amount = principalAmount(lines);
  const accounts = accountSuffixes(lines);
  return defined({
    provider,
    reference: (provider === 'cbe' && ft) || labeledReference(lines) || ft,
    amountMinor: amount?.minor,
    currency: amount && (amount.etb || /\b(?:ETB|Birr)\b/i.test(t)) ? CURRENCY : undefined,
    status: receiptStatus(lines),
    occurredAt: DATE.exec(t)?.[0],
    payerSuffix: accounts.payer,
    receiverSuffix: accounts.receiver,
  });
}

/** The subset that pre-fills the claim form (provider, reference, amount, payer suffix). */
export function extractReceiptHints(text: string): ReceiptHints {
  const { provider, reference, amountMinor, payerSuffix } = extractReceiptDetails(text);
  return defined({ provider, reference, amountMinor, payerSuffix });
}

/** CSV cell safe against formula injection (=,+,-,@,tab,CR prefixes) and quoting issues. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function maskId(id: string): string {
  return id.length <= 4 ? '****' : `${'*'.repeat(id.length - 4)}${id.slice(-4)}`;
}

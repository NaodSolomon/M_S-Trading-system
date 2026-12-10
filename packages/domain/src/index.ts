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
export interface ReceiptHints {
  provider?: Provider;
  reference?: string;
  amountMinor?: number;
}

export function extractReceiptHints(text: string): ReceiptHints {
  const t = text.replace(/\r/g, '');
  const hints: ReceiptHints = {};
  if (/telebirr/i.test(t)) hints.provider = 'telebirr';
  else if (/\bCBE\b|commercial bank of ethiopia/i.test(t)) hints.provider = 'cbe';
  const ref = /(?:transaction\s*(?:id|number|no\.?)|reference|ref\.?|txn\s*id)\s*[:#]?\s*([A-Za-z0-9]{6,32})/i.exec(t);
  if (ref) {
    const n = normalizeReference(ref[1]!);
    if (n) hints.reference = n;
  }
  // Currency-first wins; number-first must not be the tail of a reference like "0CK7ABC123 ETB".
  const amt = /(?:ETB|Birr|Br\.?)\s*(\d[\d,]*(?:\.\d{2})?)/i.exec(t) ?? /(?<![A-Za-z0-9.,])(\d[\d,]*(?:\.\d{2})?)\s*(?:ETB|Birr|Br\b)/i.exec(t);
  if (amt) {
    const minor = parseEtbToMinor(amt[1]!);
    if (minor) hints.amountMinor = minor;
  }
  return hints;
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

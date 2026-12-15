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
  /** The credit prints no account, but an active owner-verified association of its device establishes a receiving account. */
  accountEstablished?: boolean;
  /**
   * MC-FINAL-OCR-011B: the founder-authorized reference-redemption policy is active. An independently verified, unused
   * merchant transaction reference may be redeemed by the customer submitting it, so payer binding is not required.
   * Without it (the default) payer binding stays a condition for automatic approval.
   */
  referenceRedemption?: boolean;
  /** Customer-receipt contradictions found by receiptEvidenceReasons; each is a hard reject. */
  receiptReasons?: string[];
}

/** The founder-authorized transaction-fee tolerance: the customer's receipt total may exceed the frozen price by 0..100 ETB, inclusive. */
export const FEE_TOLERANCE_MINOR = 10_000;
const FAILED_RECEIPT_STATUS = /^(?:fail|declin|revers|cancel|reject|pending|unsuccess)/i;

/**
 * What the customer's own receipt says about the payment, judged against the frozen price. Never positive evidence
 * of payment: it can only contradict. The merchant's principal must equal the price exactly (evaluateMatch); the
 * tolerance applies to the receipt TOTAL only, and only when a total is printed. An explicit principal that differs from
 * the price is never reinterpreted as a total debit. Missing receipt values (manual reference entry) contradict nothing.
 */
export function receiptEvidenceReasons(priceMinor: number, r: { amountMinor?: number | null; totalMinor?: number | null; status?: string | null } | null): string[] {
  if (!r) return [];
  const out: string[] = [];
  const principal = r.amountMinor ?? null;
  const total = r.totalMinor ?? null;
  if (principal !== null && principal !== priceMinor) out.push('receipt_principal_mismatch');
  else if (total !== null && (total < priceMinor || total > priceMinor + FEE_TOLERANCE_MINOR)) out.push('receipt_total_out_of_tolerance');
  if (r.status && FAILED_RECEIPT_STATUS.test(r.status)) out.push('receipt_status_not_completed');
  return out;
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
  hard.push(...(ctx.receiptReasons ?? []));
  if (hard.length) return { kind: 'reject', reasons: hard };

  const soft: string[] = [];
  if (credit.account_ref ? !ctx.receivingAccounts.includes(`${credit.provider}:${credit.account_ref}`) : !ctx.accountEstablished) soft.push('wrong_or_unknown_account');
  if (!credit.template_id || !ctx.allowedTemplates.includes(credit.template_id)) soft.push('unverified_template');
  if (credit.synthetic && !ctx.allowSynthetic) soft.push('synthetic_credit');
  const occurred = Date.parse(credit.occurred_at);
  const opened = Date.parse(ctx.enrollmentCreatedAt) - CLOCK_SKEW_MS;
  if (!(occurred >= opened && occurred <= opened + CLOCK_SKEW_MS + ctx.windowHours * 3600_000)) soft.push('outside_payment_window');
  if (!ctx.referenceRedemption && (!claim.payer_hint || !credit.payer_hint || claim.payer_hint.toUpperCase() !== credit.payer_hint.toUpperCase())) soft.push('payer_not_bound');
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

export * from './receipt.ts';
export * from './merchant-sms.ts';
export * from './merchant-transaction.ts';

/** CSV cell safe against formula injection (=,+,-,@,tab,CR prefixes) and quoting issues. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function maskId(id: string): string {
  return id.length <= 4 ? '****' : `${'*'.repeat(id.length - 4)}${id.slice(-4)}`;
}

// MC-FINAL-SMS-006. Backend parsing of genuine-structure incoming merchant SMS (CBE sender "CBE", Telebirr sender "127") and the
// three-field comparison (amount, date, payer name) between a customer's receipt and an independently received SMS.
// Pure functions, no I/O. Everything here is EVIDENCE for a human: a match identifies a candidate, it never approves a payment.
// The CBE SMS carries no transaction date or FT reference: the authenticated phone's reception time is the provisional date
// and no reference is invented or fetched (the digital-receipt link is never read). Account balances and links are ignored.
import { normalizeReference, parseEtbToMinor } from './index.ts';

export type MerchantProvider = 'cbe' | 'telebirr';
export interface MerchantSms {
  provider: MerchantProvider;
  direction: 'incoming' | 'outgoing' | null;
  /** The principal amount (never the balance, a fee or a total). */
  amountMinor: number | null;
  payerName: string | null;
  payerSuffix: string | null;
  receiverSuffix: string | null;
  /** Transaction date/time text as printed (Telebirr); null for CBE, whose SMS prints none. */
  printedDateTime: string | null;
  reference: string | null;
}

const URL_RE = /https?:\/\/\S+|\b(?:www\.)\S+/gi;
// "Current Balance is ETB 1,234.00", "E-Money Account balance is ETB 5.00", "balance: 12.00 ETB": never a payment amount.
const BALANCE_RE = /\b(?:current\s+)?(?:e-?money\s+account\s+)?balance\b[^0-9\n]{0,24}(?:ETB|Birr)?\s*[\d,]+(?:\.\d+)?(?:\s*(?:ETB|Birr))?/gi;
const MASKED = /[\d*xX•]*[*xX•]+[\d*xX•]*\d{4}\b/g;

/** Unicode-safe comparison form of a person's name: NFKC, case-folded, punctuation removed, whitespace collapsed. */
export function normalizeName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /\p{L}{2}/u.test(s) ? s : null;
}
/** Names agree only when their normalized forms are identical: abbreviations, reordering and transliteration are never guessed. */
export const namesMatch = (a: string | null | undefined, b: string | null | undefined) => {
  const x = normalizeName(a);
  const y = normalizeName(b);
  return !!x && !!y && x === y;
};

const pad = (n: number) => String(n).padStart(2, '0');
const validYmd = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** The Africa/Addis_Ababa calendar date (UTC+3, no daylight saving) of an instant, as YYYY-MM-DD. */
export const addisDateOf = (iso: string): string | null => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + 3 * 3600_000).toISOString().slice(0, 10) : null;
};
/** Addis local hours (0-23.99) of an instant. */
export const addisHourOf = (iso: string): number | null => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + 3 * 3600_000);
  return d.getUTCHours() + d.getUTCMinutes() / 60;
};

export interface PrintedDate {
  /** Possible Addis calendar dates. Two entries means day/month could be read either way: the format is ambiguous. */
  dates: string[];
  ambiguous: boolean;
}
/** Parses printed date text (dd/mm/yyyy, dd-mm-yyyy, yyyy-mm-dd, optional time); printed times are Addis local. */
export function parsePrintedDate(text: string | null | undefined): PrintedDate | null {
  if (!text) return null;
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return validYmd(+iso[1]!, +iso[2]!, +iso[3]!) ? { dates: [`${iso[1]}-${iso[2]}-${iso[3]}`], ambiguous: false } : null;
  const m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(text);
  if (!m) return null;
  const [a, b, y] = [+m[1]!, +m[2]!, +m[3]!];
  const out: string[] = [];
  if (validYmd(y, b, a)) out.push(`${y}-${pad(b)}-${pad(a)}`); // day first (Ethiopian and Telebirr convention)
  if (a !== b && validYmd(y, a, b)) out.push(`${y}-${pad(a)}-${pad(b)}`);
  return out.length ? { dates: out, ambiguous: out.length > 1 } : null;
}

const lastDigits = (token: string) => token.replace(/\D/g, '').slice(-4);

/** Extracts the structured facts of an incoming merchant SMS. Unknown or missing fields stay null: nothing is guessed. */
export function parseMerchantSms(body: string, provider: MerchantProvider): MerchantSms {
  const text = body.replace(URL_RE, ' ').replace(BALANCE_RE, ' ').replace(/\s+/g, ' ').trim();
  const incoming = /\byou\s+have\s+received\b/i.test(text);
  const outgoing = /\b(?:debited|sent|paid|transferred|withdrawn|withdrawal|purchase)\b/i.test(text);
  const amountText = /\breceived\s+(?:ETB|Birr)?\s*([\d,]+(?:\.\d{1,2})?)(?:\s*(?:ETB|Birr))?/i.exec(text)?.[1];
  const amountMinor = amountText ? parseEtbToMinor(amountText) : null;
  const tokens = [...text.matchAll(MASKED)].map((m) => ({ at: m.index ?? 0, suffix: lastDigits(m[0]) }));
  let payerName: string | null;
  let payerSuffix: string | null = null;
  let receiverSuffix: string | null = null;
  if (provider === 'cbe') {
    // "... from 1*****4321 (PAYER NAME) to your account 1*****2065 ..." : the name is the parenthesised text with letters.
    const named = [...text.matchAll(/\(([^()]{2,80})\)/g)].find((m) => /\p{L}{2}/u.test(m[1]!));
    payerName = named ? named[1]!.trim() : null;
    for (const t of tokens) {
      const before = text.slice(Math.max(0, t.at - 28), t.at).toLowerCase();
      const isPayer = /\bfrom\s*$/.test(before) || (named && t.at < (named.index ?? 0));
      if (isPayer && !payerSuffix) payerSuffix = t.suffix;
      else if (!receiverSuffix && (/\baccount\s*(?:no\.?|number)?\s*$/.test(before) || /\bto\s*$/.test(before) || !isPayer)) receiverSuffix = t.suffix;
    }
  } else {
    // Telebirr: "... from PAYER NAME (2519****1234) on dd/mm/yyyy hh:mm:ss ... transaction number XXXX ...": no receiving account is printed.
    const m = /\bfrom\s+([\p{L}\p{M}][\p{L}\p{M} .'’-]*?)\s*[([]?\s*(?=[\d*xX•]{3,})/u.exec(text);
    payerName = m ? m[1]!.trim() : null;
    payerSuffix = tokens[0]?.suffix ?? null;
  }
  const printedDateTime = provider === 'telebirr' ? (/\d{1,2}[/.-]\d{1,2}[/.-]\d{4}(?:[ T,]+\d{1,2}:\d{2}(?::\d{2})?)?|\d{4}-\d{2}-\d{2}(?:[ T]+\d{1,2}:\d{2}(?::\d{2})?)?/.exec(text)?.[0] ?? null) : null;
  const ref = provider === 'telebirr' ? /\b(?:transaction\s*(?:number|no\.?|id)|txn\s*(?:no\.?|id)?)\s*(?:is|:)?\s*([A-Z0-9][A-Z0-9-]{4,28}[A-Z0-9])(?![A-Z0-9-])/i.exec(text)?.[1] : undefined;
  return {
    provider,
    direction: incoming === outgoing ? null : incoming ? 'incoming' : 'outgoing',
    amountMinor,
    payerName,
    payerSuffix,
    receiverSuffix: provider === 'cbe' ? receiverSuffix : null, // Telebirr: never inferred from the sender id
    printedDateTime,
    // Hyphens in a PRINTED number are print formatting (the sanitized fixture reads QA-REF-001): dropped here only, so the SMS candidate
    // and a customer's alphanumeric reference compare equal. The strict customer-side normalization is unchanged.
    reference: ref ? normalizeReference(ref.replace(/-/g, '')) : null,
  };
}

// ---- Three-field comparison ----
export interface ClaimEvidence {
  provider: MerchantProvider;
  /** The frozen enrollment price. */
  priceMinor: number;
  /** What the customer's receipt said (all optional: a missing field means manual review, never a guess). */
  receiptAmountMinor: number | null;
  receiptDate: PrintedDate | null;
  receiptPayerName: string | null;
}
export interface SmsEvidence {
  provider: MerchantProvider;
  direction: 'incoming' | 'outgoing' | null;
  amountMinor: number | null;
  payerName: string | null;
  receiverSuffix: string | null;
  /** 'transaction' (Telebirr printed time) or 'reception' (CBE: the authenticated phone's SMS receipt instant). */
  dateKind: 'transaction' | 'reception';
  date: PrintedDate | null;
  /** For a reception date: Addis local hour of reception and the instant, to judge delivery across midnight. */
  receivedAtIso: string | null;
}
export type FieldState = 'ok' | 'mismatch' | 'missing' | 'uncertain';
export interface Comparison {
  /** match: every field agrees. conflict: a field is materially different. incomplete: something is missing or uncertain. */
  verdict: 'match' | 'conflict' | 'incomplete';
  fields: { provider: FieldState; direction: FieldState; amount: FieldState; date: FieldState; name: FieldState; receivingAccount: FieldState };
  reasons: string[];
}

/** SMS delivered this many Addis hours after midnight may belong to the previous day's transaction (a CBE reception date is only provisional). */
const MIDNIGHT_GRACE_HOURS = 3;
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

export function compareEvidence(claim: ClaimEvidence, sms: SmsEvidence, configuredReceivingSuffix: string | null): Comparison {
  const reasons: string[] = [];
  const f: Comparison['fields'] = { provider: 'ok', direction: 'ok', amount: 'ok', date: 'ok', name: 'ok', receivingAccount: 'ok' };
  const set = (field: keyof Comparison['fields'], state: FieldState, reason: string) => {
    f[field] = state;
    reasons.push(reason);
  };
  if (claim.provider !== sms.provider) set('provider', 'mismatch', 'provider_mismatch');
  if (sms.direction === null) set('direction', 'missing', 'direction_unclear');
  else if (sms.direction !== 'incoming') set('direction', 'mismatch', 'not_incoming');
  // Amount: the SMS principal, the receipt principal and the frozen price must be identical integers.
  if (sms.amountMinor === null) set('amount', 'missing', 'sms_amount_missing');
  else if (sms.amountMinor !== claim.priceMinor) set('amount', 'mismatch', 'sms_amount_differs_from_price');
  else if (claim.receiptAmountMinor === null) set('amount', 'missing', 'receipt_amount_missing');
  else if (claim.receiptAmountMinor !== claim.priceMinor) set('amount', 'mismatch', 'receipt_amount_differs_from_price');
  // Date (Addis calendar).
  if (!claim.receiptDate) set('date', 'missing', 'receipt_date_missing');
  else if (!sms.date) set('date', 'missing', 'sms_date_missing');
  else {
    // One shared date resolves a day/month ambiguity on either side; two shared readings (both sides ambiguous) cannot be told apart.
    const shared = claim.receiptDate.dates.filter((d) => sms.date!.dates.includes(d));
    if (shared.length > 1) set('date', 'uncertain', 'date_format_ambiguous');
    else if (shared.length === 0) {
      // A CBE reception time just after midnight can belong to the previous day's receipt: uncertain, never silently a match.
      const hour = sms.receivedAtIso ? addisHourOf(sms.receivedAtIso) : null;
      const prev = sms.date.dates.map((d) => addDays(d, -1));
      if (sms.dateKind === 'reception' && hour !== null && hour < MIDNIGHT_GRACE_HOURS && claim.receiptDate.dates.some((d) => prev.includes(d))) set('date', 'uncertain', 'date_near_midnight');
      else set('date', 'mismatch', 'date_differs');
    }
  }
  // Payer name: the receipt's payer against the SMS payer (never the Telegram profile name).
  if (!normalizeName(claim.receiptPayerName)) set('name', 'missing', 'receipt_payer_name_missing');
  else if (!normalizeName(sms.payerName)) set('name', 'missing', 'sms_payer_name_missing');
  else if (!namesMatch(claim.receiptPayerName, sms.payerName)) set('name', 'mismatch', 'payer_name_differs');
  // Receiving account: compared only when both sides have one; an absent suffix is never filled in.
  if (sms.receiverSuffix && configuredReceivingSuffix) {
    if (sms.receiverSuffix !== configuredReceivingSuffix) set('receivingAccount', 'mismatch', 'receiving_account_differs');
  } else f.receivingAccount = 'missing';
  const states = Object.values(f);
  const verdict = states.includes('mismatch') ? 'conflict' : f.provider === 'ok' && f.direction === 'ok' && f.amount === 'ok' && f.date === 'ok' && f.name === 'ok' ? 'match' : 'incomplete';
  return { verdict, fields: f, reasons };
}

/**
 * Reference-based comparison (MC-TELEBIRR-DEMO-007): the claim and the SMS already share the transaction reference, which is the
 * identifier. Required: incoming direction and the exact principal amount (SMS, receipt when read, frozen price). Date and payer name are
 * checked only when BOTH sides have them (a difference blocks, absence does not). The receiving account is reported, never assumed:
 * a Telebirr SMS prints none, so it stays 'missing' (unverifiable) and the payment needs the merchant statement.
 */
export function compareByReference(claim: ClaimEvidence, sms: SmsEvidence, configuredReceivingSuffix: string | null): Comparison {
  const full = compareEvidence(claim, sms, configuredReceivingSuffix);
  const f = { ...full.fields };
  const reasons = full.reasons.filter((r) => !/^(receipt_payer_name_missing|sms_payer_name_missing|receipt_date_missing|sms_date_missing|date_format_ambiguous|date_near_midnight|receipt_amount_missing)$/.test(r));
  // A typed reference has no receipt amount: the SMS principal against the frozen price is then the amount check.
  if (f.amount === 'missing' && sms.amountMinor === claim.priceMinor && claim.receiptAmountMinor === null) f.amount = 'ok';
  const blocked = [f.provider, f.direction, f.amount, f.date, f.name, f.receivingAccount].includes('mismatch');
  const verdict = blocked ? 'conflict' : f.provider === 'ok' && f.direction === 'ok' && f.amount === 'ok' ? 'match' : 'incomplete';
  return { verdict, fields: f, reasons };
}

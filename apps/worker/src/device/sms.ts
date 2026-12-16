// MC-SMS-FASTTRACK-002: deterministic extraction from a merchant SMS whose template the phone does not recognise.
// Reuses the approved receipt extractor (@mc/domain). No external service sees the text. The result is only ever a
// review CANDIDATE: nothing here creates a credit, matches a claim or approves a payment.
import { extractReceipt, isUnresolvedReference, normalizeReference, parseMerchantSms } from '@mc/domain';

/** Never captured, never stored: one-time codes and account-security messages. Mirrors the phone-side screen. */
export const NEVER_CAPTURE = /\b(otp|one[- ]?time|verification|verify|passcode|password|pin|code is|login|log[- ]in|sign[- ]in|reset|authenticat\w*|security code)\b/i;
export const INCOMING = /\b(?:received|credited|deposited)\b/i;
export const OUTGOING = /\b(?:debited|sent|paid|transferred|withdrawn|withdrawal|purchase|airtime)\b/i;
export const OK_STATUS = /^(complete|completed|success|successful)$/;

export interface SmsExtraction {
  parseStatus: 'extracted' | 'review';
  reviewReason: string | null;
  provider: 'cbe' | 'telebirr' | null;
  reference: string | null;
  amountMinor: number | null;
  currency: string | null;
  accountRef: string | null;
  direction: 'incoming' | 'outgoing' | null;
  statusWord: string | null;
  occurredAt: string | null;
}

export function extractSms(body: string, senderProvider: 'cbe' | 'telebirr' | null = null): SmsExtraction {
  // Links (the CBE digital receipt, feedback) are never read and never a source of a reference: the text without them is extracted.
  const r = extractReceipt(body.replace(/https?:\/\/\S+|\bwww\.\S+/gi, ' '));
  const inc = INCOMING.test(body);
  const out = OUTGOING.test(body);
  const direction = inc === out ? null : inc ? 'incoming' : 'outgoing';
  const ref = r.reference ? normalizeReference(r.reference) : null;
  const reference = ref && !isUnresolvedReference(ref) && !r.conflict ? ref : null;
  const read = r.provider === 'cbe' || r.provider === 'telebirr' ? r.provider : null;
  const provider = read ?? senderProvider;
  // Genuine CBE / Telebirr structure (MC-FINAL-SMS-006): the principal amount comes from the "You have received" clause, never from
  // the balance, and the receiving-account suffix only when the SMS prints one (a Telebirr receiving account is never inferred).
  const genuine = provider ? parseMerchantSms(body, provider) : null;
  const principal = genuine?.amountMinor ?? null;
  const directionOut = genuine?.direction ?? direction;
  // The labelled transaction number of a genuine Telebirr SMS wins over a number the generic reader may pick from the text.
  const labelled = genuine?.reference && !isUnresolvedReference(genuine.reference) ? genuine.reference : null;
  const referenceOut = labelled ?? reference;
  const missing = [
    !provider && 'provider_unknown',
    read && senderProvider && read !== senderProvider && 'provider_conflict',
    !referenceOut && 'reference_missing_or_ambiguous',
    !(principal ?? r.amountMinor) && 'amount_missing',
    r.amountMinor && !principal && r.currency !== 'ETB' && 'currency_not_etb',
    directionOut === null && 'direction_unclear',
    directionOut === 'outgoing' && 'not_incoming',
    r.status && !OK_STATUS.test(r.status) && `status_${r.status}`,
    r.reasons.includes('amount_inconsistent') && 'amount_inconsistent',
  ].filter(Boolean) as string[];
  return {
    parseStatus: missing.length ? 'review' : 'extracted',
    reviewReason: missing.join(',') || null,
    provider,
    reference: referenceOut,
    amountMinor: principal ?? r.amountMinor ?? null,
    currency: principal ? 'ETB' : (r.currency ?? null), // the genuine parser reads ETB/Birr amounts only
    accountRef: genuine?.receiverSuffix ?? (r.receiverSuffix && /^[0-9]{2,6}$/.test(r.receiverSuffix) ? r.receiverSuffix : null),
    direction: directionOut,
    statusWord: r.status ?? null,
    occurredAt: r.occurredAt ?? null,
  };
}

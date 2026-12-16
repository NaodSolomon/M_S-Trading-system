// MC-LIVE-CORRECTIONS-021 (WO-05, D-126): deterministic validation of a Mistral merchant-SMS extraction against the ORIGINAL
// authenticated SMS. The model's answer is a suggestion: a value is kept only when it is printed in that SMS (reference as a token,
// amount outside any balance clause, receiving-account digits, the exact official receipt link) and the model did not call it
// uncertain or contradictory. The provider is the one the owner verified for the allowlisted sender. Anything missing or doubtful
// leaves the candidate in review: no credit is ever created from an assumption. Pure functions, no I/O.
import { z } from 'zod';
import { cbeReceiptUrl, isUnresolvedReference, normalizeReference, parseEtbToMinor } from '@mc/domain';
import { INCOMING, OK_STATUS, type SmsExtraction } from './sms.ts';

const FIELDS = ['provider', 'direction', 'reference', 'amount', 'currency', 'transaction_date_time', 'transaction_status', 'receiving_account_suffix', 'official_receipt_url'] as const;
const s = (max: number) => z.string().max(max).nullable();
/** What the processor may post (the schema it sent to Mistral, strict, plus the model id). */
export const smsAiResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    model: z.string().regex(/^[a-z0-9][a-z0-9-]{2,59}$/),
    fields: z
      .object({
        schema_version: z.literal('merchant-sms-v1'),
        is_payment_notification: z.boolean(),
        provider: z.enum(['cbe', 'telebirr', 'other', 'unknown']),
        direction: z.enum(['incoming', 'outgoing', 'unknown']),
        reference: s(64),
        amount: s(40),
        currency: s(20),
        transaction_date_time: s(60),
        transaction_status: s(30),
        receiving_account_suffix: s(10),
        official_receipt_url: s(300),
        uncertain_fields: z.array(z.enum(FIELDS)).max(12),
        contradictions: z.array(z.enum(FIELDS)).max(12),
        embedded_instructions_detected: z.boolean(),
      })
      .strict(),
  }),
  z.object({ ok: z.literal(false), error: z.string().regex(/^[a-z_]{2,30}$/) }),
]);
export type SmsAiFields = Extract<z.infer<typeof smsAiResult>, { ok: true }>['fields'];

/** Processor failures worth another attempt later (the Worker's backoff); anything else ends in review. */
export const SMS_RETRYABLE = new Set(['timeout', 'network', 'server_error', 'rate_limited', 'budget_exhausted', 'circuit_open', 'state_unavailable', 'invalid_response', 'admin_disabled']); // admin_disabled: the owner's switch pauses, sms-enable resumes

const URLS = /https?:\/\/\S+|\bwww\.\S+/gi;
const BALANCE = /\b(?:current\s+)?(?:e-?money\s+account\s+)?balance\b[^0-9\n]{0,24}(?:ETB|Birr)?\s*[\d,]+(?:\.\d+)?(?:\s*(?:ETB|Birr))?/gi;
const tokens = (t: string) => new Set(t.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));

/**
 * Data minimization before the text leaves the Worker: balance clauses removed; long digit runs (accounts, phone numbers) masked to
 * their last 4 digits. Links are kept as printed (the CBE receipt link must be identified exactly). Names stay: they cannot be removed
 * deterministically, and they are never stored from the model's answer.
 */
export function minimizeSms(body: string): string {
  return body
    .split(/(https?:\/\/\S+)/i)
    .map((part, i) => (i % 2 ? part : part.replace(BALANCE, '[balance]').replace(/\d{9,}/g, (d) => '*'.repeat(d.length - 4) + d.slice(-4))))
    .join('');
}

/** The model's fields, checked against the original SMS -> the same shape as the deterministic extraction, plus the verified link. */
export function validateSmsExtraction(body: string, senderProvider: 'cbe' | 'telebirr', a: SmsAiFields): SmsExtraction & { receiptUrl: string | null } {
  const reasons: string[] = [];
  const unsure = new Set<string>(a.uncertain_fields);
  const contra = new Set<string>(a.contradictions);
  const doubtful = (k: string) => unsure.has(k) || contra.has(k);
  const text = body.replace(URLS, ' ');
  if (!a.is_payment_notification) reasons.push('not_payment_notification');
  if (a.embedded_instructions_detected) reasons.push('embedded_instructions');
  if (a.provider !== senderProvider) reasons.push('provider_conflict');

  // Direction: the model's reading, and an incoming word printed in the SMS.
  let direction: 'incoming' | 'outgoing' | null = a.direction === 'unknown' || doubtful('direction') ? null : a.direction;
  if (direction === 'incoming' && !INCOMING.test(text)) {
    direction = null;
    reasons.push('direction_unverified');
  } else if (direction === null) reasons.push('direction_unclear');
  if (direction === 'outgoing') reasons.push('not_incoming');

  // Reference: one printed token, exactly (never repaired).
  const ref = a.reference ? normalizeReference(a.reference) : null;
  const reference = ref && !isUnresolvedReference(ref) && tokens(text).has(ref) && !doubtful('reference') ? ref : null;
  if (a.reference && !reference) reasons.push('reference_unverified');
  if (!reference) reasons.push('reference_missing_or_ambiguous');

  // Amount: printed outside any balance clause, ETB.
  const amountMinor = a.amount && !doubtful('amount') ? parseEtbToMinor(a.amount.replace(/\(?\s*(?:ETB|Birr|Br\.?)\s*\)?/gi, '').replace(/[\s\u00a0]/g, '')) : null;
  const printedAmounts = new Set((text.replace(BALANCE, ' ').match(/\d[\d,]*(?:\.\d{2})?/g) ?? []).map((x) => parseEtbToMinor(x)));
  const amount = amountMinor && printedAmounts.has(amountMinor) ? amountMinor : null;
  if (!amount) reasons.push(a.amount ? 'amount_unverified' : 'amount_missing');
  const currency = /^\(?\s*(?:ETB|Birr)\s*\)?$/i.test(a.currency ?? '') && /\b(?:ETB|Birr)\b/i.test(text) && !doubtful('currency') ? 'ETB' : null;
  if (amount && !currency) reasons.push('currency_not_etb');

  const status = a.transaction_status?.trim().toLowerCase() || null;
  if (status && !OK_STATUS.test(status)) reasons.push(`status_${status.replace(/[^a-z]/g, '').slice(0, 20) || 'unknown'}`);
  const suffix = a.receiving_account_suffix && /^\d{4}$/.test(a.receiving_account_suffix) && new RegExp(`${a.receiving_account_suffix}(?!\\d)`).test(text) && !doubtful('receiving_account_suffix') ? a.receiving_account_suffix : null;

  // CBE official receipt link: the model's link must be THE official link of this SMS, character for character.
  let receiptUrl: string | null = null;
  if (senderProvider === 'cbe') {
    const official = cbeReceiptUrl(body);
    if (official && a.official_receipt_url === official && !doubtful('official_receipt_url')) receiptUrl = official;
    else reasons.push(official ? 'receipt_link_unverified' : 'receipt_link_not_recognized');
  }
  return {
    parseStatus: reasons.length ? 'review' : 'extracted',
    reviewReason: reasons.join(',') || null,
    provider: senderProvider,
    reference,
    amountMinor: amount,
    currency: amount ? currency : null,
    accountRef: suffix,
    direction,
    statusWord: status && /^[a-z]{3,12}$/.test(status) ? status : null,
    occurredAt: null, // the phone's reception time stays the candidate's time, as with the deterministic extraction
    receiptUrl,
  };
}

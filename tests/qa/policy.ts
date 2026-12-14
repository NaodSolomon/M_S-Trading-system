// MC-INTEGRATION-006C — isolated QA harness: the pure parts (no I/O).
// TEST-ONLY. Nothing here is imported by the Worker, the receipt processor or the bot. The restricted manifest is
// read by the harness (tests/qa/dataset.ts) and only these derived values reach the system under test:
//   - the receipt file bytes (as a Telegram document),
//   - device credit events produced by `adaptEvent` (signed like the Android app signs them),
//   - admin /approve and /reject commands issued by the simulated reviewer below.
// Expected outcomes are never passed in; `canonical()` maps what happened to the contract's vocabulary afterwards.
import { normalizeReference, parseEtbToMinor } from '@mc/domain';

// ---- Restricted manifest shapes (schema_version 2) ----
export interface QaDocument {
  amount_minor: number;
  receiver: string;
  payer: string;
  status: string;
  currency: string;
  date: string;
  reference: string;
  omit?: string[];
}
export interface QaEvent {
  event_id: string;
  offset_seconds: number;
  origin: string;
  sender_alias: string;
  device_id: string;
  envelope_valid: boolean;
  test_signature_state: string;
  replayed_request: boolean;
  raw_sms: string;
}
export type QaLedgerRecord = Omit<QaDocument, 'omit'> & { direction?: string };
export type QaLedger = QaLedgerRecord | { initial: 'UNAVAILABLE'; after_recovery: QaLedgerRecord } | null;
export interface QaRun {
  run_id: string;
  case_id: string;
  format: string;
  filename: string;
  sha256: string | null;
  order_context: { order_id: string; pricing_profile: 'A' | 'S'; required_amount_minor: number; verified_affiliate: boolean; untrusted_affiliate_claim?: boolean };
  family_payload: { document: QaDocument; incoming_events: QaEvent[]; mock_ledger: QaLedger; scenario: string; expected: string };
}
export interface QaManifest {
  target_receiver: string;
  clock: string;
  eligible_period: { start: string; end: string };
  pricing_profiles: Record<string, { required_amount_minor: number }>;
  runs: QaRun[];
}

// ---- Test-boundary encodings (documented in docs/runbooks/interactive-receipt-qa.md) ----
/**
 * Fictional references contain hyphens ("QA-B-C01-A"), which production normalization rejects on purpose (D02/D03).
 * The harness removes the hyphens on BOTH sides (customer entry and device event) so the claim and the credit can
 * meet; dataset.ts asserts the encoding is collision-free for the whole manifest. Production rules are unchanged.
 */
export const qaReference = (ref: string) => normalizeReference(ref.replace(/-/g, ''));
/** Fictional parties -> account suffixes the device contract accepts ([0-9]{2,6}). Only the target is configured. */
export const QA_SUFFIX: Record<string, string> = { 'QA-MERCHANT-01': '0101', 'QA-PAYER-01': '0001', 'QA-OTHER-99': '0999' };
export const QA_RECEIVING_ACCOUNTS = 'cbe:0101,telebirr:0101';
export const QA_TEMPLATES = { cbe: 'qa-lab-bank-v1', telebirr: 'qa-lab-wallet-v1' } as const;
/** The B formats are the fictional bank, the W formats the fictional wallet; the customer picks the matching button. */
export const familyProvider = (format: string) => (format.startsWith('B') ? 'cbe' : 'telebirr') as 'cbe' | 'telebirr';
/** The Android receiver's sender allowlist, modelled for the fictional senders. */
const TRUSTED_SENDERS: Record<string, string[]> = { TEST_BRIDGE: ['QA_BANK', 'QA_WALLET'] };
/** Contract §2: "C36 starts unavailable and restores after_recovery at t+10 seconds" (not a field in the JSON). */
export const LEDGER_RECOVERY_S = 10;

const SMS = /^\[QA FIXTURE - NOT A BANK MESSAGE\] LAB (BANK|WALLET) \| Credit notice \| ETB ([\d,]+\.\d{2}) \| From (\S+) \| To (\S+) \| Ref (\S+) \| At (\S+) \| Order (\S+?)\.?$/;

export interface DeviceCredit {
  eventId: string;
  type: 'credit';
  provider: 'cbe' | 'telebirr';
  reference: string;
  timeSource: 'message';
  amountMinor: number;
  currency: 'ETB';
  accountRef: string;
  payerHint: string | null;
  templateId: string;
  synthetic: true;
  occurredAt: string;
}
export type Adapted =
  | { action: 'drop'; reason: 'untrusted_sender' | 'invalid_envelope' | 'unparsed' }
  | { action: 'send'; event: DeviceCredit; signature: 'valid' | 'invalid'; replay: boolean };

/**
 * One manifest event -> what the merchant phone would do with it. The raw SMS, ids and flags are used as given;
 * nothing is corrected or invented. An untrusted sender never leaves the phone (sender allowlist), so the backend
 * cannot see it at all.
 */
export function adaptEvent(ev: QaEvent): Adapted {
  if (!(TRUSTED_SENDERS[ev.origin] ?? []).includes(ev.sender_alias)) return { action: 'drop', reason: 'untrusted_sender' };
  if (!ev.envelope_valid) return { action: 'drop', reason: 'invalid_envelope' };
  const m = SMS.exec(ev.raw_sms);
  const amountMinor = m && parseEtbToMinor(m[2]!);
  const reference = m && qaReference(m[5]!);
  const at = m ? Date.parse(m[6]!) : NaN;
  if (!m || !amountMinor || !reference || Number.isNaN(at)) return { action: 'drop', reason: 'unparsed' };
  const provider = m[1] === 'BANK' ? 'cbe' : 'telebirr';
  return {
    action: 'send',
    signature: ev.test_signature_state === 'VALID_TEST' ? 'valid' : 'invalid',
    replay: ev.replayed_request,
    event: {
      eventId: ev.event_id,
      type: 'credit',
      provider,
      reference,
      timeSource: 'message',
      amountMinor,
      currency: 'ETB',
      accountRef: QA_SUFFIX[m[4]!] ?? '9999',
      payerHint: QA_SUFFIX[m[3]!] ?? null,
      templateId: QA_TEMPLATES[provider],
      synthetic: true,
      occurredAt: new Date(at).toISOString(),
    },
  };
}

// ---- Independent mock ledger (stands in for the merchant statement a reviewer checks) ----
export type LedgerView = { state: 'none' } | { state: 'unavailable' } | { state: 'record'; record: QaLedgerRecord };
export function ledgerAt(ledger: QaLedger, secondsSinceUpload: number): LedgerView {
  if (ledger === null) return { state: 'none' };
  if ('initial' in ledger) return secondsSinceUpload < LEDGER_RECOVERY_S ? { state: 'unavailable' } : { state: 'record', record: ledger.after_recovery };
  return { state: 'record', record: ledger };
}

// ---- Simulated authorized reviewer ----
/** What the customer's own receipt says (read by the processor, or typed by the customer where it could not). */
export interface Declared {
  reference: string | null; // QA-encoded
  amountMinor: number | null;
  receiver: string | null;
  status: string | null;
}
export interface ReviewInput {
  priceMinor: number;
  target: string;
  now: number;
  expiresAt: number;
  declared: Declared;
  /** Trusted credit recorded by the Worker under the declared provider + reference, if any. */
  credit: { amount_minor: number; status: string } | null;
  untrustedSeen: number;
  ledger: LedgerView;
}
export type Reason =
  | 'need_information'
  | 'failed'
  | 'wrong_receiver'
  | 'ledger_unavailable'
  | 'awaiting_evidence'
  | 'untrusted_only'
  | 'reference_mismatch'
  | 'amount_disagreement'
  | 'underpaid'
  | 'overpaid'
  | 'duplicate'
  | 'expired_no_evidence'
  | 'verified';
export type Decision = { decision: 'accept' | 'reject' | 'review' | 'pending' | 'need_information'; reason: Reason };

const NEGATIVE_STATUS = /^(failed|declined|reversed|cancell?ed|pending)$/i;

/**
 * The checks an authorized reviewer makes before /approve, as one deterministic rule list. Only an exact, independently
 * confirmed payment of the order's own price is accepted; everything else is held, routed to review, or rejected.
 * A missing ledger record is never treated as proof of non-payment: the claim stays pending until the configured
 * expiry (the manifest's eligibility end).
 */
export function review(i: ReviewInput): Decision {
  const rec = i.ledger.state === 'record' ? i.ledger.record : null;
  if (!i.declared.reference) return { decision: 'need_information', reason: 'need_information' };
  if (rec?.status && NEGATIVE_STATUS.test(rec.status) && !i.credit) return { decision: 'reject', reason: 'failed' };
  if (i.declared.status && NEGATIVE_STATUS.test(i.declared.status) && !i.credit) return { decision: 'reject', reason: 'failed' };
  if (i.declared.receiver && i.declared.receiver !== i.target) return { decision: 'reject', reason: 'wrong_receiver' };
  if (i.credit?.status === 'allocated') return { decision: 'reject', reason: 'duplicate' };
  if (i.ledger.state === 'unavailable') return { decision: 'pending', reason: 'ledger_unavailable' };
  // A ledger record only speaks for this order when it names our receiver as completed.
  const forUs = rec && rec.receiver === i.target && /^completed$/i.test(rec.status) ? rec : null;
  if (forUs && qaReference(forUs.reference) !== i.declared.reference) return { decision: 'reject', reason: 'reference_mismatch' };
  if (!i.credit) {
    if (i.now >= i.expiresAt) return { decision: 'reject', reason: i.untrustedSeen ? 'untrusted_only' : 'expired_no_evidence' };
    return { decision: 'pending', reason: i.untrustedSeen ? 'untrusted_only' : 'awaiting_evidence' };
  }
  if (!forUs) return i.now >= i.expiresAt ? { decision: 'reject', reason: 'expired_no_evidence' } : { decision: 'pending', reason: 'awaiting_evidence' };
  if (i.credit.amount_minor !== forUs.amount_minor) return { decision: 'reject', reason: 'amount_disagreement' };
  if (i.declared.amountMinor !== null && i.declared.amountMinor !== i.credit.amount_minor) return { decision: 'reject', reason: 'amount_disagreement' };
  if (i.credit.amount_minor < i.priceMinor) return { decision: 'reject', reason: 'underpaid' };
  if (i.credit.amount_minor > i.priceMinor) return { decision: 'review', reason: 'overpaid' };
  return { decision: 'accept', reason: 'verified' };
}

export const CANONICAL = [
  'ACCEPT',
  'ACCEPT_ONCE',
  'PENDING_THEN_ACCEPT',
  'PENDING_THEN_REJECT',
  'WRONG_AMOUNT',
  'AMOUNT_MISMATCH',
  'WRONG_RECEIVER',
  'UNTRUSTED_EVENT',
  'DUPLICATE',
  'OVERPAYMENT_REVIEW',
  'REFERENCE_MISMATCH',
  'FAILED',
  'NEED_INFORMATION',
] as const;
export type Canonical = (typeof CANONICAL)[number] | 'PENDING' | 'SETUP_ERROR';

/** Maps what happened (decision timeline + grants) to the contract's vocabulary. Never sees the expected label. */
export function canonical(timeline: Decision[], grants: number, untrustedSeen: number): Canonical {
  const last = timeline.at(-1);
  if (!last) return 'PENDING';
  if (last.decision === 'accept') {
    if (grants !== 1) return 'SETUP_ERROR';
    if (untrustedSeen) return 'ACCEPT_ONCE';
    return timeline.slice(0, -1).some((d) => d.decision === 'pending') ? 'PENDING_THEN_ACCEPT' : 'ACCEPT';
  }
  const byReason: Partial<Record<Reason, Canonical>> = {
    need_information: 'NEED_INFORMATION',
    failed: 'FAILED',
    wrong_receiver: 'WRONG_RECEIVER',
    untrusted_only: 'UNTRUSTED_EVENT',
    reference_mismatch: 'REFERENCE_MISMATCH',
    amount_disagreement: 'AMOUNT_MISMATCH',
    underpaid: 'WRONG_AMOUNT',
    overpaid: 'OVERPAYMENT_REVIEW',
    duplicate: 'DUPLICATE',
    expired_no_evidence: 'PENDING_THEN_REJECT',
  };
  return last.decision === 'pending' ? 'PENDING' : (byReason[last.reason] ?? 'PENDING');
}

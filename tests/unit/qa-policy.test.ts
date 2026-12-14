// MC-INTEGRATION-006C: the QA harness's pure parts (event adapter, mock ledger, simulated reviewer, label mapping)
// on invented, contract-shaped values. The restricted dataset is never read here.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adaptEvent, canonical, ledgerAt, qaReference, review, type QaEvent, type ReviewInput } from '../qa/policy.ts';

const sms = (kind: 'BANK' | 'WALLET', etb: string, ref: string, to = 'QA-MERCHANT-01') =>
  `[QA FIXTURE - NOT A BANK MESSAGE] LAB ${kind} | Credit notice | ETB ${etb} | From QA-PAYER-01 | To ${to} | Ref ${ref} | At 2026-12-12T14:00:00+03:00 | Order QA-ORDER-X-01.`;
const ev = (p: Partial<QaEvent> = {}): QaEvent => ({
  event_id: 'EV-T-0001-1',
  offset_seconds: 0,
  origin: 'TEST_BRIDGE',
  sender_alias: 'QA_BANK',
  device_id: 'QA-DEVICE-TARGET',
  envelope_valid: true,
  test_signature_state: 'VALID_TEST',
  replayed_request: false,
  raw_sms: sms('BANK', '3,000.00', 'QA-T-0001'),
  ...p,
});
const rec = (p: Record<string, unknown> = {}) => ({ amount_minor: 300000, receiver: 'QA-MERCHANT-01', payer: 'QA-PAYER-01', status: 'COMPLETED', currency: 'ETB', date: '2026-12-12T14:00:00+03:00', reference: 'QA-T-0001', ...p });
const base: ReviewInput = {
  priceMinor: 300000,
  target: 'QA-MERCHANT-01',
  now: 0,
  expiresAt: 1000,
  declared: { reference: 'QAT0001', amountMinor: 300000, receiver: 'QA-MERCHANT-01', status: 'completed' },
  credit: { amount_minor: 300000, status: 'available' },
  untrustedSeen: 0,
  ledger: { state: 'record', record: rec() },
};

describe('QA event adapter (merchant phone model)', () => {
  it('a trusted test-bridge SMS becomes one device credit event; ids, amount and time are kept as given', () => {
    const e = ev();
    const before = JSON.stringify(e);
    const a = adaptEvent(e);
    expect(a).toEqual({
      action: 'send',
      signature: 'valid',
      replay: false,
      event: { eventId: 'EV-T-0001-1', type: 'credit', provider: 'cbe', reference: 'QAT0001', timeSource: 'message', amountMinor: 300000, currency: 'ETB', accountRef: '0101', payerHint: '0001', templateId: 'qa-lab-bank-v1', synthetic: true, occurredAt: '2026-12-12T11:00:00.000Z' },
    });
    expect(JSON.stringify(e)).toBe(before); // the manifest object is never rewritten
    expect(adaptEvent(ev({ sender_alias: 'QA_WALLET', raw_sms: sms('WALLET', '3,298.80', 'QA-W-C20-S') }))).toMatchObject({ event: { provider: 'telebirr', amountMinor: 329880 } });
  });
  it('a personal sender never leaves the phone, even with a valid envelope and an identical body', () => {
    expect(adaptEvent(ev({ origin: 'PERSONAL_SMS', sender_alias: 'QA_PERSON' }))).toEqual({ action: 'drop', reason: 'untrusted_sender' });
    expect(adaptEvent(ev({ sender_alias: 'QA_PERSON' }))).toEqual({ action: 'drop', reason: 'untrusted_sender' });
  });
  it('invalid envelopes and unparseable bodies are dropped; signature and replay flags are carried, not corrected', () => {
    expect(adaptEvent(ev({ envelope_valid: false }))).toEqual({ action: 'drop', reason: 'invalid_envelope' });
    expect(adaptEvent(ev({ raw_sms: 'hello' }))).toEqual({ action: 'drop', reason: 'unparsed' });
    expect(adaptEvent(ev({ test_signature_state: 'INVALID_TEST' }))).toMatchObject({ action: 'send', signature: 'invalid' });
    expect(adaptEvent(ev({ replayed_request: true }))).toMatchObject({ action: 'send', replay: true });
  });
  it('an unconfigured receiver keeps an unknown account suffix (never the target)', () => {
    expect(adaptEvent(ev({ raw_sms: sms('BANK', '3,000.00', 'QA-T-0001', 'QA-SOMEONE') }))).toMatchObject({ event: { accountRef: '9999' } });
  });
  it('reference encoding removes hyphens only; production normalization still rejects the printed form', () => {
    expect(qaReference('QA-B-C01-A')).toBe('QABC01A');
    expect(qaReference('QA-UNMATCHED-10-S-W')).toBe('QAUNMATCHED10SW');
  });
});

describe('mock ledger', () => {
  it('null is "no confirmed record", not proof of failure; an outage recovers at t+10 s', () => {
    expect(ledgerAt(null, 0)).toEqual({ state: 'none' });
    const outage = { initial: 'UNAVAILABLE' as const, after_recovery: rec() };
    expect(ledgerAt(outage, 9)).toEqual({ state: 'unavailable' });
    expect(ledgerAt(outage, 10)).toEqual({ state: 'record', record: rec() });
  });
});

describe('simulated reviewer', () => {
  const r = (p: Partial<ReviewInput>) => review({ ...base, ...p });
  it('accepts only an exact, independently confirmed payment of the order price', () => {
    expect(r({})).toEqual({ decision: 'accept', reason: 'verified' });
  });
  it.each<[string, Partial<ReviewInput>, string, string]>([
    ['no reference on the receipt', { declared: { ...base.declared, reference: null } }, 'need_information', 'need_information'],
    ['ledger says failed, no credit', { credit: null, ledger: { state: 'record', record: rec({ status: 'FAILED' }) } }, 'reject', 'failed'],
    ['receipt names another receiver', { declared: { ...base.declared, receiver: 'QA-OTHER-99' } }, 'reject', 'wrong_receiver'],
    ['credit already allocated (replay)', { credit: { amount_minor: 300000, status: 'allocated' } }, 'reject', 'duplicate'],
    ['ledger unavailable', { ledger: { state: 'unavailable' } }, 'pending', 'ledger_unavailable'],
    ['ledger names a different reference', { credit: null, ledger: { state: 'record', record: rec({ reference: 'QA-T-9999' }) } }, 'reject', 'reference_mismatch'],
    ['no credit yet, before expiry', { credit: null, ledger: { state: 'none' } }, 'pending', 'awaiting_evidence'],
    ['no credit at expiry', { credit: null, ledger: { state: 'none' }, now: 1000 }, 'reject', 'expired_no_evidence'],
    ['only an untrusted message, at expiry', { credit: null, ledger: { state: 'none' }, untrustedSeen: 1, now: 1000 }, 'reject', 'untrusted_only'],
    ['payer-side record to someone else is not evidence for us', { credit: null, ledger: { state: 'record', record: rec({ receiver: 'QA-OTHER-99' }) } }, 'pending', 'awaiting_evidence'],
    ['credit and ledger disagree', { credit: { amount_minor: 270000, status: 'available' } }, 'reject', 'amount_disagreement'],
    ['receipt claims more than the evidence', { declared: { ...base.declared, amountMinor: 300000 }, credit: { amount_minor: 270000, status: 'available' }, ledger: { state: 'record', record: rec({ amount_minor: 270000 }) } }, 'reject', 'amount_disagreement'],
    ['honest underpayment', { priceMinor: 330000 }, 'reject', 'underpaid'],
    ['overpayment goes to review, never auto-accepted', { declared: { ...base.declared, amountMinor: 330000 }, credit: { amount_minor: 330000, status: 'available' }, ledger: { state: 'record', record: rec({ amount_minor: 330000 }) } }, 'review', 'overpaid'],
  ])('%s', (_n, p, decision, reason) => {
    expect(r(p)).toEqual({ decision, reason });
  });
});

describe('canonical label mapping (never sees the expected label)', () => {
  const d = (decision: string, reason: string) => ({ decision, reason }) as Parameters<typeof canonical>[0][number];
  it('maps decision timelines to the contract vocabulary', () => {
    expect(canonical([d('accept', 'verified')], 1, 0)).toBe('ACCEPT');
    expect(canonical([d('pending', 'awaiting_evidence'), d('accept', 'verified')], 1, 0)).toBe('PENDING_THEN_ACCEPT');
    expect(canonical([d('pending', 'untrusted_only'), d('accept', 'verified')], 1, 1)).toBe('ACCEPT_ONCE');
    expect(canonical([d('pending', 'awaiting_evidence'), d('reject', 'expired_no_evidence')], 0, 0)).toBe('PENDING_THEN_REJECT');
    expect(canonical([d('reject', 'overpaid')], 0, 0)).toBe('OVERPAYMENT_REVIEW');
    expect(canonical([d('accept', 'verified')], 2, 0)).toBe('SETUP_ERROR'); // two grants is never a pass
    expect(canonical([], 0, 0)).toBe('PENDING');
  });
});

describe('restricted data isolation', () => {
  it('no Worker, processor or domain source refers to the restricted QA dataset', () => {
    const root = join(import.meta.dirname, '..', '..');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (['node_modules', '.wrangler', '.venv', '.cache'].includes(f)) continue; // git-ignored tool and model caches
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|mjs|js|json|toml)$/.test(f) && /private-qa|test_data_with_sha256|fixture_audit|SMS_Fixture_Contract/.test(readFileSync(p, 'utf8'))) hits.push(p);
      }
    };
    for (const d of ['apps/worker/src', 'services/receipt-processor', 'packages']) walk(join(root, d));
    expect(hits).toEqual([]);
  });
});

// MC-INTEGRATION-006C: the isolated QA harness end to end on INVENTED contract-shaped scenarios (not the restricted
// dataset) with a stub reader. Real Worker routes, real bot conversation, signed device events, mock Telegram only.
import { describe, expect, it } from 'vitest';
import { runScenario, type Reader } from '../qa/harness.ts';
import { identify, type Dataset } from '../qa/dataset.ts';
import type { QaEvent, QaLedger, QaManifest, QaRun } from '../qa/policy.ts';
import { mockTelegram } from '../helpers/env.ts';

const M: QaManifest = {
  target_receiver: 'QA-MERCHANT-01',
  clock: '2026-12-14T09:00:00+03:00',
  eligible_period: { start: '2026-12-12T00:00:00+03:00', end: '2026-12-19T23:59:59+03:00' },
  pricing_profiles: { A: { required_amount_minor: 300000 }, S: { required_amount_minor: 330000 } },
  runs: [],
};
const ETB = (minor: number) => (minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
const doc = (ref: string, amount: number, p: Record<string, unknown> = {}) => ({ amount_minor: amount, receiver: 'QA-MERCHANT-01', payer: 'QA-PAYER-01', status: 'COMPLETED', currency: 'ETB', date: '2026-12-12T14:00:00+03:00', reference: ref, ...p });
const event = (id: string, ref: string, amount: number, p: Partial<QaEvent> = {}): QaEvent => ({
  event_id: id,
  offset_seconds: 0,
  origin: 'TEST_BRIDGE',
  sender_alias: 'QA_WALLET',
  device_id: 'QA-DEVICE-TARGET',
  envelope_valid: true,
  test_signature_state: 'VALID_TEST',
  replayed_request: false,
  raw_sms: `[QA FIXTURE - NOT A BANK MESSAGE] LAB WALLET | Credit notice | ETB ${ETB(amount)} | From QA-PAYER-01 | To QA-MERCHANT-01 | Ref ${ref} | At 2026-12-12T14:00:00+03:00 | Order QA-ORDER-T.`,
  ...p,
});
function run(profile: 'A' | 'S', ref: string, events: QaEvent[], ledger: QaLedger, scenario = 'match', d: Record<string, unknown> = {}): QaRun {
  const price = profile === 'A' ? 300000 : 330000;
  return {
    run_id: 'T',
    case_id: 'T',
    format: 'W2',
    filename: 'aaaaaaaa-test.png',
    sha256: null,
    order_context: { order_id: 'QA-ORDER-T', pricing_profile: profile, required_amount_minor: price, verified_affiliate: profile === 'A' },
    family_payload: { document: doc(ref, price, d), incoming_events: events, mock_ledger: ledger, scenario, expected: 'NOT-READ-BY-THE-HARNESS' },
  };
}
const unreadable: Reader = { read: async () => ({ ok: true, fields: { status: 'completed' } }) };
const go = (r: QaRun, lang: 'en' | 'am' = 'en') => runScenario(M, r, { lang, reader: unreadable, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), fileType: 'png', sendAs: 'document' });

describe('QA harness (WO-M130..M135, M138)', () => {
  it('matched trusted event + confirmed ledger: one simulated entitlement (mock invite only)', async () => {
    const r = await go(run('S', 'QA-T-ACC-01', [event('EV-T-ACC-1', 'QA-T-ACC-01', 330000)], doc('QA-T-ACC-01', 330000)));
    expect(r.actual).toBe('ACCEPT');
    expect(r.grants).toBe(1);
    expect(r.testEntitlement).toMatch(/^SIMULATED entitlement: mock invite https:\/\/t\.me\/\+mock/);
    expect(r.layers.customerCorrection).toContain('printed reference rejected by production normalization; QA encoding typed');
    expect(mockTelegram.calls.every((c) => !String(c.params.invite_link ?? '').startsWith('https://t.me/+') || String(c.params.invite_link).includes('mock'))).toBe(true);
  }, 30_000);

  it('empty event array: nothing is injected; a null ledger keeps the claim pending until the configured expiry', async () => {
    const r = await go(run('A', 'QA-T-NONE-1', [], null));
    expect(r.events).toEqual([]);
    expect(r.decisions.map((d) => d.decision)).toEqual(['pending', 'reject']);
    expect(r.decisions.at(-1)?.atSeconds).toBe('expiry');
    expect(r.actual).toBe('PENDING_THEN_REJECT');
    expect(r.grants).toBe(0);
  }, 30_000);

  it('delayed event (t+10 s) and ledger outage with recovery: pending first, then exactly one grant', async () => {
    const late = await go(run('A', 'QA-T-LATE-1', [event('EV-T-LATE-1', 'QA-T-LATE-1', 300000, { offset_seconds: 10 })], doc('QA-T-LATE-1', 300000)));
    expect(late.decisions.map((d) => [d.atSeconds, d.decision])).toEqual([[0, 'pending'], [10, 'accept']]);
    expect(late.actual).toBe('PENDING_THEN_ACCEPT');
    const outage = await go(run('S', 'QA-T-OUT-1', [event('EV-T-OUT-1', 'QA-T-OUT-1', 330000)], { initial: 'UNAVAILABLE', after_recovery: doc('QA-T-OUT-1', 330000) }));
    expect(outage.ledgerTimeline.map((l) => l.state)).toEqual(['unavailable', 'COMPLETED 3,300 ETB to QA-MERCHANT-01']);
    expect(outage.actual).toBe('PENDING_THEN_ACCEPT');
    expect(outage.grants).toBe(1);
  }, 30_000);

  it('untrusted message plus a later trusted one: the first never reaches the backend; one grant', async () => {
    const personal = event('EV-T-PP-1', 'QA-T-PP-01', 300000, { origin: 'PERSONAL_SMS', sender_alias: 'QA_PERSON' });
    const r = await go(run('A', 'QA-T-PP-01', [personal, event('EV-T-PP-2', 'QA-T-PP-01', 300000, { offset_seconds: 2 })], doc('QA-T-PP-01', 300000)));
    expect(r.events.map((e) => e.adapter)).toEqual(['dropped: untrusted_sender', 'sent (valid signature)']);
    expect(r.actual).toBe('ACCEPT_ONCE');
    expect(r.grants).toBe(1);
  }, 30_000);

  it('a bad test signature is refused by the Worker and creates no credit', async () => {
    const r = await go(run('A', 'QA-T-SIG-1', [event('EV-T-SIG-1', 'QA-T-SIG-1', 300000, { test_signature_state: 'INVALID_TEST' })], doc('QA-T-SIG-1', 300000)));
    expect(r.events[0]?.backend).toMatch(/^401/);
    expect(r.grants).toBe(0);
    expect(r.actual).toBe('PENDING_THEN_REJECT'); // the ledger alone never grants
  }, 30_000);

  it('replay of the same file after acceptance: no second allocation or grant', async () => {
    const r = await go(run('S', 'QA-T-DUP-1', [event('EV-T-DUP-1', 'QA-T-DUP-1', 330000)], doc('QA-T-DUP-1', 330000), 'duplicate'));
    expect(r.actual).toBe('DUPLICATE');
    expect(r.grants).toBe(1);
  }, 30_000);

  it('trusted SMS amount differs from the ledger: held, no grant; Amharic conversation reaches the same decision', async () => {
    const mk = () => run('A', 'QA-T-AMT-1', [event('EV-T-AMT-1', 'QA-T-AMT-1', 270000)], doc('QA-T-AMT-1', 300000));
    const en = await go(mk());
    const am = await go(mk(), 'am');
    expect([en.actual, am.actual]).toEqual(['AMOUNT_MISMATCH', 'AMOUNT_MISMATCH']);
    expect(am.grants).toBe(0);
    expect(am.transcript.filter((m) => m.to === 'customer').some((m) => /[ሀ-፿]/.test(m.text))).toBe(true);
    expect(en.transcript.filter((m) => m.to === 'customer').slice(2).some((m) => /[ሀ-፿]/.test(m.text))).toBe(false);
  }, 60_000);

  it('scenarios are independent: each starts from an empty database', async () => {
    const a = await go(run('S', 'QA-T-IND-1', [event('EV-T-IND-1', 'QA-T-IND-1', 330000)], doc('QA-T-IND-1', 330000)));
    const b = await go(run('S', 'QA-T-IND-1', [event('EV-T-IND-1', 'QA-T-IND-1', 330000)], doc('QA-T-IND-1', 330000)));
    expect([a.actual, b.actual, a.grants, b.grants]).toEqual(['ACCEPT', 'ACCEPT', 1, 1]); // the same event id is new again
  }, 60_000);

  it('the controller refuses unknown, modified and held files (no scenario, no events)', () => {
    const f = { id: 'aaaaaaaa', file: 'aaaaaaaa.png', path: '', type: 'png' as const, bytes: 3, sha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81', run: run('A', 'QA-T-X-1', [], null) };
    const ds = { eligible: [f], held: [{ ...f, id: 'bbbbbbbb', sha256: 'f'.repeat(64) }] } as unknown as Dataset;
    expect(identify(ds, { bytes: new Uint8Array([1, 2, 3]) })).toEqual({ fixture: f });
    expect(identify(ds, { bytes: new Uint8Array([1, 2, 4]) })).toEqual({ refused: 'unknown or modified file: no scenario, no events, no ledger' });
    expect(identify(ds, { id: 'BBBBBBBB' })).toEqual({ refused: 'held fixture: excluded from the baseline campaign' });
    expect(identify(ds, { id: 'cccccccc' })).toEqual({ refused: 'unknown fixture id' });
  });
});

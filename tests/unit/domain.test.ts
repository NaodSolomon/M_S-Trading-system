import { describe, expect, it } from 'vitest';
import {
  completedWindows,
  csvCell,
  evaluateMatch,
  extractReceiptHints,
  maskId,
  normalizeReference,
  parseEtbToMinor,
  priceFor,
  reportWindowAt,
  type MatchContext,
  type MatchCredit,
} from '@mc/domain';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('reference normalization (provisional)', () => {
  it('preserves leading zeros and uppercases', () => {
    expect(normalizeReference(' 00ab12 34cd ')).toBe('00AB1234CD');
  });
  it('rejects punctuation instead of stripping it (no collisions)', () => {
    expect(normalizeReference('AB-123456')).toBeNull();
    expect(normalizeReference('ABC')).toBeNull();
    expect(normalizeReference('A'.repeat(33))).toBeNull();
  });
});

describe('money', () => {
  it('parses whole birr to minor units', () => {
    expect(parseEtbToMinor('3,000')).toBe(300000);
    expect(parseEtbToMinor('3300.00')).toBe(330000);
    expect(parseEtbToMinor('3,30')).toBeNull();
    expect(parseEtbToMinor('-5')).toBeNull();
    expect(parseEtbToMinor('0')).toBeNull();
  });
  it('prices direct 330000 and referral 300000', () => {
    const c = { direct_price_minor: 330000, referral_price_minor: 300000 };
    expect(priceFor(c, false)).toBe(330000);
    expect(priceFor(c, true)).toBe(300000);
  });
});

describe('evaluateMatch', () => {
  const credit: MatchCredit = {
    provider: 'cbe',
    reference_norm: 'FT0012345678',
    amount_minor: 330000,
    currency: 'ETB',
    account_ref: '1234',
    payer_hint: '9876',
    template_id: 'synthetic-cbe-v1',
    synthetic: 1,
    occurred_at: '2026-12-11T10:00:00.000Z',
    status: 'available',
  };
  const claim = { provider: 'cbe' as const, reference_norm: 'FT0012345678', amount_minor: 330000, payer_hint: '9876' };
  const ctx: MatchContext = {
    expectedAmountMinor: 330000,
    enrollmentCreatedAt: '2026-12-11T09:55:00.000Z',
    receivingAccounts: ['cbe:1234'],
    allowedTemplates: ['synthetic-cbe-v1'],
    autoMatchEnabled: true,
    allowSynthetic: true,
    windowHours: 72,
    otherOpenClaimsForReference: 0,
  };

  it('auto only when every condition holds', () => {
    expect(evaluateMatch(claim, credit, ctx)).toEqual({ kind: 'auto' });
  });
  it.each([
    [{ amount_minor: 300000 }, 'amount_mismatch'],
    [{ provider: 'telebirr' }, 'provider_mismatch'],
    [{ currency: 'USD' }, 'currency_mismatch'],
    [{ status: 'allocated' }, 'credit_allocated'],
    [{ status: 'reversed' }, 'credit_reversed'],
  ])('rejects hard mismatch %j', (patch, reason) => {
    const d = evaluateMatch(claim, { ...credit, ...patch }, ctx);
    expect(d.kind).toBe('reject');
    expect(d.kind !== 'auto' && d.reasons).toContain(reason);
  });
  it.each([
    [{ account_ref: '9999' }, {}, 'wrong_or_unknown_account'],
    [{ template_id: 'unknown' }, {}, 'unverified_template'],
    [{ payer_hint: null }, {}, 'payer_not_bound'],
    [{ occurred_at: '2026-12-01T00:00:00.000Z' }, {}, 'outside_payment_window'],
    [{}, { autoMatchEnabled: false }, 'auto_match_disabled'],
    [{}, { allowSynthetic: false }, 'synthetic_credit'],
    [{}, { otherOpenClaimsForReference: 1 }, 'duplicate_claim_for_reference'],
  ])('sends unverified cases to review %j %j', (cPatch, ctxPatch, reason) => {
    const d = evaluateMatch(claim, { ...credit, ...cPatch }, { ...ctx, ...ctxPatch });
    expect(d).toMatchObject({ kind: 'review' });
    expect(d.kind === 'review' && d.reasons).toContain(reason);
  });
  it('claim without payer hint never auto-matches', () => {
    expect(evaluateMatch({ ...claim, payer_hint: null }, credit, ctx).kind).toBe('review');
  });
});

describe('report windows (Addis Ababa 00/06/12/18 = 21/03/09/15 UTC)', () => {
  const t = (s: string) => Date.parse(s);
  it('aligns to UTC 21/03/09/15', () => {
    expect(reportWindowAt(t('2026-12-11T02:59:59.999Z'))).toEqual({ start: t('2026-12-10T21:00:00Z'), end: t('2026-12-11T03:00:00Z') });
    expect(reportWindowAt(t('2026-12-11T03:00:00.000Z')).start).toBe(t('2026-12-11T03:00:00Z'));
    expect(reportWindowAt(t('2026-12-11T14:00:00Z')).start).toBe(t('2026-12-11T09:00:00Z'));
  });
  it('lists completed windows, oldest first, capped', () => {
    const w = completedWindows(t('2026-12-10T21:00:00Z'), t('2026-12-11T10:00:00Z'));
    expect(w.map((x) => new Date(x.start).toISOString())).toEqual(['2026-12-10T21:00:00.000Z', '2026-12-11T03:00:00.000Z']);
    expect(completedWindows(0, t('2026-12-11T10:00:00Z'), 3)).toHaveLength(3);
    expect(completedWindows(t('2026-12-11T09:30:00Z'), t('2026-12-11T10:00:00Z'))).toEqual([]);
  });
});

describe('receipt hints (synthetic fixtures)', () => {
  const fixtures = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'synthetic', 'receipts.json'), 'utf8')) as {
    text: string;
    expect: Record<string, unknown>;
  }[];
  it.each(fixtures)('extracts $expect', ({ text, expect: e }) => {
    expect(extractReceiptHints(text)).toEqual(e);
  });
});

describe('csv and masking', () => {
  it('neutralizes formula injection', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
  });
  it('masks ids', () => {
    expect(maskId('FT0012345678')).toBe('********5678');
  });
});

// WO-044/046/051: analytics values checked against totals computed by hand from a deterministic SYNTHETIC
// dataset (see the comments for each expected number), not just "returns 200".
import { describe, expect, it } from 'vitest';
import { computeAnalytics, type Dataset } from '../../apps/worker/src/analytics/index.ts';
import { addisDayStart, lastCompletedReportDay, rate, resolveRange } from '@mc/domain';

// Reported day: 2026-12-12 in Addis Ababa = [2026-12-11T21:00Z, 2026-12-12T21:00Z).
const DAY = { start: Date.parse('2026-12-11T21:00:00.000Z'), end: Date.parse('2026-12-12T21:00:00.000Z') };
const NOW = Date.parse('2026-12-13T06:00:00.000Z');
const P = (id: string, created_at: string, category: Dataset['participants'][number]['category'], registration_started_at: string | null = null) => ({ id, created_at, category, source_selected_at: category === 'pending' || category === 'legacy' ? null : created_at, registration_started_at });

const ds: Dataset = {
  referencePriceMinor: 330000,
  participants: [
    P('p1', '2026-12-12T08:00:00.000Z', 'influencer1_link', '2026-12-12T08:10:00.000Z'),
    P('p2', '2026-12-11T21:00:00.000Z', 'legacy_influencer1_self'), // first instant of the day: inside (retired answer)
    P('p3', '2026-12-11T20:59:59.999Z', 'influencer2'), // last instant of the previous day: outside
    P('p4', '2026-12-12T12:00:00.000Z', 'client_ads'),
    P('p5', '2026-12-12T15:00:00.000Z', 'pending'), // question not answered
    P('p6', '2026-12-01T10:00:00.000Z', 'legacy'),
    P('p7', '2026-12-12T21:00:00.000Z', 'legacy_organic'), // first instant of the next day: outside
  ],
  enrollments: [
    { id: 'e1', participant_id: 'p1', created_at: '2026-12-12T08:20:00.000Z', price_minor: 300000, status: 'paid', refunded_at: null },
    { id: 'e2', participant_id: 'p2', created_at: '2026-12-11T22:00:00.000Z', price_minor: 300000, status: 'pending_payment', refunded_at: null },
    { id: 'e3', participant_id: 'p3', created_at: '2026-12-12T01:00:00.000Z', price_minor: 300000, status: 'paid', refunded_at: null },
    { id: 'e4', participant_id: 'p4', created_at: '2026-12-12T12:30:00.000Z', price_minor: 330000, status: 'refunded', refunded_at: '2026-12-12T20:00:00.000Z' },
    { id: 'e6', participant_id: 'p6', created_at: '2026-12-01T10:30:00.000Z', price_minor: 330000, status: 'paid', refunded_at: null },
  ],
  claims: [
    { enrollment_id: 'e1', provider: 'cbe', status: 'rejected', created_at: '2026-12-12T08:30:00.000Z', decided_at: '2026-12-12T09:00:00.000Z' },
    { enrollment_id: 'e1', provider: 'cbe', status: 'approved', created_at: '2026-12-12T09:30:00.000Z', decided_at: '2026-12-12T10:00:00.000Z' },
    { enrollment_id: 'e2', provider: 'cbe', status: 'pending', created_at: '2026-12-11T23:00:00.000Z', decided_at: null },
    { enrollment_id: 'e3', provider: 'telebirr', status: 'approved', created_at: '2026-12-12T01:30:00.000Z', decided_at: '2026-12-12T02:00:00.000Z' },
    { enrollment_id: 'e4', provider: 'cbe', status: 'approved', created_at: '2026-12-12T12:45:00.000Z', decided_at: '2026-12-12T13:00:00.000Z' },
    { enrollment_id: 'e6', provider: 'telebirr', status: 'approved', created_at: '2026-12-01T11:00:00.000Z', decided_at: '2026-12-12T20:59:59.999Z' },
  ],
  allocations: [
    { enrollment_id: 'e1', created_at: '2026-12-12T10:00:00.000Z', provider: 'cbe', synthetic: 0, credit_status: 'allocated' },
    { enrollment_id: 'e3', created_at: '2026-12-12T02:00:00.000Z', provider: 'telebirr', synthetic: 0, credit_status: 'allocated' },
    { enrollment_id: 'e4', created_at: '2026-12-12T13:00:00.000Z', provider: 'cbe', synthetic: 0, credit_status: 'allocated' },
    { enrollment_id: 'e6', created_at: '2026-12-12T20:59:59.999Z', provider: 'telebirr', synthetic: 1, credit_status: 'allocated' },
  ],
  invites: [
    { enrollment_id: 'e1', first_at: '2026-12-12T10:05:00.000Z' },
    { enrollment_id: 'e3', first_at: '2026-12-12T02:05:00.000Z' },
    { enrollment_id: 'e4', first_at: '2026-12-12T13:05:00.000Z' },
  ],
  joins: [
    { enrollment_id: 'e1', joined_at: '2026-12-12T10:30:00.000Z' },
    { enrollment_id: 'e3', joined_at: '2026-12-13T05:00:00.000Z' }, // next day
  ],
  revocations: [{ enrollment_id: 'e4', revoked_at: '2026-12-12T20:00:00.000Z' }],
};

describe('period activity', () => {
  const a = computeAnalytics(ds, DAY, {}, NOW);
  it('counts events inside [start, end) only', () => {
    expect(a.activity).toMatchObject({
      newUsers: 4, // p1 p2 p4 p5 (p3, p6, p7 outside)
      newUsersClassified: 2, // p1 p4: the three active sources only
      newUsersPending: 1, // p5: never counted as M_S Trading
      newUsersLegacy: 1, // p2
      registrationStarted: 4, // p1 (explicit), p2 e2, p3 e3, p4 e4 (enrollment time used when no explicit start)
      registrationCompleted: 4, // e1 e2 e3 e4
      claimsSubmitted: 5, // two for e1, one each e2 e3 e4 (e6 claim on Dec 1)
      enrollmentsWithFirstClaim: 4,
      verifiedPayments: 4, // e1 e3 e4 e6 (e6 at the last millisecond)
      verifiedRevenueMinor: 1260000, // 300000 + 300000 + 330000 + 330000
      discountMinor: 60000, // e1 + e3
      discountedEnrollments: 2,
      regularEnrollments: 2,
      rejectedClaims: 1,
      invitationsIssued: 3,
      admissions: 1, // e3 joined the next day
      accessRevoked: 1,
      refundsRecorded: 1,
      refundedMinor: 330000,
      netVerifiedRevenueMinor: 930000,
    });
    expect(a.activity.providers).toEqual({ cbe: { count: 2, revenueMinor: 630000 }, telebirr: { count: 2, revenueMinor: 630000 } });
  });
  it('current state is labelled separately', () => {
    expect(a.current).toEqual({ totalUsers: 6, pendingClaims: 1, pendingValueMinor: 300000, reviewClaims: 0, reversedAllocatedCredits: 0, syntheticVerifiedPayments: 1 });
  });
});

describe('acquisition cohort and funnel', () => {
  const a = computeAnalytics(ds, DAY, {}, NOW);
  it('users first seen in the period and their outcomes so far', () => {
    expect(a.cohort).toMatchObject({ users: 4, sourceIdentified: 3, registrationStarted: 3, registrationCompleted: 3, paymentSubmitted: 3, verified: 2, invited: 2, admitted: 1, verifiedRevenueMinor: 630000, discountMinor: 30000, registrationRate: 75, paymentRate: 50, admissionRate: 25 });
  });
  it('stage-to-stage rates use the previous stage of the same cohort', () => {
    expect(a.funnel.map((f) => [f.stage, f.count, f.fromPrevious])).toEqual([
      ['users', 4, null],
      ['sourceIdentified', 3, 75],
      ['registrationStarted', 3, 100],
      ['registrationCompleted', 3, 100],
      ['paymentSubmitted', 3, 100],
      ['verified', 2, 66.7],
      ['invited', 2, 100],
      ['admitted', 1, 50],
    ]);
  });
  it('categories are mutually exclusive and sum to the cohort; empty categories give null, not NaN', () => {
    const by = Object.fromEntries(a.byCategory.map((r) => [r.category, r]));
    expect(a.byCategory.reduce((t, r) => t + r.users, 0)).toBe(a.cohort.users);
    expect(by.influencer1_link).toMatchObject({ users: 1, verified: 1, verifiedRevenueMinor: 300000, discountMinor: 30000, conversion: 100 });
    expect(by.legacy_influencer1_self).toMatchObject({ users: 1, verified: 0, conversion: 0 });
    expect(by.pending).toMatchObject({ users: 1, registrationCompleted: 0, verified: 0 });
    expect(by.client_ads?.users).toBe(1); // p5 (pending) is not added to M_S Trading
    expect(by.influencer2).toMatchObject({ users: 0, conversion: null });
    expect(by.client_ads).toMatchObject({ users: 1, verified: 1, verifiedRevenueMinor: 330000 });
  });
});

describe('filters', () => {
  it('provider filter applies to payment metrics', () => {
    const t = computeAnalytics(ds, DAY, { provider: 'telebirr' }, NOW);
    expect(t.activity).toMatchObject({ verifiedPayments: 2, verifiedRevenueMinor: 630000, claimsSubmitted: 1, newUsers: 4 });
  });
  it('source filter applies to everything through the participant', () => {
    const i1 = computeAnalytics(ds, DAY, { categories: ['influencer1_link', 'legacy_influencer1_self'] }, NOW);
    expect(i1.activity).toMatchObject({ newUsers: 2, verifiedPayments: 1, verifiedRevenueMinor: 300000, claimsSubmitted: 3 });
    expect(i1.current.pendingClaims).toBe(1);
  });
  it('an empty range has zero counts and null rates', () => {
    const z = computeAnalytics(ds, { start: Date.parse('2027-01-01T00:00:00Z'), end: Date.parse('2027-01-02T00:00:00Z') }, {}, NOW);
    expect(z.cohort.paymentRate).toBeNull();
    expect(z.activity.verifiedRevenueMinor).toBe(0);
  });
  it('series has one row per Addis day and sums to the period totals', () => {
    const wk = computeAnalytics(ds, { start: DAY.start - 86400_000, end: DAY.end }, {}, NOW);
    expect(wk.series.map((s) => s.date)).toEqual(['2026-12-11', '2026-12-12']);
    expect(wk.series.reduce((t, s) => t + s.revenueMinor, 0)).toBe(wk.activity.verifiedRevenueMinor);
  });
});

describe('Addis Ababa date ranges', () => {
  const camp = { opens_at: '2026-12-10T21:00:00.000Z' };
  it('today switches at 21:00 UTC', () => {
    expect(resolveRange('today', Date.parse('2026-12-12T20:59:59.999Z'), camp)).toEqual(DAY);
    expect(resolveRange('today', Date.parse('2026-12-12T21:00:00.000Z'), camp)!.start).toBe(DAY.end);
    expect(resolveRange('yesterday', Date.parse('2026-12-13T06:00:00Z'), camp)).toEqual(DAY);
    expect(resolveRange('7d', Date.parse('2026-12-13T06:00:00Z'), camp)!.start).toBe(DAY.end - 6 * 86400_000);
  });
  it('custom ranges are inclusive calendar days and reject bad input', () => {
    expect(resolveRange('custom', NOW, camp, '2026-12-12', '2026-12-12')).toEqual(DAY);
    expect(resolveRange('custom', NOW, camp, '2026-12-13', '2026-12-12')).toBeNull();
    expect(resolveRange('custom', NOW, camp, '2026-02-30', '2026-03-01')).toBeNull();
    expect(resolveRange('custom', NOW, camp, '12/12/2026', '2026-12-13')).toBeNull();
    expect(resolveRange('custom', NOW, camp, '2025-01-01', '2026-12-12')).toBeNull(); // > 366 days
    expect(addisDayStart('2026-12-12')).toBe(DAY.start);
  });
  it('daily report day: previous Addis day once 00:05 EAT has passed', () => {
    expect(lastCompletedReportDay(Date.parse('2026-12-12T21:05:00Z'), 5 * 60_000)).toEqual(DAY);
    expect(lastCompletedReportDay(Date.parse('2026-12-12T21:04:59Z'), 5 * 60_000)).toEqual({ start: DAY.start - 86400_000, end: DAY.start });
  });
  it('rate never divides by zero', () => {
    expect(rate(0, 0)).toBeNull();
    expect(rate(2, 3)).toBe(66.7);
  });
});

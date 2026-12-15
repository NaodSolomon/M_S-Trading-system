// Client analytics (WO-043/044/046). Built only from canonical records (no separate event store). Each query
// returns at most one row per entity (participant, enrollment, claim, allocation, first invite, join), so no
// join can multiply a payment or a total. Aggregation is a pure function: easy to verify against hand-computed
// expectations. Definitions: docs/architecture/analytics-metric-definitions.md.
// shortcut: loads the whole campaign into memory per request (fine for thousands of participants); move the
// aggregation into SQL if a campaign grows past ~50k rows.
import { ACTIVE_CATEGORIES, AFFILIATE_COMMISSION_MINOR, addisDate, categoryOf, CATEGORIES, commissionTotals, rate, rate2, type Category } from '@mc/domain';

export interface Dataset {
  referencePriceMinor: number; // the original price discounts are measured against
  participants: { id: string; created_at: string; category: Category; source_selected_at: string | null; registration_started_at: string | null }[];
  enrollments: { id: string; participant_id: string; created_at: string; price_minor: number; status: string; refunded_at: string | null }[];
  claims: { enrollment_id: string; provider: string; status: string; created_at: string; decided_at: string | null }[];
  allocations: { enrollment_id: string; created_at: string; provider: string; synthetic: number; credit_status: string }[];
  invites: { enrollment_id: string; first_at: string }[];
  joins: { enrollment_id: string; joined_at: string }[];
  revocations: { enrollment_id: string; revoked_at: string | null }[];
  /** Commission ledger (migration 0007): one row per verified Influencer 1 allocation. Optional for older callers. */
  commissions?: { enrollment_id: string; earned_at: string; gross_minor: number; commission_minor: number; company_share_minor: number; status: string }[];
}

export async function loadDataset(db: D1Database): Promise<Dataset | null> {
  const camp = await db.prepare('SELECT id, COALESCE(reference_price_minor, direct_price_minor) AS reference_price_minor FROM campaigns ORDER BY opens_at LIMIT 1').first<{ id: string; reference_price_minor: number }>();
  if (!camp) return null;
  const all = async <T>(sql: string) => (await (sql.includes('?') ? db.prepare(sql).bind(camp.id) : db.prepare(sql)).all<T>()).results;
  const [participants, enrollments, claims, allocations, invites, joins, revocations, commissions] = await Promise.all([
    // Participants are global: one campaign per deployment.
    all<{ id: string; created_at: string; acquisition_source: string | null; attribution_method: string | null; source_selected_at: string | null; registration_started_at: string | null }>(
      `SELECT id, created_at, acquisition_source, attribution_method, source_selected_at, registration_started_at FROM participants`,
    ),
    all<Dataset['enrollments'][number]>(`SELECT id, participant_id, created_at, price_minor, status, refunded_at FROM enrollments WHERE campaign_id = ?`),
    all<Dataset['claims'][number]>(`SELECT p.enrollment_id, p.provider, p.status, p.created_at, p.decided_at FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id WHERE e.campaign_id = ?`),
    all<Dataset['allocations'][number]>(
      `SELECT a.enrollment_id, a.created_at, c.provider, c.synthetic, c.status AS credit_status FROM allocations a JOIN incoming_credits c ON c.id = a.credit_id JOIN enrollments e ON e.id = a.enrollment_id WHERE e.campaign_id = ?`,
    ),
    all<Dataset['invites'][number]>(
      `SELECT t.enrollment_id, min(i.created_at) AS first_at FROM invites i JOIN entitlements t ON t.id = i.entitlement_id JOIN enrollments e ON e.id = t.enrollment_id
       WHERE e.campaign_id = ? AND i.invite_link IS NOT NULL GROUP BY t.enrollment_id`,
    ),
    all<Dataset['joins'][number]>(`SELECT t.enrollment_id, j.joined_at FROM joins j JOIN entitlements t ON t.id = j.entitlement_id JOIN enrollments e ON e.id = t.enrollment_id WHERE e.campaign_id = ?`),
    all<Dataset['revocations'][number]>(`SELECT t.enrollment_id, t.revoked_at FROM entitlements t JOIN enrollments e ON e.id = t.enrollment_id WHERE e.campaign_id = ? AND t.status = 'revoked'`),
    all<NonNullable<Dataset['commissions']>[number]>(
      `SELECT k.enrollment_id, k.earned_at, k.gross_minor, k.commission_minor, k.company_share_minor, k.status FROM commission_earnings k JOIN enrollments e ON e.id = k.enrollment_id WHERE e.campaign_id = ?`,
    ),
  ]);
  return {
    referencePriceMinor: camp.reference_price_minor,
    participants: participants.map((p) => ({ id: p.id, created_at: p.created_at, category: categoryOf(p.acquisition_source, p.attribution_method), source_selected_at: p.source_selected_at, registration_started_at: p.registration_started_at })),
    enrollments,
    claims,
    allocations,
    invites,
    joins,
    revocations,
    commissions,
  };
}

export interface Filters {
  categories?: Category[]; // undefined = all
  provider?: 'cbe' | 'telebirr'; // payment metrics only
}

const DAY_MS = 86400_000;
const isActive = (c: Category) => (ACTIVE_CATEGORIES as readonly string[]).includes(c);
const inRange = (iso: string | null | undefined, s: number, e: number) => {
  if (!iso) return false;
  const t = Date.parse(iso);
  return t >= s && t < e;
};
const before = (iso: string | null | undefined, e: number) => !!iso && Date.parse(iso) < e;

export function computeAnalytics(ds: Dataset, range: { start: number; end: number }, filters: Filters, now: number) {
  const { start: s, end: e } = range;
  const cats = new Set(filters.categories ?? CATEGORIES);
  const participants = ds.participants.filter((p) => cats.has(p.category));
  const pCat = new Map(participants.map((p) => [p.id, p.category]));
  const enrollments = ds.enrollments.filter((x) => pCat.has(x.participant_id));
  const eById = new Map(enrollments.map((x) => [x.id, x]));
  const enrollmentOf = new Map(enrollments.map((x) => [x.participant_id, x])); // one per participant (unique key)
  const claims = ds.claims.filter((c) => eById.has(c.enrollment_id) && (!filters.provider || c.provider === filters.provider));
  const allocations = ds.allocations.filter((a) => eById.has(a.enrollment_id) && (!filters.provider || a.provider === filters.provider));
  const allocOf = new Map(allocations.map((a) => [a.enrollment_id, a])); // allocations.enrollment_id is unique
  const inviteOf = new Map(ds.invites.filter((i) => eById.has(i.enrollment_id)).map((i) => [i.enrollment_id, i.first_at]));
  const joinOf = new Map(ds.joins.filter((j) => eById.has(j.enrollment_id)).map((j) => [j.enrollment_id, j.joined_at]));
  const firstClaim = new Map<string, string>();
  for (const c of claims) if (!firstClaim.has(c.enrollment_id) || c.created_at < firstClaim.get(c.enrollment_id)!) firstClaim.set(c.enrollment_id, c.created_at);
  const regStartedAt = (p: Dataset['participants'][number]) => p.registration_started_at ?? enrollmentOf.get(p.id)?.created_at ?? null;
  const discountOf = (x: { price_minor: number }) => ds.referencePriceMinor - x.price_minor;

  // ---- Period activity: events that happened in [s, e) ----
  const verified = allocations.filter((a) => inRange(a.created_at, s, e));
  const verifiedEnrollments = verified.map((a) => eById.get(a.enrollment_id)!);
  const revenue = verifiedEnrollments.reduce((t, x) => t + x.price_minor, 0);
  const refunds = enrollments.filter((x) => inRange(x.refunded_at, s, e) && allocOf.has(x.id));
  const refundedMinor = refunds.reduce((t, x) => t + x.price_minor, 0);
  const providers = { cbe: { count: 0, revenueMinor: 0 }, telebirr: { count: 0, revenueMinor: 0 } } as Record<string, { count: number; revenueMinor: number }>;
  for (const a of verified) {
    const p = (providers[a.provider] ??= { count: 0, revenueMinor: 0 });
    p.count++;
    p.revenueMinor += eById.get(a.enrollment_id)!.price_minor;
  }
  const newUsers = participants.filter((p) => inRange(p.created_at, s, e));
  const openClaims = claims.filter((c) => c.status === 'pending' || c.status === 'review');
  const activity = {
    newUsers: newUsers.length,
    newUsersClassified: newUsers.filter((p) => isActive(p.category)).length, // one of the three active sources
    newUsersPending: newUsers.filter((p) => p.category === 'pending').length, // bot started, question not answered
    newUsersLegacy: newUsers.filter((p) => p.category.startsWith('legacy')).length,
    sourceIdentified: participants.filter((p) => inRange(p.source_selected_at, s, e)).length,
    registrationStarted: participants.filter((p) => inRange(regStartedAt(p), s, e)).length,
    registrationCompleted: enrollments.filter((x) => inRange(x.created_at, s, e)).length,
    claimsSubmitted: claims.filter((c) => inRange(c.created_at, s, e)).length,
    enrollmentsWithFirstClaim: [...firstClaim.values()].filter((t) => inRange(t, s, e)).length,
    verifiedPayments: verified.length, // = unique paid enrollments: one allocation per enrollment
    verifiedRevenueMinor: revenue,
    discountMinor: verifiedEnrollments.reduce((t, x) => t + discountOf(x), 0),
    discountedEnrollments: verifiedEnrollments.filter((x) => discountOf(x) > 0).length,
    regularEnrollments: verifiedEnrollments.filter((x) => discountOf(x) === 0).length,
    rejectedClaims: claims.filter((c) => c.status === 'rejected' && inRange(c.decided_at, s, e)).length,
    invitationsIssued: [...inviteOf.values()].filter((t) => inRange(t, s, e)).length,
    admissions: [...joinOf.values()].filter((t) => inRange(t, s, e)).length,
    accessRevoked: ds.revocations.filter((r) => eById.has(r.enrollment_id) && inRange(r.revoked_at, s, e)).length,
    refundsRecorded: refunds.length,
    refundedMinor,
    netVerifiedRevenueMinor: revenue - refundedMinor,
    providers,
  };

  // ---- Affiliate commission (WO-168..170): from the ledger, for the same verified payments as above ----
  // A ledger row exists only for a verified Influencer 1 allocation, so the provider filter follows the allocation.
  const periodEarnings = (ds.commissions ?? []).filter((k) => allocOf.has(k.enrollment_id) && inRange(k.earned_at, s, e));
  const k = commissionTotals(periodEarnings);
  const affiliate = {
    verifiedPayments: k.payments,
    grossRevenueMinor: k.grossMinor,
    commissionPerPaymentMinor: AFFILIATE_COMMISSION_MINOR,
    commissionMinor: k.commissionMinor,
    commissionOnHoldMinor: k.onHoldMinor, // refund/reversal recorded: settlement policy pending
    companyShareMinor: k.companyShareMinor, // of affiliate payments, before any other expense (not profit)
  };
  const finance = {
    verifiedRevenueMinor: revenue,
    affiliateRevenueMinor: k.grossMinor,
    nonAffiliateRevenueMinor: revenue - k.grossMinor,
    commissionMinor: k.commissionMinor,
    companyShareMinor: revenue - k.commissionMinor, // all verified revenue minus affiliate commission; before other expenses
  };

  // ---- Current state (not period-bound) ----
  const current = {
    totalUsers: participants.filter((p) => before(p.created_at, e)).length,
    pendingClaims: openClaims.length,
    pendingValueMinor: openClaims.reduce((t, c) => t + eById.get(c.enrollment_id)!.price_minor, 0),
    reviewClaims: openClaims.filter((c) => c.status === 'review').length,
    reversedAllocatedCredits: allocations.filter((a) => a.credit_status === 'reversed').length,
    syntheticVerifiedPayments: allocations.filter((a) => a.synthetic).length,
  };

  // ---- Acquisition cohort: users first seen in [s, e) and what they have done since (up to now) ----
  const cohortStages = (group: typeof participants) => {
    const ens = group.map((p) => enrollmentOf.get(p.id)).filter((x): x is NonNullable<typeof x> => !!x);
    const paid = ens.filter((x) => allocOf.has(x.id));
    return {
      users: group.length,
      sourceIdentified: group.filter((p) => p.category !== 'pending').length,
      registrationStarted: group.filter((p) => regStartedAt(p)).length,
      registrationCompleted: ens.length,
      paymentSubmitted: ens.filter((x) => firstClaim.has(x.id)).length,
      verified: paid.length,
      invited: ens.filter((x) => inviteOf.has(x.id)).length,
      admitted: ens.filter((x) => joinOf.has(x.id)).length,
      verifiedRevenueMinor: paid.reduce((t, x) => t + x.price_minor, 0),
      discountMinor: paid.reduce((t, x) => t + discountOf(x), 0),
    };
  };
  const cohortGroup = newUsers;
  const cohort = cohortStages(cohortGroup);
  const funnelKeys = ['users', 'sourceIdentified', 'registrationStarted', 'registrationCompleted', 'paymentSubmitted', 'verified', 'invited', 'admitted'] as const;
  const funnel = funnelKeys.map((k, i) => ({ stage: k, count: cohort[k], fromPrevious: i === 0 ? null : rate(cohort[k], cohort[funnelKeys[i - 1]!]), fromStart: rate(cohort[k], cohort.users) }));

  const byCategory = [...cats].map((category) => {
    const g = cohortStages(cohortGroup.filter((p) => p.category === category));
    return { category, ...g, conversion: rate(g.verified, g.users) };
  });

  // ---- Daily series (Addis calendar days) ----
  const series: { date: string; newUsers: number; registrations: number; verifiedPayments: number; revenueMinor: number }[] = [];
  for (let d = s; d < e && series.length < 400; d += DAY_MS) {
    const de = Math.min(d + DAY_MS, e);
    series.push({
      date: addisDate(d),
      newUsers: participants.filter((p) => inRange(p.created_at, d, de)).length,
      registrations: enrollments.filter((x) => inRange(x.created_at, d, de)).length,
      verifiedPayments: verified.filter((a) => inRange(a.created_at, d, de)).length,
      revenueMinor: verified.filter((a) => inRange(a.created_at, d, de)).reduce((t, a) => t + eById.get(a.enrollment_id)!.price_minor, 0),
    });
  }

  return {
    range: { start: new Date(s).toISOString(), end: new Date(e).toISOString(), startDate: addisDate(s), endDateInclusive: addisDate(e - 1) },
    generatedAt: new Date(now).toISOString(),
    filters: { categories: filters.categories ?? null, provider: filters.provider ?? null },
    activity,
    current,
    cohort: { ...cohort, registrationRate: rate(cohort.registrationCompleted, cohort.users), paymentRate: rate(cohort.verified, cohort.users), admissionRate: rate(cohort.admitted, cohort.users) },
    funnel,
    byCategory,
    series,
    affiliate,
    finance,
    // Affiliate conversion as the founder's report defines it: verified paying ÷ registrations completed (same cohort).
    conversion: { verifiedPerRegistration: rate2(cohort.verified, cohort.registrationCompleted) },
  };
}
export type Analytics = ReturnType<typeof computeAnalytics>;


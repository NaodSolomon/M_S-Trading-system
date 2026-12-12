// Marketing attribution, pricing and reporting-day rules (WO-040/042/044). Pure; money in integer minor units.
// PROVISIONAL business defaults (decision register D20-D25): first touch wins; both influencers qualify for
// the discount; self-reported acquisition is never commission evidence.

/** Answers a customer may give (bot questionnaire or enrollment page). */
export const SELF_REPORT_SOURCES = ['influencer1', 'influencer2', 'client_ads', 'organic', 'other'] as const;
export type SelfReportSource = (typeof SELF_REPORT_SOURCES)[number];

/** Mutually exclusive reporting categories: every participant is in exactly one. */
export const CATEGORIES = ['influencer1_link', 'influencer1_self', 'influencer2', 'client_ads', 'organic', 'other', 'unclassified', 'legacy'] as const;
export type Category = (typeof CATEGORIES)[number];

export const DEFAULT_DISCOUNT_CATEGORIES: Category[] = ['influencer1_link', 'influencer1_self', 'influencer2'];

export function categoryOf(source: string | null | undefined, method: string | null | undefined): Category {
  if (!source) return 'unclassified';
  if (source === 'influencer1') return method === 'affiliate_link' ? 'influencer1_link' : 'influencer1_self';
  return (CATEGORIES as readonly string[]).includes(source) ? (source as Category) : 'unclassified';
}

/** Same CASE in SQL, for queries that must group by category. Keep in step with categoryOf. */
export const CATEGORY_SQL = (p: string) => `CASE WHEN ${p}.acquisition_source IS NULL THEN 'unclassified'
  WHEN ${p}.acquisition_source = 'influencer1' AND ${p}.attribution_method = 'affiliate_link' THEN 'influencer1_link'
  WHEN ${p}.acquisition_source = 'influencer1' THEN 'influencer1_self' ELSE ${p}.acquisition_source END`;

/** Only the two campaign prices exist, so discounts cannot stack. The client never supplies an amount. */
export function priceForCategory(c: { direct_price_minor: number; referral_price_minor: number }, category: Category, discountCategories: readonly Category[]) {
  return discountCategories.includes(category) ? c.referral_price_minor : c.direct_price_minor;
}

/** Integer percentage with one decimal, or null when the denominator is zero (never NaN/Infinity). */
export function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator * 1000) / denominator) / 10 : null;
}

// ---- Africa/Addis_Ababa reporting days: UTC+3, no DST ----
const ADDIS_MS = 3 * 3600_000;
const DAY_MS = 86400_000;

/** 'YYYY-MM-DD' (Addis calendar date) -> UTC instant of its 00:00 in Addis. Null for malformed dates. */
export function addisDayStart(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const t = Date.parse(`${date}T00:00:00.000Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== date ? null : t - ADDIS_MS;
}

export function addisDate(t: number): string {
  return new Date(t + ADDIS_MS).toISOString().slice(0, 10);
}

export type RangeKey = 'today' | 'yesterday' | '7d' | '30d' | 'campaign' | 'custom';

/** [start, end) in UTC ms. Custom dates are inclusive Addis calendar days. Null when invalid. */
export function resolveRange(key: RangeKey, now: number, campaign: { opens_at: string }, from?: string, to?: string): { start: number; end: number } | null {
  const today = addisDayStart(addisDate(now))!;
  switch (key) {
    case 'today':
      return { start: today, end: today + DAY_MS };
    case 'yesterday':
      return { start: today - DAY_MS, end: today };
    case '7d':
      return { start: today - 6 * DAY_MS, end: today + DAY_MS };
    case '30d':
      return { start: today - 29 * DAY_MS, end: today + DAY_MS };
    case 'campaign':
      return { start: Math.min(Date.parse(campaign.opens_at), today), end: today + DAY_MS };
    case 'custom': {
      const s = from ? addisDayStart(from) : null;
      const e = to ? addisDayStart(to) : null;
      if (s === null || e === null || e < s || e - s > 366 * DAY_MS) return null;
      return { start: s, end: e + DAY_MS };
    }
  }
}

/** The most recent completed Addis day before `now` minus `delayMs` (e.g. 00:05 EAT -> previous day). */
export function lastCompletedReportDay(now: number, delayMs: number): { start: number; end: number } {
  const end = addisDayStart(addisDate(now - delayMs))!;
  return { start: end - DAY_MS, end };
}

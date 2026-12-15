// Marketing attribution, pricing and reporting-day rules (WO-040/042/044, corrected by WO-052/053).
// Owner decision (MC-INTEGRATION-005A, D21): three active sources only. Influencer 1 = a validated affiliate
// link, nothing else. Influencer 2 and M_S Trading = the two-option questionnaire. First touch wins.
// Money in integer minor units.

/** The only answers a customer may give (bot questionnaire or optional website). Exactly two. */
export const SELF_REPORT_SOURCES = ['influencer2', 'client_ads'] as const;
export type SelfReportSource = (typeof SELF_REPORT_SOURCES)[number];

/** The three active marketing sources shown to the client. */
export const ACTIVE_CATEGORIES = ['influencer1_link', 'influencer2', 'client_ads'] as const;
/** Mutually exclusive reporting categories: every participant is in exactly one. 'pending' = bot started, question
 *  not answered yet (never assumed to be M_S Trading). 'legacy_*' = answers recorded under the earlier five-option
 *  questionnaire, kept as recorded (never reclassified); 'legacy' = participants older than attribution itself. */
export const CATEGORIES = [...ACTIVE_CATEGORIES, 'pending', 'legacy_influencer1_self', 'legacy_organic', 'legacy_other', 'legacy'] as const;
export type Category = (typeof CATEGORIES)[number];

/** legacy_influencer1_self keeps the discount it was quoted under the earlier rules (D22); nothing new can enter it. */
export const DEFAULT_DISCOUNT_CATEGORIES: Category[] = ['influencer1_link', 'influencer2', 'legacy_influencer1_self'];

export function categoryOf(source: string | null | undefined, method: string | null | undefined): Category {
  if (!source) return 'pending';
  if (source === 'influencer1') return method === 'affiliate_link' ? 'influencer1_link' : 'legacy_influencer1_self';
  if (source === 'influencer2' || source === 'client_ads') return source;
  if (source === 'organic') return 'legacy_organic';
  if (source === 'other') return 'legacy_other';
  return 'legacy';
}

/** Canonical masterclass title (WO-217, founder decision 007C). The company name stays M_S Trading. */
export const CAMPAIGN_TITLE = '2027 The Elite Circle Masterclass';

export interface CampaignPrices {
  direct_price_minor: number; // M_S Trading (organic) and every non-discount category pay this: 315000 (final pricing, MC-HOTFIX-002)
  referral_price_minor: number; // Influencer 1 (Kmoney) validated affiliate link: 300000
  influencer2_price_minor?: number | null; // Influencer 2 (Bertemios) questionnaire: 300000; null = referral price
  reference_price_minor?: number | null; // original list price 330000 that discounts are measured against, never charged (migration 0010); null = direct
}

/** The original price every discount is shown and counted against. Falls back to the direct price on a pre-0010 campaign. */
export const referencePrice = (c: CampaignPrices) => c.reference_price_minor ?? c.direct_price_minor;

/**
 * Three-tier pricing (WO-208): exactly one campaign price per category, so discounts cannot stack. The client never
 * supplies an amount, and the price is frozen on the enrollment when it is created (history is never repriced).
 */
export function priceForCategory(c: CampaignPrices, category: Category, discountCategories: readonly Category[]) {
  if (!discountCategories.includes(category)) return c.direct_price_minor;
  return category === 'influencer2' && c.influencer2_price_minor ? c.influencer2_price_minor : c.referral_price_minor;
}

/** Integer percentage with one decimal, or null when the denominator is zero (never NaN/Infinity). */
export function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator * 1000) / denominator) / 10 : null;
}
/** Two decimals (66.67), for the affiliate conversion the founder's report specification prints. */
export function rate2(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator * 10000) / denominator) / 100 : null;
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

// Client analytics dashboard (WO-044/045/046/050). Analytics are read-only: every analytics route needs a session whose
// role may see analytics; payment write actions exist only as audited admin bot commands. The only dashboard writes are
// customer-support tickets (support/routes.ts, 007C), which never touch payments.
import type { Context, Hono } from 'hono';
import { CATEGORIES, csvCell, resolveRange, type Category, type RangeKey } from '@mc/domain';
import { audit, can, clock, config, getCampaign, getSetting, liveEmailProblems, missingConfig, roleOf, type Env } from '../core.ts';
import { PROCESSOR_STALE_MS } from '../receipts/index.ts';
import { computeAnalytics, loadDataset } from '../analytics/index.ts';
import { mountDashboardAuth, requirePerm, requireViewer, sessionExpiresAt, sessionViewer } from './auth.ts';
import { mountSupport } from '../support/routes.ts';
import { mountCbeSupport } from './cbe.ts';
import { mountTesting } from './testing.ts';
import { LAST_CREDIT } from '../device/health.ts';
import { LAST_MERCHANT_CREDIT } from '../payments/manual.ts';
import { renderReportEmail, type ReportSnapshot } from '../reports/daily.ts';
import { DASHBOARD_JS, DASHBOARD_PAGE, DASHBOARD_THEME_JS } from './page.ts';
import { FAVICON_PNG_B64, LOGO_PNG_B64 } from './brand-assets.ts';

const png = (b64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
const LOGO = png(LOGO_PNG_B64);
const FAVICON = png(FAVICON_PNG_B64);

const STALE_DEVICE_MS = 30 * 60_000; // same threshold as the admin /devices command
const RANGES: RangeKey[] = ['today', 'yesterday', '7d', '30d', 'campaign', 'custom'];
export const DASHBOARD_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
type C = Context<{ Bindings: Env }>;

export function categoryLabels(env: Env): Record<Category, string> {
  const n = config(env).influencerNames;
  return {
    influencer1_link: `${n.influencer1} (affiliate link)`,
    influencer2: `${n.influencer2} (questionnaire)`,
    client_ads: 'M_S Trading (questionnaire)',
    pending: 'Pending: question not answered yet',
    legacy_influencer1_self: `Legacy: ${n.influencer1}, self-reported (retired answer)`,
    legacy_organic: 'Legacy: friend or recommendation (retired answer)',
    legacy_other: 'Legacy: other / not sure (retired answer)',
    legacy: 'Legacy: before attribution existed',
  };
}

/** Parses range and filters from the query string. Unknown values are rejected, never guessed. */
async function query(c: C) {
  const camp = await getCampaign(c.env.DB);
  if (!camp) return { error: 'no_campaign' as const };
  const key = (c.req.query('range') ?? 'campaign') as RangeKey;
  if (!RANGES.includes(key)) return { error: 'invalid_range' as const };
  const range = resolveRange(key, clock.now(), camp, c.req.query('from'), c.req.query('to'));
  if (!range) return { error: 'invalid_range' as const };
  const source = c.req.query('source');
  let categories: Category[] | undefined;
  if (source) {
    if (!(CATEGORIES as readonly string[]).includes(source)) return { error: 'invalid_source' as const };
    categories = [source as Category];
  }
  const provider = c.req.query('provider');
  if (provider && provider !== 'cbe' && provider !== 'telebirr') return { error: 'invalid_provider' as const };
  return { camp, range, filters: { categories, provider: provider as 'cbe' | 'telebirr' | undefined } };
}

export function mountDashboard(app: Hono<{ Bindings: Env }>) {
  // The customer website was removed (WO-098). The root only points to the dashboard, which demands sign-in.
  app.get('/', (c) => c.redirect('/dashboard', 302));
  const image = (bytes: Uint8Array<ArrayBuffer>) => () => new Response(bytes, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
  app.get('/brand/logo.png', image(LOGO));
  app.get('/favicon.png', image(FAVICON));
  mountDashboardAuth(app);

  app.get('/dashboard/app.js', (c) => c.body(DASHBOARD_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }));
  app.get('/dashboard/theme.js', (c) => c.body(DASHBOARD_THEME_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }));

  app.get('/dashboard', requireViewer, (c) => {
    c.header('content-security-policy', DASHBOARD_CSP);
    c.header('x-frame-options', 'DENY');
    c.header('referrer-policy', 'no-referrer');
    return c.html(DASHBOARD_PAGE);
  });

  // What this session may open; the page hides the rest, and every route checks again.
  app.get('/dashboard/api/me', requireViewer, async (c) => {
    const me = (await sessionViewer(c))!;
    return c.json({
      role: roleOf(c.env, me),
      analytics: can(c.env, me, 'analytics'),
      support: config(c.env).supportTickets && can(c.env, me, 'support'),
      customers: can(c.env, me, 'customers'),
      cbeReview: can(c.env, me, 'cbe_review'),
      cbeSwitch: can(c.env, me, 'cbe_switch'),
      testing: can(c.env, me, 'test_reset') && config(c.env).testReset, // 034A: shows the Testing tools page; the routes re-check every gate
      actor: `tg:${me}`, // 030: the page tells its own case leases and SMS reservations from another reviewer's
      sessionExpiresAt: await sessionExpiresAt(c),
    });
  });
  mountSupport(app);
  mountCbeSupport(app);
  mountTesting(app);

  app.get('/dashboard/api/analytics', requirePerm('analytics'), async (c) => {
    const q = await query(c);
    if ('error' in q) return c.json({ error: q.error }, 400);
    const ds = (await loadDataset(c.env.DB))!;
    const result = computeAnalytics(ds, q.range, q.filters, clock.now());
    return c.json({ campaign: { name: q.camp.name, directPriceMinor: q.camp.direct_price_minor, referencePriceMinor: q.camp.reference_price_minor ?? q.camp.direct_price_minor, referralPriceMinor: q.camp.referral_price_minor }, labels: categoryLabels(c.env), ...result });
  });

  app.get('/dashboard/api/operations', requirePerm('analytics'), async (c) => {
    const db = c.env.DB;
    const now = clock.now();
    const one = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
    const max = async (sql: string) => (await db.prepare(sql).first<{ v: string | null }>())?.v ?? null;
    const devices = await db.prepare(`SELECT id, label, status, last_seen_at, ${LAST_CREDIT}, last_status FROM devices ORDER BY created_at`).all<{ id: string; label: string; status: string; last_seen_at: string | null; last_credit_at: string | null; last_status: string | null }>();
    const cfg = config(c.env);
    return c.json({
      generatedAt: new Date(now).toISOString(),
      staleDeviceMinutes: STALE_DEVICE_MS / 60_000,
      devices: devices.results.map((d) => {
        const hb = d.last_status ? (JSON.parse(d.last_status) as { smsPermission?: boolean; queueDepth?: number; appVersion?: string; at?: string }) : null;
        const recent = !!d.last_seen_at && now - Date.parse(d.last_seen_at) <= STALE_DEVICE_MS;
        return { id: d.id, label: d.label, status: d.status, contact: d.status !== 'active' ? 'revoked' : recent ? 'recent_contact' : 'no_recent_contact', lastSeenAt: d.last_seen_at, lastCreditAt: d.last_credit_at, smsPermission: hb?.smsPermission ?? null, queueDepth: hb?.queueDepth ?? null, appVersion: hb?.appVersion ?? null };
      }),
      lastCreditAt: await max(LAST_MERCHANT_CREDIT),
      creditsWithoutReference: await one(`SELECT count(*) n FROM incoming_credits WHERE status = 'available' AND reference_norm LIKE 'RCPTX%'`),
      pendingReviews: await one(`SELECT count(*) n FROM payment_claims WHERE status = 'review'`),
      pendingClaims: await one(`SELECT count(*) n FROM payment_claims WHERE status = 'pending'`),
      outstandingInvites: await one(`SELECT count(*) n FROM outbox WHERE kind = 'issue_invite' AND status = 'pending'`),
      failedAccessOperations: await one(`SELECT count(*) n FROM outbox WHERE kind IN ('issue_invite', 'revoke_link') AND status IN ('failed', 'ambiguous')`),
      // Same staleness rule the bot uses before accepting a receipt; a recent poll is not proof of a healthy reader.
      receipts: await (async () => {
        const seen = await getSetting(db, 'receipt_processor_seen_at');
        return { processorLastPollAt: seen, processorRecent: !!seen && now - Date.parse(seen) < PROCESSOR_STALE_MS, staleMinutes: PROCESSOR_STALE_MS / 60_000, waiting: await one(`SELECT count(*) n FROM receipt_jobs WHERE status IN ('queued', 'processing')`) };
      })(),
      pendingJoinRequests: null, // not queued: the bot approves or declines each join request when it arrives
      email: {
        mode: cfg.emailMode,
        live: (cfg.emailMode === 'resend' || cfg.emailMode === 'gmail') && liveEmailProblems(c.env).length === 0,
        recipientConfigured: !!c.env.INFLUENCER_1_EMAIL,
        reportingEnabled: cfg.reportEnabled,
        lastCompletedPeriod: await max(`SELECT max(period_start) v FROM influencer_reports`),
        lastSimulatedDelivery: await max(`SELECT max(delivered_at) v FROM influencer_reports WHERE status = 'simulated'`),
        lastRealDelivery: await max(`SELECT max(delivered_at) v FROM influencer_reports WHERE status = 'sent'`),
        needsAttention: await one(`SELECT count(*) n FROM influencer_reports WHERE status IN ('failed', 'ambiguous')`),
        queued: await one(`SELECT count(*) n FROM influencer_reports WHERE status = 'pending'`),
      },
      flags: { influencerProgram: cfg.influencerProgram, paymentFlow: cfg.paymentFlow, syntheticEventsAllowed: cfg.allowSynthetic, autoMatch: cfg.autoMatchEnv, telegramMode: c.env.TELEGRAM_MODE ?? 'disabled' },
      missingConfig: missingConfig(c.env),
    });
  });

  app.get('/dashboard/api/reports', requirePerm('analytics'), async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT id, influencer, period_start, period_end, status, transport, attempts, next_attempt_at, delivered_at, last_error, resend_count, generated_at, json_extract(snapshot, '$.influencerName') AS influencer_name, json_extract(snapshot, '$.periodStartDate') AS report_date
       FROM influencer_reports ORDER BY period_start DESC LIMIT 60`,
    ).all();
    return c.json({ reports: rows.results });
  });

  app.get('/dashboard/api/reports/:id/preview', requirePerm('analytics'), async (c) => {
    const row = await c.env.DB.prepare('SELECT snapshot FROM influencer_reports WHERE id = ?').bind(c.req.param('id')).first<{ snapshot: string }>();
    if (!row) return c.json({ error: 'not_found' }, 404);
    const email = renderReportEmail(JSON.parse(row.snapshot) as ReportSnapshot);
    c.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    return c.html(email.html);
  });

  app.get('/dashboard/api/export.csv', requirePerm('analytics'), async (c) => {
    const q = await query(c);
    if ('error' in q) return c.json({ error: q.error }, 400);
    const a = computeAnalytics((await loadDataset(c.env.DB))!, q.range, q.filters, clock.now());
    const labels = categoryLabels(c.env);
    const etb = (m: number) => (m / 100).toFixed(2);
    const head = ['section', 'category', 'label', 'acquired_users', 'registrations_started', 'registrations_completed', 'payments_submitted', 'verified_payments', 'verified_revenue_etb', 'discount_etb', 'admitted', 'conversion_pct', 'commission_etb', 'company_share_etb'];
    const lines = [head.join(',')];
    const push = (cells: (string | number | null | undefined)[]) => lines.push([...cells, ...Array<string>(head.length - cells.length).fill('')].map(csvCell).join(','));
    for (const r of a.byCategory) push(['cohort', r.category, labels[r.category], r.users, r.registrationStarted, r.registrationCompleted, r.paymentSubmitted, r.verified, etb(r.verifiedRevenueMinor), etb(r.discountMinor), r.admitted, r.conversion ?? '']);
    const t = a.activity;
    push(['period_activity', 'all_selected', 'Events in period', t.newUsers, t.registrationStarted, t.registrationCompleted, t.claimsSubmitted, t.verifiedPayments, etb(t.verifiedRevenueMinor), etb(t.discountMinor), t.admissions, '', etb(a.finance.commissionMinor), etb(a.finance.companyShareMinor)]);
    for (const [p, v] of Object.entries(t.providers)) push(['provider', p, p.toUpperCase(), '', '', '', '', v.count, etb(v.revenueMinor)]);
    const f = a.affiliate;
    push(['affiliate_commission', 'influencer1_link', 'Kmoney link: 500 ETB per verified paying customer (earned, not paid)', '', '', '', '', f.verifiedPayments, etb(f.grossRevenueMinor), '', '', '', etb(f.commissionMinor), etb(f.companyShareMinor)]);
    push(['range', a.range.startDate, `to ${a.range.endDateInclusive} (Addis Ababa)`]);
    await audit(c.env.DB, `tg:${(await sessionViewer(c)) ?? 'unknown'}`, 'dashboard_export', null, { range: a.range.startDate + '..' + a.range.endDateInclusive });
    return c.body(lines.join('\r\n'), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="ms-trading-analytics-${a.range.startDate}-${a.range.endDateInclusive}.csv"`, 'cache-control': 'no-store' });
  });
}

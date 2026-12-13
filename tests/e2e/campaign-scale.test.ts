// WO-112: campaign-scale backend and database check on the real schema and the real dashboard/report code.
// SYNTHETIC planning dataset, bulk-inserted with SQL. Runs on node:sqlite in-process (the test D1 shim), so the
// timings show CPU cost of our queries and aggregation, NOT Cloudflare D1 network latency.
// Opt-in (slow): CAMPAIGN_SCALE=1 npx vitest run tests/e2e/campaign-scale.test.ts
import { describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { computeAnalytics, loadDataset } from '../../apps/worker/src/analytics/index.ts';
import { generateDailyReports } from '../../apps/worker/src/reports/daily.ts';
import { ADMIN, call, clock, command, enroll, lastReply, makeEnv } from '../helpers/env.ts';

const OPENS = Date.parse('2026-12-10T21:00:00.000Z'); // seeded campaign start (Addis midnight)
const SPAN_S = 14 * 86400;
const BASE = { PUBLIC_BASE_URL: 'https://enroll.example.test', INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)', INFLUENCER_2_NAME: 'Creator Two (SYNTHETIC)', INFLUENCER_1_EMAIL: 'influencer1@example.invalid', EMAIL_MODE: 'mock' };

/**
 * Participants spread evenly over 14 days. Source mix: 40% Influencer 1 link, 30% Influencer 2, 20% M_S Trading,
 * 10% not yet attributed. Every 5th participant has a PAID enrollment (attributed only); every 25th+1 a pending one.
 */
function seedScale(raw: { exec: (sql: string) => void }, participants: number) {
  const at = (expr: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${OPENS / 1000} + ${expr}, 'unixepoch')`;
  const src = `CASE WHEN i % 5 = 0 THEN (i / 5) % 9 ELSE i % 10 END`; // paid rows never fall on 9 (pending)
  raw.exec(`
    WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${participants})
    INSERT INTO participants (id, telegram_user_id, created_at, acquisition_source, attribution_method, attribution_affiliate_id, source_selected_at, registration_started_at, language)
    SELECT 'p' || i, CAST(8000000000 + i AS TEXT), ${at(`(i - 1) * ${SPAN_S - 3600} / ${participants}`)},
      CASE WHEN d <= 3 THEN 'influencer1' WHEN d <= 6 THEN 'influencer2' WHEN d <= 8 THEN 'client_ads' END,
      CASE WHEN d <= 3 THEN 'affiliate_link' WHEN d <= 8 THEN 'self_reported' END,
      CASE WHEN d <= 3 THEN 'aff1' END,
      CASE WHEN d <= 8 THEN ${at(`(i - 1) * ${SPAN_S - 3600} / ${participants} + 30`)} END,
      CASE WHEN d <= 8 AND (i % 5 = 0 OR i % 25 = 1 OR i % 3 = 0) THEN ${at(`(i - 1) * ${SPAN_S - 3600} / ${participants} + 60`)} END,
      CASE WHEN i % 4 = 0 THEN 'am' ELSE 'en' END
    FROM (SELECT i, ${src} AS d FROM s);

    INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, status, web_key_hash, created_at, pricing_basis)
    SELECT 'e' || substr(id, 2), 'mc1', id, attribution_affiliate_id,
      CASE WHEN acquisition_source IN ('influencer1', 'influencer2') THEN 300000 ELSE 330000 END, 'ETB', 'pending_payment',
      'h' || id, registration_started_at, acquisition_source
    FROM participants WHERE registration_started_at IS NOT NULL AND (CAST(substr(id, 2) AS INTEGER) % 5 = 0 OR CAST(substr(id, 2) AS INTEGER) % 25 = 1);

    INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, payer_hint, status, created_at)
    SELECT 'c' || substr(id, 2), id, CASE WHEN CAST(substr(id, 2) AS INTEGER) % 2 = 0 THEN 'cbe' ELSE 'telebirr' END,
      'FT' || printf('%010d', CAST(substr(id, 2) AS INTEGER)), price_minor, '9876', 'pending', created_at
    FROM enrollments;

    -- Merchant credits for the paid fifth (exact amount), allocated through the real guard trigger.
    INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at)
    SELECT 'k' || substr(c.id, 2), 'manual_statement', c.provider, c.reference_norm, c.amount_minor, 'ETB', '1234', '9876', 'synthetic-cbe-v1', 1, c.created_at, c.created_at
    FROM payment_claims c WHERE CAST(substr(c.id, 2) AS INTEGER) % 5 = 0;
    INSERT INTO allocations (id, credit_id, claim_id, enrollment_id, method, actor, reason, created_at)
    SELECT 'a' || substr(k.id, 2), k.id, 'c' || substr(k.id, 2), 'e' || substr(k.id, 2), 'manual', 'admin:scale', 'synthetic scale data', k.received_at FROM incoming_credits k;
    UPDATE incoming_credits SET status = 'allocated' WHERE id IN (SELECT credit_id FROM allocations);
    UPDATE payment_claims SET status = 'approved', decided_at = created_at WHERE id IN (SELECT claim_id FROM allocations);
    UPDATE enrollments SET status = 'paid' WHERE id IN (SELECT enrollment_id FROM allocations);
    INSERT INTO entitlements (id, enrollment_id, participant_id, created_at) SELECT 't' || substr(e.id, 2), e.id, e.participant_id, e.created_at FROM enrollments e WHERE status = 'paid';
    INSERT INTO invites (id, entitlement_id, telegram_user_id, chat_id, invite_link, status, created_at, expires_at)
      SELECT 'i' || substr(t.id, 2), t.id, p.telegram_user_id, '-1000000000001', 'https://t.me/+scale' || t.id, 'consumed', t.created_at, t.created_at
      FROM entitlements t JOIN participants p ON p.id = t.participant_id;
    INSERT INTO joins (id, entitlement_id, invite_id, telegram_user_id, chat_id, joined_at)
      SELECT 'j' || substr(i.id, 2), i.entitlement_id, i.id, i.telegram_user_id, i.chat_id, i.created_at FROM invites i WHERE CAST(substr(i.id, 2) AS INTEGER) % 10 <> 5;
    -- Exceptions: open claims go to review / rejected; unmatched credits nobody claimed.
    UPDATE payment_claims SET status = 'review', review_reason = 'payer_not_bound' WHERE status = 'pending' AND CAST(substr(id, 2) AS INTEGER) % 3 = 0;
    UPDATE payment_claims SET status = 'rejected', review_reason = 'reference not in statement' WHERE status = 'pending' AND CAST(substr(id, 2) AS INTEGER) % 7 = 0;
    WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${participants / 500})
    INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at) SELECT 'ku' || i, 'manual_statement', 'cbe', 'FTU' || printf('%09d', i), 330000, 'ETB', ${at('i * 600')}, ${at('i * 600')} FROM s;
    -- Receipt jobs (finished) and audit history.
    INSERT INTO receipt_jobs (id, telegram_user_id, enrollment_id, provider, file_id, file_unique_id, kind, file_size, status, attempts, created_at, finished_at)
      SELECT 'rj' || substr(e.id, 2), p.telegram_user_id, e.id, 'cbe', 'f' || e.id, 'u' || e.id, 'image', 200000, 'done', 1, e.created_at, e.created_at FROM enrollments e JOIN participants p ON p.id = e.participant_id;
    INSERT INTO audit_log (at, actor, action, subject, detail) SELECT created_at, 'admin:scale', 'payment_allocated', claim_id, '{}' FROM allocations;
    INSERT INTO audit_log (at, actor, action, subject, detail) SELECT created_at, 'tg:' || telegram_user_id, 'receipt_queued', id, '{}' FROM receipt_jobs;
  `);
}

const median = async (n: number, f: () => unknown) => {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = performance.now();
    await f();
    t.push(performance.now() - s);
  }
  return +t.sort((a, b) => a - b)[Math.floor(n / 2)]!.toFixed(1);
};

describe.skipIf(!process.env.CAMPAIGN_SCALE)('campaign scale (synthetic planning data, node:sqlite)', () => {
  for (const [participants, label] of [[25_000, 'plan: 5,000 enrollments'], [50_000, 'stress: 10,000 enrollments']] as const)
    it(`${participants} participants (${label}): dashboard, report and claim path stay correct and fast enough`, async () => {
      const { env, db } = makeEnv({ ...BASE, DASHBOARD_VIEWER_IDS: ADMIN });
      const n = (sql: string) => (db.raw.prepare(`SELECT count(*) n FROM ${sql}`).get() as { n: number }).n;
      const t0 = performance.now();
      seedScale(db.raw, participants);
      const seedMs = Math.round(performance.now() - t0);
      const paid = n(`enrollments WHERE status = 'paid'`);
      expect(paid).toBe(participants / 5);
      const expectedRevenue = (db.raw.prepare(`SELECT sum(price_minor) s FROM enrollments WHERE status = 'paid'`).get() as { s: number }).s;
      clock.now = () => OPENS + SPAN_S * 1000;

      // Dashboard data path: the exact functions the API uses, and the HTTP endpoint with a real session.
      const ds = (await loadDataset(env.DB))!;
      const a = computeAnalytics(ds, { start: OPENS, end: OPENS + SPAN_S * 1000 }, {}, clock.now());
      expect(a.activity.verifiedPayments).toBe(paid);
      expect(a.activity.verifiedRevenueMinor).toBe(expectedRevenue);
      expect(a.cohort.users).toBe(participants);
      const loadMs = await median(5, () => loadDataset(env.DB));
      const computeMs = await median(5, () => computeAnalytics(ds, { start: OPENS, end: OPENS + SPAN_S * 1000 }, {}, clock.now()));
      await command(env, ADMIN, '/dashboard');
      const code = /login\?code=([a-f0-9]{32})/.exec(lastReply(ADMIN))![1];
      const login = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, env);
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      let bytes = 0;
      const httpMs = await median(5, async () => {
        const r = await app.request('/dashboard/api/analytics?range=campaign', { headers: { cookie } }, env);
        expect(r.status).toBe(200);
        bytes = (await r.text()).length;
      });
      const rowsRead = ds.participants.length + ds.enrollments.length + ds.claims.length + ds.allocations.length + ds.invites.length + ds.joins.length + ds.revocations.length;

      // Daily report for the last completed Addis day.
      const reportMs = await median(1, () => generateDailyReports(env));
      expect(n('influencer_reports')).toBeGreaterThan(0);

      // Claim path at scale: 200 new registrations and claims through the same service code; one claim each.
      const before = n('payment_claims');
      const s = performance.now();
      for (let i = 0; i < 200; i++) {
        const e = await enroll(env, String(8900000000 + i));
        const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: `FTZ${String(i).padStart(9, '0')}`, amountMinor: Number(e.json.priceMinor), payerHint: '1234' }, e.cookie);
        expect(c.status).toBe(201);
      }
      const perRegistrationMs = +((performance.now() - s) / 200).toFixed(2);
      expect(n('payment_claims') - before).toBe(200);
      // Uniqueness still holds on the full table.
      expect(n(`(SELECT credit_id FROM allocations GROUP BY credit_id HAVING count(*) > 1)`)).toBe(0);
      expect(n(`(SELECT enrollment_id FROM entitlements GROUP BY enrollment_id HAVING count(*) > 1)`)).toBe(0);

      // Index use on the hot single-row lookups (no full scans).
      const plan = (sql: string) => (db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(' | ');
      const plans = {
        claimByReference: plan(`SELECT id FROM payment_claims WHERE provider = 'cbe' AND reference_norm = 'FT1' AND status IN ('pending','review')`),
        creditByReference: plan(`SELECT * FROM incoming_credits WHERE provider = 'cbe' AND reference_norm = 'FT1'`),
        participantByTelegram: plan(`SELECT id FROM participants WHERE telegram_user_id = '8000000001'`),
        receiptDailyLimit: plan(`SELECT count(*) n FROM audit_log WHERE actor = 'tg:1' AND action = 'receipt_queued' AND at > '2026'`),
        receiptLease: plan(`SELECT id FROM receipt_jobs WHERE status = 'queued' OR (status = 'processing' AND lease_expires_at < '2026' AND attempts < 2) ORDER BY created_at LIMIT 1`),
      };
      for (const k of ['claimByReference', 'creditByReference', 'participantByTelegram'] as const) expect(plans[k]).toMatch(/USING (COVERING )?INDEX/);

      console.log(`SCALE_RESULT ${JSON.stringify({ participants, paidEnrollments: paid, pendingEnrollments: n(`enrollments WHERE status = 'pending_payment'`), auditRows: n('audit_log'), seedMs, dashboardRowsRead: rowsRead, loadDatasetMedianMs: loadMs, computeAnalyticsMedianMs: computeMs, analyticsHttpMedianMs: httpMs, analyticsResponseBytes: bytes, dailyReportMs: reportMs, perRegistrationAndClaimMs: perRegistrationMs, plans })}`);
    }, 600_000);
});

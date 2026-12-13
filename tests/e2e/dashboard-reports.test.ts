// WO-045/047/048/049/050: dashboard authentication and the daily Influencer 1 email report.
// Mock Telegram and mock email transports only; synthetic data.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, call, clock, command, enroll, lastReply, makeEnv, processOutbox, startIn, tap } from '../helpers/env.ts';
import { app } from '../../apps/worker/src/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { EmailError, mockEmail, generateDailyReports, deliverDailyReports } from '../../apps/worker/src/reports/daily.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const at = (s: string) => (clock.now = () => Date.parse(s));
const VIEWER = '7500000099';
const BASE = { PUBLIC_BASE_URL: 'https://enroll.example.test', DASHBOARD_VIEWER_IDS: VIEWER, INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)', INFLUENCER_2_NAME: 'Creator Two (SYNTHETIC)', INFLUENCER_1_EMAIL: 'influencer1@example.invalid', EMAIL_MODE: 'mock' };

beforeEach(() => {
  ({ env, db } = makeEnv(BASE));
  mockEmail.reset();
});

async function req(path: string, init: RequestInit = {}) {
  const res = await app.request(path, init, env);
  return { status: res.status, text: await res.text(), headers: res.headers };
}

async function login(tgId: string) {
  await command(env, tgId, '/dashboard');
  const code = /login\?code=([a-f0-9]{32})/.exec(lastReply(tgId))?.[1];
  if (!code) return { code: undefined, cookie: undefined };
  const r = await req('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` });
  return { code, status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] };
}

describe('dashboard authentication', () => {
  it('nothing is readable without a session; the page and every API refuse', async () => {
    for (const p of ['/dashboard/api/analytics', '/dashboard/api/operations', '/dashboard/api/reports', '/dashboard/api/export.csv']) expect((await req(p)).status).toBe(401);
    const page = await req('/dashboard');
    expect(page.status).toBe(401);
    expect(page.text).toMatch(/Sign in required/);
    expect(page.text).not.toMatch(/analytics\?|ETB/);
  });

  it('admin and configured viewer sign in with a single-use link; others get the generic unknown answer', async () => {
    const a = await login(ADMIN);
    expect(a.status).toBe(303);
    expect(a.cookie).toMatch(/^mc_dash=[a-f0-9]{64}$/);
    expect((await req('/dashboard/api/analytics', { headers: { cookie: a.cookie! } })).status).toBe(200);
    // The same code cannot be used twice.
    const reuse = await req('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${a.code}` });
    expect(reuse.status).toBe(401);
    expect((await login(VIEWER)).status).toBe(303);
    const stranger = await login('7500000001');
    expect(stranger.code).toBeUndefined();
    expect(lastReply('7500000001')).toMatch(/^Sorry, I did not understand that/);
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'dashboard_denied'`)).toEqual({ n: 1 });
  });

  it('SEC-03: failed sign-ins are limited per visitor, so one visitor cannot lock everyone else out', async () => {
    const form = (code: string, ip: string) => req('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': ip }, body: `code=${code}` });
    for (let i = 0; i < 20; i++) expect((await form('0'.repeat(32), '203.0.113.7')).status).toBe(401);
    expect((await form('0'.repeat(32), '203.0.113.7')).status).toBe(429);
    await command(env, VIEWER, '/dashboard');
    const code = /code=([a-f0-9]{32})/.exec(lastReply(VIEWER))![1]!;
    expect((await form(code, '203.0.113.7')).status).toBe(429); // still blocked, even with a good code
    expect((await form(code, '198.51.100.9')).status).toBe(303); // a different visitor signs in
    expect(q(`SELECT count(*) n FROM rate_events WHERE bucket = 'dashboard_login'`)).toEqual({ n: 20 });
    expect(q(`SELECT count(*) n FROM rate_events WHERE client LIKE '%203.0.113.7%'`)).toEqual({ n: 0 }); // stored hashed
  });

  it('GET of the link does not consume it (link previews); expired codes fail; session expires; removed viewers lose access', async () => {
    await command(env, VIEWER, '/dashboard');
    const code = /code=([a-f0-9]{32})/.exec(lastReply(VIEWER))![1]!;
    expect((await req(`/dashboard/login?code=${code}`)).status).toBe(200);
    const t0 = clock.now();
    clock.now = () => t0 + 11 * 60_000;
    expect((await req('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` })).status).toBe(401);
    clock.now = () => t0;
    const s = await login(VIEWER);
    clock.now = () => t0 + 9 * 3600_000;
    expect((await req('/dashboard/api/reports', { headers: { cookie: s.cookie! } })).status).toBe(401);
    clock.now = () => t0;
    env.DASHBOARD_VIEWER_IDS = '';
    expect((await req('/dashboard/api/reports', { headers: { cookie: s.cookie! } })).status).toBe(401);
  });

  it('page has a strict CSP; API validates filters; CSV is aggregate only; logout ends the session', async () => {
    const s = await login(ADMIN);
    const h = { headers: { cookie: s.cookie! } };
    const page = await req('/dashboard', h);
    expect(page.headers.get('content-security-policy')).toMatch(/script-src 'self';/);
    expect((await req('/dashboard/api/analytics?range=forever', h)).status).toBe(400);
    expect((await req('/dashboard/api/analytics?source=hacker', h)).status).toBe(400);
    expect((await req('/dashboard/api/analytics?range=custom&from=2026-12-12&to=2026-12-01', h)).status).toBe(400);
    await enroll(env, '7500000002', 'CREATOR');
    const csv = await req('/dashboard/api/export.csv?range=campaign', h);
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/^section,category,label,acquired_users/);
    expect(csv.text).toContain('influencer1_link,Creator One (SYNTHETIC) (affiliate link),1,1,1,0,0');
    expect(csv.text).not.toMatch(/7500000002|User7500000002|ref|FT/);
    await req('/dashboard/logout', { method: 'POST', ...h });
    expect((await req('/dashboard/api/reports', h)).status).toBe(401);
  });
});

/** Influencer 1 link user pays, an M_S Trading user pays, an Influencer 2 user pays, one user never answers; all 2026-12-12 Addis. */
async function campaignDay() {
  at('2026-12-12T06:00:00Z');
  const a = await enroll(env, '7500000010', 'CREATOR');
  const ca = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26RPT00001', amountMinor: 300000 }, a.cookie);
  await command(env, ADMIN, `/approve_statement ${String(ca.json.claimId)} statement line checked, synthetic`);
  await startIn(env, '7500000011');
  await tap(env, '7500000011', 'M_S Trading');
  const b = await enroll(env, '7500000011', undefined, null);
  const cb = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26RPT00002', amountMinor: 330000 }, b.cookie);
  await command(env, ADMIN, `/approve_statement ${String(cb.json.claimId)} statement line checked, synthetic`);
  await command(env, '7500000013', '/start'); // pending: never answers
  const c = await enroll(env, '7500000012', undefined, 'influencer2');
  const cc = await call(env, 'POST', '/api/claims', { provider: 'telebirr', reference: 'TB26RPT0001', amountMinor: 300000 }, c.cookie);
  await command(env, ADMIN, `/approve_statement ${String(cc.json.claimId)} statement line checked, synthetic`);
}

describe('daily Influencer 1 report', () => {
  it('generates one snapshot per Addis day at 00:05 EAT; repeated cron runs do not duplicate', async () => {
    await campaignDay();
    at('2026-12-12T21:04:00Z');
    expect(await generateDailyReports(env)).toBe(1); // only 2026-12-11 (campaign opened 2026-12-11 00:00 EAT)
    at('2026-12-12T21:05:00Z');
    await runScheduled(env, '5 21 * * *');
    await runScheduled(env, '*/5 * * * *');
    await runScheduled(env, '5 21 * * *');
    expect(q(`SELECT count(*) n FROM influencer_reports`)).toEqual({ n: 2 });
    const r = q<{ snapshot: string; status: string; period_start: string; period_end: string }>(`SELECT snapshot, status, period_start, period_end FROM influencer_reports ORDER BY period_start DESC`);
    expect(r).toMatchObject({ status: 'simulated', period_start: '2026-12-11T21:00:00.000Z', period_end: '2026-12-12T21:00:00.000Z' });
    const s = JSON.parse(r.snapshot);
    expect(s.link.period).toEqual({ newUsers: 1, registrationStarted: 1, registrationCompleted: 1, verifiedPayments: 1, pendingConfirmations: 0, admissions: 0, verifiedRevenueMinor: 300000, registrationRate: 100, paymentRate: 100 });
    expect(s.selfReported).toBeUndefined(); // validated affiliate-link performance only (WO-055)
    expect(s.link.toDate).toEqual({ users: 1, verifiedPayments: 1, verifiedRevenueMinor: 300000, paymentRate: 100 });
    // Exactly one simulated email per report day, to the configured address only.
    expect(mockEmail.sent).toHaveLength(2);
    expect(new Set(mockEmail.sent.map((m) => m.to))).toEqual(new Set(['influencer1@example.invalid']));
  });

  it('email content: brand, period, affiliate link only; no self-reported block, no PII, no other source, no client totals', async () => {
    await campaignDay();
    at('2026-12-12T21:10:00Z');
    await runScheduled(env, '*/5 * * * *');
    const m = mockEmail.sent.find((x) => x.subject.endsWith('2026-12-12'))!;
    expect(m.subject).toBe('M_S Trading daily report for Creator One (SYNTHETIC): 2026-12-12');
    expect(m.text).toContain('Reporting period: 2026-12-12 00:00 to 24:00 (Addis Ababa time)');
    expect(m.text).toContain('- Verified enrollment revenue: 3,000.00 ETB');
    expect(m.text).toContain('YOUR AFFILIATE LINK (validated)\n- New users who started the bot: 1');
    expect(m.text).toContain('- Verified paying customers: 1');
    expect(m.html).toMatch(/<html lang="en">/);
    for (const body of [m.text, m.html]) {
      expect(body).not.toMatch(/7500000010|7500000011|7500000012|7500000013|User75|FT26RPT|TB26RPT|Creator Two|self-reported|questionnaire|M_S Trading \(|9,300|6,300|6,000|commission:/i);
    }
  });

  it('late payment: counted on the day it is verified; earlier snapshots are immutable', async () => {
    at('2026-12-12T06:00:00Z');
    const a = await enroll(env, '7500000020', 'CREATOR');
    const ca = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26LATE0001', amountMinor: 300000 }, a.cookie);
    at('2026-12-12T21:05:00Z');
    await generateDailyReports(env);
    at('2026-12-13T08:00:00Z');
    await command(env, ADMIN, `/approve_statement ${String(ca.json.claimId)} statement line checked, synthetic`);
    at('2026-12-13T21:05:00Z');
    await generateDailyReports(env);
    const rows = db.raw.prepare(`SELECT snapshot FROM influencer_reports ORDER BY period_start`).all() as { snapshot: string }[];
    const [d11, d12, d13] = rows.map((r) => JSON.parse(r.snapshot));
    expect(d11.link.period.newUsers).toBe(0);
    expect(d12.link.period).toMatchObject({ newUsers: 1, verifiedPayments: 0, pendingConfirmations: 1 });
    expect(d13.link.period).toMatchObject({ newUsers: 0, verifiedPayments: 1, verifiedRevenueMinor: 300000 });
    expect(d13.link.toDate).toMatchObject({ users: 1, verifiedPayments: 1 });
    expect(() => db.raw.exec(`UPDATE influencer_reports SET snapshot = '{}'`)).toThrow(/immutable/);
  });

  it('Influencer 2 can never get a report row; reporting can be disabled', async () => {
    expect(() => db.raw.exec(`INSERT INTO influencer_reports (id, campaign_id, influencer, period_start, period_end, snapshot, generated_at, status, next_attempt_at) VALUES ('x', 'mc1', 'influencer2', 'a', 'b', '{}', 'c', 'pending', 'd')`)).toThrow(/CHECK/);
    ({ env, db } = makeEnv({ ...BASE, INFLUENCER_REPORT_ENABLED: 'false' }));
    at('2026-12-12T21:10:00Z');
    await runScheduled(env, '5 21 * * *');
    expect(q(`SELECT count(*) n FROM influencer_reports`)).toEqual({ n: 0 });
  });

  it('missing recipient: generated and kept, delivery skipped; delivery disabled: stays queued', async () => {
    ({ env, db } = makeEnv({ ...BASE, INFLUENCER_1_EMAIL: undefined }));
    at('2026-12-12T21:10:00Z');
    await runScheduled(env, '*/5 * * * *');
    expect(q(`SELECT status, last_error FROM influencer_reports ORDER BY period_start DESC`)).toEqual({ status: 'skipped', last_error: 'no_recipient_configured' });
    expect(mockEmail.sent).toHaveLength(0);
    ({ env, db } = makeEnv({ ...BASE, EMAIL_MODE: 'disabled' }));
    at('2026-12-12T21:10:00Z');
    await runScheduled(env, '*/5 * * * *');
    expect(q(`SELECT DISTINCT status FROM influencer_reports`)).toEqual({ status: 'pending' });
    ({ env, db } = makeEnv({ ...BASE, EMAIL_MODE: 'live' })); // no live provider exists: fail closed
    at('2026-12-12T21:10:00Z');
    await runScheduled(env, '*/5 * * * *');
    expect(mockEmail.sent).toHaveLength(0);
    expect(q(`SELECT DISTINCT status FROM influencer_reports`)).toEqual({ status: 'pending' });
  });

  it('temporary failures retry with backoff (bounded); permanent fails; unknown outcome is ambiguous and alerts', async () => {
    at('2026-12-11T21:10:00Z'); // only the 2026-12-11 report exists
    await generateDailyReports(env);
    mockEmail.fail = () => new EmailError('rate limited', false);
    await deliverDailyReports(env);
    expect(q(`SELECT status, attempts, last_error FROM influencer_reports`)).toEqual({ status: 'pending', attempts: 1, last_error: 'temporary_failure' });
    await deliverDailyReports(env); // not due yet: backoff respected
    expect(q(`SELECT attempts FROM influencer_reports`)).toEqual({ attempts: 1 });
    for (let i = 0; i < 6; i++) {
      at(new Date(clock.now() + 3600_000).toISOString());
      await deliverDailyReports(env);
    }
    expect(q(`SELECT status, attempts FROM influencer_reports`)).toEqual({ status: 'failed', attempts: 5 });
    await processOutbox(env);
    expect(lastReply(ADMIN)).toMatch(/is failed \(temporary_failure\)/);

    ({ env, db } = makeEnv(BASE));
    at('2026-12-11T21:10:00Z');
    await generateDailyReports(env);
    mockEmail.fail = () => new EmailError('mailbox does not exist', true);
    await deliverDailyReports(env);
    expect(q(`SELECT status, attempts FROM influencer_reports`)).toEqual({ status: 'failed', attempts: 1 });

    ({ env, db } = makeEnv(BASE));
    at('2026-12-11T21:10:00Z');
    await generateDailyReports(env);
    mockEmail.fail = () => new Error('socket hang up');
    await deliverDailyReports(env);
    const row = q<{ id: string; status: string }>(`SELECT id, status FROM influencer_reports`);
    expect(row.status).toBe('ambiguous');
    mockEmail.fail = null;
    at('2026-12-12T09:00:00Z');
    await deliverDailyReports(env);
    expect(mockEmail.sent).toHaveLength(0); // never re-sent automatically
    // Manual resend: admin only, reason required, audited, new idempotency key.
    await command(env, VIEWER, `/resend_report ${row.id} please resend this one`);
    expect(lastReply(VIEWER)).toMatch(/^Sorry, I did not understand that/);
    await command(env, ADMIN, `/resend_report ${row.id} short`);
    expect(lastReply(ADMIN)).toMatch(/^Usage/);
    await command(env, ADMIN, `/resend_report ${row.id} provider confirmed it was not delivered`);
    expect(lastReply(ADMIN)).toMatch(/may get it twice/);
    await deliverDailyReports(env);
    expect(mockEmail.sent.map((m) => m.idempotencyKey)).toEqual([`report:${row.id}:1`]);
    expect(q(`SELECT status, resend_count FROM influencer_reports`)).toEqual({ status: 'simulated', resend_count: 1 });
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'report_resend'`)).toEqual({ n: 1 });
  });

  it('dashboard shows report history labelled simulated, operations status and email preview', async () => {
    await campaignDay();
    at('2026-12-12T21:10:00Z');
    await runScheduled(env, '*/5 * * * *');
    const s = await login(VIEWER);
    const h = { headers: { cookie: s.cookie! } };
    const reports = JSON.parse((await req('/dashboard/api/reports', h)).text).reports;
    expect(reports[0]).toMatchObject({ influencer: 'influencer1', influencer_name: 'Creator One (SYNTHETIC)', report_date: '2026-12-12', status: 'simulated', attempts: 1 });
    const ops = JSON.parse((await req('/dashboard/api/operations', h)).text);
    expect(ops.email).toMatchObject({ mode: 'mock', recipientConfigured: true, lastRealDelivery: null, needsAttention: 0 });
    expect(ops.pendingJoinRequests).toBeNull();
    const preview = await req(`/dashboard/api/reports/${reports[0].id}/preview`, h);
    expect(preview.headers.get('content-security-policy')).toMatch(/sandbox/);
    expect(preview.text).toContain('Daily report for Creator One (SYNTHETIC)');
    const an = JSON.parse((await req('/dashboard/api/analytics?range=yesterday', h)).text);
    expect(an.activity).toMatchObject({ newUsers: 4, newUsersClassified: 3, newUsersPending: 1, newUsersLegacy: 0, verifiedPayments: 3, verifiedRevenueMinor: 930000, discountMinor: 60000 });
    // Three active sources, each with its own row; the unanswered user is pending, never M_S Trading.
    const by = Object.fromEntries(an.byCategory.map((r: { category: string }) => [r.category, r]));
    expect(by.influencer1_link).toMatchObject({ users: 1, verified: 1, verifiedRevenueMinor: 300000, discountMinor: 30000 });
    expect(by.influencer2).toMatchObject({ users: 1, verified: 1, verifiedRevenueMinor: 300000, discountMinor: 30000 });
    expect(by.client_ads).toMatchObject({ users: 1, verified: 1, verifiedRevenueMinor: 330000, discountMinor: 0 });
    expect(by.pending).toMatchObject({ users: 1, registrationCompleted: 0, verified: 0 });
    expect(an.labels).toMatchObject({ influencer1_link: 'Creator One (SYNTHETIC) (affiliate link)', influencer2: 'Creator Two (SYNTHETIC) (questionnaire)', client_ads: 'M_S Trading (questionnaire)' });
  });
});

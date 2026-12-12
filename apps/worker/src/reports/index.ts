// Admin-only on-demand affiliate preview (/report): counts only. Since MC-INTEGRATION-004 nothing here is sent to
// the affiliate automatically; the external report is the daily email (reports/daily.ts).
// Windows are [start, end) six-hour buckets at 00/06/12/18 Addis Ababa. Events count in the window in which
// they happened (a late payment is counted when it was confirmed, not when the person registered).
import { formatAddis, REPORT_PERIOD_MS, reportWindowAt } from '@mc/domain';
import { clock, getCampaign, type Campaign, type Env } from '../core.ts';

interface Affiliate {
  id: string;
  code: string;
  display_name: string;
  report_chat_id: string | null;
}

const iso = (t: number) => new Date(t).toISOString();

export async function reportMetrics(db: D1Database, affiliateId: string, start: number, end: number) {
  const [s, e] = [iso(start), iso(end)];
  // Placeholders: window start, window end, end (cumulative), affiliate.
  const pair = (sql: string) => db.prepare(sql).bind(s, e, e, affiliateId).first<{ w: number | null; c: number | null }>();
  const [regs, paid, joined, refunds] = await Promise.all([
    pair(`SELECT sum(created_at >= ? AND created_at < ?) w, sum(created_at < ?) c FROM enrollments WHERE affiliate_id = ?`),
    pair(`SELECT sum(a.created_at >= ? AND a.created_at < ?) w, sum(a.created_at < ?) c FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id WHERE e.affiliate_id = ?`),
    pair(
      `SELECT sum(j.joined_at >= ? AND j.joined_at < ?) w, sum(j.joined_at < ?) c FROM joins j JOIN entitlements t ON t.id = j.entitlement_id JOIN enrollments e ON e.id = t.enrollment_id WHERE e.affiliate_id = ?`,
    ),
    pair(`SELECT sum(refunded_at >= ? AND refunded_at < ?) w, sum(refunded_at < ?) c FROM enrollments WHERE affiliate_id = ? AND refunded_at IS NOT NULL`),
  ]);
  const n = (v: number | null | undefined) => v ?? 0;
  return {
    window: { registrations: n(regs?.w), payments: n(paid?.w), joined: n(joined?.w), refunds: n(refunds?.w) },
    cumulative: { registrations: n(regs?.c), payments: n(paid?.c), joined: n(joined?.c), refunds: n(refunds?.c), awaitingPayment: n(regs?.c) - n(paid?.c) },
  };
}

export async function reportText(db: D1Database, campaign: Campaign, aff: Affiliate, start: number, end: number, partial = false) {
  const m = await reportMetrics(db, aff.id, start, end);
  return [
    `${partial ? 'PREVIEW (window still open) · ' : ''}${campaign.name}: referral report for ${aff.display_name}`,
    `Window: ${formatAddis(start)} → ${formatAddis(end)}`,
    `This window: registrations ${m.window.registrations}, confirmed payments ${m.window.payments}, joined ${m.window.joined}, refunds ${m.window.refunds}`,
    `Cumulative: registrations ${m.cumulative.registrations}, confirmed payments ${m.cumulative.payments}, joined ${m.cumulative.joined}, refunds ${m.cumulative.refunds}, awaiting payment ${m.cumulative.awaitingPayment}`,
    'Referral link enrollments only. Counts only; no participant or payment details.',
  ].join('\n');
}

/** Admin preview: last completed window and the current partial window, per affiliate. */
export async function reportPreview(env: Env): Promise<string> {
  const db = env.DB;
  const campaign = await getCampaign(db);
  if (!campaign) return 'No campaign.';
  const affiliates = await db.prepare('SELECT id, code, display_name, report_chat_id FROM affiliates WHERE campaign_id = ?').bind(campaign.id).all<Affiliate>();
  const current = reportWindowAt(clock.now());
  const out: string[] = [];
  for (const aff of affiliates.results) {
    out.push(await reportText(db, campaign, aff, current.start - REPORT_PERIOD_MS, current.start));
    out.push(await reportText(db, campaign, aff, current.start, current.end, true));
    out.push(`Recipient: ${aff.report_chat_id ? 'configured' : 'NOT CONFIGURED (reports are not sent)'}`);
  }
  const last = await db.prepare(`SELECT id, status, attempts, last_error FROM outbox WHERE kind = 'report' ORDER BY created_at DESC LIMIT 3`).all<{ id: string; status: string; attempts: number; last_error: string | null }>();
  out.push('Recent report sends: ' + (last.results.map((r) => `${r.id} ${r.status}${r.last_error ? ` (${r.last_error})` : ''}`).join('; ') || 'none'));
  return out.join('\n\n');
}

// Daily Influencer 1 email report (WO-047/048/049). Influencer 2 never gets one (DB CHECK + no code path).
// Stages: calculate -> immutable snapshot row (one per campaign/influencer/Addis day) -> delivery queue on the
// same row -> transport -> acknowledgement. Bounded retries; an unknown outcome is 'ambiguous' and only an
// admin may resend (/resend_report). A mock delivery is recorded as 'simulated', never as 'sent'. Real delivery
// (Resend) needs EMAIL_MODE=resend, EMAIL_LIVE_ENABLED=true, RESEND_API_KEY, EMAIL_FROM and a real recipient; Gmail
// (MC-EMAIL-GMAIL-001, reports/gmail.ts) needs EMAIL_MODE=gmail and the GMAIL_* secrets instead of the Resend key.
import { addisDate, addisDayStart, AFFILIATE_COMMISSION_MINOR, lastCompletedReportDay, rate, rate2 } from '@mc/domain';
import { alertAdmins, auditStmt, clock, config, getCampaign, liveEmailProblems, nowIso, randomId, type Env } from '../core.ts';
import { computeAnalytics, loadDataset, type Dataset } from '../analytics/index.ts';
import { gmailSend } from './gmail.ts';

const DAY_MS = 86400_000;
const MAX_ATTEMPTS = 5;
const LEASE_MS = 5 * 60_000;
const CATCH_UP_DAYS = 7; // missed cron days are generated late, at most this far back
const STALE_DELIVERY_MS = 7 * DAY_MS;
const BRAND = 'M_S Trading';

export interface ReportSnapshot {
  influencerName: string;
  campaignName: string;
  periodStartDate: string; // Addis calendar date covered
  generatedAt: string;
  link: { period: Block; toDate: ToDate }; // validated affiliate-link customers only (WO-055)
  // Snapshots generated before MC-INTEGRATION-005A also hold a 'selfReported' block; it is never rendered.
}
interface Block {
  newUsers: number;
  registrationStarted: number;
  registrationCompleted: number;
  verifiedPayments: number;
  pendingConfirmations: number; // open claims at generation time
  admissions: number;
  verifiedRevenueMinor: number;
  registrationRate: number | null; // of users first seen that day
  paymentRate: number | null;
  // WO-171 (snapshots from MC-INTEGRATION-007B on; older snapshots render without these rows)
  commissionPerPaymentMinor?: number;
  commissionMinor?: number;
  companyShareMinor?: number;
}
interface ToDate {
  users: number;
  verifiedPayments: number;
  verifiedRevenueMinor: number;
  paymentRate: number | null;
  registrations?: number;
  conversion?: number | null; // verified ÷ registrations, 2 decimals
  commissionMinor?: number;
  companyShareMinor?: number;
}

/** Only aggregate counts of Influencer 1's validated-link customers: no names, IDs, references, self-reported
 *  answers, other sources or client-wide totals. */
export function buildSnapshot(ds: Dataset, campaign: { name: string; opens_at: string }, influencerName: string, day: { start: number; end: number }, now: number): ReportSnapshot {
  const part = (category: 'influencer1_link') => {
    const p = computeAnalytics(ds, day, { categories: [category] }, now);
    const c = computeAnalytics(ds, { start: Math.min(Date.parse(campaign.opens_at), day.start), end: day.end }, { categories: [category] }, now);
    return {
      period: {
        newUsers: p.activity.newUsers,
        registrationStarted: p.activity.registrationStarted,
        registrationCompleted: p.activity.registrationCompleted,
        verifiedPayments: p.activity.verifiedPayments,
        pendingConfirmations: p.current.pendingClaims,
        admissions: p.activity.admissions,
        verifiedRevenueMinor: p.activity.verifiedRevenueMinor,
        registrationRate: p.cohort.registrationRate,
        paymentRate: p.cohort.paymentRate,
        // Same ledger and function as the dashboard (analytics.affiliate), so the two always reconcile.
        commissionPerPaymentMinor: AFFILIATE_COMMISSION_MINOR,
        commissionMinor: p.affiliate.commissionMinor,
        companyShareMinor: p.affiliate.companyShareMinor,
      },
      // Campaign to date, as of the end of the reported day (events after it are not included).
      toDate: {
        users: c.activity.newUsers,
        verifiedPayments: c.activity.verifiedPayments,
        verifiedRevenueMinor: c.activity.verifiedRevenueMinor,
        paymentRate: rate(c.activity.verifiedPayments, c.activity.newUsers),
        registrations: c.activity.registrationCompleted,
        conversion: rate2(c.activity.verifiedPayments, c.activity.registrationCompleted),
        commissionMinor: c.affiliate.commissionMinor,
        companyShareMinor: c.affiliate.companyShareMinor,
      },
    };
  };
  return { influencerName, campaignName: campaign.name, periodStartDate: addisDate(day.start), generatedAt: new Date(now).toISOString(), link: part('influencer1_link') };
}

const etb = (minor: number) => `${Math.trunc(minor / 100).toLocaleString('en-US')}.${String(Math.abs(minor % 100)).padStart(2, '0')} ETB`;
const pct = (v: number | null) => (v === null ? 'n/a' : `${v}%`);
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** `test` replaces the subject and adds a banner above the approved layout: the one-off acceptance send
 *  (scripts/email-live-test.mjs) and the 016A per-payment demonstration. The daily reports never pass it. */
export function renderReportEmail(s: ReportSnapshot, test?: { subject: string; banner: string }) {
  const subject = test?.subject ?? `${BRAND} daily report for ${s.influencerName}: ${s.periodStartDate}`;
  const rows = (b: Block): [string, string][] => [
    ['New users who started the bot', String(b.newUsers)],
    ['Registrations started', String(b.registrationStarted)],
    ['Registrations completed', String(b.registrationCompleted)],
    ['Verified paying customers', String(b.verifiedPayments)],
    ['Payments awaiting confirmation (at report time)', String(b.pendingConfirmations)],
    ['Admitted to the community', String(b.admissions)],
    ['Verified enrollment revenue', etb(b.verifiedRevenueMinor)],
    ['Registration rate (users first seen this day)', pct(b.registrationRate)],
    ['Payment rate (users first seen this day)', pct(b.paymentRate)],
    ...(b.commissionMinor === undefined
      ? []
      : ([
          ['Commission per verified paying customer', etb(b.commissionPerPaymentMinor ?? 0)],
          ['Your commission earned', etb(b.commissionMinor)],
          ['M_S Trading share of these payments', etb(b.companyShareMinor ?? 0)],
        ] as [string, string][])),
  ];
  const toDate = (t: ToDate): [string, string][] => [
    ['Users to date', String(t.users)],
    ...(t.registrations === undefined ? [] : ([['Registrations completed to date', String(t.registrations)]] as [string, string][])),
    ['Verified enrollments to date', String(t.verifiedPayments)],
    ...(t.conversion === undefined ? [] : ([['Conversion to date (verified ÷ registrations)', t.conversion === null ? 'n/a' : `${t.conversion.toFixed(2)}%`]] as [string, string][])),
    ['Verified revenue to date', etb(t.verifiedRevenueMinor)],
    ...(t.commissionMinor === undefined
      ? []
      : ([
          ['Your commission earned to date', etb(t.commissionMinor)],
          ['M_S Trading share to date', etb(t.companyShareMinor ?? 0)],
        ] as [string, string][])),
    ['Conversion to date (verified ÷ users)', pct(t.paymentRate)],
  ];
  const period = `${s.periodStartDate} 00:00 to 24:00 (Addis Ababa time)`;
  const commissionNote = s.link.period.commissionMinor === undefined
    ? 'No commission is calculated in this report.'
    : 'Commission is 500 ETB for each verified paying customer from your link; pending, failed, rejected and duplicate payments earn none. Commission shown is earned, not yet paid; the M_S Trading share is before other expenses.';
  const disclaimer = `Automatic report from ${BRAND}. Aggregate counts only: no customer names, phone numbers, Telegram IDs, account numbers or transaction references. "Verified" means the payment was matched to the merchant account; pending payments are not revenue. ${commissionNote}`;
  const text = [
    ...(test ? [test.banner, ''] : []),
    subject,
    `Reporting period: ${period}`,
    '',
    'YOUR AFFILIATE LINK (validated)',
    ...rows(s.link.period).map(([k, v]) => `- ${k}: ${v}`),
    'Campaign to date:',
    ...toDate(s.link.toDate).map(([k, v]) => `- ${k}: ${v}`),
    '',
    disclaimer,
  ].join('\n');
  const table = (title: string, items: [string, string][], note?: string) =>
    `<h2 style="font-size:16px;margin:24px 0 8px;color:#0f3d2e">${esc(title)}</h2>${note ? `<p style="margin:0 0 8px;font-size:13px;color:#475569">${esc(note)}</p>` : ''}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px">${items
      .map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#334155">${esc(k)}</td><td align="right" style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-weight:600;color:#0f172a;white-space:nowrap">${esc(v)}</td></tr>`)
      .join('')}</table>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px"><tr><td style="padding:24px">
${test ? `<p style="margin:0 0 16px;padding:10px 12px;border-radius:6px;background:#fef3c7;color:#78350f;font-size:13px;font-weight:700">${esc(test.banner)}</p>` : ''}<p style="margin:0;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#0f3d2e;font-weight:700">${BRAND}</p>
<h1 style="font-size:20px;margin:4px 0 4px;color:#0f172a">Daily report for ${esc(s.influencerName)}</h1>
<p style="margin:0;font-size:14px;color:#475569">${esc(s.campaignName)} · Reporting period: ${esc(period)}</p>
${table('Your affiliate link (validated)', rows(s.link.period))}${table('Campaign to date: affiliate link', toDate(s.link.toDate))}
<p style="margin:24px 0 0;font-size:12px;color:#64748b">${esc(disclaimer)}</p></td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}

// ---- Transport ----
export class EmailError extends Error {
  readonly permanent: boolean;
  readonly retryAfterMs: number | undefined; // provider's Retry-After (429/503), honoured as a minimum backoff
  constructor(message: string, permanent: boolean, retryAfterMs?: number) {
    super(message);
    this.permanent = permanent; // plain field: Node's type stripping (scripts) cannot run parameter properties
    this.retryAfterMs = retryAfterMs;
  }
}
/** The provider may have accepted the message (timeout or network error after the request left): never re-sent
 *  automatically; the row becomes 'ambiguous' for owner reconciliation (MC-EMAIL-GMAIL-001). */
export class EmailAmbiguousError extends Error {}
/** Backoff after a failed attempt: exponential, never sooner than the provider asked. */
export const retryDelayMs = (attempts: number, e: unknown) => Math.max(2 ** attempts * 60_000, e instanceof EmailError ? (e.retryAfterMs ?? 0) : 0);
/** MC-EMAIL-GMAIL-001: production is daily only, whatever INFLUENCER_REPORT_MODE says (per_payment is a staging demonstration). */
export const reportModeOf = (cfg: ReturnType<typeof config>) => (cfg.production ? ('daily' as const) : cfg.reportMode);
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string; // same key -> the provider sends at most once (Resend keeps keys for 24 hours)
}
interface Transport {
  name: 'mock' | 'resend' | 'gmail';
  /** Status recorded on success: a mock delivery is never 'sent'. */
  okStatus: 'simulated' | 'sent';
  send(m: EmailMessage): Promise<unknown>;
}
/** Local/test transport: records messages in memory, never touches the network. */
export const mockEmail = {
  sent: [] as EmailMessage[],
  fail: null as null | ((m: EmailMessage) => Error | undefined),
  reset() {
    this.sent = [];
    this.fail = null;
  },
};
const RESEND_URL = 'https://api.resend.com/emails';
const SEND_TIMEOUT_MS = 15_000;

/** Resend HTTPS API (WO-090). Errors are classified, never echoed: no address, key or provider body is kept.
 *  Returns the provider's message id. Exported for the one-off acceptance send only. */
export async function resendSend(env: Pick<Env, 'RESEND_API_KEY' | 'EMAIL_FROM'>, m: EmailMessage): Promise<string> {
  let res: Response;
  try {
    res = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': m.idempotencyKey },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [m.to], subject: m.subject, html: m.html, text: m.text }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    // Timeout or network: the provider may or may not have it. Retrying with the same idempotency key cannot
    // produce a second email while Resend remembers the key (24 h; retries end within about an hour).
    throw new EmailError('network', false);
  }
  if (res.ok) {
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
    if (typeof body?.id === 'string') return body.id;
    throw new Error('accepted without a message id'); // unknown outcome: 'ambiguous', an admin decides
  }
  if (res.status === 409) throw new Error('idempotency conflict'); // same key in flight or reused: ambiguous
  if (res.status === 429 || res.status >= 500) throw new EmailError(`http_${res.status}`, false);
  throw new EmailError(`http_${res.status}`, true); // 400/401/403/422: configuration or sender problem
}

/** Mock in local/test; Resend or Gmail only when every live setting is present (liveEmailProblems). Otherwise nothing:
 *  exactly one provider is ever selected, and an incomplete one never falls back to the other. */
function emailTransport(env: Env): Transport | null {
  const mode = config(env).emailMode;
  if (mode === 'mock')
    return {
      name: 'mock',
      okStatus: 'simulated',
      send: async (m) => {
        const err = mockEmail.fail?.(m);
        if (err) throw err;
        mockEmail.sent.push(m);
      },
    };
  if (mode === 'resend' && liveEmailProblems(env).length === 0) return { name: 'resend', okStatus: 'sent', send: (m) => resendSend(env, m) };
  if (mode === 'gmail' && liveEmailProblems(env).length === 0) return { name: 'gmail', okStatus: 'sent', send: (m) => gmailSend(env, m) };
  return null;
}

// ---- Generation ----
/** Idempotent: one snapshot per completed Addis day (unique key). Safe to run on every cron tick. */
export async function generateDailyReports(env: Env): Promise<number> {
  const cfg = config(env);
  if (!cfg.reportEnabled || reportModeOf(cfg) !== 'daily') return 0; // 016A: never both modes at once
  const db = env.DB;
  const camp = await getCampaign(db);
  if (!camp) return 0;
  const now = clock.now();
  const last = lastCompletedReportDay(now, cfg.reportDelayMs);
  const opens = Date.parse(camp.opens_at);
  const closes = Date.parse(camp.closes_at);
  let ds: Dataset | null = null;
  let created = 0;
  for (let i = CATCH_UP_DAYS - 1; i >= 0; i--) {
    const day = { start: last.start - i * DAY_MS, end: last.end - i * DAY_MS };
    if (day.end <= opens || day.start >= closes) continue;
    const exists = await db.prepare(`SELECT 1 FROM influencer_reports WHERE campaign_id = ? AND influencer = 'influencer1' AND period_start = ?`).bind(camp.id, new Date(day.start).toISOString()).first();
    if (exists) continue;
    ds ??= await loadDataset(db);
    if (!ds) return created;
    const snapshot = buildSnapshot(ds, camp, cfg.influencerNames.influencer1, day, now);
    const r = await db
      .prepare(
        `INSERT OR IGNORE INTO influencer_reports (id, campaign_id, influencer, period_start, period_end, snapshot, generated_at, status, next_attempt_at) VALUES (?, ?, 'influencer1', ?, ?, ?, ?, 'pending', ?)`,
      )
      .bind(randomId('r_'), camp.id, new Date(day.start).toISOString(), new Date(day.end).toISOString(), JSON.stringify(snapshot), nowIso(), nowIso())
      .run();
    created += r.meta.changes;
  }
  return created;
}

interface ReportRow {
  id: string;
  snapshot: string;
  attempts: number;
  resend_count: number;
  period_end: string;
}

/** Delivers due reports. With delivery disabled nothing changes: rows stay queued and visible as pending. */
export async function deliverDailyReports(env: Env, limit = 10): Promise<{ delivered: number; failed: number }> {
  const cfg = config(env);
  const transport = cfg.influencerProgram && reportModeOf(cfg) === 'daily' ? emailTransport(env) : null; // 016A, 039D: queued daily rows wait while the demonstration runs or the programme is off
  if (!transport) return { delivered: 0, failed: 0 };
  const db = env.DB;
  const recipient = env.INFLUENCER_1_EMAIL?.trim();
  const due = await db.prepare(`SELECT id, snapshot, attempts, resend_count, period_end FROM influencer_reports WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY period_start LIMIT ?`).bind(nowIso(), limit).all<ReportRow>();
  let delivered = 0;
  let failed = 0;
  for (const row of due.results) {
    const lease = await db.prepare(`UPDATE influencer_reports SET next_attempt_at = ? WHERE id = ? AND status = 'pending' AND next_attempt_at <= ?`).bind(new Date(clock.now() + LEASE_MS).toISOString(), row.id, nowIso()).run();
    if (lease.meta.changes !== 1) continue; // another run holds it
    const finish = (status: string, error: string | null) => db.prepare(`UPDATE influencer_reports SET status = ?, last_error = ?, transport = ? WHERE id = ?`).bind(status, error, transport.name, row.id);
    if (!recipient) {
      await finish('skipped', 'no_recipient_configured').run();
      continue;
    }
    if (row.resend_count === 0 && clock.now() - Date.parse(row.period_end) > STALE_DELIVERY_MS) {
      await finish('skipped', 'too_old_to_send').run();
      continue;
    }
    const email = renderReportEmail(JSON.parse(row.snapshot) as ReportSnapshot);
    try {
      const messageId = await transport.send({ to: recipient, ...email, idempotencyKey: `report:${row.id}:${row.resend_count}` });
      await db.batch([
        db.prepare(`UPDATE influencer_reports SET status = ?, attempts = attempts + 1, last_error = NULL, transport = ?, delivered_at = ? WHERE id = ?`).bind(transport.okStatus, transport.name, nowIso(), row.id),
        ...(typeof messageId === 'string' ? [auditStmt(db, 'system', 'email_accepted', row.id, { provider: transport.name, messageId })] : []),
      ]);
      delivered++;
    } catch (e) {
      failed++;
      const attempts = row.attempts + 1;
      // Redacted: error class or reason code only, never the address, token or provider response body.
      const reason = e instanceof EmailError ? (e.message === 'reauthorization_required' ? e.message : e.permanent ? 'permanent_failure' : 'temporary_failure') : 'unknown_outcome';
      const status = !(e instanceof EmailError) ? 'ambiguous' : e.permanent || attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
      await db.batch([
        db.prepare(`UPDATE influencer_reports SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, transport = ? WHERE id = ?`).bind(status, attempts, new Date(clock.now() + retryDelayMs(attempts, e)).toISOString(), reason, transport.name, row.id),
        ...(status === 'pending' ? [] : alertAdmins(db, env, `email-report:${row.id}:${row.resend_count}`, `Daily influencer report ${row.id} is ${status} (${reason}). Check, then /resend_report ${row.id} <reason>.`)),
      ]);
    }
  }
  return { delivered, failed };
}

/**
 * MC-CUSTOMER-FLOW-AND-REPORTING-016A, TEMPORARY demonstration (INFLUENCER_REPORT_MODE=per_payment): the report for one confirmed,
 * allocated Kmoney (validated affiliate link) payment, sent only to EMAIL_TEST_RECIPIENT. Never Bertemios or M_S Trading (D-116 final,
 * MC-FINAL-INTEGRATION-017). Same snapshot and layout as the daily report, covering
 * the payment's Addis day up to now (database figures only: allocations, commission ledger). 'skipped' when the mode, the switch,
 * the transport or the recipient is missing; a provider error throws and the outbox retries with the same idempotency key.
 */
export async function sendPaymentReport(env: Env, allocationId: string): Promise<'skipped' | undefined> {
  const cfg = config(env);
  const to = env.EMAIL_TEST_RECIPIENT?.trim();
  const transport = cfg.reportEnabled && reportModeOf(cfg) === 'per_payment' && to ? emailTransport(env) : null;
  if (!transport || !to) return 'skipped';
  const db = env.DB;
  const row = await db.prepare('SELECT a.created_at, e.pricing_basis FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id WHERE a.id = ?').bind(allocationId).first<{ created_at: string; pricing_basis: string }>();
  const camp = await getCampaign(db);
  if (!row || !camp || row.pricing_basis !== 'influencer1_link') return 'skipped'; // also stops a Bertemios job queued before 017
  const ds = await loadDataset(db);
  if (!ds) return 'skipped';
  const now = clock.now();
  const start = addisDayStart(addisDate(Date.parse(row.created_at)))!;
  const end = Math.min(start + DAY_MS, Math.max(now, Date.parse(row.created_at)) + 1);
  const name = cfg.influencerNames.influencer1;
  const s = buildSnapshot(ds, camp, name, { start, end }, now);
  const upTo = new Date(end - 1 + 3 * 3600_000).toISOString().slice(11, 16);
  const email = renderReportEmail(s, {
    subject: `${BRAND} report for ${name}: payment confirmed, ${s.periodStartDate}`,
    banner: `Demonstration report, sent because a payment was confirmed (temporary mode). Figures cover ${s.periodStartDate} from 00:00 to ${upTo} Addis Ababa time.`,
  });
  const messageId = await transport.send({ to, ...email, idempotencyKey: `influencer-report:${allocationId}` });
  // Accepted already: a failing audit write must not make the outbox send it again.
  if (typeof messageId === 'string') await auditStmt(db, 'system', 'email_accepted', allocationId, { provider: transport.name, messageId }).run().catch(() => undefined);
}

export async function resendReport(env: Env, actor: string, id: string, reason: string): Promise<string> {
  if (!id || reason.length < 8) return 'Usage: /resend_report <reportId> <reason, 8+ characters>';
  const db = env.DB;
  const r = await db.batch([
    db.prepare(`UPDATE influencer_reports SET status = 'pending', attempts = 0, resend_count = resend_count + 1, next_attempt_at = ?, last_error = NULL WHERE id = ? AND status IN ('sent', 'simulated', 'failed', 'ambiguous', 'skipped')`).bind(nowIso(), id),
    db.prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, ?, 'report_resend', ?, ? WHERE changes() = 1`).bind(nowIso(), actor, id, JSON.stringify({ reason })),
  ]);
  if (r[0]!.meta.changes !== 1) return 'Report not found, or it is still queued; nothing changed.';
  return `Report ${id} re-queued (same snapshot). If its earlier status was "ambiguous" or "sent", the recipient may get it twice.`;
}


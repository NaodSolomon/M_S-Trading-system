// Shared environment, config and small helpers. Every flag fails closed.
import { CATEGORIES, DEFAULT_DISCOUNT_CATEGORIES, type Category } from '@mc/domain';

/** 024 founder decision: raw merchant SMS text (and the receipt link in it) lives 30 x 24 h from its first arrival on the phone. */
export const RAW_SMS_RETENTION_DAYS = 30;
/** SQL: the raw-text anchor of an sms_candidates row (alias s.): the earlier of phone arrival and server receipt, never later. */
export const SMS_ARRIVAL = (a = '') => `strftime('%Y-%m-%dT%H:%M:%fZ', min(${a}occurred_at, ${a}received_at))`;
/** Cutoff ISO time: rows whose SMS_ARRIVAL is before it have expired raw text. */
export const rawSmsCutoff = (now = clock.now()) => new Date(now - RAW_SMS_RETENTION_DAYS * 86400_000).toISOString();

export interface Env {
  DB: D1Database;
  ENVIRONMENT?: string;
  TELEGRAM_MODE?: string; // disabled | mock | live
  TELEGRAM_TIMEOUT_MS?: string; // 029A: per Telegram request (default 8000, 1000-30000); uploads 20 s
  OUTBOX_REQUEST_BATCH?: string; // 028B: outbox items per request-triggered run (default 25, max 100)
  OUTBOX_SCHEDULED_BATCH?: string; // 028B: outbox items per cron run (default 25, max 100)
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  MASTERCLASS_CHAT_ID?: string;
  MASTERCLASS_VIDEO_FILE_ID?: string; // Telegram file_id of the uploaded masterclass video (admin: reply to it with /videoid)
  MASTERCLASS_VIDEO_PUBLIC?: string; // 'true' only when public distribution is approved; otherwise paid customers with active access only
  ADMIN_TELEGRAM_IDS?: string;
  // Who may talk to a non-production bot (007D WO-007D-02): comma-separated Telegram user ids. Prefer a Worker secret.
  PRESENTATION_MODE?: string; // qa (default) | demo: customer wording of the non-production live bot only (MC-TELEGRAM-FINAL-001)
  RECEIVING_ACCOUNTS?: string;
  ALLOWED_TEMPLATES?: string;
  MERCHANT_SMS_SENDERS?: string; // verified CBE/telebirr sender ids the receiver may capture from (empty = capture off)
  SMS_CANDIDATE_RETENTION_DAYS?: string; // 024: ignored. Raw merchant SMS retention is fixed at 30 days from first arrival (founder decision)
  // MC-LIVE-CORRECTIONS-021 (D-126): 'mistral' = merchant SMS fields come from Mistral text extraction in the receipt processor (needs
  // migration 0015 and MANAGED_SMS=mistral there), every value checked against the original SMS here. Anything else (default):
  // the deterministic extraction at capture. Off until the founder confirms merchant authorization and privacy approval.
  MERCHANT_SMS_EXTRACTION?: string;
  ALLOW_SYNTHETIC_EVENTS?: string;
  PAYMENT_FLOW_ENABLED?: string;
  AUTO_MATCH_CBE_ENABLED?: string;
  AUTO_MATCH_TELEBIRR_ENABLED?: string;
  // MC-FINAL-OCR-011B. Automatic approval needs AUTO_MATCH_<PROVIDER>_ENABLED AND REFERENCE_REDEMPTION; both default off (fail closed).
  REFERENCE_REDEMPTION?: string; // 'true': an independently verified, unused merchant reference may be redeemed by the customer who submits it (no payer binding)
  MANUAL_APPROVAL_OVERRIDE?: string; // 'true': EMERGENCY ONLY, re-enables /approve, /approve_statement, /sms_accept, /link_credit and the human review queue
  PAYMENT_WINDOW_HOURS?: string;
  PUBLIC_BASE_URL?: string; // https origin of this Worker: dashboard sign-in links
  SUPPORT_CONTACT?: string; // owner-supplied support contact; unset -> generic guidance
  COURSE_DESCRIPTION?: string; // retired in 007C: the About texts are docs/content/masterclass/about.{en,am}.txt (telegram/about.ts)
  COURSE_DESCRIPTION_AM?: string; // retired in 007C (see above)
  PAYMENT_INSTRUCTIONS?: string; // owner-approved "where to pay" text (English); unset -> generic wording
  PAYMENT_INSTRUCTIONS_AM?: string; // Amharic version; unset -> the English text
  // Native Telegram receipts (WO-071/072): shared secret of the local receipt processor (32+ chars). Unset ->
  // attachments get the "temporarily unavailable" reply and manual reference entry.
  RECEIPT_PROCESSOR_TOKEN?: string;
  // MC-INTEGRATED-RELEASE-022: customer PDF receipts. Only the exact value 'true' accepts them; default OFF (screenshots and typed references only).
  PDF_RECEIPT_ENABLED?: string;
  // Marketing (WO-040..042). Names are placeholders until the owner supplies them.
  INFLUENCER_1_NAME?: string;
  DEMO_RESET_ON_START?: string; // 'true' (non-production only): an explicit /start by a customer without an enrollment restarts onboarding
  TEST_RESET_ENABLED?: string; // 034A: 'true' with ENVIRONMENT=test only: the owner's Testing tools reset (dashboard). Default off.
  SUPPORT_TICKETS_ENABLED?: string; // 'true': two-way support tickets (007C WO-220..225); otherwise the contact line only
  DASHBOARD_ROLES?: string; // 'tgid:role,...' with role owner | finance | support | viewer (007C WO-223)
  INFLUENCER_2_NAME?: string;
  // 039D: only 'true' runs the influencer programme (Kmoney, Bertemios). Otherwise: no questionnaire, no referral, no influencer price,
  // commission or report; every new enrollment pays the direct price. Nothing is deleted, so 'true' brings all of it back.
  INFLUENCER_PROGRAM_ENABLED?: string;
  DISCOUNT_CATEGORIES?: string; // default: influencer1_link,influencer2 (+ legacy_influencer1_self, D22)
  // Daily Influencer 1 report (WO-047..049)
  EMAIL_TEST_RECIPIENT?: string; // non-production only: the one address real email may reach; production ignores it
  INFLUENCER_1_EMAIL?: string; // unset -> reports are generated but never delivered
  INFLUENCER_REPORT_ENABLED?: string; // 'false' stops generation
  // MC-CUSTOMER-FLOW-AND-REPORTING-016A: 'daily' (default, the commercial policy: one report a day after Addis midnight) or
  // 'per_payment' (TEMPORARY demonstration: one report per confirmed Kmoney/Bertemios payment, to EMAIL_TEST_RECIPIENT only).
  INFLUENCER_REPORT_MODE?: string;
  REPORT_DELAY_MINUTES?: string; // after Addis midnight; default 5 (00:05 EAT)
  EMAIL_MODE?: string; // disabled (default) | mock | resend | gmail (exactly one transport; never a fallback to another)
  // Live email (WO-090): all of these, or nothing is sent. The key is a Worker secret, never a var.
  EMAIL_LIVE_ENABLED?: string; // 'true' to allow real delivery
  EMAIL_FROM?: string; // verified sender, e.g. "M_S Trading <reports@example.com>"
  RESEND_API_KEY?: string;
  // MC-EMAIL-GMAIL-001: Gmail API transport (EMAIL_MODE=gmail). The three credentials are Worker secrets (scripts/gmail-authorize.mjs).
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REFRESH_TOKEN?: string; // gmail.send scope only
  GMAIL_SENDER?: string; // the authorized mailbox address; when set, the EMAIL_FROM address must equal it
  // Client dashboard (WO-050): Telegram IDs allowed read-only access, in addition to admins.
  DASHBOARD_VIEWER_IDS?: string;
}

const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

// Dashboard staff roles (007C WO-223). Admins are owners and DASHBOARD_VIEWER_IDS are viewers unless DASHBOARD_ROLES
// says otherwise. Roles govern the dashboard only: bot admin commands (approvals) still need ADMIN_TELEGRAM_IDS.
// 022: 'reviewer' = an explicitly named CBE payment reviewer (full evidence, reserve, verify/reject); never analytics or settings.
export const DASHBOARD_ROLE_NAMES = ['owner', 'finance', 'support', 'viewer', 'reviewer'] as const;
export type DashboardRole = (typeof DASHBOARD_ROLE_NAMES)[number];
const PERMS = {
  analytics: ['owner', 'finance', 'viewer'],
  support: ['owner', 'support'],
  customers: ['owner', 'support', 'reviewer'], // customer status list (no financial evidence)
  cbe_review: ['owner', 'reviewer'], // manual CBE queue, merchant SMS text, decisions
  cbe_switch: ['owner'], // the Manual CBE verification switch
  test_reset: ['owner'], // 034A: Testing tools (also needs TEST_RESET_ENABLED, ENVIRONMENT=test and the database marker)
} as const satisfies Record<string, readonly DashboardRole[]>;
export type DashboardPerm = keyof typeof PERMS;

const outboxBatch = (v: string | undefined) => (/^\d+$/.test(v?.trim() ?? '') ? Math.min(Math.max(Number(v), 1), 100) : 25);

export function config(env: Env) {
  const production = env.ENVIRONMENT === 'production';
  // SEC-05: synthetic payments only where the environment says it is local or test; unset or misspelled refuses them.
  const devLike = env.ENVIRONMENT === 'local' || env.ENVIRONMENT === 'test';
  const influencerProgram = env.INFLUENCER_PROGRAM_ENABLED === 'true';
  return {
    production,
    paymentFlow: env.PAYMENT_FLOW_ENABLED === 'true',
    referenceRedemption: env.REFERENCE_REDEMPTION === 'true',
    manualApprovalOverride: env.MANUAL_APPROVAL_OVERRIDE === 'true',
    autoMatchEnv: { cbe: env.AUTO_MATCH_CBE_ENABLED === 'true', telebirr: env.AUTO_MATCH_TELEBIRR_ENABLED === 'true' } as Record<string, boolean>,
    allowSynthetic: env.ALLOW_SYNTHETIC_EVENTS === 'true' && devLike,
    admins: list(env.ADMIN_TELEGRAM_IDS).filter((id) => /^[1-9][0-9]*$/.test(id)),
    receivingAccounts: list(env.RECEIVING_ACCOUNTS),
    // Synthetic templates can never be allowlisted in production, whatever the config says.
    allowedTemplates: list(env.ALLOWED_TEMPLATES).filter((t) => devLike || !t.startsWith('synthetic-')),
    // "ID" or "ID:cbe" / "ID:telebirr" (the provider the owner verified for that sender). Empty by default: capture off.
    merchantSenders: Object.fromEntries(list(env.MERCHANT_SMS_SENDERS).map((e) => e.split(':').map((x) => x.trim())).filter(([id]) => /^[A-Za-z0-9+._ -]{2,20}$/.test(id ?? '')).map(([id, pv]) => [id!.toUpperCase(), pv === 'cbe' || pv === 'telebirr' ? pv : null])) as Record<string, 'cbe' | 'telebirr' | null>,
    smsExtraction: env.MERCHANT_SMS_EXTRACTION === 'mistral' ? ('mistral' as const) : ('deterministic' as const),
    smsRetentionDays: RAW_SMS_RETENTION_DAYS, // 024: fixed; never extended by a claim, reservation, view, retry or duplicate
    windowHours: Math.min(Math.max(Number(env.PAYMENT_WINDOW_HOURS) || 72, 1), 24 * 14),
    // 028B: outbox items per run. Unset or invalid = 25 (the former fixed size, and the rollback). At most 100: one item needs
    // about 6-8 D1 queries and Workers Paid allows 1,000 per invocation (tests/e2e/outbox-028b.test.ts measures it).
    outboxRequestBatch: outboxBatch(env.OUTBOX_REQUEST_BATCH),
    outboxScheduledBatch: outboxBatch(env.OUTBOX_SCHEDULED_BATCH),
    chatId: env.MASTERCLASS_CHAT_ID ?? '',
    viewers: list(env.DASHBOARD_VIEWER_IDS).filter((id) => /^[1-9][0-9]*$/.test(id)),
    dashboardRoles: Object.fromEntries(
      list(env.DASHBOARD_ROLES)
        .map((e) => e.split(':').map((s) => s.trim()))
        .filter(([id, role]) => /^[1-9][0-9]*$/.test(id ?? '') && (DASHBOARD_ROLE_NAMES as readonly string[]).includes(role ?? '')),
    ) as Record<string, DashboardRole>,
    influencerProgram,
    discountCategories: !influencerProgram ? [] : env.DISCOUNT_CATEGORIES === undefined ? DEFAULT_DISCOUNT_CATEGORIES : (list(env.DISCOUNT_CATEGORIES).filter((c) => (CATEGORIES as readonly string[]).includes(c)) as Category[]),
    // Founder-approved commercial names (007C WO-209); stable internal ids stay influencer1/influencer2.
    influencerNames: { influencer1: env.INFLUENCER_1_NAME?.trim() || 'Kmoney', influencer2: env.INFLUENCER_2_NAME?.trim() || 'Bertemios' },
    reportEnabled: influencerProgram && env.INFLUENCER_REPORT_ENABLED !== 'false',
    // Production is always daily (022): a leftover per_payment setting is named by missingConfig and never queues per-payment mail.
    reportMode: env.INFLUENCER_REPORT_MODE === 'per_payment' && !production ? ('per_payment' as const) : ('daily' as const),
    supportTickets: env.SUPPORT_TICKETS_ENABLED === 'true',
    demoReset: env.DEMO_RESET_ON_START === 'true' && env.ENVIRONMENT !== 'production',
    testReset: env.TEST_RESET_ENABLED === 'true' && env.ENVIRONMENT === 'test', // 034A: exact 'test', so production, local or a typo never qualify
    reportDelayMs: Math.min(Math.max(Number(env.REPORT_DELAY_MINUTES ?? 5) || 0, 0), 600) * 60_000,
    emailMode: env.EMAIL_MODE === 'mock' ? ('mock' as const) : env.EMAIL_MODE === 'resend' ? ('resend' as const) : env.EMAIL_MODE === 'gmail' ? ('gmail' as const) : ('disabled' as const),
    receiptToken: (env.RECEIPT_PROCESSOR_TOKEN ?? '').length >= 32 ? env.RECEIPT_PROCESSOR_TOKEN! : null,
    pdfReceipts: env.PDF_RECEIPT_ENABLED === 'true',
    // The real bot outside production: every customer message carries the test-only notice (spec, implementation notes).
    liveTest: env.TELEGRAM_MODE === 'live' && !production,
    // Presentation is wording only and never enables anything: production always presents as production; elsewhere
    // only the exact value "demo" selects the restricted-demonstration disclosure, anything else is internal QA.
    presentation: production ? ('production' as const) : env.PRESENTATION_MODE === 'demo' ? ('demo' as const) : ('qa' as const),
  };
}

const TELEGRAM_USER_ID = /^[1-9][0-9]{0,15}$/;
/** A positive Telegram user id that survives a round trip through a JS number (no floats, signs, zeros or overflow). */
export const isTelegramUserId = (id: string) => TELEGRAM_USER_ID.test(id) && Number.isSafeInteger(Number(id));

export function roleOf(env: Env, tgId: string): DashboardRole | null {
  const cfg = config(env);
  return cfg.dashboardRoles[tgId] ?? (cfg.admins.includes(tgId) ? 'owner' : cfg.viewers.includes(tgId) ? 'viewer' : null);
}
export function can(env: Env, tgId: string, perm: DashboardPerm) {
  const role = roleOf(env, tgId);
  return !!role && (PERMS[perm] as readonly string[]).includes(role);
}
/** Telegram ids that may handle support tickets (assignment choices). */
export function supportStaff(env: Env) {
  const cfg = config(env);
  return [...new Set([...cfg.admins, ...Object.keys(cfg.dashboardRoles)])].filter((id) => can(env, id, 'support'));
}

/**
 * MC-FINAL-OCR-011B: one customer verification attempt (receipt reading, or waiting for merchant evidence) may take this long.
 * MC-LIVE-CORRECTIONS-019C (D-121): 120 seconds, approved by the founder (was 60). The ONE clock for the whole attempt: the receipt job
 * lives this long from its creation, its lease ends at it, a claim made from the receipt inherits the job's start, and a claim typed by
 * hand starts its own. Nothing restarts it. The scheduler ends an overdue attempt within a minute of the deadline; the deadline itself is
 * checked again whenever the claim is evaluated, so a late scheduler or a late message never lets an expired attempt be allocated.
 */
export const ATTEMPT_DEADLINE_MS = 120_000;

/** Test seam: override in tests to control time. */
export const clock = { now: () => Date.now() };
export const nowIso = () => new Date(clock.now()).toISOString();

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export function randomId(prefix: string, len = 12): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return prefix + Array.from(bytes, (b) => ALPHABET[b % 32]).join('');
}

export function randomCode(len = 8): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'.padEnd(32, '9');
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => alphabet[b % 32]).join('');
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** MC-038: an SQL condition evaluated inside the batch; a guarded row is written only while it holds (same transaction). */
export type Guard = { sql: string; binds: unknown[] };
const rowOf = (n: number, when?: Guard) => (when ? `SELECT ${Array(n).fill('?').join(', ')} WHERE ${when.sql}` : `VALUES (${Array(n).fill('?').join(', ')})`);

export function auditStmt(db: D1Database, actor: string, action: string, subject: string | null, detail?: unknown, when?: Guard) {
  return db
    .prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) ${rowOf(5, when)}`)
    .bind(nowIso(), actor, action, subject, detail === undefined ? null : JSON.stringify(detail), ...(when?.binds ?? []));
}

export async function audit(db: D1Database, actor: string, action: string, subject: string | null, detail?: unknown) {
  await auditStmt(db, actor, action, subject, detail).run();
}

/**
 * Per-client failure limit (SEC-03/SEC-04). The client is identified by a truncated hash of Cloudflare's
 * cf-connecting-ip ("local" when absent, as in local development); rows live one day (scheduled prune).
 */
export async function clientOf(req: Request): Promise<string> {
  return (await sha256Hex(`client:${req.headers.get('cf-connecting-ip') ?? 'local'}`)).slice(0, 16);
}
export async function overLimit(db: D1Database, bucket: string, client: string, limit: number, windowMs: number) {
  const since = new Date(clock.now() - windowMs).toISOString();
  const n = (await db.prepare('SELECT count(*) n FROM rate_events WHERE bucket = ? AND client = ? AND at >= ?').bind(bucket, client, since).first<{ n: number }>())?.n ?? 0;
  return n >= limit;
}
export const rateEventStmt = (db: D1Database, bucket: string, client: string) => db.prepare('INSERT INTO rate_events (bucket, client, at) VALUES (?, ?, ?)').bind(bucket, client, nowIso());

export function outboxStmt(db: D1Database, kind: string, dedupeKey: string, payload: unknown, when?: Guard) {
  // chat_id (022): customer messages are ordered per chat (jobs/outbox.ts); admin alerts carry their own chat too (harmless).
  const chat = (payload as { chatId?: unknown } | null)?.chatId;
  return db
    .prepare(`INSERT OR IGNORE INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at, chat_id) ${rowOf(7, when)}`)
    .bind(randomId('o_'), kind, dedupeKey, JSON.stringify(payload), nowIso(), nowIso(), typeof chat === 'string' ? chat : null, ...(when?.binds ?? []));
}

/** Queue a text notification to every configured admin (deduplicated by key). */
export function alertAdmins(db: D1Database, env: Env, key: string, text: string, when?: Guard) {
  return config(env).admins.map((chatId) => outboxStmt(db, 'notify', `alert:${key}:${chatId}`, { chatId, text }, when));
}

/** Missing owner/client configuration, for /health and the dashboard. Names only, never values. */
export function missingConfig(env: Env): string[] {
  const out: string[] = [];
  const cfg = config(env);
  if (!cfg.admins.length) out.push('ADMIN_TELEGRAM_IDS');
  if (!cfg.chatId) out.push('MASTERCLASS_CHAT_ID');
  if (!env.SUPPORT_CONTACT) out.push('SUPPORT_CONTACT');
  if (!env.PUBLIC_BASE_URL) out.push('PUBLIC_BASE_URL (dashboard address)');
  if (!env.PAYMENT_INSTRUCTIONS) out.push('PAYMENT_INSTRUCTIONS');
  if (!env.PAYMENT_INSTRUCTIONS_AM) out.push('PAYMENT_INSTRUCTIONS_AM');
  if (!cfg.receiptToken) out.push('RECEIPT_PROCESSOR_TOKEN (32+ characters)');
  if (cfg.influencerProgram && !env.INFLUENCER_1_EMAIL) out.push('INFLUENCER_1_EMAIL');
  if (!cfg.viewers.length) out.push('DASHBOARD_VIEWER_IDS');
  if (!env.ENVIRONMENT) out.push('ENVIRONMENT (unset: synthetic payments are refused)');
  if (env.ALLOW_SYNTHETIC_EVENTS === 'true' && !cfg.allowSynthetic) out.push(`ALLOW_SYNTHETIC_EVENTS is ignored outside local/test`);
  // SEC-10: the webhook secret is the only thing between the internet and the bot's update route.
  if (env.TELEGRAM_MODE === 'live' && (env.TELEGRAM_WEBHOOK_SECRET ?? '').length < 32) out.push('TELEGRAM_WEBHOOK_SECRET (32+ random characters)');
  // Commercial operation: leftovers from staging are named, never silently honoured (they are ignored in production).
  if (cfg.production && env.EMAIL_TEST_RECIPIENT) out.push('EMAIL_TEST_RECIPIENT must be removed (the test-recipient override is ignored in production)');
  if (cfg.production && env.DEMO_RESET_ON_START === 'true') out.push('DEMO_RESET_ON_START must be false (ignored in production)');
  if (cfg.production && env.TEST_RESET_ENABLED === 'true') out.push('TEST_RESET_ENABLED must be false (refused in production)');
  if (cfg.production && env.ALLOW_SYNTHETIC_EVENTS === 'true') out.push('ALLOW_SYNTHETIC_EVENTS must be false (ignored in production)');
  if (cfg.production && env.PRESENTATION_MODE !== undefined) out.push('PRESENTATION_MODE is ignored in production');
  else if (env.PRESENTATION_MODE !== undefined && !['qa', 'demo'].includes(env.PRESENTATION_MODE)) out.push(`PRESENTATION_MODE=${env.PRESENTATION_MODE} is not supported (qa or demo): internal QA wording is used`);
  if (cfg.production && env.INFLUENCER_REPORT_MODE === 'per_payment') out.push('INFLUENCER_REPORT_MODE=per_payment is ignored in production (daily report only)');
  if (env.EMAIL_MODE && !['mock', 'disabled', 'resend', 'gmail'].includes(env.EMAIL_MODE)) out.push(`EMAIL_MODE=${env.EMAIL_MODE} is not supported (disabled, mock, resend or gmail)`);
  if (env.EMAIL_MODE === 'resend' || env.EMAIL_MODE === 'gmail') out.push(...liveEmailProblems(env).map((p) => `email: ${p}`));
  return out;
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}

export interface Campaign {
  id: string;
  name: string;
  currency: string;
  direct_price_minor: number;
  referral_price_minor: number;
  influencer2_price_minor: number | null;
  reference_price_minor: number | null;
  status: 'active' | 'paused' | 'closed';
  opens_at: string;
  closes_at: string;
}

/** One campaign per deployment (scope). */
export async function getCampaign(db: D1Database): Promise<Campaign | null> {
  return db.prepare('SELECT * FROM campaigns ORDER BY opens_at LIMIT 1').first<Campaign>();
}

/** Why real email delivery is off; empty means it may send. Fail closed: every item must be present and valid. */
export function liveEmailProblems(env: Env): string[] {
  const out: string[] = [];
  const gmail = env.EMAIL_MODE === 'gmail';
  if (env.EMAIL_MODE !== 'resend' && !gmail) out.push('EMAIL_MODE is not resend or gmail');
  if (env.EMAIL_LIVE_ENABLED !== 'true') out.push('EMAIL_LIVE_ENABLED is not true');
  if (!gmail && !/^re_[A-Za-z0-9_]{16,}$/.test(env.RESEND_API_KEY ?? '')) out.push('RESEND_API_KEY missing or malformed');
  if (gmail) {
    // MC-EMAIL-GMAIL-001: Gmail without its own credentials is off; it never falls back to Resend.
    // Trimmed: a secret piped from PowerShell may carry a trailing newline (the transport trims the same way).
    if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(env.GMAIL_CLIENT_ID?.trim() ?? '')) out.push('GMAIL_CLIENT_ID missing or malformed');
    if (!/^\S{16,}$/.test(env.GMAIL_CLIENT_SECRET?.trim() ?? '')) out.push('GMAIL_CLIENT_SECRET missing');
    if (!/^\S{20,}$/.test(env.GMAIL_REFRESH_TOKEN?.trim() ?? '')) out.push('GMAIL_REFRESH_TOKEN missing (run scripts/gmail-authorize.mjs)');
    const fromAddress = (/<([^<>]+)>$/.exec(env.EMAIL_FROM?.trim() ?? '')?.[1] ?? env.EMAIL_FROM ?? '').trim().toLowerCase();
    if (env.GMAIL_SENDER?.trim() && fromAddress !== env.GMAIL_SENDER.trim().toLowerCase()) out.push('EMAIL_FROM address must equal GMAIL_SENDER (the authorized Gmail mailbox)');
  }
  if (!/^([^<>@\r\n]{1,64} )?<?[^\s<>@]+@[^\s<>@]+\.[a-z]{2,}>?$/i.test(env.EMAIL_FROM ?? '') || /example\.|\.invalid>?$|\.test>?$/i.test(env.EMAIL_FROM ?? '')) out.push('EMAIL_FROM missing or not a real sender');
  if (!/^[^\s<>@]+@[^\s<>@]+\.[a-z]{2,}$/i.test(env.INFLUENCER_1_EMAIL?.trim() ?? '') || /@example\.|\.invalid$|\.test$/i.test(env.INFLUENCER_1_EMAIL ?? '')) out.push('INFLUENCER_1_EMAIL missing or a placeholder');
  // Staging and test environments hold synthetic financial data: real delivery only to the declared test address, never
  // to the genuine affiliate recipient.
  if (!config(env).production && (!env.EMAIL_TEST_RECIPIENT?.trim() || env.EMAIL_TEST_RECIPIENT.trim().toLowerCase() !== env.INFLUENCER_1_EMAIL?.trim().toLowerCase())) out.push('non-production: INFLUENCER_1_EMAIL must equal EMAIL_TEST_RECIPIENT (synthetic reports never go to the genuine recipient)');
  return out;
}

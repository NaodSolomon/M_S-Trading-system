// Admin controls as bot commands. Authorization is checked once at dispatch for every command (default deny).
import { csvCell, formatAddis, maskId } from '@mc/domain';
import { audit, auditStmt, clock, config, getCampaign, liveEmailProblems, missingConfig, outboxStmt, randomCode, setSetting, sha256Hex, type Env } from '../core.ts';
import { correctAttribution } from '../attribution/index.ts';
import { resendReport } from '../reports/daily.ts';
import { reportPreview } from '../reports/index.ts';
import { telegram } from '../telegram/client.ts';
import type { VideoObject } from '../telegram/webhook.ts';
import { describeMatch, matchClaim } from '../payments/sms-match.ts';
import { acceptCandidate, recognizeCandidates } from '../merchant/candidates.ts';
import { associateCommand } from '../merchant/association.ts';
import { diagnose, policyLine, verificationPolicy } from './diagnostics.ts';
import { LAST_CREDIT, deviceHealth, healthLines } from '../device/health.ts';
import { approveFromStatement, approveWithCredit, linkCredit, loadClaim, recordRefund, rejectClaim, unresolvedCandidates } from '../payments/index.ts';
import { LAST_MERCHANT_CREDIT } from '../payments/manual.ts';

export function isAdmin(env: Env, telegramUserId: string): boolean {
  return config(env).admins.includes(telegramUserId);
}

const birr = (minor: number) => `${(minor / 100).toLocaleString('en-US')} ETB`;
const when = (iso: string | null) => (iso ? formatAddis(Date.parse(iso)) : 'never');

type Command = (env: Env, actor: string, args: string[]) => Promise<string | { text: string; parse_mode: 'HTML' }>;
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = (text: string) => ({ text, parse_mode: 'HTML' as const });
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Addis Ababa local time (UTC+3, no daylight saving), e.g. "15 December 2026, 4:20 PM". */
export function addisLong(iso: string): string {
  const d = new Date(Date.parse(iso) + 3 * 3600_000);
  const h = d.getUTCHours();
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** Missing configuration in plain words, only what is genuinely required (names and values stay in the runbooks). */
export function configurationRequired(env: Env): string[] {
  const labels: [RegExp, string | null][] = [
    [/^ADMIN_TELEGRAM_IDS/, 'Administrator access'],
    [/^MASTERCLASS_CHAT_ID/, 'Masterclass private channel'],
    [/^SUPPORT_CONTACT/, 'Customer support contact'],
    [/^PUBLIC_BASE_URL/, 'Dashboard address'],
    [/^PAYMENT_INSTRUCTIONS/, 'Payment instructions'],
    [/^RECEIPT_PROCESSOR_TOKEN/, 'Receipt processing access'],
    [/^INFLUENCER_1_EMAIL/, 'Influencer email reporting'],
    [/^DASHBOARD_VIEWER_IDS/, null], // optional: an authorized administrator already reaches the dashboard
    [/^ENVIRONMENT/, 'Environment setting'],
    [/^(EMAIL_TEST_RECIPIENT|DEMO_RESET_ON_START|ALLOW_SYNTHETIC_EVENTS) must/, 'Remove staging-only settings'],
    [/^TELEGRAM_WEBHOOK_SECRET/, 'Webhook security'],
    [/^email:|^EMAIL_MODE/, 'Email delivery settings'],
  ];
  const out = new Set<string>();
  for (const m of missingConfig(env)) {
    const hit = labels.find(([re]) => re.test(m));
    if (hit?.[1]) out.add(hit[1]);
  }
  return [...out];
}

/** A video attached to the replied-to message (reply to the uploaded video with /videoid). Nothing is downloaded. */
export function videoIdentifier(replied: { video?: VideoObject; animation?: VideoObject; document?: VideoObject & { mime_type?: string } } | undefined) {
  const v = replied?.video ?? replied?.animation ?? (replied?.document?.mime_type?.startsWith('video/') ? replied.document : undefined);
  if (!v) return 'Reply to an uploaded video with /videoid.';
  const size = v.file_size ? ` · ${(v.file_size / 1048576).toFixed(0)} MB` : '';
  const length = v.duration ? ` · ${Math.floor(v.duration / 60)}:${String(v.duration % 60).padStart(2, '0')}` : '';
  return html(`<b>Video identifier</b>\n\n<code>${esc(v.file_id)}</code>\n\nUnique ID: <code>${esc(v.file_unique_id)}</code>${size}${length}`);
}

/** What the receipt said and what the customer stated (migration 0006), with warnings. Absent values say so. */
function claimEvidenceLines(env: Env, c: NonNullable<Awaited<ReturnType<typeof loadClaim>>>): string[] {
  if (!c.entry_method) return ['Receipt evidence: not recorded (claim made before 0006 or outside the bot)'];
  const v = (m: number | null) => (m ? birr(m) : 'not stated');
  const warn: string[] = [];
  if (c.declared_amount_minor && c.declared_amount_minor !== c.price_minor) warn.push('customer amount differs from the order price');
  if (c.receipt_amount_minor && c.receipt_amount_minor !== c.price_minor) warn.push('RECEIPT AMOUNT DIFFERS from the order price');
  if (c.receipt_status && !['completed', 'complete', 'successful', 'success'].includes(c.receipt_status)) warn.push(`receipt status is ${c.receipt_status.toUpperCase()}`);
  if (c.receipt_receiver_suffix && !config(env).receivingAccounts.some((a) => a.endsWith(`:${c.receipt_receiver_suffix}`))) warn.push(`receipt recipient …${c.receipt_receiver_suffix} is not a configured receiving account`);
  if (c.edited_fields) warn.push(`customer changed: ${c.edited_fields}`);
  if (c.receipt_flags) warn.push(`reader flags: ${c.receipt_flags}`);
  if (c.receipt_reference && c.receipt_reference !== c.reference_norm) warn.push('the claimed reference was typed by the customer and differs from the one read on the receipt');
  const read = c.receipt_job_id
    ? `; receipt read: amount ${v(c.receipt_amount_minor)}, reference ${c.receipt_reference ?? 'not read'}, printed provider ${c.receipt_provider ?? 'not read'}, payer ${c.receipt_payer_suffix ? `…${c.receipt_payer_suffix} (not ownership proof)` : 'not read'}, recipient ${c.receipt_receiver_suffix ? `…${c.receipt_receiver_suffix}` : 'not read'}, status ${c.receipt_status ?? 'not read'}`
    : '; no receipt read';
  return [
    `Entry: ${c.entry_method}; customer amount ${v(c.declared_amount_minor)}${read}`,
    ...(warn.length ? [`⚠ ${warn.join('; ')}. Receipt values are untrusted: check the merchant statement.`] : []),
  ];
}

export const commands: Record<string, Command> = {
  async help() {
    return [
      'Payments (verified automatically): /pending  /claim <id>  /credits  /reject <claimId> <reason>  /refund <enrollmentId> <reason>',
      'Emergency override only (MANUAL_APPROVAL_OVERRIDE): /approve <claimId> <reason>  /approve_statement <claimId> <amount ETB> <reason>  /link_credit <claimId> <creditId> <reason>',
      'Enrollment: /participant <telegramUserId|participantId>  /enrollment <id or last 4+ characters>  /revoke_access <enrollmentId> <reason>',
      '/correct_source <telegramUserId|participantId> <influencer2|client_ads> <reason>  /pause  /resume  /automatch on|off',
      'Reports: /stats  /health  /dashboard  /affiliate_links  /report  /resend_report <reportId> <reason>  /export',
      'Devices: /devices  /paircode  /revoke_device <id>',
      'Merchant SMS: /sms_candidates  /sms_reject <id> <reason>  (/sms_accept: emergency override only)',
      'Merchant phone setup (one time): /associate   Why is a payment not verified: /diagnose',
      'Other: /retry <outboxId>  /videoid (reply to a video)  /video',
    ].join('\n');
  },

  async health(env) {
    const db = env.DB;
    const one = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
    const max = async (sql: string) => (await db.prepare(sql).first<{ v: string | null }>())?.v ?? null;
    const cfg = config(env);
    const recent = new Date(clock.now() - 30 * 60_000).toISOString();
    const lastUpdate = await max('SELECT max(received_at) v FROM telegram_updates');
    const lastCredit = await max(LAST_MERCHANT_CREDIT);
    const mode = env.TELEGRAM_MODE ?? 'disabled';
    // Connected only on evidence: an update was actually received. Configuration alone never says "connected".
    const telegramStatus = mode === 'live' ? (lastUpdate ? 'Connected' : 'Not yet verified') : mode === 'mock' ? 'Simulated' : 'Disabled';
    const email = cfg.emailMode === 'mock' ? 'Disabled (simulation only)' : cfg.emailMode === 'resend' || cfg.emailMode === 'gmail' ? (liveEmailProblems(env).length ? 'Disabled (setup incomplete)' : cfg.emailMode === 'gmail' ? 'Enabled (Gmail)' : 'Enabled') : 'Disabled';
    const required = configurationRequired(env);
    return html(
      [
        '⚙️ <b>System Status</b>',
        '',
        'Database: Connected',
        `Telegram: ${telegramStatus}`,
        `Last activity: ${lastUpdate ? addisLong(lastUpdate) : 'None'}`,
        '',
        `Payment collection: ${cfg.paymentFlow ? 'Enabled' : 'Disabled'}`,
        `Influencer program: ${cfg.influencerProgram ? 'Enabled' : 'Disabled (one price, no questionnaire, referral or commission)'}`,
        // MC-CRITICAL-PAYMENT-AUDIT-013: the EFFECTIVE policy with its reason. "Disabled" names the switch that is off
        // (the runtime /automatch switch is stored in the database and overrides the deployed flags); "NOT READY" names what
        // still stops every approval (templates, phone, telebirr link, processor).
        `Automatic CBE verification: ${policyLine(await verificationPolicy(env, 'cbe'))}`,
        `Automatic Telebirr verification: ${policyLine(await verificationPolicy(env, 'telebirr'))}`,
        ...(cfg.manualApprovalOverride ? ['Manual approval: EMERGENCY OVERRIDE ON'] : []),
        `Connected devices: ${(await db.prepare(`SELECT count(*) n FROM devices WHERE status = 'active' AND last_seen_at >= ?`).bind(recent).first<{ n: number }>())?.n ?? 0}`,
        `Last payment received: ${lastCredit ? addisLong(lastCredit) : 'None'}`,
        '',
        `Pending messages: ${await one(`SELECT count(*) n FROM outbox WHERE status = 'pending'`)}`,
        `Failed messages: ${await one(`SELECT count(*) n FROM outbox WHERE status = 'failed'`)}`,
        `Messages requiring review: ${await one(`SELECT count(*) n FROM outbox WHERE status = 'ambiguous'`)}`,
        `Email delivery: ${email}`,
        `Configuration: ${required.length ? 'Incomplete' : 'Complete'}`,
        ...(required.length ? ['', 'Configuration required:', ...required.map((r) => `- ${r}`)] : []),
      ].join('\n'),
    );
  },

  async participant(env, _actor, [key]) {
    if (!key) return 'Usage: /participant <telegramUserId|participantId>';
    const rows = await env.DB.prepare(
      `SELECT p.id, p.telegram_user_id, p.display_name, p.created_at, p.acquisition_source, p.attribution_method, e.id AS eid, e.status, e.price_minor, e.affiliate_id
       FROM participants p LEFT JOIN enrollments e ON e.participant_id = p.id WHERE p.telegram_user_id = ? OR p.id = ?`,
    )
      .bind(key, key)
      .all<{ id: string; telegram_user_id: string; display_name: string | null; created_at: string; acquisition_source: string | null; attribution_method: string | null; eid: string | null; status: string | null; price_minor: number | null; affiliate_id: string | null }>();
    const p = rows.results[0];
    if (!p) return 'No participant found.';
    return [
      `Participant ${p.id}: Telegram ${p.telegram_user_id}, "${p.display_name ?? '-'}", since ${when(p.created_at)}`,
      `Source: ${p.acquisition_source ?? 'not answered'}${p.attribution_method ? ` (${p.attribution_method})` : ''}`,
      ...rows.results.map((r) => (r.eid ? `Enrollment ${r.eid} [${r.status}] ${birr(r.price_minor ?? 0)} ${r.affiliate_id ? 'referral' : 'direct'}` : 'No enrollment.')),
    ].join('\n');
  },

  async enrollment(env, _actor, [arg]) {
    const db = env.DB;
    // Customers see only the last characters of their ID (M02 masks it); support can look it up by that suffix.
    let id = arg;
    if (arg && !(await db.prepare('SELECT 1 FROM enrollments WHERE id = ?').bind(arg).first()) && /^[a-z0-9]{4,12}$/i.test(arg)) {
      const hits = await db.prepare(`SELECT id FROM enrollments WHERE lower(id) LIKE '%' || lower(?) LIMIT 6`).bind(arg).all<{ id: string }>();
      if (hits.results.length > 1) return `${hits.results.length > 5 ? 'More than 5' : hits.results.length} enrollments end with "${arg}". Ask the customer for their Telegram ID and use /participant.`;
      id = hits.results[0]?.id;
    }
    const e = id
      ? await db
          .prepare(
            `SELECT e.id, e.status, e.price_minor, e.created_at, a.code AS ref, p.telegram_user_id, p.display_name, t.status AS entitlement,
                    (SELECT count(*) FROM invites i WHERE i.entitlement_id = t.id) AS invites,
                    (SELECT status FROM invites i WHERE i.entitlement_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_invite,
                    EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined
             FROM enrollments e JOIN participants p ON p.id = e.participant_id LEFT JOIN affiliates a ON a.id = e.affiliate_id
             LEFT JOIN entitlements t ON t.enrollment_id = e.id WHERE e.id = ?`,
          )
          .bind(id)
          .first<{ id: string; status: string; price_minor: number; created_at: string; ref: string | null; telegram_user_id: string; display_name: string | null; entitlement: string | null; invites: number; last_invite: string | null; joined: number }>()
      : null;
    if (!e) return 'No enrollment found. Usage: /enrollment <enrollmentId or its last 4+ characters>';
    const claims = await db.prepare('SELECT id, provider, reference_norm, amount_minor, status FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at').bind(e.id).all<{ id: string; provider: string; reference_norm: string; amount_minor: number; status: string }>();
    return [
      `Enrollment ${e.id} [${e.status}] ${birr(e.price_minor)} ${e.ref ? `referral ${e.ref}` : 'direct'}, created ${when(e.created_at)}`,
      `Participant: Telegram ${e.telegram_user_id} "${e.display_name ?? '-'}"`,
      ...(claims.results.length ? claims.results.map((c) => `Claim ${c.id} ${c.provider} ref ${maskId(c.reference_norm)} ${birr(c.amount_minor)} [${c.status}]`) : ['No payment claims.']),
      `Access: entitlement ${e.entitlement ?? 'none'}; invites ${e.invites} (latest ${e.last_invite ?? '-'}); joined ${e.joined ? 'yes' : 'no'}`,
    ].join('\n');
  },

  async revoke_access(env, actor, [id, ...reasonWords]) {
    const reason = reasonWords.join(' ');
    if (!id || reason.length < 8) return 'Usage: /revoke_access <enrollmentId> <reason, 8+ characters>';
    const db = env.DB;
    const ent = await db.prepare(`SELECT id FROM entitlements WHERE enrollment_id = ? AND status = 'active'`).bind(id).first<{ id: string }>();
    if (!ent) return 'No active access for that enrollment; nothing changed.';
    const links = await db.prepare(`SELECT id, invite_link FROM invites WHERE entitlement_id = ? AND status = 'active'`).bind(ent.id).all<{ id: string; invite_link: string }>();
    await db.batch([
      db.prepare(`UPDATE entitlements SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'`).bind(new Date(clock.now()).toISOString(), ent.id),
      db.prepare(`UPDATE invites SET status = 'revoked' WHERE entitlement_id = ? AND status IN ('creating', 'active')`).bind(ent.id),
      ...links.results.map((l) => outboxStmt(db, 'revoke_link', `revoke:${l.id}`, { inviteLink: l.invite_link })),
      auditStmt(db, actor, 'access_revoked', id, { reason }),
    ]);
    return `Access revoked for ${id}: pending join requests will be declined and open invite links revoked. Payment records are unchanged. Removing an already-joined subscriber is a manual action by a channel administrator in Telegram; the bot does not remove members (policy Q40).`;
  },

  async stats(env) {
    const db = env.DB;
    const c = await getCampaign(db);
    const one = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
    const status = c ? c.status.charAt(0).toUpperCase() + c.status.slice(1) : 'None';
    return html(
      [
        '📊 <b>Enrollment Statistics</b>',
        '',
        esc(c?.name ?? 'No campaign'),
        `Campaign status: ${status}`,
        '',
        `Enrollments: ${await one(`SELECT count(*) n FROM enrollments`)}`,
        `Paid enrollments: ${await one(`SELECT count(*) n FROM enrollments WHERE status = 'paid'`)}`,
        `Affiliate enrollments: ${await one(`SELECT count(*) n FROM enrollments WHERE affiliate_id IS NOT NULL`)}`,
        `Pending payment claims: ${await one(`SELECT count(*) n FROM payment_claims WHERE status = 'pending'`)}`,
        `Payments requiring review: ${await one(`SELECT count(*) n FROM payment_claims WHERE status = 'review'`)}`,
        `Unallocated payments: ${await one(`SELECT count(*) n FROM incoming_credits WHERE status = 'available'`)}`,
        `Invitations issued: ${await one(`SELECT count(DISTINCT entitlement_id) n FROM invites WHERE invite_link IS NOT NULL`)}`,
        `Members joined: ${await one(`SELECT count(*) n FROM joins`)}`,
      ].join('\n'),
    );
  },

  // Links come from the database code and the configured bot, so a shared link can never carry a stale code.
  async affiliate_links(env) {
    const bot = env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '');
    if (!bot) return 'The bot username is not configured.';
    const rows = await env.DB.prepare(`SELECT a.code, a.display_name FROM affiliates a JOIN campaigns c ON c.id = a.campaign_id WHERE a.active = 1 AND c.status = 'active' ORDER BY a.code`).all<{ code: string; display_name: string }>();
    if (!rows.results.length) return 'No active affiliate link.';
    const off = config(env).influencerProgram ? '' : '⚠️ The influencer program is off: these links open the bot, without a discount, referral or commission.\n\n';
    return html(
      off + rows.results
        .map((a) => {
          const link = `https://t.me/${bot}?start=ref_${a.code}`;
          return `<b>${esc(a.display_name)} Affiliate Link</b>\n\n<a href="${esc(link)}">${esc(link)}</a>`;
        })
        .join('\n\n'),
    );
  },

  async pending(env) {
    const rows = await env.DB.prepare(
      `SELECT p.id, p.provider, p.reference_norm, p.amount_minor, p.status, p.review_reason,
              (SELECT c.status FROM incoming_credits c WHERE c.provider = p.provider AND c.reference_norm = p.reference_norm) AS credit
       FROM payment_claims p WHERE p.status IN ('pending', 'review') ORDER BY p.created_at LIMIT 20`,
    ).all<{ id: string; provider: string; reference_norm: string; amount_minor: number; status: string; review_reason: string | null; credit: string | null }>();
    if (!rows.results.length) return 'No open claims.';
    return rows.results
      .map((r) => `${r.id} ${r.provider} ref ${maskId(r.reference_norm)} ${birr(r.amount_minor)} [${r.status}${r.review_reason ? `: ${r.review_reason}` : ''}] credit: ${r.credit ?? 'none'}`)
      .join('\n');
  },

  async claim(env, _actor, [id]) {
    const c = id ? await loadClaim(env.DB, id) : null;
    if (!c) return 'Usage: /claim <claimId>';
    const credit = await env.DB.prepare('SELECT * FROM incoming_credits WHERE provider = ? AND reference_norm = ?').bind(c.provider, c.reference_norm).first<Record<string, string | number | null>>();
    return [
      `Claim ${c.id} [${c.status}] ${c.review_reason ?? ''}`,
      `Provider ${c.provider}, reference ${c.reference_norm}, order price ${birr(c.price_minor)}, payer hint ${c.payer_hint ?? '-'}`,
      ...claimEvidenceLines(env, c),
      ...[describeMatch(await matchClaim(env, c.id))].filter((l): l is string => !!l),
      `Enrollment ${c.enrollment_id} created ${when(c.enrollment_created_at)}`,
      credit
        ? `Credit ${credit.id} [${credit.status}] source ${credit.source}, ${birr(Number(credit.amount_minor))} ${credit.currency}, account …${credit.account_ref ?? '?'}, payer ${credit.payer_hint ?? '-'}, template ${credit.template_id ?? '-'}${credit.synthetic ? ' SYNTHETIC' : ''}, at ${when(String(credit.occurred_at))}`
        : 'No recorded credit for this reference. Check the merchant statement before /approve_statement.',
      ...(credit
        ? []
        : (await unresolvedCandidates(env.DB, c.provider, c.price_minor)).map(
            (k) => `Possible credit without reference (verify in statement first, never by amount alone): ${k.id} ${birr(k.amount_minor)} account …${k.account_ref ?? '?'} ${k.time_source === 'received' ? 'SMS received' : 'at'} ${when(k.occurred_at)}${k.synthetic ? ' SYNTHETIC' : ''}`,
          )),
    ].join('\n');
  },

  async credits(env) {
    const rows = await env.DB.prepare(`SELECT id, provider, amount_minor, account_ref, occurred_at, time_source, synthetic FROM incoming_credits WHERE status = 'available' AND reference_norm LIKE 'RCPTX%' ORDER BY occurred_at DESC LIMIT 20`).all<{ id: string; provider: string; amount_minor: number; account_ref: string | null; occurred_at: string; time_source: string | null; synthetic: number }>();
    if (!rows.results.length) return 'No unlinked credits without a reference.';
    return rows.results.map((k) => `${k.id} ${k.provider} ${birr(k.amount_minor)} account …${k.account_ref ?? '?'} ${k.time_source === 'received' ? 'SMS received' : 'at'} ${when(k.occurred_at)}${k.synthetic ? ' SYNTHETIC' : ''}`).join('\n');
  },
  link_credit: (env, actor, [claimId, creditId, ...reason]) => linkCredit(env, actor, claimId ?? '', creditId ?? '', reason.join(' ')),
  correct_source: (env, actor, [key, source, ...reason]) => (key && source ? correctAttribution(env, actor, key, source, reason.join(' ')) : Promise.resolve('Usage: /correct_source <telegramUserId|participantId> <source> <reason>')),
  resend_report: (env, actor, [id, ...reason]) => resendReport(env, actor, id ?? '', reason.join(' ')),
  approve: (env, actor, [id, ...reason]) => approveWithCredit(env, actor, id ?? '', reason.join(' ')),
  approve_statement: (env, actor, [id, amount, ...reason]) => approveFromStatement(env, actor, id ?? '', amount ?? '', reason.join(' ')),
  reject: (env, actor, [id, ...reason]) => rejectClaim(env, actor, id ?? '', reason.join(' ')),
  refund: (env, actor, [id, ...reason]) => recordRefund(env, actor, id ?? '', reason.join(' ')),

  async pause(env, actor) {
    await env.DB.prepare(`UPDATE campaigns SET status = 'paused' WHERE status = 'active'`).run();
    await audit(env.DB, actor, 'campaign_paused', null);
    return 'Enrollment and claim submission paused. Reviews, approvals and admissions continue.';
  },
  async resume(env, actor) {
    await env.DB.prepare(`UPDATE campaigns SET status = 'active' WHERE status = 'paused'`).run();
    await audit(env.DB, actor, 'campaign_resumed', null);
    return 'Enrollment resumed.';
  },
  async paircode(env, actor) {
    const code = randomCode(8);
    await env.DB.prepare('INSERT INTO pairing_codes (code_hash, created_by, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256Hex(code), actor, new Date(clock.now() + 15 * 60_000).toISOString())
      .run();
    await audit(env.DB, actor, 'pairing_code_created', null);
    return `Device pairing code: ${code}\nValid for 15 minutes, single use. Enter it only in the receiver app on the merchant phone.`;
  },

  async devices(env) {
    const rows = await env.DB.prepare(`SELECT id, label, status, last_seen_at, ${LAST_CREDIT}, last_status FROM devices ORDER BY created_at`).all<{
      id: string;
      label: string;
      status: string;
      last_seen_at: string | null;
      last_credit_at: string | null;
      last_status: string | null;
    }>();
    if (!rows.results.length) return 'No paired devices. Use /paircode.';
    const health = new Map((await deviceHealth(env)).map((h) => [h.id, h])); // MC-TELEBIRR-RECEIVER-001 stage counters
    return rows.results
      .map((d) => {
        type Stages = { received: number; ignored: number; unparsed: number; parsed: number; notifications?: number; captured?: number };
        const s = d.last_status ? (JSON.parse(d.last_status) as { smsPermission: boolean; queueDepth: number; appVersion: string; lastSmsAt?: string | null; stages?: Stages }) : null;
        const g = s?.stages;
        const stale = !d.last_seen_at || clock.now() - Date.parse(d.last_seen_at) > 30 * 60_000;
        return [
          `${d.id} "${d.label}" [${d.status}]${stale && d.status === 'active' ? ' ⚠ NO RECENT CONTACT: status unknown, not evidence of no payments' : ''}`,
          `  last contact ${when(d.last_seen_at)}; last merchant credit from this phone ${when(d.last_credit_at)}`,
          s ? `  SMS permission ${s.smsPermission ? 'granted' : 'MISSING'}, queue ${s.queueDepth}, app ${s.appVersion}` : '  no heartbeat yet',
          // Counts only. received 0 = the phone delivered no SMS broadcast to the app (RCS, default-app or permission issue).
          // 039: these are the on-phone templates of old apps; a newer app counts captured messages instead (healthLines) and leaves these at 0.
          ...(g && (g.captured === undefined || g.parsed || g.unparsed || g.notifications) ? [`  messages seen ${g.received} (ignored ${g.ignored}, unrecognised bank format ${g.unparsed}, recognised ${g.parsed})${g.notifications === undefined ? '' : `; notifications recognised ${g.notifications}`}`] : []),
          ...(health.has(d.id) ? healthLines(health.get(d.id)!, when) : []),
        ].join('\n');
      })
      .join('\n');
  },

  async revoke_device(env, actor, [id]) {
    const r = await env.DB.prepare(`UPDATE devices SET status = 'revoked', revoked_at = ? WHERE id = ? AND status = 'active'`).bind(new Date(clock.now()).toISOString(), id ?? '').run();
    if (r.meta.changes !== 1) return 'Usage: /revoke_device <deviceId> (must be active).';
    await audit(env.DB, actor, 'device_revoked', id ?? null);
    return `Device ${id} revoked. Its signed requests are now refused. Pair a replacement with /paircode.`;
  },

  // MC-SMS-FASTTRACK-002: merchant SMS the phone could not match to a template. Operators only; never shown to customers.
  async sms_candidates(env) {
    const rows = await env.DB.prepare(`SELECT id, sender, occurred_at, provider, reference_norm, amount_minor, account_ref, parse_status, review_reason FROM sms_candidates WHERE verification_status = 'pending' ORDER BY received_at DESC LIMIT 15`)
      .all<{ id: string; sender: string; occurred_at: string; provider: string | null; reference_norm: string | null; amount_minor: number | null; account_ref: string | null; parse_status: string; review_reason: string | null }>();
    if (!rows.results.length) return 'No SMS candidates waiting.';
    return [
      'SMS candidates (NOT verified payments). /sms_accept only records a credit when extraction is complete; the credit still needs the usual checks and your /approve.',
      ...rows.results.map((r) => `${r.id}: ${r.sender} ${when(r.occurred_at)} | ${r.provider ?? '?'} ref ${r.reference_norm ?? '?'} | ${r.amount_minor ? birr(r.amount_minor) : '?'} | acct …${r.account_ref ?? '?'} | ${r.parse_status === 'extracted' ? 'extracted' : 'REVIEW: ' + r.review_reason}`),
    ].join('\n');
  },
  sms_accept: (env, actor, [id, ...reason]) => acceptCandidate(env, actor, id, reason.join(' ')),
  // MC-CRITICAL-PAYMENT-AUDIT-013: one-time merchant phone setup in one command; messages already captured are recorded at once.
  async associate(env, actor, args) {
    const reply = await associateCommand(env, actor, args);
    await recognizeCandidates(env);
    return reply;
  },
  diagnose: (env) => diagnose(env),
  async sms_reject(env, actor, [id, ...reason]) {
    if (!id || !reason.join(' ').trim()) return 'Usage: /sms_reject <candidateId> <reason>.';
    const r = await env.DB.prepare(`UPDATE sms_candidates SET verification_status = 'rejected', body = NULL WHERE id = ? AND verification_status = 'pending'`).bind(id).run();
    if (r.meta.changes !== 1) return 'No such pending candidate.';
    await audit(env.DB, actor, 'sms_candidate_rejected', id, { reason: reason.join(' ').slice(0, 200) });
    return 'Rejected; the message text was deleted.';
  },

  report: (env) => reportPreview(env),

  async retry(env, actor, [id]) {
    const r = await env.DB.prepare(`UPDATE outbox SET status = 'pending', next_attempt_at = ? WHERE id = ? AND status IN ('failed', 'ambiguous')`)
      .bind(new Date(clock.now()).toISOString(), id ?? '')
      .run();
    if (r.meta.changes !== 1) return 'Usage: /retry <outboxId> (only failed or ambiguous items).';
    await audit(env.DB, actor, 'outbox_retry', id ?? null);
    return `Re-queued ${id}. If it was "ambiguous", the recipient may receive it twice.`;
  },

  /** Recovery export to the requesting admin's private chat only. Full values: needed to restore access/reconcile. */
  async export(env, actor) {
    const rows = await env.DB.prepare(
      `SELECT e.id, e.created_at, e.status, e.price_minor, CASE WHEN e.affiliate_id IS NULL THEN 'direct' ELSE 'referral' END AS attribution,
              p.telegram_user_id, p.display_name, c.id AS claim_id, c.provider, c.reference_norm, c.status AS claim_status,
              a.method AS approval, a.actor AS approved_by, EXISTS (SELECT 1 FROM joins j JOIN entitlements t ON t.id = j.entitlement_id WHERE t.enrollment_id = e.id) AS joined
       FROM enrollments e JOIN participants p ON p.id = e.participant_id
       LEFT JOIN payment_claims c ON c.enrollment_id = e.id LEFT JOIN allocations a ON a.claim_id = c.id ORDER BY e.created_at`,
    ).all<Record<string, unknown>>();
    const cols = ['id', 'created_at', 'status', 'price_minor', 'attribution', 'telegram_user_id', 'display_name', 'claim_id', 'provider', 'reference_norm', 'claim_status', 'approval', 'approved_by', 'joined'];
    const csv = [cols.join(','), ...rows.results.map((r) => cols.map((k) => csvCell(r[k])).join(','))].join('\r\n');
    const chatId = actor.replace(/^admin:/, '');
    await telegram(env)('sendDocument', { chat_id: chatId, document: csv, filename: `enrollments-${new Date(clock.now()).toISOString().slice(0, 10)}.csv`, caption: 'Confidential: admin recovery export' });
    await audit(env.DB, actor, 'export_sent', null, { rows: rows.results.length });
    return `Export with ${rows.results.length} rows sent to you. Do not forward.`;
  },

  async automatch(env, actor, [v]) {
    if (v !== 'on' && v !== 'off') return 'Usage: /automatch on|off';
    await setSetting(env.DB, 'auto_match', v);
    await audit(env.DB, actor, 'auto_match_set', null, { value: v });
    return `Runtime auto-match ${v}. This switch is stored in the database: it survives deployments and overrides the deployed flags until changed here. /health shows the effective state.`;
  },
};

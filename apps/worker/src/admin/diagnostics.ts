// MC-CRITICAL-PAYMENT-AUDIT-013 (WO-02/16). Why automatic verification is on, off or unable to approve, and where the
// payment pipeline currently stops. Read-only. Counts, states, reason codes and record ids only: no SMS text, receipt
// content, names, account numbers, references or tokens.
import { cbeModeState, degradedBecause } from '../payments/cbe-mode.ts';
import { ATTEMPT_DEADLINE_MS, clock, config, getSetting, type Env } from '../core.ts';
import { emailHealth } from '../reports/gmail.ts';
import { PROCESSOR_STALE_MS } from '../receipts/index.ts';
import { deviceHealth, healthLines } from '../device/health.ts';

const TEMPLATE = { cbe: 'cbe-receipt-v1', telebirr: 'backend-sms-v1' } as const;
// MC-037: customer receipts by file kind (photo / image / pdf) and stage: failed jobs keep their error (download, unsupported, timeout...);
// read jobs say whether a usable reference came out (reference_read) or why not (no_reference, uncertain, conflict). Codes only.
const RECEIPT_STAGES = `SELECT kind || ' ' || status || coalesce(' ' || error, '') || CASE WHEN status <> 'done' THEN ''
    WHEN json_extract(result, '$.conflict') THEN ' conflict' WHEN json_extract(result, '$.reference') IS NULL THEN ' no_reference'
    WHEN json_extract(result, '$.uncertain') THEN ' uncertain' ELSE ' reference_read' END k, count(*) n FROM receipt_jobs WHERE created_at >= ? GROUP BY k`;
export type PolicyProvider = keyof typeof TEMPLATE;

export interface VerificationPolicy {
  /** Claims for this provider are accepted and can be approved automatically. */
  enabled: boolean;
  /** Why it is off (the customer's claim is refused at submission). Empty when enabled. */
  off: string[];
  /** On, but no payment of this provider can be approved until these are fixed. */
  notReady: string[];
}

/** The EFFECTIVE policy: environment flags, the persisted runtime switch (/automatch) and everything approval depends on. */
export async function verificationPolicy(env: Env, provider: PolicyProvider): Promise<VerificationPolicy> {
  const cfg = config(env);
  const db = env.DB;
  const flag = `AUTO_MATCH_${provider.toUpperCase()}_ENABLED`;
  const off: string[] = [];
  if (!cfg.paymentFlow) off.push('PAYMENT_FLOW_ENABLED is not "true"');
  if (!cfg.autoMatchEnv[provider]) off.push(`${flag} is not "true" in the deployed Worker`);
  if (!cfg.referenceRedemption && !cfg.manualApprovalOverride) off.push('REFERENCE_REDEMPTION is not "true" in the deployed Worker');
  // Persisted in the database: it survives every deployment and overrides the flags above.
  if ((await getSetting(db, 'auto_match')) === 'off') off.push('switched off at runtime: send /automatch on');
  const notReady: string[] = [];
  if (!cfg.allowedTemplates.includes(TEMPLATE[provider])) notReady.push(`ALLOWED_TEMPLATES lacks ${TEMPLATE[provider]}`);
  if (!cfg.receivingAccounts.some((a) => a.startsWith(`${provider}:`))) notReady.push(`RECEIVING_ACCOUNTS has no ${provider} account`);
  if (!Object.values(cfg.merchantSenders).includes(provider)) notReady.push(`MERCHANT_SMS_SENDERS has no ${provider} sender`);
  const devices = (await db.prepare(`SELECT count(*) n FROM devices WHERE status = 'active'`).first<{ n: number }>())?.n ?? 0;
  if (!devices) notReady.push('no paired merchant phone: /paircode');
  else if (provider === 'telebirr') {
    const linked = await db
      .prepare(`SELECT a.account_suffix FROM merchant_account_associations a JOIN devices d ON d.id = a.device_id AND d.status = 'active' WHERE a.provider = 'telebirr' AND a.status = 'active'`)
      .all<{ account_suffix: string }>();
    if (!linked.results.some((l) => cfg.receivingAccounts.includes(`telebirr:${l.account_suffix}`))) notReady.push('the merchant phone is not linked to the telebirr account: /associate');
  }
  if (provider === 'cbe' || !cfg.receiptToken) {
    const seen = await getSetting(db, 'receipt_processor_seen_at');
    if (!cfg.receiptToken) notReady.push('RECEIPT_PROCESSOR_TOKEN is not set');
    else if (!seen || clock.now() - Date.parse(seen) > PROCESSOR_STALE_MS) notReady.push('the receipt processor is not polling (CBE receipts cannot be read)');
  }
  return { enabled: off.length === 0, off, notReady };
}

/** One /health line: Enabled, Disabled (why), or Enabled but not able to approve (why). */
export function policyLine(p: VerificationPolicy): string {
  if (!p.enabled) return `Disabled (${p.off.join('; ')})`;
  return p.notReady.length ? `Enabled, NOT READY (${p.notReady.join('; ')})` : 'Enabled';
}

const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((clock.now() - Date.parse(iso)) / 1000));
  return s < 120 ? `${s} s ago` : s < 7200 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

/** /diagnose: the pipeline stage by stage for the last 24 hours, and the last verification attempts with their reason codes. */
export async function diagnose(env: Env): Promise<string> {
  const db = env.DB;
  const since = new Date(clock.now() - 86400_000).toISOString();
  const groups = async (sql: string, ...bind: string[]) => {
    const r = await db.prepare(sql).bind(...bind).all<{ k: string | null; n: number }>();
    return r.results.length ? r.results.map((x) => `${x.k ?? 'none'} ${x.n}`).join(', ') : 'none';
  };
  const [cbe, telebirr] = [await verificationPolicy(env, 'cbe'), await verificationPolicy(env, 'telebirr')];
  const devices = await db.prepare(`SELECT id, status, last_seen_at, last_status FROM devices ORDER BY created_at DESC LIMIT 5`).all<{ id: string; status: string; last_seen_at: string | null; last_status: string | null }>();
  const health = new Map((await deviceHealth(env)).map((h) => [h.id, h])); // MC-TELEBIRR-RECEIVER-001 stage counters
  const deviceLines = devices.results.flatMap((d) => {
    const s = d.last_status ? (JSON.parse(d.last_status) as { smsPermission?: boolean; queueDepth?: number; appVersion?: string; stages?: { received?: number } }) : null;
    const h = health.get(d.id);
    return [
      `  ${d.id} ${d.status}, last contact ${ago(d.last_seen_at)}${s ? `, SMS permission ${s.smsPermission ? 'yes' : 'NO'}, waiting on phone ${s.queueDepth ?? '?'}, SMS seen by phone ${s.stages?.received ?? '?'}, app ${s.appVersion ?? '?'}` : ', no status report yet (open the app, Sync now)'}`,
      ...(h && d.status === 'active' ? healthLines(h, ago).map((l) => `  ${l}`) : []),
    ];
  });
  const attempts = await db
    .prepare(
      `SELECT at, action, subject, detail FROM audit_log WHERE at >= ? AND action IN ('claim_refused', 'claim_submitted', 'claim_auto_rejected', 'payment_allocated', 'sms_candidate_captured', 'sms_candidate_accepted', 'merchant_credit_recorded', 'merchant_receipt_failed')
       ORDER BY id DESC LIMIT 12`,
    )
    .bind(since)
    .all<{ at: string; action: string; subject: string | null; detail: string | null }>();
  const reasonOf = (detail: string | null) => {
    try {
      const d = JSON.parse(detail ?? '{}') as { reason?: string; reasons?: string[]; error?: string; parse_status?: string; method?: string };
      return d.reason ?? d.reasons?.join(',') ?? d.error ?? d.parse_status ?? d.method ?? '';
    } catch {
      return '';
    }
  };
  const seen = await getSetting(db, 'receipt_processor_seen_at');
  const mail = await emailHealth(env); // MC-EMAIL-GMAIL-001: states and counts only, never a token or recipient
  const manual = await db.prepare(`SELECT count(*) n, min(coalesce(queued_at, created_at)) oldest FROM payment_claims WHERE route = 'manual' AND status IN ('pending', 'review')`).first<{ n: number; oldest: string | null }>();
  // 033N: CBE mode and receipt queue, and how long verified claims took per provider (timings only, bounded to 2,000 rows).
  const mode = await cbeModeState(env);
  const cbeQueue = await db.prepare(`SELECT sum(enrichment_status = 'pending') pending, sum(enrichment_status = 'processing') active, min(CASE WHEN enrichment_status = 'pending' THEN created_at END) oldest FROM merchant_transactions WHERE created_at >= ?`).bind(since).first<{ pending: number | null; active: number | null; oldest: string | null }>();
  const lat = await db.prepare(`SELECT p.provider, (julianday(a.created_at) - julianday(p.created_at)) * 86400000 ms FROM allocations a JOIN payment_claims p ON p.id = a.claim_id WHERE a.created_at >= ? ORDER BY a.created_at DESC LIMIT 2000`).bind(since).all<{ provider: string; ms: number }>();
  const latLine = (['telebirr', 'cbe'] as const).map((pr) => {
    const xs = lat.results.filter((r) => r.provider === pr).map((r) => Math.max(0, Math.round(r.ms))).sort((x, y) => x - y);
    const at = (q: number) => Math.round(xs[Math.min(xs.length - 1, Math.ceil(q * xs.length) - 1)]! / 1000);
    return xs.length ? `${pr} n ${xs.length}, p50 ${at(0.5)} s, p95 ${at(0.95)} s, max ${Math.round(xs[xs.length - 1]! / 1000)} s` : `${pr} none`;
  }).join(' | ');
  return [
    'Payment pipeline, last 24 hours (states and reason codes only)',
    `1 Policy: CBE ${policyLine(cbe)} | Telebirr ${policyLine(telebirr)}`,
    `2 Merchant phones:${deviceLines.length ? '' : ' none paired (/paircode)'}`,
    ...deviceLines,
    `3 Merchant SMS received by the server: ${await groups(`SELECT coalesce(provider, 'unknown') || ' ' || parse_status || ' ' || verification_status k, count(*) n FROM sms_candidates WHERE received_at >= ? GROUP BY k`, since)}`,
    // MC-LIVE-CORRECTIONS-021: where the SMS fields came from (deterministic at capture, or Mistral text extraction and its state).
    `3b Merchant SMS extraction: ${config(env).smsExtraction === 'mistral' ? `mistral, ${await groups(`SELECT coalesce(extraction_status, 'at_capture') || coalesce(' ' || extraction_error, '') k, count(*) n FROM sms_candidates WHERE received_at >= ? GROUP BY k`, since)}` : 'deterministic at capture'}`,
    `4 CBE official receipts: ${await groups(`SELECT enrichment_status || '/' || verification_status || coalesce(' ' || last_error, '') || coalesce(' ' || review_reason, '') k, count(*) n FROM merchant_transactions WHERE created_at >= ? GROUP BY k`, since)}`,
    `4b CBE mode: ${mode.status}${mode.hold ? ` (${mode.hold})` : mode.status === 'automatic_degraded' ? ` (${degradedBecause(mode.readiness).join('; ')})` : ''}; processor retrieval ${(await getSetting(db, 'receipt_processor_cbe')) ?? 'unknown'}; receipts waiting ${cbeQueue?.pending ?? 0}, in progress ${cbeQueue?.active ?? 0}${cbeQueue?.oldest ? `, oldest waiting since ${ago(cbeQueue.oldest)}` : ''}`,
    `5 Merchant credits: ${await groups(`SELECT provider || ' ' || status || ' ' || coalesce(template_id, '?') k, count(*) n FROM incoming_credits WHERE received_at >= ? GROUP BY k`, since)}`,
    `6 Customer receipts read (processor last polled ${ago(seen)}): ${await groups(RECEIPT_STAGES, since)}`,
    `7 Claims refused at submission: ${await groups(`SELECT coalesce(json_extract(detail, '$.reason'), '?') k, count(*) n FROM audit_log WHERE action = 'claim_refused' AND at >= ? GROUP BY k`, since)}`,
    `8 Claims: ${await groups(`SELECT status || coalesce(' ' || review_reason, '') k, count(*) n FROM payment_claims WHERE created_at >= ? GROUP BY k`, since)}`,
    // MC-INTEGRATED-RELEASE-022: manual CBE queue (no time limit; decided on the dashboard).
    `8b Manual CBE verification: ${(await getSetting(db, 'manual_cbe')) === 'on' ? 'ON' : 'off'}, open cases ${manual?.n ?? 0}${manual?.oldest ? `, oldest queued ${ago(manual.oldest)}` : ''}`,
    `9 Allocations ${(await db.prepare('SELECT count(*) n FROM allocations WHERE created_at >= ?').bind(since).first<{ n: number }>())?.n ?? 0}; invitations: ${await groups(`SELECT status k, count(*) n FROM outbox WHERE kind = 'issue_invite' AND created_at >= ? GROUP BY status`, since)}`,
    `9b Claim to allocation (automatic and manual): ${latLine}`,
    `Deadline per attempt: ${ATTEMPT_DEADLINE_MS / 1000} s. Last events (newest first):`,
    ...(attempts.results.length ? attempts.results.map((a) => `  ${a.at.slice(11, 19)}Z ${a.action} ${a.subject ?? ''} ${reasonOf(a.detail)}`.trimEnd()) : ['  none']),
    `10 Email: ${mail.provider}${mail.configured ? '' : ' (setup incomplete)'}, authorization ${mail.authorization}, reports ${mail.reportMode}, queued ${mail.queued}, failed ${mail.failed}, unknown outcome ${mail.ambiguous}${mail.lastFailureReason ? `, last failure ${mail.lastFailureReason}` : ''}, last accepted ${ago(mail.lastAcceptedAt)}`,
    'One claim in detail: /claim <claimId>',
  ].join('\n');
}

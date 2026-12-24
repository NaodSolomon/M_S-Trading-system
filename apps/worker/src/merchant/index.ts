// MC-CBE-ENRICHMENT-008: the enriched merchant transaction ledger. A genuine CBE SMS captured by an authorized merchant
// device (sms_candidates, never changed here) carries a link to its official digital receipt. The receipt processor
// leases that link over the existing authenticated /receipts/* channel, retrieves and reads the receipt, and posts the
// fields back; the Worker cross-validates them against the SMS and records one merchant transaction per SMS.
// MC-FINAL-PAYMENT-010: a CORROBORATED transaction records one available incoming credit (creditStmts) and runs the
// existing claim matching. Nothing here allocates, approves a claim, recognizes revenue, creates a commission or grants
// access. The allocation status of a transaction is always derived from incoming_credits/allocations.
// Customer-submitted links never reach this module: work is created only from authorized-device SMS (device/index.ts).
import type { Hono } from 'hono';
import { z } from 'zod';
import { cbeReceiptUrl, crossValidate, normalizeReference, parseMerchantSms, type Verification } from '@mc/domain';
import { alertAdmins, auditStmt, clock, config, nowIso, randomId, sha256Hex, type Env } from '../core.ts';
import { manualCbeOn, onCreditRecorded } from '../payments/index.ts';
import { ATTESTED_TEMPLATE } from '../payments/manual.ts';
import { cbeFallback, FAILURES_FOR_FALLBACK, RETRY_GIVEN_UP_BEFORE } from '../payments/cbe-mode.ts';
import { runOutbox } from '../jobs/outbox.ts';
import { matchAndRecord } from '../payments/sms-match.ts';

// Retrieval (25 s at most) plus the reader's managed-first budget (110 s, routed.mjs) and the post fit inside one lease.
const LEASE_MS = 3 * 60_000;
/**
 * Wait before each further attempt after a TRANSIENT failure only (receipt service down, timeout, network, DNS). MC-LIVE-CORRECTIONS-019B:
 * CBE outages of hours are common, and three attempts within 35 minutes turned them into manual work. Eight attempts over about 68.6 hours
 * stay inside the 7-day SMS retention (the original SMS, and so the link, is gone after that: sms_unavailable). Access refusals (401/403),
 * unreadable or contradictory receipts are never retried. One HTTPS request per attempt.
 * 033C: one quick retry after 30 s first, so a one-off failure (crashed browser, single timeout) can still meet the customer's 120 s
 * automatic deadline; measured in the 033 load harness, a 5-minute first wait always turned it into verification_timeout.
 */
export const ENRICHMENT_RETRY_MS = [30_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000, 12 * 3600_000, 24 * 3600_000, 24 * 3600_000] as const;
export const ENRICHMENT_MAX_ATTEMPTS = ENRICHMENT_RETRY_MS.length + 1;
const RETRYABLE = new Set(['timeout', 'unavailable', 'network']);
/**
 * 039: attempts when the official page loaded but its transaction response was not seen (notObserved). A slow or broken page load does
 * that once, a changed site every time: two more tries (after 30 s and 5 min) tell them apart, and then it is final, so the admin alert
 * and the manual fallback still come within minutes. A genuinely unsupported document (no notObserved) stays final at once.
 */
export const NOT_OBSERVED_ATTEMPTS = 3;
/** 040-closure: `last_error` of a receipt that is in its one extra try (requeueEnrichment). Whatever that try answers, or if it never does, it is the last. */
const FINAL_RETRY = 'final_retry';
const ERRORS = ['host_not_allowed', 'redirect_not_allowed', 'private_destination', 'too_many_redirects', 'timeout', 'unavailable', 'network', 'http_error', 'too_large', 'unsupported', 'unreadable', 'internal'] as const;

/**
 * The statement that queues enrichment for a newly stored CBE SMS candidate, or null when the SMS carries no single
 * official receipt link. Inserted only if the candidate row exists; a receipt link already queued (the same SMS seen
 * twice) is ignored, so one SMS or one receipt never yields two transactions.
 */
export async function enrichmentStmt(db: D1Database, c: { candidateId: string; deviceId: string; sender: string; receivedAt: string; body: string; provider: string | null; purgeAfter: string }) {
  if (c.provider !== 'cbe') return null;
  const url = cbeReceiptUrl(c.body);
  if (!url) return null;
  const now = nowIso();
  return db
    .prepare(
      `INSERT OR IGNORE INTO merchant_transactions (id, provider, device_id, sms_candidate_id, sms_sender, sms_received_at, receipt_key, next_attempt_at, created_at, updated_at, purge_after)
       SELECT ?, 'cbe', ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sms_candidates WHERE id = ?)`,
    )
    .bind(randomId('mt_'), c.deviceId, c.candidateId, c.sender, c.receivedAt, await sha256Hex(url), now, now, now, c.purgeAfter, c.candidateId);
}

/** A processor that died holding the last allowed lease (the ninth, or the one extra try): the work fails to manual review. */
async function endExpiredLeases(db: D1Database) {
  const now = nowIso();
  const ended = `enrichment_status = 'processing' AND lease_expires_at < ? AND (attempts >= ? OR last_error = ?)`;
  await db.batch([
    db.prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, 'system', 'merchant_receipt_failed', id, json_object('error', 'lease_expired', 'attempts', attempts) FROM merchant_transactions WHERE ${ended}`).bind(now, now, ENRICHMENT_MAX_ATTEMPTS, FINAL_RETRY),
    db.prepare(`UPDATE merchant_transactions SET enrichment_status = 'failed', last_error = 'lease_expired', lease_token = NULL, lease_expires_at = NULL, updated_at = ? WHERE ${ended}`).bind(now, now, ENRICHMENT_MAX_ATTEMPTS, FINAL_RETRY),
  ]);
}

/**
 * MC-PRODUCTION-FINALIZATION-014: queues the official receipt of a retained, still pending CBE SMS that has no merchant
 * transaction yet (captured before enrichment was deployed, or before its link form was recognised). The same statement as at
 * capture, so it stays idempotent (one transaction per SMS, one per receipt link). Cron, every tick.
 */
export async function requeueEnrichment(env: Env): Promise<number> {
  await endExpiredLeases(env.DB); // here too: the lease route does it only when a processor asks and Manual is off
  // 039: a browser retrieval given up as 'unsupported' after one try, before notObserved existed (in browser_json that code meant nothing
  // else), gets the tries it would have now, while its SMS is still unused. One receipt at a time and never within an hour of a final
  // failure, so that old receipts cannot add up to the manual fallback.
  // 040: a receipt that used up its tries without an answer (the bank's V2 page, which the processor did not know) gets ONE more, and only
  // after the owner chose Automatic again since it was given up. Its count is not reset; FINAL_RETRY makes the next failure final.
  // 040-closure: chosen, audited and queued in one transaction, from what is true at that moment; nothing is read before it.
  const now = nowIso();
  const recoverable = `FROM merchant_transactions m JOIN sms_candidates s ON s.id = m.sms_candidate_id
     WHERE m.enrichment_status = 'failed' AND m.verification_status = 'pending' AND s.verification_status = 'pending' AND s.credit_id IS NULL AND s.body IS NOT NULL
       AND (s.reserved_until IS NULL OR s.reserved_until <= ?)
       AND ((m.last_error = 'unsupported' AND m.attempts < ?)
         OR (m.updated_at < (SELECT value FROM settings WHERE key = ?)
           AND ((m.last_error = 'response_not_observed' AND m.attempts = ?) OR (m.last_error = 'timeout' AND m.attempts = ?))))
       AND EXISTS (SELECT 1 FROM settings WHERE key = 'receipt_processor_cbe' AND value = 'browser_json')
       AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'manual_cbe' AND value = 'on')
       AND NOT EXISTS (SELECT 1 FROM merchant_transactions WHERE enrichment_status IN ('pending', 'processing') AND last_error IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM merchant_transactions WHERE enrichment_status = 'failed' AND updated_at > ? AND coalesce(last_error, '') NOT IN ('sms_unavailable', 'sms_already_used'))
     ORDER BY m.created_at DESC, m.id LIMIT 1`;
  const binds = [now, NOT_OBSERVED_ATTEMPTS, RETRY_GIVEN_UP_BEFORE, NOT_OBSERVED_ATTEMPTS, ENRICHMENT_MAX_ATTEMPTS, new Date(clock.now() - 3600_000).toISOString()];
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, 'system', 'merchant_receipt_requeued', m.id, json_object('error', m.last_error, 'attempts', m.attempts) ${recoverable}`).bind(now, ...binds),
    env.DB.prepare(`UPDATE merchant_transactions SET enrichment_status = 'pending', next_attempt_at = ?, updated_at = ?, last_error = CASE last_error WHEN 'unsupported' THEN last_error ELSE ? END WHERE id = (SELECT m.id ${recoverable})`).bind(now, now, FINAL_RETRY, ...binds),
  ]);
  // MC-LIVE-CORRECTIONS-021: with Mistral SMS extraction only a candidate whose link the model identified and the Worker verified
  // (extraction done, no receipt_link_* doubt) may be queued; a candidate still waiting for extraction is not.
  const mistral = config(env).smsExtraction === 'mistral' ? `AND extraction_status = 'done' AND coalesce(review_reason, '') NOT LIKE '%receipt_link_%'` : '';
  const rows = await env.DB.prepare(
    `SELECT id, device_id, sender, occurred_at, body, purge_after FROM sms_candidates s
     WHERE provider = 'cbe' AND verification_status = 'pending' AND body IS NOT NULL ${mistral}
       AND device_id IN (SELECT id FROM devices WHERE status = 'active')
       AND NOT EXISTS (SELECT 1 FROM merchant_transactions m WHERE m.sms_candidate_id = s.id) LIMIT 20`,
  ).all<{ id: string; device_id: string; sender: string; occurred_at: string; body: string; purge_after: string }>();
  let n = 0;
  for (const r of rows.results) {
    const stmt = await enrichmentStmt(env.DB, { candidateId: r.id, deviceId: r.device_id, sender: r.sender, receivedAt: r.occurred_at, body: r.body, provider: 'cbe', purgeAfter: r.purge_after });
    if (stmt) n += (await stmt.run()).meta.changes ?? 0;
  }
  return n;
}

const text = (re: RegExp) => z.string().regex(re);
/** What the processor may post. Strict: unknown fields (raw text, balances, links) are refused. */
export const enrichmentResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    source: z.enum(['json', 'html', 'pdf', 'image']), // json: the official transaction-detail response (MC-CBE-JSON-INTEGRATION-016)
    route: text(/^[a-z_]{2,40}$/).optional(),
    fields: z
      .object({
        provider: z.enum(['cbe', 'telebirr']).optional(),
        reference: text(/^[A-Z0-9]{6,32}$/).optional(),
        receiptId: text(/^[A-Z0-9]{6,40}$/).optional(),
        amountMinor: z.number().int().positive().max(100_000_000).optional(),
        currency: text(/^[A-Z]{3}$/).optional(),
        occurredAt: text(/^[\w ,:/.-]{6,40}$/).optional(),
        payerName: text(/^[\p{L}\p{M}][\p{L}\p{M} .'’-]{1,79}$/u).optional(),
        payerSuffix: text(/^\d{4}$/).optional(),
        receiverSuffix: text(/^\d{4}$/).optional(),
        recipientName: text(/^[\p{L}\p{M}][\p{L}\p{M} .'’-]{1,79}$/u).optional(),
        status: text(/^[a-z]{3,12}$/).optional(),
        feeMinor: z.number().int().positive().max(100_000_000).optional(),
        vatMinor: z.number().int().positive().max(100_000_000).optional(),
        totalMinor: z.number().int().positive().max(100_000_000).optional(),
        conflict: z.boolean().optional(),
        uncertain: z.boolean().optional(),
      })
      .strict(),
  }),
  // 027: CBE's own HTTP status code (a number only; never a body, header or link), for the audit and the admin alert.
  z.object({ ok: z.literal(false), error: z.enum(ERRORS), httpStatus: z.number().int().min(100).max(599).optional(), refused: z.boolean().optional(), notObserved: z.boolean().optional() }), // 033F: refused = 401/403/access challenge; 039: notObserved = the page loaded, its transaction response was not seen
]);
export type EnrichmentResult = z.infer<typeof enrichmentResult>;

const merchantSuffix = (env: Env, provider: string) => config(env).receivingAccounts.find((a) => a.startsWith(`${provider}:`))?.split(':')[1] ?? null;

interface LeasedRow {
  id: string;
  provider: string;
  sms_candidate_id: string;
  sms_received_at: string;
  attempts: number;
  last_error: string | null;
  body: string | null;
  sms_status: string | null;
}

async function recordResult(env: Env, row: LeasedRow, lease: string, r: EnrichmentResult): Promise<boolean> {
  const db = env.DB;
  const now = nowIso();
  const release = `lease_token = NULL, lease_expires_at = NULL, updated_at = ?`;
  const mine = `WHERE id = ? AND enrichment_status = 'processing' AND lease_token = ?`;
  if (!r.ok) {
    const retry = row.last_error !== FINAL_RETRY && row.attempts < (RETRYABLE.has(r.error) ? ENRICHMENT_MAX_ATTEMPTS : r.notObserved ? NOT_OBSERVED_ATTEMPTS : 1);
    const error = r.notObserved ? 'response_not_observed' : r.error;
    const next = new Date(clock.now() + (ENRICHMENT_RETRY_MS[row.attempts - 1] ?? ENRICHMENT_RETRY_MS[1])).toISOString();
    const u = await db.prepare(`UPDATE merchant_transactions SET enrichment_status = ?, next_attempt_at = ?, last_error = ?, ${release} ${mine}`).bind(retry ? 'pending' : 'failed', retry ? next : now, error, now, row.id, lease).run();
    if (u.meta.changes !== 1) return false;
    // 033F: a refusal ends automatic CBE at once (latched; never resumed without the owner); repeated final failures do too.
    const refused = r.refused === true || r.httpStatus === 401 || r.httpStatus === 403;
    if (refused) await cbeFallback(env, 'access_refused', { httpStatus: r.httpStatus ?? null });
    else if (!retry) {
      const n = (await db.prepare(`SELECT count(*) n FROM merchant_transactions WHERE enrichment_status = 'failed' AND updated_at > ? AND coalesce(last_error, '') NOT IN ('sms_unavailable', 'sms_already_used')`).bind(new Date(clock.now() - 3600_000).toISOString()).first<{ n: number }>())?.n ?? 0;
      if (n >= FAILURES_FOR_FALLBACK) await cbeFallback(env, 'retrieval_failures', { failuresLastHour: n });
    }
    // 039: a transient failure is retried for up to 3 days; the admins hear about it after the third try (about 6 minutes), not at the end.
    if (retry && row.attempts === NOT_OBSERVED_ATTEMPTS)
      await db.batch(alertAdmins(db, env, `mtretry:${row.id}`, `The official CBE receipt for SMS candidate ${row.sms_candidate_id} still cannot be read after ${row.attempts} tries (${error}). It is retried automatically; the customer's payment is not verified until then. To decide it now, use the merchant statement.`));
    if (!retry)
      await db.batch([
        auditStmt(db, 'system', 'merchant_receipt_failed', row.id, { error, attempts: row.attempts, httpStatus: r.httpStatus ?? null }),
        ...alertAdmins(db, env, `mtfail:${row.id}`, `The official CBE receipt for SMS candidate ${row.sms_candidate_id} could not be read (${error}${r.httpStatus ? `, CBE HTTP ${r.httpStatus}` : ''}). Nothing was recorded from it; verify the payment in the merchant statement.${r.httpStatus === 401 || r.httpStatus === 403 ? ' CBE refused automated access: it is not retried or worked around; keep manual CBE support on.' : ''}`),
      ]);
    return true;
  }

  const sms = parseMerchantSms(row.body ?? '', 'cbe');
  const cv = crossValidate(sms, row.sms_received_at, r.fields, merchantSuffix(env, row.provider), { json: r.source === 'json' });
  const reasons = [...(row.body ? [] : ['sms_unavailable']), ...cv.reasons];
  const verification: Verification | 'rejected' = row.sms_status === 'rejected' ? 'rejected' : !row.body && cv.verification === 'corroborated' ? 'incomplete' : cv.verification;
  const f = cv.fields;
  const enrichment = f.reference && f.amountMinor ? 'enriched' : 'partial';
  const write = (ref: string | null, status: string, verif: string, why: string[]) =>
    db
      .prepare(
        `UPDATE merchant_transactions SET reference_norm = ?, receipt_id = ?, amount_minor = ?, currency = ?, payer_name = ?, payer_suffix = ?, receiver_suffix = ?, recipient_name = ?,
           transaction_time_text = ?, transaction_at = ?, status_word = ?, fee_minor = ?, vat_minor = ?, total_minor = ?, extraction_source = ?, provenance = ?,
           enrichment_status = ?, verification_status = ?, review_reason = ?, last_error = NULL, ${release} ${mine}`,
      )
      .bind(ref, f.receiptId, f.amountMinor, f.currency, f.payerName, f.payerSuffix, f.receiverSuffix, f.recipientName, f.transactionTimeText, f.transactionAt, f.status, f.feeMinor, f.vatMinor, f.totalMinor, `${r.source}:${r.route ?? 'deterministic'}`, JSON.stringify(cv.provenance), status, verif, why.join(',') || null, now, row.id, lease)
      .run();

  const dupOf = async () => (f.reference ? await db.prepare(`SELECT id FROM merchant_transactions WHERE provider = ? AND reference_norm = ? AND id <> ?`).bind(row.provider, f.reference, row.id).first<{ id: string }>() : null);
  let dup = await dupOf();
  if (!dup) {
    try {
      const u = await write(f.reference, enrichment, verification, reasons);
      if (u.meta.changes !== 1) return false;
    } catch (e) {
      dup = await dupOf(); // a concurrent result recorded the same reference first (unique index)
      if (!dup) throw e;
    }
  }
  if (dup) {
    // A second, different receipt link with the same reference: neither record is eligible until a human checks.
    const u = await write(null, 'duplicate', 'conflict', [`reference_already_recorded:${dup.id}`, ...reasons]);
    if (u.meta.changes !== 1) return false;
    await db.batch([
      db
        .prepare(`UPDATE merchant_transactions SET verification_status = 'conflict', review_reason = coalesce(review_reason || ',', '') || ?, updated_at = ? WHERE id = ? AND verification_status NOT IN ('conflict', 'rejected')`)
        .bind(`reference_reused_by:${row.id}`, now, dup.id),
      auditStmt(db, 'system', 'merchant_reference_duplicate', row.id, { first: dup.id }),
      ...alertAdmins(db, env, `mtdup:${row.id}`, `Two CBE receipts carry the same reference …${f.reference!.slice(-4)} (${dup.id}, ${row.id}). Both stay in review; verify in the merchant statement.`),
    ]);
    return true;
  }

  const stmts = [auditStmt(db, 'system', 'merchant_transaction_enriched', row.id, { enrichment, verification, source: r.source, route: r.route ?? null, reasons: cv.reasons.filter((x) => !x.includes(':')) })];
  // 027: a JSON credit may carry no receiving account (neither the SMS nor the JSON printed it); allocation then needs the phone's
  // owner-verified association. Every other source still needs the printed account.
  const credited = verification === 'corroborated' && enrichment === 'enriched' && f.reference && f.amountMinor && (f.receiverSuffix || r.source === 'json');
  const creditId = randomId('k_');
  if (credited) stmts.push(...creditStmts(db, row, creditId, f));
  await db.batch(stmts);
  if (f.reference) await checkAttested(env, row, { reference: f.reference, amountMinor: f.amountMinor, agrees: !!credited, incomplete: verification === 'incomplete' });
  if (credited) await afterCredit(env, row.provider, f.reference!);
  return true;
}

/**
 * MC-039A: a reviewer granted this reference on their own confirmation (its credit exists, so creditStmts recorded none). The late official
 * receipt completes that record or contradicts it; it is never a second credit, and a contradiction is never silent. Read after the
 * credit batch, so a grant that lands in between is seen here, and one that comes later finds this receipt's credit.
 */
async function checkAttested(env: Env, row: LeasedRow, r: { reference: string; amountMinor: number | null; agrees: boolean; incomplete: boolean }) {
  const db = env.DB;
  const k = await db.prepare(`SELECT id, amount_minor FROM incoming_credits WHERE provider = 'cbe' AND reference_norm = ? AND template_id = ?`).bind(r.reference, ATTESTED_TEMPLATE).first<{ id: string; amount_minor: number }>();
  if (!k) return;
  if (r.agrees && r.amountMinor === k.amount_minor)
    await db.batch([
      db.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = ? WHERE id = ? AND verification_status = 'pending' AND credit_id IS NULL`).bind(k.id, row.sms_candidate_id),
      auditStmt(db, 'system', 'attested_payment_confirmed', k.id, { merchantTransaction: row.id, smsCandidate: row.sms_candidate_id }),
    ]);
  else if (!r.incomplete || (r.amountMinor && r.amountMinor !== k.amount_minor))
    await db.batch([
      auditStmt(db, 'system', 'attested_payment_contradicted', k.id, { merchantTransaction: row.id, officialAmountMinor: r.amountMinor, attestedAmountMinor: k.amount_minor }),
      ...alertAdmins(db, env, `attested:${row.id}`, `A CBE payment granted by a reviewer (reference …${r.reference.slice(-4)}) does not agree with its official receipt, which was read later. The customer keeps access; check it in the merchant statement (merchant record ${row.id}).`),
    ]);
}

/** Template id of credits recorded from an official CBE receipt that corroborates the merchant SMS. Not in ALLOWED_TEMPLATES by default. */
export const CBE_RECEIPT_TEMPLATE = 'cbe-receipt-v1';

/**
 * MC-FINAL-PAYMENT-010 (WO-11): a corroborated, enriched transaction becomes ONE available incoming credit, exactly as
 * /sms_accept would record it, but with the reference, amount and receiving account the official receipt and the SMS
 * agree on. Idempotent and race-safe: the credit is inserted only while the SMS candidate is pending and uncredited,
 * and the unique (provider, reference) and (device, event) constraints keep a repeat or a concurrent result from
 * recording a second one (INSERT OR IGNORE; the follow-ups run only if this credit row exists). A credit is evidence,
 * not a payment: claims are matched under the unchanged rules (AUTO_MATCH off -> review), approval stays a human action.
 */
function creditStmts(db: D1Database, row: LeasedRow, creditId: string, f: ReturnType<typeof crossValidate>['fields']) {
  const now = nowIso();
  const mine = `EXISTS (SELECT 1 FROM incoming_credits WHERE id = ?)`;
  return [
    db
      .prepare(
        `INSERT OR IGNORE INTO incoming_credits (id, source, device_id, event_id, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at, time_source, channel)
         SELECT ?, 'device', s.device_id, s.event_id, 'cbe', ?, ?, 'ETB', ?, ?, ?, 0, ?, ?, ?, 'sms' FROM sms_candidates s
         WHERE s.id = ? AND s.verification_status = 'pending' AND s.credit_id IS NULL`,
      )
      .bind(creditId, f.reference, f.amountMinor, f.receiverSuffix, f.payerSuffix, CBE_RECEIPT_TEMPLATE, f.transactionAt ?? row.sms_received_at, now, f.transactionAt ? 'message' : 'received', row.sms_candidate_id),
    db.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = ? WHERE id = ? AND verification_status = 'pending' AND ${mine}`).bind(creditId, row.sms_candidate_id, creditId),
    db
      .prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, 'system', 'merchant_credit_recorded', ?, ? WHERE ${mine}`)
      .bind(now, row.id, JSON.stringify({ creditId, smsCandidate: row.sms_candidate_id, template: CBE_RECEIPT_TEMPLATE }), creditId),
  ];
}

/** WO-10: the completed enrichment drives the existing matching once; duplicate alerts are suppressed by their dedupe keys. */
async function afterCredit(env: Env, provider: string, reference: string) {
  await onCreditRecorded(env, provider, reference); // pending claims: tryMatchClaim (review while AUTO_MATCH is off)
  const open = await env.DB.prepare(`SELECT id FROM payment_claims WHERE provider = ? AND reference_norm = ? AND status IN ('pending', 'review') LIMIT 5`).bind(provider, reference).all<{ id: string }>();
  for (const c of open.results) await matchAndRecord(env, c.id); // advisory P1 line for the reviewer
}

export function mountMerchantEnrichment(app: Hono<{ Bindings: Env }>) {
  // Under /receipts/*: the receipt processor token middleware (receipts/index.ts) guards both routes and fails closed.
  /** Leases the next receipt to retrieve, with its official link. 204 when there is none. */
  app.post('/receipts/enrichment/lease', async (c) => {
    // MC-CBE-MANUAL-BACKUP-001: manual CBE mode performs no automated official-receipt retrieval. The work stays queued (and its
    // SMS keeps arriving); it resumes, within the existing retry schedule, when the owner switches manual mode off.
    if (await manualCbeOn(c.env)) return c.body(null, 204);
    const db = c.env.DB;
    const now = nowIso();
    await endExpiredLeases(db);
    const due = `((enrichment_status = 'pending' AND next_attempt_at <= ?) OR (enrichment_status = 'processing' AND lease_expires_at < ? AND attempts < ?))`;
    for (let i = 0; i < 5; i++) {
      const job = await db
        .prepare(
          `SELECT m.id, m.receipt_key, m.created_at, s.body, s.verification_status AS sms_status, s.credit_id FROM merchant_transactions m LEFT JOIN sms_candidates s ON s.id = m.sms_candidate_id
           WHERE (m.enrichment_status = 'pending' AND m.next_attempt_at <= ?) OR (m.enrichment_status = 'processing' AND m.lease_expires_at < ? AND m.attempts < ?)
           ORDER BY m.attempts, m.created_at LIMIT 1`, // 039: a first try goes before any retry: one receipt is read at a time, and a new customer has 120 s
        )
        .bind(now, now, ENRICHMENT_MAX_ATTEMPTS)
        .first<{ id: string; receipt_key: string; created_at: string; body: string | null; sms_status: string | null; credit_id: string | null }>();
      if (!job) return c.body(null, 204);
      // 033F: an SMS already used for a payment (for example by a reviewer while Manual was in effect) is never sent to the bank again.
      if (job.credit_id) { // the SMS already backs a credit; a rejected SMS keeps its own path below (sms_unavailable)
        await db.prepare(`UPDATE merchant_transactions SET enrichment_status = 'failed', last_error = 'sms_already_used', updated_at = ? WHERE id = ? AND enrichment_status IN ('pending', 'processing')`).bind(now, job.id).run();
        continue;
      }
      // The link is re-read from the unchanged original SMS and must hash to the queued one.
      const url = job.body ? cbeReceiptUrl(job.body) : null;
      if (!url || (await sha256Hex(url)) !== job.receipt_key) {
        await db.prepare(`UPDATE merchant_transactions SET enrichment_status = 'failed', last_error = 'sms_unavailable', updated_at = ? WHERE id = ? AND enrichment_status IN ('pending', 'processing')`).bind(now, job.id).run();
        continue;
      }
      const lease = randomId('', 24);
      const r = await db
        .prepare(`UPDATE merchant_transactions SET enrichment_status = 'processing', attempts = attempts + 1, lease_token = ?, lease_expires_at = ?, updated_at = ? WHERE id = ? AND ${due}`)
        .bind(lease, new Date(clock.now() + LEASE_MS).toISOString(), now, job.id, now, now, ENRICHMENT_MAX_ATTEMPTS)
        .run();
      if (r.meta.changes !== 1) return c.body(null, 204); // another poller won
      return c.json({ id: job.id, lease, leaseMs: LEASE_MS, url, ageMs: Math.max(0, clock.now() - Date.parse(job.created_at)) }, 200, { 'cache-control': 'no-store' }); // ageMs: SMS recorded -> leased (033N)
    }
    return c.body(null, 204);
  });

  app.post('/receipts/enrichment/:id/result', async (c) => {
    const body = enrichmentResult.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_result' }, 400);
    const lease = c.req.header('x-receipt-lease') ?? '';
    const row = await c.env.DB.prepare(
      `SELECT m.id, m.provider, m.sms_candidate_id, m.sms_received_at, m.attempts, m.last_error, s.body, s.verification_status AS sms_status
       FROM merchant_transactions m LEFT JOIN sms_candidates s ON s.id = m.sms_candidate_id
       WHERE m.id = ? AND m.enrichment_status = 'processing' AND m.lease_token = ? AND m.lease_expires_at > ?`,
    )
      .bind(c.req.param('id'), lease, nowIso())
      .first<LeasedRow>();
    if (!row || !(await recordResult(c.env, row, lease, body.data))) return c.json({ error: 'not_leased' }, 409);
    try {
      c.executionCtx.waitUntil(runOutbox(c.env, 'request')); // an automatic approval queues the invitation: deliver it now, not at the next tick
    } catch {
      // no ExecutionContext in unit tests; cron drains the outbox
    }
    return c.json({ ok: true });
  });
}

// ---- Historical reference lookup (the narrow interface for the matching / allocation integration) -----------------
export type AllocationState = 'unallocated' | 'recorded' | 'allocated' | 'reversed';
export interface MerchantTransaction {
  id: string;
  provider: string;
  deviceId: string;
  smsCandidateId: string;
  smsSender: string;
  smsReceivedAt: string;
  reference: string | null;
  receiptId: string | null;
  amountMinor: number | null;
  currency: string | null;
  payerName: string | null;
  payerSuffix: string | null;
  receiverSuffix: string | null;
  transactionAt: string | null;
  transactionTimeText: string | null;
  extractionSource: string | null;
  provenance: Record<string, string>;
  enrichment: string;
  verification: string;
  reviewReason: string | null;
  /** Derived from incoming_credits / allocations, never stored: 'recorded' = a credit exists and is still available. */
  allocation: AllocationState;
  creditId: string | null;
  enrollmentId: string | null;
  verifiedAt: string | null;
  /** May be offered to the matching engine: corroborated, enriched, SMS not rejected, not allocated or reversed. */
  eligible: boolean;
}

interface Row {
  id: string;
  provider: string;
  device_id: string;
  sms_candidate_id: string;
  sms_sender: string;
  sms_received_at: string;
  reference_norm: string | null;
  receipt_id: string | null;
  amount_minor: number | null;
  currency: string | null;
  payer_name: string | null;
  payer_suffix: string | null;
  receiver_suffix: string | null;
  transaction_at: string | null;
  transaction_time_text: string | null;
  extraction_source: string | null;
  provenance: string | null;
  enrichment_status: string;
  verification_status: string;
  review_reason: string | null;
  sms_status: string | null;
  credit_id: string | null;
  credit_status: string | null;
  enrollment_id: string | null;
  verified_at: string | null;
}

const SELECT = `SELECT m.*, s.verification_status AS sms_status, k.id AS credit_id, k.status AS credit_status, a.enrollment_id, a.created_at AS verified_at
  FROM merchant_transactions m
  LEFT JOIN sms_candidates s ON s.id = m.sms_candidate_id
  LEFT JOIN incoming_credits k ON k.id = coalesce(s.credit_id, (SELECT id FROM incoming_credits WHERE provider = m.provider AND reference_norm = m.reference_norm))
  LEFT JOIN allocations a ON a.credit_id = k.id`;

function toTransaction(r: Row): MerchantTransaction {
  const allocation: AllocationState = r.credit_status === 'allocated' ? 'allocated' : r.credit_status === 'reversed' ? 'reversed' : r.credit_status === 'available' ? 'recorded' : 'unallocated';
  return {
    id: r.id,
    provider: r.provider,
    deviceId: r.device_id,
    smsCandidateId: r.sms_candidate_id,
    smsSender: r.sms_sender,
    smsReceivedAt: r.sms_received_at,
    reference: r.reference_norm,
    receiptId: r.receipt_id,
    amountMinor: r.amount_minor,
    currency: r.currency,
    payerName: r.payer_name,
    payerSuffix: r.payer_suffix,
    receiverSuffix: r.receiver_suffix,
    transactionAt: r.transaction_at,
    transactionTimeText: r.transaction_time_text,
    extractionSource: r.extraction_source,
    provenance: r.provenance ? (JSON.parse(r.provenance) as Record<string, string>) : {},
    enrichment: r.enrichment_status,
    verification: r.verification_status,
    reviewReason: r.review_reason,
    allocation,
    creditId: r.credit_id,
    enrollmentId: r.enrollment_id,
    verifiedAt: r.verified_at,
    eligible: r.verification_status === 'corroborated' && r.enrichment_status === 'enriched' && r.sms_status !== 'rejected' && (allocation === 'unallocated' || allocation === 'recorded'),
  };
}

/**
 * The merchant transaction independently recorded for a provider reference on the configured merchant receiving
 * account, or null. Works for payments recorded days before the customer's evidence (no new SMS is needed). A
 * customer's reference only ever searches: it never creates a merchant transaction. Check `eligible` before use.
 */
export async function lookupMerchantTransaction(env: Env, provider: string, rawReference: string): Promise<MerchantTransaction | null> {
  const reference = normalizeReference(rawReference);
  const suffix = merchantSuffix(env, provider);
  if (!reference || !suffix) return null;
  const row = await env.DB.prepare(`${SELECT} WHERE m.provider = ? AND m.reference_norm = ? AND m.receiver_suffix = ?`).bind(provider, reference, suffix).first<Row>();
  return row ? toTransaction(row) : null;
}

/** The transaction recorded for one original SMS candidate (any state), for review tools and tests. */
export async function merchantTransactionForSms(env: Env, smsCandidateId: string): Promise<MerchantTransaction | null> {
  const row = await env.DB.prepare(`${SELECT} WHERE m.sms_candidate_id = ?`).bind(smsCandidateId).first<Row>();
  return row ? toTransaction(row) : null;
}

/**
 * The existing /device/payments entry shape (Android Payment History) for an ALLOCATED transaction, with the enriched
 * fields added; null for anything not allocated, so an unverified candidate is never shown as a completed payment.
 * The current app reads provider, reference, amountMinor, currency, occurredAt, verifiedAt, status, sender and body and
 * ignores the added keys.
 */
export function paymentHistoryEntry(m: MerchantTransaction) {
  if (m.allocation !== 'allocated' || !m.creditId || !m.reference || !m.amountMinor) return null;
  return {
    id: m.creditId,
    provider: m.provider,
    reference: m.reference,
    amountMinor: m.amountMinor,
    currency: m.currency ?? 'ETB',
    occurredAt: m.transactionAt ?? m.smsReceivedAt,
    verifiedAt: m.verifiedAt,
    status: 'verified' as const,
    sender: m.smsSender,
    body: null,
    // Additive (MC-CBE-ENRICHMENT-008):
    payerName: m.payerName,
    receiptId: m.receiptId,
    timeSource: m.transactionAt ? ('receipt' as const) : ('sms_reception' as const),
    provenance: m.provenance,
  };
}

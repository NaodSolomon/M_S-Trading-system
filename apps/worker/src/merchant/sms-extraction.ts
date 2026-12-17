// MC-LIVE-CORRECTIONS-021 (WO-05, D-126): the Worker side of Mistral merchant-SMS extraction (MERCHANT_SMS_EXTRACTION=mistral).
// A captured SMS (authenticated device, allowlisted sender, OTP screen: device/index.ts) waits as a review candidate with
// extraction_status 'pending'. The receipt processor leases it over the existing token-guarded /receipts/* channel, receives the
// minimized text, asks Mistral, and posts the structured answer. Here every value is checked against the ORIGINAL SMS
// (device/sms-ai.ts) and only then does the candidate continue exactly as a deterministically extracted one would: CBE -> official
// receipt JSON queue, Telebirr -> automatic recognition under an active device association -> claim matching. Nothing here creates a
// credit by itself, approves a claim or allocates.
import type { Hono } from 'hono';
import { alertAdmins, auditStmt, clock, config, nowIso, randomId, type Env } from '../core.ts';
import { runOutbox } from '../jobs/outbox.ts';
import { matchOpenClaims } from '../payments/sms-match.ts';
import { minimizeSms, SMS_RETRYABLE, smsAiResult, validateSmsExtraction } from '../device/sms-ai.ts';
import { recognizeCandidates } from './candidates.ts';
import { enrichmentStmt } from './index.ts';

const LEASE_MS = 60_000; // one Mistral text request (15 s) plus the post
/** Waits before each further attempt after a retryable failure; then the candidate stays in review for a person. */
export const SMS_EXTRACTION_RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000] as const;
export const SMS_EXTRACTION_MAX_ATTEMPTS = SMS_EXTRACTION_RETRY_MS.length + 1;

interface Row {
  id: string;
  device_id: string;
  sender: string;
  body: string | null;
  provider: 'cbe' | 'telebirr' | null;
  occurred_at: string;
  purge_after: string;
  extraction_attempts: number;
}

/** The INSERT for a newly captured SMS in this mode: a review candidate waiting for extraction (no fields read yet). */
export function pendingCandidateStmt(db: D1Database, c: { id: string; deviceId: string; eventId: string; sender: string; body: string; occurredAt: string; provider: 'cbe' | 'telebirr'; purgeAfter: string }) {
  const now = nowIso();
  return db
    .prepare(
      `INSERT OR IGNORE INTO sms_candidates (id, device_id, event_id, sender, body, occurred_at, received_at, provider, parse_status, review_reason, purge_after, extraction_status, extraction_next_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'review', 'extraction_pending', ?, 'pending', ?)`,
    )
    .bind(c.id, c.deviceId, c.eventId, c.sender, c.body, c.occurredAt, now, c.provider, c.purgeAfter, now);
}

/** Is any candidate due (the receipt-job poll announces it so the processor extracts within the customer's deadline)? */
export async function smsExtractionDue(env: Env): Promise<boolean> {
  if (config(env).smsExtraction !== 'mistral') return false;
  return !!(await env.DB.prepare(`SELECT 1 FROM sms_candidates WHERE extraction_status = 'pending' AND extraction_next_at <= ? LIMIT 1`).bind(nowIso()).first());
}

export function mountSmsExtraction(app: Hono<{ Bindings: Env }>) {
  // Under /receipts/*: the processor token middleware (receipts/index.ts) guards both routes and fails closed.
  app.post('/receipts/sms/lease', async (c) => {
    if (config(c.env).smsExtraction !== 'mistral') return c.body(null, 204);
    const db = c.env.DB;
    const now = nowIso();
    // A processor that died holding the last allowed lease: the SMS stays in review for a person.
    await db
      .prepare(`UPDATE sms_candidates SET extraction_status = 'failed', extraction_error = 'lease_expired', review_reason = 'extraction_failed:lease_expired', extraction_lease = NULL WHERE extraction_status = 'processing' AND extraction_lease_expires_at < ? AND extraction_attempts >= ?`)
      .bind(now, SMS_EXTRACTION_MAX_ATTEMPTS)
      .run();
    const due = `verification_status = 'pending' AND body IS NOT NULL AND ((extraction_status = 'pending' AND extraction_next_at <= ?) OR (extraction_status = 'processing' AND extraction_lease_expires_at < ? AND extraction_attempts < ?))`;
    const row = await db.prepare(`SELECT id, body FROM sms_candidates WHERE ${due} ORDER BY received_at LIMIT 1`).bind(now, now, SMS_EXTRACTION_MAX_ATTEMPTS).first<{ id: string; body: string }>();
    if (!row) return c.body(null, 204);
    const lease = randomId('', 24);
    const r = await db
      .prepare(`UPDATE sms_candidates SET extraction_status = 'processing', extraction_attempts = extraction_attempts + 1, extraction_lease = ?, extraction_lease_expires_at = ? WHERE id = ? AND ${due}`)
      .bind(lease, new Date(clock.now() + LEASE_MS).toISOString(), row.id, now, now, SMS_EXTRACTION_MAX_ATTEMPTS)
      .run();
    if (r.meta.changes !== 1) return c.body(null, 204); // another poller won
    return c.json({ id: row.id, lease, leaseMs: LEASE_MS, text: minimizeSms(row.body) }, 200, { 'cache-control': 'no-store' });
  });

  app.post('/receipts/sms/:id/result', async (c) => {
    const parsed = smsAiResult.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_result' }, 400);
    const db = c.env.DB;
    const lease = c.req.header('x-receipt-lease') ?? '';
    const now = nowIso();
    const row = await db
      .prepare(`SELECT id, device_id, sender, body, provider, occurred_at, purge_after, extraction_attempts FROM sms_candidates WHERE id = ? AND extraction_status = 'processing' AND extraction_lease = ? AND extraction_lease_expires_at > ?`)
      .bind(c.req.param('id'), lease, now)
      .first<Row>();
    if (!row || !row.body || !row.provider) return c.json({ error: 'not_leased' }, 409);
    const mine = `WHERE id = ? AND extraction_status = 'processing' AND extraction_lease = ?`;
    const r = parsed.data;

    if (!r.ok) {
      const retry = SMS_RETRYABLE.has(r.error) && row.extraction_attempts < SMS_EXTRACTION_MAX_ATTEMPTS;
      const next = new Date(clock.now() + (SMS_EXTRACTION_RETRY_MS[row.extraction_attempts - 1] ?? SMS_EXTRACTION_RETRY_MS[0])).toISOString();
      const u = await db
        .prepare(`UPDATE sms_candidates SET extraction_status = ?, extraction_next_at = ?, extraction_error = ?, review_reason = ?, extraction_lease = NULL ${mine}`)
        .bind(retry ? 'pending' : 'failed', retry ? next : now, r.error, retry ? 'extraction_pending' : `extraction_failed:${r.error}`, row.id, lease)
        .run();
      if (u.meta.changes !== 1) return c.json({ error: 'not_leased' }, 409);
      if (!retry)
        await db.batch([
          auditStmt(db, 'system', 'sms_extraction_failed', row.id, { error: r.error, attempts: row.extraction_attempts }),
          ...alertAdmins(db, c.env, `smsxfail:${row.id}`, `Merchant SMS ${row.id} could not be read automatically (${r.error}). It stays in review and is NOT a verified payment; check the merchant statement. /sms_candidates`),
        ]);
      return c.json({ ok: true, retry });
    }

    const x = validateSmsExtraction(row.body, row.provider, r.fields);
    const enrich = x.receiptUrl ? await enrichmentStmt(db, { candidateId: row.id, deviceId: row.device_id, sender: row.sender, receivedAt: row.occurred_at, body: row.body, provider: 'cbe', purgeAfter: row.purge_after }) : null;
    const u = await db
      .prepare(
        `UPDATE sms_candidates SET reference_norm = ?, amount_minor = ?, currency = ?, account_ref = ?, direction = ?, status_word = ?, parse_status = ?, review_reason = ?,
           extraction_status = 'done', extraction_error = NULL, extraction_lease = NULL ${mine}`,
      )
      .bind(x.reference, x.amountMinor, x.currency, x.accountRef, x.direction, x.statusWord, x.parseStatus, x.reviewReason, row.id, lease)
      .run();
    if (u.meta.changes !== 1) return c.json({ error: 'not_leased' }, 409);
    await db.batch([
      ...(enrich ? [enrich] : []),
      // No text and no field values in the audit log: the outcome, its reason codes and the model id only.
      auditStmt(db, 'system', 'sms_candidate_extracted', row.id, { parse_status: x.parseStatus, provider: row.provider, source: 'mistral', model: r.model, reasons: x.reviewReason }),
      ...alertAdmins(db, c.env, `smsc:${row.id}`, `SMS payment candidate ${row.id} (${x.parseStatus === 'extracted' ? 'extracted' : 'needs review: ' + x.reviewReason}). It is NOT a verified payment. /sms_candidates`),
    ]);
    if (row.provider === 'telebirr') await recognizeCandidates(c.env, row.id); // the unchanged automatic recognition (active association)
    await matchOpenClaims(c.env, row.provider);
    try {
      c.executionCtx.waitUntil(runOutbox(c.env, 'request'));
    } catch {
      // no ExecutionContext in unit tests; cron drains the outbox
    }
    return c.json({ ok: true });
  });
}

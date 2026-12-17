// Native Telegram receipts (WO-071/072/076). The Worker never reads images itself: OCR, PDF text and QR decoding run
// in the separate receipt processor (services/receipt-processor), which PULLS jobs over three authenticated routes,
// so it needs no inbound exposure and never holds the bot token. The file is fetched from Telegram only while a job
// is leased, streamed to the processor and never stored. A result is a suggestion the customer confirms; it never
// approves a payment (independent incoming-credit verification and review still decide).
import type { Hono } from 'hono';
import { z } from 'zod';
import { FALLBACK_REASONS } from '@mc/domain';
import { ATTEMPT_DEADLINE_MS, auditStmt, clock, config, getSetting, nowIso, outboxStmt, randomId, setSetting, timingSafeEqual, type Env } from '../core.ts';
import { downloadFile, FileTooLargeError } from '../telegram/client.ts';
import { runOutbox } from '../jobs/outbox.ts';
import { onReceiptFinished } from '../telegram/customer.ts'; // cycle is fine: used only inside functions
import { expireClaimAttempts, manualCbeOn } from '../payments/index.ts';
import { smsExtractionDue } from '../merchant/sms-extraction.ts';

const MB = 1024 * 1024;
export const RECEIPT_LIMITS = { imageBytes: 10 * MB, pdfBytes: 10 * MB, maxSidePx: 10_000 } as const;
const LEASE_MS = 2 * 60_000;
const MAX_ATTEMPTS = 2;
// MC-FINAL-OCR-011B: a receipt job lives ATTEMPT_DEADLINE_MS (120 s since 019C) from its creation, queued or being read. After that it is
// failed ('timeout'), the customer is told to retry or type the reference, and a late result is refused.
const deadlineCutoff = () => new Date(clock.now() - ATTEMPT_DEADLINE_MS).toISOString();
// MC-FINAL-RELEASE-012 (WO-06/07): a lease ends at the job's deadline, never later, so a job leased late gets only what is
// left (the processor derives its whole reading budget from leaseMs). A job with less than this left is not handed out:
// the processor keeps 7 s of a lease for its margins, so 15 s leaves at least 8 s to read.
const MIN_LEASE_MS = 15_000;
export const PROCESSOR_STALE_MS = 2 * 60_000; // no lease poll for this long: treat the processor as down
const RETENTION_MS = 7 * 86400_000;
const IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];

export type Attachment = { kind: 'photo' | 'image' | 'pdf'; fileId: string; fileUniqueId: string; fileSize: number | null } | { kind: 'unsupported' };

interface PhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}
interface TgDocument {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

/** Validates the attachment from Telegram's metadata only (no download): type, declared size and photo dimensions. */
export function attachmentOf(m: { photo?: PhotoSize[]; document?: TgDocument }): Attachment | null {
  if (Array.isArray(m.photo) && m.photo.length) {
    const ok = m.photo.filter((p) => p.width <= RECEIPT_LIMITS.maxSidePx && p.height <= RECEIPT_LIMITS.maxSidePx && (p.file_size ?? 0) <= RECEIPT_LIMITS.imageBytes);
    const best = ok.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return best ? { kind: 'photo', fileId: best.file_id, fileUniqueId: best.file_unique_id, fileSize: best.file_size ?? null } : { kind: 'unsupported' };
  }
  const d = m.document;
  if (!d) return null;
  const mime = (d.mime_type ?? '').toLowerCase();
  // 022: a ".pdf" name is a PDF whatever MIME type it declares, so a renamed type cannot route a PDF down the image path.
  const kind = mime === 'application/pdf' || /\.pdf$/i.test(d.file_name ?? '') ? 'pdf' : IMAGE_MIME.includes(mime) ? 'image' : null;
  const limit = kind === 'pdf' ? RECEIPT_LIMITS.pdfBytes : RECEIPT_LIMITS.imageBytes;
  if (!kind || d.file_size === undefined || d.file_size > limit) return { kind: 'unsupported' };
  return { kind, fileId: d.file_id, fileUniqueId: d.file_unique_id, fileSize: d.file_size };
}

export type QueueResult = { status: 'queued'; jobId: string } | { status: 'unsupported' | 'unavailable' | 'busy' } | { status: 'duplicate'; jobId: string };

async function processorUp(env: Env) {
  if (!config(env).receiptToken) return false;
  const seen = await getSetting(env.DB, 'receipt_processor_seen_at');
  return !!seen && clock.now() - Date.parse(seen) < PROCESSOR_STALE_MS;
}

/** Queues one receipt for reading. The same file for the same enrollment is never processed twice. */
export async function queueReceipt(env: Env, tgId: string, enrollmentId: string, provider: string, att: Attachment): Promise<QueueResult> {
  if (att.kind === 'unsupported') return { status: 'unsupported' };
  const db = env.DB;
  const dup = await db.prepare('SELECT id, status FROM receipt_jobs WHERE enrollment_id = ? AND file_unique_id = ?').bind(enrollmentId, att.fileUniqueId).first<{ id: string; status: string }>();
  if (dup && ['queued', 'processing'].includes(dup.status)) return { status: 'busy' };
  if (dup?.status === 'done') return { status: 'duplicate', jobId: dup.id };
  // Processor down first: a job stuck from a crashed processor must not keep the customer on "still reading".
  if (!(await processorUp(env))) return { status: 'unavailable' };
  if (await db.prepare(`SELECT 1 FROM receipt_jobs WHERE telegram_user_id = ? AND status IN ('queued', 'processing')`).bind(tgId).first()) return { status: 'busy' };
  // MC-LIVE-TESTING-018: no per-customer count of receipts (the 10-a-day limit is gone, and nothing replaces it). What remains:
  // one active job per customer (above), the same file once per enrollment, size and format limits, the processor's own limits.
  const id = randomId('rj_', 16);
  // A failed/cancelled earlier attempt of the same file is replaced (the unique key is enrollment + file).
  await db.batch([
    db.prepare(`DELETE FROM receipt_jobs WHERE enrollment_id = ? AND file_unique_id = ? AND status IN ('failed', 'cancelled')`).bind(enrollmentId, att.fileUniqueId),
    db
      .prepare(`INSERT INTO receipt_jobs (id, telegram_user_id, enrollment_id, provider, file_id, file_unique_id, kind, file_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, tgId, enrollmentId, provider, att.fileId, att.fileUniqueId, att.kind, att.fileSize, nowIso()),
    auditStmt(db, `tg:${tgId}`, 'receipt_queued', id, { kind: att.kind }),
  ]);
  return { status: 'queued', jobId: id };
}

export const cancelReceiptJob = (db: D1Database, jobId: string) =>
  db.prepare(`UPDATE receipt_jobs SET status = 'cancelled', finished_at = ?, lease_expires_at = NULL, lease_token = NULL WHERE id = ? AND status IN ('queued', 'processing')`).bind(nowIso(), jobId).run();

/** Fields a result may carry: exactly what the claim flow shows. No names, balances or free text. */
export const receiptResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    fields: z
      .object({
        provider: z.enum(['cbe', 'telebirr']).optional(),
        reference: z.string().regex(/^[A-Z0-9]{6,32}$/).optional(),
        amountMinor: z.number().int().positive().max(100_000_000).optional(),
        payerSuffix: z.string().regex(/^\d{4}$/).optional(),
        // MC-FINAL-SMS-006, additive: the payer's name as printed, evidence for the amount/date/name SMS match only (never a profile name).
        payerName: z.string().regex(/^[\p{L}\p{M}][\p{L}\p{M} .'’-]{1,79}$/u).optional(),
        receiverSuffix: z.string().regex(/^\d{4}$/).optional(),
        status: z.string().regex(/^[a-z]{3,12}$/).optional(),
        occurredAt: z.string().regex(/^[\w ,:/.-]{6,40}$/).optional(),
        qrReference: z.string().regex(/^[A-Z0-9]{6,32}$/).optional(),
        conflict: z.boolean().optional(), // OCR and QR disagree on the reference
        uncertain: z.boolean().optional(), // OCR-only reference that may be misread: the customer is asked to compare it
        // 007C: evidence only (never revenue, never a condition for the claim) and why a field fell back.
        feeMinor: z.number().int().positive().max(100_000_000).optional(),
        totalMinor: z.number().int().positive().max(100_000_000).optional(),
        direction: z.enum(['incoming', 'outgoing']).optional(),
        reasons: z.array(z.enum(FALLBACK_REASONS)).max(FALLBACK_REASONS.length).optional(),
      })
      .strict(),
    timingsMs: z.record(z.string(), z.number().nonnegative()).optional(),
  }),
  z.object({ ok: z.literal(false), error: z.enum(['unsupported', 'too_large', 'encrypted', 'malformed', 'unreadable', 'timeout', 'download', 'internal']) }),
]);
export type ReceiptResult = z.infer<typeof receiptResult>;
export type ReceiptFields = Extract<ReceiptResult, { ok: true }>['fields'];

export async function jobFields(db: D1Database, jobId: string | null): Promise<ReceiptFields | null> {
  if (!jobId) return null;
  const row = await db.prepare(`SELECT result FROM receipt_jobs WHERE id = ? AND status = 'done'`).bind(jobId).first<{ result: string | null }>();
  return row?.result ? (JSON.parse(row.result) as ReceiptFields) : null;
}

/** Customer-facing outcome of a finished job; the flow (telegram/customer.ts) turns it into the next step. */
export type ReceiptOutcome = 'found' | 'unreadable' | 'unsupported' | 'unavailable';
export function outcomeOf(r: ReceiptResult): ReceiptOutcome {
  if (r.ok) return r.fields.reference && r.fields.amountMinor && !r.fields.conflict ? 'found' : 'unreadable';
  if (['unsupported', 'too_large', 'encrypted', 'malformed'].includes(r.error)) return 'unsupported';
  return r.error === 'unreadable' ? 'unreadable' : 'unavailable';
}

/** Times out jobs older than the attempt deadline (120 s) or that exhausted their leases; deletes old rows. */
export async function sweepReceiptJobs(env: Env) {
  const db = env.DB;
  const now = nowIso();
  const stuck = await db
    .prepare(
      `SELECT id, telegram_user_id FROM receipt_jobs
       WHERE (status IN ('queued', 'processing') AND created_at < ?)
          OR (status = 'processing' AND lease_expires_at < ? AND (attempts >= ? OR lease_expires_at < ?)) LIMIT 50`,
    )
    // SEC-06b: an expired lease nobody re-leased within one more lease period (processor gone) also fails.
    .bind(deadlineCutoff(), now, MAX_ATTEMPTS, new Date(clock.now() - LEASE_MS).toISOString())
    .all<{ id: string; telegram_user_id: string }>();
  let failed = 0;
  for (const j of stuck.results) {
    const r = await db.prepare(`UPDATE receipt_jobs SET status = 'failed', error = 'timeout', finished_at = ?, lease_expires_at = NULL, lease_token = NULL WHERE id = ? AND status IN ('queued', 'processing')`).bind(now, j.id).run();
    if (r.meta.changes === 1) {
      failed++;
      await onReceiptFinished(env, j.telegram_user_id, j.id);
    }
  }
  await db.prepare(`DELETE FROM receipt_jobs WHERE created_at < ? AND status IN ('done', 'failed', 'cancelled')`).bind(new Date(clock.now() - RETENTION_MS).toISOString()).run();
  await db.prepare('DELETE FROM rate_events WHERE at < ?').bind(new Date(clock.now() - 86400_000).toISOString()).run(); // SEC-03/04 limiter rows
  return failed;
}

function authorized(env: Env, header: string | undefined) {
  const token = config(env).receiptToken;
  return !!token && timingSafeEqual(header ?? '', `Bearer ${token}`);
}

export function mountReceipts(app: Hono<{ Bindings: Env }>) {
  // Fail closed: without a configured token the routes do not exist.
  app.use('/receipts/*', async (c, next) => {
    if (!config(c.env).receiptToken) return c.json({ error: 'not_found' }, 404);
    if (!authorized(c.env, c.req.header('authorization'))) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  /** Leases the oldest waiting job (or one whose lease expired). 204 when idle. Also records processor liveness. */
  app.post('/receipts/jobs/lease', async (c) => {
    const db = c.env.DB;
    const seen = await getSetting(db, 'receipt_processor_seen_at');
    if (!seen || clock.now() - Date.parse(seen) > 30_000) {
      await setSetting(db, 'receipt_processor_seen_at', nowIso());
      // 033F: the CBE retrieval the processor runs (its own configuration, a fixed word only), for the dashboard's readiness check.
      const cbe = c.req.header('x-cbe-retrieval');
      if (cbe && /^(browser_json|direct_json|page|off)$/.test(cbe)) await setSetting(db, 'receipt_processor_cbe', cbe);
    }
    // MC-REC-004: timed-out customers are told within a poll or two, not at the cron's 25 messages per 5 minutes.
    // MC-FINAL-RELEASE-012 (WO-07): claims whose deadline (120 s) is over are ended on the same poll (about every 2 s while the
    // processor runs); the minute cron is the fallback when no processor polls.
    const expired = (await sweepReceiptJobs(c.env)) + (await expireClaimAttempts(c.env));
    if (expired) {
      try {
        c.executionCtx.waitUntil(runOutbox(c.env, 'request'));
      } catch {
        // no ExecutionContext in unit tests; cron drains the outbox
      }
    }
    const now = nowIso();
    // MC-CRITICAL-PAYMENT-AUDIT-013: an official CBE receipt waiting to be read is announced on this 2-second poll, so the
    // processor reads it at once instead of on its own 30-second timer (too slow inside a customer's verification deadline).
    if (!(await manualCbeOn(c.env)) && (await db.prepare(`SELECT 1 FROM merchant_transactions WHERE enrichment_status = 'pending' AND next_attempt_at <= ? LIMIT 1`).bind(now).first())) c.header('x-enrichment-due', '1');
    if (await smsExtractionDue(c.env)) c.header('x-sms-extraction-due', '1'); // MC-LIVE-CORRECTIONS-021: same for a merchant SMS awaiting Mistral
    const job = await db
      .prepare(`SELECT id, kind, provider, created_at FROM receipt_jobs WHERE (status = 'queued' OR (status = 'processing' AND lease_expires_at < ? AND attempts < ?)) AND created_at >= ? ORDER BY created_at LIMIT 1`)
      .bind(now, MAX_ATTEMPTS, new Date(clock.now() - ATTEMPT_DEADLINE_MS + MIN_LEASE_MS).toISOString())
      .first<{ id: string; kind: string; provider: string; created_at: string }>();
    if (!job) return c.body(null, 204);
    const leaseMs = Math.min(LEASE_MS, Date.parse(job.created_at) + ATTEMPT_DEADLINE_MS - clock.now());
    // SEC-06a: each lease has its own token; /file and /result need it, so a stale holder cannot post a result.
    const lease = randomId('', 24);
    const r = await db
      .prepare(`UPDATE receipt_jobs SET status = 'processing', attempts = attempts + 1, lease_expires_at = ?, lease_token = ? WHERE id = ? AND (status = 'queued' OR (status = 'processing' AND lease_expires_at < ?))`)
      .bind(new Date(clock.now() + leaseMs).toISOString(), lease, job.id, now)
      .run();
    if (r.meta.changes !== 1) return c.body(null, 204); // another poller won
    // 027: ageMs = time already spent waiting since the screenshot arrived (the processor reports queue wait and created-to-result time).
    return c.json({ id: job.id, lease, kind: job.kind, provider: job.provider, leaseMs, maxBytes: job.kind === 'pdf' ? RECEIPT_LIMITS.pdfBytes : RECEIPT_LIMITS.imageBytes, ageMs: Math.max(0, clock.now() - Date.parse(job.created_at)) });
  });

  /** The leased job's file, fetched from Telegram now and passed through; nothing is written to storage. */
  app.get('/receipts/jobs/:id/file', async (c) => {
    const job = await c.env.DB.prepare(`SELECT file_id, kind FROM receipt_jobs WHERE id = ? AND status = 'processing' AND lease_expires_at > ? AND lease_token = ?`)
      .bind(c.req.param('id'), nowIso(), c.req.header('x-receipt-lease') ?? '')
      .first<{ file_id: string; kind: string }>();
    if (!job) return c.json({ error: 'not_leased' }, 409);
    try {
      const bytes = await downloadFile(c.env, job.file_id, job.kind === 'pdf' ? RECEIPT_LIMITS.pdfBytes : RECEIPT_LIMITS.imageBytes);
      // 022: PDF intake off: a PDF that arrived as an image (bytes, not the declared type) never reaches the reader. The job ends
      // here with pdf_disabled and the customer is asked for a screenshot or the reference. PDF jobs queued before the switch drain.
      if (job.kind !== 'pdf' && !config(c.env).pdfReceipts && isPdfBytes(bytes)) {
        await refusePdfJob(c.env, c.req.param('id'));
        return c.json({ error: 'unsupported' }, 415);
      }
      return c.body(bytes, 200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    } catch (e) {
      if (e instanceof FileTooLargeError) return c.json({ error: 'too_large' }, 413);
      console.error('receipt download failed', (e as Error).name); // never the message: it could carry a URL
      return c.json({ error: 'download_failed' }, 502);
    }
  });

  app.post('/receipts/jobs/:id/result', async (c) => {
    const body = receiptResult.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_result' }, 400);
    const db = c.env.DB;
    const id = c.req.param('id');
    const lease = c.req.header('x-receipt-lease') ?? '';
    // WO-120: an expired lease cannot post, even if nobody has re-leased the job yet.
    const now = nowIso();
    // MC-FINAL-OCR-011B: nor after the attempt deadline (120 s); the sweep fails the job and tells the customer.
    const job = await db.prepare(`SELECT telegram_user_id FROM receipt_jobs WHERE id = ? AND status = 'processing' AND lease_token = ? AND lease_expires_at > ? AND created_at >= ?`).bind(id, lease, now, deadlineCutoff()).first<{ telegram_user_id: string }>();
    if (!job) {
      if (await sweepReceiptJobs(c.env)) {
        try {
          c.executionCtx.waitUntil(runOutbox(c.env, 'request'));
        } catch {
          // no ExecutionContext in unit tests; cron drains the outbox
        }
      }
      return c.json({ error: 'not_leased' }, 409);
    }
    const r = body.data;
    const upd = await db
      .prepare(`UPDATE receipt_jobs SET status = ?, result = ?, error = ?, finished_at = ?, lease_expires_at = NULL, lease_token = NULL WHERE id = ? AND status = 'processing' AND lease_token = ? AND lease_expires_at > ? AND created_at >= ?`)
      .bind(r.ok ? 'done' : 'failed', r.ok ? JSON.stringify(r.fields) : null, r.ok ? null : r.error, now, id, lease, now, deadlineCutoff())
      .run();
    if (upd.meta.changes !== 1) return c.json({ error: 'not_leased' }, 409);
    await onReceiptFinished(c.env, job.telegram_user_id, id);
    try {
      c.executionCtx.waitUntil(runOutbox(c.env, 'request'));
    } catch {
      // no ExecutionContext in unit tests; cron drains the outbox
    }
    return c.json({ ok: true });
  });
}

/** Queues the customer's next-step message for a finished job; rendered at delivery in their current language. */
export const queueFlowNotice = (db: D1Database, tgId: string, jobId: string) => outboxStmt(db, 'flow_notice', `receipt:${jobId}`, { chatId: tgId, jobId });

const isPdfBytes = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  return u.length >= 5 && String.fromCharCode(...u.subarray(0, 5)) === '%PDF-';
};
/** Ends a leased image job whose bytes are a PDF (PDF intake off): failed with pdf_disabled, customer answered once. */
async function refusePdfJob(env: Env, id: string) {
  const job = await env.DB.prepare(`SELECT telegram_user_id FROM receipt_jobs WHERE id = ? AND status = 'processing'`).bind(id).first<{ telegram_user_id: string }>();
  if (!job) return;
  const upd = await env.DB.prepare(`UPDATE receipt_jobs SET status = 'failed', error = 'pdf_disabled', finished_at = ?, lease_expires_at = NULL, lease_token = NULL WHERE id = ? AND status = 'processing'`).bind(nowIso(), id).run();
  if (upd.meta.changes === 1) await onReceiptFinished(env, job.telegram_user_id, id);
}

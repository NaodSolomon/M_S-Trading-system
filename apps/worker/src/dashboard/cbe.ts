// Dashboard "Support" section (MC-CBE-MANUAL-BACKUP-001): customers, the manual CBE queue, merchant SMS and the verification
// workspace. Every route checks the session and permission on the server (requirePerm); writes take JSON only (a cross-site
// form cannot send it; the session cookie is SameSite=Strict too). Every decision is audited with actor, case and evidence id.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { normalizeReference, parseEtbToMinor } from '@mc/domain';
import { auditStmt, can, clock, config, getSetting, nowIso, sha256Hex, type Env } from '../core.ts';
import { requirePerm, sessionViewer } from './auth.ts';
import { loadClaim, manualCbeOn, verificationAvailable } from '../payments/index.ts';
import { cbeModeState, requestCbeMode } from '../payments/cbe-mode.ts';
import { decisionDelivery, denyManual, escalateManual, grantCheck, grantManual, manualQueue, merchantSmsDetail, merchantSmsList, rejectManual, REJECT_CODES, releaseCase, releaseSms, reopenableCases, reopenCase, reserveSms, searchMerchantSms, SMS_STATES, smsReceipts, takeCase, verifyManual, type VerifyInput } from '../payments/manual.ts';
import { downloadFile } from '../telegram/client.ts';
import { RECEIPT_LIMITS, PROCESSOR_STALE_MS } from '../receipts/index.ts';
import { deviceHealth } from '../device/health.ts';
import { categoryLabels } from './index.ts';

type C = Context<{ Bindings: Env }>;
const ID = /^[a-z]{1,3}_[a-z0-9]{8,24}$/;

async function body<T extends z.ZodType>(c: C, schema: T): Promise<z.infer<T> | Response> {
  if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'json_required' }, 415);
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : c.json({ error: 'invalid_request' }, 400);
}
const actorOf = async (c: C) => `tg:${(await sessionViewer(c))!}`;
const idParam = (c: C) => {
  const id = c.req.param('id') ?? '';
  return ID.test(id) ? id : null;
};

const Verify = z
  .object({
    smsCandidateId: z.string().regex(ID).nullable(),
    reference: z.string().min(6).max(40),
    amount: z.string().min(1).max(20), // ETB as seen in the independent evidence (principal credited), e.g. "3000" or "3,000.00"
    currency: z.literal('ETB'),
    receiverSuffix: z.string().regex(/^[0-9]{4}$/),
    statusWord: z.string().min(2).max(30),
    transactionAt: z.string().min(10).max(40),
    evidenceSource: z.enum(['sms_and_official_receipt', 'sms_and_statement', 'statement']),
    confirmIndependent: z.literal(true),
    note: z.string().max(500).optional(),
  })
  .strict();
const Decision = z.object({ code: z.enum(REJECT_CODES), note: z.string().max(500).optional(), sourceHealthy: z.boolean().optional() }).strict();
const Grant = z.object({ confirmed: z.literal(true) }).strict(); // MC-039A: the reviewer pressed Confirm Grant; there is nothing else to send
const Note = z.object({ note: z.string().min(3).max(500) }).strict();
const Lease = z.object({ action: z.enum(['take', 'renew', 'release', 'reassign']) }).strict();
const Reserve = z.object({ claimId: z.string().regex(ID), action: z.enum(['reserve', 'release']) }).strict();
// 033F: { mode, confirm? } (the unified switch); { manual } still accepted (pre-033 pages and scripts): true = Manual, false = Automatic.
const Mode = z.union([z.object({ manual: z.boolean() }).strict(), z.object({ mode: z.enum(['automatic', 'manual']), confirm: z.boolean().optional() }).strict()]);

/** Automatic CBE is "ready" only if it is configured and authorized; it is never assumed. */
async function automaticCbeReady(env: Env) {
  return verificationAvailable(env, 'cbe');
}

export function mountCbeSupport(app: Hono<{ Bindings: Env }>) {
  // Consolidated state for the 3-second poll: switch, queue, SMS list, source health. ETag: an unchanged state costs one 304.
  app.get('/dashboard/api/cbe/state', requirePerm('cbe_review'), async (c) => {
    const env = c.env;
    const [manual, queue, timedOut, sms, devices, seen, mode] = await Promise.all([manualCbeOn(env), manualQueue(env), reopenableCases(env), merchantSmsList(env), deviceHealth(env).then((d) => d.filter((x) => x.status === 'active')), getSetting(env.DB, 'receipt_processor_seen_at'), cbeModeState(env)]);
    const state = {
      manualMode: manual,
      cbeMode: { requested: mode.requested, effective: mode.effective, status: mode.status, hold: mode.hold, confirmRequired: mode.confirmRequired, readiness: { ...mode.readiness, processorLastPollAt: undefined } }, // 033F (the poll time moves every 30 s: kept out of the tag)
      automaticReady: await automaticCbeReady(env),
      queue,
      timedOut,
      sms,
      devices,
      processor: { lastPollAt: seen, recent: !!seen && clock.now() - Date.parse(seen) < PROCESSOR_STALE_MS },
      counts: { waiting: queue.length, aged: queue.filter((q) => q.priority !== 'normal').length, oldestMs: queue.reduce((m, q) => Math.max(m, q.ageMs), 0) },
    };
    // Ages move every second: the tag ignores them, so a 304 means nothing else changed (the page ticks ages itself).
    const tag = `"${(await sha256Hex(JSON.stringify({ ...state, queue: queue.map((q) => ({ ...q, ageMs: 0, priority: '', state: q.state === 'queued' ? 'waiting_evidence' : q.state })) }))).slice(0, 32)}"`;
    c.header('etag', tag);
    c.header('cache-control', 'no-store');
    if (c.req.header('if-none-match') === tag) return c.body(null, 304);
    return c.json({ generatedAt: nowIso(), ...state });
  });

  app.get('/dashboard/api/cbe/claims/:id', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    if (!id) return c.json({ error: 'not_found' }, 404);
    const db = c.env.DB;
    const claim = await db
      .prepare(
        `SELECT p.id, p.enrollment_id, p.reference_norm, p.status, p.created_at, p.queued_at, p.reopened_from, p.manual_state, p.assigned_to, p.lease_expires_at, p.review_reason,
                p.entry_method, p.receipt_job_id, p.receipt_reference, p.receipt_amount_minor, p.receipt_receiver_suffix, p.receipt_status, p.receipt_flags, p.receipt_provider, p.provider,
                (SELECT j.kind FROM receipt_jobs j WHERE j.id = p.receipt_job_id) AS receipt_kind, e.price_minor, e.status AS enrollment_status, e.pricing_basis, e.created_at AS enrollment_created_at, pa.telegram_user_id, pa.display_name
         FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE p.id = ? AND p.route = 'manual'`,
      )
      .bind(id)
      .first<{ price_minor: number; enrollment_created_at: string; reference_norm: string; [k: string]: unknown }>();
    if (!claim) return c.json({ error: 'not_found' }, 404);
    // Advisory only: unused SMS with the exact fee, closest in time to this submission first (032: no longer the 20 oldest).
    // Never a statement that one of them is this payment. The workspace searches all SMS with /dashboard/api/cbe/sms.
    const likely = await searchMerchantSms(c.env, await actorOf(c), { claimId: id, amountMinor: claim.price_minor, state: 'eligible', page: 0 });
    const credit = await db.prepare(`SELECT id, status, amount_minor, account_ref, occurred_at, source FROM incoming_credits WHERE provider = 'cbe' AND reference_norm = ?`).bind(claim.reference_norm).first();
    const rivals = await db.prepare(`SELECT id, status, created_at, enrollment_id = ? AS own FROM payment_claims WHERE provider = 'cbe' AND reference_norm = ? AND id <> ? ORDER BY own, created_at DESC LIMIT 10`).bind(claim.enrollment_id as string, claim.reference_norm, id).all();
    // MC-039A: what the merchant side recorded for this exact reference, kept apart from the suggestions, and whether Grant is possible.
    const g = await grantCheck(c.env, (await loadClaim(db, id))!);
    const linked = await smsReceipts(c.env, g.linked.map((s) => s.id));
    const suggested = await smsReceipts(c.env, likely.results.filter((s) => !g.linked.some((l) => l.id === s.id)).slice(0, 3).map((s) => s.id));
    const evidence = { blocked: g.blocked, basis: g.basis, warnings: g.warnings, official: g.official, linked, suggested };
    await auditStmt(db, await actorOf(c), 'manual_case_viewed', id, { receiptLinks: [...linked, ...suggested].filter((s) => s.officialReceiptUrl).map((s) => s.id) }).run();
    return c.json({ claim, evidence, label: categoryLabels(c.env)[claim.pricing_basis as keyof ReturnType<typeof categoryLabels>] ?? claim.pricing_basis, likelySms: likely.results, credit, otherClaimsForReference: rivals.results, receivingSuffixes: config(c.env).receivingAccounts.filter((a) => a.startsWith('cbe:')).map((a) => a.slice(4)) });
  });

  /** The customer's receipt (image, or MC-039A the PDF), streamed from Telegram to an authorized reviewer only. Nothing is stored. */
  app.get('/dashboard/api/cbe/claims/:id/receipt', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    if (!id) return c.json({ error: 'not_found' }, 404);
    const job = await c.env.DB.prepare(`SELECT j.file_id, j.kind FROM payment_claims p JOIN receipt_jobs j ON j.id = p.receipt_job_id WHERE p.id = ? AND p.route = 'manual'`).bind(id).first<{ file_id: string; kind: string }>();
    if (!job) return c.json({ error: 'no_image' }, 404);
    try {
      if (job.kind === 'pdf') {
        const pdf = await downloadFile(c.env, job.file_id, RECEIPT_LIMITS.pdfBytes);
        if (String.fromCharCode(...pdf.slice(0, 5)) !== '%PDF-') return c.json({ error: 'no_image' }, 415);
        await auditStmt(c.env.DB, await actorOf(c), 'receipt_pdf_viewed', id).run();
        // Opened in its own tab by the browser's PDF viewer. No "sandbox" here: browsers refuse to show a sandboxed PDF.
        return c.body(pdf, 200, { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="customer-receipt-${id}.pdf"`, 'cache-control': 'no-store', 'content-security-policy': "frame-ancestors 'none'", 'x-content-type-options': 'nosniff' });
      }
      const bytes = await downloadFile(c.env, job.file_id, RECEIPT_LIMITS.imageBytes);
      const type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x52 ? 'image/webp' : null;
      if (!type) return c.json({ error: 'no_image' }, 415);
      await auditStmt(c.env.DB, await actorOf(c), 'receipt_image_viewed', id).run();
      return c.body(bytes, 200, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox", 'x-content-type-options': 'nosniff' });
    } catch {
      return c.json({ error: 'unavailable' }, 502);
    }
  });

  // 032C: search and page every CBE merchant SMS (never its text). Filters are exact and bounded; 25 rows a page.
  app.get('/dashboard/api/cbe/sms', requirePerm('cbe_review'), async (c) => {
    const q = (k: string) => (c.req.query(k) ?? '').trim();
    const state = (SMS_STATES as readonly string[]).includes(q('state')) ? (q('state') as (typeof SMS_STATES)[number]) : 'eligible';
    const claimId = q('claim');
    const text = q('q').slice(0, 64);
    const amount = q('amount') ? parseEtbToMinor(q('amount').replace(/,/g, '').replace(/\s*(ETB|birr)$/i, '')) : null;
    const time = (v: string) => (v && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : undefined);
    if ((claimId && !ID.test(claimId)) || (q('amount') && !amount) || (q('account') && !/^[0-9]{4}$/.test(q('account'))) || (q('device') && !ID.test(q('device')))) return c.json({ error: 'invalid_search' }, 400);
    const ref = text && !ID.test(text) ? normalizeReference(text) : null;
    if (text && !ID.test(text) && !ref) return c.json({ error: 'invalid_search' }, 400);
    const r = await searchMerchantSms(c.env, await actorOf(c), {
      claimId: claimId || undefined,
      smsId: text && ID.test(text) ? text : undefined,
      reference: ref ?? undefined,
      amountMinor: amount ?? undefined,
      from: time(q('from')),
      to: time(q('to')),
      deviceId: q('device') || undefined,
      accountSuffix: q('account') || undefined,
      state,
      page: Math.min(Math.max(Number(q('page')) || 0, 0), 200),
    });
    return c.json(r, 200, { 'cache-control': 'no-store' });
  });

  // 032H: the outcome of the customer messages after a decision (queued, accepted by Telegram, failed, unknown). Read-only.
  app.get('/dashboard/api/cbe/claims/:id/delivery', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const d = id ? await decisionDelivery(c.env, id) : null;
    return d ? c.json(d, 200, { 'cache-control': 'no-store' }) : c.json({ error: 'not_found' }, 404);
  });

  app.get('/dashboard/api/cbe/sms/:id', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const d = id ? await merchantSmsDetail(c.env, await actorOf(c), id) : null;
    return d ? c.json(d, 200, { 'cache-control': 'no-store' }) : c.json({ error: 'not_found' }, 404);
  });

  app.post('/dashboard/api/cbe/claims/:id/lease', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, Lease);
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const actor = await actorOf(c);
    if (b.action === 'release') return c.json(await releaseCase(c.env, actor, id));
    if (b.action === 'reassign') {
      if (!can(c.env, (await sessionViewer(c))!, 'cbe_switch')) return c.json({ error: 'forbidden' }, 403);
      return c.json(await releaseCase(c.env, actor, id, true));
    }
    const r = await takeCase(c.env, actor, id);
    return c.json(r, 'error' in r ? 409 : 200);
  });

  app.post('/dashboard/api/cbe/sms/:id/reserve', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, Reserve);
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const actor = await actorOf(c);
    const r = b.action === 'reserve' ? await reserveSms(c.env, actor, id, b.claimId) : await releaseSms(c.env, actor, id);
    return c.json(r, 'error' in r ? 409 : 200);
  });

  app.post('/dashboard/api/cbe/claims/:id/verify', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, Verify);
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const amountMinor = parseEtbToMinor(b.amount.replace(/,/g, '').replace(/\s*(ETB|birr)$/i, ''));
    if (!amountMinor) return c.json({ error: 'invalid_amount' }, 400);
    if (!normalizeReference(b.reference)) return c.json({ error: 'reference_invalid' }, 400);
    const input: VerifyInput = { ...b, amountMinor, confirmIndependent: true };
    const actor = await actorOf(c);
    const r = await verifyManual(c.env, actor, id, input);
    if ('error' in r) await auditStmt(c.env.DB, actor, 'manual_verify_refused', id, { error: r.error, smsCandidateId: b.smsCandidateId }).run();
    return c.json(r, 'error' in r ? 409 : 200);
  });

  app.post('/dashboard/api/cbe/claims/:id/decision', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, Decision);
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const r = await rejectManual(c.env, await actorOf(c), id, b.code, { note: b.note, sourceHealthy: b.sourceHealthy });
    return c.json(r, 'error' in r ? 409 : 200);
  });

  // MC-039A: Grant / Deny without a form, and reopening a payment that timed out. The detailed routes above stay as they are.
  app.post('/dashboard/api/cbe/claims/:id/grant', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, Grant);
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const actor = await actorOf(c);
    const r = await grantManual(c.env, actor, id);
    if ('error' in r) await auditStmt(c.env.DB, actor, 'manual_grant_refused', id, { error: r.error }).run();
    return c.json(r, 'error' in r ? 409 : 200);
  });

  app.post('/dashboard/api/cbe/claims/:id/deny', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, Decision);
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const r = await denyManual(c.env, await actorOf(c), id, b.code, { note: b.note, sourceHealthy: b.sourceHealthy });
    return c.json(r, 'error' in r ? 409 : 200);
  });

  app.post('/dashboard/api/cbe/claims/:id/reopen', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, z.object({}).strict());
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const r = await reopenCase(c.env, await actorOf(c), id);
    return c.json(r, 'error' in r ? 409 : 200);
  });

  app.post('/dashboard/api/cbe/claims/:id/escalate', requirePerm('cbe_review'), async (c) => {
    const id = idParam(c);
    const b = await body(c, Note);
    if (b instanceof Response) return b;
    if (!id) return c.json({ error: 'not_found' }, 404);
    const r = await escalateManual(c.env, await actorOf(c), id, b.note);
    return c.json(r, 'error' in r ? 409 : 200);
  });

  /** The owner's switch. Turning it off never ends open manual cases: they stay with reviewers until decided. */
  app.post('/dashboard/api/cbe/mode', requirePerm('cbe_switch'), async (c) => {
    const b = await body(c, Mode);
    if (b instanceof Response) return b;
    const mode = 'mode' in b ? b.mode : b.manual ? 'manual' : 'automatic';
    const r = await requestCbeMode(c.env, await actorOf(c), mode, 'confirm' in b && b.confirm === true);
    const open = (await c.env.DB.prepare(`SELECT count(*) n FROM payment_claims WHERE route = 'manual' AND status IN ('pending', 'review')`).first<{ n: number }>())?.n ?? 0;
    // manualMode is what is IN EFFECT (Automatic requested but not ready keeps Manual): never reported as switched when it is not.
    const out = { manualMode: r.state.effective === 'manual', openManualCases: open, automaticReady: await automaticCbeReady(c.env), cbeMode: r.state };
    return 'error' in r ? c.json({ error: r.error, ...out }, 409) : c.json(out);
  });

  // All customers, every funnel. Status only: no receipts, SMS or bank details. Paginated and indexed; search by exact id, reference or name.
  app.get('/dashboard/api/customers', requirePerm('customers'), async (c) => {
    const q = (c.req.query('q') ?? '').trim().slice(0, 64);
    const source = c.req.query('source') ?? '';
    const provider = c.req.query('provider') ?? '';
    const pay = c.req.query('pay') ?? '';
    const page = Math.min(Math.max(Number(c.req.query('page')) || 0, 0), 1000);
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q) {
      const ref = normalizeReference(q);
      const like = `%${q.replace(/[\\%_]/g, (ch) => '\\' + ch)}%`;
      where.push(`(pa.telegram_user_id = ? OR e.id = ? OR pa.display_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM payment_claims x WHERE x.enrollment_id = e.id AND x.reference_norm = ?))`);
      args.push(q, q, like, ref ?? '');
    }
    if (source) {
      where.push('e.pricing_basis = ?');
      args.push(source);
    }
    if (provider === 'cbe' || provider === 'telebirr') {
      where.push(`EXISTS (SELECT 1 FROM payment_claims x WHERE x.enrollment_id = e.id AND x.provider = ?)`);
      args.push(provider);
    }
    if (['pending_payment', 'paid', 'refunded'].includes(pay)) {
      where.push('e.status = ?');
      args.push(pay);
    }
    const rows = await c.env.DB.prepare(
      `SELECT pa.telegram_user_id, pa.display_name, pa.language, e.id AS enrollment_id, e.status AS enrollment_status, e.price_minor, e.pricing_basis, e.created_at,
              lc.provider, lc.status AS claim_status, lc.route, lc.created_at AS claim_at,
              t.status AS entitlement, (SELECT max(i.notified_at) FROM invites i WHERE i.entitlement_id = t.id) AS invite_delivered_at,
              (SELECT max(j.joined_at) FROM joins j WHERE j.entitlement_id = t.id) AS joined_at
       FROM enrollments e JOIN participants pa ON pa.id = e.participant_id
       LEFT JOIN payment_claims lc ON lc.id = (SELECT id FROM payment_claims x WHERE x.enrollment_id = e.id ORDER BY x.created_at DESC LIMIT 1)
       LEFT JOIN entitlements t ON t.enrollment_id = e.id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY e.created_at DESC LIMIT 51 OFFSET ?`,
    )
      .bind(...args, page * 50)
      .all();
    return c.json({ customers: rows.results.slice(0, 50), more: rows.results.length > 50, page, labels: categoryLabels(c.env) });
  });

  app.get('/dashboard/api/cbe/mode', requirePerm('customers'), async (c) => {
    const m = await cbeModeState(c.env);
    return c.json({ manualMode: await manualCbeOn(c.env), automaticReady: await automaticCbeReady(c.env), pdfReceipts: config(c.env).pdfReceipts, cbeMode: { requested: m.requested, effective: m.effective, status: m.status, hold: m.hold } });
  });
}

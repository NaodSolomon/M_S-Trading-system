// Customer Support dashboard API (007C WO-222..224). Every route: feature on, a session, and a role with the support
// permission (owner or support); analytics-only roles get 403. Staff see the conversation and only the context a ticket
// needs: Telegram display name, the last 4 digits of the Telegram id, enrollment status and fee, and the latest claim
// status. No receipts, references, payer data, prices to change or payment actions.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { maskId } from '@mc/domain';
import { auditStmt, can, nowIso, outboxStmt, overLimit, randomId, rateEventStmt, supportStaff, type Env } from '../core.ts';
import { requirePerm, sessionViewer } from '../dashboard/auth.ts';
import { SUPPORT_BODY_MAX, supportEnabled } from './index.ts';

type C = Context<{ Bindings: Env }>;
const STAFF_REPLY_LIMIT = 60; // per staff member per 10 minutes (Telegram's own limits are far higher)
const STATUSES = ['open', 'waiting_customer', 'resolved'] as const;
const PRIORITIES = ['low', 'normal', 'high'] as const;
const TELEGRAM_ID = /^[1-9][0-9]{0,19}$/;

const Message = z.object({ body: z.string().trim().min(1).max(SUPPORT_BODY_MAX), key: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) }).strict();
const Update = z
  .object({ status: z.enum(STATUSES).optional(), priority: z.enum(PRIORITIES).optional(), assignedTo: z.string().regex(TELEGRAM_ID).nullable().optional() })
  .strict()
  .refine((u) => Object.keys(u).length > 0);

/** JSON bodies only: a cross-site form cannot send one, and the session cookie is SameSite=Strict as well. */
async function body<T extends z.ZodType>(c: C, schema: T): Promise<z.infer<T> | Response> {
  if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'json_required' }, 415);
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  return parsed.success ? parsed.data : c.json({ error: 'invalid_request' }, 400);
}

const ticketOf = (db: D1Database, id: string) =>
  db.prepare('SELECT id, telegram_user_id, status, priority, assigned_to, language, stage, unread_staff, created_at, updated_at, last_customer_at, last_staff_at, resolved_at FROM support_tickets WHERE id = ?')
    .bind(id)
    .first<{ id: string; telegram_user_id: string; status: string; priority: string; assigned_to: string | null; [k: string]: unknown }>();

export function mountSupport(app: Hono<{ Bindings: Env }>) {
  // Off: the routes do not exist for anyone (no hint that the module is there).
  app.use('/dashboard/api/support/*', async (c, next) => (supportEnabled(c.env) ? next() : c.json({ error: 'not_found' }, 404)), requirePerm('support'));

  app.get('/dashboard/api/support/staff', (c) => c.json({ staff: supportStaff(c.env) }));

  app.get('/dashboard/api/support/tickets', async (c) => {
    const status = c.req.query('status') ?? 'active';
    if (!['active', 'all', ...STATUSES].includes(status)) return c.json({ error: 'invalid_status' }, 400);
    const q = (c.req.query('q') ?? '').trim().slice(0, 100);
    const where: string[] = [];
    const args: unknown[] = [];
    if (status === 'active') where.push(`t.status <> 'resolved'`);
    else if (status !== 'all') {
      where.push('t.status = ?');
      args.push(status);
    }
    if (q) {
      // Ticket id, exact Telegram id, or words in the conversation (LIKE wildcards in the query are taken literally).
      where.push(`(t.id = ? OR t.telegram_user_id = ? OR p.display_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM support_messages m WHERE m.ticket_id = t.id AND m.author_kind <> 'note' AND m.body LIKE ? ESCAPE '\\'))`);
      const like = `%${q.replace(/[\\%_]/g, (ch) => '\\' + ch)}%`;
      args.push(q, q, like, like);
    }
    const rows = await c.env.DB.prepare(
      `SELECT t.id, t.status, t.priority, t.assigned_to, t.language, t.stage, t.unread_staff, t.created_at, t.updated_at, t.last_customer_at, t.last_staff_at,
              p.display_name, substr(t.telegram_user_id, -4) AS id_tail,
              (SELECT substr(m.body, 1, 140) FROM support_messages m WHERE m.ticket_id = t.id AND m.author_kind = 'customer' ORDER BY m.created_at DESC LIMIT 1) AS preview
       FROM support_tickets t LEFT JOIN participants p ON p.telegram_user_id = t.telegram_user_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY (t.unread_staff > 0) DESC, t.updated_at DESC LIMIT 100`,
    )
      .bind(...args)
      .all();
    return c.json({ tickets: rows.results });
  });

  app.get('/dashboard/api/support/tickets/:id', async (c) => {
    const db = c.env.DB;
    const t = await ticketOf(db, c.req.param('id'));
    if (!t) return c.json({ error: 'not_found' }, 404);
    const messages = await db
      .prepare(
        `SELECT m.id, m.author_kind, CASE WHEN m.author_kind = 'customer' THEN NULL ELSE m.author_id END AS author_id, m.body, m.created_at,
                CASE WHEN m.author_kind = 'staff' THEN (SELECT o.status FROM outbox o WHERE o.dedupe_key = 'support:' || m.id) END AS delivery
         FROM support_messages m WHERE m.ticket_id = ? ORDER BY m.created_at, m.rowid`,
      )
      .bind(t.id)
      .all();
    const who = await db.prepare('SELECT id, display_name FROM participants WHERE telegram_user_id = ?').bind(t.telegram_user_id).first<{ id: string; display_name: string | null }>();
    const e = who ? await db.prepare('SELECT id, status, price_minor FROM enrollments WHERE participant_id = ? ORDER BY created_at DESC LIMIT 1').bind(who.id).first<{ id: string; status: string; price_minor: number }>() : null;
    const claim = e ? await db.prepare('SELECT status, created_at FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 1').bind(e.id).first<{ status: string; created_at: string }>() : null;
    const access = e ? await db.prepare('SELECT status FROM entitlements WHERE enrollment_id = ?').bind(e.id).first<{ status: string }>() : null;
    const { telegram_user_id, ...ticket } = t; // the full Telegram id is not shown to staff
    return c.json({
      ticket: { ...ticket, display_name: who?.display_name ?? null, id_tail: telegram_user_id.slice(-4) },
      messages: messages.results,
      context: {
        enrollment: e ? { id: maskId(e.id), status: e.status, feeMinor: e.price_minor } : null,
        latestClaim: claim, // status only
        access: access?.status ?? null,
      },
    });
  });

  app.post('/dashboard/api/support/tickets/:id/read', async (c) => {
    const r = await c.env.DB.prepare('UPDATE support_tickets SET unread_staff = 0 WHERE id = ?').bind(c.req.param('id')).run();
    return r.meta.changes ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });

  // Reply (delivered to the customer) or internal note (never delivered). The form's key makes a resubmission harmless.
  for (const kind of ['reply', 'note'] as const) {
    app.post(`/dashboard/api/support/tickets/:id/${kind}`, async (c) => {
      const db = c.env.DB;
      const me = (await sessionViewer(c))!;
      const b = await body(c, Message);
      if (b instanceof Response) return b;
      const t = await ticketOf(db, c.req.param('id'));
      if (!t) return c.json({ error: 'not_found' }, 404);
      const key = `${me}:${b.key}`;
      const prior = await db.prepare('SELECT id, ticket_id, author_kind FROM support_messages WHERE idempotency_key = ?').bind(key).first<{ id: string; ticket_id: string; author_kind: string }>();
      if (prior) return prior.ticket_id === t.id ? c.json({ ok: true, messageId: prior.id, duplicate: true }) : c.json({ error: 'key_reused' }, 409);
      if (kind === 'reply') {
        if (t.status === 'resolved') return c.json({ error: 'ticket_resolved' }, 409); // reopen first, so the answer is seen as current
        if (await overLimit(db, 'support_reply', me, STAFF_REPLY_LIMIT, 10 * 60_000)) return c.json({ error: 'rate_limited' }, 429);
      }
      const id = randomId('sm_');
      const now = nowIso();
      await db.batch([
        db.prepare('INSERT INTO support_messages (id, ticket_id, author_kind, author_id, body, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, t.id, kind === 'reply' ? 'staff' : 'note', me, b.body, key, now),
        ...(kind === 'reply'
          ? [
              outboxStmt(db, 'support_reply', `support:${id}`, { messageId: id }),
              db.prepare(`UPDATE support_tickets SET status = 'waiting_customer', assigned_to = coalesce(assigned_to, ?), updated_at = ?, last_staff_at = ? WHERE id = ?`).bind(me, now, now, t.id),
              rateEventStmt(db, 'support_reply', me),
            ]
          : [db.prepare('UPDATE support_tickets SET updated_at = ? WHERE id = ?').bind(now, t.id)]),
        auditStmt(db, `tg:${me}`, kind === 'reply' ? 'support_reply' : 'support_note', t.id, { messageId: id }),
      ]);
      return c.json({ ok: true, messageId: id });
    });
  }

  app.post('/dashboard/api/support/tickets/:id', async (c) => {
    const db = c.env.DB;
    const me = (await sessionViewer(c))!;
    const u = await body(c, Update);
    if (u instanceof Response) return u;
    const t = await ticketOf(db, c.req.param('id'));
    if (!t) return c.json({ error: 'not_found' }, 404);
    if (u.assignedTo && !can(c.env, u.assignedTo, 'support')) return c.json({ error: 'not_support_staff' }, 400);
    const status = u.status ?? t.status;
    const now = nowIso();
    try {
      await db.batch([
        db.prepare('UPDATE support_tickets SET status = ?, priority = ?, assigned_to = ?, updated_at = ?, resolved_at = ? WHERE id = ?').bind(
          status,
          u.priority ?? t.priority,
          u.assignedTo === undefined ? t.assigned_to : u.assignedTo,
          now,
          status === 'resolved' ? (t.status === 'resolved' ? t.resolved_at : now) : null,
          t.id,
        ),
        auditStmt(db, `tg:${me}`, 'support_ticket_update', t.id, { from: { status: t.status, priority: t.priority, assignedTo: t.assigned_to }, to: u }),
      ]);
    } catch (err) {
      // Reopening while the customer already has a newer open ticket (one unresolved ticket per customer).
      if (String((err as Error).message).includes('UNIQUE')) return c.json({ error: 'customer_has_open_ticket' }, 409);
      throw err;
    }
    return c.json({ ok: true });
  });

  // Sends again a reply that failed or whose outcome is unknown ('ambiguous': the customer may then get it twice).
  app.post('/dashboard/api/support/messages/:id/retry', async (c) => {
    const db = c.env.DB;
    const me = (await sessionViewer(c))!;
    const id = c.req.param('id');
    const r = await db.prepare(`UPDATE outbox SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE dedupe_key = ? AND status IN ('failed', 'ambiguous')`).bind(nowIso(), `support:${id}`).run();
    if (!r.meta.changes) return c.json({ error: 'not_retryable' }, 409);
    await auditStmt(db, `tg:${me}`, 'support_reply_retry', id).run();
    return c.json({ ok: true });
  });
}

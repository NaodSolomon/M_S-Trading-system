// 034A: the owner's "Testing tools" (dashboard). Repeats the enrollment journey with existing Telegram test accounts by running the
// same reset as DEMO_RESET_ON_START (telegram/customer.ts resetJourney): conversation and attribution state only. Claims, credits,
// allocations, commissions, invitations, entitlements, merchant SMS, devices, associations, settings and the audit log are never
// deleted, so a used transaction reference stays used and a genuine payment stays paid. Nothing is sent (no Telegram, email, Mistral
// or bank request). Every route re-checks all gates on the server; the page only mirrors them.
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { auditStmt, can, clock, config, getSetting, type Env } from '../core.ts';
import { requirePerm, sessionStartedAt, sessionViewer } from './auth.ts';
import { resetJourney, type ResetOutcome } from '../telegram/customer.ts';

type C = Context<{ Bindings: Env }>;
/** Set by hand on a testing database only (runbook): `INSERT INTO settings (key, value) VALUES ('test_reset_database', 'authorized')`. */
export const TEST_DB_MARKER = 'test_reset_database';
export const REAUTH_MS = 15 * 60_000;
export const BULK_MAX = 100; // per request: keeps one call inside the Worker's subrequest budget; repeat for more

export async function testResetGates(c: C) {
  const cfg = config(c.env);
  const viewer = await sessionViewer(c);
  const started = await sessionStartedAt(c);
  const gates = [
    { id: 'environment', ok: c.env.ENVIRONMENT === 'test' && !cfg.production, text: 'Deployment environment is "test"' },
    { id: 'flag', ok: cfg.testReset, text: 'TEST_RESET_ENABLED=true' },
    { id: 'database', ok: (await getSetting(c.env.DB, TEST_DB_MARKER)) === 'authorized', text: 'This database is marked as a testing database' },
    { id: 'owner', ok: !!viewer && can(c.env, viewer, 'test_reset'), text: 'Signed in as the owner' },
    { id: 'recent_sign_in', ok: !!started && clock.now() - Date.parse(started) < REAUTH_MS, text: 'Signed in within the last 15 minutes (open a new /dashboard link from the bot)' },
  ];
  return { gates, available: gates.every((g) => g.ok) };
}

type Row = { tg: string; st: string | null; busy: number };
const classify = (r: Row): ResetOutcome => (r.busy ? 'busy' : r.st === null ? 'new' : r.st === 'pending_payment' ? 'reselect' : 'replay');
const ROWS = `SELECT p.telegram_user_id tg, (SELECT e.status FROM enrollments e WHERE e.participant_id = p.id LIMIT 1) st,
  (EXISTS (SELECT 1 FROM enrollments e JOIN payment_claims c ON c.enrollment_id = e.id WHERE e.participant_id = p.id AND c.status IN ('pending', 'review'))
   OR EXISTS (SELECT 1 FROM receipt_jobs j WHERE j.telegram_user_id = p.telegram_user_id AND j.status IN ('queued', 'processing'))) busy
  FROM participants p`;

/** One account: any state (a paid account is only replayed). All: accounts with no enrollment or an unpaid one; paid and busy are skipped. */
async function plan(env: Env, scope: 'one' | 'all', tg?: string) {
  const rows = scope === 'one'
    ? (await env.DB.prepare(`${ROWS} WHERE p.telegram_user_id = ?`).bind(tg!).all<Row>()).results
    : (await env.DB.prepare(`${ROWS} ORDER BY p.created_at, p.id`).all<Row>()).results;
  const counts = { new: 0, reselect: 0, replay: 0, busy: 0 };
  const todo: { tg: string; kind: ResetOutcome }[] = [];
  for (const r of rows) {
    const kind = classify(r);
    counts[kind as keyof typeof counts]++;
    if (kind === 'busy' || (scope === 'all' && kind === 'replay')) continue;
    todo.push({ tg: r.tg, kind });
  }
  return { found: rows.length, counts, eligible: todo.length, batch: todo.slice(0, BULK_MAX), more: todo.length > BULK_MAX };
}

const Scope = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('one'), telegramUserId: z.string().regex(/^[0-9]{1,20}$/) }),
  z.object({ scope: z.literal('all') }),
]);
const Reset = z.intersection(Scope, z.object({ confirm: z.literal(true), expectEligible: z.number().int().min(0) }));

export function mountTesting(app: Hono<{ Bindings: Env }>) {
  app.get('/dashboard/api/testing', requirePerm('test_reset'), async (c) => c.json(await testResetGates(c)));

  const guarded = async (c: C, schema: z.ZodType) => {
    if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'json_required' }, 415);
    const g = await testResetGates(c);
    const actor = `tg:${(await sessionViewer(c))!}`;
    if (!g.available) {
      await auditStmt(c.env.DB, actor, 'test_reset_refused', null, { failed: g.gates.filter((x) => !x.ok).map((x) => x.id) }).run();
      return c.json({ error: 'test_reset_unavailable', failed: g.gates.filter((x) => !x.ok).map((x) => x.id) }, 403);
    }
    const b = schema.safeParse(await c.req.json().catch(() => null));
    return b.success ? { body: b.data as z.infer<typeof Reset>, actor } : c.json({ error: 'invalid_request' }, 400);
  };

  app.post('/dashboard/api/testing/preview', requirePerm('test_reset'), async (c) => {
    const g = await guarded(c, Scope);
    if (g instanceof Response) return g;
    const p = await plan(c.env, g.body.scope, 'telegramUserId' in g.body ? g.body.telegramUserId : undefined);
    return c.json({ found: p.found, counts: p.counts, eligible: p.eligible, thisBatch: p.batch.length, more: p.more });
  });

  app.post('/dashboard/api/testing/reset', requirePerm('test_reset'), async (c) => {
    const g = await guarded(c, Reset);
    if (g instanceof Response) return g;
    const p = await plan(c.env, g.body.scope, 'telegramUserId' in g.body ? g.body.telegramUserId : undefined);
    // The owner confirmed a preview: if the eligible set changed since (a claim started, a customer registered), preview again.
    if (p.eligible !== g.body.expectEligible) return c.json({ error: 'preview_changed', eligible: p.eligible, counts: p.counts }, 409);
    const done: Record<ResetOutcome, number> = { new: 0, reselect: 0, replay: 0, busy: 0, not_found: 0 };
    for (const t of p.batch) done[await resetJourney(c.env, t.tg, g.actor, 'test_reset')]++;
    await auditStmt(c.env.DB, g.actor, 'test_reset_run', g.body.scope === 'one' ? g.body.telegramUserId : 'all', { done, more: p.more }).run();
    return c.json({ done, more: p.more });
  });
}

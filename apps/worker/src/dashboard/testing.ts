// 034A: the owner's "Testing tools" (dashboard). 034B adds "Reset all testing data" (wipeAll below), which DOES delete payment activity.
// The per-account reset below: Repeats the enrollment journey with existing Telegram test accounts by running the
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

// 034B: "Reset all testing data" (founder decision: the round-2 database is a testing database; every new payment test is a fresh
// transfer). Deletes all customer journey and payment activity, children before parents (D1 enforces foreign keys). Kept: devices,
// pairing, nonces, merchant account links, campaigns, prices, affiliates, settings (except the per-customer keys below), dashboard
// logins and sessions, Telegram update ids and the append-only audit log, which records the reset itself.
export const TEST_RESET_AT = 'test_reset_at'; // device events whose SMS time is before this are refused (device/index.ts)
const WIPE = [
  'joins', 'invites', 'entitlements', 'commission_earnings', 'manual_verifications', 'allocations', 'credit_observations', 'sms_candidates',
  'merchant_transactions', 'incoming_credits', 'payment_claims', 'receipt_jobs', 'bot_conversations', 'bot_flows', 'bot_prompts',
  'support_compose', 'support_messages', 'support_tickets', 'attribution_corrections', 'enrollments', 'participants', 'influencer_reports',
  'outbox', 'rate_events',
] as const;
const USER_SETTINGS = `key LIKE 'demo_replay:%' OR key LIKE 'demo_choice:%' OR key LIKE 'intro_video:%' OR key LIKE 'enrollment_reselect:%'`;
// These three tables refuse DELETE by trigger (history guards). The reset drops each trigger, deletes and recreates it from its own
// stored definition inside the same atomic batch, so the guard is back in place before the batch commits (or nothing changes).
const GUARDS = ['commission_no_delete', 'manual_verifications_no_delete', 'corrections_no_delete'];

async function wipeCounts(env: Env) {
  // 034C: one count per statement in a batch. D1 refuses a compound SELECT of more than 5 terms (one 25-term UNION ALL failed live).
  const names = [...WIPE, 'customer_settings'];
  const stmts = WIPE.map((t) => env.DB.prepare(`SELECT count(*) n FROM ${t}`)).concat(env.DB.prepare(`SELECT count(*) n FROM settings WHERE ${USER_SETTINGS}`));
  const res = await env.DB.batch<{ n: number }>(stmts);
  return Object.fromEntries(res.map((r, i) => [names[i], r.results[0]?.n ?? 0])) as Record<string, number>;
}

async function wipeAll(env: Env, actor: string) {
  const db = env.DB;
  const guards = (await db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name IN (${GUARDS.map(() => '?').join(',')})`).bind(...GUARDS).all<{ name: string; sql: string }>()).results;
  if (guards.length !== GUARDS.length) throw new Error('unexpected schema: a delete guard trigger is missing');
  const before = await wipeCounts(env);
  const at = new Date(clock.now()).toISOString();
  await db.batch([
    ...guards.map((g) => db.prepare(`DROP TRIGGER ${g.name}`)),
    ...WIPE.map((t) => db.prepare(`DELETE FROM ${t}`)),
    db.prepare(`DELETE FROM settings WHERE ${USER_SETTINGS}`),
    ...guards.map((g) => db.prepare(g.sql)),
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(TEST_RESET_AT, at),
    auditStmt(db, actor, 'test_data_reset', null, { deleted: before, at }),
  ]);
  return { deleted: before, at };
}

export function mountTesting(app: Hono<{ Bindings: Env }>) {
  app.get('/dashboard/api/testing', requirePerm('test_reset'), async (c) => c.json({ ...(await testResetGates(c)), lastResetAt: await getSetting(c.env.DB, TEST_RESET_AT) }));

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

  app.post('/dashboard/api/testing/wipe/preview', requirePerm('test_reset'), async (c) => {
    const g = await guarded(c, z.object({}));
    if (g instanceof Response) return g;
    return c.json({ counts: await wipeCounts(c.env), lastResetAt: await getSetting(c.env.DB, TEST_RESET_AT) });
  });

  app.post('/dashboard/api/testing/wipe', requirePerm('test_reset'), async (c) => {
    const g = await guarded(c, z.object({ confirm: z.literal(true), phrase: z.literal('RESET') }));
    if (g instanceof Response) return g;
    return c.json(await wipeAll(c.env, g.actor));
  });
}

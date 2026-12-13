// Client dashboard authentication (WO-050). No public access and no URL secrecy: an authorized Telegram
// account (admin or configured viewer) asks the bot for a single-use 10-minute sign-in link; the link page
// POSTs the code (so link previews cannot consume it) and receives an 8-hour HttpOnly session cookie.
// Authorization is re-checked on every request, so removing an ID from configuration revokes access at once.
import type { Context, Hono, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { audit, clientOf, clock, config, nowIso, overLimit, rateEventStmt, sha256Hex, type Env } from '../core.ts';
import { unknownCommand, type BotReply } from '../telegram/customer.ts';

const LOGIN_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 8 * 3600_000;
// Per client per 15 minutes (SEC-03: a global limit let anyone lock every viewer out). Codes are 128-bit, single-use and
// expire in 10 minutes, so this only stops noisy probing and bounds audit rows per client.
const FAILED_LOGIN_LIMIT = 20;
export const SESSION_COOKIE = 'mc_dash';
type C = Context<{ Bindings: Env }>;

const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

export function canViewDashboard(env: Env, tgId: string) {
  const cfg = config(env);
  return cfg.admins.includes(tgId) || cfg.viewers.includes(tgId);
}

/** Creates a single-use sign-in code for an authorized account. Shared by the bot command and local tooling. */
export async function createLoginCode(db: D1Database, tgId: string) {
  const code = randomHex(16);
  await db.prepare('INSERT INTO dashboard_logins (code_hash, telegram_user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(code), tgId, nowIso(), new Date(clock.now() + LOGIN_TTL_MS).toISOString())
    .run();
  return code;
}

/** /dashboard bot command. Unauthorized senders get the generic unknown-command answer (no enumeration). */
export async function dashboardLoginCommand(env: Env, from: string): Promise<BotReply> {
  if (!canViewDashboard(env, from)) {
    await audit(env.DB, `tg:${from}`, 'dashboard_denied', null);
    return unknownCommand(env, { id: from, name: null }); // same answer as any unknown command: the route is not revealed
  }
  const base = env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
  if (!base) return 'Dashboard address is not configured (PUBLIC_BASE_URL).';
  const code = await createLoginCode(env.DB, from);
  await audit(env.DB, `tg:${from}`, 'dashboard_link_issued', null);
  return `Dashboard sign-in link (single use, expires in 10 minutes, do not forward):\n${base}/dashboard/login?code=${code}`;
}

const page = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>M_S Trading dashboard sign-in</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;color:#0f172a}button{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:0;background:#0f3d2e;color:#fff;cursor:pointer}</style></head><body>${body}</body></html>`;
export const AUTH_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function secureHeaders(c: Context) {
  c.header('content-security-policy', AUTH_CSP);
  c.header('referrer-policy', 'no-referrer');
  c.header('x-frame-options', 'DENY');
  c.header('cache-control', 'no-store');
}

/** Resolves the session cookie to an authorized Telegram ID, or null. */
export async function sessionViewer(c: C): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const s = await c.env.DB.prepare('SELECT telegram_user_id, expires_at FROM dashboard_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).first<{ telegram_user_id: string; expires_at: string }>();
  if (!s || Date.parse(s.expires_at) <= clock.now() || !canViewDashboard(c.env, s.telegram_user_id)) return null;
  return s.telegram_user_id;
}

/** Middleware: every dashboard page and API call is authorized server-side. */
export async function requireViewer(c: C, next: Next) {
  const viewer = await sessionViewer(c);
  if (!viewer) {
    secureHeaders(c);
    if (c.req.path.startsWith('/dashboard/api/')) return c.json({ error: 'unauthorized' }, 401);
    return c.html(page('<h1>Sign in required</h1><p>Send <b>/dashboard</b> to the M_S Trading bot from an authorized Telegram account to receive a sign-in link.</p>'), 401);
  }
  c.header('cache-control', 'no-store');
  await next();
}

export function mountDashboardAuth(app: Hono<{ Bindings: Env }>) {
  app.get('/dashboard/login', (c) => {
    secureHeaders(c);
    const code = c.req.query('code') ?? '';
    if (!/^[a-f0-9]{32}$/.test(code)) return c.html(page('<h1>Invalid sign-in link</h1><p>Request a new one with /dashboard in the bot.</p>'), 400);
    return c.html(page(`<h1>M_S Trading dashboard</h1><form method="post" action="/dashboard/login"><input type="hidden" name="code" value="${code}"><button type="submit">Sign in</button></form>`));
  });

  app.post('/dashboard/login', async (c) => {
    secureHeaders(c);
    const db = c.env.DB;
    const client = await clientOf(c.req.raw);
    if (await overLimit(db, 'dashboard_login', client, FAILED_LOGIN_LIMIT, 15 * 60_000)) return c.html(page('<h1>Too many attempts</h1><p>Try again in 15 minutes.</p>'), 429);
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const code = typeof form.code === 'string' && /^[a-f0-9]{32}$/.test(form.code) ? form.code : null;
    const hash = code ? await sha256Hex(code) : '';
    const used = await db.prepare('UPDATE dashboard_logins SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').bind(nowIso(), hash, nowIso()).run();
    const login = used.meta.changes === 1 ? await db.prepare('SELECT telegram_user_id FROM dashboard_logins WHERE code_hash = ?').bind(hash).first<{ telegram_user_id: string }>() : null;
    if (!login || !canViewDashboard(c.env, login.telegram_user_id)) {
      await db.batch([rateEventStmt(db, 'dashboard_login', client), db.prepare('INSERT INTO audit_log (at, actor, action, subject, detail) VALUES (?, ?, ?, NULL, NULL)').bind(nowIso(), 'dashboard', 'dashboard_login_failed')]);
      return c.html(page('<h1>Sign-in link expired or already used</h1><p>Request a new one with /dashboard in the bot.</p>'), 401);
    }
    const token = randomHex(32);
    await db.batch([
      db.prepare('INSERT INTO dashboard_sessions (token_hash, telegram_user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256Hex(token), login.telegram_user_id, nowIso(), new Date(clock.now() + SESSION_TTL_MS).toISOString()),
      db.prepare('DELETE FROM dashboard_sessions WHERE expires_at < ?').bind(nowIso()),
      db.prepare('DELETE FROM dashboard_logins WHERE expires_at < ?').bind(new Date(clock.now() - 86400_000).toISOString()),
    ]);
    await audit(db, `tg:${login.telegram_user_id}`, 'dashboard_login', null);
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/dashboard', maxAge: SESSION_TTL_MS / 1000 });
    return c.redirect('/dashboard', 303);
  });

  app.post('/dashboard/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token && /^[a-f0-9]{64}$/.test(token)) await c.env.DB.prepare('DELETE FROM dashboard_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
    deleteCookie(c, SESSION_COOKIE, { path: '/dashboard', secure: true });
    return c.redirect('/dashboard', 303);
  });
}

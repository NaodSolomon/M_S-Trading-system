// Client dashboard authentication (WO-050). No public access and no URL secrecy: an authorized Telegram
// account (admin or configured viewer) asks the bot for a single-use 10-minute sign-in link; the link page
// POSTs the code (so link previews cannot consume it) and receives an 8-hour HttpOnly session cookie.
// Authorization is re-checked on every request, so removing an ID from configuration revokes access at once.
import type { Context, Hono, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { audit, can, clientOf, clock, nowIso, overLimit, rateEventStmt, roleOf, sha256Hex, type DashboardPerm, type Env } from '../core.ts';
import { unknownCommand, type BotReply } from '../telegram/customer.ts';

const LOGIN_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 8 * 3600_000;
// Per client per 15 minutes (SEC-03: a global limit let anyone lock every viewer out). Codes are 128-bit, single-use and
// expire in 10 minutes, so this only stops noisy probing and bounds audit rows per client.
const FAILED_LOGIN_LIMIT = 20;
export const SESSION_COOKIE = 'mc_dash';
type C = Context<{ Bindings: Env }>;

const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Any dashboard role (owner, finance, support, viewer); what each role may open is checked per route (requirePerm). */
export function canViewDashboard(env: Env, tgId: string) {
  return roleOf(env, tgId) !== null;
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

// Sign-in pages (WO-102): one centred brand card per state. Static HTML; the only script is /dashboard/auth.js, which
// shows "Signing in…" while the form posts. Every state says what to do next. No state reveals whether an ID exists.
type AuthState = { title: string; text: string; tone: 'info' | 'warn' | 'error'; action?: string };
const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
const NEW_LINK = 'Send <b>/dashboard</b> to the M_S Trading bot from your authorized Telegram account to get a new sign-in link.';
export const AUTH_PAGE_CSS = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.25rem;background:#0b1220;background-image:radial-gradient(60rem 40rem at 50% -10%,#1b2a4a 0,#0b1220 60%);font:16px/1.5 "Segoe UI",system-ui,-apple-system,Roboto,sans-serif;color:#0f172a}
main{width:100%;max-width:25rem;background:#fff;border-radius:16px;padding:2rem 1.75rem 1.5rem;box-shadow:0 24px 60px rgba(0,0,0,.35)}
.logo{display:block;width:72px;height:72px;margin:0 auto .75rem}.brand{text-align:center;font-weight:700;letter-spacing:.02em;margin:0}.sub{text-align:center;color:#475569;font-size:.875rem;margin:.1rem 0 1.25rem}
.state{border-left:4px solid #1d4ed8;background:#f1f5f9;border-radius:8px;padding:.8rem 1rem;margin-bottom:1.25rem}.state.warn{border-color:#b45309;background:#fffbeb}.state.error{border-color:#b91c1c;background:#fef2f2}
h1{font-size:1.15rem;margin:0 0 .25rem}p{margin:0}.state p{color:#334155;font-size:.9375rem}
button{width:100%;font:inherit;font-weight:600;padding:.8rem 1rem;border-radius:10px;border:0;background:#0f2a4a;color:#fff;cursor:pointer;min-height:48px}button:hover{background:#163a63}button:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}button[disabled]{background:#64748b;cursor:progress}
.foot{margin-top:1.25rem;color:#64748b;font-size:.8125rem;text-align:center}code{font:.8125rem ui-monospace,Consolas,monospace;background:#e2e8f0;border-radius:4px;padding:.05rem .3rem}`;
const page = (env: Env, st: AuthState) => {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(st.title)} · M_S Trading analytics</title><link rel="icon" href="/favicon.png"><style>${AUTH_PAGE_CSS}</style></head>
<body><main><img class="logo" src="/brand/logo.png" alt="M_S Trading logo"><p class="brand">M_S Trading</p><p class="sub">Masterclass analytics · private</p>
<section class="state ${st.tone}" role="${st.tone === 'info' ? 'status' : 'alert'}"><h1>${esc(st.title)}</h1><p>${st.text}</p></section>${st.action ?? ''}
<p class="foot">Sign-in links work once and expire after 10 minutes. Do not forward them.</p></main></body></html>`;
};
const STATES = {
  ready: (code: string): AuthState => ({ title: 'Sign in to the dashboard', tone: 'info', text: 'Press the button to open your private analytics. This link works only once.', action: `<form method="post" action="/dashboard/login" id="signin"><input type="hidden" name="code" value="${code}"><button type="submit">Sign in</button></form><script src="/dashboard/auth.js"></script>` }),
  invalid: (): AuthState => ({ title: 'This sign-in link is not valid', tone: 'warn', text: `The link is incomplete or was changed. ${NEW_LINK}` }),
  expired: (): AuthState => ({ title: 'This sign-in link has expired', tone: 'warn', text: `Links are valid for 10 minutes. ${NEW_LINK}` }),
  used: (): AuthState => ({ title: 'This sign-in link was already used', tone: 'warn', text: `Each link signs in once. If that was not you, tell the administrator. ${NEW_LINK}` }),
  denied: (): AuthState => ({ title: 'Access not allowed', tone: 'error', text: 'This Telegram account is not allowed to view the dashboard. Ask the administrator to add it.' }),
  tooMany: (): AuthState => ({ title: 'Too many attempts', tone: 'error', text: 'Sign-in is paused for this connection. Wait 15 minutes, then use a new link.' }),
  unavailable: (): AuthState => ({ title: 'Temporarily unavailable', tone: 'error', text: `The dashboard could not complete sign-in. Nothing was changed. Wait a minute and use a new link. ${NEW_LINK}` }),
  required: (): AuthState => ({ title: 'Sign in required', tone: 'info', text: NEW_LINK }),
};
export const AUTH_JS = "document.getElementById('signin')?.addEventListener('submit',function(e){var b=e.target.querySelector('button');b.disabled=true;b.textContent='Signing in\u2026';});";
export const AUTH_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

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

/** 033J: when this session ends (fixed 8 h from sign-in; never extended), so the page can warn before it does. */
export async function sessionExpiresAt(c: C): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const s = await c.env.DB.prepare('SELECT expires_at FROM dashboard_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).first<{ expires_at: string }>();
  return s?.expires_at ?? null;
}

/** 034A: when this session was signed in (Testing tools need a recent sign-in). */
export async function sessionStartedAt(c: C): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const s = await c.env.DB.prepare('SELECT created_at FROM dashboard_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).first<{ created_at: string }>();
  return s?.created_at ?? null;
}

/** Middleware: every dashboard page and API call is authorized server-side. */
export async function requireViewer(c: C, next: Next) {
  const viewer = await sessionViewer(c);
  if (!viewer) {
    secureHeaders(c);
    if (c.req.path.startsWith('/dashboard/api/')) return c.json({ error: 'unauthorized' }, 401);
    return c.html(page(c.env, STATES.required()), 401);
  }
  c.header('cache-control', 'no-store');
  await next();
}

/** Middleware for API routes: a session whose role holds the permission (007C WO-223); enforced here, not in the page. */
export const requirePerm = (perm: DashboardPerm) => async (c: C, next: Next) => {
  const viewer = await sessionViewer(c);
  if (!viewer) return c.json({ error: 'unauthorized' }, 401);
  if (!can(c.env, viewer, perm)) {
    await audit(c.env.DB, `tg:${viewer}`, 'dashboard_forbidden', c.req.path.slice(0, 80));
    return c.json({ error: 'forbidden' }, 403);
  }
  c.header('cache-control', 'no-store');
  await next();
};

/** Redeems a single-use code. Failure pages say why (invalid, expired, used, denied) without revealing other accounts. */
async function signIn(c: C) {
  const db = c.env.DB;
  const client = await clientOf(c.req.raw);
  if (await overLimit(db, 'dashboard_login', client, FAILED_LOGIN_LIMIT, 15 * 60_000)) return c.html(page(c.env, STATES.tooMany()), 429);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const code = typeof form.code === 'string' && /^[a-f0-9]{32}$/.test(form.code) ? form.code : null;
  const hash = code ? await sha256Hex(code) : '';
  const used = await db.prepare('UPDATE dashboard_logins SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').bind(nowIso(), hash, nowIso()).run();
  const login = used.meta.changes === 1 ? await db.prepare('SELECT telegram_user_id FROM dashboard_logins WHERE code_hash = ?').bind(hash).first<{ telegram_user_id: string }>() : null;
  if (!login || !canViewDashboard(c.env, login.telegram_user_id)) {
    await db.batch([rateEventStmt(db, 'dashboard_login', client), db.prepare('INSERT INTO audit_log (at, actor, action, subject, detail) VALUES (?, ?, ?, NULL, NULL)').bind(nowIso(), 'dashboard', 'dashboard_login_failed')]);
    if (login) return c.html(page(c.env, STATES.denied()), 403);
    const row = code ? await db.prepare('SELECT used_at FROM dashboard_logins WHERE code_hash = ?').bind(hash).first<{ used_at: string | null }>() : null;
    return c.html(page(c.env, !row ? STATES.invalid() : row.used_at ? STATES.used() : STATES.expired()), 401);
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
}

export function mountDashboardAuth(app: Hono<{ Bindings: Env }>) {
  app.get('/dashboard/auth.js', (c) => c.body(AUTH_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }));

  app.get('/dashboard/login', (c) => {
    secureHeaders(c);
    const code = c.req.query('code') ?? '';
    if (!/^[a-f0-9]{32}$/.test(code)) return c.html(page(c.env, STATES.invalid()), 400);
    return c.html(page(c.env, STATES.ready(code))); // GET never consumes the code (link previews)
  });

  app.post('/dashboard/login', async (c) => {
    secureHeaders(c);
    try {
      return await signIn(c);
    } catch (err) {
      // A browser gets a page it can act on, not API JSON (MC-INTEGRATION-006A: a demo database without migration 0005).
      console.error('dashboard sign-in failed', err instanceof Error ? err.message : 'unknown');
      return c.html(page(c.env, STATES.unavailable()), 503);
    }
  });

  app.post('/dashboard/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token && /^[a-f0-9]{64}$/.test(token)) await c.env.DB.prepare('DELETE FROM dashboard_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
    deleteCookie(c, SESSION_COOKIE, { path: '/dashboard', secure: true });
    return c.redirect('/dashboard', 303);
  });
}

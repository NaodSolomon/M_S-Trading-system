// LOCAL ONLY. Prints a one-time dashboard sign-in link for a local wrangler dev instance, the same kind of
// code the bot's /dashboard command issues (single use, 10 minutes). Writes only to the LOCAL D1 file (--local).
// Usage:
//   npm run dashboard:login -- --user <telegram id>      normal Worker (8787, .wrangler/state, .dev.vars)
//   npm run dashboard:login:demo                          demo Worker (8789, .wrangler/state-demo2, user 9000001)
//   node scripts/dashboard-login.mjs --user <id> --persist <dir> --base http://127.0.0.1:<port> [--vars <file>]...
//   (--vars may be repeated, in the same order as the Worker's --env-file flags; later files win, as in wrangler)
// Before issuing a link it checks that the Worker answers, that the database has every migration (MC-INTEGRATION-006A:
// the demo database missing 0005 made sign-in fail with internal_error) and that the user may view the dashboard.
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadVars } from './telegram-lib.mjs';

const { values } = parseArgs({ options: { user: { type: 'string' }, persist: { type: 'string' }, base: { type: 'string' }, vars: { type: 'string', multiple: true }, demo: { type: 'boolean', default: false } } });
const workerDir = join(import.meta.dirname, '..', 'apps', 'worker');
const demo = values.demo;
const user = values.user ?? process.env.DASHBOARD_USER ?? (demo ? '9000001' : undefined);
const base = values.base ?? (demo ? 'http://127.0.0.1:8789' : 'http://127.0.0.1:8787');
const persist = values.persist ?? (demo ? '.wrangler/state-demo2' : undefined);
const varsFiles = values.vars ?? [join(workerDir, demo ? '.dev.vars.example' : '.dev.vars')];
const startCmd = demo ? 'npm run dev:demo' : 'npm run dev';
const migrateCmd = values.persist ? `npx wrangler d1 migrations apply DB --local --persist-to ${persist}  (in apps/worker)` : demo ? 'npm run db:migrate:demo' : 'npm run db:migrate:local';

const fail = (msg) => {
  console.error(msg);
  process.exit(2);
};
if (!/^\d{1,20}$/.test(user ?? '')) fail('Pass --user <numeric Telegram id of an admin or dashboard viewer of that instance>.');
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) fail('--base must be a local http://127.0.0.1:<port> instance.');

const wrangler = join(import.meta.dirname, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const d1 = (sql, json = false) =>
  execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', ...(persist ? ['--persist-to', persist] : []), '--command', sql, ...(json ? ['--json'] : [])], {
    cwd: workerDir,
    stdio: ['ignore', json ? 'pipe' : 'ignore', json ? 'ignore' : 'inherit'],
    encoding: 'utf8',
    env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
  });
const rows = (sql) => JSON.parse(d1(sql, true))[0]?.results ?? [];

// 1. The Worker must be running, or the link leads nowhere.
try {
  const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(String(r.status));
} catch {
  fail(`No Worker answers at ${base}. Start it first in another window: ${startCmd}`);
}

// 2. Every migration file must be applied to this database (sign-in reads a table from 0005).
const files = readdirSync(join(workerDir, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
let applied = [];
try {
  applied = rows('SELECT name FROM d1_migrations').map((r) => r.name);
} catch {
  applied = []; // no migrations table yet: everything is missing
}
const missing = files.filter((f) => !applied.includes(f));
if (missing.length) fail(`This database is missing migrations: ${missing.join(', ')}.\nApply them (additive), then run this again: ${migrateCmd}`);

// 3. The user must have a dashboard role on that instance (read from its vars files; values are never printed).
const present = varsFiles.filter((f) => existsSync(f));
if (present.length) {
  const v = loadVars(...present);
  const roleIds = (v.DASHBOARD_ROLES ?? '').split(',').map((e) => e.split(':')[0]?.trim()); // 007C WO-223
  const ids = [...`${v.ADMIN_TELEGRAM_IDS ?? ''},${v.DASHBOARD_VIEWER_IDS ?? ''}`.split(',').map((s) => s.trim()), ...roleIds];
  if (!ids.includes(user)) fail(`User ${user} is not in ADMIN_TELEGRAM_IDS, DASHBOARD_VIEWER_IDS or DASHBOARD_ROLES of ${present.map((f) => f.split(/[\\/]/).pop()).join(' + ')}; sign-in would be refused.`);
}

// 4. The demo should show data.
if (demo && Number(rows('SELECT count(*) n FROM enrollments')[0]?.n ?? 0) === 0) console.warn('Note: the demo database has no enrollments yet. Fill it with: npm run demo:data');

const code = randomBytes(16).toString('hex');
const now = Date.now();
d1(`INSERT INTO dashboard_logins (code_hash, telegram_user_id, created_at, expires_at) VALUES ('${createHash('sha256').update(code).digest('hex')}', '${user}', '${new Date(now).toISOString()}', '${new Date(now + 600_000).toISOString()}')`);
console.log(`${base}/dashboard/login?code=${code}`);
console.log('Single use, valid 10 minutes. Open it, then press "Sign in".');

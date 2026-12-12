// LOCAL ONLY. Prints a one-time dashboard sign-in link for a local wrangler dev instance, the same kind of
// code the bot's /dashboard command issues (single use, 10 minutes). Writes only to the LOCAL D1 file (--local).
// Usage: node scripts/dashboard-login.mjs [--user <telegram id>] [--persist .wrangler/state-demo2] [--base http://127.0.0.1:8789]
// The user must be in ADMIN_TELEGRAM_IDS or DASHBOARD_VIEWER_IDS of that instance, or sign-in is refused.
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { user: { type: 'string' }, persist: { type: 'string' }, base: { type: 'string', default: 'http://127.0.0.1:8787' } } });
const user = values.user ?? process.env.DASHBOARD_USER;
if (!/^\d{1,20}$/.test(user ?? '')) {
  console.error('Pass --user <numeric Telegram id of an admin or dashboard viewer of that instance>.');
  process.exit(2);
}
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(values.base)) {
  console.error('--base must be a local http://127.0.0.1:<port> instance.');
  process.exit(2);
}

const code = randomBytes(16).toString('hex');
const now = Date.now();
const sql = `INSERT INTO dashboard_logins (code_hash, telegram_user_id, created_at, expires_at) VALUES ('${createHash('sha256').update(code).digest('hex')}', '${user}', '${new Date(now).toISOString()}', '${new Date(now + 600_000).toISOString()}')`;
const workerDir = join(import.meta.dirname, '..', 'apps', 'worker');
const wrangler = join(import.meta.dirname, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', ...(values.persist ? ['--persist-to', values.persist] : []), '--command', sql], { cwd: workerDir, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } });
console.log(`${values.base}/dashboard/login?code=${code}`);
console.log('Single use, valid 10 minutes. Open it, then press "Sign in".');

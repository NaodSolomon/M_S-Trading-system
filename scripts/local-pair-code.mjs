// LOCAL ONLY. Prints a one-time receiver pairing code for a local wrangler dev instance in TELEGRAM_MODE=mock,
// where the admin's /paircode reply is not delivered anywhere. Same format and lifetime as /paircode (8 chars,
// single use, 15 minutes). Writes only to the LOCAL D1 file (--local) and audits the action.
// Usage: node scripts/local-pair-code.mjs [--persist .wrangler/state-demo2]
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { persist: { type: 'string' } } });
const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'.padEnd(32, '9'); // as core.ts randomCode
const code = Array.from(randomBytes(8), (b) => alphabet[b % 32]).join('');
const now = Date.now();
const sql = `INSERT INTO pairing_codes (code_hash, created_by, expires_at) VALUES ('${createHash('sha256').update(code).digest('hex')}', 'local-script', '${new Date(now + 15 * 60_000).toISOString()}');
INSERT INTO audit_log (at, actor, action, subject, detail) VALUES ('${new Date(now).toISOString()}', 'local-script', 'pairing_code_created', NULL, '{"via":"scripts/local-pair-code.mjs"}')`;
const wrangler = join(import.meta.dirname, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', ...(values.persist ? ['--persist-to', values.persist] : []), '--command', sql], {
  cwd: join(import.meta.dirname, '..', 'apps', 'worker'),
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
});
console.log(`Pairing code (single use, 15 min): ${code}`);

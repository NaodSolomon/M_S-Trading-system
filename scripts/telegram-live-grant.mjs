// Controlled live test helper: gives ONE authorized test user a SYNTHETIC paid enrollment + active entitlement
// in the separate live-test database (.wrangler/state-live) and queues their invite. Never touches the
// default local database, never records a payment credit, never runs against production.
// Usage: node scripts/telegram-live-grant.mjs <telegramUserId>
//   then trigger the outbox: curl "http://127.0.0.1:8788/__scheduled?cron=*/5+*+*+*+*"
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_VARS, loadVars } from './telegram-lib.mjs';

const workerDir = join(import.meta.dirname, '..', 'apps', 'worker');
const liveVars = join(workerDir, '.dev.vars.live');
const user = process.argv[2] ?? '';
if (!/^[1-9]\d{4,15}$/.test(user)) throw new Error('Usage: node scripts/telegram-live-grant.mjs <telegramUserId>');
if (!existsSync(liveVars)) throw new Error('apps/worker/.dev.vars.live is missing (copy .dev.vars.live.example)');
const vars = loadVars(DEV_VARS, liveVars);
const testers = (vars.TELEGRAM_TEST_USER_IDS ?? '').split(',').map((s) => s.trim());
if (!testers.includes(user)) throw new Error('That user is not listed in TELEGRAM_TEST_USER_IDS; refusing.');
if (!/^-100\d+$/.test(vars.MASTERCLASS_CHAT_ID ?? '')) throw new Error('MASTERCLASS_CHAT_ID must be the private TEST group id (-100...).');

const id = (p) => p + randomBytes(6).toString('hex');
const [p, e, t, o] = [id('p_live'), id('e_live'), id('t_live'), id('o_live')];
const now = new Date().toISOString();
// Values are generated or regex-validated above; no free text reaches the SQL.
const sql = `
INSERT INTO participants (id, telegram_user_id, display_name, created_at) VALUES ('${p}', '${user}', 'LIVE TEST (synthetic)', '${now}') ON CONFLICT (telegram_user_id) DO NOTHING;
INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, status, web_key_hash, created_at)
  SELECT '${e}', c.id, x.id, NULL, c.direct_price_minor, 'ETB', 'paid', '${randomBytes(32).toString('hex')}', '${now}'
  FROM campaigns c, participants x WHERE x.telegram_user_id = '${user}' ORDER BY c.opens_at LIMIT 1
  ON CONFLICT (campaign_id, participant_id) DO NOTHING;
INSERT OR IGNORE INTO entitlements (id, enrollment_id, participant_id, status, created_at)
  SELECT '${t}', n.id, n.participant_id, 'active', '${now}' FROM enrollments n JOIN participants x ON x.id = n.participant_id WHERE x.telegram_user_id = '${user}';
INSERT OR IGNORE INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at)
  SELECT '${o}', 'issue_invite', 'invite:' || t.id || ':live-grant', json_object('entitlementId', t.id), '${now}', '${now}'
  FROM entitlements t JOIN participants x ON x.id = t.participant_id WHERE x.telegram_user_id = '${user}' AND t.status = 'active';
INSERT INTO audit_log (at, actor, action, subject, detail) VALUES ('${now}', 'script:live-grant', 'live_test_entitlement_granted', '${user}', '{"synthetic":true}');`;
const wrangler = join(import.meta.dirname, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', '--persist-to', '.wrangler/state-live', '--command', sql], { cwd: workerDir, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } });
console.log(`Synthetic test entitlement ready for user …${user.slice(-3)} in the live-test database; invite queued.`);

// Local Telegram long-polling bridge (controlled live tests only; no tunnel, no deployment).
// Pulls updates with getUpdates and POSTs each one, unchanged, to the local Worker's /telegram/webhook with the
// normal secret header, so the Worker's own authentication, update_id dedupe and business logic all apply.
//
//   node scripts/telegram-bridge.mjs            start (foreground; Ctrl+C or --stop to end)
//   node scripts/telegram-bridge.mjs --stop     ask a running bridge to stop gracefully
//
// Config: apps/worker/.dev.vars (token, webhook secret) + apps/worker/.dev.vars.live (test allowlist, chat).
// Only updates from TELEGRAM_TEST_USER_IDS are forwarded; everything else is confirmed and dropped unread.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { botApi, botToken, DEV_VARS, loadVars, redact } from './telegram-lib.mjs';

// Test seams: BRIDGE_STATE_DIR and TELEGRAM_VARS_FILES (comma-separated) replace the defaults below.
const STATE = process.env.BRIDGE_STATE_DIR ?? fileURLToPath(new URL('../apps/worker/.wrangler/telegram-bridge/', import.meta.url));
const LOCK = join(STATE, 'bridge.lock');
const STOP = join(STATE, 'bridge.stop');
const OFFSET = join(STATE, 'offset');
const LIVE_VARS = fileURLToPath(new URL('../apps/worker/.dev.vars.live', import.meta.url));
const MAX_FORWARD_TRIES = 3; // per update, then the batch is retried on the next poll (not confirmed)
const MAX_CONSECUTIVE_FAILURES = Number(process.env.BRIDGE_MAX_FAILURES) || 10; // failed polls in a row -> the bridge exits
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString().slice(11, 19);
const log = (msg) => console.log(`${now()} ${msg}`);
const maskUser = (id) => (id ? `user…${String(id).slice(-3)}` : 'unknown');


export function isAllowed(update, allowUsers, chatId) {
  const from = update.message?.from?.id ?? update.callback_query?.from?.id ?? update.chat_join_request?.from?.id;
  if (!allowUsers.has(String(from))) return false;
  if (update.chat_join_request) return String(update.chat_join_request.chat.id) === chatId;
  if (update.message) return update.message.chat.type === 'private';
  return !!update.callback_query;
}

export function describe(update) {
  if (update.message) return `message ${/^\/\w+/.exec(update.message.text ?? '')?.[0] ?? '(non-command)'} from ${maskUser(update.message.from?.id)}`;
  if (update.callback_query) return `callback from ${maskUser(update.callback_query.from?.id)}`;
  if (update.chat_join_request) return `join request from ${maskUser(update.chat_join_request.from?.id)}`;
  return 'other update';
}

async function main() {
  const files = process.env.TELEGRAM_VARS_FILES?.split(',') ?? [DEV_VARS, ...(existsSync(LIVE_VARS) ? [LIVE_VARS] : [])];
  const vars = loadVars(...files);
  const token = botToken(vars);
  const secret = vars.TELEGRAM_WEBHOOK_SECRET ?? '';
  const secrets = [token, secret];
  const worker = new URL(process.env.BRIDGE_WORKER_URL ?? vars.BRIDGE_WORKER_URL ?? 'http://127.0.0.1:8788');
  const apiBase = process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org';
  const allowUsers = new Set((vars.TELEGRAM_TEST_USER_IDS ?? '').split(',').map((s) => s.trim()).filter((s) => /^[1-9]\d*$/.test(s)));
  const chatId = vars.MASTERCLASS_CHAT_ID ?? '';

  if (!['127.0.0.1', 'localhost', '[::1]'].includes(worker.hostname)) throw new Error('BRIDGE_WORKER_URL must be a loopback address (no public exposure)');
  if (secret.length < 16) throw new Error('TELEGRAM_WEBHOOK_SECRET must be set (16+ characters) in apps/worker/.dev.vars');
  if (!allowUsers.size) throw new Error('No authorized test users: set TELEGRAM_TEST_USER_IDS in apps/worker/.dev.vars.live');

  // One instance: exclusive lock file (stale locks from a dead process are taken over).
  if (existsSync(LOCK)) {
    const pid = Number(readFileSync(LOCK, 'utf8'));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      /* not running */
    }
    if (alive) throw new Error(`Another bridge is running (pid ${pid}). Stop it first with --stop.`);
    rmSync(LOCK);
  }
  // No live bridge: any stop file is stale. Clear it before taking the lock, so a --stop issued once the lock
  // exists is never wiped (MC-TEST-001); a refused second instance (above) leaves a real stop request alone.
  rmSync(STOP, { force: true });
  writeFileSync(LOCK, String(process.pid), { flag: 'wx' });

  const ctl = { stopping: false, abort: new AbortController() };
  const stop = () => {
    if (!ctl.stopping) log('stopping…');
    ctl.stopping = true;
    ctl.abort.abort();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const watcher = setInterval(() => existsSync(STOP) && stop(), 1000);

  try {
    const wh = await botApi(token, 'getWebhookInfo', {}, { base: apiBase });
    if (wh.url) throw new Error('A webhook is set for this bot, so polling is blocked. Not deleting it: ask the owner (see runbook).');
    const me = await botApi(token, 'getMe', {}, { base: apiBase });
    let offset = existsSync(OFFSET) ? Number(readFileSync(OFFSET, 'utf8')) || 0 : 0;
    log(`bridge up: @${me.username} -> ${worker.origin}/telegram/webhook; ${allowUsers.size} test user(s); offset ${offset}`);

    let failures = 0;
    while (!ctl.stopping) {
      let updates;
      try {
        ctl.abort = new AbortController();
        updates = await botApi(token, 'getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query', 'chat_join_request'] }, { base: apiBase, signal: ctl.abort.signal });
      } catch (e) {
        if (ctl.stopping) break;
        if (e.code === 409) throw new Error('Telegram reports another getUpdates consumer or a webhook (409). Only one bridge may run.', { cause: e });
        failures++;
        if (failures >= MAX_CONSECUTIVE_FAILURES) throw new Error(`getUpdates failed ${failures} times in a row: ${redact(e.message, secrets)}`, { cause: e });
        const wait = Math.min(2 ** failures, 60) * 1000 + (e.retryAfter ?? 0) * 1000;
        log(`getUpdates failed (${failures}/${MAX_CONSECUTIVE_FAILURES}): ${redact(e.cause?.code ?? e.message, secrets)}; retry in ${wait / 1000}s`);
        await sleep(wait);
        continue;
      }
      let batchOk = true;
      for (const u of updates) {
        if (!isAllowed(u, allowUsers, chatId)) {
          log(`update ${u.update_id} ${describe(u)}: not an authorized test user/chat, dropped`);
        } else {
          let ok = false;
          for (let attempt = 1; attempt <= MAX_FORWARD_TRIES && !ok; attempt++) {
            try {
              const res = await fetch(`${worker.origin}/telegram/webhook`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
                body: JSON.stringify(u),
              });
              if (res.status === 403) throw Object.assign(new Error('Worker rejected the webhook secret (403): check the Worker uses the same .dev.vars'), { fatal: true });
              ok = res.ok;
              log(`update ${u.update_id} ${describe(u)} -> ${res.status}${(await res.text()).includes('duplicate') ? ' (duplicate)' : ''}`);
            } catch (e) {
              if (e.fatal) throw e;
              log(`update ${u.update_id} forward failed (${attempt}/${MAX_FORWARD_TRIES}): ${redact(e.cause?.code ?? e.message, secrets)}`);
            }
            if (!ok && attempt < MAX_FORWARD_TRIES) await sleep(1000 * 2 ** attempt);
          }
          if (!ok) {
            batchOk = false;
            failures++;
            if (failures >= MAX_CONSECUTIVE_FAILURES) throw new Error('Worker unreachable; stopping. Updates not confirmed are re-delivered on next start.');
            break; // not confirmed: Telegram re-delivers from this update; the Worker dedupes by update_id
          }
        }
        offset = u.update_id + 1;
        writeFileSync(OFFSET, String(offset));
      }
      if (batchOk) failures = 0; // only a fully delivered batch resets the bound
    }
    log('bridge stopped cleanly');
  } finally {
    clearInterval(watcher);
    rmSync(LOCK, { force: true });
    rmSync(STOP, { force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(STATE, { recursive: true });
  if (process.argv.includes('--stop')) {
    if (existsSync(LOCK)) writeFileSync(STOP, String(Date.now()));
    console.log(existsSync(LOCK) ? 'Stop requested; the bridge exits within a few seconds.' : 'No bridge is running.');
    process.exit(0);
  }
  main().catch((e) => {
    console.error(`${now()} bridge error: ${redact(e.message)}`);
    process.exit(1);
  });
}

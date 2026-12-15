// Shared helpers for the local Telegram scripts. Secrets are read from apps/worker/.dev.vars and never
// printed, logged or passed as process arguments. Every printed error goes through redact().
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEV_VARS = fileURLToPath(new URL('../apps/worker/.dev.vars', import.meta.url));

/** Parses KEY=VALUE lines (later files override earlier ones). */
export function loadVars(...files) {
  const vars = {};
  for (const f of files) {
    for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i > 0 && !line.trimStart().startsWith('#')) vars[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return vars;
}

export function botToken(vars) {
  const t = vars.TELEGRAM_BOT_TOKEN ?? '';
  if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(t)) throw new Error('TELEGRAM_BOT_TOKEN in apps/worker/.dev.vars is missing or not a real token');
  return t;
}

/** Removes bot tokens, webhook secrets and URLs from any text before it is printed. */
export function redact(text, secrets = []) {
  let s = String(text);
  for (const v of secrets) if (v) s = s.split(v).join('[redacted]');
  return s.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[redacted]').replace(/https?:\/\/\S+/g, '[url]');
}

/** Bot API call. `base` is overridable for offline tests (TELEGRAM_API_BASE). */
export async function botApi(token, method, params = {}, { base = 'https://api.telegram.org', signal } = {}) {
  const res = await fetch(`${base}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
    signal,
  });
  const json = await res.json();
  if (!json.ok) {
    const err = new Error(`${method} failed: ${json.error_code ?? res.status} ${json.description ?? ''}`);
    err.code = json.error_code ?? res.status;
    err.retryAfter = json.parameters?.retry_after;
    throw err;
  }
  return json.result;
}

/**
 * Read-only findings for the private masterclass group: [ok, text] pairs from getChat, getChatMember (the bot itself) and
 * getWebhookInfo results. Pure (no network); prints nothing secret.
 */
export function groupFindings(groupId, chat, member, webhook) {
  const out = [];
  const add = (ok, text) => out.push([ok, text]);
  add(/^-100\d{5,}$/.test(String(groupId)), 'group id has the supergroup form (-100…)');
  add(chat?.type === 'supergroup', `chat type is supergroup (found: ${chat?.type ?? 'unknown'})`);
  add(!chat?.username, 'group is private (no public @username)');
  add(member?.status === 'administrator', `bot is an administrator (found: ${member?.status ?? 'unknown'})`);
  add(member?.can_invite_users === true, 'bot may invite users via link (needed to create the one-person links and approve join requests)');
  const updates = webhook?.allowed_updates ?? [];
  add(!!webhook?.url, 'webhook is set');
  add(updates.length === 0 || updates.includes('chat_join_request'), updates.length ? 'webhook subscribes to chat_join_request' : 'webhook has no update filter (all update types, including chat_join_request, are delivered)');
  return out;
}

// Read-only bot identity check: getMe + getWebhookInfo. Prints no token and no webhook URL.
// Usage: node scripts/telegram-check.mjs            (network: getMe + getWebhookInfo)
//        node scripts/telegram-check.mjs --config   (offline: validates mock + live-test config, sends nothing)
//        node scripts/telegram-check.mjs --group -100123456789   (read-only: group type, the bot's own rights, webhook subscription; changes nothing)
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { botApi, botToken, DEV_VARS, groupFindings, loadVars, redact } from './telegram-lib.mjs';

if (process.argv.includes('--config')) {
  // Prints only check names and counts: never a token, secret or id.
  const LIVE = DEV_VARS + '.live';
  const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const ids = (v) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const pos = (v) => ids(v).length > 0 && ids(v).every((x) => /^[1-9]\d{0,19}$/.test(x));
  const base = existsSync(DEV_VARS) ? loadVars(DEV_VARS) : {};
  const live = existsSync(LIVE) ? loadVars(DEV_VARS, LIVE) : {};
  let bad = 0;
  const ok = (name, pass, hint = '') => { console.log(`${pass ? 'OK     ' : 'MISSING'}  ${name}${pass || !hint ? '' : '  -> ' + hint}`); if (!pass) bad++; };
  ok('apps/worker/.dev.vars exists', existsSync(DEV_VARS), 'copy .dev.vars.example');
  ok('apps/worker/.dev.vars.live exists', existsSync(LIVE), 'copy .dev.vars.live.example');
  for (const f of ['apps/worker/.dev.vars', 'apps/worker/.dev.vars.live']) ok(`${f} git-ignored and untracked`, git('check-ignore', f) === f && git('ls-files', f) === '');
  ok('bot token present (format only)', /^\d+:[A-Za-z0-9_-]{30,}$/.test(base.TELEGRAM_BOT_TOKEN ?? ''), 'TELEGRAM_BOT_TOKEN in .dev.vars');
  ok('webhook secret is not the example placeholder', !!base.TELEGRAM_WEBHOOK_SECRET && !/^local-/.test(base.TELEGRAM_WEBHOOK_SECRET) && base.TELEGRAM_WEBHOOK_SECRET.length >= 16, 'random value of 16+ chars in .dev.vars');
  ok('mock instance (8787) stays TELEGRAM_MODE=mock', (base.TELEGRAM_MODE ?? 'mock') === 'mock');
  ok('live-test instance sets TELEGRAM_MODE=live', live.TELEGRAM_MODE === 'live');
  ok('live-test group id looks like a supergroup (-100...)', /^-100\d+$/.test(live.MASTERCLASS_CHAT_ID ?? ''), 'MASTERCLASS_CHAT_ID in .dev.vars.live');
  ok('live-test admin ids are user ids (positive)', pos(live.ADMIN_TELEGRAM_IDS), 'ADMIN_TELEGRAM_IDS in .dev.vars.live');
  ok('live-test user allowlist set', pos(live.TELEGRAM_TEST_USER_IDS), 'TELEGRAM_TEST_USER_IDS in .dev.vars.live');
  ok('every admin is on the test-user allowlist', ids(live.ADMIN_TELEGRAM_IDS).every((a) => ids(live.TELEGRAM_TEST_USER_IDS).includes(a)));
  ok('second test participant configured', ids(live.TELEGRAM_TEST_USER_IDS).filter((u) => !ids(live.ADMIN_TELEGRAM_IDS).includes(u)).length >= 1, 'add a non-admin test account id to TELEGRAM_TEST_USER_IDS');
  ok('live-test payment collection off', live.PAYMENT_FLOW_ENABLED !== 'true');
  ok('live-test auto-match off', live.AUTO_MATCH_CBE_ENABLED !== 'true' && live.AUTO_MATCH_TELEBIRR_ENABLED !== 'true');
  ok('live-test email delivery not live', !live.EMAIL_MODE || ['mock', 'disabled'].includes(live.EMAIL_MODE));
  console.log(bad ? `\n${bad} item(s) need attention before live testing.` : '\nLive-test configuration complete.');
  process.exit(bad ? 1 : 0);
}

let token = '';
try {
  token = botToken(loadVars(DEV_VARS));
  const me = await botApi(token, 'getMe');
  console.log('API connectivity: OK');
  console.log(`Bot ID: ${me.id}`);
  console.log(`Bot display name: ${me.first_name}`);
  console.log(`Bot username: @${me.username}`);
  console.log(`Can join groups: ${me.can_join_groups}; reads all group messages: ${me.can_read_all_group_messages}`);
  const wh = await botApi(token, 'getWebhookInfo');
  console.log(`Webhook set: ${wh.url ? 'YES (URL hidden)' : 'no'}`);
  console.log(`Pending updates: ${wh.pending_update_count}`);
  if (wh.last_error_date) console.log(`Webhook last error at: ${new Date(wh.last_error_date * 1000).toISOString()}`);
  const gi = process.argv.indexOf('--group');
  if (gi > 0) {
    const groupId = process.argv[gi + 1] ?? '';
    console.log(`\nGroup check (${groupId.replace(/\d(?=\d{4})/g, '*')}):`);
    let chat, member;
    try {
      chat = await botApi(token, 'getChat', { chat_id: groupId });
      member = await botApi(token, 'getChatMember', { chat_id: groupId, user_id: me.id });
    } catch (e) {
      console.log(`  FAIL  Telegram would not show the group to the bot (${redact(e.message, [token])}): is the bot a member, and is the id right?`);
    }
    for (const [ok, text] of groupFindings(groupId, chat, member, wh)) console.log(`  ${ok ? 'OK  ' : 'FAIL'}  ${text}`);
  }
  if (process.argv.includes('--recent') && !wh.url) {
    // Setup aid: who has messaged the bot / which groups it was added to. No offset is sent, so nothing is
    // confirmed or consumed; message text is never printed. Fails with 409 while the bridge runs.
    const seen = new Map();
    for (const u of await botApi(token, 'getUpdates', { timeout: 0 })) {
      const m = u.message ?? u.my_chat_member ?? u.chat_join_request ?? u.callback_query?.message;
      const from = u.message?.from ?? u.my_chat_member?.from ?? u.chat_join_request?.from ?? u.callback_query?.from;
      const chat = m?.chat;
      if (from) seen.set(`user ${from.id}`, `user id ${from.id} (${from.first_name ?? ''}${from.username ? ` @${from.username}` : ''})`);
      if (chat && chat.type !== 'private') seen.set(`chat ${chat.id}`, `${chat.type} id ${chat.id} "${chat.title ?? ''}"`);
    }
    console.log(seen.size ? `Recent senders/chats:\n  ${[...seen.values()].join('\n  ')}` : 'No pending updates. Message the bot (or add it to the test group) and run again.');
  }
} catch (e) {
  console.error('API connectivity: FAILED:', redact(e.cause?.code ?? e.message, [token]));
  process.exit(1);
}

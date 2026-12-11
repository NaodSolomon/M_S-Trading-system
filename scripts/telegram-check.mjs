// Read-only bot identity check: getMe + getWebhookInfo. Prints no token and no webhook URL.
// Usage: node scripts/telegram-check.mjs
import { botApi, botToken, DEV_VARS, loadVars, redact } from './telegram-lib.mjs';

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

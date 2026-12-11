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
} catch (e) {
  console.error('API connectivity: FAILED:', redact(e.cause?.code ?? e.message, [token]));
  process.exit(1);
}

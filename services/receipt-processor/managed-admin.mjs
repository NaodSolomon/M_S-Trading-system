// Operator commands for the managed-OCR state file (007E WO-007E-04/05/06). Never needs or prints the API key.
//   node services/receipt-processor/managed-admin.mjs <status|disable|enable|sms-disable|sms-enable|purge-cache|prune|reinit> [--dir <state dir>] [--environment local|staging|production]
// Defaults: MANAGED_OCR_STATE_DIR and MANAGED_OCR_ENVIRONMENT from the environment (as the processor uses them).
//   disable      the processor stops calling Mistral at its next job (legacy mode: local OCR reads; Mistral-led mode: the customer
//                is asked for the reference); no restart needed
//   sms-disable  021: stops Mistral merchant-SMS extraction at the next SMS (the SMS waits/retries, then stays in review); sms-enable clears it
//   enable       clears that switch (budget limits, privacy settings and MANAGED_OCR still apply)
//   purge-cache  deletes every cached extraction of this environment; prune: expired cache rows and usage older than 400 days
//   reinit --confirm-state-loss   007F: after a CONFIRMED loss of the usage ledger (check the Mistral console first), lets
//                the next start create a new, empty ledger; today's and this month's earlier usage is then not counted
import { ADMIN_FLAG, budgetSettings } from './mistral.mjs';
import { acknowledgeStateLoss, openState } from './state.mjs';
import { SMS_ADMIN_FLAG, smsBudgetSettings } from './sms-extraction.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const cmd = argv[0];
const where = { dir: arg('--dir', process.env.MANAGED_OCR_STATE_DIR), environment: arg('--environment', process.env.MANAGED_OCR_ENVIRONMENT ?? '') };
if (cmd === 'reinit') {
  try {
    if (!argv.includes('--confirm-state-loss')) throw new Error('reinit needs --confirm-state-loss (see docs/runbooks/mistral-ocr-acceptance.md)');
    acknowledgeStateLoss(where);
  } catch (e) {
    console.error(`managed-admin: ${e.message}`);
    process.exit(1);
  }
  console.log('ledger loss acknowledged: the next processor start creates a new, empty usage ledger');
  process.exit(0);
}
let store;
try {
  store = openState(where);
} catch (e) {
  console.error(`managed-admin: ${e.code ? `${e.code}: ` : ''}${e.message}`); // a lost or corrupt ledger, or a bad setting
  process.exit(1);
}
const ttlMs = (Number(process.env.MANAGED_OCR_CACHE_HOURS ?? 24) || 0) * 3_600_000;
const cache = store.cache({ ttlMs });
try {
  if (cmd === 'disable') store.setFlag(ADMIN_FLAG, '1');
  else if (cmd === 'enable') store.setFlag(ADMIN_FLAG, null);
  else if (cmd === 'sms-disable') store.setFlag(SMS_ADMIN_FLAG, '1');
  else if (cmd === 'sms-enable') store.setFlag(SMS_ADMIN_FLAG, null);
  else if (cmd === 'purge-cache') console.log(`cache entries deleted: ${cache.purge()}`);
  else if (cmd === 'prune') console.log(`expired cache entries deleted: ${cache.prune()}; usage rows deleted: ${store.pruneUsage()}`);
  else if (cmd !== 'status') throw new Error('usage: managed-admin.mjs <status|disable|enable|sms-disable|sms-enable|purge-cache|prune|reinit> [--dir <state dir>] [--environment <env>]');
  const usage = store.budget(budgetSettings(process.env)).snapshot();
  const smsUsage = store.budget({ ...smsBudgetSettings(process.env), scope: 'sms' }).snapshot();
  console.log(JSON.stringify({ environment: store.environment, adminDisabled: store.flag(ADMIN_FLAG) === '1', usage, cache: cache.stats(), merchantSms: { adminDisabled: store.flag(SMS_ADMIN_FLAG) === '1', usage: smsUsage } }, null, 2));
} finally {
  store.close();
}

// Telegram command menu for authorized administrators (MC-HOTFIX-003). Visibility is never authorization: the Worker
// checks ADMIN_TELEGRAM_IDS (numeric Telegram user ids) on every command, whatever a client shows. scripts/telegram-commands.json
// mirrors this list for the owner-operated script; tests/unit/admin-menu.test.ts fails if they drift.
import { getSetting, nowIso, setSetting, clock, type Env } from '../core.ts';
import { telegram } from '../telegram/client.ts';

export interface MenuCommand {
  command: string;
  description: string;
}

/** The three public commands, shown to administrators too. */
export const CUSTOMER_MENU: MenuCommand[] = [
  { command: 'start', description: 'Start or continue your enrollment' },
  { command: 'status', description: 'Check your enrollment and payment status' },
  { command: 'help', description: 'Access the main menu and assistance' },
];

/** Every implemented administrator command (admin/index.ts, /dashboard, /videoid, /video) except internal ones. */
export const ADMIN_ONLY_MENU: MenuCommand[] = [
  { command: 'dashboard', description: 'Open administration dashboard' },
  { command: 'stats', description: 'View enrollment statistics' },
  { command: 'health', description: 'View system status' },
  { command: 'affiliate_links', description: 'View affiliate links' },
  { command: 'pending', description: 'View open payment claims' },
  { command: 'claim', description: 'View a payment claim' },
  { command: 'credits', description: 'View credits without a reference' },
  { command: 'approve', description: 'Emergency override only: approve with a recorded credit' },
  { command: 'approve_statement', description: 'Emergency override only: approve from the statement' },
  { command: 'sms_candidates', description: 'View captured merchant SMS' },
  { command: 'sms_accept', description: 'Emergency override only: record a reviewed SMS' },
  { command: 'sms_reject', description: 'Reject a captured merchant SMS' },
  { command: 'associate', description: 'Link the merchant phone to its account (one time)' },
  { command: 'diagnose', description: 'See where payment verification stops' },
  { command: 'link_credit', description: 'Emergency override only: link a credit to a claim' },
  { command: 'reject', description: 'Reject a payment claim' },
  { command: 'refund', description: 'Record an enrollment refund' },
  { command: 'revoke_access', description: 'Revoke masterclass access' },
  { command: 'participant', description: 'Look up a participant' },
  { command: 'enrollment', description: 'Look up an enrollment' },
  { command: 'correct_source', description: 'Correct an acquisition source' },
  { command: 'pause', description: 'Pause enrollment' },
  { command: 'resume', description: 'Resume enrollment' },
  { command: 'automatch', description: 'Turn automatic matching on or off' },
  { command: 'paircode', description: 'Generate device pairing code' },
  { command: 'devices', description: 'View connected devices' },
  { command: 'revoke_device', description: 'Disconnect a device' },
  { command: 'report', description: 'Preview the daily report' },
  { command: 'resend_report', description: 'Resend a daily report' },
  { command: 'retry', description: 'Retry a failed message' },
  { command: 'export', description: 'Export enrollment data' },
  { command: 'videoid', description: 'Retrieve a video identifier' },
  { command: 'video', description: 'Send the masterclass video' },
];

export const ADMIN_MENU: MenuCommand[] = [...CUSTOMER_MENU, ...ADMIN_ONLY_MENU];

/** Changes whenever the menu does, so a deploy with a new menu re-syncs each administrator once. */
export const MENU_VERSION = (() => {
  let h = 5381;
  for (const ch of JSON.stringify(ADMIN_MENU)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(16);
})();

const RETRY_AFTER_MS = 10 * 60_000;

/**
 * Registers the administrator menu in this administrator's private chat (BotCommandScopeChat), once per menu version.
 * setMyCommands is not sent per message: the result is remembered in `settings`. A failure is remembered too and retried
 * after ten minutes, never blocks the command being handled, and never grants anything. Language-specific lists in the same
 * chat scope are deleted, because Telegram prefers them over the list set here.
 */
export async function syncAdminMenu(env: Env, adminId: string): Promise<'unchanged' | 'synced' | 'failed' | 'waiting'> {
  try {
    if ((await getSetting(env.DB, `admin_menu:${adminId}`)) === MENU_VERSION) return 'unchanged';
    const retry = await getSetting(env.DB, `admin_menu_retry:${adminId}`);
    if (retry && Date.parse(retry) > clock.now()) return 'waiting';
    const scope = { type: 'chat', chat_id: Number(adminId) };
    const call = telegram(env);
    await call('setMyCommands', { scope, commands: ADMIN_MENU });
    for (const language_code of ['en', 'am']) await call('deleteMyCommands', { scope, language_code });
    await setSetting(env.DB, `admin_menu:${adminId}`, MENU_VERSION);
    return 'synced';
  } catch {
    try {
      await setSetting(env.DB, `admin_menu_retry:${adminId}`, new Date(Date.parse(nowIso()) + RETRY_AFTER_MS).toISOString());
    } catch {
      // the menu is cosmetic: nothing may depend on remembering the failure
    }
    return 'failed';
  }
}

// MC-HOTFIX-003: administrator command menu (setMyCommands with BotCommandScopeChat), professional /stats, /health and
// /affiliate_links, /videoid and the video. Mock transport only: nothing reaches the Telegram API.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { commands } from '../../apps/worker/src/admin/index.ts';
import { ADMIN_MENU, ADMIN_ONLY_MENU, CUSTOMER_MENU, MENU_VERSION } from '../../apps/worker/src/admin/menu.ts';
import { TelegramApiError } from '../../apps/worker/src/telegram/client.ts';
import { customerCommands } from '../../apps/worker/src/telegram/customer.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, command, lastButtons, lastReply, makeEnv, mockTelegram, startIn, T0, tap, webhook } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const ADMIN2 = '9000002';
const U = '7900000090';
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const calls = (method: string) => mockTelegram.calls.filter((c) => c.method === method);
beforeEach(() => ({ env, db } = makeEnv({ TELEGRAM_BOT_USERNAME: '@mstrading1bot', INFLUENCER_1_NAME: 'Kmoney' })));

describe('administrator command menu', () => {
  it('is complete: every implemented administrator command is listed once, with a handler; nothing invented, no internals', () => {
    const names = ADMIN_MENU.map((c) => c.command);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeLessThanOrEqual(100);
    for (const k of Object.keys(commands)) if (k !== 'help') expect(names, `/${k} missing from the menu`).toContain(k);
    for (const c of ADMIN_ONLY_MENU) {
      expect(Object.hasOwn(commands, c.command) || ['dashboard', 'videoid', 'video'].includes(c.command), `/${c.command} has no handler`).toBe(true);
    }
    for (const c of ADMIN_MENU) {
      expect(c.command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(c.description.length).toBeGreaterThan(3);
      expect(c.description.length).toBeLessThanOrEqual(256);
      expect(c.description).not.toMatch(/WO-|D\d\d|synthetic|policy|internal|mock|test data/i);
    }
    expect(CUSTOMER_MENU.map((c) => c.command)).toEqual(['start', 'status', 'help']);
  });

  it('the first administrator message registers the menu in that administrator\'s private chat only, then never again', async () => {
    await command(env, ADMIN, '/health');
    const sets = calls('setMyCommands');
    expect(sets).toHaveLength(1);
    expect(sets[0]!.params).toEqual({ scope: { type: 'chat', chat_id: Number(ADMIN) }, commands: ADMIN_MENU });
    // language-specific lists in the same chat scope would override it: they are removed
    expect(calls('deleteMyCommands').map((c) => c.params)).toEqual([
      { scope: { type: 'chat', chat_id: Number(ADMIN) }, language_code: 'en' },
      { scope: { type: 'chat', chat_id: Number(ADMIN) }, language_code: 'am' },
    ]);
    expect(q('SELECT value FROM settings WHERE key = ?', `admin_menu:${ADMIN}`)).toEqual({ value: MENU_VERSION });
    mockTelegram.calls.length = 0;
    for (const c of ['/stats', '/health', '/help']) await command(env, ADMIN, c);
    expect(calls('setMyCommands')).toHaveLength(0); // not on every message
    expect(calls('deleteMyCommands')).toHaveLength(0);
  });

  it('customers never trigger it; the worker never touches the global (default) scope; no administrator command is offered to customers', async () => {
    await startIn(env, U, 'en');
    await command(env, U, '/help');
    expect(calls('setMyCommands')).toHaveLength(0);
    await command(env, ADMIN, '/health');
    for (const c of [...calls('setMyCommands'), ...calls('deleteMyCommands')]) expect((c.params.scope as { type: string }).type).toBe('chat');
    for (const c of ADMIN_ONLY_MENU) expect(Object.hasOwn(customerCommands, c.command) && c.command !== 'video').toBe(false);
  });

  it('a newly authorized administrator is registered at their first message; a revoked one is refused at once', async () => {
    await command(env, ADMIN, '/health');
    env.ADMIN_TELEGRAM_IDS = `${ADMIN},${ADMIN2}`;
    mockTelegram.calls.length = 0;
    await command(env, ADMIN2, '/stats');
    expect(calls('setMyCommands').map((c) => (c.params.scope as { chat_id: number }).chat_id)).toEqual([Number(ADMIN2)]);
    expect(lastReply(ADMIN2)).toMatch(/Enrollment Statistics/);
    // Revoked: the very next command is refused, whatever menu the client still shows.
    env.ADMIN_TELEGRAM_IDS = ADMIN;
    mockTelegram.calls.length = 0;
    await command(env, ADMIN2, '/stats');
    expect(lastReply(ADMIN2)).toBe(t('en', 'not_understood'));
    expect(q(`SELECT action FROM audit_log WHERE actor = ? ORDER BY rowid DESC LIMIT 1`, `tg:${ADMIN2}`)).toEqual({ action: 'admin_denied' });
    expect(calls('setMyCommands')).toHaveLength(0);
    await command(env, ADMIN2, '/videoid');
    expect(lastReply(ADMIN2)).toBe(t('en', 'not_understood'));
  });

  it('a Telegram failure never blocks the command, is retried after ten minutes, not on every message', async () => {
    mockTelegram.fail = (m) => (m === 'setMyCommands' ? new TelegramApiError('setMyCommands', 'Too Many Requests', 429) : undefined);
    await command(env, ADMIN, '/stats');
    expect(lastReply(ADMIN)).toMatch(/Enrollment Statistics/); // the command still answered
    expect(calls('setMyCommands')).toHaveLength(1);
    expect(q('SELECT value FROM settings WHERE key = ?', `admin_menu:${ADMIN}`)).toBeUndefined();
    await command(env, ADMIN, '/stats');
    expect(calls('setMyCommands')).toHaveLength(1); // waiting, not hammering the API
    mockTelegram.fail = null;
    clock.now = () => T0 + 11 * 60_000;
    await command(env, ADMIN, '/stats');
    expect(calls('setMyCommands')).toHaveLength(2);
    expect(q('SELECT value FROM settings WHERE key = ?', `admin_menu:${ADMIN}`)).toEqual({ value: MENU_VERSION });
  });

  it('the owner script mirrors the registry exactly (no drift)', async () => {
    // @ts-expect-error plain .mjs script without types
    const { loadMenus } = await import('../../scripts/telegram-commands.mjs');
    const cfg = loadMenus() as { customer: { command: string; en: string }[]; admin: { command: string; en: string }[] };
    expect(cfg.customer.map((c) => ({ command: c.command, description: c.en }))).toEqual(CUSTOMER_MENU);
    expect(cfg.admin.map((c) => ({ command: c.command, description: c.en }))).toEqual(ADMIN_ONLY_MENU);
  });
});

describe('/affiliate_links', () => {
  it('shows the affiliate name and the link, built from the configured bot and the database code', async () => {
    await command(env, ADMIN, '/affiliate_links');
    expect(lastReply(ADMIN)).toBe('<b>Kmoney Affiliate Link</b>\n\n<a href="https://t.me/mstrading1bot?start=ref_CREATOR">https://t.me/mstrading1bot?start=ref_CREATOR</a>');
    expect(lastReply(ADMIN)).not.toMatch(/attributed|influencer fee|SYNTHETIC|\(/);
    const sent = calls('sendMessage').at(-1)!;
    expect(sent.params.parse_mode).toBe('HTML');
  });
  it('lists every active affiliate; a different code is never hardcoded; errors are concise; admin only', async () => {
    db.raw.prepare(`INSERT INTO affiliates (id, campaign_id, code, display_name, active) VALUES ('aff2', 'mc1', 'SECOND_1', 'Second <Partner>', 1)`).run();
    await command(env, ADMIN, '/affiliate_links');
    expect(lastReply(ADMIN)).toContain('start=ref_CREATOR');
    expect(lastReply(ADMIN)).toContain('<b>Second &lt;Partner&gt; Affiliate Link</b>');
    expect(lastReply(ADMIN)).toContain('start=ref_SECOND_1');
    env.TELEGRAM_BOT_USERNAME = undefined;
    await command(env, ADMIN, '/affiliate_links');
    expect(lastReply(ADMIN)).toBe('The bot username is not configured.');
    env.TELEGRAM_BOT_USERNAME = 'mstrading1bot';
    db.raw.prepare('UPDATE affiliates SET active = 0').run();
    await command(env, ADMIN, '/affiliate_links');
    expect(lastReply(ADMIN)).toBe('No active affiliate link.');
    await command(env, U, '/affiliate_links');
    expect(lastReply(U)).toBe(t('en', 'not_understood'));
  });
});

describe('/stats', () => {
  it('professional summary with real values and no infrastructure diagnostics; names come from the database', async () => {
    await startIn(env, U, 'en', 'ref_CREATOR');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'Complete Registration');
    await command(env, ADMIN, '/stats');
    expect(lastReply(ADMIN)).toBe(
      ['📊 <b>Enrollment Statistics</b>', '', '2027 The Elite Circle Masterclass', 'Campaign status: Active', '', 'Enrollments: 1', 'Paid enrollments: 0', 'Affiliate enrollments: 1', 'Pending payment claims: 0', 'Payments requiring review: 0', 'Unallocated payments: 0', 'Invitations issued: 0', 'Members joined: 0'].join('\n'),
    );
    db.raw.prepare(`UPDATE campaigns SET status = 'paused'`).run();
    await command(env, ADMIN, '/stats');
    expect(lastReply(ADMIN)).toContain('Campaign status: Paused');
  });
});

describe('/health', () => {
  const lines = () => lastReply(ADMIN).split('\n');
  it('structured status; values are dynamic and only evidenced services are called connected', async () => {
    await command(env, ADMIN, '/health');
    expect(lines().slice(0, 4)).toEqual(['⚙️ <b>System Status</b>', '', 'Database: Connected', 'Telegram: Simulated']);
    expect(lastReply(ADMIN)).toContain('Last activity: None'); // the first message is not stored yet
    expect(lastReply(ADMIN)).toContain('Payment collection: Enabled'); // the test environment turns it on; see the disabled case below
    expect(lastReply(ADMIN)).toContain('Connected devices: 0');
    expect(lastReply(ADMIN)).toContain('Last payment received: None');
    expect(lastReply(ADMIN)).toMatch(/Pending messages: \d+\nFailed messages: 0\nMessages requiring review: 0\nEmail delivery: Disabled/);
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toMatch(/Last activity: \d{1,2} [A-Z][a-z]+ \d{4}, \d{1,2}:\d{2} (AM|PM)/); // Addis Ababa local time; exact conversion is checked below
  });
  it('disabled and simulated services are reported as such; live Telegram is not "connected" without evidence', async () => {
    ({ env, db } = makeEnv({ PAYMENT_FLOW_ENABLED: 'false', EMAIL_MODE: 'mock', TELEGRAM_MODE: 'mock' }));
    await command(env, ADMIN, '/health');
    for (const l of ['Payment collection: Disabled', 'Automatic CBE verification: Disabled', 'Automatic Telebirr verification: Disabled', 'Email delivery: Disabled (simulation only)']) expect(lastReply(ADMIN)).toContain(l);
    // A live bot that has received nothing yet is "Not yet verified"; with an update on record it is "Connected".
    const live = makeEnv({ TELEGRAM_MODE: 'live', EMAIL_MODE: 'resend', EMAIL_LIVE_ENABLED: 'false' });
    const out = (await commands.health!(live.env, `admin:${ADMIN}`, [])) as { text: string };
    expect(out.text).toContain('Telegram: Not yet verified');
    expect(out.text).toContain('Email delivery: Disabled (setup incomplete)');
    live.db.raw.prepare(`INSERT INTO telegram_updates (update_id, received_at) VALUES (1, '2026-12-15T13:20:00.000Z')`).run();
    const after = (await commands.health!(live.env, `admin:${ADMIN}`, [])) as { text: string };
    expect(after.text).toContain('Telegram: Connected');
    expect(after.text).toContain('Last activity: 15 December 2026, 4:20 PM'); // 13:20 UTC = 4:20 PM in Addis Ababa
  });
  it('missing configuration in plain words: only what is required, no names, secrets or internal wording', async () => {
    ({ env, db } = makeEnv({ PUBLIC_BASE_URL: 'https://example.invalid', ENVIRONMENT: 'test', TELEGRAM_MODE: 'mock', MASTERCLASS_CHAT_ID: undefined, DASHBOARD_VIEWER_IDS: undefined, PRESENTATION_MODE: 'demo' }));
    await command(env, ADMIN, '/health');
    const text = lastReply(ADMIN);
    expect(text).toContain('Configuration: Incomplete');
    expect(text).toContain('Configuration required:\n- Masterclass private channel\n- Customer support contact\n- Payment instructions\n');
    expect(text).toContain('- Influencer email reporting');
    expect(text).not.toMatch(/DASHBOARD_VIEWER_IDS|Dashboard access|MASTERCLASS_CHAT_ID|PAYMENT_INSTRUCTIONS|PRESENTATION|policy gate|SYNTHETIC|synthetic|D01/);
    expect((text.match(/Payment instructions/g) ?? []).length).toBe(1);
    // Fully configured: nothing is listed.
    ({ env, db } = makeEnv({ PUBLIC_BASE_URL: 'https://x.test', SUPPORT_CONTACT: '@a', PAYMENT_INSTRUCTIONS: 'x', PAYMENT_INSTRUCTIONS_AM: 'x', INFLUENCER_1_EMAIL: 'a@b.co', RECEIPT_PROCESSOR_TOKEN: 'x'.repeat(40) }));
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Configuration: Complete');
    expect(lastReply(ADMIN)).not.toContain('Configuration required');
  });
});

describe('video', () => {
  const FILE_ID = 'BAACAgIAAxkBAAIBsample_file_id_for_tests';
  const replyTo = (from: string, replied: Record<string, unknown> | undefined, text = '/videoid') =>
    webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from) }, ...(replied ? { reply_to_message: replied } : {}) } });

  it('/videoid returns the file id of the replied-to video; nothing is downloaded; non-videos get a hint; customers are refused', async () => {
    await replyTo(ADMIN, { video: { file_id: FILE_ID, file_unique_id: 'AgADuniq', file_size: 566_231_040, duration: 3725 } });
    expect(lastReply(ADMIN)).toBe(`<b>Video identifier</b>\n\n<code>${FILE_ID}</code>\n\nUnique ID: <code>AgADuniq</code> · 540 MB · 62:05`);
    expect(calls('getFile')).toHaveLength(0);
    await replyTo(ADMIN, { document: { file_id: 'doc1', file_unique_id: 'u2', mime_type: 'video/mp4' } });
    expect(lastReply(ADMIN)).toContain('<code>doc1</code>');
    await replyTo(ADMIN, undefined);
    expect(lastReply(ADMIN)).toBe('Reply to an uploaded video with /videoid.');
    await replyTo(U, { video: { file_id: FILE_ID, file_unique_id: 'x' } });
    expect(lastReply(U)).toBe(t('en', 'not_understood'));
    expect(lastReply(U)).not.toContain(FILE_ID);
  });

  it('is hidden until configured; when configured but not approved for the public it needs paid access; public sends natively', async () => {
    await startIn(env, U, 'en');
    await command(env, U, '/help');
    expect(lastButtons(U).some(([l]) => l === 'Watch Video')).toBe(false);
    await command(env, U, '/video');
    expect(lastReply(U)).toBe(t('en', 'video_unavailable'));
    // Configured, not public: still hidden from a customer without active access.
    env.MASTERCLASS_VIDEO_FILE_ID = FILE_ID;
    await command(env, U, '/help');
    expect(lastButtons(U).some(([l]) => l === 'Watch Video')).toBe(false);
    await command(env, U, '/video');
    expect(lastReply(U)).toBe(t('en', 'video_unavailable'));
    expect(calls('sendVideo')).toHaveLength(0);
    // Public distribution approved: shown and sent with sendVideo (the stored file id, no download).
    env.MASTERCLASS_VIDEO_PUBLIC = 'true';
    await command(env, U, '/help');
    expect(lastButtons(U).some(([l]) => l === 'Watch Video')).toBe(true);
    await tap(env, U, 'Watch Video');
    expect(calls('sendVideo').at(-1)!.params).toMatchObject({ chat_id: U, video: FILE_ID, supports_streaming: true, protect_content: false });
    expect(calls('getFile')).toHaveLength(0);
  });

  it('restricted video: a paid customer with active access gets it (protected); a revoked one does not; a bad file id never breaks the chat', async () => {
    env.MASTERCLASS_VIDEO_FILE_ID = FILE_ID;
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    const e = q<{ id: string; participant_id: string }>('SELECT id, participant_id FROM enrollments');
    db.raw.prepare(`UPDATE enrollments SET status = 'paid'`).run();
    db.raw.prepare(`INSERT INTO entitlements (id, enrollment_id, participant_id, status, created_at) VALUES ('t1', ?, ?, 'active', '2026-12-11T09:00:00Z')`).run(e.id, e.participant_id);
    await command(env, U, '/video');
    expect(calls('sendVideo').at(-1)!.params).toMatchObject({ video: FILE_ID, protect_content: true });
    mockTelegram.fail = (m) => (m === 'sendVideo' ? new TelegramApiError('sendVideo', 'Bad Request: wrong file identifier', 400) : undefined);
    await command(env, U, '/video');
    expect(lastReply(U)).toBe(t('en', 'video_unavailable'));
    mockTelegram.fail = null;
    db.raw.prepare(`UPDATE entitlements SET status = 'revoked'`).run();
    const before = calls('sendVideo').length;
    await command(env, U, '/video');
    expect(calls('sendVideo')).toHaveLength(before);
  });
});

describe('presentation of financial and security controls is unchanged', () => {
  it('payment collection and automatic verification stay off by configuration, whatever the labels say', async () => {
    ({ env, db } = makeEnv({ PAYMENT_FLOW_ENABLED: 'false', AUTO_MATCH_CBE_ENABLED: 'false', AUTO_MATCH_TELEBIRR_ENABLED: 'false' }));
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toContain('Payment collection: Disabled');
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    expect(lastReply(U)).toContain('Your enrollment is pending payment verification'); // registration is open without payment collection
    await command(env, U, '/pay');
    expect(lastReply(U)).toBe(t('en', 'payment_unavailable')); // the payment step is not
  });
});

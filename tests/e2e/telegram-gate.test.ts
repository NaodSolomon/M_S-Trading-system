// Public access (founder decision 2026-12-15, supersedes the 007D tester allowlist): every legitimate Telegram user reaches
// the bot; actor validation, the webhook secret, dedupe, private-chat rules and every staff authorization still hold.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, call, command, enroll, inviteLinkFor, joinRequest, lastReply, makeEnv, mockTelegram, press, processOutbox, webhook, WEBHOOK_SECRET } from '../helpers/env.ts';
import { missingConfig, type Env } from '../../apps/worker/src/core.ts';
import { actorOf } from '../../apps/worker/src/telegram/webhook.ts';

const CUSTOMER = '7000000002';
const STRANGER = '7000000099';

type Db = ReturnType<typeof makeEnv>['db'];
/** Row count of every table: a refused update must leave all of them unchanged. */
function snapshot(db: Db) {
  const tables = db.raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).all() as { name: string }[];
  return Object.fromEntries(tables.map(({ name }) => [name, (db.raw.prepare(`SELECT count(*) n FROM "${name}"`).get() as { n: number }).n]));
}
const msg = (from: string, text: string, extra: Record<string, unknown> = {}) => ({ message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from), first_name: 'Synthetic' }, ...extra } });
const photo = (from: string) => ({ message: { chat: { id: Number(from), type: 'private' }, from: { id: Number(from) }, photo: [{ file_id: 'f1', file_unique_id: 'u1', width: 800, height: 1600, file_size: 50_000 }] } });

/** Admin-only commands and financial operations a customer might try. */
const staffOnly = ['/health', '/paircode', '/devices', '/revoke_device d1', '/approve_statement c_x 3000 ok', '/approve c_x ok', '/reject c_x no', '/refund c_x r', '/link_credit c_x cr_x r', '/report'];

/** Every kind of update a stranger could send. */
const strangerUpdates = (who = STRANGER) => [
  msg(who, '/start'),
  msg(who, '/start ref_creator'),
  msg(who, 'hello'),
  msg(who, '/help'),
  msg(who, '/dashboard'),
  msg(who, '/support'),
  msg(who, '/approve_statement c_x 3000 ok'),
  msg(who, '/start', { forward_origin: { type: 'user' }, forward_date: 1 }),
  photo(who),
  { message: { chat: { id: Number(who), type: 'private' }, from: { id: Number(who) }, document: { file_id: 'd1', file_unique_id: 'du1', file_name: 'r.pdf', mime_type: 'application/pdf', file_size: 9000 } } },
  { callback_query: { id: 'cb1', from: { id: Number(who) }, data: 'lang:en', message: { chat: { id: Number(who), type: 'private' }, date: 1 } } },
  { callback_query: { id: 'cb2', from: { id: Number(who) }, data: 'src:x:influencer2', message: { chat: { id: Number(who), type: 'private' }, date: 1 } } },
  { chat_join_request: { chat: { id: -1000000000001 }, from: { id: Number(who) }, invite_link: { invite_link: 'https://t.me/+anything' } } },
];

let env: Env;
let db: Db;
let fetchCalls: string[];
beforeEach(() => {
  ({ env, db } = makeEnv({ DASHBOARD_VIEWER_IDS: CUSTOMER, PUBLIC_BASE_URL: 'https://staging.example.test', SUPPORT_TICKETS_ENABLED: 'true' }));
  fetchCalls = [];
  // Live-mode cases must never reach the network: a stand-in Telegram that records the method and answers ok.
  vi.stubGlobal('fetch', async (url: string) => {
    fetchCalls.push(String(url).split('/').pop()!);
    return new Response(JSON.stringify({ ok: true, result: { message_id: fetchCalls.length } }), { headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Sends updates and asserts each was refused with no database, Telegram or network effect (items 24, 25). */
async function expectRefused(e: Env, d: Db, updates: Record<string, unknown>[]) {
  const before = snapshot(d);
  const calls = mockTelegram.calls.length;
  for (const u of updates) {
    const r = await webhook(e, u);
    expect(r.status, JSON.stringify(u)).toBe(200);
    expect(r.json, JSON.stringify(u)).toEqual({ ok: true, refused: true });
  }
  await processOutbox(e);
  expect(snapshot(d)).toEqual(before);
  expect(mockTelegram.calls.length).toBe(calls);
  expect(fetchCalls).toEqual([]);
}

/** A customer's staff-command attempt: the ordinary not-understood answer, an admin_denied audit row, and no other change. */
async function expectDenied(e: Env, d: Db, who: string, text: string) {
  const before = snapshot(d);
  await command(e, who, text);
  const reply = lastReply(who);
  expect(reply, text).not.toMatch(/Dashboard sign-in link|paired|Device|approved|refund|Customer commands:/i);
  const after = snapshot(d);
  for (const [t, n] of Object.entries(after)) if (t !== 'audit_log' && t !== 'telegram_updates' && t !== 'participants') expect(n, `${text}: ${t}`).toBe(before[t]);
  return reply;
}

describe('public access: every legitimate Telegram customer', () => {
  it('any customer, in the staging shape (test + live, no list), can use /start, /status and /help', async () => {
    const { env: e, db: d } = makeEnv({ ENVIRONMENT: 'test', TELEGRAM_MODE: 'live', PAYMENT_FLOW_ENABLED: 'false', ALLOW_SYNTHETIC_EVENTS: 'false' });
    for (const cmd of ['/start', '/status', '/help']) {
      fetchCalls = [];
      const r = await command(e, STRANGER, cmd);
      expect(r.json, cmd).toEqual({ ok: true });
      expect(fetchCalls, cmd).toContain('sendMessage');
    }
    expect(d.raw.prepare('SELECT count(*) n FROM participants WHERE telegram_user_id = ?').get(STRANGER)).toEqual({ n: 1 });
    expect(missingConfig(e).some((m) => /TELEGRAM_TEST_USER_IDS|allowlist|refused by the bot/.test(m))).toBe(false);
  });

  it('any customer can choose a language and read the masterclass information', async () => {
    await command(env, STRANGER, '/start');
    await press(env, STRANGER, 'lang:en');
    expect(mockTelegram.calls.some((x) => x.method === 'answerCallbackQuery')).toBe(true);
    await command(env, STRANGER, '/about');
    const about = lastReply(STRANGER);
    await command(env, STRANGER, '/masterclass');
    expect(lastReply(STRANGER)).toBe(about);
    expect(about.length).toBeGreaterThan(100);
  });

  it('every kind of update from any customer reaches the handlers (none is refused at the webhook)', async () => {
    for (const u of strangerUpdates()) expect((await webhook(env, u)).json, JSON.stringify(u)).toEqual({ ok: true });
  });

  it('a stray TELEGRAM_TEST_USER_IDS secret left in the environment changes nothing', async () => {
    const { env: e } = makeEnv({ ENVIRONMENT: 'test', TELEGRAM_MODE: 'live', TELEGRAM_TEST_USER_IDS: CUSTOMER } as Partial<Env>);
    fetchCalls = [];
    expect((await command(e, STRANGER, '/start')).json).toEqual({ ok: true });
    expect(fetchCalls).toContain('sendMessage');
    expect(missingConfig(e).some((m) => m.includes('TELEGRAM_TEST_USER_IDS'))).toBe(false);
  });

  it('every environment and transport admits customers (production included)', async () => {
    for (const ENVIRONMENT of ['test', 'local', 'production', 'staging']) {
      const { env: e, db: d } = makeEnv({ ENVIRONMENT, TELEGRAM_MODE: 'live' });
      fetchCalls = [];
      await command(e, STRANGER, '/start');
      expect(fetchCalls, ENVIRONMENT).toContain('sendMessage');
      expect(d.raw.prepare('SELECT count(*) n FROM participants WHERE telegram_user_id = ?').get(STRANGER), ENVIRONMENT).toEqual({ n: 1 });
    }
  });
});

describe('public access: staff authorization is unchanged', () => {
  it('a customer cannot use /dashboard, /health, /paircode, /devices or any administrative financial operation', async () => {
    const unknown = await expectDenied(env, db, STRANGER, '/dashboard');
    for (const cmd of staffOnly) expect(await expectDenied(env, db, STRANGER, cmd), cmd).toBe(unknown);
    expect(db.raw.prepare('SELECT count(*) n FROM dashboard_logins').get()).toEqual({ n: 0 });
    expect(db.raw.prepare(`SELECT count(*) n FROM audit_log WHERE action = 'admin_denied' AND actor = ?`).get(`tg:${STRANGER}`)).toEqual({ n: staffOnly.length });
    expect(db.raw.prepare(`SELECT count(*) n FROM audit_log WHERE action = 'dashboard_denied' AND actor = ?`).get(`tg:${STRANGER}`)).toEqual({ n: 1 });
  });

  it('a dashboard viewer gets a sign-in link but no admin commands', async () => {
    await command(env, CUSTOMER, '/dashboard');
    expect(lastReply(CUSTOMER)).toMatch(/^Dashboard sign-in link/);
    expect(db.raw.prepare('SELECT count(*) n FROM dashboard_logins').get()).toEqual({ n: 1 });
    await expectDenied(env, db, CUSTOMER, '/health');
    await expectDenied(env, db, CUSTOMER, '/approve_statement c_x 3000 ok');
  });

  it('DASHBOARD_ROLES still grants the dashboard to a listed id only', async () => {
    ({ env, db } = makeEnv({ DASHBOARD_ROLES: `${STRANGER}:viewer`, PUBLIC_BASE_URL: 'https://staging.example.test' }));
    await command(env, STRANGER, '/dashboard');
    expect(lastReply(STRANGER)).toMatch(/^Dashboard sign-in link/);
    await expectDenied(env, db, CUSTOMER, '/dashboard');
  });

  it('administrators keep /help, /health, /devices, /paircode and /dashboard', async () => {
    await command(env, ADMIN, '/help');
    expect(lastReply(ADMIN)).toContain('Customer commands:');
    await command(env, STRANGER, '/health');
    const unknown = lastReply(STRANGER);
    for (const cmd of ['/health', '/devices', '/paircode']) {
      await command(env, ADMIN, cmd);
      expect(lastReply(ADMIN), cmd).not.toBe(unknown);
      expect(lastReply(ADMIN), cmd).not.toBe('');
    }
    await command(env, ADMIN, '/dashboard');
    expect(lastReply(ADMIN)).toMatch(/^Dashboard sign-in link/);
  });

  it('/health no longer reports tester allowlist problems', async () => {
    const { env: e } = makeEnv({ ENVIRONMENT: 'test', TELEGRAM_MODE: 'live' });
    expect(missingConfig(e).join('\n')).not.toMatch(/TELEGRAM_TEST_USER_IDS|allowlist|refused by the bot/);
  });
});

describe('public access: webhook boundary', () => {
  it('the secret is still checked first: wrong, missing or unset secrets are 403', async () => {
    const before = snapshot(db);
    expect((await webhook(env, msg(ADMIN, '/help'), 'wrong-secret')).status).toBe(403);
    expect((await webhook(env, msg(ADMIN, '/help'), '')).status).toBe(403);
    const res = await call(env, 'POST', '/telegram/webhook', { update_id: 5, ...msg(ADMIN, '/help') }); // no header at all
    expect(res.status).toBe(403);
    const unset = makeEnv({ TELEGRAM_WEBHOOK_SECRET: undefined });
    expect((await webhook(unset.env, msg(ADMIN, '/help'), WEBHOOK_SECRET)).status).toBe(403);
    expect(snapshot(db)).toEqual(before);
    expect(mockTelegram.calls).toEqual([]);
  });

  it('malformed bodies and update ids are 400', async () => {
    const h = { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET };
    for (const b of [{ ...msg(CUSTOMER, '/start') }, { update_id: 'x', ...msg(CUSTOMER, '/start') }, { update_id: 1.5, ...msg(CUSTOMER, '/start') }]) {
      expect((await call(env, 'POST', '/telegram/webhook', b, undefined, h)).status, JSON.stringify(b)).toBe(400);
    }
  });

  it('duplicates: an update is processed once', async () => {
    const u = { update_id: 777_001, ...msg(STRANGER, '/start') };
    const send = () => call(env, 'POST', '/telegram/webhook', u, undefined, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET });
    expect((await send()).json).toEqual({ ok: true });
    expect((await send()).json).toEqual({ ok: true, duplicate: true });
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(1);
  });

  it('actor ids that are not positive safe integers are refused', async () => {
    for (const id of [-Number(ADMIN), 1.5, 2 ** 53 + 2, `${ADMIN}`, null]) {
      expect(actorOf({ update_id: 1, message: { text: '/help', chat: { id: 1, type: 'private' }, from: { id: id as number } } })).toBe(typeof id === 'string' ? ADMIN : null);
    }
    await expectRefused(env, db, [{ message: { text: '/help', chat: { id: -Number(ADMIN), type: 'private' }, from: { id: -Number(ADMIN) } } }]);
  });

  it('updates with no acting user, or several payloads, are refused with no trace', async () => {
    await expectRefused(env, db, [
      { message: { text: '/start', chat: { id: Number(CUSTOMER), type: 'private' } } }, // no from
      { message: { text: '/start', chat: { id: -100123, type: 'supergroup' }, sender_chat: { id: -100123 } } },
      { callback_query: { id: 'x', data: 'lang:en' } },
      { chat_join_request: { chat: { id: -1000000000001 } } },
      { edited_message: { text: 'hi', chat: { id: Number(CUSTOMER), type: 'private' }, from: { id: Number(CUSTOMER) } } },
      { my_chat_member: { chat: { id: Number(CUSTOMER) }, from: { id: Number(CUSTOMER) } } },
      {}, // update_id only
      { ...msg(CUSTOMER, '/start'), callback_query: { id: 'y', from: { id: Number(STRANGER) }, data: 'lang:en' } }, // two payloads
    ]);
  });

  it('bot-originated updates are refused, admin ids included', async () => {
    await expectRefused(env, db, [
      { message: { text: '/help', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN), is_bot: true } } },
      { callback_query: { id: 'b', from: { id: Number(CUSTOMER), is_bot: true }, data: 'lang:en', message: { chat: { id: Number(CUSTOMER), type: 'private' }, date: 1 } } },
      { chat_join_request: { chat: { id: -1000000000001 }, from: { id: Number(CUSTOMER), is_bot: true } } },
    ]);
  });

  it('group messages get no reply', async () => {
    await webhook(env, { message: { text: '/start', chat: { id: -100123, type: 'supergroup' }, from: { id: Number(STRANGER) } } });
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage')).toEqual([]);
  });

  it('a customer pressing another customer\'s button changes nothing for the owner', async () => {
    await command(env, CUSTOMER, '/start');
    const row = () => db.raw.prepare('SELECT * FROM participants WHERE telegram_user_id = ?').get(CUSTOMER);
    const toOwner = () => mockTelegram.calls.filter((x) => x.method === 'sendMessage' && String(x.params.chat_id) === CUSTOMER).length;
    const [before, sent] = [row(), toOwner()];
    await webhook(env, { callback_query: { id: 'cbx', from: { id: Number(STRANGER) }, data: 'lang:am', message: { chat: { id: Number(CUSTOMER), type: 'private' }, date: 1 } } });
    expect(row()).toEqual(before);
    expect(toOwner()).toBe(sent);
  });

  it('identity-bound group admission: a customer holding someone else\'s invite link is not approved; the owner is', async () => {
    const e = await enroll(env, CUSTOMER);
    const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B7654321', amountMinor: 315000 }, e.cookie);
    await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} 3150 statement line checked, payer matches`);
    await processOutbox(env);
    const link = inviteLinkFor(CUSTOMER)!;
    expect(link).toBeTruthy();
    await joinRequest(env, STRANGER, link);
    expect(mockTelegram.calls.some((x) => x.method === 'approveChatJoinRequest' && String(x.params.user_id) === STRANGER)).toBe(false);
    await joinRequest(env, CUSTOMER, link);
    expect(mockTelegram.calls.some((x) => x.method === 'approveChatJoinRequest' && String(x.params.user_id) === CUSTOMER)).toBe(true);
  });
});

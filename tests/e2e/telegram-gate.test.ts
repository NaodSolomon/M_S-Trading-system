// 007D Phase A: Worker-level Telegram test-user gate (WO-007D-02/03/05), driven through the real webhook route.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, call, command, enroll, inviteLinkFor, joinRequest, lastReply, makeEnv, mockTelegram, press, processOutbox, webhook, WEBHOOK_SECRET } from '../helpers/env.ts';
import { missingConfig, telegramGate, type Env } from '../../apps/worker/src/core.ts';
import { actorOf } from '../../apps/worker/src/telegram/webhook.ts';
// @ts-expect-error plain .mjs script without types
import { isAllowed } from '../../scripts/telegram-bridge.mjs';

const CUSTOMER = '7000000002';
const STRANGER = '7000000099';
const LIST = `${ADMIN},${CUSTOMER}`;

type Db = ReturnType<typeof makeEnv>['db'];
/** Row count of every table: a refused update must leave all of them unchanged. */
function snapshot(db: Db) {
  const tables = db.raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).all() as { name: string }[];
  return Object.fromEntries(tables.map(({ name }) => [name, (db.raw.prepare(`SELECT count(*) n FROM "${name}"`).get() as { n: number }).n]));
}
const msg = (from: string, text: string, extra: Record<string, unknown> = {}) => ({ message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from), first_name: 'Synthetic' }, ...extra } });
const photo = (from: string) => ({ message: { chat: { id: Number(from), type: 'private' }, from: { id: Number(from) }, photo: [{ file_id: 'f1', file_unique_id: 'u1', width: 800, height: 1600, file_size: 50_000 }] } });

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
  ({ env, db } = makeEnv({ TELEGRAM_TEST_USER_IDS: LIST, DASHBOARD_VIEWER_IDS: CUSTOMER, PUBLIC_BASE_URL: 'https://staging.example.test', SUPPORT_TICKETS_ENABLED: 'true' }));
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

describe('test-user gate: who gets through', () => {
  it('1 authorized administrator: admin commands work', async () => {
    await command(env, ADMIN, '/help');
    expect(lastReply(ADMIN)).toContain('Customer commands:');
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).not.toBe('');
  });

  it('2 authorized customer: /start creates the participant and the welcome is sent', async () => {
    await command(env, CUSTOMER, '/start');
    expect(lastReply(CUSTOMER)).toMatch(/^Welcome to M_S Trading!/);
    expect(db.raw.prepare('SELECT telegram_user_id FROM participants').all()).toEqual([{ telegram_user_id: CUSTOMER }]);
  });

  it('3, 10-14: an unauthorized customer is refused for every update type, with no trace', async () => {
    await expectRefused(env, db, strangerUpdates());
    // ... and is not remembered: the same person is still refused, and listed users are unaffected.
    await command(env, CUSTOMER, '/start');
    expect(lastReply(CUSTOMER)).toMatch(/^Welcome/);
  });

  it('4 an administrator missing from the list is refused (admin status does not bypass the gate)', async () => {
    ({ env, db } = makeEnv({ TELEGRAM_TEST_USER_IDS: CUSTOMER, ADMIN_TELEGRAM_IDS: `${ADMIN}` }));
    await expectRefused(env, db, [msg(ADMIN, '/help'), msg(ADMIN, '/health'), msg(ADMIN, '/approve_statement c_x 3000 ok')]);
    expect(missingConfig(env)).toContain('1 admin id(s) are not in TELEGRAM_TEST_USER_IDS and are refused by the bot');
  });

  it('5 dashboard staff: a listed viewer gets a sign-in link; an unlisted viewer gets nothing', async () => {
    await command(env, CUSTOMER, '/dashboard');
    expect(lastReply(CUSTOMER)).toMatch(/^Dashboard sign-in link/);
    expect(db.raw.prepare('SELECT count(*) n FROM dashboard_logins').get()).toEqual({ n: 1 });
    ({ env, db } = makeEnv({ TELEGRAM_TEST_USER_IDS: LIST, DASHBOARD_VIEWER_IDS: STRANGER, DASHBOARD_ROLES: `${STRANGER}:owner`, PUBLIC_BASE_URL: 'https://staging.example.test' }));
    await expectRefused(env, db, [msg(STRANGER, '/dashboard')]);
  });
});

describe('test-user gate: configuration fails closed', () => {
  const live = (overrides: Partial<Env>) => makeEnv({ TELEGRAM_MODE: 'live', ...overrides });

  it('6 missing list in live mode: everyone, admins included, is refused and /health names the problem', async () => {
    const { env: e, db: d } = live({ TELEGRAM_TEST_USER_IDS: undefined });
    await expectRefused(e, d, [msg(ADMIN, '/help'), msg(CUSTOMER, '/start')]);
    expect(missingConfig(e)).toContain('TELEGRAM_TEST_USER_IDS is missing or empty: every Telegram user is refused');
  });

  it('7 empty or blank list: everyone is refused', async () => {
    for (const v of ['', '   ', ',']) {
      const { env: e, db: d } = live({ TELEGRAM_TEST_USER_IDS: v });
      await expectRefused(e, d, [msg(ADMIN, '/help'), msg(CUSTOMER, '/start')]);
    }
  });

  it('8, 9 malformed lists and invalid ids void the whole list, valid entries included', async () => {
    const bad = [`${ADMIN},abc`, `${ADMIN};${CUSTOMER}`, `${ADMIN},`, `${ADMIN},-5`, `${ADMIN},0`, `${ADMIN},007`, `${ADMIN},1.5`, `${ADMIN},1e3`, `${ADMIN},9007199254740993`, `${ADMIN} ${CUSTOMER}`, `+${ADMIN}`];
    for (const v of bad) {
      const gate = telegramGate({ DB: null as never, TELEGRAM_MODE: 'live', ENVIRONMENT: 'test', TELEGRAM_TEST_USER_IDS: v });
      expect(gate?.users.size, v).toBe(0);
      expect(gate?.problem, v).toMatch(/malformed|missing or empty/);
    }
    const { env: e, db: d } = live({ TELEGRAM_TEST_USER_IDS: `${ADMIN},abc` });
    await expectRefused(e, d, [msg(ADMIN, '/help')]);
    // Spaces around entries are tolerated; that is formatting, not a different id.
    expect([...telegramGate({ DB: null as never, TELEGRAM_MODE: 'live', TELEGRAM_TEST_USER_IDS: ` ${ADMIN} , ${CUSTOMER} ` })!.users]).toEqual([ADMIN, CUSTOMER]);
  });

  it('9 actor ids that are not positive safe integers are refused even if they look listed', async () => {
    for (const id of [-Number(ADMIN), 1.5, 2 ** 53 + 2, `${ADMIN}`, null]) {
      expect(actorOf({ update_id: 1, message: { text: '/help', chat: { id: 1, type: 'private' }, from: { id: id as number } } })).toBe(typeof id === 'string' ? ADMIN : null);
    }
    await expectRefused(env, db, [{ message: { text: '/help', chat: { id: -Number(ADMIN), type: 'private' }, from: { id: -Number(ADMIN) } } }]);
  });

  it('23 unknown or misspelled environments never open the bot, in any mode', async () => {
    for (const ENVIRONMENT of ['staging', 'Production', 'prod', undefined, '']) {
      for (const TELEGRAM_MODE of ['live', 'mock', 'disabled', 'Live', undefined]) {
        const { env: e, db: d } = makeEnv({ ENVIRONMENT, TELEGRAM_MODE, TELEGRAM_TEST_USER_IDS: undefined });
        expect(telegramGate(e), `${ENVIRONMENT}/${TELEGRAM_MODE}`).not.toBeNull();
        await expectRefused(e, d, [msg(STRANGER, '/start')]);
      }
    }
  });
});

describe('test-user gate: webhook boundary', () => {
  it('15, 16 the secret is still checked first: wrong, missing or unset secrets are 403 even for listed users', async () => {
    const before = snapshot(db);
    expect((await webhook(env, msg(ADMIN, '/help'), 'wrong-secret')).status).toBe(403);
    expect((await webhook(env, msg(ADMIN, '/help'), '')).status).toBe(403);
    const res = await call(env, 'POST', '/telegram/webhook', { update_id: 5, ...msg(ADMIN, '/help') }); // no header at all
    expect(res.status).toBe(403);
    const unset = makeEnv({ TELEGRAM_TEST_USER_IDS: LIST, TELEGRAM_WEBHOOK_SECRET: undefined });
    expect((await webhook(unset.env, msg(ADMIN, '/help'), WEBHOOK_SECRET)).status).toBe(403);
    expect(snapshot(db)).toEqual(before);
    expect(mockTelegram.calls).toEqual([]);
  });

  it('17 duplicates: a listed user\'s update is processed once; a refused update is not recorded', async () => {
    const u = { update_id: 777_001, ...msg(CUSTOMER, '/start') };
    const send = () => call(env, 'POST', '/telegram/webhook', u, undefined, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET });
    expect((await send()).json).toEqual({ ok: true });
    expect((await send()).json).toEqual({ ok: true, duplicate: true });
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(1);
    const s = { update_id: 777_002, ...msg(STRANGER, '/start') };
    await call(env, 'POST', '/telegram/webhook', s, undefined, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET });
    expect(db.raw.prepare('SELECT count(*) n FROM telegram_updates WHERE update_id = 777002').get()).toEqual({ n: 0 });
  });

  it('18 updates with no acting user, or several payloads, are refused', async () => {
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

  it('19 bot-originated updates are refused, even with a listed id', async () => {
    await expectRefused(env, db, [
      { message: { text: '/help', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN), is_bot: true } } },
      { callback_query: { id: 'b', from: { id: Number(CUSTOMER), is_bot: true }, data: 'lang:en', message: { chat: { id: Number(CUSTOMER), type: 'private' }, date: 1 } } },
      { chat_join_request: { chat: { id: -1000000000001 }, from: { id: Number(CUSTOMER), is_bot: true } } },
    ]);
  });

  it('12 join requests: a stranger holding a real link is refused before any decline; the listed owner is approved', async () => {
    const e = await enroll(env, CUSTOMER);
    const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B7654321', amountMinor: 330000 }, e.cookie);
    await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} 3300 statement line checked, payer matches`);
    await processOutbox(env);
    const link = inviteLinkFor(CUSTOMER)!;
    expect(link).toBeTruthy();
    await expectRefused(env, db, [{ chat_join_request: { chat: { id: -1000000000001 }, from: { id: Number(STRANGER) }, invite_link: { invite_link: link } } }]);
    expect(mockTelegram.calls.some((x) => x.method === 'declineChatJoinRequest')).toBe(false);
    await joinRequest(env, CUSTOMER, link);
    expect(mockTelegram.calls.some((x) => x.method === 'approveChatJoinRequest' && String(x.params.user_id) === CUSTOMER)).toBe(true);
  });

  it('11 a stranger pressing a real button of a listed user is refused, with no callback answer', async () => {
    await command(env, CUSTOMER, '/start');
    await expectRefused(env, db, [{ callback_query: { id: 'cbx', from: { id: Number(STRANGER) }, data: 'lang:en', message: { chat: { id: Number(CUSTOMER), type: 'private' }, date: 1 } } }]);
    await press(env, CUSTOMER, 'lang:en'); // the owner of the button still gets through
    expect(mockTelegram.calls.some((x) => x.method === 'answerCallbackQuery')).toBe(true);
  });
});

describe('test-user gate: compatibility', () => {
  it('20 mock transport without a list keeps today\'s behaviour (automated suites); with a list it is enforced', async () => {
    const open = makeEnv();
    expect(telegramGate(open.env)).toBeNull();
    await command(open.env, STRANGER, '/start');
    expect(lastReply(STRANGER)).toMatch(/^Welcome/);
    const gated = makeEnv({ TELEGRAM_TEST_USER_IDS: CUSTOMER });
    await expectRefused(gated.env, gated.db, [msg(STRANGER, '/start')]);
  });

  it('21 the polling bridge and the Worker agree on users; the Worker is the stricter of the two', () => {
    const users = new Set([ADMIN, CUSTOMER]);
    const chat = '-1000000000001';
    const gate = telegramGate({ DB: null as never, TELEGRAM_MODE: 'live', ENVIRONMENT: 'local', TELEGRAM_TEST_USER_IDS: LIST })!;
    const botMsg = { message: { text: '/x', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN), is_bot: true } } };
    for (const u of [...strangerUpdates(), ...strangerUpdates(CUSTOMER), ...strangerUpdates(ADMIN), botMsg] as Record<string, { from?: { id: number; is_bot?: boolean } }>[]) {
      const actor = actorOf({ update_id: 1, ...u } as never);
      const workerAccepts = !!actor && gate.users.has(actor);
      const from = (u.message ?? u.callback_query ?? u.chat_join_request)?.from;
      // Anything a human listed user gets through the bridge, the Worker accepts too.
      if (isAllowed(u, users, chat) && !from?.is_bot) expect(workerAccepts, JSON.stringify(u)).toBe(true);
      // The Worker never accepts a user the bridge would drop (it also refuses bot senders the bridge lets through).
      if (workerAccepts) expect(users.has(String(from?.id)), JSON.stringify(u)).toBe(true);
    }
    expect(isAllowed(botMsg, users, chat)).toBe(true);
    expect(actorOf({ update_id: 1, ...botMsg } as never)).toBeNull();
  });

  it('22 production serves every customer: no list needed, and a stray list is ignored (and reported)', async () => {
    for (const TELEGRAM_TEST_USER_IDS of [undefined, CUSTOMER]) {
      const { env: e, db: d } = makeEnv({ ENVIRONMENT: 'production', TELEGRAM_MODE: 'live', TELEGRAM_TEST_USER_IDS });
      expect(telegramGate(e)).toBeNull();
      fetchCalls = [];
      await command(e, STRANGER, '/start');
      expect(fetchCalls).toContain('sendMessage');
      expect(d.raw.prepare('SELECT count(*) n FROM participants WHERE telegram_user_id = ?').get(STRANGER)).toEqual({ n: 1 });
      expect(missingConfig(e).includes('TELEGRAM_TEST_USER_IDS is ignored in production')).toBe(TELEGRAM_TEST_USER_IDS !== undefined);
    }
  });

  it('cloud staging shape (test + live + list): listed users get the bilingual test notice, strangers nothing', async () => {
    const { env: e, db: d } = makeEnv({ ENVIRONMENT: 'test', TELEGRAM_MODE: 'live', TELEGRAM_TEST_USER_IDS: LIST, PAYMENT_FLOW_ENABLED: 'false', ALLOW_SYNTHETIC_EVENTS: 'false' });
    let sent = '';
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      fetchCalls.push(String(url).split('/').pop()!);
      sent = String(init.body);
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    });
    await command(e, CUSTOMER, '/start');
    expect(fetchCalls).toEqual(['sendMessage']);
    expect(JSON.parse(sent).text).toMatch(/TEST BOT/);
    fetchCalls = [];
    await expectRefused(e, d, strangerUpdates());
    expect(missingConfig(e).some((m) => m.includes('TELEGRAM_TEST_USER_IDS'))).toBe(false);
  });
});

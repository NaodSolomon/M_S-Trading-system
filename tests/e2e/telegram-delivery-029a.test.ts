// MC-TELEGRAM-DELIVERY-RELIABILITY-029A: Telegram timeouts and uncertain outcomes, the shared 429 pause for every caller (direct
// webhook replies included), durable per-chat ordering across concurrent outbox runs. Mock Telegram / a stubbed fetch only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outboxStmt, type Env } from '../../apps/worker/src/core.ts';
import { customerInvite } from '../../apps/worker/src/access/index.ts';
import { runOutbox } from '../../apps/worker/src/jobs/outbox.ts';
import { telegram, TELEGRAM_PAUSE_KEY, TelegramApiError, TelegramDeadlineError, TelegramUncertainError, withTelegramDeadline } from '../../apps/worker/src/telegram/client.ts';
import { ADMIN, call, clock, command, enroll, makeEnv, mockTelegram, processOutbox, T0, webhook } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let t = T0;
beforeEach(() => {
  ({ env, db } = makeEnv());
  t = T0;
  clock.now = () => t;
});
afterEach(() => vi.unstubAllGlobals());

const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const sends = (to: string) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === to);
async function paid(u: string, ref: string) {
  const e = await enroll(env, u);
  const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: ref, amountMinor: 315000 }, e.cookie);
  await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} 3150 statement line 11-Dec ${ref.toUpperCase()} payer name matches`);
  expect(q(`SELECT status FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u)).toEqual({ status: 'paid' });
}
const inviteSends = (u: string) => sends(u).filter((c) => /t\.me\/\+mock/.test(JSON.stringify(c.params.reply_markup ?? '')));

describe('029A Task 1: timeouts and uncertain outcomes', () => {
  function live(over: Partial<Env> = {}) {
    Object.assign(env, { TELEGRAM_MODE: 'live', ...over });
    const fetchMock = vi.fn((_u: unknown, init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason))));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('a response slower than TELEGRAM_TIMEOUT_MS: the request is aborted and reported as uncertain (timeout), not as a failure or success', async () => {
    const f = live({ TELEGRAM_TIMEOUT_MS: '1000' });
    const s = performance.now();
    const err = await telegram(env)('sendMessage', { chat_id: '1', text: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TelegramUncertainError);
    expect(err).toMatchObject({ method: 'sendMessage', reason: 'timeout' });
    expect(performance.now() - s).toBeLessThan(3_000);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("the run's deadline shortens the timeout, and with under a second left nothing is sent at all", async () => {
    const f = live({ TELEGRAM_TIMEOUT_MS: '30000' });
    const s = performance.now();
    await expect(withTelegramDeadline(t + 1_200, () => telegram(env)('sendMessage', { chat_id: '1', text: 'x' }))).rejects.toMatchObject({ reason: 'timeout' });
    expect(performance.now() - s).toBeLessThan(5_000); // cut at the deadline, not after 30 s
    await expect(withTelegramDeadline(t + 500, () => telegram(env)('sendMessage', { chat_id: '1', text: 'x' }))).rejects.toBeInstanceOf(TelegramDeadlineError);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a refused connection is uncertain (network); an unreadable body is uncertain; ok:false stays a definite TelegramApiError', async () => {
    live();
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('connection reset'))));
    await expect(telegram(env)('sendMessage', { chat_id: '1', text: 'x' })).rejects.toMatchObject({ reason: 'network' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>502</html>', { status: 502 })));
    await expect(telegram(env)('sendMessage', { chat_id: '1', text: 'x' })).rejects.toMatchObject({ reason: 'unreadable' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden' }), { status: 403 })));
    await expect(telegram(env)('sendMessage', { chat_id: '1', text: 'x' })).rejects.toBeInstanceOf(TelegramApiError);
  });

  it('an outbox run out of time releases the item untouched (no attempt) for the next run', async () => {
    await outboxStmt(db, 'notify', 'n1', { chatId: '8200000001', text: 'x' }).run();
    t += 1;
    mockTelegram.fail = () => new TelegramDeadlineError();
    expect(await processOutbox(env)).toEqual({ sent: 0, failed: 0, stopped: 'budget' });
    expect(q(`SELECT attempts, status, sending_until FROM outbox`)).toEqual({ attempts: 0, status: 'pending', sending_until: null });
    mockTelegram.fail = null;
    expect((await processOutbox(env)).sent).toBe(1);
  });

  it('invitation accepted by Telegram but the answer lost: never re-sent automatically, admins alerted, the customer recovers the SAME link with /access', async () => {
    const u = '8200000101';
    await paid(u, 'ft00a2900001');
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && String(p.chat_id) === u ? new TelegramUncertainError('sendMessage', 'timeout') : undefined);
    await processOutbox(env);
    mockTelegram.fail = null;
    expect(inviteSends(u)).toHaveLength(1); // the mock logged it: Telegram had it
    expect(q(`SELECT status FROM outbox WHERE kind = 'issue_invite'`)).toEqual({ status: 'ambiguous' });
    expect(n(`invites WHERE notified_at IS NOT NULL`)).toBe(1);
    expect(n(`outbox WHERE kind = 'notify' AND payload LIKE '%is ambiguous%'`)).toBeGreaterThan(0);
    t += 60 * 60_000;
    await processOutbox(env);
    expect(inviteSends(u)).toHaveLength(1);
    const link = String(q<{ invite_link: string }>(`SELECT invite_link FROM invites`).invite_link);
    const created = mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink').length;
    expect(await customerInvite(env, u, false)).toMatchObject({ kind: 'existing', link });
    expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink')).toHaveLength(created); // no new link
    expect([n('allocations'), n('entitlements'), n('invites')]).toEqual([1, 1, 1]); // (no affiliate here: commissions are covered by the 100-customer test)
  });

  it('a definite refusal of the invitation message (Telegram said no) is still retried and announced once', async () => {
    const u = '8200000102';
    await paid(u, 'ft00a2900002');
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && String(p.chat_id) === u ? new TelegramApiError('sendMessage', 'Bad Gateway', 502) : undefined);
    await processOutbox(env);
    mockTelegram.fail = null;
    t += 10 * 60_000;
    await processOutbox(env);
    expect(q(`SELECT status FROM outbox WHERE kind = 'issue_invite'`)).toEqual({ status: 'sent' });
    expect(n(`invites`)).toBe(1);
  });

  it('Worker ends before or after Telegram delivered the invitation: one link, at most one invitation message, recoverable', async () => {
    for (const [u, delivered] of [['8200000103', false], ['8200000104', true]] as const) {
      await paid(u, `ft00a29000${u.slice(-2)}`);
      // The run leased the row, claimed the announcement, (maybe) sent, then died before writing its result.
      await processOutbox(env);
      const row = q<{ id: string }>(`SELECT o.id FROM outbox o WHERE o.kind = 'issue_invite' AND o.payload LIKE ?`, `%${q<{ id: string }>(`SELECT t.id FROM entitlements t JOIN participants p ON p.id = t.participant_id WHERE p.telegram_user_id = ?`, u).id}%`);
      if (!delivered) mockTelegram.calls = mockTelegram.calls.filter((c) => !(c.method === 'sendMessage' && String(c.params.chat_id) === u && /t\.me/.test(JSON.stringify(c.params.reply_markup ?? ''))));
      const lease = new Date(t + 5 * 60_000).toISOString();
      db.raw.prepare(`UPDATE outbox SET status = 'pending', next_attempt_at = ?, sending_until = ? WHERE id = ?`).run(lease, lease, row.id);
      t += 5 * 60_000 + 1;
      await processOutbox(env);
      expect(inviteSends(u)).toHaveLength(delivered ? 1 : 0); // never twice
      expect(await customerInvite(env, u, false)).toMatchObject({ kind: 'existing' }); // the same link, on request
    }
    expect([n('allocations'), n('entitlements'), n('invites')]).toEqual([2, 2, 2]);
  });
});

describe('029A Task 2: the shared pause covers direct webhook replies', () => {
  const msg = (u: string, text: string) => ({ message: { message_id: 1, text, chat: { id: Number(u), type: 'private' }, from: { id: Number(u), first_name: 'QA' } } });

  it('429 on an inline reply: the webhook answers 200 at once, the reply is kept and sent once after Retry-After; nothing hammers Telegram meanwhile', async () => {
    const u = '8200000201';
    let refuse = true;
    mockTelegram.fail = (m) => (m === 'sendMessage' && refuse && !(refuse = false) ? new TelegramApiError('sendMessage', 'Too Many Requests: retry after 30', 429, 30) : undefined);
    const r = await webhook(env, msg(u, '/help'));
    expect(r.status).toBe(200);
    expect(Number(q<{ value: string }>(`SELECT value FROM settings WHERE key = ?`, TELEGRAM_PAUSE_KEY).value)).toBe(t + 30_000);
    expect(n(`outbox WHERE kind = 'reply' AND status = 'pending' AND chat_id = ?`, u)).toBe(1);
    const tried = mockTelegram.calls.length;
    // During the pause: another message from the customer, and outbox runs. No call reaches Telegram; that reply is kept too.
    t += 2_000;
    expect((await webhook(env, msg(u, '/help'))).status).toBe(200);
    await runOutbox(env, 'request');
    await runOutbox(env, 'scheduled');
    expect(mockTelegram.calls.length).toBe(tried);
    expect(n(`outbox WHERE kind = 'reply' AND status = 'pending'`)).toBe(2);
    t = T0 + 30_001;
    while (n(`outbox WHERE status = 'pending' AND next_attempt_at <= '${new Date(t).toISOString()}'`)) await runOutbox(env, 'scheduled');
    expect(n(`outbox WHERE kind = 'reply' AND status = 'sent'`)).toBe(2);
    expect(sends(u)).toHaveLength(3); // the refused attempt (the mock logs it) + the two kept replies, each delivered once
  });

  it('secrets and admin output are never stored: /dashboard login links and /paircode codes refused by a pause are dropped', async () => {
    db.raw.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`).run(TELEGRAM_PAUSE_KEY, String(t + 60_000));
    for (const text of ['/dashboard', '/paircode', '/stats']) expect((await webhook(env, msg(ADMIN, text))).status).toBe(200);
    expect(n(`outbox WHERE kind = 'reply'`)).toBe(0);
    expect(n(`outbox WHERE payload LIKE '%/dashboard/login%' OR payload LIKE '%pairing code%'`)).toBe(0);
  });

  it('a timeout on an inline reply is not re-sent (it may have arrived)', async () => {
    const u = '8200000202';
    mockTelegram.fail = (m) => (m === 'sendMessage' ? new TelegramUncertainError('sendMessage', 'timeout') : undefined);
    expect((await webhook(env, msg(u, '/help'))).status).toBe(200);
    expect(n(`outbox WHERE kind = 'reply'`)).toBe(0);
  });

  it('callback answers are never queued (Telegram accepts them only briefly)', async () => {
    db.raw.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`).run(TELEGRAM_PAUSE_KEY, String(t + 60_000));
    await webhook(env, { callback_query: { id: 'cb1', data: 'n:menu', from: { id: 8200000203, first_name: 'QA' }, message: { chat: { id: 8200000203, type: 'private' }, date: Math.floor(t / 1000) } } });
    expect(mockTelegram.calls.filter((c) => c.method === 'answerCallbackQuery')).toHaveLength(0);
    expect(n(`outbox WHERE kind <> 'reply' AND kind <> 'hold' AND payload LIKE '%cb1%'`)).toBe(0);
  });
});

describe('029A Task 3: per-chat ordering across concurrent runs', () => {
  it('three runs at once, two customers with three messages each, slow Telegram: each chat in order, both chats in parallel, each once', async () => {
    const A = '8200000301';
    const B = '8200000302';
    await db.batch([1, 2, 3].flatMap((i) => [outboxStmt(db, 'notify', `a${i}`, { chatId: A, text: `A${i}` }), outboxStmt(db, 'notify', `b${i}`, { chatId: B, text: `B${i}` })]));
    t += 1;
    let inflight = 0;
    let peak = 0;
    const perChat = new Map<string, number>();
    let overlapSameChat = false;
    mockTelegram.gate = async (_m, p) => {
      const c = String(p.chat_id);
      if ((perChat.get(c) ?? 0) > 0) overlapSameChat = true;
      perChat.set(c, (perChat.get(c) ?? 0) + 1);
      peak = Math.max(peak, ++inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight--;
      perChat.set(c, perChat.get(c)! - 1);
    };
    for (let i = 0; i < 6 && n(`outbox WHERE status = 'pending'`); i++) await Promise.all([runOutbox(env, 'request'), runOutbox(env, 'scheduled'), runOutbox(env, 'request')]);
    expect(sends(A).map((c) => c.params.text)).toEqual(['A1', 'A2', 'A3']);
    expect(sends(B).map((c) => c.params.text)).toEqual(['B1', 'B2', 'B3']);
    expect(overlapSameChat).toBe(false);
    expect(peak).toBeGreaterThanOrEqual(2); // unrelated chats are not serialized behind each other
  });

  it('a later message waits while an earlier one of the same chat is in flight; a message waiting for a retry does not block the chat', async () => {
    const A = '8200000303';
    await outboxStmt(db, 'notify', 'first', { chatId: A, text: 'first' }).run();
    t += 1;
    await outboxStmt(db, 'notify', 'second', { chatId: A, text: 'second' }).run();
    t += 1;
    let release!: () => void;
    mockTelegram.gate = (_m, p) => (p.text === 'first' ? new Promise<void>((r) => (release = r)) : undefined);
    const slow = runOutbox(env, 'request'); // takes "first", blocked in Telegram
    await new Promise((r) => setTimeout(r, 5));
    expect((await runOutbox(env, 'scheduled')).sent).toBe(0); // "second" may not overtake
    release();
    await slow;
    expect(sends(A).map((c) => c.params.text)).toEqual(['first', 'second']);
    // A failed message rescheduled for later does not hold the chat: the next one goes (no permanent block).
    mockTelegram.gate = null;
    await outboxStmt(db, 'notify', 'third', { chatId: A, text: 'third' }).run();
    t += 1;
    await outboxStmt(db, 'notify', 'fourth', { chatId: A, text: 'fourth' }).run();
    t += 1;
    mockTelegram.fail = (_m, p) => (p.text === 'third' ? new TelegramApiError('sendMessage', 'Bad Gateway', 502) : undefined);
    await runOutbox(env, 'scheduled');
    mockTelegram.fail = null;
    expect(sends(A).map((c) => c.params.text).filter((x) => x !== 'third')).toEqual(['first', 'second', 'fourth']);
    expect(q(`SELECT status, attempts FROM outbox WHERE dedupe_key = 'third'`)).toEqual({ status: 'pending', attempts: 1 });
  });

  it('a crashed run does not block its chat for longer than the 5-minute lease', async () => {
    const A = '8200000304';
    await outboxStmt(db, 'notify', 'x1', { chatId: A, text: 'x1' }).run();
    t += 1;
    await outboxStmt(db, 'notify', 'x2', { chatId: A, text: 'x2' }).run();
    t += 1;
    const lease = new Date(t + 5 * 60_000).toISOString();
    db.raw.prepare(`UPDATE outbox SET next_attempt_at = ?, sending_until = ? WHERE dedupe_key = 'x1'`).run(lease, lease);
    expect((await runOutbox(env, 'scheduled')).sent).toBe(0);
    t += 5 * 60_000 + 1;
    await runOutbox(env, 'scheduled');
    expect(sends(A).map((c) => c.params.text)).toEqual(['x1', 'x2']);
  });
});

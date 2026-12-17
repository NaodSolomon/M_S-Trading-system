// MC-INTEGRATION-007C (WO-220..225): two-way customer support. Mock Telegram transport and an isolated test database;
// no live calls. Covers the bot conversation (EN/AM, registration and payment stages), staff roles enforced on the
// server, delivery through the outbox (failure, unknown outcome, retry), idempotency, notes, assignment and reopening.
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { TelegramApiError } from '../../apps/worker/src/telegram/client.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, call, clock, command, lastButtons, lastReply, makeEnv, mockTelegram, press, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
import type { Env } from '../../apps/worker/src/core.ts';

const SUPPORT = '9000101';
const FINANCE = '9000102';
const VIEWER = '9000103';
const ROLES = { DASHBOARD_ROLES: `${SUPPORT}:support,${FINANCE}:finance,${VIEWER}:viewer`, SUPPORT_CONTACT: '@MS_Support_Test' };
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv({ ...ROLES, SUPPORT_TICKETS_ENABLED: 'true' })));

const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const all = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).all(...a) as T[];
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const say = (from: string, text: string) => webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from), first_name: 'Synthetic' } } });
const sentTo = (to: string) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === to);
const delivered = (to: string, text: string) => sentTo(to).filter((c) => String(c.params.text).includes(text)).length;

async function session(tgId: string) {
  const code = await createLoginCode(env.DB, tgId);
  const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, env);
  const cookie = r.headers.get('set-cookie')?.split(';')[0];
  expect(cookie, `login for ${tgId}`).toMatch(/^mc_dash=/);
  return cookie!;
}
const api = (cookie: string, method: string, path: string, body?: unknown) => call(env, method, `/dashboard/api/support${path}`, body, cookie);
const key = (s: string) => `key-${s}-0000`;
const A = '520017201'; // realistic-length ids: the dashboard shows only the last 4 digits
const B = '520017202';

async function registered(u: string, l: 'en' | 'am' = 'en') {
  await startIn(env, u, l);
  await tap(env, u, BUTTONS.register[l]);
  await tap(env, u, 'M_S Trading');
  await tap(env, u, BUTTONS.complete[l]);
}
async function writeSupport(u: string, text: string, l: 'en' | 'am' = 'en') {
  await command(env, u, '/support');
  expect(lastReply(u)).toContain(t(l, 'support_prompt'));
  await say(u, text);
}
const ticketOf = (u: string) => q<{ id: string; status: string; stage: string; language: string; unread_staff: number }>(`SELECT * FROM support_tickets WHERE telegram_user_id = ? ORDER BY created_at DESC, rowid DESC`, u);

describe('customer side (Telegram)', () => {
  it('is off unless enabled: Contact Support shows only the two official accounts, and the API does not exist', async () => {
    ({ env, db } = makeEnv(ROLES));
    await registered('7100');
    await command(env, '7100', '/support');
    expect(lastReply('7100')).toBe(t('en', 'support_official'));
    await say('7100', 'hello');
    expect(n('support_tickets')).toBe(0);
    expect((await api(await session(ADMIN), 'GET', '/tickets')).status).toBe(404);
    expect((await call(env, 'GET', '/dashboard/api/me', undefined, await session(ADMIN))).json).toMatchObject({ role: 'owner', analytics: true, support: false });
  });

  it('English customer during registration: the message becomes a ticket, with the contact line as fallback', async () => {
    await startIn(env, '7101', 'en');
    await tap(env, '7101', 'Register Now');
    await tap(env, '7101', 'M_S Trading');
    await press(env, '7101', 'n:support');
    expect(lastReply('7101')).toContain(t('en', 'support_prompt'));
    expect(lastReply('7101')).toContain('@MS_Support_Test');
    await say('7101', 'How many sessions per week?');
    expect(lastReply('7101')).toContain(t('en', 'support_sent'));
    const tk = ticketOf('7101');
    expect(tk).toMatchObject({ status: 'open', stage: 'registration', language: 'en', unread_staff: 1 });
    expect(q('SELECT author_kind, body FROM support_messages WHERE ticket_id = ?', tk.id)).toEqual({ author_kind: 'customer', body: 'How many sessions per week?' });
    // One message per press: the next text is an ordinary message again.
    await say('7101', 'second line');
    expect(n('support_messages')).toBe(1);
    expect(lastReply('7101')).toContain(t('en', 'not_understood'));
  });

  it('Amharic customer during payment: the text is never taken as a reference and the payment step survives', async () => {
    await registered('7102', 'am');
    await tap(env, '7102', BUTTONS.receipt.am);
    await tap(env, '7102', 'CBE');
    const step = q<{ step: string }>('SELECT step FROM bot_flows WHERE telegram_user_id = ?', '7102').step;
    await writeSupport('7102', 'FT26ABCDEF12', 'am'); // looks like a reference on purpose
    expect(lastReply('7102')).toContain(t('am', 'support_sent'));
    expect(n('payment_claims')).toBe(0);
    expect(q<{ step: string }>('SELECT step FROM bot_flows WHERE telegram_user_id = ?', '7102').step).toBe(step);
    expect(ticketOf('7102')).toMatchObject({ stage: 'payment', language: 'am' });
  });

  it('any other button, command or file ends the support message state', async () => {
    await registered('7103');
    await command(env, '7103', '/support');
    await command(env, '7103', '/status');
    await say('7103', 'not for support');
    await press(env, '7103', 'n:support');
    await press(env, '7103', 'n:menu');
    await say('7103', 'still not for support');
    await command(env, '7103', '/support');
    await press(env, '7103', 'n:scancel');
    await say('7103', 'cancelled');
    expect(n('support_messages')).toBe(0);
    // A forgotten press expires after 15 minutes.
    await command(env, '7103', '/support');
    clock.now = () => Date.parse('2026-12-11T09:16:00.000Z');
    await say('7103', 'late');
    expect(n('support_messages')).toBe(0);
  });

  it('limits a customer to 10 support messages an hour', async () => {
    await registered('7104');
    for (let i = 0; i < 10; i++) await writeSupport('7104', `message ${i}`);
    await writeSupport('7104', 'one too many');
    expect(lastReply('7104')).toContain(t('en', 'support_limit'));
    expect(n('support_messages')).toBe(10);
    expect(n('support_tickets')).toBe(1);
  });
});

describe('staff side (dashboard)', () => {
  it('replies reach the right customer in their language; notes never leave the dashboard', async () => {
    await registered(A, 'am');
    await registered(B, 'en');
    await writeSupport(A, 'ሰላም፣ ክፍያ ፈጽሜያለሁ', 'am');
    await writeSupport(B, 'Where is my invite?');
    const staff = await session(SUPPORT);
    const list = (await api(staff, 'GET', '/tickets')).json as { tickets: { id: string; unread_staff: number; id_tail: string; preview: string }[] };
    expect(list.tickets).toHaveLength(2);
    const a = ticketOf(A).id;
    const b = ticketOf(B).id;

    const detail = (await api(staff, 'GET', `/tickets/${a}`)).json as Record<string, unknown> & { messages: { body: string }[] };
    expect(detail.messages.map((m) => m.body)).toEqual(['ሰላም፣ ክፍያ ፈጽሜያለሁ']); // only this ticket's messages
    const text = JSON.stringify(detail);
    expect(text).not.toContain(A); // the full Telegram id is not shown, only its last 4 digits
    expect(text).toContain('"id_tail":"7201"');
    expect(text).not.toMatch(/reference|payer|amount_minor/);
    expect(detail.context).toMatchObject({ enrollment: { status: 'pending_payment', feeMinor: 315000 }, latestClaim: null });

    expect((await api(staff, 'POST', `/tickets/${a}/read`)).status).toBe(200);
    expect(ticketOf(A).unread_staff).toBe(0);
    expect((await api(staff, 'POST', `/tickets/${a}/note`, { body: 'Checked: no claim yet <internal>', key: key('n1') })).status).toBe(200);
    expect((await api(staff, 'POST', `/tickets/${a}/reply`, { body: 'Please send your receipt <b>here</b>', key: key('r1') })).status).toBe(200);
    expect((await api(staff, 'POST', `/tickets/${b}/reply`, { body: 'Your invite is on its way', key: key('r2') })).status).toBe(200);
    expect(n(`outbox WHERE kind = 'support_reply'`)).toBe(2);
    await processOutbox(env);

    const toA = sentTo(A).at(-1)!.params;
    expect(toA.text).toBe(t('am', 'support_reply', { reply: 'Please send your receipt <b>here</b>' }));
    expect(String(toA.text)).toContain('&lt;b&gt;here&lt;/b&gt;'); // staff text is escaped, never Telegram markup
    expect(lastButtons(A)).toEqual([[BUTTONS.support_reply.am, 'n:sreply']]);
    expect(String(sentTo(B).at(-1)!.params.text)).toContain('Your invite is on its way');
    expect(mockTelegram.calls.some((c) => String(c.params.text ?? '').includes('Checked: no claim yet'))).toBe(false);
    expect(ticketOf(A).status).toBe('waiting_customer');
    expect(all(`SELECT status FROM outbox WHERE kind = 'support_reply'`).map((r) => r.status)).toEqual(['sent', 'sent']);
    expect(n(`audit_log WHERE action IN ('support_reply', 'support_note') AND actor = ?`, `tg:${SUPPORT}`)).toBe(3);

    // The customer answers with Reply; it joins the same ticket and is unread again.
    await tap(env, A, BUTTONS.support_reply.am);
    await say(A, 'እሺ፣ አመሰግናለሁ');
    expect(ticketOf(A)).toMatchObject({ id: a, status: 'open', unread_staff: 1 });
    // Even a forged outbox row for a note is not delivered.
    const noteId = q<{ id: string }>(`SELECT id FROM support_messages WHERE author_kind = 'note'`).id;
    db.raw.prepare(`INSERT INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at) VALUES ('o_forged', 'support_reply', 'forged', ?, '2000-01-01', '2000-01-01')`).run(JSON.stringify({ messageId: noteId }));
    await processOutbox(env);
    expect(q('SELECT status FROM outbox WHERE id = ?', 'o_forged')).toEqual({ status: 'skipped' });
  });

  it('a resubmitted reply (same key) is stored and sent once', async () => {
    await registered('7203');
    await writeSupport('7203', 'help');
    const staff = await session(ADMIN);
    const id = ticketOf('7203').id;
    const body = { body: 'Answer once', key: key('same') };
    const [r1, r2] = await Promise.all([api(staff, 'POST', `/tickets/${id}/reply`, body), api(staff, 'POST', `/tickets/${id}/reply`, body)]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect((await api(staff, 'POST', `/tickets/${id}/reply`, body)).json).toMatchObject({ duplicate: true });
    await processOutbox(env);
    expect(n(`support_messages WHERE author_kind = 'staff'`)).toBe(1);
    expect(sentTo('7203').filter((c) => String(c.params.text).includes('Answer once'))).toHaveLength(1);
  });

  it('failed delivery retries; an unknown outcome waits for staff, who may send again', async () => {
    await registered('7204');
    await writeSupport('7204', 'help');
    const staff = await session(SUPPORT);
    const id = ticketOf('7204').id;
    await api(staff, 'POST', `/tickets/${id}/reply`, { body: 'First answer', key: key('f1') });
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && p.chat_id === '7204' ? new TelegramApiError(m, 'Bad Gateway', 502) : undefined);
    await processOutbox(env);
    expect(q(`SELECT status, attempts FROM outbox WHERE kind = 'support_reply'`)).toEqual({ status: 'pending', attempts: 1 });
    mockTelegram.fail = null;
    clock.now = () => Date.parse('2026-12-11T09:03:00.000Z');
    await processOutbox(env);
    expect(q(`SELECT status FROM outbox WHERE kind = 'support_reply'`)).toEqual({ status: 'sent' });

    await api(staff, 'POST', `/tickets/${id}/reply`, { body: 'Second answer', key: key('f2') });
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && p.chat_id === '7204' ? new Error('network reset') : undefined);
    await processOutbox(env);
    const second = q<{ id: string }>(`SELECT id FROM support_messages WHERE body = 'Second answer'`).id;
    expect(q(`SELECT status FROM outbox WHERE dedupe_key = ?`, `support:${second}`)).toEqual({ status: 'ambiguous' });
    mockTelegram.fail = null;
    expect(delivered('7204', 'Second answer')).toBe(1); // the one attempt whose outcome is unknown (the mock records it)
    clock.now = () => Date.parse('2026-12-11T10:00:00.000Z');
    await processOutbox(env); // not re-sent on its own
    expect(delivered('7204', 'Second answer')).toBe(1);
    const detail = (await api(staff, 'GET', `/tickets/${id}`)).json as { messages: { body: string; delivery: string | null }[] };
    expect(detail.messages.map((m) => m.delivery)).toEqual([null, 'sent', 'ambiguous']);
    expect((await api(staff, 'POST', `/messages/${second}/retry`)).status).toBe(200);
    expect((await api(staff, 'POST', `/messages/${second}/retry`)).status).toBe(409); // already queued
    await processOutbox(env);
    expect(delivered('7204', 'Second answer')).toBe(2);
    expect(n(`audit_log WHERE action = 'support_reply_retry'`)).toBe(1);
  });

  it('assignment, priority, resolve and reopen', async () => {
    await registered('7205');
    await writeSupport('7205', 'first problem');
    const owner = await session(ADMIN);
    const first = ticketOf('7205').id;
    expect((await api(owner, 'GET', '/staff')).json).toEqual({ staff: [ADMIN, SUPPORT] });
    expect((await api(owner, 'POST', `/tickets/${first}`, { assignedTo: FINANCE })).json).toEqual({ error: 'not_support_staff' });
    expect((await api(owner, 'POST', `/tickets/${first}`, { assignedTo: SUPPORT, priority: 'high' })).status).toBe(200);
    expect((await api(owner, 'POST', `/tickets/${first}`, {})).status).toBe(400);
    expect((await api(owner, 'POST', `/tickets/${first}`, { status: 'resolved' })).status).toBe(200);
    expect(q('SELECT assigned_to, priority, status FROM support_tickets WHERE id = ?', first)).toEqual({ assigned_to: SUPPORT, priority: 'high', status: 'resolved' });
    expect((await api(owner, 'POST', `/tickets/${first}/reply`, { body: 'late', key: key('late') })).json).toEqual({ error: 'ticket_resolved' });
    // The customer writes again: a new ticket; the old one cannot be reopened while the new one is open.
    await writeSupport('7205', 'new problem');
    const second = ticketOf('7205').id;
    expect(second).not.toBe(first);
    expect((await api(owner, 'POST', `/tickets/${first}`, { status: 'open' })).json).toEqual({ error: 'customer_has_open_ticket' });
    expect((await api(owner, 'POST', `/tickets/${second}`, { status: 'resolved' })).status).toBe(200);
    expect((await api(owner, 'POST', `/tickets/${first}`, { status: 'open' })).status).toBe(200);
    expect(q('SELECT status, resolved_at FROM support_tickets WHERE id = ?', first)).toEqual({ status: 'open', resolved_at: null });
    expect((await api(owner, 'GET', '/tickets?status=resolved')).json).toMatchObject({ tickets: [{ id: second }] });
    expect((await api(owner, 'GET', '/tickets?q=new%20problem&status=all')).json).toMatchObject({ tickets: [{ id: second }] });
    expect((await api(owner, 'GET', '/tickets?q=%25&status=all')).json).toEqual({ tickets: [] }); // wildcards are literal
    expect(n(`audit_log WHERE action = 'support_ticket_update'`)).toBe(4); // refused changes are not recorded as made
  });
});

describe('roles and access (WO-223)', () => {
  it('support agents get support only; finance and viewers get analytics only; nobody else gets in', async () => {
    await registered('7301');
    await writeSupport('7301', 'help');
    const id = ticketOf('7301').id;
    const support = await session(SUPPORT);
    const finance = await session(FINANCE);
    const viewer = await session(VIEWER);
    const me = (c: string) => call(env, 'GET', '/dashboard/api/me', undefined, c).then((r) => r.json);
    expect(await me(support)).toEqual({ role: 'support', analytics: false, support: true, customers: true, cbeReview: false, cbeSwitch: false, actor: `tg:${SUPPORT}`, testing: false, sessionExpiresAt: expect.any(String) }); // 030: the page knows its own reviewer id; 033J: and when its server session ends; 034A: Testing tools hidden (not the owner)
    expect(await me(finance)).toEqual({ role: 'finance', analytics: true, support: false, customers: false, cbeReview: false, cbeSwitch: false, actor: `tg:${FINANCE}`, testing: false, sessionExpiresAt: expect.any(String) });
    expect(await me(viewer)).toEqual({ role: 'viewer', analytics: true, support: false, customers: false, cbeReview: false, cbeSwitch: false, actor: `tg:${VIEWER}`, testing: false, sessionExpiresAt: expect.any(String) });

    for (const path of ['/dashboard/api/analytics', '/dashboard/api/operations', '/dashboard/api/reports', '/dashboard/api/export.csv']) {
      expect((await call(env, 'GET', path, undefined, support)).status, path).toBe(403);
      expect((await call(env, 'GET', path, undefined, finance)).status, path).toBe(200);
    }
    for (const c of [finance, viewer]) {
      expect((await api(c, 'GET', '/tickets')).status).toBe(403);
      expect((await api(c, 'GET', `/tickets/${id}`)).status).toBe(403);
      expect((await api(c, 'POST', `/tickets/${id}/reply`, { body: 'x', key: key('x') })).status).toBe(403);
    }
    expect((await api('mc_dash=' + 'a'.repeat(64), 'GET', '/tickets')).status).toBe(401);
    expect(n(`audit_log WHERE action = 'dashboard_forbidden'`)).toBeGreaterThan(0);
    expect(n(`support_messages WHERE author_kind = 'staff'`)).toBe(0);

    // A support agent is not a bot admin: payment and admin commands stay closed.
    await command(env, SUPPORT, '/approve c_any reason');
    expect(lastReply(SUPPORT)).toContain(t('en', 'not_understood'));
    expect(n(`audit_log WHERE action = 'admin_denied' AND actor = ?`, `tg:${SUPPORT}`)).toBe(1);
  });

  it('writes need a JSON body (no cross-site form posts) and valid input', async () => {
    await registered('7302');
    await writeSupport('7302', 'help');
    const id = ticketOf('7302').id;
    const staff = await session(SUPPORT);
    const form = await app.request(`/dashboard/api/support/tickets/${id}/reply`, { method: 'POST', headers: { cookie: staff, 'content-type': 'application/x-www-form-urlencoded' }, body: 'body=hi&key=key-form-0000' }, env);
    expect(form.status).toBe(415);
    expect((await api(staff, 'POST', `/tickets/${id}/reply`, { body: '   ', key: key('blank') })).status).toBe(400);
    expect((await api(staff, 'POST', `/tickets/${id}/reply`, { body: 'x'.repeat(3501), key: key('long') })).status).toBe(400);
    expect((await api(staff, 'POST', `/tickets/${id}/reply`, { body: 'ok', key: 'short' })).status).toBe(400);
    expect((await api(staff, 'POST', `/tickets/${id}/reply`, { body: 'ok', key: key('extra'), author_kind: 'customer' })).status).toBe(400);
    expect((await api(staff, 'GET', '/tickets?status=bogus')).status).toBe(400);
    expect((await api(staff, 'GET', '/tickets/st_missing')).status).toBe(404);
    expect(n(`support_messages WHERE author_kind = 'staff'`)).toBe(0);
  });
});

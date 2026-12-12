// Customer and admin bot behaviour on the mock transport (MC-INTEGRATION-003: WO-023/024/025).
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, call, command, enroll, inviteLinkFor, joinRequest, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, webhook } from '../helpers/env.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv({ PUBLIC_BASE_URL: 'https://enroll.example.test/' })));

const q = <T = Record<string, unknown>>(sql: string, ...args: (string | number)[]) => db.raw.prepare(sql).get(...args) as T;
const count = (sql: string, ...args: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...args).n;
const USER = '7000000001';
const OTHER = '7000000002';

async function paidEnrollment(tgId = USER) {
  const e = await enroll(env, tgId);
  const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B7654321', amountMinor: 330000 }, e.cookie);
  await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} statement line checked, payer matches`);
  await processOutbox(env);
  return String(e.json.enrollmentId);
}

describe('customer commands', () => {
  it('/start: brand welcome, one unique bot user, and the source question when no source is known', async () => {
    await command(env, USER, '/start');
    const text = lastReply(USER);
    expect(text).toMatch(/^Welcome to M_S Trading\./);
    expect(text).toContain('Fee: 3,300 ETB, or 3,000 ETB with a partner discount.');
    expect(text).toContain('How did you hear about our Trading Masterclass?');
    expect(lastButtons(USER).map(([l]) => l)).toEqual(['Influencer 2', 'M_S Trading']);
    await command(env, USER, '/start');
    expect(count('participants')).toBe(1); // repeated /start: still one user
    expect(count('enrollments')).toBe(0);
  });

  it('Flow A: a valid affiliate link fixes the source and the 3,000 ETB fee with no question', async () => {
    await command(env, USER, '/start ref_creator');
    expect(lastReply(USER)).toMatch(/Referral code CREATOR recognised/);
    expect(lastReply(USER)).toContain('Your enrollment fee: 3,000 ETB (includes the 300 ETB partner discount)');
    expect(lastReply(USER)).toContain('Next: send /register to register.');
    expect(lastReply(USER)).not.toContain('enroll.example.test'); // the website is optional: never required by the bot
    expect(lastButtons(USER)).toEqual([]);
    expect(q(`SELECT acquisition_source, attribution_method, attribution_affiliate_id FROM participants`)).toEqual({ acquisition_source: 'influencer1', attribution_method: 'affiliate_link', attribution_affiliate_id: 'aff1' });
    // Invalid code: no discount, the question is asked instead.
    await command(env, OTHER, '/start ref_BOGUS');
    expect(lastReply(OTHER)).toMatch(/not valid, so no referral was recorded/);
    expect(lastReply(OTHER)).toContain('How did you hear');
    await command(env, OTHER, '/start ref_<script>');
    expect(lastReply(OTHER)).not.toContain('<script>');
    expect(count('enrollments')).toBe(0);
  });

  it('enrollment closed: fee shown, no registration steps', async () => {
    ({ env, db } = makeEnv({ PAYMENT_FLOW_ENABLED: 'false' }));
    await command(env, USER, '/start ref_creator');
    expect(lastReply(USER)).toMatch(/Enrollment is not open yet/);
    expect(lastReply(USER)).not.toMatch(/send \/register/);
  });

  it('/status follows the enrollment: none, incomplete, verifying, confirmed, admitted', async () => {
    await command(env, USER, '/status');
    expect(lastReply(USER)).toMatch(/not registered yet/);
    const e = await enroll(env, USER);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toMatch(/Registered, payment not submitted yet/);
    const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B7654321', amountMinor: 330000 }, e.cookie);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toMatch(/\*{8}4321 \(CBE\) received and being verified/);
    await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} statement line checked, payer matches`);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toMatch(/Payment confirmed\.\nYour personal join link is being prepared/);
    await processOutbox(env);
    const link = inviteLinkFor(USER)!;
    expect(lastReply(USER)).toMatch(/^M_S Trading: your enrollment is confirmed/);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toMatch(/join link was sent in this chat/);
    await joinRequest(env, USER, link);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toMatch(/admitted to the course chat/);
    // Another account only ever sees its own (empty) record.
    await command(env, OTHER, '/status');
    expect(lastReply(OTHER)).toMatch(/not registered yet/);
  });

  it('help, support, unknown commands and plain text get friendly answers', async () => {
    await command(env, USER, '/help');
    expect(lastReply(USER)).toMatch(/\/pay: submit your payment reference[\s\S]*\/status: your enrollment/);
    expect(lastReply(USER)).not.toMatch(/approve/);
    await command(env, USER, '/support');
    expect(lastReply(USER)).toMatch(/^Support: contact M_S Trading/);
    await command(env, USER, '/whatever');
    expect(lastReply(USER)).toMatch(/^Unknown command\./);
    await webhook(env, { message: { text: 'hello', chat: { id: Number(USER), type: 'private' }, from: { id: Number(USER) } } });
    expect(lastReply(USER)).toMatch(/only understand commands/);
  });
});

describe('admin security', () => {
  it('forwarded admin commands, group commands and bot senders are never executed', async () => {
    await webhook(env, { message: { text: '/paircode', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN) }, forward_origin: { type: 'user', date: 1 } } });
    expect(lastReply(ADMIN)).toMatch(/Forwarded messages are not processed/);
    await webhook(env, { message: { text: '/paircode', chat: { id: -100555, type: 'supergroup' }, from: { id: Number(ADMIN) } } });
    await webhook(env, { message: { text: '/paircode', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN), is_bot: true } } });
    expect(count('pairing_codes')).toBe(0);
    expect(mockTelegram.calls.filter((c) => String(c.params.chat_id) === '-100555')).toHaveLength(0);
  });

  it('callback queries other than the questionnaire are answered but never acted on', async () => {
    const before = count('audit_log');
    await webhook(env, { callback_query: { id: 'cb1', from: { id: Number(ADMIN) }, data: '/revoke_access e_x because' } });
    expect(mockTelegram.calls.at(-1)).toMatchObject({ method: 'answerCallbackQuery', params: { callback_query_id: 'cb1' } });
    expect(count('audit_log')).toBe(before);
  });

  it('non-admins cannot use the new admin commands and leak nothing', async () => {
    const eid = await paidEnrollment();
    for (const cmd of ['/participant ' + USER, `/enrollment ${eid}`, `/revoke_access ${eid} trying to escalate`, '/health']) {
      await command(env, OTHER, cmd);
      expect(lastReply(OTHER)).toMatch(/^Unknown command\./);
      expect(lastReply(OTHER)).not.toContain(USER);
    }
    expect(count(`audit_log WHERE action = 'admin_denied'`)).toBe(4);
    expect(q(`SELECT status FROM entitlements`)).toEqual({ status: 'active' });
  });

  it('admin lookups, health and access revocation with reason', async () => {
    const eid = await paidEnrollment();
    const link = inviteLinkFor(USER)!;
    await command(env, ADMIN, `/participant ${USER}`);
    expect(lastReply(ADMIN)).toMatch(new RegExp(`Enrollment ${eid} \\[paid\\] 3,300 ETB direct`));
    expect(lastReply(ADMIN)).toMatch(/Source: client_ads \(self_reported\)/);
    await command(env, ADMIN, `/enrollment ${eid}`);
    expect(lastReply(ADMIN)).toMatch(/Claim c_\w+ cbe ref \*{8}4321 3,300 ETB \[approved\]/);
    expect(lastReply(ADMIN)).toMatch(/entitlement active; invites 1 \(latest active\); joined no/);
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toMatch(/^Database: OK\nTelegram mode: mock/);
    await command(env, ADMIN, '/help');
    expect(lastReply(ADMIN)).toMatch(/\/revoke_access[\s\S]*Customer commands/);

    await command(env, ADMIN, `/revoke_access ${eid} short`);
    expect(lastReply(ADMIN)).toMatch(/^Usage/);
    await command(env, ADMIN, `/revoke_access ${eid} chargeback dispute confirmed by owner`);
    expect(lastReply(ADMIN)).toMatch(/^Access revoked/);
    expect(q(`SELECT status FROM entitlements`)).toEqual({ status: 'revoked' });
    expect(q(`SELECT status FROM enrollments`)).toEqual({ status: 'paid' });
    expect(count(`audit_log WHERE action = 'access_revoked' AND actor = 'admin:${ADMIN}'`)).toBe(1);
    await processOutbox(env);
    expect(mockTelegram.calls.some((c) => c.method === 'revokeChatInviteLink' && c.params.invite_link === link)).toBe(true);
    // The revoked invite can no longer be used, even by the rightful user.
    await joinRequest(env, USER, link);
    expect(mockTelegram.calls.at(-1)).toMatchObject({ method: 'declineChatJoinRequest', params: { user_id: USER } });
    expect(count('joins')).toBe(0);
    await command(env, USER, '/link');
    expect(lastReply(USER)).toMatch(/No active enrollment/);
    // Repeat is a no-op.
    await command(env, ADMIN, `/revoke_access ${eid} chargeback dispute confirmed by owner`);
    expect(lastReply(ADMIN)).toMatch(/nothing changed/);
  });

  it('a replayed update is processed once', async () => {
    const u = { update_id: 424242, message: { text: '/paircode', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN) } } };
    const headers = { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' };
    await call(env, 'POST', '/telegram/webhook', u, undefined, headers);
    const again = await call(env, 'POST', '/telegram/webhook', u, undefined, headers);
    expect(again.json).toMatchObject({ duplicate: true });
    expect(count('pairing_codes')).toBe(1);
  });
});

describe('brand assets', () => {
  it('serves the logo and favicon as PNG and references them from the page', async () => {
    const { app } = await import('../../apps/worker/src/index.ts');
    for (const path of ['/brand/logo.png', '/favicon.png']) {
      const res = await app.request(path, {}, env);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(new Uint8Array(await res.arrayBuffer()).slice(1, 4)).toEqual(new Uint8Array([0x50, 0x4e, 0x47]));
    }
    const page = await (await app.request('/', {}, env)).text();
    expect(page).toContain('src="/brand/logo.png"');
    expect(page).toContain('M_S Trading');
  });
});

// Customer and admin bot behaviour on the mock transport (MC-INTEGRATION-003: WO-023/024/025).
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, call, command, enroll, inviteLinkFor, joinRequest, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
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
  const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B7654321', amountMinor: 315000 }, e.cookie);
  await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} 3150 statement line checked, payer matches`);
  await processOutbox(env);
  return String(e.json.enrollmentId);
}

describe('customer commands', () => {
  it('/start: bilingual welcome first, then the question in the chosen language; one unique bot user; no price before the source', async () => {
    await command(env, USER, '/start');
    expect(lastReply(USER)).toBe('Welcome to M_S Trading!\nእንኳን ወደ M_S Trading በደህና መጡ!\n\nPlease select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።');
    expect(lastButtons(USER).map(([l]) => l)).toEqual(['አማርኛ', 'English']);
    expect(q(`SELECT language FROM participants`)).toEqual({ language: null }); // never chosen for the customer
    await tap(env, USER, 'English');
    const text = lastReply(USER);
    expect(text).toBe(t('en', 'direct_welcome'));
    expect(text.split('\n\n').at(-1)).toBe('📍 How did you hear about our masterclass?'); // the question reveals no price or discount
    expect(text).not.toMatch(/ETB|cannot be changed/i);
    expect(lastButtons(USER).map(([l]) => l)).toEqual(['Bertemios', 'M_S Trading']); // 007C WO-209 default name
    await command(env, USER, '/start'); // saved language: no second language prompt
    expect(lastReply(USER)).toContain('How did you hear about our masterclass?');
    expect(count('participants')).toBe(1);
    expect(count('enrollments')).toBe(0);
  });

  it('Flow A: a valid affiliate link is recorded before the language step and shows only the 3,000 ETB fee', async () => {
    await command(env, USER, '/start ref_creator');
    expect(q(`SELECT acquisition_source, attribution_method, attribution_affiliate_id FROM participants`)).toEqual({ acquisition_source: 'influencer1', attribution_method: 'affiliate_link', attribution_affiliate_id: 'aff1' });
    await tap(env, USER, 'አማርኛ');
    expect(lastReply(USER)).toBe(`${t('am', 'affiliate_welcome')}\n\n${t('am', 'fee_discount', { standard_fee: '3,300', discount: '300', fee: '3,000' })}`); // EN-04, founder Amharic
    expect(lastButtons(USER).map(([l]) => l)).toEqual(['አሁን ይመዝገቡ', 'ስለ ማስተርክላሱ', 'ድጋፍ ያግኙ']);
    expect(lastReply(USER)).not.toMatch(/CREATOR|3,150|enroll\.example\.test/); // no code, no other price, no website
    // Invalid code: no discount, no code echoed; the question follows (M34).
    await startIn(env, OTHER, 'en', 'ref_BOGUS');
    expect(lastReply(OTHER)).toContain('We could not recognize that link. How did you hear about our masterclass?');
    await command(env, OTHER, '/start ref_<script>');
    expect(lastReply(OTHER)).not.toContain('<script>');
    expect(count('enrollments')).toBe(0);
  });

  it('enrollment closed: the fee is shown with a closed notice; registration fixes no price', async () => {
    ({ env, db } = makeEnv({ PAYMENT_FLOW_ENABLED: 'false' }));
    await startIn(env, USER, 'en', 'ref_creator');
    expect(lastReply(USER)).toContain('Registration is not open at the moment.');
    await tap(env, USER, 'Register Now');
    expect(lastReply(USER)).toMatch(/^⌛ Registration is not open/);
    expect(count('enrollments')).toBe(0);
  });

  it('/status follows the enrollment: none, registered, verifying, confirmed, invited, admitted', async () => {
    await command(env, USER, '/status');
    expect(lastReply(USER)).toBe('📍 You have not registered yet.');
    const e = await enroll(env, USER);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toMatch(/^🎉 Your registration has been completed\.\n\nEnrollment ID: <code>\*+\w{4}<\/code>\n\nEnrollment fee: <b><s>3,300 birr<\/s> ➔ 3,150 birr<\/b>/);
    const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B7654321', amountMinor: 315000 }, e.cookie);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toBe('⌛ We have received your payment details and are waiting to confirm the transaction.');
    await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} 3150 statement line checked, payer matches`);
    // Status before the queued invitation job ran: the link is created now and sent with EN-31 (no "preparing" message).
    await command(env, USER, '/status');
    const link = inviteLinkFor(USER)!;
    expect(lastReply(USER)).toMatch(/^🎉 Your payment has been verified\. Welcome to <b>2027 The Elite Circle Masterclass<\/b>!/);
    expect(lastReply(USER)).toContain('Your invitation expires on <b>12/12/2026 12:00</b> (Addis Ababa time).'); // 24 h after T0, UTC+3
    expect(lastButtons(USER)[0]).toEqual(['Join Masterclass', link]);
    // The queued job finds the link already announced: no second success message, no second link.
    const sent = mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === USER).length;
    await processOutbox(env);
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === USER).length).toBe(sent);
    expect(mockTelegram.calls.filter((c) => c.method === 'createChatInviteLink')).toHaveLength(1);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toBe('🎟 Your payment has been verified. Open your personal invitation and select <b>Request to join</b>.'); // EN-32
    expect(lastButtons(USER)[0]).toEqual(['Join Masterclass', link]);
    await joinRequest(env, USER, link);
    await command(env, USER, '/status');
    expect(lastReply(USER)).toBe('🎉 Welcome back! Your enrollment is confirmed, and you have joined the masterclass community.');
    // Another account only ever sees its own (empty) record.
    await command(env, OTHER, '/status');
    expect(lastReply(OTHER)).toBe('📍 You have not registered yet.');
  });

  it('help (main menu), support, unknown commands and plain text get friendly, button-led answers', async () => {
    await startIn(env, USER);
    await command(env, USER, '/help');
    expect(lastReply(USER)).toMatch(/^📍 How can we help\?/);
    expect(lastReply(USER)).not.toMatch(/approve|\//);
    expect(lastButtons(USER).map(([l]) => l)).toEqual(['Register Now', 'About the Masterclass', 'Contact Support', 'Change Language']);
    await command(env, USER, '/support');
    expect(lastReply(USER)).toContain('@M_STrading_MASTERCLASS');
    await command(env, USER, '/whatever');
    expect(lastReply(USER)).toBe('Sorry, I did not understand that. Please use the buttons below.');
    // Plain text before the source question is answered re-asks it, with its two buttons, instead of a dead end.
    await webhook(env, { message: { text: 'hello', chat: { id: Number(USER), type: 'private' }, from: { id: Number(USER) } } });
    expect(lastReply(USER)).toBe('Sorry, I did not understand that. Please use the buttons below.\n\n📍 How did you hear about our masterclass?');
    expect(lastButtons(USER)).toHaveLength(2);
    ({ env, db } = makeEnv({ SUPPORT_CONTACT: '@support_synthetic' }));
    await command(env, USER, '/support');
    expect(lastReply(USER)).toContain('@M_STrading2'); // the two official accounts, not SUPPORT_CONTACT
  });
});

describe('admin security', () => {
  it('forwarded admin commands, group commands and bot senders are never executed', async () => {
    await webhook(env, { message: { text: '/paircode', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN) }, forward_origin: { type: 'user', date: 1 } } });
    expect(lastReply(ADMIN)).toMatch(/^Forwarded messages are not processed/);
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

  it('WO-167: /affiliate_links builds the link from the active code in the database; that exact link attributes Influencer 1', async () => {
    env.TELEGRAM_BOT_USERNAME = '@ms_test_bot';
    await command(env, ADMIN, '/affiliate_links');
    const link = /https:\/\/t\.me\/ms_test_bot\?start=(ref_[A-Za-z0-9_-]+)/.exec(lastReply(ADMIN));
    expect(link?.[1]).toBe('ref_CREATOR'); // the seeded (synthetic) active code; production uses the founder's code
    await command(env, USER, `/start ${link![1]}`);
    expect(q(`SELECT attribution_method, attribution_affiliate_id FROM participants`)).toEqual({ attribution_method: 'affiliate_link', attribution_affiliate_id: 'aff1' });
    db.raw.prepare(`UPDATE affiliates SET active = 0`).run();
    await command(env, ADMIN, '/affiliate_links');
    expect(lastReply(ADMIN)).toBe('No active affiliate link.'); // an inactive code is never offered
  });

  it('non-admins cannot use the new admin commands and leak nothing', async () => {
    const eid = await paidEnrollment();
    for (const cmd of ['/participant ' + USER, `/enrollment ${eid}`, `/revoke_access ${eid} trying to escalate`, '/health', '/affiliate_links']) {
      await command(env, OTHER, cmd);
      expect(lastReply(OTHER)).toMatch(/^Sorry, I did not understand that/);
      expect(lastReply(OTHER)).not.toContain(USER);
    }
    expect(count(`audit_log WHERE action = 'admin_denied'`)).toBe(5);
    expect(q(`SELECT status FROM entitlements`)).toEqual({ status: 'active' });
  });

  it('admin lookups, health and access revocation with reason', async () => {
    const eid = await paidEnrollment();
    const link = inviteLinkFor(USER)!;
    await command(env, ADMIN, `/participant ${USER}`);
    expect(lastReply(ADMIN)).toMatch(new RegExp(`Enrollment ${eid} \\[paid\\] 3,150 ETB direct`));
    expect(lastReply(ADMIN)).toMatch(/Source: client_ads \(self_reported\)/);
    await command(env, ADMIN, `/enrollment ${eid}`);
    expect(lastReply(ADMIN)).toMatch(/Claim c_\w+ cbe ref \*{8}4321 3,150 ETB \[approved\]/);
    expect(lastReply(ADMIN)).toMatch(/entitlement active; invites 1 \(latest active\); joined no/);
    // Support can look an enrollment up by the last characters the customer sees (M02 shows them masked).
    await command(env, ADMIN, `/enrollment ${eid.slice(-4)}`);
    expect(lastReply(ADMIN)).toMatch(new RegExp(`^Enrollment ${eid} \\[paid\\]`));
    await command(env, ADMIN, '/enrollment zzzz');
    expect(lastReply(ADMIN)).toMatch(/^No enrollment found/);
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toMatch(/^⚙️ <b>System Status<\/b>\n\nDatabase: Connected\nTelegram: Simulated\n/);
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
    expect(lastReply(USER)).toBe('⚠️ Your masterclass access is not active. Please contact support.');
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
  it('serves the logo and favicon as PNG (dashboard); the root only redirects to the dashboard (website removed, WO-098)', async () => {
    const { app } = await import('../../apps/worker/src/index.ts');
    for (const path of ['/brand/logo.png', '/favicon.png']) {
      const res = await app.request(path, {}, env);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(new Uint8Array(await res.arrayBuffer()).slice(1, 4)).toEqual(new Uint8Array([0x50, 0x4e, 0x47]));
    }
    const root = await app.request('/', {}, env);
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/dashboard');
  });
});

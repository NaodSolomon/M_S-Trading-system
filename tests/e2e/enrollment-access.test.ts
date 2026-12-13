// Synthetic local vertical slice: enrollment -> claim -> manual review -> invite -> identity-bound join.
// Telegram is the in-process mock transport; nothing here touches a real chat, bank or device.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN,
  CHAT_ID,
  T0,
  call,
  clock,
  command,
  enroll,
  inviteLinkFor,
  joinRequest,
  lastReply,
  makeEnv,
  mockTelegram,
  processOutbox,
  telegramLogin,
  webhook,
} from '../helpers/env.ts';
import { approveWithCredit } from '../../apps/worker/src/payments/index.ts';
import { TelegramApiError } from '../../apps/worker/src/telegram/client.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv()));

const q = <T = Record<string, unknown>>(sql: string, ...args: (string | number)[]) => db.raw.prepare(sql).get(...args) as T;
const count = (sql: string, ...args: (string | number)[]) => (q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...args)).n;

async function claim(cookie: string, reference: string, amountMinor: number, provider = 'cbe') {
  return call(env, 'POST', '/api/claims', { provider, reference, amountMinor }, cookie);
}

describe('direct enrollment with manual statement approval', () => {
  it('runs end to end and admits only the right account', async () => {
    const e = await enroll(env, '7000000001');
    expect(e.status).toBe(200);
    expect(e.json).toMatchObject({ priceMinor: 330000, discounted: false, status: 'pending_payment', alreadyEnrolled: false });

    const c = await claim(e.cookie!, 'ft00a1234567', 330000);
    expect(c.status).toBe(201);
    expect(c.json.outcome).toBe('awaiting_credit');
    const claimId = String(c.json.claimId);

    // Approval without a reason is refused; with reason it allocates from the statement.
    await command(env, ADMIN, `/approve_statement ${claimId}`);
    expect(lastReply(ADMIN)).toMatch(/reason/);
    await command(env, ADMIN, `/approve_statement ${claimId} statement line 11-Dec FT00A1234567 payer name matches`);
    expect(lastReply(ADMIN)).toMatch(/^Approved/);
    expect(q(`SELECT status FROM enrollments`)).toEqual({ status: 'paid' });

    await processOutbox(env);
    const link = inviteLinkFor('7000000001');
    expect(link).toBeTruthy();
    const created = mockTelegram.calls.find((x) => x.method === 'createChatInviteLink')!;
    expect(created.params).toMatchObject({ chat_id: CHAT_ID, creates_join_request: true });
    expect(created.params).not.toHaveProperty('member_limit');

    // Forwarded link: another Telegram account is declined.
    await joinRequest(env, '7000000099', link);
    expect(mockTelegram.calls.at(-1)).toMatchObject({ method: 'declineChatJoinRequest', params: { user_id: '7000000099' } });
    expect(count('joins')).toBe(0);

    // Rightful user is approved, link consumed and revoked.
    await joinRequest(env, '7000000001', link);
    expect(mockTelegram.calls.some((x) => x.method === 'approveChatJoinRequest' && x.params.user_id === '7000000001')).toBe(true);
    expect(count('joins')).toBe(1);
    await processOutbox(env);
    expect(mockTelegram.calls.some((x) => x.method === 'revokeChatInviteLink' && x.params.invite_link === link)).toBe(true);

    // Re-using the consumed link is declined.
    await joinRequest(env, '7000000001', link);
    expect(mockTelegram.calls.at(-1)?.method).toBe('declineChatJoinRequest');

    const status = await call(env, 'GET', '/api/enrollment', undefined, e.cookie);
    expect(status.json).toMatchObject({ status: 'paid', access: { entitled: true, invited: true, joined: true } });
    expect(count(`audit_log WHERE action = 'payment_allocated' AND actor = 'admin:${ADMIN}'`)).toBe(1);
  });
});

describe('referral attribution and identity', () => {
  it('prices referral at 300000 and freezes first-touch attribution', async () => {
    const a = await enroll(env, '7000000002', 'creator');
    expect(a.json).toMatchObject({ priceMinor: 300000, discounted: true });
    clock.now = () => T0 + 1000;
    const again = await enroll(env, '7000000002');
    expect(again.json).toMatchObject({ priceMinor: 300000, discounted: true, alreadyEnrolled: true });
    // Direct user cannot later switch to the referral price.
    const d = await enroll(env, '7000000003');
    clock.now = () => T0 + 2000;
    const d2 = await enroll(env, '7000000003', 'CREATOR');
    expect(d.json.priceMinor).toBe(330000);
    expect(d2.json).toMatchObject({ priceMinor: 330000, discounted: false });
    expect(count('enrollments')).toBe(2);
  });

  it('rejects unknown code, tampered, replayed and expired logins', async () => {
    expect((await enroll(env, '7000000004', 'NOPE')).json.error).toBe('unknown_referral_code');
    const login = telegramLogin('7000000005');
    expect((await call(env, 'POST', '/api/enroll', { telegram: { ...login, id: 7000000006 } })).json.error).toBe('telegram_login_invalid');
    expect((await call(env, 'POST', '/api/enroll', { telegram: login, source: 'client_ads' })).status).toBe(200);
    expect((await call(env, 'POST', '/api/enroll', { telegram: login, source: 'client_ads' })).json.error).toBe('telegram_login_replayed');
    const old = telegramLogin('7000000007', Math.floor(T0 / 1000) - 3600);
    expect((await call(env, 'POST', '/api/enroll', { telegram: old })).json.error).toBe('telegram_login_invalid');
  });

  it('a cookie only ever reaches its own enrollment', async () => {
    const a = await enroll(env, '7000000010');
    await enroll(env, '7000000011');
    const s = await call(env, 'GET', '/api/enrollment', undefined, a.cookie);
    expect(s.json.enrollmentId).toBe(q<{ id: string }>(`SELECT e.id FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = '7000000010'`).id);
    expect((await call(env, 'GET', '/api/enrollment', undefined, 'mc_key=forged')).status).toBe(401);
  });
});

describe('claim validation and payment safety', () => {
  it('rejects wrong amount, bad reference, duplicates; allows resubmission after rejection', async () => {
    const e = await enroll(env, '7000000020', 'CREATOR');
    expect((await claim(e.cookie!, 'FT1234567890', 330000)).json.error).toBe('amount_must_equal_price');
    expect((await claim(e.cookie!, 'FT-1234567', 300000)).json.error).toBe('invalid_reference');
    const c = await claim(e.cookie!, 'FT1234567890', 300000);
    expect(c.status).toBe(201);
    expect((await claim(e.cookie!, 'FT1234567891', 300000)).json.error).toBe('claim_already_open');
    await command(env, ADMIN, `/reject ${c.json.claimId} reference not in statement`);
    expect(lastReply(ADMIN)).toMatch(/^Rejected/);
    await processOutbox(env);
    expect(lastReply('7000000020')).toMatch(/^We could not verify your payment details/);
    expect((await claim(e.cookie!, 'FT1234567891', 300000)).status).toBe(201);
  });

  it('stolen receipt: two registrants, one reference -> both to review, only one can ever be paid', async () => {
    const a = await enroll(env, '7000000030');
    const b = await enroll(env, '7000000031');
    const ca = String((await claim(a.cookie!, 'FT5555555555', 330000)).json.claimId);
    const cb = String((await claim(b.cookie!, 'FT5555555555', 330000)).json.claimId);
    expect(q(`SELECT status, review_reason FROM payment_claims WHERE id = ?`, ca)).toEqual({ status: 'review', review_reason: 'duplicate_claim_for_reference' });
    expect(q(`SELECT status FROM payment_claims WHERE id = ?`, cb)).toEqual({ status: 'review' });

    // One real credit exists. Concurrent approvals of both claims: exactly one allocation.
    db.raw.exec(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at)
                 VALUES ('k1', 'manual_statement', 'cbe', 'FT5555555555', 330000, 'ETB', '2026-12-11T09:00:00Z', '2026-12-11T09:00:00Z')`);
    const results = await Promise.all([
      approveWithCredit(env, `admin:${ADMIN}`, ca, 'payer verified by phone call'),
      approveWithCredit(env, `admin:${ADMIN}`, cb, 'payer verified by phone call'),
    ]);
    expect(results.filter((r) => r.startsWith('Approved'))).toHaveLength(1);
    expect(count('allocations')).toBe(1);
    expect(count('entitlements')).toBe(1);
    expect(count(`outbox WHERE kind = 'issue_invite'`)).toBe(1);
  });

  it('a referral claim cannot be approved against a direct-priced credit (exact amount)', async () => {
    const e = await enroll(env, '7000000040', 'CREATOR');
    const c = String((await claim(e.cookie!, 'TB0000000001', 300000, 'telebirr')).json.claimId);
    db.raw.exec(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at)
                 VALUES ('k2', 'manual_statement', 'telebirr', 'TB0000000001', 330000, 'ETB', '2026-12-11T09:00:00Z', '2026-12-11T09:00:00Z')`);
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c, 'looks fine to me')).toMatch(/Refused/);
    expect(count('entitlements')).toBe(0);
  });
});

describe('admin authorization, pause and webhook hygiene', () => {
  it('non-admin cannot invoke admin commands', async () => {
    const e = await enroll(env, '7000000050');
    const c = String((await claim(e.cookie!, 'FT7777777777', 330000)).json.claimId);
    await command(env, '7000000050', `/approve_statement ${c} I approve myself please`);
    await command(env, '7000000050', '/pause');
    expect(lastReply('7000000050')).toMatch(/^Sorry, I did not understand that/);
    expect(count('allocations')).toBe(0);
    expect(q(`SELECT status FROM campaigns`)).toEqual({ status: 'active' });
    expect(count(`audit_log WHERE action = 'admin_denied'`)).toBe(2);
  });

  it('empty admin list denies everyone', async () => {
    ({ env, db } = makeEnv({ ADMIN_TELEGRAM_IDS: '' }));
    await command(env, ADMIN, '/pause');
    expect(q(`SELECT status FROM campaigns`)).toEqual({ status: 'active' });
  });

  it('pause blocks new enrollment and claims; resume restores', async () => {
    const e = await enroll(env, '7000000060');
    await command(env, ADMIN, '/pause');
    expect((await enroll(env, '7000000061')).json.error).toBe('campaign_not_open');
    expect((await claim(e.cookie!, 'FT8888888888', 330000)).json.error).toBe('enrollment_paused');
    await command(env, ADMIN, '/resume');
    expect((await claim(e.cookie!, 'FT8888888888', 330000)).status).toBe(201);
  });

  it('payment flow flag off -> customer endpoints refuse', async () => {
    ({ env, db } = makeEnv({ PAYMENT_FLOW_ENABLED: undefined }));
    expect((await enroll(env, '7000000070')).status).toBe(503);
    expect((await call(env, 'GET', '/api/config')).json.enrollmentOpen).toBe(false);
  });

  it('webhook requires the secret and processes each update_id once', async () => {
    expect((await webhook(env, {}, 'wrong')).status).toBe(403);
    const u = { update_id: 424242, message: { text: '/pause', chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN) } } };
    const h = { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' };
    await call(env, 'POST', '/telegram/webhook', u, undefined, h);
    const dup = await call(env, 'POST', '/telegram/webhook', u, undefined, h);
    expect(dup.json.duplicate).toBe(true);
    expect(count(`audit_log WHERE action = 'campaign_paused'`)).toBe(1);
  });
});

describe('access edge cases', () => {
  async function paidUser(tgId: string, ref: string) {
    const e = await enroll(env, tgId);
    const c = String((await claim(e.cookie!, ref, 330000)).json.claimId);
    await command(env, ADMIN, `/approve_statement ${c} verified in statement`);
    return e;
  }

  it('invite creation failure retries; ambiguous approve leaves link usable', async () => {
    await paidUser('7000000080', 'FT9000000080');
    mockTelegram.fail = (m) => (m === 'createChatInviteLink' ? new Error('network timeout') : undefined);
    await processOutbox(env);
    expect(q(`SELECT status, attempts FROM outbox WHERE kind = 'issue_invite'`)).toEqual({ status: 'pending', attempts: 1 });
    mockTelegram.fail = null;
    clock.now = () => T0 + 5 * 60_000;
    await processOutbox(env);
    const link = inviteLinkFor('7000000080')!;
    expect(link).toBeTruthy();
    expect(count(`invites WHERE status = 'active'`)).toBe(1);

    mockTelegram.fail = (m) => (m === 'approveChatJoinRequest' ? new Error('socket hang up') : undefined);
    await joinRequest(env, '7000000080', link);
    expect(count('joins')).toBe(0);
    mockTelegram.fail = null;
    await joinRequest(env, '7000000080', link);
    expect(count('joins')).toBe(1);
  });

  it('bot lacking invite rights: bounded retries, then failed with an admin alert; no access granted', async () => {
    await paidUser('7000000081', 'FT9000000081');
    mockTelegram.fail = (m) => (m === 'createChatInviteLink' ? new TelegramApiError(m, 'Bad Request: not enough rights to manage chat invite links', 400) : undefined);
    for (let i = 1; i <= 5; i++) {
      clock.now = () => T0 + i * 3600_000; // past each backoff
      await processOutbox(env);
    }
    expect(q(`SELECT status, attempts FROM outbox WHERE kind = 'issue_invite'`)).toEqual({ status: 'failed', attempts: 5 });
    clock.now = () => T0 + 6 * 3600_000;
    await processOutbox(env); // nothing more is attempted
    expect(mockTelegram.calls.filter((x) => x.method === 'createChatInviteLink')).toHaveLength(5);
    expect(count(`invites WHERE invite_link IS NOT NULL`)).toBe(0);
    expect(count('joins')).toBe(0);
    expect(mockTelegram.calls.some((x) => x.method === 'sendMessage' && String(x.params.chat_id) === ADMIN && /issue_invite .* is failed/.test(String(x.params.text)))).toBe(true);
  });

  it('expired, refunded and wrong-chat requests are not approved; /link reissues only for the owner', async () => {
    await paidUser('7000000090', 'FT9000000090');
    await processOutbox(env);
    const link = inviteLinkFor('7000000090')!;
    clock.now = () => T0 + 25 * 3600_000;
    await joinRequest(env, '7000000090', link);
    expect(mockTelegram.calls.at(-1)?.method).toBe('declineChatJoinRequest');

    await command(env, '7000000091', '/link');
    expect(lastReply('7000000091')).toMatch(/^You have not registered yet/);
    await command(env, '7000000090', '/link');
    await processOutbox(env);
    const link2 = inviteLinkFor('7000000090')!;
    expect(link2).not.toBe(link);

    await joinRequest(env, '7000000090', link2, '-100999');
    expect(count(`audit_log WHERE action = 'join_request_other_chat'`)).toBe(1);

    const enrollmentId = q<{ id: string }>(`SELECT id FROM enrollments`).id;
    await command(env, ADMIN, `/refund ${enrollmentId} refunded by merchant outside system`);
    expect(lastReply(ADMIN)).toMatch(/Refund recorded/);
    await joinRequest(env, '7000000090', link2);
    expect(mockTelegram.calls.at(-1)?.method).toBe('declineChatJoinRequest');
    expect(count('joins')).toBe(0);
  });

  it('already-participant answer counts as admitted', async () => {
    await paidUser('7000000100', 'FT9000000100');
    await processOutbox(env);
    mockTelegram.fail = (m) => (m === 'approveChatJoinRequest' ? new TelegramApiError(m, 'Bad Request: USER_ALREADY_PARTICIPANT', 400) : undefined);
    await joinRequest(env, '7000000100', inviteLinkFor('7000000100'));
    expect(count('joins')).toBe(1);
  });
});

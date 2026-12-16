// WO-056/057: Telegram-first enrollment. The whole customer journey happens in the bot (no website call), for the
// three active sources: Influencer 1 link (3,000 ETB), Influencer 2 answer (3,150 ETB since 007C), M_S Trading answer
// (3,300 ETB). Mock Telegram transport, synthetic device and synthetic references.
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, T0, clock, command, inviteLinkFor, joinRequest, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
import { creditEvent, pairDevice, sendEvents } from '../helpers/device.ts';
import { resolveRange } from '@mc/domain';
import { computeAnalytics, loadDataset } from '../../apps/worker/src/analytics/index.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)', INFLUENCER_2_NAME: 'Creator Two (SYNTHETIC)' })));

const say = (from: string, text: string) => webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from), first_name: 'Synthetic' } } });

/** Start (pick English) -> (answer) -> Register Now -> Submit Receipt -> receiving account -> Enter Reference Manually -> reference (EN-24). */
async function telegramJourney(user: string, how: { link?: string; answer?: string }, provider: 'CBE' | 'telebirr', reference: string) {
  await startIn(env, user, 'en', how.link);
  expect(lastReply(user)).not.toMatch(/\d,\d{3}|Birr|ETB/); // the welcome carries no price or discount, for a link customer too
  await tap(env, user, 'Register Now');
  if (how.answer) {
    expect(lastButtons(user).map(([l]) => l)).toEqual(['Creator Two (SYNTHETIC)', 'M_S Trading']);
    expect(lastReply(user)).not.toMatch(/ETB|Birr/); // no price before the source is known
    await tap(env, user, how.answer);
  }
  expect(lastReply(user)).toMatch(/^🎉 Congratulations![\s\S]*<b><s>3,300 Birr<\/s> ➔ 3,(000|150) Birr<\/b>$/); // the discount comes first
  await tap(env, user, 'Complete Registration');
  expect(lastReply(user)).toMatch(/^⏳ Your enrollment is pending payment verification\.[\s\S]*Enrollment fee: <b><s>3,300 Birr<\/s> ➔ 3,(000|150) Birr<\/b>/);
  await tap(env, user, 'Submit Receipt');
  expect(lastButtons(user).map(([l]) => l)).toEqual(['CBE', 'telebirr', 'Cancel']);
  await tap(env, user, provider);
  await tap(env, user, 'Enter Reference Manually');
  await say(user, reference);
  expect(lastReply(user)).toBe('⌛ We have received your payment details. Your payment is being verified.'); // EN-24, no payer digits asked
  return q<{ id: string; amount_minor: number; payer_hint: string | null; status: string }>(
    `SELECT c.id, c.amount_minor, c.payer_hint, c.status FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`,
    user,
  );
}

describe('Telegram-first customer journey (no website)', () => {
  it('Influencer 1 link, Influencer 2 and M_S Trading customers register, claim, are verified, invited and admitted in the bot', async () => {
    const device = await pairDevice(env);
    const A = '7700000001', B = '7700000002', C = '7700000003';
    clock.now = () => T0 + 60_000;
    const a = await telegramJourney(A, { link: 'ref_CREATOR' }, 'CBE', 'FT26TGFIRSTA');
    const b = await telegramJourney(B, { answer: 'Creator Two (SYNTHETIC)' }, 'telebirr', 'TBTGFIRSTB1');
    const c = await telegramJourney(C, { answer: 'M_S Trading' }, 'CBE', 'FT26TGFIRSTC');
    // The amount is the server-side price; the customer never typed one.
    expect([a.amount_minor, b.amount_minor, c.amount_minor]).toEqual([300000, 300000, 315000]);
    expect([a.payer_hint, b.payer_hint, c.payer_hint]).toEqual([null, null, null]); // payer ownership is a reviewer check
    const basis = (u: string) => q<{ pricing_basis: string }>(`SELECT e.pricing_basis FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u).pricing_basis;
    expect([basis(A), basis(B), basis(C)]).toEqual(['influencer1_link', 'influencer2', 'client_ads']);
    expect(q(`SELECT display_name FROM participants WHERE telegram_user_id = ?`, A)).toEqual({ display_name: 'Synthetic' });

    // Synthetic credits from the paired merchant device; automatic matching is off, so all three wait for a human.
    clock.now = () => T0 + 300_000;
    await sendEvents(env, device, [
      creditEvent({ provider: 'cbe', reference: 'FT26TGFIRSTA', amountMinor: 300000, accountRef: '1234' }),
      creditEvent({ provider: 'telebirr', reference: 'TBTGFIRSTB1', amountMinor: 300000, accountRef: '5678', templateId: 'synthetic-telebirr-v1' }),
      creditEvent({ provider: 'cbe', reference: 'FT26TGFIRSTC', amountMinor: 315000, accountRef: '1234' }),
    ]);
    expect(n(`payment_claims WHERE status = 'review'`)).toBe(3);
    await say(B, '/status');
    expect(lastReply(B)).toMatch(/Your payment is under review/);
    for (const claim of [a, b, c]) await command(env, ADMIN, `/approve ${claim.id} payer suffix 4821 checked on the statement (synthetic)`);
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(3);
    // EN-30: another registrant claims A's already-used reference; the payment is never allocated twice.
    const D = '7700000004';
    const d = await telegramJourney(D, { answer: 'Creator Two (SYNTHETIC)' }, 'CBE', 'FT26TGFIRSTA');
    expect(q(`SELECT status, review_reason FROM payment_claims WHERE id = ?`, d.id)).toMatchObject({ status: 'review', review_reason: expect.stringContaining('credit_allocated') });
    await say(D, '/status');
    expect(lastReply(D)).toBe('⚠️ This payment cannot be used for another enrollment. Please contact support if you believe this is a mistake.');
    expect(lastReply(D)).not.toMatch(/7700000001|Synthetic/);
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(3);
    await processOutbox(env);
    for (const u of [A, B, C]) await joinRequest(env, u, inviteLinkFor(u)!);
    expect(n('joins')).toBe(3);
    await say(C, '/start');
    expect(lastReply(C)).toMatch(/^🎉 Welcome back! Your enrollment is confirmed/);
    expect(lastButtons(C).map(([l]) => l)).not.toContain('M_S Trading'); // a finalized source is never asked again

    const an = computeAnalytics((await loadDataset(env.DB))!, resolveRange('today', clock.now(), { opens_at: '2026-12-10T21:00:00.000Z' })!, {}, clock.now());
    const by = Object.fromEntries(an.byCategory.map((r) => [r.category, r]));
    expect(by.influencer1_link).toMatchObject({ users: 1, paymentSubmitted: 1, verified: 1, admitted: 1, verifiedRevenueMinor: 300000, discountMinor: 30000 });
    expect(by.influencer2).toMatchObject({ users: 2, paymentSubmitted: 2, verified: 1, admitted: 1, verifiedRevenueMinor: 300000, discountMinor: 30000 }); // D's reused reference is not verified
    expect(by.client_ads).toMatchObject({ users: 1, paymentSubmitted: 1, verified: 1, admitted: 1, verifiedRevenueMinor: 315000, discountMinor: 15000 });
    expect(an.activity).toMatchObject({ verifiedRevenueMinor: 915000, discountMinor: 75000, registrationCompleted: 4, claimsSubmitted: 4 });
    // Typed references need no download, and no website endpoint was needed.
    expect(mockTelegram.calls.some((x) => x.method === 'getFile')).toBe(false);
  });
});

describe('Telegram claim conversation safety', () => {
  const U = '7700000010';
  async function registered(answer = 'M_S Trading') {
    await startIn(env, U);
    await tap(env, U, 'Register Now');
    await tap(env, U, answer);
    await tap(env, U, 'Complete Registration');
  }
  const claimFlow = () => q<{ step: string } | undefined>(`SELECT step FROM bot_flows WHERE telegram_user_id = ?`, U);

  it('a photo before Submit Receipt is not downloaded; the customer is pointed at Submit Receipt', async () => {
    await registered();
    await webhook(env, { message: { photo: [{ file_id: 'synthetic-file', file_unique_id: 'u1', file_size: 1000, width: 100, height: 100 }], chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toMatch(/tap Submit Receipt first/);
    expect(n('receipt_jobs')).toBe(0);
    expect(mockTelegram.calls.some((x) => x.method === 'getFile')).toBe(false);
  });

  it('bad input is re-asked, Cancel stops, an open claim blocks a second one, a rejected claim can be resubmitted', async () => {
    await say(U, '/pay');
    expect(lastReply(U)).toMatch(/You have not registered yet/);
    await registered();
    await say(U, '/pay');
    await say(U, 'paypal');
    expect(lastReply(U)).toMatch(/Which M_S Trading account did you send your payment to\?/); // re-asked with fresh buttons
    await say(U, 'cbe');
    await say(U, '!!');
    expect(lastReply(U)).toMatch(/Please enter a valid transaction reference/);
    await tap(env, U, 'Cancel');
    expect(lastReply(U)).toMatch(/has been cancelled/);
    expect(claimFlow()).toBeUndefined();
    await say(U, 'FT26BADPAY01'); // outside the flow a reference is not a claim
    expect(lastReply(U)).toMatch(/did not understand/);
    expect(n('payment_claims')).toBe(0);

    for (const t of ['/pay', 'CBE', 'FT26GOODPAY1']) await say(U, t);
    expect(n('payment_claims')).toBe(1);
    await say(U, '/pay');
    expect(lastReply(U)).toMatch(/already being checked/);
    const claimId = q<{ id: string }>(`SELECT id FROM payment_claims`).id;
    await command(env, ADMIN, `/reject ${claimId} no matching statement line (synthetic)`);
    await say(U, '/status');
    // 016A: the rejection was answered when it happened; Status now shows the pending-payment menu, from which the customer resubmits.
    expect(lastReply(U)).toMatch(/Your enrollment is pending payment verification/);
    for (const t of ['/pay', 'telebirr', 'TBSECOND0001']) await say(U, t);
    expect(n('payment_claims')).toBe(2);
    expect(q(`SELECT amount_minor FROM payment_claims WHERE status = 'pending'`)).toEqual({ amount_minor: 315000 });
  });

  it('a step expires after 30 minutes; other users and group chats never touch a conversation', async () => {
    await registered('Creator Two (SYNTHETIC)');
    await say(U, '/pay');
    await say('7700000011', 'CBE'); // someone else's text
    expect(claimFlow()).toEqual({ step: 'claim_provider' });
    await webhook(env, { message: { text: 'CBE', chat: { id: -100999, type: 'supergroup' }, from: { id: Number(U) } } });
    expect(claimFlow()).toEqual({ step: 'claim_provider' });
    clock.now = () => T0 + 31 * 60_000;
    await say(U, 'CBE');
    expect(lastReply(U)).toMatch(/did not understand/);
    expect(n('payment_claims')).toBe(0);
  });

  it('payment collection off: registration still completes at the quoted price, /pay says payment is not open', async () => {
    ({ env, db } = makeEnv({ PAYMENT_FLOW_ENABLED: 'false' }));
    await registered();
    expect(lastReply(U)).toMatch(/Your enrollment is pending payment verification/);
    expect(n('enrollments')).toBe(1);
    await say(U, '/pay');
    expect(lastReply(U)).toBe(t('en', 'payment_unavailable'));
    expect(claimFlow()).toBeUndefined();
  });
});

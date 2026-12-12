// WO-056/057: Telegram-first enrollment. The whole customer journey happens in the bot (no website call), for the
// three active sources: Influencer 1 link (3,000 ETB), Influencer 2 answer (3,000 ETB), M_S Trading answer
// (3,300 ETB). Mock Telegram transport, synthetic device and synthetic references.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, T0, clock, command, inviteLinkFor, joinRequest, lastButtons, lastReply, makeEnv, mockTelegram, press, processOutbox, webhook } from '../helpers/env.ts';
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
const keyboard = (to: string) => {
  const m = [...mockTelegram.calls].reverse().find((c) => c.method === 'sendMessage' && String(c.params.chat_id) === to);
  return m?.params.reply_markup as { keyboard?: { text: string }[][]; remove_keyboard?: boolean; inline_keyboard?: unknown } | undefined;
};

/** /start -> (answer) -> /register -> /pay -> provider -> reference -> payer digits, all typed in the bot. */
async function telegramJourney(user: string, how: { link?: string; answer?: string }, provider: 'CBE' | 'telebirr', reference: string) {
  await command(env, user, how.link ? `/start ${how.link}` : '/start');
  if (how.answer) await press(env, user, lastButtons(user).find(([l]) => l === how.answer)![1]);
  expect(lastReply(user)).toContain('Next: send /register to register.');
  await say(user, '/register');
  expect(lastReply(user)).toMatch(/^You are registered\. Enrollment \*+\w{4}, fee 3,[03]00 ETB\.[\s\S]*Then send \/pay/);
  await say(user, '/pay');
  expect(keyboard(user)?.keyboard?.flat().map((b) => b.text)).toEqual(['CBE', 'telebirr', '/cancel']);
  await say(user, provider);
  expect(keyboard(user)?.remove_keyboard).toBe(true);
  await say(user, reference);
  expect(lastReply(user)).toMatch(/last 4 digits/);
  await say(user, '4821');
  expect(lastReply(user)).toMatch(new RegExp(`^Received: ${provider.toUpperCase()} reference \\*+${reference.slice(-4)} for 3,[03]00 ETB\\.`));
  return q<{ id: string; amount_minor: number; payer_hint: string; status: string }>(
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
    expect([a.amount_minor, b.amount_minor, c.amount_minor]).toEqual([300000, 300000, 330000]);
    expect(a.payer_hint).toBe('4821');
    const basis = (u: string) => q<{ pricing_basis: string }>(`SELECT e.pricing_basis FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u).pricing_basis;
    expect([basis(A), basis(B), basis(C)]).toEqual(['influencer1_link', 'influencer2', 'client_ads']);
    expect(q(`SELECT display_name FROM participants WHERE telegram_user_id = ?`, A)).toEqual({ display_name: 'Synthetic' });

    // Synthetic credits from the paired merchant device; automatic matching is off, so all three wait for a human.
    clock.now = () => T0 + 300_000;
    await sendEvents(env, device, [
      creditEvent({ provider: 'cbe', reference: 'FT26TGFIRSTA', amountMinor: 300000, accountRef: '1234' }),
      creditEvent({ provider: 'telebirr', reference: 'TBTGFIRSTB1', amountMinor: 300000, accountRef: '5678', templateId: 'synthetic-telebirr-v1' }),
      creditEvent({ provider: 'cbe', reference: 'FT26TGFIRSTC', amountMinor: 330000, accountRef: '1234' }),
    ]);
    expect(n(`payment_claims WHERE status = 'review'`)).toBe(3);
    await say(B, '/status');
    expect(lastReply(B)).toMatch(/is with a reviewer/);
    for (const claim of [a, b, c]) await command(env, ADMIN, `/approve ${claim.id} payer suffix 4821 checked on the statement (synthetic)`);
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(3);
    await processOutbox(env);
    for (const u of [A, B, C]) await joinRequest(env, u, inviteLinkFor(u)!);
    expect(n('joins')).toBe(3);
    await say(C, '/start');
    expect(lastReply(C)).toMatch(/^Welcome back to M_S Trading\.[\s\S]*admitted to the course chat/);
    expect(lastButtons(C)).toEqual([]); // a finalized source is never asked again

    const an = computeAnalytics((await loadDataset(env.DB))!, resolveRange('today', clock.now(), { opens_at: '2026-12-10T21:00:00.000Z' })!, {}, clock.now());
    const by = Object.fromEntries(an.byCategory.map((r) => [r.category, r]));
    expect(by.influencer1_link).toMatchObject({ users: 1, paymentSubmitted: 1, verified: 1, admitted: 1, verifiedRevenueMinor: 300000, discountMinor: 30000 });
    expect(by.influencer2).toMatchObject({ users: 1, paymentSubmitted: 1, verified: 1, admitted: 1, verifiedRevenueMinor: 300000, discountMinor: 30000 });
    expect(by.client_ads).toMatchObject({ users: 1, paymentSubmitted: 1, verified: 1, admitted: 1, verifiedRevenueMinor: 330000, discountMinor: 0 });
    expect(an.activity).toMatchObject({ verifiedRevenueMinor: 930000, discountMinor: 60000, registrationCompleted: 3, claimsSubmitted: 3 });
    // Nothing was downloaded from Telegram and no website endpoint was needed.
    expect(mockTelegram.calls.some((x) => x.method === 'getFile')).toBe(false);
  });
});

describe('Telegram claim conversation safety', () => {
  const U = '7700000010';
  async function registered(answer = 'M_S Trading') {
    await command(env, U, '/start');
    await press(env, U, lastButtons(U).find(([l]) => l === answer)![1]);
    await say(U, '/register');
  }

  it('receipts sent as photos or files are never downloaded; the customer is asked to type the reference', async () => {
    await registered();
    await say(U, '/pay');
    await say(U, 'CBE');
    await webhook(env, { message: { photo: [{ file_id: 'synthetic-file' }], chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toMatch(/cannot read screenshots or PDFs sent here, and I do not download them/);
    await webhook(env, { message: { document: { file_id: 'synthetic-pdf', mime_type: 'application/pdf' }, chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toMatch(/do not download them/);
    expect(mockTelegram.calls.some((x) => x.method === 'getFile')).toBe(false);
    expect(n('payment_claims')).toBe(0);
    // The conversation is still open: the typed reference continues it.
    await say(U, 'FT26PHOTO001');
    expect(lastReply(U)).toMatch(/last 4 digits/);
  });

  it('bad input is re-asked, /cancel stops, an open claim blocks a second one, a rejected claim can be resubmitted', async () => {
    await say(U, '/pay');
    expect(lastReply(U)).toMatch(/not registered yet/);
    await registered();
    await say(U, '/pay');
    await say(U, 'paypal');
    expect(lastReply(U)).toMatch(/Please tap CBE or telebirr/);
    await say(U, 'cbe');
    await say(U, '!!');
    expect(lastReply(U)).toMatch(/does not look like a transaction reference/);
    await say(U, 'FT26BADPAY01');
    await say(U, '12');
    expect(lastReply(U)).toMatch(/exactly 4 digits/);
    await say(U, '/cancel');
    expect(lastReply(U)).toMatch(/Nothing was submitted/);
    expect(n('bot_conversations')).toBe(0);
    await say(U, '1234');
    expect(lastReply(U)).toMatch(/only understand commands/);
    expect(n('payment_claims')).toBe(0);

    for (const t of ['/pay', 'CBE', 'FT26GOODPAY1', '1234']) await say(U, t);
    expect(n('payment_claims')).toBe(1);
    await say(U, '/pay');
    expect(lastReply(U)).toMatch(/already being verified/);
    const claimId = q<{ id: string }>(`SELECT id FROM payment_claims`).id;
    await command(env, ADMIN, `/reject ${claimId} no matching statement line (synthetic)`);
    await say(U, '/status');
    expect(lastReply(U)).toMatch(/was not accepted\. Check it and send \/pay/);
    for (const t of ['/pay', 'telebirr', 'TBSECOND0001', '1234']) await say(U, t);
    expect(n('payment_claims')).toBe(2);
    expect(q(`SELECT amount_minor FROM payment_claims WHERE status = 'pending'`)).toEqual({ amount_minor: 330000 });
  });

  it('a step expires after 30 minutes; other users and group chats never touch a conversation', async () => {
    await registered('Creator Two (SYNTHETIC)');
    await say(U, '/pay');
    await say('7700000011', 'CBE'); // someone else's text
    expect(q(`SELECT step FROM bot_conversations WHERE telegram_user_id = ?`, U)).toEqual({ step: 'claim_provider' });
    await webhook(env, { message: { text: 'CBE', chat: { id: -100999, type: 'supergroup' }, from: { id: Number(U) } } });
    expect(q(`SELECT step FROM bot_conversations WHERE telegram_user_id = ?`, U)).toEqual({ step: 'claim_provider' });
    clock.now = () => T0 + 31 * 60_000;
    await say(U, 'CBE');
    expect(lastReply(U)).toMatch(/only understand commands/);
    expect(n('payment_claims')).toBe(0);
  });

  it('enrollment closed: /register fixes no price and /pay is refused', async () => {
    ({ env, db } = makeEnv({ PAYMENT_FLOW_ENABLED: 'false' }));
    await registered();
    expect(lastReply(U)).toMatch(/Enrollment is not open yet/);
    expect(n('enrollments')).toBe(0);
    await say(U, '/pay');
    expect(lastReply(U)).toMatch(/not registered yet/);
  });
});

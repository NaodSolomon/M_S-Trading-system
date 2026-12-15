// WO-037: the whole synthetic customer journey, steps 1-19, for a discounted (affiliate link, CBE) and a regular
// (questionnaire, telebirr) customer, through the OPTIONAL website channel (receipt recognition is browser-side).
// The primary Telegram-only journey is tests/e2e/telegram-first.test.ts. Mock Telegram transport, synthetic device, synthetic receipts. Receipt
// recognition runs in the browser; here the same domain extractor reads the OCR-shaped synthetic text.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, T0, call, clock, command, enroll, inviteLinkFor, joinRequest, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap } from '../helpers/env.ts';
import { creditEvent, pairDevice, sendEvents } from '../helpers/device.ts';
import { extractReceiptHints, resolveRange } from '@mc/domain';
import { computeAnalytics, loadDataset } from '../../apps/worker/src/analytics/index.ts';
import { generateDailyReports, type ReportSnapshot } from '../../apps/worker/src/reports/daily.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)', INFLUENCER_2_NAME: 'Creator Two (SYNTHETIC)', EMAIL_MODE: 'mock', INFLUENCER_1_EMAIL: 'influencer1@example.invalid' })));

// SYNTHETIC OCR-shaped receipt texts (invented names, accounts, references).
const cbeScreenshot = (amount: string, ref: string) => `Commercial Bank of Ethiopia\nTransfer Successful\nTransferred Amount ${amount} ETB\nPayer Account 1000****4821\nReceiver Account 1000****1234\nReference No. ${ref}\nTotal Amount Debited ${amount.replace('.00', '.61')} ETB\nService Charge 0.50 ETB\nVAT (15%) 0.08 ETB\nAvailable Balance 12,345.67 ETB`;
const telebirrReceipt = (amount: string, ref: string) => `telebirr\nPayment Successful\nTransaction Number: ${ref}\nStatus: Completed\nPayment Amount ${amount} ETB\nService Charge 0.00\nTotal Paid Amount ${amount}.00\nBalance 9,999.00`;

async function journey(user: string, how: { link?: string; answer?: string }, receipt: string, at: number) {
  clock.now = () => at;
  // 1-3. Bot start; source from the validated link, or from the questionnaire; price decided by the server.
  await startIn(env, user, 'en', how.link);
  if (how.answer) {
    await tap(env, user, 'Register Now');
    await tap(env, user, how.answer);
    await tap(env, user, 'Complete Registration');
  }
  // 4. Registration begins (bot), 5. completes (web login; no amount is ever sent by the client).
  await command(env, user, '/register');
  const e = await enroll(env, user, undefined, null);
  expect(e.status).toBe(200);
  // 6-8. Receipt selected, extracted, confirmed by the customer (the principal amount, not the total debited).
  const hints = extractReceiptHints(receipt);
  expect(hints.amountMinor).toBe(e.json.priceMinor);
  // 9. Claim submitted with the confirmed values.
  const c = await call(env, 'POST', '/api/claims', { provider: hints.provider, reference: hints.reference, amountMinor: hints.amountMinor, payerHint: hints.payerSuffix }, e.cookie);
  expect(c.status).toBe(201);
  return { cookie: e.cookie!, claimId: String(c.json.claimId), price: Number(e.json.priceMinor), ref: hints.reference!, provider: hints.provider! };
}

describe('integrated synthetic enrollment journey via the optional website (WO-037)', () => {
  it('discounted and regular customers go from /start to admission, analytics and the daily report', async () => {
    const device = await pairDevice(env);
    const A = '7600000001', B = '7600000002';
    const a = await journey(A, { link: 'ref_CREATOR' }, cbeScreenshot('3,000.00', 'FT26345J0URA'), T0 + 60_000);
    const b = await journey(B, { answer: 'M_S Trading' }, telebirrReceipt('3,150', 'DLJOURNEYB1'), T0 + 120_000);
    expect([a.price, b.price]).toEqual([300000, 315000]);
    expect(q(`SELECT pricing_basis FROM enrollments WHERE id = (SELECT e.id FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?)`, A)).toEqual({ pricing_basis: 'influencer1_link' });

    // 10. Synthetic incoming credits arrive from the paired merchant device (one duplicate is ignored).
    clock.now = () => T0 + 300_000;
    const ev = creditEvent({ provider: 'cbe', reference: a.ref, amountMinor: a.price, accountRef: '1234' });
    const r1 = await sendEvents(env, device, [ev, creditEvent({ provider: 'telebirr', reference: b.ref, amountMinor: b.price, accountRef: '5678', templateId: 'synthetic-telebirr-v1' })]);
    expect(r1.json.acks?.map((x) => x.status)).toEqual(['accepted', 'accepted']);
    expect((await sendEvents(env, device, [ev])).json.acks?.[0]?.status).toBe('duplicate');
    expect(n('incoming_credits')).toBe(2);

    // 11-12. Reconciliation: automatic matching is off, so both wait in manual review; nothing is paid yet.
    expect(n(`payment_claims WHERE status = 'review'`)).toBe(2);
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(0);

    // 13. An authorized admin resolves the reviews; a non-admin cannot.
    await command(env, '7600000099', `/approve ${a.claimId} looks fine`);
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(0);
    await command(env, ADMIN, `/approve ${a.claimId} payer suffix 4821 matches CBE statement (synthetic)`);
    await command(env, ADMIN, `/approve ${b.claimId} telebirr statement checked (synthetic)`);
    await command(env, ADMIN, `/approve ${b.claimId} repeated approval`);
    expect(n('allocations')).toBe(2);
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(2);

    // 14-15. Entitlements exist; invitations go out through the mock transport, once each.
    expect(n(`entitlements WHERE status = 'active'`)).toBe(2);
    await processOutbox(env);
    await processOutbox(env);
    expect(mockTelegram.calls.filter((x) => x.method === 'createChatInviteLink')).toHaveLength(2);
    const linkA = inviteLinkFor(A)!, linkB = inviteLinkFor(B)!;

    // 16-17. Join requests: a forwarded link is declined; the rightful accounts are admitted.
    clock.now = () => T0 + 600_000;
    await joinRequest(env, B, linkA);
    expect(mockTelegram.calls.at(-1)?.method).toBe('declineChatJoinRequest');
    await joinRequest(env, A, linkA);
    await joinRequest(env, B, linkB);
    expect(n('joins')).toBe(2);
    await command(env, A, '/status');
    expect(lastReply(A)).toMatch(/paid|confirmed/i);

    // 18. Client analytics reflect the journey exactly.
    const ds = (await loadDataset(env.DB))!;
    const range = resolveRange('today', clock.now(), { opens_at: '2026-12-10T21:00:00.000Z' })!;
    const an = computeAnalytics(ds, range, {}, clock.now());
    expect(an.activity).toMatchObject({ newUsers: 2, registrationCompleted: 2, claimsSubmitted: 2, verifiedPayments: 2, verifiedRevenueMinor: 615000, discountMinor: 45000, discountedEnrollments: 2, regularEnrollments: 0, invitationsIssued: 2, admissions: 2 });
    expect(an.activity.providers).toEqual({ cbe: { count: 1, revenueMinor: 300000 }, telebirr: { count: 1, revenueMinor: 315000 } });
    expect(an.byCategory.find((x) => x.category === 'influencer1_link')).toMatchObject({ users: 1, verified: 1, admitted: 1, verifiedRevenueMinor: 300000 });
    expect(an.byCategory.find((x) => x.category === 'client_ads')).toMatchObject({ users: 1, verified: 1, admitted: 1, verifiedRevenueMinor: 315000 });

    // 19. The next day's Influencer 1 report counts only the affiliate-link customer.
    clock.now = () => Date.parse('2026-12-11T21:10:00.000Z'); // 00:10 EAT 12 Dec
    expect(await generateDailyReports(env)).toBe(1);
    const snap = JSON.parse(q<{ snapshot: string }>(`SELECT snapshot FROM influencer_reports`).snapshot) as ReportSnapshot;
    expect(snap.periodStartDate).toBe('2026-12-11');
    expect(snap.link.period).toMatchObject({ newUsers: 1, registrationCompleted: 1, verifiedPayments: 1, admissions: 1, verifiedRevenueMinor: 300000, pendingConfirmations: 0 });
    expect((snap as unknown as Record<string, unknown>).selfReported).toBeUndefined();
    expect(JSON.stringify(snap)).not.toMatch(new RegExp(`${A}|${B}|${a.ref}|${b.ref}|315000`));
  });
});

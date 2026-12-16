// MC-FINAL-FLOW-005: the complete customer journey, registration through payment, manual financial approval and
// private-channel admission, in six language/source combinations. Mock Telegram, synthetic merchant device and fictional
// evidence only: nothing here touches a commercial database or a real channel.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, command, inviteLinkFor, joinRequest, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { creditEvent, pairDevice, sendEvents, type Device } from '../helpers/device.ts';

const CHANNEL = '-1006062088429'; // the private channel (a channel, not a supergroup)
const OTHER = '7970000999';
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let device: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const calls = (m: string) => mockTelegram.calls.filter((c) => c.method === m);
const say = (u: string, text: string) => webhook(env, { message: { text, chat: { id: Number(u), type: 'private' }, from: { id: Number(u), first_name: 'Customer' } } });

/** Configuration B: complete enrollment, manual financial approval, automatic matching off. */
const CONFIG_B: Partial<Env> = {
  INFLUENCER_2_NAME: 'Bertemios',
  PAYMENT_FLOW_ENABLED: 'true',
  AUTO_MATCH_CBE_ENABLED: 'false',
  AUTO_MATCH_TELEBIRR_ENABLED: 'false',
  PAYMENT_INSTRUCTIONS: 'Account holder: Test Holder\nCBE: fictional\ntelebirr: fictional',
  PAYMENT_INSTRUCTIONS_AM: 'የሂሳብ ባለቤት፦ Test Holder\nCBE: fictional\ntelebirr: fictional',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  MASTERCLASS_CHAT_ID: CHANNEL,
  MASTERCLASS_VIDEO_FILE_ID: 'BAACAgIAAxkBAAIBintro',
  MASTERCLASS_VIDEO_PUBLIC: 'true',
};
const make = async (o: Partial<Env> = {}) => {
  ({ env, db } = makeEnv({ ...CONFIG_B, ...o }));
  device = await pairDevice(env);
};
beforeEach(() => make());

type Lang = 'en' | 'am';
const L = {
  en: { reg: 'Register Now', done: 'Complete Registration', receipt: 'Submit Receipt', manual: 'Enter Reference Manually', pay: 'Payment Information', access: 'Channel Access' },
  am: { reg: 'አሁን ይመዝገቡ', done: 'ምዝገባን ያጠናቅቁ', receipt: 'ደረሰኝ ያስገቡ', manual: 'ቁጥሩን በእጅ ያስገቡ', pay: 'የክፍያ መረጃ', access: 'የቻናል መዳረሻ' },
};
type Case = { who: string; lang: Lang; provider: 'CBE' | 'telebirr'; price: number; fee: string; commission: number; ref: string; link?: string; answer?: string };
const CASES: Case[] = [
  { who: 'Kmoney', lang: 'en', provider: 'CBE', link: 'ref_CREATOR', price: 300000, fee: '3,000', commission: 50000, ref: 'FT26FLOWK001' },
  { who: 'Kmoney', lang: 'am', provider: 'telebirr', link: 'ref_CREATOR', price: 300000, fee: '3,000', commission: 50000, ref: 'TBFLOWK0001' },
  { who: 'Bertemios', lang: 'en', provider: 'telebirr', answer: 'Bertemios', price: 300000, fee: '3,000', commission: 0, ref: 'TBFLOWB0001' },
  { who: 'Bertemios', lang: 'am', provider: 'CBE', answer: 'Bertemios', price: 300000, fee: '3,000', commission: 0, ref: 'FT26FLOWB002' },
  { who: 'M_S Trading', lang: 'en', provider: 'CBE', answer: 'M_S Trading', price: 315000, fee: '3,150', commission: 0, ref: 'FT26FLOWM001' },
  { who: 'M_S Trading', lang: 'am', provider: 'telebirr', answer: 'M_S Trading', price: 315000, fee: '3,150', commission: 0, ref: 'TBFLOWM0001' },
];

/** Registration to a pending claim for one customer; returns the claim id. */
async function registerAndClaim(u: string, c: Case) {
  const l = c.lang as Lang;
  await startIn(env, u, l, c.link);
  await tap(env, u, L[l].reg);
  if (c.answer) await tap(env, u, c.answer);
  await tap(env, u, L[l].done);
  await command(env, u, '/help');
  await tap(env, u, L[l].pay);
  await tap(env, u, L[l].receipt);
  await tap(env, u, c.provider);
  await tap(env, u, L[l].manual);
  await say(u, c.ref);
  return q<{ id: string }>(`SELECT c.id FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u).id;
}
const credit = (c: Case, o: Record<string, unknown> = {}) =>
  creditEvent(c.provider === 'CBE' ? { provider: 'cbe', reference: c.ref, amountMinor: c.price, accountRef: '2065', payerHint: '4821', ...o } : { provider: 'telebirr', reference: c.ref, amountMinor: c.price, accountRef: '8269', payerHint: '4821', templateId: 'synthetic-telebirr-v1', ...o });

describe('registration to admission, six combinations', () => {
  let k = 0;
  for (const c of CASES) {
    it(`${c.lang} ${c.who} via ${c.provider}: registered, quoted, claimed, independently verified, approved by an administrator, invited and admitted`, async () => {
      const u = String(7970000000 + ++k);
      const l = c.lang as Lang;
      const claimId = await registerAndClaim(u, c);
      // Registration and the payment instructions quote the exact payable amount (frozen at registration).
      expect(q('SELECT price_minor p FROM enrollments')).toEqual({ p: c.price });
      expect(calls('sendVideo')).toHaveLength(1);
      const payInfo = mockTelegram.calls.filter((x) => x.method === 'sendMessage' && String(x.params.chat_id) === u && String(x.params.text).includes('Test Holder'))[0]!;
      expect(String(payInfo.params.text)).toContain(l === 'en' ? `<b>${c.fee} Birr</b>` : `<b>${c.fee} ብር</b>`);
      // The claim: the exact price, a pending state, a clear confirmation; no payer digits or amounts were asked.
      expect(q('SELECT status, amount_minor a, provider p, reference_norm r FROM payment_claims')).toEqual({ status: 'pending', a: c.price, p: c.provider === 'CBE' ? 'cbe' : 'telebirr', r: c.ref });
      expect(lastReply(u)).toBe(t(l, 'claim_received'));
      // Missing merchant evidence: nothing is approved, nothing is granted, the customer can see the status.
      await command(env, u, '/status');
      expect(lastReply(u)).toBe(t(l, 'status_awaiting_credit'));
      expect(q('SELECT (SELECT count(*) FROM allocations) a, (SELECT count(*) FROM entitlements) e, (SELECT count(*) FROM commission_earnings) c')).toEqual({ a: 0, e: 0, c: 0 });
      // Merchant-side evidence arrives from the paired phone: automatic matching is off, so the claim goes to a human.
      await sendEvents(env, device, [credit(c)]);
      expect(q('SELECT status s FROM payment_claims')).toEqual({ s: 'review' });
      expect(q('SELECT count(*) n FROM entitlements')).toEqual({ n: 0 });
      // An unauthorized account cannot approve; nothing changes.
      await command(env, OTHER, `/approve ${claimId} trying to approve without rights`);
      expect(lastReply(OTHER)).toBe(t('en', 'not_understood'));
      expect(q('SELECT status s FROM payment_claims')).toEqual({ s: 'review' });
      // Administrator approval: paid, allocated, entitled, commissioned (Kmoney only), analytics agree.
      await command(env, ADMIN, `/approve ${claimId} payer and amount checked on the merchant statement`);
      expect(q('SELECT status s FROM enrollments')).toEqual({ s: 'paid' });
      expect(q('SELECT (SELECT count(*) FROM allocations) a, (SELECT count(*) FROM entitlements WHERE status = \'active\') e')).toEqual({ a: 1, e: 1 });
      expect(q('SELECT count(*) n, coalesce(sum(commission_minor), 0) c, coalesce(sum(company_share_minor), 0) s FROM commission_earnings')).toEqual({ n: c.commission ? 1 : 0, c: c.commission, s: c.commission ? c.price - c.commission : 0 });
      // Repeated approval changes nothing.
      await command(env, ADMIN, `/approve ${claimId} approving twice by mistake here`);
      await command(env, ADMIN, `/approve_statement ${claimId} ${c.fee.replace(',', '')} approving again from statement`);
      expect(q('SELECT (SELECT count(*) FROM allocations) a, (SELECT count(*) FROM entitlements) e, (SELECT count(*) FROM commission_earnings) c')).toEqual({ a: 1, e: 1, c: c.commission ? 1 : 0 });
      // The customer is told, with a personal link to the private channel.
      await processOutbox(env);
      const link = inviteLinkFor(u)!;
      expect(link).toMatch(/^https:\/\/t\.me\/\+mock/);
      expect(calls('createChatInviteLink').at(-1)!.params).toMatchObject({ chat_id: CHANNEL, creates_join_request: true });
      expect(lastReply(u)).toBe(t(l, 'access_granted', { expiry_date_time_EAT: lastReply(u).match(/<b>(\d[^<]*)<\/b> \(/)?.[1] ?? '' }));
      expect(lastButtons(u).map(([label]) => label)).toContain(l === 'en' ? 'Join Masterclass' : 'ማስተርክላሱን ይቀላቀሉ');
      // Admission: someone else holding the link is refused; the owner is approved; the link cannot be reused.
      await joinRequest(env, OTHER, link, CHANNEL);
      expect(calls('declineChatJoinRequest')).toHaveLength(1);
      expect(n('joins')).toBe(0);
      await joinRequest(env, u, link, CHANNEL);
      expect(calls('approveChatJoinRequest').at(-1)!.params).toEqual({ chat_id: CHANNEL, user_id: u });
      expect(n('joins')).toBe(1);
      await joinRequest(env, u, link, CHANNEL);
      expect(n('joins')).toBe(1);
      expect(q('SELECT status s FROM invites')).toEqual({ s: 'consumed' });
      await command(env, u, '/status');
      expect(lastReply(u)).toBe(t(l, 'admitted'));
      expect(lastReply(u)).toMatch(l === 'en' ? /private masterclass channel/ : /የግል ቻናል/);
    });
  }
});

describe('registration-only operation (Configuration A)', () => {
  it('customers register and get their confirmation; every payment step and any access stays closed', async () => {
    await make({ PAYMENT_FLOW_ENABLED: 'false', PAYMENT_INSTRUCTIONS: undefined, PAYMENT_INSTRUCTIONS_AM: undefined });
    const u = '7970000100';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    expect(lastReply(u)).toMatch(/Your enrollment is pending payment verification/);
    await command(env, u, '/status');
    expect(lastReply(u)).toContain('<b><s>3,300 Birr</s> ➔ 3,150 Birr</b>');
    await command(env, u, '/help');
    await tap(env, u, 'Payment Information');
    expect(lastReply(u)).toBe(t('en', 'payment_unavailable'));
    await command(env, u, '/pay');
    expect(lastReply(u)).toBe(t('en', 'payment_unavailable'));
    expect(n('payment_claims')).toBe(0);
    expect(lastButtons(u).map(([l]) => l)).not.toContain('Channel Access');
    await command(env, u, '/access');
    expect(calls('createChatInviteLink')).toHaveLength(0);
    expect(n('entitlements')).toBe(0);
  });
});

describe('payment problems and recovery', () => {
  it('wrong merchant amount: the claim goes to review and cannot be approved; nothing is granted', async () => {
    const c = CASES[0]!;
    const u = '7970000201';
    const claimId = await registerAndClaim(u, c);
    await sendEvents(env, device, [credit(c, { amountMinor: 250000 })]);
    expect(q('SELECT status s FROM payment_claims')).toEqual({ s: 'review' });
    await command(env, ADMIN, `/approve ${claimId} amounts differ but approving anyway`);
    expect(lastReply(ADMIN)).toMatch(/^(Not approved|Refused)/);
    expect(q('SELECT status s FROM enrollments')).toEqual({ s: 'pending_payment' });
    expect(n('entitlements')).toBe(0);
    await command(env, u, '/status');
    expect(lastReply(u)).toBe(t('en', 'amount_discrepancy')); // clear next step: contact support
  });

  it('credit to an account that is not the merchant\'s: review, never approvable', async () => {
    const c = CASES[0]!;
    const claimId = await registerAndClaim('7970000202', c);
    await sendEvents(env, device, [credit(c, { accountRef: '9999' })]);
    await command(env, ADMIN, `/approve ${claimId} wrong receiving account but approving`);
    expect(lastReply(ADMIN)).toMatch(/^(Not approved|Refused)/);
    expect(n('entitlements')).toBe(0);
  });

  it('a reference already used for a paid enrollment cannot fund a second one', async () => {
    const c = CASES[0]!;
    const a = await registerAndClaim('7970000203', c);
    await sendEvents(env, device, [credit(c)]);
    await command(env, ADMIN, `/approve ${a} first and only payment for this ref`);
    const b = await registerAndClaim('7970000204', { ...CASES[3]!, ref: c.ref });
    expect(q(`SELECT status s FROM payment_claims WHERE id = ?`, b)).toEqual({ s: 'review' });
    await command(env, ADMIN, `/approve ${b} trying to reuse the same payment`);
    expect(n('allocations')).toBe(1);
    expect(n('entitlements')).toBe(1);
    await command(env, '7970000204', '/status');
    expect(lastReply('7970000204')).toBe(t('am', 'payment_used'));
  });

  it('a rejected claim gives the customer a clear next action and can be resubmitted', async () => {
    const c = CASES[0]!;
    const u = '7970000205';
    const claimId = await registerAndClaim(u, c);
    await command(env, ADMIN, `/reject ${claimId} reference not found on the statement`);
    await processOutbox(env);
    expect(lastReply(u)).toBe(t('en', 'claim_rejected'));
    expect(lastButtons(u).map(([l]) => l)).toContain('Submit Receipt Again');
    await tap(env, u, 'Submit Receipt Again');
    await tap(env, u, 'CBE');
    await tap(env, u, 'Enter Reference Manually');
    await say(u, 'FT26FLOWK777');
    expect(n('payment_claims')).toBe(2);
    expect(n('enrollments')).toBe(1);
  });

  it('invalid and missing references are re-asked; an unreadable receipt offers manual entry; support stays reachable without losing the step', async () => {
    const u = '7970000206';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    await tap(env, u, 'Submit Receipt');
    await tap(env, u, 'CBE');
    await webhook(env, { message: { photo: [{ file_id: 'fictional-photo', file_unique_id: 'u1', file_size: 1000, width: 100, height: 100 }], chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
    expect(lastReply(u)).toBe(t('en', 'processing_unavailable')); // no processor: the customer is offered manual entry
    await tap(env, u, 'Try Again').catch(() => undefined);
    await command(env, u, '/support');
    expect(lastButtons(u).filter(([, d]) => d.startsWith('https://t.me/M_STrading')).length).toBe(2); // both official accounts
    const step = q('SELECT step FROM bot_flows');
    await command(env, u, '/help');
    await tap(env, u, 'Continue');
    expect(q('SELECT step FROM bot_flows')).toEqual(step);
    await tap(env, u, 'Enter Reference Manually').catch(() => undefined);
    await say(u, '!!');
    expect(lastReply(u)).toBe(t('en', 'invalid_reference'));
    expect(n('payment_claims')).toBe(0);
    expect(n('enrollments')).toBe(1);
  });
});

describe('merchant SMS capture', () => {
  it('only the authorized senders (CBE, 127) are captured; an accepted candidate is a credit, never a payment or access', async () => {
    const c = CASES[0]!;
    const u = '7970000300';
    const claimId = await registerAndClaim(u, c);
    const raw = (sender: string, body: string) => ({ eventId: `raw-${Math.random().toString(36).slice(2, 12)}`, type: 'sms_raw', sender, body, occurredAt: new Date(clock.now() - 30_000).toISOString() });
    const BODY = `Fictional notice: you have received ETB 3,000.00 from A. Person. Ref ${c.ref}. Not a real message.`;
    const r = await sendEvents(env, device, [raw('FAKE', BODY), raw('127', BODY.replace(c.ref, 'TBFLOWX0009')), raw('CBE', BODY)]);
    expect(r.json.acks!.map((a) => a.status)).toEqual(['rejected', 'accepted', 'accepted']);
    const cand = q<{ id: string }>(`SELECT id FROM sms_candidates WHERE reference_norm = ?`, c.ref);
    expect(n('incoming_credits')).toBe(0); // a captured message is evidence to review, not a credit
    await command(env, ADMIN, `/sms_accept ${cand.id} checked the merchant statement for this one`);
    expect(q('SELECT status s FROM payment_claims')).toEqual({ s: 'review' }); // held for a person; nothing paid, nothing allocated
    expect(q('SELECT (SELECT count(*) FROM allocations) a, (SELECT count(*) FROM entitlements) e')).toEqual({ a: 0, e: 0 });
    await command(env, ADMIN, `/approve ${claimId} candidate checked against the statement`);
    // The candidate credit carries no receiving-account suffix, so it is refused as a basis for approval: only a statement check can allocate it.
    expect(q('SELECT status s FROM enrollments')).toEqual({ s: 'pending_payment' });
    await command(env, ADMIN, `/approve_statement ${claimId} 3000 verified on the merchant statement`);
    expect(q('SELECT status s FROM enrollments')).toEqual({ s: 'paid' });
  });
});

describe('private channel: admission, replacement, revocation', () => {
  async function paid(u: string, c: Case = CASES[0]!) {
    const claimId = await registerAndClaim(u, c);
    await sendEvents(env, device, [credit(c)]);
    await command(env, ADMIN, `/approve ${claimId} payer and amount checked on the merchant statement`);
    await processOutbox(env);
    return { claimId, link: inviteLinkFor(u)! };
  }

  it('customers without an active entitlement cannot get an invitation, and a request on an unknown link is refused', async () => {
    const u = '7970000400';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    await command(env, u, '/access');
    expect(calls('createChatInviteLink')).toHaveLength(0);
    await joinRequest(env, u, 'https://t.me/+mockinvented0000', CHANNEL);
    expect(calls('declineChatJoinRequest')).toHaveLength(1);
    expect(n('joins')).toBe(0);
  });

  it('a join request from another chat is ignored', async () => {
    const { link } = await paid('7970000401');
    await joinRequest(env, '7970000401', link, '-1009999999999');
    expect(n('joins')).toBe(0);
    expect(calls('approveChatJoinRequest')).toHaveLength(0);
  });

  it('an expired invitation is replaced on request; the old link can no longer admit anyone', async () => {
    const u = '7970000402';
    const { link } = await paid(u);
    clock.now = () => T0 + 25 * 3600_000;
    await command(env, u, '/status');
    expect(lastReply(u)).toBe(t('en', 'invite_expired'));
    await tap(env, u, 'Get New Invitation');
    const fresh = inviteLinkFor(u)!;
    expect(fresh).not.toBe(link);
    await joinRequest(env, u, link, CHANNEL);
    expect(n('joins')).toBe(0);
    await joinRequest(env, u, fresh, CHANNEL);
    expect(n('joins')).toBe(1);
  });

  it('a refund revokes the entitlement and the open link: later admission is refused, the commission is held, records stay', async () => {
    const u = '7970000403';
    const { link } = await paid(u);
    const eid = q<{ id: string }>('SELECT id FROM enrollments').id;
    await command(env, ADMIN, `/refund ${eid} customer refunded in full outside the system`);
    expect(lastReply(ADMIN)).toContain('manual action by a channel administrator');
    expect(q('SELECT status s FROM entitlements')).toEqual({ s: 'revoked' });
    await joinRequest(env, u, link, CHANNEL);
    expect(n('joins')).toBe(0);
    expect(q('SELECT status s, hold_reason h FROM commission_earnings')).toEqual({ s: 'on_hold', h: 'refund_recorded' });
    expect(n('allocations')).toBe(1); // the payment record is kept
    await command(env, u, '/access');
    expect(lastReply(u)).not.toMatch(/t\.me\/\+/);
    const before = calls('createChatInviteLink').length;
    await command(env, u, '/access');
    expect(calls('createChatInviteLink')).toHaveLength(before);
  });

  it('revoked access without a refund: pending requests are declined, no new invitation, payment records unchanged', async () => {
    const u = '7970000404';
    const { link } = await paid(u);
    const eid = q<{ id: string }>('SELECT id FROM enrollments').id;
    await command(env, ADMIN, `/revoke_access ${eid} access revoked after a policy breach`);
    await joinRequest(env, u, link, CHANNEL);
    expect(n('joins')).toBe(0);
    await command(env, u, '/access');
    expect(lastReply(u)).toBe(t('en', 'access_inactive'));
  });

  it('Telegram cannot create the link: the customer is told, nothing is granted twice, and a retry works', async () => {
    mockTelegram.fail = (m) => (m === 'createChatInviteLink' ? new Error('network') : undefined);
    const u = '7970000405';
    const c = CASES[0]!;
    const claimId = await registerAndClaim(u, c);
    await sendEvents(env, device, [credit(c)]);
    await command(env, ADMIN, `/approve ${claimId} payer and amount checked on the merchant statement`);
    await processOutbox(env).catch(() => undefined);
    await command(env, u, '/status');
    expect(lastReply(u)).toBe(t('en', 'invite_unavailable'));
    mockTelegram.fail = null;
    await command(env, u, '/access');
    expect(inviteLinkFor(u)).toMatch(/^https:\/\/t\.me\/\+mock/);
    expect(n('entitlements')).toBe(1);
  });
});


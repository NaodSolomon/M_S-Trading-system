// MC-FINAL-PRICING-003: the final price model (database, conversation, frozen enrollment, claim validation) and the six
// bilingual acquisition journeys. Registration is open while payment collection is disabled.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../../apps/worker/src/core.ts';
import { call, command, enroll, lastButtons, lastReply, makeEnv, mockTelegram, press, startIn, tap } from '../helpers/env.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const make = (o: Partial<Env> = {}) => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', PAYMENT_FLOW_ENABLED: 'false', ...o }));
beforeEach(() => make());

describe('campaign configuration', () => {
  it('the schema, the local seed and the production seed template use the final model', () => {
    expect(q(`SELECT reference_price_minor r, direct_price_minor d, referral_price_minor k, influencer2_price_minor b FROM campaigns`)).toEqual({ r: 330000, d: 315000, k: 300000, b: 300000 });
    const prod = readFileSync('apps/worker/seed/production-campaign.example.sql', 'utf8');
    expect(prod).toContain("315000, 300000, 300000, 330000, 'active'");
    expect(readFileSync('docs/runbooks/final-configuration.md', 'utf8')).toContain('SET reference_price_minor = 330000, direct_price_minor = 315000, referral_price_minor = 300000, influencer2_price_minor = 300000');
  });
});

type Lang = 'en' | 'am';
const REG = { en: 'Register Now', am: 'አሁን ይመዝገቡ' };
const ANSWER = { bertemios: 'Bertemios', ms: 'M_S Trading' };
const JOURNEYS = [
  { name: 'Kmoney', lang: 'en', key: 'discount_kmoney', source: 'influencer1', method: 'affiliate_link', discount: '300', fee: '3,000', price: 300000, link: 'ref_CREATOR' },
  { name: 'Kmoney', lang: 'am', key: 'discount_kmoney', source: 'influencer1', method: 'affiliate_link', discount: '300', fee: '3,000', price: 300000, link: 'ref_CREATOR' },
  { name: 'Bertemios', lang: 'en', key: 'discount_bertemios', source: 'influencer2', method: 'self_reported', discount: '300', fee: '3,000', price: 300000, answer: ANSWER.bertemios },
  { name: 'Bertemios', lang: 'am', key: 'discount_bertemios', source: 'influencer2', method: 'self_reported', discount: '300', fee: '3,000', price: 300000, answer: ANSWER.bertemios },
  { name: 'M_S Trading', lang: 'en', key: 'discount_ms', source: 'client_ads', method: 'self_reported', discount: '150', fee: '3,150', price: 315000, answer: ANSWER.ms },
  { name: 'M_S Trading', lang: 'am', key: 'discount_ms', source: 'client_ads', method: 'self_reported', discount: '150', fee: '3,150', price: 315000, answer: ANSWER.ms },
] as const;

describe('six acquisition journeys, with payment collection disabled', () => {
  let n = 0;
  for (const j of JOURNEYS) {
    it(`${j.lang} ${j.name}: no early disclosure, right attribution, discount message, completed registration, nothing else granted`, async () => {
      const u = String(7950000000 + ++n);
      const L = j.lang as Lang;
      const sent = () => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u).map((c) => String(c.params.text));
      await startIn(env, u, L, 'link' in j ? j.link : undefined);
      // 1. The welcome reveals no price, discount or special pricing (for a Kmoney link too).
      expect(lastReply(u)).toBe(t(L, 'link' in j ? 'affiliate_welcome' : 'direct_welcome'));
      expect(lastReply(u)).not.toMatch(/\d,\d{3}|Birr|ETB|ብር/);
      // 2. About, help and support neither disclose a discount nor change attribution.
      const attribution = () => q('SELECT acquisition_source s, attribution_method m, language l FROM participants WHERE telegram_user_id = ?', u);
      const before = attribution();
      for (const c of ['/about', '/help', '/support', '/language']) {
        await command(env, u, c);
        if (c !== '/language') expect(lastReply(u)).not.toMatch(/Congratulations|እንኳን ደስ አላችሁ/);
      }
      if (lastButtons(u).some(([l]) => l === 'English')) await tap(env, u, L === 'en' ? 'English' : 'አማርኛ'); // /language keeps the same language
      expect(attribution()).toEqual(before);
      await command(env, u, '/start'); // repeated /start: same welcome, same attribution
      expect(attribution()).toEqual(before);
      await tap(env, u, REG[L]);
      // 3. Registration starts: the neutral question for questionnaire customers, the discount for link customers.
      if ('answer' in j) {
        expect(lastReply(u)).toBe(t(L, 'register_needs_source'));
        expect(lastReply(u)).not.toMatch(/\d,\d{3}|Birr|ETB|ብር|🎁|🎟|💰/);
        const stale = lastButtons(u)[0]![1];
        await tap(env, u, j.answer);
        await press(env, u, stale); // a stale or replayed question button changes nothing
        expect(q('SELECT acquisition_source s FROM participants WHERE telegram_user_id = ?', u)).toEqual({ s: j.source });
      }
      // 4. The approved discount message, with dynamic amounts and Telegram HTML (no raw Markdown).
      const message = t(L, j.key, { standard_fee: '3,300', discount: j.discount, fee: j.fee });
      expect(sent().some((s) => s === message)).toBe(true);
      expect(message).toContain(L === 'en' ? `<b><s>3,300 Birr</s> ➔ ${j.fee} Birr</b>` : `<b><s>3,300 ብር</s> ➔ ${j.fee} ብር</b>`);
      expect(message).not.toMatch(/~~|\*\*/);
      expect(attribution()).toMatchObject({ s: j.source, m: j.method });
      expect(q('SELECT count(*) n FROM enrollments')).toEqual({ n: 0 }); // the discount message registers nothing yet
      // 5. Complete registration while payment collection is disabled; repeated presses create nothing twice.
      await press(env, u, 'n:complete'); // the Complete Registration button of the discount message
      expect(lastReply(u)).toMatch(L === 'en' ? /Your enrollment is pending payment verification/ : /ምዝገባዎ የክፍያ ማረጋገጫን በመጠባበቅ ላይ ነው/);
      expect(q('SELECT count(*) n, min(price_minor) p FROM enrollments')).toEqual({ n: 1, p: j.price });
      await press(env, u, 'n:complete'); // a repeated press creates nothing and announces nothing twice
      await command(env, u, '/start');
      await command(env, u, '/status');
      expect(lastReply(u)).toContain(L === 'en' ? `<b><s>3,300 Birr</s> ➔ ${j.fee} Birr</b>` : `<b><s>3,300 ብር</s> ➔ ${j.fee} ብር</b>`);
      expect(q('SELECT count(*) n FROM enrollments')).toEqual({ n: 1 });
      // 6. Registration alone: no revenue, no commission, no entitlement, no invitation, no group access, no payment details.
      expect(q('SELECT (SELECT count(*) FROM commission_earnings) c, (SELECT count(*) FROM allocations) a, (SELECT count(*) FROM entitlements) e, (SELECT count(*) FROM invites) i, (SELECT count(*) FROM payment_claims) p')).toEqual({ c: 0, a: 0, e: 0, i: 0, p: 0 });
      expect(mockTelegram.calls.some((c) => c.method === 'createChatInviteLink')).toBe(false);
      await command(env, u, '/payment');
      expect(lastReply(u)).not.toMatch(/Account holder|CBE account|telebirr/);
    });
  }

  it('the payment step stays truthfully closed while collection is off', async () => {
    const u = '7950000090';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    await command(env, u, '/pay');
    expect(lastReply(u)).toBe(t('en', 'payment_unavailable'));
    await command(env, u, '/help');
    await tap(env, u, 'Payment Information');
    expect(lastReply(u)).toBe(t('en', 'payment_unavailable'));
  });

  it('a registration attempt on a closed campaign says so and creates nothing', async () => {
    const u = '7950000091';
    db.raw.prepare(`UPDATE campaigns SET status = 'paused'`).run();
    await startIn(env, u, 'en', 'ref_CREATOR');
    await tap(env, u, 'Register Now');
    expect(lastReply(u)).toBe(t('en', 'registration_closed'));
    expect(q('SELECT count(*) n FROM enrollments')).toEqual({ n: 0 });
  });
});

describe('quoted prices are frozen; amount validation uses the enrollment price', () => {
  it('an older unpaid enrollment keeps what it was quoted, shown truthfully (never rewritten to today\'s price)', async () => {
    const u = '7950000200';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'Bertemios');
    await tap(env, u, 'Complete Registration');
    db.raw.prepare('DROP TRIGGER enrollments_immutable').run(); // test setup only: simulate rows written under earlier quotes
    db.raw.prepare('UPDATE enrollments SET price_minor = 315000').run();
    await command(env, u, '/status');
    expect(lastReply(u)).toContain('<b><s>3,300 Birr</s> ➔ 3,150 Birr</b>');
    db.raw.prepare('UPDATE enrollments SET price_minor = 330000').run();
    await command(env, u, '/status');
    expect(lastReply(u)).toContain('<b>3,300 Birr</b>');
    expect(lastReply(u)).not.toContain('<s>');
  });

  it('a claim must equal the enrollment price: the reference price is refused for everyone', async () => {
    make({ PAYMENT_FLOW_ENABLED: 'true' });
    const e = await enroll(env, '7950000300', undefined, 'client_ads');
    expect((await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26PRICE301', amountMinor: 330000 }, e.cookie)).json).toMatchObject({ error: 'amount_must_equal_price', priceMinor: 315000 });
    const k = await enroll(env, '7950000301', 'CREATOR');
    expect((await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26PRICE302', amountMinor: 315000 }, k.cookie)).json).toMatchObject({ error: 'amount_must_equal_price', priceMinor: 300000 });
  });
});

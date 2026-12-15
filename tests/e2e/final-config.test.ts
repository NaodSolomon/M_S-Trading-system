// MC-FINAL-CONFIG-001: official support routing, payment details withheld while payment collection is off, and the
// synthetic-report guard on real email. Mock transports only.
import { beforeEach, describe, expect, it } from 'vitest';
import { liveEmailProblems, type Env } from '../../apps/worker/src/core.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, command, lastButtons, lastReply, makeEnv, mockTelegram, startIn, tap } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const U = '7900000050';
const OFFICIAL = ['https://t.me/M_STrading_MASTERCLASS', 'https://t.me/M_STrading2'];
const REAL_DETAILS = 'Account holder: test holder\nCBE account: 0000000000001\ntelebirr: +251900000000';
beforeEach(() => ({ env, db } = makeEnv({ PAYMENT_INSTRUCTIONS: REAL_DETAILS, PAYMENT_INSTRUCTIONS_AM: REAL_DETAILS })));
const urlButtons = (to: string) => {
  const m = [...mockTelegram.calls].reverse().find((c) => c.method === 'sendMessage' && String(c.params.chat_id) === to);
  return ((m?.params.reply_markup as { inline_keyboard: { text: string; url?: string }[][] } | undefined)?.inline_keyboard ?? []).flat().filter((b) => b.url);
};
const flow = () => db.raw.prepare('SELECT step, nonce, expires_at FROM bot_flows WHERE telegram_user_id = ?').get(U);

describe('official customer support (WO-05)', () => {
  for (const l of ['en', 'am'] as const) {
    it(`${l}: both accounts as names and as separate clickable links; nothing is forwarded`, async () => {
      await startIn(env, U, l);
      await command(env, U, '/support');
      expect(lastReply(U)).toBe(t(l, 'support_official'));
      expect(lastReply(U)).toContain('@M_STrading_MASTERCLASS');
      expect(lastReply(U)).toContain('@M_STrading2');
      expect(urlButtons(U).map((b) => b.url)).toEqual(OFFICIAL);
      expect(urlButtons(U).map((b) => b.text)).toEqual(l === 'en' ? ['Contact Masterclass Support', 'Contact M_S Trading'] : ['የማስተርክላስ ድጋፍ ያግኙ', 'M_S Tradingን ያግኙ']);
      expect(db.raw.prepare('SELECT count(*) n FROM support_tickets').get()).toEqual({ n: 0 });
    });
  }

  it('opening support mid-payment leaves the payment step exactly as it was', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'Submit Receipt');
    await tap(env, U, 'CBE');
    const before = flow();
    await command(env, U, '/support');
    expect(urlButtons(U)).toHaveLength(2);
    expect(flow()).toEqual(before);
    await command(env, U, '/help');
    await tap(env, U, 'Continue');
    expect(lastReply(U)).toBe(t('en', 'send_receipt'));
  });

  it('the support accounts get no system privileges: they are not administrators and the commands stay refused', async () => {
    expect(env.ADMIN_TELEGRAM_IDS).toBe(ADMIN);
    await command(env, U, '/health');
    expect(lastReply(U)).toBe(t('en', 'not_understood'));
  });
});

describe('payment details while payment collection is disabled (WO-02, WO-06)', () => {
  it('an already registered customer never sees account details or a request to transfer', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'Payment Information');
    expect(lastReply(U)).toContain('CBE account'); // collection on: the configured instructions are shown
    env.PAYMENT_FLOW_ENABLED = 'false';
    for (const go of [() => command(env, U, '/help').then(() => tap(env, U, 'Payment Information'))]) {
      await go();
      expect(lastReply(U)).toBe(t('en', 'payment_unavailable'));
      expect(lastReply(U)).not.toMatch(/CBE account|telebirr|0000000000001/);
    }
    await command(env, U, '/help');
    await tap(env, U, 'Change Language');
    await tap(env, U, 'አማርኛ');
    await command(env, U, '/help');
    await tap(env, U, 'የክፍያ መረጃ');
    expect(lastReply(U)).toBe(t('am', 'payment_unavailable'));
    expect(db.raw.prepare('SELECT count(*) n FROM enrollments').get()).toEqual({ n: 1 }); // enrollment and its price untouched
  });
});

describe('real email never carries synthetic or staging reports to the genuine recipient (WO-07)', () => {
  const live = (o: Partial<Env>): Env => ({ ...env, EMAIL_MODE: 'resend', EMAIL_LIVE_ENABLED: 'true', RESEND_API_KEY: 're_0123456789abcdefghij', EMAIL_FROM: 'M_S Trading <reports@mstrading.et>', ...o });
  it('non-production: delivery only to the declared test address', () => {
    const kmoney = 'affiliate@mstrading.et';
    expect(liveEmailProblems(live({ ENVIRONMENT: 'test', INFLUENCER_1_EMAIL: kmoney })).join()).toContain('EMAIL_TEST_RECIPIENT');
    expect(liveEmailProblems(live({ ENVIRONMENT: 'test', INFLUENCER_1_EMAIL: kmoney, EMAIL_TEST_RECIPIENT: 'founder@mstrading.et' })).join()).toContain('EMAIL_TEST_RECIPIENT');
    expect(liveEmailProblems(live({ ENVIRONMENT: 'test', INFLUENCER_1_EMAIL: 'Founder@mstrading.et', EMAIL_TEST_RECIPIENT: 'founder@mstrading.et' }))).toEqual([]);
  });
  it('production sends to the configured recipient and needs no test address', () => {
    expect(liveEmailProblems(live({ ENVIRONMENT: 'production', INFLUENCER_1_EMAIL: 'affiliate@mstrading.et' }))).toEqual([]);
  });
});

describe('questionnaire, Grade 12 notice and final prices (MC-HOTFIX-002)', () => {
  const labelsOf = () => [...mockTelegram.calls].reverse().find((c) => c.method === 'sendMessage' && String(c.params.chat_id) === U)!;
  const G12 = {
    en: ['🎁 <b>Special Discount for Grade 12 Students</b>', 'Students who did not pass the Grade 12 National Examination are eligible for an additional enrollment discount upon providing valid proof of their examination results.', 'To claim this discount and complete your registration, please contact:', '➡️ <a href="https://t.me/M_STrading_MASTERCLASS">@M_STrading_MASTERCLASS</a>'],
    am: ['🎁 <b>ለ12ኛ ክፍል ተማሪዎች የተዘጋጀ ልዩ ቅናሽ</b>', 'የ12ኛ ክፍል ብሔራዊ ፈተናን ያላለፉ ተማሪዎች የፈተና ውጤታቸውን ትክክለኛ ማስረጃ ሲያቀርቡ ተጨማሪ የምዝገባ ቅናሽ ያገኛሉ።', 'ይህንን ቅናሽ ለማግኘት እና ምዝገባዎን ለማጠናቀቅ እባክዎ የሚከተለውን አድራሻ ያናግሩ፦', '➡️ <a href="https://t.me/M_STrading_MASTERCLASS">@M_STrading_MASTERCLASS</a>'],
  };
  const FEE = {
    en: (o: string, d: string, f: string) => `💰 Original enrollment fee: ${o} ETB\n\n🎁 Your discount: ${d} ETB\n\n✔️ Your enrollment fee: <b>${f} ETB</b>`,
    am: (o: string, d: string, f: string) => `💰 መደበኛ የምዝገባ ክፍያ፦ ${o} ብር\n\n🎁 የተሰጥዎት ቅናሽ፦ ${d} ብር\n\n✔️ የሚከፍሉት የምዝገባ ክፍያ፦ <b>${f} ብር</b>`,
  };

  for (const l of ['en', 'am'] as const) {
    it(`${l}: welcome = approved Grade 12 notice (clickable, once) + a neutral question with two plain buttons; no price or discount hint`, async () => {
      ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios' }));
      await startIn(env, U, l);
      const m = labelsOf();
      const text = String(m.params.text);
      expect(text).toContain(G12[l].join('\n\n'));
      expect(text.split('@M_STrading_MASTERCLASS</a>')).toHaveLength(2);
      expect(text.indexOf(G12[l][0]!)).toBeLessThan(text.indexOf('📍')); // the notice comes before the question
      const question = text.split('\n\n').at(-1)!;
      expect(question).not.toMatch(/\d|ETB|ብር|discount|ቅናሽ|🎁|🎟|💰|✔️/);
      expect(text).not.toMatch(/\d{1,3},\d{3}|ETB|ብር/);
      const buttons = (m.params.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.flat().map((b) => b.text);
      expect(buttons).toEqual(['Bertemios', 'M_S Trading']);
      for (const b of buttons) expect(b).not.toMatch(/\d|ETB|%|\p{Extended_Pictographic}/u);
      // The bot never asks for exam documents and never changes a fee on a claim of eligibility.
      expect(text).not.toMatch(/upload|send (us )?(your|a) (document|photo)|ሰነድ ይላኩ/i);
    });
  }

  it('answers: Bertemios 3,000 (300 off), M_S Trading 3,150 (150 off), Kmoney link 3,000 (300 off): all against 3,300, in both languages', async () => {
    ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios' }));
    await startIn(env, U, 'en');
    await tap(env, U, 'Bertemios');
    expect(lastReply(U)).toBe(FEE.en('3,300', '300', '3,000'));
    const V = '7900000051';
    await startIn(env, V, 'am');
    await tap(env, V, 'M_S Trading');
    expect(lastReply(V)).toBe(FEE.am('3,300', '150', '3,150'));
    const K = '7900000052';
    await startIn(env, K, 'en', 'ref_CREATOR');
    expect(lastReply(K)).toContain(G12.en.join('\n\n'));
    expect(lastReply(K)).toContain(FEE.en('3,300', '300', '3,000'));
    expect(lastButtons(K).some(([, d]) => d.startsWith('src:'))).toBe(false);
    expect(db.raw.prepare('SELECT acquisition_source s, attribution_method m FROM participants WHERE telegram_user_id = ?').get(K)).toEqual({ s: 'influencer1', m: 'affiliate_link' });
    // Frozen at registration from the server price, never the 3,300 reference.
    for (const [u, price] of [[U, 300000], [V, 315000], [K, 300000]] as const) {
      await tap(env, u, u === V ? 'አሁን ይመዝገቡ' : 'Register Now');
      expect(db.raw.prepare('SELECT price_minor p FROM enrollments e JOIN participants x ON x.id = e.participant_id WHERE x.telegram_user_id = ?').get(u)).toEqual({ p: price });
    }
    expect(db.raw.prepare('SELECT count(*) n FROM enrollments WHERE price_minor = 330000').get()).toEqual({ n: 0 });
  });

  it('custom emoji ids render as tg-emoji with the Unicode inside; a refused custom emoji is retried once as plain Unicode, buttons and data intact', async () => {
    const { CUSTOM_EMOJI } = await import('../../apps/worker/src/telegram/emoji.ts');
    const { sendReply } = await import('../../apps/worker/src/telegram/customer.ts');
    CUSTOM_EMOJI['🎟'] = '5368324170671202286';
    try {
      const markup = { inline_keyboard: [[{ text: 'Register Now', callback_data: 'n:register', icon_custom_emoji_id: '5368324170671202286' }]] };
      await sendReply(env, U, { text: '🎟 Fee <b>3,000 ETB</b> &amp; more', parse_mode: 'HTML', reply_markup: markup });
      const sent = mockTelegram.calls.filter((c) => c.method === 'sendMessage');
      expect(sent[0]!.params.text).toBe('<tg-emoji emoji-id="5368324170671202286">🎟</tg-emoji> Fee <b>3,000 ETB</b> &amp; more');
      mockTelegram.calls.length = 0;
      const { TelegramApiError } = await import('../../apps/worker/src/telegram/client.ts');
      let n = 0;
      mockTelegram.fail = (m) => (m === 'sendMessage' && ++n === 1 ? new TelegramApiError('sendMessage', 'Bad Request: invalid custom emoji', 400) : undefined);
      await sendReply(env, U, { text: '🎟 Fee <b>3,000 ETB</b>', parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'Register Now', callback_data: 'n:register', icon_custom_emoji_id: '5368324170671202286' }]] } });
      const after = mockTelegram.calls.filter((c) => c.method === 'sendMessage');
      expect(after).toHaveLength(2);
      expect(after[1]!.params.text).toBe('🎟 Fee <b>3,000 ETB</b>');
      expect(JSON.stringify(after[1]!.params.reply_markup)).toBe('{"inline_keyboard":[[{"text":"Register Now","callback_data":"n:register"}]]}');
    } finally {
      delete CUSTOM_EMOJI['🎟'];
      mockTelegram.fail = null;
    }
  });
});

// MC-FINAL-CONFIG-001: official support routing, payment details withheld while payment collection is off, and the
// synthetic-report guard on real email. Mock transports only.
import { beforeEach, describe, expect, it } from 'vitest';
import { liveEmailProblems, type Env } from '../../apps/worker/src/core.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, command, lastReply, makeEnv, mockTelegram, startIn, tap } from '../helpers/env.ts';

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

describe('questionnaire, Grade 12 notice and emoji (WO-11, WO-12, WO-13, WO-14)', () => {
  const labelsOf = () => [...mockTelegram.calls].reverse().find((c) => c.method === 'sendMessage' && String(c.params.chat_id) === U)!;
  const G12 = { en: 'If you are a Grade 12 student, please use the following Telegram username to register:', am: 'የ12ኛ ክፍል ተማሪ የሆናችሁ ለመመዝገብ ይህንን የተጠቃሚ ስም (Username) ይጠቀሙ፦' };

  for (const l of ['en', 'am'] as const) {
    it(`${l}: the question shows two plain source buttons, no price or discount; the Grade 12 notice is a clickable username, once`, async () => {
      ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios' }));
      await startIn(env, U, l);
      const m = labelsOf();
      const text = String(m.params.text);
      expect(text).toContain(G12[l]);
      expect(text).toContain('<a href="https://t.me/M_STrading_MASTERCLASS">@M_STrading_MASTERCLASS</a>');
      expect(text.split('@M_STrading_MASTERCLASS</a>')).toHaveLength(2); // exactly once
      expect(text).not.toMatch(/\d{1,3},\d{3}|ETB|ብር|discount|ቅናሽ/);
      const buttons = (m.params.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.flat().map((b) => b.text);
      expect(buttons).toEqual(['Bertemios', 'M_S Trading']);
      for (const b of buttons) expect(b).not.toMatch(/\d|ETB|%|\p{Extended_Pictographic}/u);
    });
  }

  it('the answers show the right fee: Bertemios 3,150 with the 150 discount, M_S Trading 3,300 without any discount line', async () => {
    ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios' }));
    await startIn(env, U, 'en');
    await tap(env, U, 'Bertemios');
    expect(lastReply(U)).toContain('Original enrollment fee: 3,300 ETB');
    expect(lastReply(U)).toContain('Your discount: 150 ETB');
    expect(lastReply(U)).toContain('Your enrollment fee: <b>3,150 ETB</b>');
    const V = '7900000051';
    await startIn(env, V, 'en');
    await tap(env, V, 'M_S Trading');
    expect(lastReply(V)).toContain('Your enrollment fee is <b>3,300 ETB</b>');
    expect(lastReply(V)).not.toMatch(/discount/i);
  });

  it('an affiliate-link customer still gets 3,000 ETB with no question, and sees the Grade 12 notice', async () => {
    await startIn(env, U, 'en', 'ref_CREATOR');
    expect(lastReply(U)).toContain(G12.en);
    expect(lastReply(U)).toContain('Your enrollment fee is <b>3,000 ETB</b>');
    expect(db.raw.prepare('SELECT acquisition_source s, attribution_method m FROM participants').get()).toEqual({ s: 'influencer1', m: 'affiliate_link' });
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

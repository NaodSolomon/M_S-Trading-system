// MC-LIVE-CORRECTIONS-019 WO-02/03. A valid Kmoney referral gives the same business outcome in English and in Amharic, with the
// demonstration reset on or off, for a fresh customer and for one who registered before. Language is presentation only.
// Fictional customers, in-memory database, mock Telegram.
import { describe, expect, it } from 'vitest';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { command, lastButtons, lastReply, makeEnv, mockTelegram, startIn, tap } from '../helpers/env.ts';

type L = 'en' | 'am';
const VIDEO = 'BAACAgQAAxkBAAIQAFILEFILEFILEFILEFILEFILE';
const make = (demo: 'true' | 'false') => makeEnv({ INFLUENCER_2_NAME: 'Bertemios', DEMO_RESET_ON_START: demo, MASTERCLASS_VIDEO_FILE_ID: VIDEO, MASTERCLASS_VIDEO_PUBLIC: 'true' });
const asked = (u: string) => lastButtons(u).some(([, d]) => d.startsWith('src:'));
const videos = (u: string) => mockTelegram.calls.filter((c) => c.method === 'sendVideo' && String(c.params.chat_id) === u).length;
type Ctx = ReturnType<typeof make>;
const snapshot = ({ db }: Ctx, u: string) => ({
  participant: db.raw.prepare(`SELECT acquisition_source s, attribution_method m, (attribution_affiliate_id IS NOT NULL) aff FROM participants WHERE telegram_user_id = ?`).get(u),
  enrollment: db.raw.prepare(`SELECT price_minor, pricing_basis, (affiliate_id IS NOT NULL) aff, status FROM enrollments`).get(),
});

/** /start with a link (or none), the language, Register Now, then Complete Registration: what the customer sees on the way. */
async function journey({ env }: Ctx, u: string, lang: L, payload?: string, pick?: string) {
  await startIn(env, u, lang, payload);
  const welcome = lastReply(u);
  await tap(env, u, BUTTONS.register[lang]);
  const questionnaire = asked(u);
  if (questionnaire && pick) await tap(env, u, pick);
  const discount = lastReply(u);
  await tap(env, u, BUTTONS.complete[lang]);
  return { welcome, questionnaire, discount };
}

describe.each(['false', 'true'] as const)('valid Kmoney link, DEMO_RESET_ON_START=%s', (demo) => {
  it('English and Amharic: link recognised, questionnaire skipped, intro video, the Kmoney discount, Kmoney price and referral; identical records', async () => {
    const out: Record<L, ReturnType<typeof snapshot>> = {} as never;
    for (const [i, lang] of (['en', 'am'] as const).entries()) {
      const c = make(demo);
      mockTelegram.calls.length = 0;
      const u = `79919${demo === 'true' ? 1 : 0}000${i}`;
      const j = await journey(c, u, lang, 'ref_CREATOR');
      expect(j.welcome).toBe(t(lang, 'affiliate_welcome'));
      expect(j.questionnaire).toBe(false);
      expect(videos(u)).toBe(1); // the introduction, before the discount, once
      expect(j.discount).toMatch(lang === 'en' ? /3,000 Birr/ : /3,000 ብር/);
      expect(j.discount).not.toBe(t(lang, 'register_needs_source'));
      out[lang] = snapshot(c, u);
      expect(out[lang]).toEqual({ participant: { s: 'influencer1', m: 'affiliate_link', aff: 1 }, enrollment: { price_minor: 300000, pricing_basis: 'influencer1_link', aff: 1, status: 'pending_payment' } });
    }
    expect(out.am).toEqual(out.en); // language changes the words only
  });

  it('a customer who registered before restarts through the link in either language (unpaid): Kmoney replaces the earlier category', async () => {
    for (const lang of ['en', 'am'] as const) {
      const c = make(demo);
      const u = '7991930001';
      await journey(c, u, lang, undefined, 'Bertemios'); // first time: the questionnaire
      expect(snapshot(c, u).enrollment).toMatchObject({ pricing_basis: 'influencer2' });
      await command(c.env, u, '/start ref_CREATOR');
      if (demo === 'false') {
        // Commercial behaviour: first touch is final; the customer keeps their enrollment and category.
        expect(snapshot(c, u).enrollment).toMatchObject({ pricing_basis: 'influencer2', price_minor: 300000 });
        continue;
      }
      await tap(env(c), u, lang === 'en' ? 'English' : 'አማርኛ');
      await tap(env(c), u, BUTTONS.register[lang]);
      expect(asked(u)).toBe(false);
      await tap(env(c), u, BUTTONS.complete[lang]);
      expect(snapshot(c, u).enrollment).toEqual({ price_minor: 300000, pricing_basis: 'influencer1_link', aff: 1, status: 'pending_payment' });
      expect(c.db.raw.prepare('SELECT count(*) n FROM enrollments').get()).toEqual({ n: 1 });
    }
  });
});
const env = (c: Ctx) => c.env;

describe('without a valid link the questionnaire is asked, in both languages', () => {
  it.each([
    ['no payload', undefined],
    ['unknown code', 'ref_NOSUCHCODE'],
    ['malformed payload', 'ref_'],
    ['another kind of payload', 'campaign_x'],
  ])('%s', async (_n, payload) => {
    for (const lang of ['en', 'am'] as const) for (const demo of ['false', 'true'] as const) {
      const c = make(demo);
      const u = '7991940001';
      const j = await journey(c, u, lang, payload, lang === 'en' ? 'M_S Trading' : 'M_S Trading');
      expect(j.questionnaire, `${lang}/${demo}`).toBe(true);
      expect(snapshot(c, u)).toEqual({ participant: { s: 'client_ads', m: 'self_reported', aff: 0 }, enrollment: { price_minor: 315000, pricing_basis: 'client_ads', aff: 0, status: 'pending_payment' } });
    }
  });
  it('Bertemios in Amharic and in English: the same category and price', async () => {
    const rows = [];
    for (const lang of ['en', 'am'] as const) {
      const c = make('false');
      await journey(c, '7991950001', lang, undefined, 'Bertemios');
      rows.push(snapshot(c, '7991950001'));
    }
    expect(rows[0]).toEqual(rows[1]);
    expect(rows[0]!.enrollment).toMatchObject({ price_minor: 300000, pricing_basis: 'influencer2' });
  });
});

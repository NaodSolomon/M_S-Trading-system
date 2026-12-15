// MC-FINAL-PRICING-003: the final price model is what the database holds, what the bot shows in every conversation that
// quotes a fee (English and Amharic), what the enrollment freezes, and what the claim and the analytics use.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../../apps/worker/src/core.ts';
import { call, command, enroll, lastReply, makeEnv, startIn, tap } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios' })));

const COMPACT = {
  en: (f: string) => `<b><s>3,300 birr</s> ➔ ${f} birr</b>`,
  am: (f: string) => `<b><s>3,300 ብር</s> ➔ ${f} ብር</b>`,
};

describe('campaign configuration', () => {
  it('the schema, the local seed and the production seed template use the final model', () => {
    expect(q(`SELECT reference_price_minor r, direct_price_minor d, referral_price_minor k, influencer2_price_minor b FROM campaigns`)).toEqual({ r: 330000, d: 315000, k: 300000, b: 300000 });
    const prod = readFileSync('apps/worker/seed/production-campaign.example.sql', 'utf8');
    expect(prod).toContain("315000, 300000, 300000, 330000, 'active'");
    expect(prod).toMatch(/reference_price_minor 330000[\s\S]*direct_price_minor\s+315000[\s\S]*referral_price_minor\s+300000[\s\S]*influencer2_price_minor 300000/);
    const doc = readFileSync('docs/runbooks/final-configuration.md', 'utf8');
    expect(doc).toContain('SET reference_price_minor = 330000, direct_price_minor = 315000, referral_price_minor = 300000, influencer2_price_minor = 300000');
  });
});

describe('every conversation that quotes a fee shows the compact price, in both languages', () => {
  const cases = [
    ['en', 'Kmoney link', '3,000', (u: string, l: 'en' | 'am') => startIn(env, u, l, 'ref_CREATOR')],
    ['am', 'Kmoney link', '3,000', (u: string, l: 'en' | 'am') => startIn(env, u, l, 'ref_CREATOR')],
    ['en', 'Bertemios', '3,000', async (u: string, l: 'en' | 'am') => (await startIn(env, u, l), tap(env, u, 'Bertemios'))],
    ['am', 'Bertemios', '3,000', async (u: string, l: 'en' | 'am') => (await startIn(env, u, l), tap(env, u, 'Bertemios'))],
    ['en', 'M_S Trading', '3,150', async (u: string, l: 'en' | 'am') => (await startIn(env, u, l), tap(env, u, 'M_S Trading'))],
    ['am', 'M_S Trading', '3,150', async (u: string, l: 'en' | 'am') => (await startIn(env, u, l), tap(env, u, 'M_S Trading'))],
  ] as const;
  let n = 0;
  for (const [lang, source, fee, enter] of cases) {
    it(`${lang} ${source}: question answer, registration confirmation and /status agree on 3,300 struck through then ${fee}`, async () => {
      const u = String(7950000000 + ++n);
      await enter(u, lang);
      expect(lastReply(u)).toContain(COMPACT[lang](fee));
      await tap(env, u, lang === 'en' ? 'Register Now' : 'አሁን ይመዝገቡ');
      expect(lastReply(u)).toContain(COMPACT[lang](fee)); // registration confirmation
      await command(env, u, '/status');
      expect(lastReply(u)).toContain(COMPACT[lang](fee)); // payment status of an unpaid enrollment
      expect(q(`SELECT price_minor p FROM enrollments e JOIN participants x ON x.id = e.participant_id WHERE x.telegram_user_id = ?`, u)).toEqual({ p: fee === '3,000' ? 300000 : 315000 });
      expect(q('SELECT count(*) n FROM enrollments WHERE price_minor = 330000')).toEqual({ n: 0 }); // nobody is quoted the reference price
    });
  }

  it('no price or discount before the customer answers the questionnaire', async () => {
    const u = '7950000100';
    await startIn(env, u, 'en');
    expect(lastReply(u)).not.toMatch(/\d,\d{3}|birr|ETB/);
    await startIn(env, '7950000101', 'am');
    expect(lastReply('7950000101')).not.toMatch(/\d,\d{3}|ብር|ETB/);
  });
});

describe('quoted prices are frozen; amount validation uses the enrollment price', () => {
  it('an older unpaid enrollment keeps what it was quoted, shown truthfully (never rewritten to today\'s price)', async () => {
    const u = '7950000200';
    await startIn(env, u, 'en');
    await tap(env, u, 'Bertemios');
    await tap(env, u, 'Register Now');
    db.raw.prepare('DROP TRIGGER enrollments_immutable').run(); // test setup only: simulate a row written under the earlier 3,150 quote
    db.raw.prepare('UPDATE enrollments SET price_minor = 315000').run();
    await command(env, u, '/status');
    expect(lastReply(u)).toContain(COMPACT.en('3,150'));
    db.raw.prepare('UPDATE enrollments SET price_minor = 330000').run(); // and one quoted at the old reference price
    await command(env, u, '/status');
    expect(lastReply(u)).toContain('<b>3,300 birr</b>');
    expect(lastReply(u)).not.toContain('<s>');
  });

  it('a claim must equal the enrollment price: the reference price is refused for everyone', async () => {
    const e = await enroll(env, '7950000300', undefined, 'client_ads');
    const bad = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26PRICE301', amountMinor: 330000 }, e.cookie);
    expect(bad.json).toMatchObject({ error: 'amount_must_equal_price', priceMinor: 315000 });
    const k = await enroll(env, '7950000301', 'CREATOR');
    expect((await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26PRICE302', amountMinor: 315000 }, k.cookie)).json).toMatchObject({ error: 'amount_must_equal_price', priceMinor: 300000 });
  });
});

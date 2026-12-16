// MC-HOTFIX-002 WO-01: DEMO_RESET_ON_START lets one Telegram account repeat every onboarding journey, never touches money.
import { beforeEach, describe, expect, it } from 'vitest';
import { config, type Env } from '../../apps/worker/src/core.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, command, lastButtons, lastReply, makeEnv, press, startIn, tap } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const U = '7900000070';
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const row = () => q('SELECT language, acquisition_source s, attribution_method m, attribution_affiliate_id a FROM participants WHERE telegram_user_id = ?', U);
const make = (o: Partial<Env> = {}) => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', ...o }));

describe('configuration', () => {
  it('is off by default, needs exactly "true", and cannot operate in production', () => {
    expect(config(makeEnv().env).demoReset).toBe(false);
    for (const v of ['TRUE', '1', 'yes', '', undefined]) expect(config(makeEnv({ DEMO_RESET_ON_START: v }).env).demoReset).toBe(false);
    expect(config(makeEnv({ DEMO_RESET_ON_START: 'true' }).env).demoReset).toBe(true);
    expect(config(makeEnv({ DEMO_RESET_ON_START: 'true', ENVIRONMENT: 'production' }).env).demoReset).toBe(false);
  });
});

describe('disabled (default): first touch is final', () => {
  it('a second /start keeps language, source and price', async () => {
    make();
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    const before = row();
    await command(env, U, '/start ref_CREATOR');
    expect(row()).toEqual(before);
    expect(lastReply(U)).toContain('<b><s>3,300 Birr</s> ➔ 3,150 Birr</b>');
  });
});

describe('enabled: repeatable demonstrations for an unregistered account', () => {
  beforeEach(() => make({ DEMO_RESET_ON_START: 'true' }));

  it('M_S Trading, then a Kmoney link, then plain /start: each starts fresh with the language picker', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    expect(row()).toMatchObject({ s: 'client_ads', language: 'en' }); // answered, not yet registered
    await command(env, U, '/start ref_CREATOR');
    expect(lastReply(U)).toBe(t('en', 'welcome_language')); // language asked again
    expect(row()).toMatchObject({ s: 'influencer1', m: 'affiliate_link', language: null }); // the new link is recorded, the old source is gone
    await tap(env, U, 'English');
    expect(lastReply(U)).not.toMatch(/Birr|ETB/); // the welcome reveals nothing
    await tap(env, U, 'Register Now');
    expect(lastReply(U)).toContain('💰 Enrollment Fee: <b><s>3,300 Birr</s> ➔ 3,000 Birr</b>');
    expect(lastButtons(U).some(([, d]) => d.startsWith('src:'))).toBe(false);
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('en', 'welcome_language'));
    expect(row()).toEqual({ language: null, s: null, m: null, a: null });
    await tap(env, U, 'አማርኛ');
    await tap(env, U, 'አሁን ይመዝገቡ');
    expect(lastButtons(U).map(([l]) => l)).toEqual(['Bertemios', 'M_S Trading']); // ordinary question again
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'demo_reset'`).n).toBe(3);
  });

  it('old questionnaire buttons cannot overwrite the new conversation', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    const old = lastButtons(U).find(([l]) => l === 'Bertemios')![1];
    await command(env, U, '/start');
    await press(env, U, old);
    expect(row()).toMatchObject({ s: null });
    await command(env, U, '/start');
    await tap(env, U, 'English');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    expect(row()).toMatchObject({ s: 'client_ads' });
  });

  it('/help, /status and /language never reset anything', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'Bertemios');
    await tap(env, U, 'Complete Registration');
    const before = row();
    for (const c of ['/help', '/status', '/language']) await command(env, U, c);
    expect(row()).toEqual(before);
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'demo_reset'`).n).toBe(1); // only the first /start
  });

  // MC-LIVE-TESTING-018: every customer, no allowlist. An enrolled customer's conversation is replayed; the enrollment is never touched.
  const enrollment = () => q('SELECT count(*) n, min(id) id, min(price_minor) p, min(status) s FROM enrollments');
  it('an unpaid, enrolled customer restarts at the language picker and replays the registration; the enrollment, price and attribution stay', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    const before = { e: enrollment(), p: row(), audit: q(`SELECT count(*) n FROM audit_log WHERE action <> 'demo_reset'`) };
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('en', 'welcome_language'));
    expect(row()).toEqual({ ...before.p, language: null }); // attribution untouched
    await tap(env, U, 'English');
    expect(lastReply(U)).toBe(t('en', 'direct_welcome'));
    await tap(env, U, 'Register Now');
    expect(lastButtons(U).map(([l]) => l)).toContain('Complete Registration');
    expect(lastButtons(U).some(([, d]) => d.startsWith('src:'))).toBe(false); // the recorded source is not asked again
    await tap(env, U, 'Complete Registration');
    expect(lastReply(U)).toContain('pending payment verification');
    expect(enrollment()).toEqual(before.e); // no second enrollment, same price
    expect(q(`SELECT count(*) n FROM audit_log WHERE action <> 'demo_reset'`)).toEqual(before.audit);
    await command(env, U, '/start'); // again and again: still one enrollment
    await command(env, U, '/start');
    expect(enrollment()).toEqual(before.e);
  });

  it('no allowlist or role: any account restarts, and one account never affects another', async () => {
    const V = '7900000071';
    for (const u of [U, V]) {
      await startIn(env, u, 'en');
      await tap(env, u, 'Register Now');
      await tap(env, u, 'Bertemios');
      await tap(env, u, 'Complete Registration');
    }
    const other = q('SELECT language, acquisition_source s FROM participants WHERE telegram_user_id = ?', V);
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('en', 'welcome_language'));
    expect(q('SELECT language, acquisition_source s FROM participants WHERE telegram_user_id = ?', V)).toEqual(other);
    await command(env, V, '/status');
    expect(lastReply(V)).toContain('pending payment verification'); // V's own state, not U's replay
  });

  it('switching the setting off restores normal recovery at once: /start shows the pending-payment menu', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    await command(env, U, '/start'); // a replay is open (language picker shown)
    env = { ...env, DEMO_RESET_ON_START: 'false' };
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('en', 'welcome_language')); // language was cleared by the reset: it is asked once, as in any recovery
    await tap(env, U, 'English');
    expect(lastReply(U)).toContain('pending payment verification');
    expect(lastButtons(U).map(([l]) => l)).toContain('Submit Receipt'); // no welcome, no replay
    for (const bad of ['TRUE', '1', '', 'yes']) {
      env = { ...env, DEMO_RESET_ON_START: bad };
      await command(env, U, '/start');
      expect(lastReply(U)).toContain('pending payment verification');
    }
  });

  it('does not open administrator access to anyone', async () => {
    await startIn(env, U, 'en');
    await command(env, U, '/health');
    expect(lastReply(U)).toBe(t('en', 'not_understood'));
    expect(ADMIN).not.toBe(U);
  });
});

describe('production', () => {
  it('ignores the setting entirely (first touch stays final)', async () => {
    make({ DEMO_RESET_ON_START: 'true', ENVIRONMENT: 'production' });
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    const before = row();
    await command(env, U, '/start');
    expect(row()).toEqual(before);
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'demo_reset'`).n).toBe(0);
  });
});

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
  const enr = () => q('SELECT id, price_minor p, pricing_basis b, affiliate_id a, status FROM enrollments');
  it('018B: an unpaid enrollment is restarted and re-priced for a different category; same enrollment, no second one', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    const first = enr();
    expect(first).toMatchObject({ b: 'client_ads', a: null, status: 'pending_payment' });
    // 1. The whole journey again, now choosing Bertemios.
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('en', 'welcome_language'));
    expect(row()).toEqual({ language: null, s: null, m: null, a: null }); // restarted
    await tap(env, U, 'English');
    expect(lastReply(U)).toBe(t('en', 'direct_welcome'));
    await tap(env, U, 'Register Now');
    expect(lastButtons(U).map(([l]) => l)).toEqual(['Bertemios', 'M_S Trading']); // the ordinary question, nothing else selectable
    await tap(env, U, 'Bertemios');
    await tap(env, U, 'Complete Registration');
    const second = enr();
    expect(second).toMatchObject({ id: first.id, b: 'influencer2', a: null, status: 'pending_payment' });
    expect(second.p).toBe(300000); // Bertemios pays 3,000
    expect(lastReply(U)).toContain('3,000 Birr');
    expect(row()).toMatchObject({ s: 'influencer2', m: 'self_reported' });
    expect(q('SELECT count(*) n FROM enrollments').n).toBe(1);
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'enrollment_reselected'`).n).toBe(1);
    // 2. Again, now through the validated Kmoney link (the only way to get that category).
    await command(env, U, '/start ref_CREATOR');
    expect(row()).toMatchObject({ s: 'influencer1', m: 'affiliate_link', language: null });
    await tap(env, U, 'English');
    await tap(env, U, 'Register Now');
    expect(lastButtons(U).some(([, d]) => d.startsWith('src:'))).toBe(false);
    await tap(env, U, 'Complete Registration');
    expect(enr()).toMatchObject({ id: first.id, b: 'influencer1_link', status: 'pending_payment', p: 300000 });
    expect(enr().a).toBeTruthy(); // the validated affiliate
    // 3. And back to M_S Trading: the Kmoney link is gone with the reset, never inherited.
    await command(env, U, '/start');
    await tap(env, U, 'English');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    expect(enr()).toMatchObject({ id: first.id, b: 'client_ads', a: null, p: first.p });
    expect(q('SELECT count(*) n FROM enrollments').n).toBe(1);
  });

  it('018B: the database refuses a re-pricing without the authorization, for a paid enrollment, and while a claim is open', async () => {
    await startIn(env, U, 'en');
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
    const id = enr().id as string;
    const reprice = () => db.raw.prepare('UPDATE enrollments SET price_minor = 1000, affiliate_id = NULL, pricing_basis = ? WHERE id = ?').run('influencer2', id);
    expect(reprice).toThrow(/immutable/); // no authorization row: the original rule
    expect(() => db.raw.prepare('UPDATE enrollments SET pricing_basis = ? WHERE id = ?').run('influencer2', id)).toThrow(/immutable/);
    db.raw.prepare(`INSERT INTO settings (key, value) VALUES (?, '1')`).run(`enrollment_reselect:${id}`);
    db.raw.prepare(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, created_at) VALUES ('c_open', ?, 'telebirr', 'QAOPEN0001', 315000, '2026-12-11')`).run(id);
    expect(reprice).toThrow(/immutable/); // a claim is open
    db.raw.prepare(`UPDATE payment_claims SET status = 'rejected' WHERE id = 'c_open'`).run();
    expect(() => db.raw.prepare('UPDATE enrollments SET participant_id = ? WHERE id = ?').run('p_other', id)).toThrow(); // identity never
    expect(() => db.raw.prepare(`UPDATE enrollments SET currency = 'ETB', campaign_id = 'x' WHERE id = ?`).run(id)).toThrow();
    reprice(); // authorized, unpaid, no open claim: the one permitted case
    expect(enr()).toMatchObject({ p: 1000, b: 'influencer2' });
    db.raw.prepare(`UPDATE enrollments SET status = 'paid' WHERE id = ?`).run(id);
    expect(() => db.raw.prepare('UPDATE enrollments SET price_minor = 5 WHERE id = ?').run(id)).toThrow(/immutable/); // paid: final, authorization or not
    expect(q(`SELECT status, amount_minor FROM payment_claims WHERE id = 'c_open'`)).toEqual({ status: 'rejected', amount_minor: 315000 }); // the claim keeps its own amount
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

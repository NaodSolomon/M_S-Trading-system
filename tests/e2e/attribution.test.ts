// WO-040/041/042, corrected by WO-052/053 (owner decision D21): three active sources. Influencer 1 only through a
// validated affiliate link; the direct-entry question has exactly two answers (Influencer 2, M_S Trading).
// Mock Telegram transport; synthetic accounts.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, T0, call, clock, command, enroll, lastButtons, lastReply, makeEnv, mockTelegram, press, tap, telegramLogin, webhook } from '../helpers/env.ts';
import { createD1, migrationsDir, seedLegacy } from '../helpers/d1.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Env } from '../../apps/worker/src/core.ts';
import { categoryOf } from '@mc/domain';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const U = '7400000001';
const V = '7400000002';
const lastCallback = () => [...mockTelegram.calls].reverse().find((c) => c.method === 'answerCallbackQuery')?.params.text;

beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)', INFLUENCER_2_NAME: 'Creator Two (SYNTHETIC)', PUBLIC_BASE_URL: 'https://enroll.example.test' })));

/** /start (with an optional payload); a first-time user picks English on the bilingual welcome. */
async function begin(from: string, payload?: string) {
  await command(env, from, payload ? `/start ${payload}` : '/start');
  if (lastButtons(from).some(([l]) => l === 'English')) await tap(env, from, 'English');
}

/** The neutral question follows Register Now (never the welcome). */
async function beginQ(from: string) {
  await begin(from);
  await tap(env, from, 'Register Now');
}

async function answer(from: string, label: string) {
  await begin(from);
  await tap(env, from, 'Register Now'); // the questionnaire follows Register Now
  const btn = lastButtons(from).find(([l]) => l === label)!;
  await press(env, from, btn[1]);
  return btn[1];
}

describe('Flow B questionnaire', () => {
  it('direct entry shows exactly two answers: Influencer 2 and M_S Trading; never Influencer 1 or a catch-all', async () => {
    await beginQ(U);
    expect(lastReply(U)).toBe('📍 Before you register, how did you hear about our masterclass?'); // reveals no price or discount
    expect(lastReply(U)).not.toMatch(/ETB/);
    expect(lastButtons(U).map(([l]) => l)).toEqual(['Creator Two (SYNTHETIC)', 'M_S Trading']);
    expect(lastButtons(U).map(([, d]) => d.split(':')[2])).toEqual(['i2', 'ad']);
    expect(JSON.stringify(lastButtons(U))).not.toMatch(/Creator One|Friend|Other|Not sure|Unknown/i);
    // The website asks the same two answers.
    const r = await call(env, 'POST', '/api/enroll', { telegram: telegramLogin(V) });
    expect((r.json.choices as { value: string; label: string }[])).toEqual([{ value: 'influencer2', label: 'Creator Two (SYNTHETIC)' }, { value: 'client_ads', label: 'M_S Trading' }]);
  });

  it.each([
    ['Creator Two (SYNTHETIC)', 'influencer2', 300000],
    ['M_S Trading', 'client_ads', 315000],
  ])('%s -> %s, price %i decided server-side', async (label, source, price) => {
    await answer(U, label);
    expect(lastCallback()).toBe('✔️ Thank you!');
    // 007C WO-210: the Bertemios (Influencer 2) answer shows standard fee, discount and fee; M_S Trading only the fee.
    expect(lastReply(U)).toContain(source === 'influencer2' ? 'Since you heard about our Masterclass through Bertemios' : 'Since you joined us directly through M_S Trading');
    expect(lastReply(U)).toContain(source === 'influencer2' ? '💰 Enrollment Fee: <b><s>3,300 Birr</s> ➔ 3,000 Birr</b>' : '💰 Enrollment Fee: <b><s>3,300 Birr</s> ➔ 3,150 Birr</b>');
    expect(q(`SELECT count(*) n FROM enrollments`)).toEqual({ n: 0 }); // the answer registers nothing yet
    expect(lastButtons(U).map(([l]) => l)).toEqual(['Complete Registration', 'Contact Support']);
    await tap(env, U, 'Complete Registration');
    expect(lastReply(U)).toContain('Your enrollment is pending payment verification.');
    expect(q(`SELECT acquisition_source, attribution_method FROM participants`)).toEqual({ acquisition_source: source, attribution_method: 'self_reported' });
    // Web enrollment without any source or link uses the recorded answer.
    const e = await enroll(env, U, undefined, null);
    expect(e.json).toMatchObject({ priceMinor: price, discounted: true, pricingBasis: source });
  });

  it('removed answers are refused everywhere: old button codes, website values and the database', async () => {
    await beginQ(U);
    const nonce = lastButtons(U)[0]![1].split(':')[1];
    for (const code of ['i1', 'or', 'ot', 'xx']) await press(env, U, `src:${nonce}:${code}`);
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: null });
    for (const source of ['influencer1', 'organic', 'other']) expect((await call(env, 'POST', '/api/enroll', { telegram: telegramLogin(V, undefined, source), source })).status).toBe(400);
    expect(q(`SELECT count(*) n FROM enrollments`)).toEqual({ n: 0 });
    // The nonce was not consumed by the bad presses: the real answer still works once.
    await press(env, U, `src:${nonce}:i2`);
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: 'influencer2' });
    expect(() => db.raw.exec(`INSERT INTO participants (id, telegram_user_id, created_at, acquisition_source, attribution_method) VALUES ('px', '7400000099', '2026-12-11T00:00:00Z', 'organic', 'self_reported')`)).toThrow(/not active/);
    expect(() => db.raw.exec(`INSERT INTO participants (id, telegram_user_id, created_at, acquisition_source, attribution_method) VALUES ('py', '7400000098', '2026-12-11T00:00:00Z', 'influencer1', 'self_reported')`)).toThrow(/not active/);
  });

  it('unanswered question: source stays pending, no price is fixed, and it is never counted as M_S Trading', async () => {
    await beginQ(U);
    await command(env, U, '/register');
    expect(lastReply(U)).toBe('📍 Before you register, how did you hear about our masterclass?');
    expect(q(`SELECT acquisition_source, registration_started_at IS NOT NULL AS started FROM participants`)).toEqual({ acquisition_source: null, started: 1 });
    expect(q(`SELECT count(*) n FROM enrollments`)).toEqual({ n: 0 });
    expect(categoryOf(null, null)).toBe('pending');
  });

  it('a replayed, manipulated, expired, foreign or group callback changes nothing', async () => {
    await beginQ(U);
    const [[, data]] = lastButtons(U) as [[string, string]];
    // Another user pressing U's button (forwarded message): nonce is bound to U.
    await press(env, V, data, { id: Number(V), type: 'private' });
    expect(q(`SELECT count(*) n FROM participants WHERE acquisition_source IS NOT NULL`)).toEqual({ n: 0 });
    // Same user, but in a group, or a chat that is not their own.
    await press(env, U, data, { id: -100777, type: 'supergroup' });
    await press(env, U, data, { id: Number(V), type: 'private' });
    expect(mockTelegram.calls.filter((c) => String(c.params.chat_id) === '-100777')).toHaveLength(0);
    // Manipulated payloads.
    for (const bad of [data.replace(/:i2$/, ':zz'), data.replace(/src:\w+/, 'src:aaaaaaaaaaaa'), '/approve c_x because', 'src:' + 'x'.repeat(60)]) await press(env, U, bad);
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: null });
    // Expired.
    clock.now = () => T0 + 3 * 3600_000;
    await press(env, U, data);
    expect(lastReply(U)).toBe('⚠️ This question is no longer active. Please return to the main menu to continue.');
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: null });
    // Fresh question, answered once; replaying the same press and pressing another answer are refused.
    await beginQ(U);
    const buttons = lastButtons(U);
    await press(env, U, buttons[1]![1]);
    await press(env, U, buttons[1]![1]);
    await press(env, U, buttons[0]![1]);
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: 'client_ads' });
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'attribution_recorded'`)).toEqual({ n: 1 });
  });

  it('interrupted conversation: free text steers back to the question; /start reopens it', async () => {
    await beginQ(U);
    await webhook(env, { message: { text: 'hello?', chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toBe('Sorry, I did not understand that. Please use the buttons below.');
    expect(lastButtons(U).map(([l]) => l)).toEqual(['Register Now', 'About the Masterclass', 'Contact Support', 'Change Language']);
    await command(env, U, '/register');
    expect(lastReply(U)).toBe('📍 Before you register, how did you hear about our masterclass?');
    expect(q(`SELECT registration_started_at IS NOT NULL AS started FROM participants`)).toEqual({ started: 1 });
  });

  it('customer commands /masterclass /payment /access exist and never invent course facts', async () => {
    // 007C WO-218: only the founder's About text (docs/content/masterclass/about.*.txt), never a configured or invented one.
    ({ env, db } = makeEnv({ COURSE_DESCRIPTION: 'Retired variable (SYNTHETIC).' }));
    await command(env, U, '/masterclass');
    // MC-TELEGRAM-FINAL-001: no saved language yet, so the language comes first, then the About text in it.
    expect(lastButtons(U).map(([l]) => l)).toEqual(['አማርኛ', 'English']);
    await tap(env, U, 'English');
    expect(lastReply(U)).toMatch(/^<b>✨ 2027 The Elite Circle Masterclass<\/b>\n\n⭐️ HELLO EVERYONE! How are you doing?/);
    expect(lastReply(U)).not.toContain('Retired variable');
    await command(env, U, '/payment');
    expect(lastReply(U)).toBe('📍 You have not registered yet.');
    await command(env, U, '/access');
    expect(lastReply(U)).toBe('📍 You have not registered yet.');
  });
});

describe('Flow A and first touch', () => {
  it('affiliate link first: no question, 3,000 ETB, preserved when a later answer or link differs', async () => {
    const noQuestion = () => expect(lastButtons(U).some(([, d]) => d.startsWith('src:'))).toBe(false);
    await begin(U, 'ref_CREATOR');
    noQuestion();
    expect(lastReply(U)).not.toMatch(/Birr|ETB|\d,\d{3}/); // the welcome discloses nothing
    await tap(env, U, 'Register Now'); // registration starts: the Kmoney discount is revealed, no question
    noQuestion();
    expect(lastReply(U)).toContain('Kmoney');
    expect(lastReply(U)).toContain('💰 Enrollment Fee: <b><s>3,300 Birr</s> ➔ 3,000 Birr</b>');
    await begin(U);
    noQuestion();
    const e = await enroll(env, U, undefined, 'client_ads'); // a later self-report cannot override
    expect(e.json).toMatchObject({ priceMinor: 300000, pricingBasis: 'influencer1_link' });
    expect(q(`SELECT affiliate_id FROM enrollments`)).toEqual({ affiliate_id: 'aff1' });
  });

  it('invalid, disabled or repeated affiliate codes: no discount from the code itself; the two-option question follows', async () => {
    await begin(U, 'ref_NOPE');
    expect(lastReply(U)).toContain('We could not recognize that link.');
    expect(lastReply(U)).not.toMatch(/Birr|ETB|\d,\d{3}/);
    await tap(env, U, 'Register Now');
    expect(lastButtons(U).map(([l]) => l)).toEqual(['Creator Two (SYNTHETIC)', 'M_S Trading']); // the neutral question follows
    db.raw.exec(`UPDATE affiliates SET active = 0 WHERE code = 'CREATOR'`);
    await command(env, U, '/start ref_CREATOR');
    expect(lastReply(U)).toContain('We could not recognize that link.');
    expect(q(`SELECT acquisition_source FROM participants`)).toEqual({ acquisition_source: null });
    db.raw.exec(`UPDATE affiliates SET active = 1 WHERE code = 'CREATOR'`);
    await command(env, V, '/start ref_CREATOR');
    await command(env, V, '/start ref_CREATOR');
    expect(q(`SELECT count(*) n FROM participants WHERE telegram_user_id = ?`, V)).toEqual({ n: 1 });
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'attribution_recorded'`)).toEqual({ n: 1 });
    expect((await enroll(env, U, 'NOPE')).json).toMatchObject({ error: 'unknown_referral_code' });
  });

  it('self-report first: a later valid link does not change source or price', async () => {
    await answer(U, 'M_S Trading');
    await command(env, U, '/start ref_CREATOR');
    expect(lastReply(U)).not.toMatch(/Kmoney|Birr|ETB/); // the welcome announces nothing about the link or any price; first touch is kept silently
    expect(q(`SELECT acquisition_source s, attribution_method m FROM participants`)).toEqual({ s: 'client_ads', m: 'self_reported' });
    const e = await enroll(env, U, 'CREATOR');
    expect(e.json).toMatchObject({ priceMinor: 315000, pricingBasis: 'client_ads' });
  });

  it('web: without a link or recorded answer the page must ask first; the login is not consumed', async () => {
    const login = telegramLogin(V);
    const r = await call(env, 'POST', '/api/enroll', { telegram: login });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'source_required', question: 'How did you hear about our Trading Masterclass?' });
    expect((r.json.choices as { label: string }[]).map((c) => c.label)).toContain('Creator Two (SYNTHETIC)');
    const ok = await call(env, 'POST', '/api/enroll', { telegram: login, source: 'influencer2' });
    expect(ok.json).toMatchObject({ priceMinor: 300000, pricingBasis: 'influencer2' });
  });

  it('price cannot be chosen or tampered with', async () => {
    const bad = await call(env, 'POST', '/api/enroll', { telegram: telegramLogin(V), source: 'client_ads', priceMinor: 100 });
    expect(bad.status).toBe(400); // strict contract: unknown keys rejected
    const bogus = await call(env, 'POST', '/api/enroll', { telegram: telegramLogin(V, undefined, 'B'), source: 'discount_please' });
    expect(bogus.status).toBe(400);
    const e = await enroll(env, V);
    const claim = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26PRICE001', amountMinor: 300000 }, e.cookie);
    expect(claim.json).toMatchObject({ error: 'amount_must_equal_price', priceMinor: 315000 });
    expect(() => db.raw.exec(`UPDATE enrollments SET price_minor = 300000`)).toThrow(/immutable/);
    expect(() => db.raw.exec(`UPDATE enrollments SET pricing_basis = 'influencer2'`)).toThrow(/immutable/);
  });

  it('first touch is enforced by the database, not only by code', async () => {
    await answer(U, 'M_S Trading');
    expect(() => db.raw.exec(`UPDATE participants SET acquisition_source = 'influencer2', attribution_method = 'self_reported'`)).toThrow(/first-touch/);
  });
});

describe('attribution correction', () => {
  it('admin-only, needs a reason, is recorded, and never changes an existing price', async () => {
    await answer(U, 'M_S Trading');
    await enroll(env, U);
    await command(env, U, `/correct_source ${U} influencer2 I really came from creator two`);
    expect(lastReply(U)).toMatch(/^Sorry, I did not understand that/);
    expect(q(`SELECT acquisition_source FROM participants`)).toEqual({ acquisition_source: 'client_ads' });
    await command(env, ADMIN, `/correct_source ${U} influencer2 short`);
    expect(lastReply(ADMIN)).toMatch(/reason/);
    await command(env, ADMIN, `/correct_source ${U} discount bad source value`);
    expect(lastReply(ADMIN)).toMatch(/must be one of/);
    // Link evidence cannot be fabricated by a correction, and retired answers cannot be set.
    for (const s of ['influencer1', 'organic', 'other']) {
      await command(env, ADMIN, `/correct_source ${U} ${s} the customer says so on the phone`);
      expect(lastReply(ADMIN)).toMatch(/must be one of: influencer2, client_ads/);
    }
    expect(() => db.raw.exec(`UPDATE participants SET acquisition_source = 'influencer1', attribution_method = 'admin_correction'`)).toThrow(/not active/);
    await command(env, ADMIN, `/correct_source ${U} influencer2 customer chose the wrong button, confirmed by phone`);
    expect(lastReply(ADMIN)).toMatch(/The enrollment price stays 3150 ETB; the corrected source would price it at 3000 ETB/);
    expect(q(`SELECT acquisition_source, attribution_method FROM participants`)).toEqual({ acquisition_source: 'influencer2', attribution_method: 'admin_correction' });
    expect(q(`SELECT price_minor FROM enrollments`)).toEqual({ price_minor: 315000 });
    expect(q(`SELECT old_source, new_source, price_effect, actor FROM attribution_corrections`)).toEqual({ old_source: 'client_ads', new_source: 'influencer2', price_effect: 'price_kept_differs', actor: `admin:${ADMIN}` });
    expect(() => db.raw.exec(`DELETE FROM attribution_corrections`)).toThrow(/append-only/);
  });
});

describe('migration 0002 on an existing database', () => {
  it('labels existing participants legacy without inferring a source, and keeps their data', () => {
    const old = createD1();
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    old.raw.exec(readFileSync(join(migrationsDir, files[0]!), 'utf8'));
    seedLegacy(old);
    old.raw.exec(`INSERT INTO participants VALUES ('p1', '7000000001', 'Old A', '2026-12-11T00:00:00Z');
      INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, web_key_hash, created_at) VALUES ('e1', 'mc1', 'p1', 'aff1', 300000, 'ETB', 'k1', '2026-12-11T00:00:00Z');`);
    for (const f of files.slice(1)) old.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    expect(old.raw.prepare(`SELECT display_name, acquisition_source, attribution_method, attribution_affiliate_id FROM participants`).get()).toEqual({ display_name: 'Old A', acquisition_source: 'legacy', attribution_method: 'legacy', attribution_affiliate_id: null });
    expect(old.raw.prepare(`SELECT affiliate_id, price_minor, pricing_basis FROM enrollments`).get()).toEqual({ affiliate_id: 'aff1', price_minor: 300000, pricing_basis: null });
  });
});

describe('migration 0003 on an existing database (WO-052)', () => {
  it('keeps retired answers exactly as recorded, reports them as legacy, and blocks new ones', () => {
    const old = createD1();
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const upTo = files.indexOf('0003_active_sources_bot_claims.sql');
    for (const f of files.slice(0, upTo)) old.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    seedLegacy(old);
    old.raw.exec(`INSERT INTO participants (id, telegram_user_id, created_at, acquisition_source, attribution_method) VALUES
        ('p1', '7000000001', '2026-12-11T00:00:00Z', 'organic', 'self_reported'),
        ('p2', '7000000002', '2026-12-11T00:00:00Z', 'other', 'self_reported'),
        ('p3', '7000000003', '2026-12-11T00:00:00Z', 'influencer1', 'self_reported');
      INSERT INTO enrollments (id, campaign_id, participant_id, price_minor, currency, web_key_hash, created_at, pricing_basis) VALUES
        ('e3', 'mc1', 'p3', 300000, 'ETB', 'k3', '2026-12-11T00:00:00Z', 'influencer1_self');`);
    for (const f of files.slice(upTo)) old.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    const rows = old.raw.prepare(`SELECT id, acquisition_source AS s, attribution_method AS m FROM participants ORDER BY id`).all() as { id: string; s: string; m: string }[];
    expect(rows.map((r) => [r.id, r.s, categoryOf(r.s, r.m)])).toEqual([
      ['p1', 'organic', 'legacy_organic'],
      ['p2', 'other', 'legacy_other'],
      ['p3', 'influencer1', 'legacy_influencer1_self'],
    ]);
    expect(old.raw.prepare(`SELECT price_minor, pricing_basis FROM enrollments`).get()).toEqual({ price_minor: 300000, pricing_basis: 'influencer1_self' });
    // Unrelated updates to a legacy row still work; moving a row into a retired value does not.
    old.raw.exec(`UPDATE participants SET display_name = 'Kept' WHERE id = 'p1'`);
    expect(() => old.raw.exec(`UPDATE participants SET acquisition_source = 'other', attribution_method = 'admin_correction' WHERE id = 'p1'`)).toThrow(/not active/);
    // An audited correction to an active source is still possible.
    old.raw.exec(`UPDATE participants SET acquisition_source = 'influencer2', attribution_method = 'admin_correction' WHERE id = 'p2'`);
  });
});

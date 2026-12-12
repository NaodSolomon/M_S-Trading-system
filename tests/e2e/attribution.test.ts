// WO-040/041/042: first-touch attribution, the acquisition questionnaire, callback security and pricing.
// Mock Telegram transport; synthetic accounts.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, T0, call, clock, command, enroll, lastButtons, lastReply, makeEnv, mockTelegram, press, telegramLogin, webhook } from '../helpers/env.ts';
import { createD1, migrationsDir } from '../helpers/d1.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const U = '7400000001';
const V = '7400000002';
const lastCallback = () => [...mockTelegram.calls].reverse().find((c) => c.method === 'answerCallbackQuery')?.params.text;

beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)', INFLUENCER_2_NAME: 'Creator Two (SYNTHETIC)', PUBLIC_BASE_URL: 'https://enroll.example.test' })));

async function answer(from: string, label: string) {
  await command(env, from, '/start');
  const btn = lastButtons(from).find(([l]) => l === label)!;
  await press(env, from, btn[1]);
  return btn[1];
}

describe('Flow B questionnaire', () => {
  it.each([
    ['Creator One (SYNTHETIC)', 'influencer1', 300000],
    ['Creator Two (SYNTHETIC)', 'influencer2', 300000],
    ['M_S Trading advertisements', 'client_ads', 330000],
    ['Friend or recommendation', 'organic', 330000],
    ['Other / Not sure', 'other', 330000],
  ])('%s -> %s, price %i decided server-side', async (label, source, price) => {
    await answer(U, label);
    expect(lastCallback()).toBe('Thank you, recorded.');
    expect(lastReply(U)).toContain(`Your enrollment fee: ${(price / 100).toLocaleString('en-US')} ETB`);
    expect(q(`SELECT acquisition_source, attribution_method FROM participants`)).toEqual({ acquisition_source: source, attribution_method: 'self_reported' });
    // Web enrollment without any source or link uses the recorded answer.
    const e = await enroll(env, U, undefined, null);
    expect(e.json).toMatchObject({ priceMinor: price, discounted: price === 300000, pricingBasis: source === 'influencer1' ? 'influencer1_self' : source });
  });

  it('a replayed, manipulated, expired, foreign or group callback changes nothing', async () => {
    await command(env, U, '/start');
    const [[, data]] = lastButtons(U) as [[string, string]];
    // Another user pressing U's button (forwarded message): nonce is bound to U.
    await press(env, V, data, { id: Number(V), type: 'private' });
    expect(q(`SELECT count(*) n FROM participants WHERE acquisition_source IS NOT NULL`)).toEqual({ n: 0 });
    // Same user, but in a group, or a chat that is not their own.
    await press(env, U, data, { id: -100777, type: 'supergroup' });
    await press(env, U, data, { id: Number(V), type: 'private' });
    expect(mockTelegram.calls.filter((c) => String(c.params.chat_id) === '-100777')).toHaveLength(0);
    // Manipulated payloads.
    for (const bad of [data.replace(/:i1$/, ':zz'), data.replace(/src:\w+/, 'src:aaaaaaaaaaaa'), '/approve c_x because', 'src:' + 'x'.repeat(60)]) await press(env, U, bad);
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: null });
    // Expired.
    clock.now = () => T0 + 3 * 3600_000;
    await press(env, U, data);
    expect(lastReply(U)).toMatch(/expired or was already answered/);
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: null });
    // Fresh question, answered once; replaying the same press and pressing another answer are refused.
    await command(env, U, '/start');
    const buttons = lastButtons(U);
    await press(env, U, buttons[2]![1]);
    await press(env, U, buttons[2]![1]);
    await press(env, U, buttons[0]![1]);
    expect(q(`SELECT acquisition_source FROM participants WHERE telegram_user_id = ?`, U)).toEqual({ acquisition_source: 'client_ads' });
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'attribution_recorded'`)).toEqual({ n: 1 });
  });

  it('interrupted conversation: free text steers back to the question; /start reopens it', async () => {
    await command(env, U, '/start');
    await webhook(env, { message: { text: 'hello?', chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toMatch(/tap one of the answers above/);
    await command(env, U, '/register');
    expect(lastReply(U)).toMatch(/One question before you register/);
    expect(q(`SELECT registration_started_at IS NOT NULL AS started FROM participants`)).toEqual({ started: 1 });
  });

  it('customer commands /masterclass /payment /access exist and never invent course facts', async () => {
    await command(env, U, '/masterclass');
    expect(lastReply(U)).toMatch(/Trading Masterclass \(SYNTHETIC\)\nCourse details are shared by M_S Trading\./);
    expect(lastReply(U)).not.toMatch(/guarantee|profit|curriculum|instructor/i);
    ({ env, db } = makeEnv({ COURSE_DESCRIPTION: 'Owner-approved text (SYNTHETIC).' }));
    await command(env, U, '/masterclass');
    expect(lastReply(U)).toContain('Owner-approved text (SYNTHETIC).');
    await command(env, U, '/payment');
    expect(lastReply(U)).toMatch(/No enrollment is linked/);
    await command(env, U, '/access');
    expect(lastReply(U)).toMatch(/enrollment|join|access/i);
  });
});

describe('Flow A and first touch', () => {
  it('affiliate link first: no question, 3,000 ETB, preserved when a later answer or link differs', async () => {
    await command(env, U, '/start ref_CREATOR');
    expect(lastButtons(U)).toEqual([]);
    await command(env, U, '/start');
    expect(lastButtons(U)).toEqual([]);
    const e = await enroll(env, U, undefined, 'client_ads'); // a later self-report cannot override
    expect(e.json).toMatchObject({ priceMinor: 300000, pricingBasis: 'influencer1_link' });
    expect(q(`SELECT affiliate_id FROM enrollments`)).toEqual({ affiliate_id: 'aff1' });
  });

  it('self-report first: a later valid link does not change source or price', async () => {
    await answer(U, 'M_S Trading advertisements');
    await command(env, U, '/start ref_CREATOR');
    expect(lastReply(U)).toMatch(/first recorded source is kept/);
    const e = await enroll(env, U, 'CREATOR');
    expect(e.json).toMatchObject({ priceMinor: 330000, pricingBasis: 'client_ads' });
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
    const bad = await call(env, 'POST', '/api/enroll', { telegram: telegramLogin(V), source: 'other', priceMinor: 100 });
    expect(bad.status).toBe(400); // strict contract: unknown keys rejected
    const bogus = await call(env, 'POST', '/api/enroll', { telegram: telegramLogin(V, undefined, 'B'), source: 'discount_please' });
    expect(bogus.status).toBe(400);
    const e = await enroll(env, V);
    const claim = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26PRICE001', amountMinor: 300000 }, e.cookie);
    expect(claim.json).toMatchObject({ error: 'amount_must_equal_price', priceMinor: 330000 });
    expect(() => db.raw.exec(`UPDATE enrollments SET price_minor = 300000`)).toThrow(/immutable/);
    expect(() => db.raw.exec(`UPDATE enrollments SET pricing_basis = 'influencer2'`)).toThrow(/immutable/);
  });

  it('first touch is enforced by the database, not only by code', async () => {
    await answer(U, 'Other / Not sure');
    expect(() => db.raw.exec(`UPDATE participants SET acquisition_source = 'influencer2', attribution_method = 'self_reported'`)).toThrow(/first-touch/);
  });
});

describe('attribution correction', () => {
  it('admin-only, needs a reason, is recorded, and never changes an existing price', async () => {
    await answer(U, 'Other / Not sure');
    await enroll(env, U);
    await command(env, U, `/correct_source ${U} influencer2 I really came from creator two`);
    expect(lastReply(U)).toMatch(/^Unknown command/);
    expect(q(`SELECT acquisition_source FROM participants`)).toEqual({ acquisition_source: 'other' });
    await command(env, ADMIN, `/correct_source ${U} influencer2 short`);
    expect(lastReply(ADMIN)).toMatch(/reason/);
    await command(env, ADMIN, `/correct_source ${U} discount bad source value`);
    expect(lastReply(ADMIN)).toMatch(/must be one of/);
    await command(env, ADMIN, `/correct_source ${U} influencer2 customer chose the wrong button, confirmed by phone`);
    expect(lastReply(ADMIN)).toMatch(/The enrollment price stays 3300 ETB; the corrected source would price it at 3000 ETB/);
    expect(q(`SELECT acquisition_source, attribution_method FROM participants`)).toEqual({ acquisition_source: 'influencer2', attribution_method: 'admin_correction' });
    expect(q(`SELECT price_minor FROM enrollments`)).toEqual({ price_minor: 330000 });
    expect(q(`SELECT old_source, new_source, price_effect, actor FROM attribution_corrections`)).toEqual({ old_source: 'other', new_source: 'influencer2', price_effect: 'price_kept_differs', actor: `admin:${ADMIN}` });
    expect(() => db.raw.exec(`DELETE FROM attribution_corrections`)).toThrow(/append-only/);
  });
});

describe('migration 0002 on an existing database', () => {
  it('labels existing participants legacy without inferring a source, and keeps their data', () => {
    const old = createD1();
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    old.raw.exec(readFileSync(join(migrationsDir, files[0]!), 'utf8'));
    old.raw.exec(readFileSync(join(migrationsDir, '..', 'seed', 'local.sql'), 'utf8'));
    old.raw.exec(`INSERT INTO participants VALUES ('p1', '7000000001', 'Old A', '2026-12-11T00:00:00Z');
      INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, web_key_hash, created_at) VALUES ('e1', 'mc1', 'p1', 'aff1', 300000, 'ETB', 'k1', '2026-12-11T00:00:00Z');`);
    for (const f of files.slice(1)) old.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    expect(old.raw.prepare(`SELECT display_name, acquisition_source, attribution_method, attribution_affiliate_id FROM participants`).get()).toEqual({ display_name: 'Old A', acquisition_source: 'legacy', attribution_method: 'legacy', attribution_affiliate_id: null });
    expect(old.raw.prepare(`SELECT affiliate_id, price_minor, pricing_basis FROM enrollments`).get()).toEqual({ affiliate_id: 'aff1', price_minor: 300000, pricing_basis: null });
  });
});

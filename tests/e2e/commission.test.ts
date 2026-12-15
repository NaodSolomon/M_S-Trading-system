// WO-168..172: Influencer 1 affiliate commission. 500 ETB per verified paying customer from the validated link;
// company share = gross - commission (before other expenses, not profit). SYNTHETIC data only.
// Small counts go through the real admin command; bulk counts seed claims/credits with SQL and then call the real
// allocate() (the same function every approval path uses), so the ledger write under test is never bypassed.
import { beforeEach, describe, expect, it } from 'vitest';
import { affiliateCommission, commissionTotals } from '@mc/domain';
import { ADMIN, call, clock, command, enroll, makeEnv } from '../helpers/env.ts';
import { allocate, recordRefund, rejectClaim, reverseCredit } from '../../apps/worker/src/payments/index.ts';
import { computeAnalytics, loadDataset } from '../../apps/worker/src/analytics/index.ts';
import { buildSnapshot, renderReportEmail } from '../../apps/worker/src/reports/daily.ts';
import type { Env } from '../../apps/worker/src/core.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createD1, migrationsDir, seedLegacy } from '../helpers/d1.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const DAY = { start: Date.parse('2026-12-11T21:00:00.000Z'), end: Date.parse('2026-12-12T21:00:00.000Z') }; // 2026-12-12 Addis
const ALL = { start: Date.parse('2026-12-10T21:00:00.000Z'), end: Date.parse('2026-12-31T21:00:00.000Z') };

beforeEach(() => {
  ({ env, db } = makeEnv({ INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)', INFLUENCER_1_EMAIL: 'influencer1@example.invalid', EMAIL_MODE: 'mock' }));
  clock.now = () => Date.parse('2026-12-12T06:00:00Z');
});

type Kind = 'influencer1_link' | 'influencer2' | 'client_ads';
// Final pricing (MC-HOTFIX-002): Kmoney (link) 3,000, Bertemios 3,000, M_S Trading 3,150; all measured against 3,300.
const PRICE: Record<Kind, number> = { influencer1_link: 300000, influencer2: 300000, client_ads: 315000 };
let seq = 0;

/** n open claims of one kind, each with an exact-amount merchant credit; returns [claimId, creditId] pairs. */
function seedOpen(kind: Kind, n: number, opts: { creditAmount?: number; price?: number } = {}): [string, string][] {
  const price = opts.price ?? PRICE[kind];
  const out: [string, string][] = [];
  const src = kind === 'influencer1_link' ? 'influencer1' : kind;
  const at = '2026-12-12T06:00:00.000Z';
  for (let i = 0; i < n; i++) {
    const k = `${kind.slice(0, 3)}${++seq}`;
    db.raw.prepare(`INSERT INTO participants (id, telegram_user_id, created_at, acquisition_source, attribution_method, attribution_affiliate_id, source_selected_at, registration_started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(`p${k}`, String(8100000000 + seq), at, src, kind === 'influencer1_link' ? 'affiliate_link' : 'self_reported', kind === 'influencer1_link' ? 'aff1' : null, at, at);
    db.raw.prepare(`INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, status, web_key_hash, created_at, pricing_basis) VALUES (?, 'mc1', ?, ?, ?, 'ETB', 'pending_payment', ?, ?, ?)`)
      .run(`e${k}`, `p${k}`, kind === 'influencer1_link' ? 'aff1' : null, price, `h${k}`, at, kind);
    const ref = `FT26COM${String(seq).padStart(5, '0')}`;
    db.raw.prepare(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, status, created_at) VALUES (?, ?, 'cbe', ?, ?, 'pending', ?)`).run(`c${k}`, `e${k}`, ref, price, at);
    db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, synthetic, occurred_at, received_at) VALUES (?, 'manual_statement', 'cbe', ?, ?, 'ETB', 1, ?, ?)`)
      .run(`k${k}`, ref, opts.creditAmount ?? price, at, at);
    out.push([`c${k}`, `k${k}`]);
  }
  return out;
}

async function approveAll(pairs: [string, string][]) {
  let ok = 0;
  for (const [claimId, creditId] of pairs) if (await allocate(env, { claimId, creditId, method: 'manual', actor: `admin:${ADMIN}`, reason: 'synthetic statement line checked' })) ok++;
  return ok;
}

const ledger = () => q<{ n: number; gross: number | null; commission: number | null; company: number | null }>(
  `SELECT count(*) n, sum(gross_minor) gross, sum(commission_minor) commission, sum(company_share_minor) company FROM commission_earnings`,
);

describe('commission calculation (pure)', () => {
  it('500 ETB only for a validated Influencer 1 link enrollment at a price above the commission', () => {
    expect(affiliateCommission({ pricing_basis: 'influencer1_link', affiliate_id: 'aff1', price_minor: 300000 })).toEqual({ grossMinor: 300000, commissionMinor: 50000, companyShareMinor: 250000 });
    expect(affiliateCommission({ pricing_basis: 'influencer2', affiliate_id: null, price_minor: 300000 })).toBeNull(); // no approved Influencer 2 rule
    expect(affiliateCommission({ pricing_basis: 'client_ads', affiliate_id: null, price_minor: 315000 })).toBeNull();
    expect(affiliateCommission({ pricing_basis: 'influencer1_link', affiliate_id: null, price_minor: 300000 })).toBeNull(); // no validated link
    expect(affiliateCommission({ pricing_basis: null, affiliate_id: 'aff1', price_minor: 300000 })).toBeNull(); // legacy record
    expect(affiliateCommission({ pricing_basis: 'influencer1_link', affiliate_id: 'aff1', price_minor: 50000 })).toBeNull();
    expect(affiliateCommission({ pricing_basis: 'influencer1_link', affiliate_id: 'aff1', price_minor: 3000.5 })).toBeNull(); // integers only
    expect(commissionTotals([])).toEqual({ payments: 0, grossMinor: 0, commissionMinor: 0, companyShareMinor: 0, onHoldMinor: 0 });
  });
});

describe('commission ledger through the real allocation path', () => {
  it.each([1, 10, 100, 1000])('%i verified Influencer 1 payments → 500 ETB commission and 2,500 ETB company share each', async (n) => {
    expect(await approveAll(seedOpen('influencer1_link', n))).toBe(n);
    expect(ledger()).toEqual({ n, gross: n * 300000, commission: n * 50000, company: n * 250000 });
  }, 30_000); // the 1,000-payment case is CPU-bound and timed out once under a loaded machine (5 s default)

  it('1 payment through the admin command: 3,000 gross, 500 commission, 2,500 company share', async () => {
    const a = await enroll(env, '7600000001', 'CREATOR');
    const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT26COMADM01', amountMinor: 300000 }, a.cookie);
    await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} 3000 statement line checked, synthetic`);
    expect(q(`SELECT gross_minor, commission_minor, company_share_minor, status, basis FROM commission_earnings`)).toEqual({ gross_minor: 300000, commission_minor: 50000, company_share_minor: 250000, status: 'earned', basis: 'allocation' });
    // Repeating the approval cannot earn twice: the claim is closed and every key is unique.
    await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} 3000 statement line checked, synthetic`);
    await command(env, ADMIN, `/approve ${String(c.json.claimId)} statement line checked again`);
    expect(ledger().n).toBe(1);
  });

  it('direct (M_S Trading, 3,300) and Bertemios (3,150) payments earn no commission', async () => {
    expect(await approveAll([...seedOpen('client_ads', 3), ...seedOpen('influencer2', 3)])).toBe(6);
    expect(ledger()).toEqual({ n: 0, gross: null, commission: null, company: null });
  });

  it('pending, rejected, wrong-amount and duplicate payments earn no commission', async () => {
    const [pending] = seedOpen('influencer1_link', 1); // never approved
    const [rejected] = seedOpen('influencer1_link', 1);
    expect(await rejectClaim(env, `admin:${ADMIN}`, rejected![0], 'synthetic: not our payment')).toMatch(/reject/i);
    const [wrong] = seedOpen('influencer1_link', 1, { creditAmount: 290000 }); // underpaid credit
    await expect(approveAll([wrong!])).rejects.toThrow(); // allocation guard: amount differs from the order
    const [paid] = seedOpen('influencer1_link', 1);
    expect(await approveAll([paid!])).toBe(1);
    // Duplicate: another enrollment's claim pointing at the already-used credit.
    const [dupClaim] = seedOpen('influencer1_link', 1);
    await expect(approveAll([[dupClaim![0], paid![1]]])).rejects.toThrow();
    await expect(approveAll([paid!])).rejects.toThrow(); // same claim again: refused by the allocation guard
    expect(ledger()).toEqual({ n: 1, gross: 300000, commission: 50000, company: 250000 });
    expect(q(`SELECT status FROM payment_claims WHERE id = ?`, pending![0])).toEqual({ status: 'pending' });
  });

  it('the ledger is append-only: amounts immutable, no delete, no second row per enrollment, no un-hold', async () => {
    await approveAll(seedOpen('influencer1_link', 1));
    const row = q<{ id: string; enrollment_id: string; allocation_id: string }>(`SELECT id, enrollment_id, allocation_id FROM commission_earnings`);
    expect(() => db.raw.exec(`UPDATE commission_earnings SET commission_minor = 60000`)).toThrow();
    expect(() => db.raw.exec(`UPDATE commission_earnings SET company_share_minor = 0`)).toThrow();
    expect(() => db.raw.exec(`DELETE FROM commission_earnings`)).toThrow();
    expect(() =>
      db.raw.prepare(`INSERT INTO commission_earnings (id, allocation_id, enrollment_id, affiliate_id, gross_minor, commission_minor, company_share_minor, basis, earned_at, created_at) VALUES ('ce_x', 'a_x', ?, 'aff1', 300000, 50000, 250000, 'allocation', 'x', 'x')`).run(row.enrollment_id),
    ).toThrow(); // one earning per enrollment
    expect(() =>
      db.raw.prepare(`INSERT INTO commission_earnings (id, allocation_id, enrollment_id, affiliate_id, gross_minor, commission_minor, company_share_minor, basis, earned_at, created_at) VALUES ('ce_y', 'a_y', 'e_y', 'aff1', 300000, 50000, 200000, 'allocation', 'x', 'x')`).run(),
    ).toThrow(); // company share must equal gross - commission
    db.raw.exec(`UPDATE commission_earnings SET status = 'on_hold', hold_reason = 'test'`);
    expect(() => db.raw.exec(`UPDATE commission_earnings SET status = 'earned'`)).toThrow();
    expect(ledger().n).toBe(1);
  });

  it('a recorded refund or a reversed credit puts the earning on hold; it is never deleted or marked paid', async () => {
    const [a, b] = seedOpen('influencer1_link', 2);
    await approveAll([a!, b!]);
    const eA = q<{ enrollment_id: string }>(`SELECT enrollment_id FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id WHERE c.id = ?`, a![0]).enrollment_id;
    await recordRefund(env, `admin:${ADMIN}`, eA, 'synthetic refund recorded');
    const refB = q<{ reference_norm: string }>(`SELECT reference_norm FROM incoming_credits WHERE id = ?`, b![1]).reference_norm;
    expect(await reverseCredit(env, `admin:${ADMIN}`, 'cbe', refB)).toBe('reversed');
    expect(db.raw.prepare(`SELECT status, hold_reason FROM commission_earnings ORDER BY hold_reason`).all()).toEqual([
      { status: 'on_hold', hold_reason: 'credit_reversed' },
      { status: 'on_hold', hold_reason: 'refund_recorded' },
    ]);
    const ds = (await loadDataset(env.DB))!;
    const x = computeAnalytics(ds, ALL, {}, clock.now());
    expect(x.affiliate).toMatchObject({ verifiedPayments: 2, commissionMinor: 100000, commissionOnHoldMinor: 100000 });
  });
});

describe('mixed campaign: dashboard figures and the Kmoney email reconcile (007C WO-211..213)', () => {
  it('100 Kmoney + 100 Bertemios + 100 direct → revenue 915,000, commission 50,000, company share 865,000 ETB', async () => {
    expect(await approveAll([...seedOpen('influencer1_link', 100), ...seedOpen('influencer2', 100), ...seedOpen('client_ads', 100)])).toBe(300);
    const ds = (await loadDataset(env.DB))!;
    const x = computeAnalytics(ds, DAY, {}, clock.now());
    expect(x.finance).toEqual({ verifiedRevenueMinor: 91_500_000, affiliateRevenueMinor: 30_000_000, nonAffiliateRevenueMinor: 61_500_000, commissionMinor: 5_000_000, companyShareMinor: 86_500_000 });
    expect(x.affiliate).toEqual({ verifiedPayments: 100, grossRevenueMinor: 30_000_000, commissionPerPaymentMinor: 50000, commissionMinor: 5_000_000, commissionOnHoldMinor: 0, companyShareMinor: 25_000_000 });
    const by = Object.fromEntries(x.byCategory.map((r) => [r.category, r]));
    // Collected revenue is the frozen fee actually paid; the discount is shown apart and never subtracted again.
    expect(by.influencer1_link).toMatchObject({ verified: 100, verifiedRevenueMinor: 30_000_000, discountMinor: 3_000_000 });
    expect(by.influencer2).toMatchObject({ verified: 100, verifiedRevenueMinor: 30_000_000, discountMinor: 3_000_000 });
    expect(by.client_ads).toMatchObject({ verified: 100, verifiedRevenueMinor: 31_500_000, discountMinor: 1_500_000 }); // 150 ETB off 3,300 each
    // Bertemios and direct: no commission liability, company share = collected revenue.
    const others = computeAnalytics(ds, DAY, { categories: ['influencer2'] }, clock.now()).finance;
    expect(others).toMatchObject({ verifiedRevenueMinor: 30_000_000, commissionMinor: 0, companyShareMinor: 30_000_000 });
    expect(computeAnalytics(ds, DAY, { categories: ['client_ads'] }, clock.now()).finance).toMatchObject({ verifiedRevenueMinor: 31_500_000, commissionMinor: 0, companyShareMinor: 31_500_000 });
    expect(ledger()).toEqual({ n: 100, gross: 30_000_000, commission: 5_000_000, company: 25_000_000 });

    const camp = q<{ name: string; opens_at: string }>(`SELECT name, opens_at FROM campaigns WHERE id = 'mc1'`);
    const snap = buildSnapshot(ds, camp, 'Kmoney', DAY, DAY.end + 300_000);
    expect(snap.link.period).toMatchObject({ verifiedPayments: 100, verifiedRevenueMinor: 30_000_000, commissionPerPaymentMinor: 50000, commissionMinor: 5_000_000, companyShareMinor: 25_000_000 });
    expect(snap.link.period.commissionMinor).toBe(x.affiliate.commissionMinor);
    expect(snap.link.toDate).toMatchObject({ verifiedPayments: 100, commissionMinor: 5_000_000, companyShareMinor: 25_000_000 });
    const mail = renderReportEmail(snap);
    expect(mail.subject).toBe('M_S Trading daily report for Kmoney: 2026-12-12');
    expect(mail.html).toContain('2027 The Elite Circle Masterclass');
    expect(mail.text).toContain('- Your commission earned: 50,000.00 ETB');
    expect(mail.text).toContain('- M_S Trading share of these payments: 250,000.00 ETB');
    expect(mail.text).toContain('- Commission per verified paying customer: 500.00 ETB');
    expect(mail.text).not.toMatch(/915,000|865,000|315,000|Bertemios|M_S Trading \(questionnaire\)/); // Kmoney sees only their own link
  });

  it('historical prices stay as charged; repeated and concurrent approvals change nothing', async () => {
    // A Bertemios customer who enrolled at an earlier 3,150 keeps 3,150: revenue is never recalculated at the new price.
    const old = seedOpen('influencer2', 1, { price: 315000 });
    const fresh = seedOpen('influencer2', 1);
    const kmoney = seedOpen('influencer1_link', 2);
    expect(await approveAll([...old, ...fresh, ...kmoney])).toBe(4);
    // The same administrator action again: each one is refused (false or the database guard's error), nothing changes.
    const again = await Promise.allSettled([...old, ...fresh, ...kmoney].map(([claimId, creditId]) => allocate(env, { claimId, creditId, method: 'manual', actor: `admin:${ADMIN}`, reason: 'synthetic repeat' })));
    expect(again.filter((r) => r.status === 'fulfilled' && r.value).length).toBe(0);
    const [k] = seedOpen('influencer1_link', 1);
    const once = () => allocate(env, { claimId: k![0], creditId: k![1], method: 'manual', actor: `admin:${ADMIN}`, reason: 'synthetic concurrent approval' });
    expect((await Promise.allSettled([once(), once(), once()])).filter((r) => r.status === 'fulfilled' && r.value).length).toBe(1);
    const x = computeAnalytics((await loadDataset(env.DB))!, DAY, {}, clock.now());
    expect(x.finance).toMatchObject({ verifiedRevenueMinor: 300000 + 315000 + 3 * 300000, commissionMinor: 3 * 50000, companyShareMinor: 300000 + 315000 + 3 * 250000 });
    expect(ledger()).toEqual({ n: 3, gross: 900000, commission: 150000, company: 750000 });
    // Outside the reporting period nothing is counted (Addis Ababa day boundaries).
    expect(computeAnalytics((await loadDataset(env.DB))!, { start: DAY.end, end: DAY.end + 86_400_000 }, {}, clock.now()).finance.verifiedRevenueMinor).toBe(0);
  });
});

describe('migration 0007 backfill', () => {
  it('earns once for each verified Influencer 1 allocation made before the ledger existed; holds refunded/reversed; nothing else', () => {
    const d = createD1();
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const at = files.findIndex((f) => f.startsWith('0007_'));
    for (const f of files.slice(0, at)) d.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    seedLegacy(d);
    const T = '2026-12-12T06:00:00.000Z';
    const row = (k: string, src: string, basis: string, aff: string | null, price: number, paid: boolean) => {
      d.raw.prepare(`INSERT INTO participants (id, telegram_user_id, created_at, acquisition_source, attribution_method, attribution_affiliate_id, source_selected_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`p${k}`, `82${k}`, T, src, aff ? 'affiliate_link' : 'self_reported', aff, T);
      d.raw.prepare(`INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, status, web_key_hash, created_at, pricing_basis) VALUES (?, 'mc1', ?, ?, ?, 'ETB', 'pending_payment', ?, ?, ?)`).run(`e${k}`, `p${k}`, aff, price, `h${k}`, T, basis);
      d.raw.prepare(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, status, created_at) VALUES (?, ?, 'cbe', ?, ?, 'pending', ?)`).run(`c${k}`, `e${k}`, `FT26MIG${k}`, price, T);
      if (!paid) return;
      d.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, synthetic, occurred_at, received_at) VALUES (?, 'manual_statement', 'cbe', ?, ?, 'ETB', 1, ?, ?)`).run(`k${k}`, `FT26MIG${k}`, price, T, T);
      d.raw.prepare(`INSERT INTO allocations (id, credit_id, claim_id, enrollment_id, method, actor, reason, created_at) VALUES (?, ?, ?, ?, 'manual', 'admin:test', 'synthetic', ?)`).run(`a${k}`, `k${k}`, `c${k}`, `e${k}`, T);
      d.raw.prepare(`UPDATE incoming_credits SET status = 'allocated' WHERE id = ?`).run(`k${k}`);
      d.raw.prepare(`UPDATE enrollments SET status = 'paid' WHERE id = ?`).run(`e${k}`);
    };
    row('01', 'influencer1', 'influencer1_link', 'aff1', 300000, true);
    row('02', 'influencer1', 'influencer1_link', 'aff1', 300000, true);
    row('03', 'influencer1', 'influencer1_link', 'aff1', 300000, false); // pending: no allocation
    row('04', 'influencer2', 'influencer2', null, 300000, true);
    row('05', 'client_ads', 'client_ads', null, 330000, true);
    d.raw.exec(`UPDATE enrollments SET status = 'refunded', refunded_at = '${T}' WHERE id = 'e02'`);
    d.raw.exec(readFileSync(join(migrationsDir, files[at]!), 'utf8'));
    expect(d.raw.prepare(`SELECT enrollment_id, gross_minor, commission_minor, company_share_minor, status, hold_reason, basis, earned_at FROM commission_earnings ORDER BY enrollment_id`).all()).toEqual([
      { enrollment_id: 'e01', gross_minor: 300000, commission_minor: 50000, company_share_minor: 250000, status: 'earned', hold_reason: null, basis: 'migration_0007_backfill', earned_at: T },
      { enrollment_id: 'e02', gross_minor: 300000, commission_minor: 50000, company_share_minor: 250000, status: 'on_hold', hold_reason: 'refund_recorded', basis: 'migration_0007_backfill', earned_at: T },
    ]);
  });
});

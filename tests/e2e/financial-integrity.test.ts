// WO-111: financial integrity and duplicate-claim scenarios not already covered elsewhere, with structured
// SYNTHETIC claims and merchant credits (no receipt images). Coverage map of all 16 scenarios:
// docs/evidence/mc-integration-006a/financial-integrity/README.md
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, T0, call, command, enroll, lastReply, makeEnv, processOutbox } from '../helpers/env.ts';
import { approveFromStatement, approveWithCredit, tryMatchClaim, onCreditRecorded, reverseCredit } from '../../apps/worker/src/payments/index.ts';
import type { Env } from '../../apps/worker/src/core.ts';

const AUTO = { AUTO_MATCH_CBE_ENABLED: 'true', AUTO_MATCH_TELEBIRR_ENABLED: 'true' };
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv(AUTO)));

const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const count = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
let seq = 0;

async function claim(tgId: string, reference: string, o: { amountMinor?: number; payerHint?: string; ref?: string } = {}) {
  const e = await enroll(env, tgId, o.ref);
  const r = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference, amountMinor: o.amountMinor ?? Number(e.json.priceMinor), payerHint: o.payerHint ?? '9876' }, e.cookie);
  return { id: String(r.json.claimId), outcome: r.json.outcome, error: r.json.error, cookie: e.cookie! };
}

/** A synthetic merchant credit as the paired device would record it. */
function credit(reference: string, p: { amount?: number; payer?: string | null; account?: string | null } = {}) {
  const at = new Date(T0).toISOString();
  db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at)
                  VALUES (?, 'device', 'cbe', ?, ?, 'ETB', ?, ?, 'synthetic-cbe-v1', 1, ?, ?)`)
    .run(`k${++seq}`, reference, p.amount ?? 315000, p.account === undefined ? '1234' : p.account, p.payer === undefined ? '9876' : p.payer, at, at);
  return `k${seq}`;
}
const status = (id: string) => q<{ status: string; review_reason: string | null }>('SELECT status, review_reason FROM payment_claims WHERE id = ?', id);

describe('WO-111 financial integrity (synthetic)', () => {
  it('correct amount and reference with the WRONG payer digits never auto-approves; it goes to a human', async () => {
    const c = await claim('7300000001', 'FT00F0000001', { payerHint: '1111' });
    credit('FT00F0000001', { payer: '9876' });
    expect(await tryMatchClaim(env, c.id)).toBe('review');
    expect(status(c.id)).toEqual({ status: 'review', review_reason: 'payer_not_bound' });
    expect(count('entitlements')).toBe(0);
  });

  it('a credit with no payer digits at all is never enough on its own', async () => {
    const c = await claim('7300000002', 'FT00F0000002');
    credit('FT00F0000002', { payer: null });
    await onCreditRecorded(env, 'cbe', 'FT00F0000002');
    expect(status(c.id).review_reason).toContain('payer_not_bound');
    expect(count('allocations')).toBe(0);
  });

  it('credit to a receiving account that is not the merchant\'s goes to review', async () => {
    const c = await claim('7300000003', 'FT00F0000003');
    const k = credit('FT00F0000003', { account: '4321' });
    expect(await tryMatchClaim(env, c.id)).toBe('review');
    expect(status(c.id).review_reason).toContain('wrong_or_unknown_account');
    expect(count('entitlements')).toBe(0);
    // WO-163: and the ordinary admin approval refuses it (it used to allocate); nothing changes, no commission.
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c.id, 'reviewer saw the money arrive')).toMatch(/^Not approved: .*wrong recipient/);
    expect({ allocations: count('allocations'), earnings: count('commission_earnings'), entitlements: count('entitlements') }).toEqual({ allocations: 0, earnings: 0, entitlements: 0 });
    expect(q('SELECT status FROM incoming_credits WHERE id = ?', k)).toEqual({ status: 'available' });
    expect(status(c.id).status).toBe('review');
    // Control: the same claim shape with the merchant's configured account 1234 is allocated.
    const ok = await claim('7300000013', 'FT00F0000013');
    credit('FT00F0000013');
    expect(await tryMatchClaim(env, ok.id)).toBe('approved');
  });

  it('007C WO-215: a device credit with NO receiving account cannot be /approved; only a statement check allocates it, once, audited', async () => {
    const c = await claim('7300000020', 'FT00F0000020');
    const k = credit('FT00F0000020', { account: null });
    expect(await tryMatchClaim(env, c.id)).toBe('review');
    expect(status(c.id).review_reason).toContain('wrong_or_unknown_account');
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c.id, 'reviewer saw the money arrive')).toMatch(/^Not approved: .*no recorded receiving account/);
    expect(count('allocations')).toBe(0);
    // A different statement amount is refused (no under/overpayment policy) and nothing is inserted.
    expect(await approveFromStatement(env, `admin:${ADMIN}`, c.id, '3200', 'statement line 14 Dec, payer checked')).toMatch(/^Not approved: the statement amount/);
    expect(await approveFromStatement(env, `admin:${ADMIN}`, c.id, '3150', 'statement line 14 Dec, payer checked')).toMatch(/^Approved .* from statement \(device credit/);
    expect({ allocations: count('allocations'), credits: count('incoming_credits WHERE reference_norm = ?', 'FT00F0000020'), entitlements: count('entitlements') }).toEqual({ allocations: 1, credits: 1, entitlements: 1 });
    expect(q<{ credit_id: string; reason: string }>('SELECT credit_id, reason FROM allocations').credit_id).toBe(k);
    expect(count(`audit_log WHERE action = 'payment_allocated' AND detail LIKE '%confirms device credit without account%'`)).toBe(1);
    expect(await approveFromStatement(env, `admin:${ADMIN}`, c.id, '3150', 'statement line 14 Dec, payer checked')).toBe('Claim not found or not open.');
  });

  it('overpayment: never auto-approved, and the allocation guard refuses a manual /approve too', async () => {
    const c = await claim('7300000004', 'FT00F0000004');
    credit('FT00F0000004', { amount: 350000 });
    expect(await tryMatchClaim(env, c.id)).toBe('review');
    expect(status(c.id).review_reason).toContain('amount_mismatch');
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c.id, 'customer paid a little extra')).toMatch(/^Refused/);
    expect(count('allocations')).toBe(0);
  });

  it('a claim the customer typed with a different amount than the fee is refused before it exists', async () => {
    const e = await enroll(env, '7300000005');
    for (const amountMinor of [300000, 400000, 315001]) {
      const r = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00F0000005', amountMinor, payerHint: '9876' }, e.cookie);
      expect(r.json.error).toBe('amount_must_equal_price');
    }
    expect(count('payment_claims')).toBe(0);
  });

  it('pending/failed payment (no merchant credit): waits, cannot be approved against a credit, grants nothing', async () => {
    const c = await claim('7300000006', 'FT00F0000006');
    expect(c.outcome).toBe('awaiting_credit');
    await command(env, ADMIN, `/approve ${c.id} customer insists it went through`);
    expect(lastReply(ADMIN)).toMatch(/^No recorded credit/);
    expect(status(c.id).status).toBe('pending');
    expect(count('entitlements')).toBe(0);
    await call(env, 'GET', '/api/enrollment', undefined, c.cookie).then((s) => expect(s.json.status).toBe('pending_payment'));
  });

  it('duplicate approval requests: the second /approve changes nothing; one allocation, one entitlement, one audit row', async () => {
    const c = await claim('7300000007', 'FT00F0000007');
    db.raw.exec(`INSERT INTO settings (key, value) VALUES ('auto_match', 'off') ON CONFLICT(key) DO UPDATE SET value = 'off'`);
    credit('FT00F0000007');
    await onCreditRecorded(env, 'cbe', 'FT00F0000007');
    expect(status(c.id).status).toBe('review');
    await command(env, ADMIN, `/approve ${c.id} payer confirmed in CBE app statement`);
    expect(lastReply(ADMIN)).toMatch(/^Approved/);
    await command(env, ADMIN, `/approve ${c.id} payer confirmed in CBE app statement`);
    expect(lastReply(ADMIN)).toMatch(/not open/);
    await command(env, ADMIN, `/approve_statement ${c.id} 3150 statement checked again by owner`);
    expect(lastReply(ADMIN)).toMatch(/not open/);
    expect(count('allocations')).toBe(1);
    expect(count('entitlements')).toBe(1);
    expect(count(`audit_log WHERE action = 'payment_allocated'`)).toBe(1);
    await processOutbox(env);
    expect(count(`invites`)).toBe(1);
  });

  it('a rejected claim can never be approved afterwards (claim state machine)', async () => {
    const c = await claim('7300000008', 'FT00F0000008');
    await command(env, ADMIN, `/reject ${c.id} reference not in the statement`);
    credit('FT00F0000008');
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c.id, 'late credit showed up')).toMatch(/not open/);
    expect(() => db.raw.exec(`UPDATE payment_claims SET status = 'approved' WHERE id = '${c.id}'`)).toThrow(/invalid claim transition/);
    expect(count('entitlements')).toBe(0);
  });

  it('a reversed credit cannot be allocated, and an allocated one cannot be reused for a second enrollment', async () => {
    const a = await claim('7300000009', 'FT00F0000009');
    const k = credit('FT00F0000009');
    await reverseCredit(env, 'device:test', 'cbe', 'FT00F0000009');
    expect(await approveWithCredit(env, `admin:${ADMIN}`, a.id, 'payer verified by phone call')).toMatch(/^Refused/);
    // Second enrollment trying to use an already allocated credit directly: refused by the unique allocation and the guard.
    const b = await claim('7300000010', 'FT00F0000010');
    credit('FT00F0000010');
    expect(await tryMatchClaim(env, b.id)).toBe('approved');
    const c = await claim('7300000011', 'FT00F0000011');
    expect(() => db.raw.prepare(`INSERT INTO allocations (id, credit_id, claim_id, enrollment_id, method, actor, reason, created_at)
      SELECT 'a_forged', ?, id, enrollment_id, 'manual', 'x', 'forged', '2026-12-11' FROM payment_claims WHERE id = ?`).run(`k${seq}`, c.id)).toThrow();
    expect(count('allocations')).toBe(1);
    expect(q(`SELECT status FROM incoming_credits WHERE id = ?`, k)).toEqual({ status: 'reversed' });
  });

  it('a second identical credit (same provider reference, new device event) is refused by the database', async () => {
    credit('FT00F0000012');
    expect(() => credit('FT00F0000012')).toThrow(/UNIQUE/);
    expect(count(`incoming_credits WHERE reference_norm = 'FT00F0000012'`)).toBe(1);
  });

  it('concurrent automatic and manual approvals of one claim: exactly one allocation', async () => {
    const c = await claim('7300000013', 'FT00F0000013');
    db.raw.exec(`INSERT INTO settings (key, value) VALUES ('auto_match', 'off') ON CONFLICT(key) DO UPDATE SET value = 'off'`);
    credit('FT00F0000013');
    db.raw.exec(`DELETE FROM settings WHERE key = 'auto_match'`);
    const results = await Promise.all([
      tryMatchClaim(env, c.id),
      approveWithCredit(env, `admin:${ADMIN}`, c.id, 'payer confirmed in CBE app statement'),
      approveWithCredit(env, `admin:${ADMIN}`, c.id, 'payer confirmed in CBE app statement'),
    ]);
    expect(count('allocations')).toBe(1);
    expect(count('entitlements')).toBe(1);
    // MC-038: a losing tryMatchClaim now reports the claim's real state ('approved') instead of a stale 'review', so the
    // return values no longer say who allocated; the audit row does: exactly one operation allocated.
    expect(count(`audit_log WHERE action = 'payment_allocated'`)).toBe(1);
    expect(results.filter((r) => String(r).startsWith('Approved')).length).toBeLessThanOrEqual(1);
  });
});

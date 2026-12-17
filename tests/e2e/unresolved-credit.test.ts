// WO-031: CBE incoming credits without an FT reference. SYNTHETIC values only.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, call, command, enroll, lastReply, makeEnv } from '../helpers/env.ts';
import { creditEvent, pairDevice, receiptKey, sendEvents, type Device } from '../helpers/device.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let d: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const KEY = receiptKey('v2-SYNTHETICTOKEN0001');
const unresolved = (p: Record<string, unknown> = {}) => creditEvent({ reference: null, receiptKey: KEY, timeSource: 'received', templateId: 'dev-cbe-credit-v1', ...p });

beforeEach(async () => {
  ({ env, db } = makeEnv());
  d = await pairDevice(env);
});

async function openClaim(tgId: string, reference = 'FT26ABCDE001') {
  const e = await enroll(env, tgId);
  const r = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference, amountMinor: 315000 }, e.cookie);
  return String(r.json.claimId);
}

describe('credit without a provider reference', () => {
  it('is stored under a hash placeholder, alerts admins and is never auto-matched', async () => {
    const claimId = await openClaim('7300000001');
    const r = await sendEvents(env, d, [unresolved()]);
    expect(r.json.acks?.[0]).toMatchObject({ status: 'accepted' });
    const k = q<{ id: string; reference_norm: string; time_source: string; status: string }>(`SELECT id, reference_norm, time_source, status FROM incoming_credits`);
    expect(k.reference_norm).toBe('RCPTX' + KEY.slice(0, 27).toUpperCase());
    expect(k).toMatchObject({ time_source: 'received', status: 'available' });
    expect(q(`SELECT status FROM payment_claims WHERE id = ?`, claimId)).toEqual({ status: 'pending' });
    expect(q(`SELECT count(*) n FROM outbox WHERE dedupe_key LIKE 'alert:unresolved:%'`)).toEqual({ n: 1 });
    // The same SMS again (same receipt link) is a duplicate, never a second credit.
    const again = await sendEvents(env, d, [unresolved()]);
    expect(again.json.acks?.[0]).toMatchObject({ status: 'duplicate' });
    expect(q(`SELECT count(*) n FROM incoming_credits`)).toEqual({ n: 1 });
  });

  it('contract: exactly one of reference / receiptKey; a placeholder cannot be sent as a reference', async () => {
    // 024: each malformed event is refused by id (per-event ack), nothing is recorded.
    expect(await sendEvents(env, d, [creditEvent({ reference: null })])).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } });
    expect(await sendEvents(env, d, [creditEvent({ receiptKey: KEY })])).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } });
    expect(await sendEvents(env, d, [unresolved({ receiptKey: 'not-hex' })])).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } });
    const spoof = await sendEvents(env, d, [creditEvent({ reference: 'RCPTX' + 'A'.repeat(27) })]);
    expect(spoof.json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'invalid_reference' });
  });

  it('customers cannot claim a placeholder reference', async () => {
    const e = await enroll(env, '7300000002');
    const r = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'RCPTX' + KEY.slice(0, 27).toUpperCase(), amountMinor: 315000 }, e.cookie);
    expect(r.json.error).toBe('invalid_reference');
  });

  it('admin links it to a claim with a reason; amount must match; it cannot be linked twice', async () => {
    const claimId = await openClaim('7300000003');
    await sendEvents(env, d, [unresolved()]);
    const creditId = q<{ id: string }>(`SELECT id FROM incoming_credits`).id;
    await command(env, ADMIN, `/claim ${claimId}`);
    expect(lastReply(ADMIN)).toContain(`Possible credit without reference (verify in statement first, never by amount alone): ${creditId}`);
    await command(env, ADMIN, '/credits');
    expect(lastReply(ADMIN)).toContain(creditId);

    await command(env, '7300000003', `/link_credit ${claimId} ${creditId} trying to approve myself`);
    expect(lastReply('7300000003')).toMatch(/^Sorry, I did not understand that/);
    await command(env, ADMIN, `/link_credit ${claimId} ${creditId} short`);
    expect(lastReply(ADMIN)).toMatch(/reason/);
    await command(env, ADMIN, `/link_credit ${claimId} ${creditId} statement line 14 checked, payer suffix matches`);
    expect(lastReply(ADMIN)).toMatch(/^Linked/);
    expect(q(`SELECT reference_norm, status FROM incoming_credits`)).toEqual({ reference_norm: 'FT26ABCDE001', status: 'allocated' });
    expect(q(`SELECT status FROM enrollments`)).toEqual({ status: 'paid' });
    // A real reference is immutable, even for the database owner's own statements.
    expect(() => db.raw.exec(`UPDATE incoming_credits SET reference_norm = 'FT99' WHERE id = '${creditId}'`)).toThrow(/immutable/);
    const other = await openClaim('7300000004', 'FT26ABCDE002');
    await command(env, ADMIN, `/link_credit ${other} ${creditId} statement line 14 checked again`);
    expect(lastReply(ADMIN)).toMatch(/already linked/);
  });

  it('wrong amount or provider is refused atomically', async () => {
    const claimId = await openClaim('7300000005');
    await sendEvents(env, d, [unresolved({ amountMinor: 300000 })]);
    const creditId = q<{ id: string }>(`SELECT id FROM incoming_credits`).id;
    await command(env, ADMIN, `/link_credit ${claimId} ${creditId} statement line checked carefully`);
    expect(lastReply(ADMIN)).toMatch(/^Refused/);
    expect(q(`SELECT reference_norm LIKE 'RCPTX%' AS placeholder, status FROM incoming_credits`)).toEqual({ placeholder: 1, status: 'available' });
    expect(q(`SELECT count(*) n FROM allocations`)).toEqual({ n: 0 });
  });
});

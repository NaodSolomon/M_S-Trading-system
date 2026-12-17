// MC-FINAL-PAYMENT-010 (WO-13/14/18). The owner-verified merchant-device -> receiving-account association, through the
// owner utility's SQL, the migration's triggers, the advisory matcher and the unchanged approval commands. FICTIONAL
// evidence in an isolated in-memory database only; mock Telegram; synthetic device.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { matchClaim } from '../../apps/worker/src/payments/sms-match.ts';
import { tryMatchClaim } from '../../apps/worker/src/payments/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { ADMIN, command, lastReply, makeEnv, startIn, tap } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
// @ts-expect-error plain .mjs script without types
import { associationSql } from '../../scripts/merchant-association.mjs';
import { FIXTURE } from '../fixtures/telebirr.ts';

const REF = 'QAREF001';
const AT = '2026-12-15T16:58:30.000Z';
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let device: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const safe = () => ({ credits: n('incoming_credits'), alloc: n('allocations'), ent: n('entitlements'), comm: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
/** Runs the owner utility's SQL exactly as `wrangler d1 execute --file` would (one script, all or nothing). */
const owner = (cmd: string, o: Record<string, string>) => {
  db.raw.exec('BEGIN');
  try {
    db.raw.exec(associationSql(cmd, { by: 'owner', ...o }));
    db.raw.exec('COMMIT');
  } catch (e) {
    db.raw.exec('ROLLBACK');
    throw e;
  }
};
const status = (id: string) => q<{ status: string }>(`SELECT status FROM merchant_account_associations WHERE id = ?`, id).status;

beforeEach(async () => {
  ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', PAYMENT_FLOW_ENABLED: 'true', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', AUTO_MATCH_CBE_ENABLED: 'false', AUTO_MATCH_TELEBIRR_ENABLED: 'false' }));
  clock.now = () => Date.parse('2026-12-15T17:00:00.000Z');
  device = await pairDevice(env);
});

let seq = 0;
async function smsCandidate(d = device) {
  await sendEvents(env, d, [{ eventId: `tb-assoc-${++seq}`, type: 'sms_raw', sender: '127', body: FIXTURE, occurredAt: AT }]);
  return q<{ id: string }>(`SELECT id FROM sms_candidates WHERE device_id = ? ORDER BY rowid DESC LIMIT 1`, d.id).id;
}
async function kmoneyClaim(u: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, 'Register Now');
  await tap(env, u, 'Complete Registration');
  const e = q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
  const r = await submitClaim(env, e, 'telebirr', REF, undefined, `tg:${u}`);
  return 'claimId' in r ? r.claimId : '';
}
/** request -> verify (with the given candidate) -> activate; returns the association id. */
function associate(candidate: string, account = '8269', id = 'ma_test000001') {
  owner('request', { device: device.id, provider: 'telebirr', account, id });
  owner('verify', { id, candidate, evidence: 'telebirr merchant app, 15 Dec, ref ending F001, 3,000 ETB' });
  owner('activate', { id });
  return id;
}

describe('without an association (current behaviour is kept)', () => {
  it('a Telebirr device credit has an unknown recipient: /approve is refused, /approve_statement is the path; the match is P3', async () => {
    const cand = await smsCandidate();
    const claimId = await kmoneyClaim('7980000001');
    expect(await matchClaim(env, claimId)).toMatchObject({ basis: 'reference', outcome: 'unique', priority: 3, accountVerified: false });
    await command(env, ADMIN, `/sms_accept ${cand} statement checked`);
    await command(env, ADMIN, `/approve ${claimId} statement checked by owner`);
    expect(lastReply(ADMIN)).toContain('no recorded receiving account');
    expect(safe()).toMatchObject({ credits: 1, alloc: 0, paid: 0 });
    await command(env, ADMIN, `/approve_statement ${claimId} 3000 statement entry checked`);
    expect(safe()).toMatchObject({ alloc: 1, paid: 1 });
  });
});

describe('with an ACTIVE owner-verified association', () => {
  it('the match is P1, /sms_accept then /approve allocates; the credit keeps no fabricated account; the audit names the association', async () => {
    const cand = await smsCandidate();
    const id = associate(cand);
    expect(status(id)).toBe('active');
    expect(n(`audit_log WHERE action LIKE 'merchant_association_%' AND subject = '${id}'`)).toBe(3);
    const claimId = await kmoneyClaim('7980000002');
    const m = (await matchClaim(env, claimId))!;
    expect(m).toMatchObject({ basis: 'reference', outcome: 'unique', priority: 1, accountVerified: true });
    expect(q<{ payload: string }>(`SELECT payload FROM outbox WHERE dedupe_key LIKE 'alert:smsmatch:%' ORDER BY rowid DESC LIMIT 1`).payload).toContain('P1 claim');
    await command(env, ADMIN, `/sms_accept ${cand} merchant app checked`);
    // The existing matcher no longer lists the account as a review reason (auto-match stays off).
    expect(q<{ review_reason: string }>(`SELECT review_reason FROM payment_claims WHERE id = ?`, claimId).review_reason).not.toContain('wrong_or_unknown_account');
    await command(env, ADMIN, `/approve ${claimId} merchant app checked by owner`);
    expect(lastReply(ADMIN)).toMatch(/^Approved/);
    expect(q(`SELECT account_ref, status FROM incoming_credits`)).toEqual({ account_ref: null, status: 'allocated' });
    expect(q<{ reason: string }>(`SELECT reason FROM allocations`).reason).toContain(`established by verified association ${id}`);
    expect(safe()).toEqual({ credits: 1, alloc: 1, ent: 1, comm: 1, paid: 1 }); // Kmoney: 500 ETB commission, once
    expect(q(`SELECT commission_minor, company_share_minor FROM commission_earnings`)).toEqual({ commission_minor: 50000, company_share_minor: 250000 });
  });

  it('revoking the association, revoking the device, or an account not in RECEIVING_ACCOUNTS stops it', async () => {
    const cand = await smsCandidate();
    const id = associate(cand);
    const claimId = await kmoneyClaim('7980000003');
    await command(env, ADMIN, `/sms_accept ${cand} merchant app checked`);
    owner('revoke', { id, reason: 'phone replaced' });
    await command(env, ADMIN, `/approve ${claimId} merchant app checked by owner`);
    expect(lastReply(ADMIN)).toContain('no recorded receiving account');

    const id2 = associate(cand, '8269', 'ma_test000002'); // a new association may be requested after revocation
    await command(env, ADMIN, `/revoke_device ${device.id}`);
    await command(env, ADMIN, `/approve ${claimId} merchant app checked by owner`);
    expect(lastReply(ADMIN)).toContain('no recorded receiving account');
    expect(status(id2)).toBe('active'); // the row is kept; the device check makes it ineffective

    const { env: other } = makeEnv({ RECEIVING_ACCOUNTS: 'telebirr:1111' });
    expect((await matchClaim({ ...env, RECEIVING_ACCOUNTS: other.RECEIVING_ACCOUNTS }, claimId))?.accountVerified ?? false).toBe(false);
    expect(safe()).toMatchObject({ alloc: 0, paid: 0 });
  });
});

describe('retention', () => {
  it('the scheduled purge still deletes the evidence SMS when it expires; the association and its audit stay', async () => {
    const cand = await smsCandidate();
    const id = associate(cand);
    clock.now = () => Date.parse('2027-01-15T17:00:00.000Z'); // 024: past the fixed 30-day raw SMS retention
    await runScheduled(env, '*/5 * * * *');
    expect(n(`sms_candidates WHERE id = '${cand}'`)).toBe(0);
    expect(q(`SELECT status, evidence_candidate_id FROM merchant_account_associations WHERE id = ?`, id)).toEqual({ status: 'active', evidence_candidate_id: cand });
  });
});

describe('the database refuses anything but the owner-verified sequence', () => {
  it('no shortcut to active, no evidence from another device or provider, no edits to identity or evidence, one live association', async () => {
    const cand = await smsCandidate();
    const other = await pairDevice(env);
    const foreign = await smsCandidate(other);
    const abort = (f: () => void) => expect(f).toThrow(/association|UNIQUE|constraint/i);
    // Inserted directly as active.
    abort(() => db.raw.exec(`INSERT INTO merchant_account_associations (id, device_id, provider, account_suffix, status, requested_by, created_at) VALUES ('ma_bad0000001', '${device.id}', 'telebirr', '8269', 'active', 'x', 'now')`));
    owner('request', { device: device.id, provider: 'telebirr', account: '8269', id: 'ma_test000003' });
    owner('activate', { id: 'ma_test000003' }); // unverified -> active: the utility's guard matches nothing
    expect(status('ma_test000003')).toBe('unverified');
    abort(() => db.raw.exec(`UPDATE merchant_account_associations SET status = 'active', activated_by = 'o', activated_at = 'now' WHERE id = 'ma_test000003'`)); // and the trigger refuses it
    abort(() => owner('verify', { id: 'ma_test000003', candidate: foreign, evidence: 'telebirr merchant app, other phone' })); // another device's SMS
    abort(() => db.raw.exec(`UPDATE merchant_account_associations SET status = 'verified', verified_by = 'o', verified_at = 'now', evidence_candidate_id = '${cand}', evidence_ref = 'short' WHERE id = 'ma_test000003'`)); // evidence too short
    abort(() => owner('request', { device: device.id, provider: 'telebirr', account: '8269', id: 'ma_test000004' })); // second live one
    owner('verify', { id: 'ma_test000003', candidate: cand, evidence: 'telebirr merchant app, 15 Dec, ref ending F001' });
    abort(() => db.raw.exec(`UPDATE merchant_account_associations SET account_suffix = '1111' WHERE id = 'ma_test000003'`));
    abort(() => db.raw.exec(`UPDATE merchant_account_associations SET evidence_ref = 'something else entirely' WHERE id = 'ma_test000003'`));
    owner('activate', { id: 'ma_test000003' });
    owner('revoke', { id: 'ma_test000003', reason: 'test over' });
    abort(() => db.raw.exec(`UPDATE merchant_account_associations SET status = 'active' WHERE id = 'ma_test000003'`)); // revocation is final
    expect(n(`merchant_account_associations`)).toBe(1);
  });

  it('the utility validates its input and only prints SQL', () => {
    expect(() => associationSql('request', { by: 'owner', device: 'd_x', provider: 'telebirr', account: '8269' })).toThrow(/--device/);
    expect(() => associationSql('request', { by: 'owner', device: 'd_abcdef12', provider: 'telebirr', account: '82' })).toThrow(/--account/);
    expect(() => associationSql('verify', { by: 'owner', id: 'ma_abcdef12', candidate: 'sc_abcdef12', evidence: 'x' })).toThrow(/--evidence/);
    expect(associationSql('verify', { by: 'owner', id: 'ma_abcdef12', candidate: 'sc_abcdef12', evidence: "owner's statement, 15 Dec" })).toContain("owner''s statement");
    expect(associationSql('list')).toMatch(/^SELECT/);
  });
});

describe('automatic approval readiness (WO-18): isolated, fictional, every gate enabled on purpose', () => {
  it('with auto-match on, the template allowed and the account associated, only the payer binding keeps a genuine claim in review', async () => {
    ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', PAYMENT_FLOW_ENABLED: 'true', RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269', MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr', AUTO_MATCH_TELEBIRR_ENABLED: 'true', ALLOWED_TEMPLATES: 'backend-sms-v1' }));
    clock.now = () => Date.parse('2026-12-15T17:00:00.000Z');
    device = await pairDevice(env);
    const cand = await smsCandidate();
    associate(cand);
    const claimId = await kmoneyClaim('7980000004');
    await command(env, ADMIN, `/sms_accept ${cand} merchant app checked`);
    // Claims never carry a payer binding (receipt possession is not ownership): the one gate without an approved source.
    expect(q(`SELECT status, review_reason FROM payment_claims WHERE id = ?`, claimId)).toEqual({ status: 'review', review_reason: 'payer_not_bound' });
    expect(await tryMatchClaim(env, claimId)).toBe('review');
    expect(safe()).toMatchObject({ alloc: 0, paid: 0 });
  });
});

// WO-108: the two real test accounts as configured for the live-test Worker (.dev.vars.live),
// exercised on the mock transport only. Primary 477462298 is the admin; secondary 1418141322
// is an ordinary customer with no admin or dashboard rights.
import { beforeEach, describe, expect, it } from 'vitest';
import { call, command, enroll, lastReply, makeEnv, processOutbox } from '../helpers/env.ts';
import type { Env } from '../../apps/worker/src/core.ts';

const PRIMARY = '477462298';
const SECONDARY = '1418141322';
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const count = (sql: string) => (db.raw.prepare(`SELECT count(*) n FROM ${sql}`).get() as { n: number }).n;

beforeEach(() => ({ env, db } = makeEnv({ ADMIN_TELEGRAM_IDS: PRIMARY, PUBLIC_BASE_URL: 'https://enroll.example.test' })));

describe('two-account live-test configuration (mock transport)', () => {
  it('secondary account is refused every admin and dashboard command, leaks nothing, changes nothing', async () => {
    const e = await enroll(env, SECONDARY);
    const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B1111222', amountMinor: 330000 }, e.cookie);
    const claim = String(c.json.claimId);
    const eid = String(e.json.enrollmentId);
    const attempts = ['/pending', `/claim ${claim}`, `/approve ${claim} looks fine to me`, `/approve_statement ${claim} 3300 statement line checked by me`,
      `/reject ${claim} trying to reject`, '/paircode', '/devices', `/participant ${PRIMARY}`, `/enrollment ${eid}`, `/revoke_access ${eid} escalation attempt`,
      '/stats', '/health', '/dashboard', '/export', '/pause', '/automatch cbe on', `/correct_source ${SECONDARY} influencer_1`];
    for (const cmd of attempts) {
      await command(env, SECONDARY, cmd);
      expect(lastReply(SECONDARY), cmd).toMatch(/^Sorry, I did not understand that/);
      expect(lastReply(SECONDARY), cmd).not.toMatch(new RegExp(`${PRIMARY}|${claim}|login\\?code=`));
    }
    expect(count(`dashboard_logins`)).toBe(0);
    expect(count(`pairing_codes`)).toBe(0);
    expect(count(`payment_claims WHERE status = 'approved'`)).toBe(0);
    expect(count(`entitlements`)).toBe(0);
    expect(count(`audit_log WHERE action IN ('admin_denied','dashboard_denied')`)).toBe(attempts.length);
  });

  it('primary account keeps admin rights: approves the secondary account\'s synthetic claim and gets a dashboard link', async () => {
    const e = await enroll(env, SECONDARY);
    const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference: 'FT00B1111333', amountMinor: 330000 }, e.cookie);
    await command(env, PRIMARY, `/approve_statement ${String(c.json.claimId)} 3300 statement line checked, payer matches`);
    await processOutbox(env);
    expect(count(`entitlements WHERE status = 'active'`)).toBe(1);
    await command(env, PRIMARY, '/dashboard');
    expect(lastReply(PRIMARY)).toMatch(/login\?code=[a-f0-9]{32}/);
  });
});

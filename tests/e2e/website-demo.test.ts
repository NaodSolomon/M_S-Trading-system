// WO-059/060: the optional website's demo mode is local-only (two independent gates) and its synthetic login goes
// through the real /api/enroll verification. /api/logout only forgets the browser key.
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { call, makeEnv, telegramLogin } from '../helpers/env.ts';
import type { Env } from '../../apps/worker/src/core.ts';

let env: Env;
const demoEnv = () => makeEnv({ ENVIRONMENT: 'local', WEBSITE_DEMO: 'true' }).env;
beforeEach(() => (env = demoEnv()));

const post = async (e: Env, url: string, body?: unknown) => {
  const res = await app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, e);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

describe('website demo mode gates', () => {
  it('is on only with WEBSITE_DEMO=true, ENVIRONMENT=local and a loopback host', async () => {
    expect((await call(env, 'GET', '/api/config')).json.demo).toBe(true);
    expect((await post(env, 'http://127.0.0.1:8789/api/demo/login')).status).toBe(200);
    // Any other host (a tunnel, a spoofed Host header) is refused even with the flag set.
    expect((await post(env, 'https://enroll.example.invalid/api/demo/login')).status).toBe(404);
    const offHost = await app.request('https://enroll.example.invalid/api/config', {}, env);
    expect(((await offHost.json()) as { demo: boolean }).demo).toBe(false);
    // Flag missing, or a non-local environment: off.
    for (const o of [{ ENVIRONMENT: 'local' }, { ENVIRONMENT: 'production', WEBSITE_DEMO: 'true' }, { ENVIRONMENT: 'test', WEBSITE_DEMO: 'true' }]) {
      const e = makeEnv(o).env;
      expect((await post(e, 'http://127.0.0.1/api/demo/login')).status).toBe(404);
      expect((await call(e, 'GET', '/api/config')).json.demo).toBe(false);
    }
  });

  it('issues a synthetic account that passes the real login check, and a tampered one fails', async () => {
    const login = (await post(env, 'http://127.0.0.1/api/demo/login')).json;
    expect(Number(login.id)).toBeGreaterThanOrEqual(8100000000);
    expect(login.first_name).toContain('SYNTHETIC');
    const ok = await call(env, 'POST', '/api/enroll', { telegram: login, source: 'influencer2' });
    expect(ok.status).toBe(200);
    expect(ok.json.priceMinor).toBe(300000);
    const bad = await call(env, 'POST', '/api/enroll', { telegram: { ...login, id: Number(login.id) + 1 }, source: 'client_ads' });
    expect(bad.status).toBe(401);
  });

  it('logout forgets the browser key but keeps the enrollment, price and attribution', async () => {
    const first = await call(env, 'POST', '/api/enroll', { telegram: telegramLogin('8100000001', undefined, 'A'), source: 'client_ads' });
    expect((await call(env, 'GET', '/api/enrollment', undefined, first.cookie)).status).toBe(200);
    const out = await call(env, 'POST', '/api/logout', undefined, first.cookie);
    expect(out.status).toBe(200);
    expect(out.cookie).toBe('mc_key=');
    // The same signed login cannot be replayed; a fresh login returns the same enrollment and a different answer
    // cannot reprice it.
    expect((await call(env, 'POST', '/api/enroll', { telegram: telegramLogin('8100000001', undefined, 'A'), source: 'influencer2' })).json.error).toBe('telegram_login_replayed');
    const again = await call(env, 'POST', '/api/enroll', { telegram: telegramLogin('8100000001', undefined, 'B'), source: 'influencer2' });
    expect(again.json.alreadyEnrolled).toBe(true);
    expect(again.json.priceMinor).toBe(330000);
  });

  it('config exposes the course description only when configured', async () => {
    expect((await call(env, 'GET', '/api/config')).json.courseDescription).toBeNull();
    const e = makeEnv({ COURSE_DESCRIPTION: '  Configured text  ' }).env;
    expect((await call(e, 'GET', '/api/config')).json.courseDescription).toBe('Configured text');
  });
});

// Dashboard sign-in pages and the MC-INTEGRATION-006A demo failure (WO-099/102). Synthetic accounts only.
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import type { Env } from '../../apps/worker/src/core.ts';
import { ADMIN, T0, clock, makeEnv } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv()));

const post = (code: string, e = env, ip = '203.0.113.9') =>
  app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': ip }, body: `code=${code}` }, e);

describe('demo database without migration 0005 (owner saw {"error":"internal_error"})', () => {
  it('a browser gets a branded 503 page, never API JSON; nothing is signed in', async () => {
    const code = await createLoginCode(env.DB, ADMIN);
    db.raw.exec('DROP TABLE rate_events'); // the state of the demo database before 0004/0005 were applied
    const res = await post(code);
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const html = await res.text();
    expect(html).toContain('Temporarily unavailable');
    expect(html).not.toContain('internal_error');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((db.raw.prepare('SELECT count(*) n FROM dashboard_sessions').get() as { n: number }).n).toBe(0);
  });

  it('API routes keep their JSON error contract', async () => {
    const res = await app.request('/dashboard/api/analytics', {}, env);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });
});

describe('sign-in states', () => {
  it('ready page: GET shows the button and never consumes the code; script and image are same-origin only', async () => {
    const code = await createLoginCode(env.DB, ADMIN);
    for (let i = 0; i < 2; i++) {
      const res = await app.request(`/dashboard/login?code=${code}`, {}, env);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('Sign in to the dashboard');
      expect(html).toContain('<script src="/dashboard/auth.js"></script>');
      expect(res.headers.get('content-security-policy')).toMatch(/script-src 'self'.*form-action 'self'/);
    }
    expect((await post(code)).status).toBe(303);
    const js = await app.request('/dashboard/auth.js', {}, env);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    expect(await js.text()).toContain('Signing in');
  });

  it('invalid, unknown, expired, used, denied and too-many each get their own page', async () => {
    expect((await app.request('/dashboard/login?code=nothex', {}, env)).status).toBe(400);
    const unknown = await post('0'.repeat(32));
    expect(unknown.status).toBe(401);
    expect(await unknown.text()).toContain('not valid');

    const old = await createLoginCode(env.DB, ADMIN);
    clock.now = () => T0 + 11 * 60_000;
    const expired = await post(old);
    expect(expired.status).toBe(401);
    expect(await expired.text()).toContain('has expired');

    const once = await createLoginCode(env.DB, ADMIN);
    expect((await post(once)).status).toBe(303);
    const again = await post(once);
    expect(again.status).toBe(401);
    expect(await again.text()).toContain('already used');

    // An ordinary customer (the secondary test account) cannot become a viewer through a code.
    const customer = await createLoginCode(env.DB, '1418141322');
    const denied = await post(customer);
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain('Access not allowed');
    expect(denied.headers.get('set-cookie')).toBeNull();

    for (let i = 0; i < 20; i++) await post('f'.repeat(32), env, '198.51.100.7');
    const limited = await post(await createLoginCode(env.DB, ADMIN), env, '198.51.100.7');
    expect(limited.status).toBe(429);
    expect(await limited.text()).toContain('Too many attempts');
  });

  it('marks non-production pages as synthetic and production pages not', async () => {
    expect(await (await app.request('/dashboard', {}, env)).text()).toContain('Preview environment');
    const off = makeEnv({ PAYMENT_FLOW_ENABLED: 'false' }).env;
    expect(await (await app.request('/dashboard', {}, off)).text()).toContain('Preview environment · Payment collection disabled');
    const prod = makeEnv({ ENVIRONMENT: 'production' }).env;
    const html = await (await app.request('/dashboard', {}, prod)).text();
    expect(html).toContain('Sign in required');
    expect(html).not.toContain('SYNTHETIC');
  });

  it('WO-104: one dashboard, two themes: Classic is the default, Midnight is a saved choice; the theme script is public and tiny', async () => {
    const res = await post(await createLoginCode(env.DB, ADMIN));
    const page = await (await app.request('/dashboard', { headers: { cookie: res.headers.get('set-cookie')!.split(';')[0]! } }, env)).text();
    expect(page).toContain('<script src="/dashboard/theme.js"></script>');
    expect(page).toMatch(/data-theme-choice="classic" aria-pressed="true">Classic<\/button><button type="button" data-theme-choice="midnight" aria-pressed="false">Midnight/);
    expect(page.match(/<section id=/g)).toHaveLength(7); // the same pages under both themes: six analytics + Customer Support (007C WO-222, shown only to support roles when enabled)
    const js = await app.request('/dashboard/theme.js', {}, env);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    expect(await js.text()).toBe("try{if(localStorage.getItem('ms-dashboard-theme')==='midnight')document.documentElement.dataset.theme='midnight'}catch(e){}");
  });
});

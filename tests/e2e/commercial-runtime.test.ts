// MC-FINAL-CONFIG-002 WO-08: development-only behavior is excluded from the commercial runtime, with its guards intact.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { configurationRequired } from '../../apps/worker/src/admin/index.ts';
import { ADMIN_MENU } from '../../apps/worker/src/admin/menu.ts';
import { commands } from '../../apps/worker/src/admin/index.ts';
import { config, liveEmailProblems, missingConfig } from '../../apps/worker/src/core.ts';
import { customerCommands } from '../../apps/worker/src/telegram/customer.ts';
import { ADMIN, command, lastReply, makeEnv, startIn, tap } from '../helpers/env.ts';

const PROD = { ENVIRONMENT: 'production', TELEGRAM_MODE: 'live', PAYMENT_FLOW_ENABLED: 'false' } as const;

describe('commercial runtime', () => {
  it('staging-only switches cannot act in production, and leftovers are named in /health', async () => {
    const { env } = makeEnv({ ...PROD, DEMO_RESET_ON_START: 'true', ALLOW_SYNTHETIC_EVENTS: 'true', EMAIL_TEST_RECIPIENT: 'owner@example.test', PRESENTATION_MODE: 'demo' });
    const cfg = config(env);
    expect([cfg.demoReset, cfg.allowSynthetic, cfg.presentation]).toEqual([false, false, 'production']);
    expect(liveEmailProblems({ ...env, EMAIL_MODE: 'resend', EMAIL_LIVE_ENABLED: 'true', RESEND_API_KEY: 're_0123456789abcdefghij', EMAIL_FROM: 'M_S Trading <reports@mstrading.et>', INFLUENCER_1_EMAIL: 'affiliate@mstrading.et' })).toEqual([]); // the override neither blocks nor redirects
    expect(missingConfig(env).join('|')).toMatch(/EMAIL_TEST_RECIPIENT must be removed.*DEMO_RESET_ON_START must be false.*ALLOW_SYNTHETIC_EVENTS must be false/);
    expect(configurationRequired(env)).toContain('Remove staging-only settings');
  });

  it('the production template switches every staging-only behavior off and holds no test override', () => {
    const text = readFileSync('apps/worker/wrangler.production.example.jsonc', 'utf8');
    const vars = JSON.parse(text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')).vars as Record<string, string>;
    expect(vars).toMatchObject({ DEMO_RESET_ON_START: 'false', ALLOW_SYNTHETIC_EVENTS: 'false', MASTERCLASS_VIDEO_PUBLIC: 'false', PAYMENT_FLOW_ENABLED: 'false', EMAIL_MODE: 'disabled', MERCHANT_SMS_SENDERS: '' });
    expect(vars).not.toHaveProperty('EMAIL_TEST_RECIPIENT');
  });

  it('no public test endpoint answers in production, and a synthetic device event is refused', async () => {
    const { env } = makeEnv({ ...PROD, TELEGRAM_WEBHOOK_SECRET: 'x'.repeat(40) });
    for (const [m, path] of [['GET', '/telegram/mock/calls'], ['PUT', '/telegram/mock/files/f1']] as const) {
      const res = await app.request(path, { method: m, headers: { 'x-telegram-bot-api-secret-token': 'x'.repeat(40) }, body: m === 'PUT' ? 'x' : undefined }, env);
      expect(res.status).toBe(404);
    }
    expect(config(makeEnv({ ENVIRONMENT: 'production', ALLOW_SYNTHETIC_EVENTS: 'true' }).env).allowSynthetic).toBe(false);
  });

  it('no development, demonstration or synthetic command exists in any menu or handler', () => {
    const names = [...ADMIN_MENU.map((c) => c.command), ...Object.keys(commands), ...Object.keys(customerCommands)];
    expect(names.filter((n) => /demo|synthetic|mock|debug|seed|fake|simulate|test/i.test(n))).toEqual([]);
  });

  it('the production Android flavor carries no template, no test channel and no synthetic label source', () => {
    expect(readFileSync('apps/android-receiver/app/src/production/kotlin/et/masterclass/receiver/Templates.kt', 'utf8')).toMatch(/ACTIVE_TEMPLATES: List<Template> = emptyList\(\)/);
    const gradle = readFileSync('apps/android-receiver/app/build.gradle.kts', 'utf8');
    expect(gradle).toMatch(/create\("production"\)[\s\S]*?SYNTHETIC", "false"[\s\S]*?cleartext"\] = "false"/);
  });

  it('first-touch attribution is enforced when demonstration reset is off (the commercial default)', async () => {
    const { env } = makeEnv({ ENVIRONMENT: 'test', DEMO_RESET_ON_START: 'false', INFLUENCER_2_NAME: 'Bertemios' });
    await startIn(env, '7900000099', 'en');
    await tap(env, '7900000099', 'Register Now');
    await tap(env, '7900000099', 'M_S Trading');
    await tap(env, '7900000099', 'Complete Registration');
    await command(env, '7900000099', '/start ref_CREATOR');
    expect(lastReply('7900000099')).toContain('<s>3,300 Birr</s> ➔ 3,150 Birr'); // still M_S Trading: the later link does not override
    await command(env, ADMIN, '/health');
  });
});

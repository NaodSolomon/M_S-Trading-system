// WO-092: the production Worker template must start with every release gate closed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { config, liveEmailProblems, missingConfig, type Env } from '../../apps/worker/src/core.ts';

const text = readFileSync('apps/worker/wrangler.production.example.jsonc', 'utf8');
// The template uses whole-line comments only (strings contain "https://").
const tpl = JSON.parse(text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')) as { vars: Record<string, string>; workers_dev: boolean; d1_databases: { database_id: string }[] };

describe('production template (wrangler.production.example.jsonc)', () => {
  const env = tpl.vars as unknown as Env;
  it('payments, automatic matching, synthetic data and email are off', () => {
    const cfg = config(env);
    expect(cfg.production).toBe(true);
    expect(cfg.paymentFlow).toBe(false);
    expect(cfg.autoMatchEnv).toEqual({ cbe: false, telebirr: false });
    expect(cfg.allowSynthetic).toBe(false);
    expect(config({ ...env, ALLOWED_TEMPLATES: 'synthetic-cbe-v1' }).allowedTemplates).toEqual([]);
    expect(cfg.emailMode).toBe('disabled');
    expect(liveEmailProblems(env).length).toBeGreaterThan(0);
    expect(cfg).not.toHaveProperty('websiteEnabled'); // the website switch no longer exists (WO-098)
  });
  it('holds no secret and cannot deploy until the database id is filled in', () => {
    for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'RECEIPT_PROCESSOR_TOKEN', 'RESEND_API_KEY', 'INFLUENCER_1_EMAIL']) expect(tpl.vars).not.toHaveProperty(k);
    expect(tpl.d1_databases[0]!.database_id).toMatch(/^REPLACE_/);
    expect(missingConfig(env)).toEqual(expect.arrayContaining(['ADMIN_TELEGRAM_IDS', 'RECEIPT_PROCESSOR_TOKEN (32+ characters)', 'TELEGRAM_WEBHOOK_SECRET (32+ random characters)']));
  });
});

describe('cloud staging template (007D WO-007D-04)', () => {
  const st = JSON.parse(readFileSync('apps/worker/wrangler.staging.example.jsonc', 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')) as typeof tpl & { triggers: { crons: string[] }; account_id: string; name: string };
  const env = st.vars as unknown as Env;
  it('carries exactly the owner-specified initial staging values', () => {
    expect(st.vars).toMatchObject({
      ENVIRONMENT: 'test', TELEGRAM_MODE: 'live', TELEGRAM_BOT_USERNAME: 'mstrading1bot', PAYMENT_FLOW_ENABLED: 'false', AUTO_MATCH_CBE_ENABLED: 'false', AUTO_MATCH_TELEBIRR_ENABLED: 'false',
      ALLOW_SYNTHETIC_EVENTS: 'false', ALLOWED_TEMPLATES: '', RECEIVING_ACCOUNTS: '', MASTERCLASS_CHAT_ID: '', EMAIL_MODE: 'mock', EMAIL_LIVE_ENABLED: 'false', SUPPORT_TICKETS_ENABLED: 'false', INFLUENCER_REPORT_ENABLED: 'false',
    });
    expect(st.triggers.crons).toEqual([]);
    expect(st.name).toBe('ms-trading-enrollment-staging');
  });
  it('is a public test bot: notice on, payments/synthetic/email off, no tester allowlist', () => {
    const cfg = config(env);
    expect(cfg.production).toBe(false);
    expect(cfg.liveTest).toBe(true);
    expect(cfg.paymentFlow).toBe(false);
    expect(cfg.allowSynthetic).toBe(false);
    expect(cfg.emailMode).toBe('mock');
    expect(missingConfig(env).join('\n')).not.toMatch(/TELEGRAM_TEST_USER_IDS|allowlist/);
  });
  it('holds no secret, no allowlist, no account-specific id and no real merchant detail', () => {
    for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_TEST_USER_IDS', 'ADMIN_TELEGRAM_IDS', 'RECEIPT_PROCESSOR_TOKEN', 'RESEND_API_KEY', 'DASHBOARD_ROLES', 'DASHBOARD_VIEWER_IDS']) expect(st.vars).not.toHaveProperty(k);
    expect(st.account_id).toMatch(/^REPLACE_/);
    expect(st.d1_databases[0]!.database_id).toMatch(/^REPLACE_/);
    expect(st.vars.PUBLIC_BASE_URL).toContain('REPLACE_');
    expect(readFileSync('.gitignore', 'utf8')).toMatch(/^apps\/worker\/wrangler\.staging\.jsonc$/m);
  });
});

describe('official merchant details (007C WO-214)', () => {
  // SHA-256 of the two genuine merchant numbers: the check works without the numbers themselves being in tracked source.
  const REAL_SHA256 = ['56c8910e27c56d1da709610356031b9f5b28692a57553c6cd2a8bc00e89dac60', '87cedffad1a86b891e0958376b35aae711ea71ec197dcd6779a97dc54c66af52'];
  const leaks = (t: string) => (t.match(/\d{9,13}/g) ?? []).filter((n) => REAL_SHA256.includes(createHash('sha256').update(n).digest('hex')));
  it('no tracked template carries a genuine merchant detail or a QA payment placeholder; support points at the two official accounts', () => {
    expect(tpl.vars.PAYMENT_INSTRUCTIONS).toBe('');
    expect(tpl.vars.PAYMENT_INSTRUCTIONS_AM).toBe('');
    expect(config(tpl.vars as unknown as Env).receivingAccounts).toEqual([]);
    expect(tpl.vars.SUPPORT_CONTACT).toBe('@M_STrading_MASTERCLASS, @M_STrading2');
    const st = readFileSync('apps/worker/wrangler.staging.example.jsonc', 'utf8');
    expect(st).not.toMatch(/QA testing only|Do not transfer money/i);
    expect(leaks(text), 'production template').toEqual([]);
    expect(leaks(st), 'staging template').toEqual([]);
  });
  it('no local, QA, demo or test configuration can show a real account to a tester', async () => {
    const { readdirSync } = await import('node:fs');
    const files = ['apps/worker/wrangler.jsonc', 'apps/worker/wrangler.production.example.jsonc', 'docs/decisions/REGISTER.md', 'docs/reports/MC-INTEGRATION-007C.md', 'apps/worker/wrangler.staging.example.jsonc', 'apps/worker/.dev.vars.example', 'apps/worker/.dev.vars.live.example', 'apps/worker/seed/local.sql', 'tests/helpers/env.ts', 'tests/qa/policy.ts', 'tests/qa/harness.ts', ...readdirSync('scripts').map((f) => `scripts/${f}`)];
    for (const f of files) expect(leaks(readFileSync(f, 'utf8')), f).toEqual([]);
  });
});

describe('receipt processor container (006B)', () => {
  it('the Dockerfile copies every local module the processor imports (a missing one crashed the 006B image at start)', async () => {
    const { readFileSync } = await import('node:fs');
    const dir = 'services/receipt-processor/';
    const docker = readFileSync(`${dir}Dockerfile`, 'utf8');
    const seen = new Set<string>();
    const walk = (f: string) => {
      if (seen.has(f)) return;
      seen.add(f);
      for (const m of readFileSync(dir + f, 'utf8').matchAll(/from '\.\/([\w-]+\.mjs)'|import\('\.\/([\w-]+\.mjs)'\)|new URL\('\.\/([\w-]+\.mjs)'/g)) walk(m[1] ?? m[2] ?? m[3]!);
    };
    walk('server.mjs');
    walk('reader-child.mjs');
    expect([...seen].filter((f) => !docker.includes(`${dir}${f}`))).toEqual([]);
  });
});

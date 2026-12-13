// WO-092: the production Worker template must start with every release gate closed.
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

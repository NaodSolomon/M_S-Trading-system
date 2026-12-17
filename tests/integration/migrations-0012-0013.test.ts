// MC-FINAL-PAYMENT-010 (WO-24): migrations 0012 (merchant_transactions) and 0013 (merchant_account_associations) are
// additive on a database that already holds financial history: every existing row is unchanged afterwards. FICTIONAL rows.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createD1, migrationsDir, seed } from '../helpers/d1.ts';

const TABLES = ['devices', 'participants', 'enrollments', 'payment_claims', 'incoming_credits', 'allocations', 'entitlements', 'commission_earnings', 'sms_candidates', 'audit_log'];

describe('0012 and 0013 on an existing database', () => {
  it('apply cleanly after 0011 and leave every existing row unchanged', () => {
    const d = createD1();
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const at = files.findIndex((f) => f.startsWith('0012_'));
    // 0014 (MC-LIVE-TESTING-018B, triggers only) and 0015 (MC-LIVE-CORRECTIONS-021, added sms_candidates columns) are the later ones, then 0018 (033, three lookup indexes only); no duplicate number
    expect(files.slice(at).map((f) => f.slice(0, 4))).toEqual(['0012', '0013', '0014', '0015', '0016', '0017', '0018']);
    expect(new Set(files.map((f) => f.slice(0, 4))).size).toBe(files.length);
    for (const f of files.slice(0, at)) d.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    seed(d);
    const T = '2026-12-12T06:00:00.000Z';
    const x = (sql: string, ...a: (string | number)[]) => d.raw.prepare(sql).run(...a);
    x(`INSERT INTO devices (id, label, public_key_spki, created_at) VALUES ('d_mig000001', 'merchant phone', 'spki-fictional', ?)`, T);
    x(`INSERT INTO participants (id, telegram_user_id, created_at) VALUES ('p_mig1', '8300001', ?)`, T);
    x(`INSERT INTO enrollments (id, campaign_id, participant_id, price_minor, currency, status, web_key_hash, created_at, pricing_basis) VALUES ('e_mig1', 'mc1', 'p_mig1', 315000, 'ETB', 'pending_payment', 'h1', ?, 'client_ads')`, T);
    x(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, status, created_at) VALUES ('c_mig1', 'e_mig1', 'cbe', 'FT26MIG00001', 315000, 'pending', ?)`, T);
    x(`INSERT INTO incoming_credits (id, source, device_id, event_id, provider, reference_norm, amount_minor, currency, account_ref, synthetic, occurred_at, received_at) VALUES ('k_mig1', 'device', 'd_mig000001', 'ev1', 'cbe', 'FT26MIG00001', 315000, 'ETB', '2065', 1, ?, ?)`, T, T);
    x(`INSERT INTO allocations (id, credit_id, claim_id, enrollment_id, method, actor, reason, created_at) VALUES ('a_mig1', 'k_mig1', 'c_mig1', 'e_mig1', 'manual', 'admin:test', 'fictional', ?)`, T);
    x(`UPDATE incoming_credits SET status = 'allocated' WHERE id = 'k_mig1'`);
    x(`UPDATE payment_claims SET status = 'approved' WHERE id = 'c_mig1'`);
    x(`UPDATE enrollments SET status = 'paid' WHERE id = 'e_mig1'`);
    x(`INSERT INTO sms_candidates (id, device_id, event_id, sender, body, occurred_at, received_at, provider, parse_status, purge_after) VALUES ('sc_mig1', 'd_mig000001', 'ev2', '127', 'fictional body', ?, ?, 'telebirr', 'review', '2026-12-19T06:00:00.000Z')`, T, T);
    x(`INSERT INTO audit_log (at, actor, action, subject) VALUES (?, 'admin:test', 'fictional', 'c_mig1')`, T);
    const snapshot = () => Object.fromEntries(TABLES.map((t) => [t, d.raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
    const before = snapshot();
    for (const f of files.slice(at)) d.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
    const after = snapshot();
    // 0015 only ADDS columns to sms_candidates: every existing value is unchanged and the new columns are empty (NULL, attempts 0).
    const added = ['extraction_status', 'extraction_attempts', 'extraction_next_at', 'extraction_lease', 'extraction_lease_expires_at', 'extraction_error'];
    const sc = after.sms_candidates as Record<string, unknown>[];
    expect(sc.map((r) => added.map((k) => r[k]))).toEqual([[null, 0, null, null, null, null]]);
    for (const r of sc) for (const k of added) delete r[k];
    // 0016 (MC-INTEGRATED-RELEASE-022) only ADDS nullable columns: existing claims and SMS get NULL (route NULL = automatic).
    const added16 = { payment_claims: ['route', 'queued_at', 'reopened_from', 'manual_state', 'assigned_to', 'lease_expires_at', 'updated_at'], sms_candidates: ['reserved_by', 'reserved_for', 'reserved_until'] };
    for (const [t, cols] of Object.entries(added16)) for (const r of after[t] as Record<string, unknown>[]) for (const k of cols) { expect(r[k]).toBeNull(); delete r[k]; }
    expect(after).toEqual(before);
    // 0014 replaced two triggers only: the paid enrollment above is still immutable, with or without any authorization row.
    expect(() => x(`UPDATE enrollments SET price_minor = 1 WHERE id = 'e_mig1'`)).toThrow(/immutable/);
    x(`INSERT INTO settings (key, value) VALUES ('enrollment_reselect:e_mig1', '1')`);
    expect(() => x(`UPDATE enrollments SET price_minor = 1, pricing_basis = 'influencer2' WHERE id = 'e_mig1'`)).toThrow(/immutable/);
    x(`DELETE FROM settings WHERE key = 'enrollment_reselect:e_mig1'`);
    expect(d.raw.prepare(`SELECT count(*) n FROM merchant_transactions`).get()).toEqual({ n: 0 });
    expect(d.raw.prepare(`SELECT count(*) n FROM merchant_account_associations`).get()).toEqual({ n: 0 });
    // The new tables work against the old rows.
    x(`INSERT INTO merchant_account_associations (id, device_id, provider, account_suffix, requested_by, created_at) VALUES ('ma_mig00001', 'd_mig000001', 'telebirr', '8269', 'owner', ?)`, T);
    x(`UPDATE merchant_account_associations SET status = 'verified', evidence_ref = 'merchant app, fictional', evidence_candidate_id = 'sc_mig1', verified_by = 'owner', verified_at = ? WHERE id = 'ma_mig00001'`, T);
    expect(d.raw.prepare(`SELECT status FROM merchant_account_associations`).get()).toEqual({ status: 'verified' });
  });
});

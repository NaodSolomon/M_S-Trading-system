import { beforeEach, describe, expect, it } from 'vitest';
import { createD1, migrate, seed } from '../helpers/d1.ts';

let db: ReturnType<typeof createD1>;
const sql = (q: string) => db.raw.exec(q);

beforeEach(() => {
  db = createD1();
  migrate(db);
  seed(db);
  sql(`INSERT INTO participants (id, telegram_user_id, display_name, created_at) VALUES ('p1', '7000000001', 'A', '2026-12-11T00:00:00Z'), ('p2', '7000000002', 'B', '2026-12-11T00:00:00Z');
       INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, web_key_hash, created_at)
       VALUES ('e1', 'mc1', 'p1', NULL, 330000, 'ETB', 'k1', '2026-12-11T00:00:00Z'),
              ('e2', 'mc1', 'p2', 'aff1', 300000, 'ETB', 'k2', '2026-12-11T00:00:00Z');
       INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, created_at)
       VALUES ('c1', 'e1', 'cbe', 'FT001', 330000, '2026-12-11T00:00:00Z'), ('c2', 'e2', 'cbe', 'FT001', 300000, '2026-12-11T00:00:00Z');
       INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at)
       VALUES ('k1', 'manual_statement', 'cbe', 'FT001', 330000, 'ETB', '2026-12-11T00:00:00Z', '2026-12-11T00:00:00Z');`);
});

const allocate = (id: string, credit: string, claim: string, enrollment: string) =>
  sql(`INSERT INTO allocations VALUES ('${id}', '${credit}', '${claim}', '${enrollment}', 'manual', 'admin:1', 'test', '2026-12-11T00:00:00Z')`);

describe('schema invariants', () => {
  it('migrations apply cleanly twice into separate databases and seed is idempotent', () => {
    const other = createD1();
    migrate(other);
    seed(other);
    seed(other);
    expect(other.raw.prepare('SELECT count(*) n FROM campaigns').get()).toEqual({ n: 1 });
  });

  it('one enrollment per participant per campaign', () => {
    expect(() =>
      sql(`INSERT INTO enrollments (id, campaign_id, participant_id, price_minor, currency, web_key_hash, created_at) VALUES ('e3', 'mc1', 'p1', 330000, 'ETB', 'k3', 'x')`),
    ).toThrow(/UNIQUE/);
  });

  it('price and attribution are immutable once created', () => {
    expect(() => sql(`UPDATE enrollments SET price_minor = 1 WHERE id = 'e1'`)).toThrow(/immutable/);
    expect(() => sql(`UPDATE enrollments SET affiliate_id = 'aff1' WHERE id = 'e1'`)).toThrow(/immutable/);
  });

  it('rejects invalid state transitions', () => {
    expect(() => sql(`UPDATE enrollments SET status = 'refunded' WHERE id = 'e1'`)).toThrow(/invalid enrollment transition/);
    sql(`UPDATE payment_claims SET status = 'rejected' WHERE id = 'c1'`);
    expect(() => sql(`UPDATE payment_claims SET status = 'approved' WHERE id = 'c1'`)).toThrow(/invalid claim transition/);
  });

  it('telegram ids stored losslessly as digit strings', () => {
    sql(`INSERT INTO participants (id, telegram_user_id, display_name, created_at) VALUES ('p9', '9007199254740993', NULL, 'x')`);
    expect(db.raw.prepare(`SELECT telegram_user_id FROM participants WHERE id = 'p9'`).get()).toEqual({ telegram_user_id: '9007199254740993' });
    expect(() => sql(`INSERT INTO participants (id, telegram_user_id, display_name, created_at) VALUES ('p8', '12a', NULL, 'x')`)).toThrow(/CHECK/);
  });

  it('one credit allocates at most once, and only on exact match', () => {
    // c2 is for a 3000 ETB enrollment; the credit is 3300 → guard refuses.
    expect(() => allocate('a0', 'k1', 'c2', 'e2')).toThrow(/allocation preconditions failed/);
    allocate('a1', 'k1', 'c1', 'e1');
    // Same credit again (even if the app layer raced): unique + guard refuse.
    expect(() => allocate('a2', 'k1', 'c1', 'e1')).toThrow();
  });

  it('one open claim per enrollment; resubmission allowed after rejection', () => {
    expect(() =>
      sql(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, created_at) VALUES ('c3', 'e1', 'cbe', 'FT002', 330000, 'x')`),
    ).toThrow(/UNIQUE/);
    sql(`UPDATE payment_claims SET status = 'rejected' WHERE id = 'c1'`);
    sql(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, created_at) VALUES ('c3', 'e1', 'cbe', 'FT002', 330000, 'x')`);
  });

  it('provider reference namespace is unique for credits; audit log is append-only', () => {
    expect(() =>
      sql(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at) VALUES ('k2', 'manual_statement', 'cbe', 'FT001', 330000, 'ETB', 'x', 'x')`),
    ).toThrow(/UNIQUE/);
    sql(`INSERT INTO audit_log (at, actor, action) VALUES ('x', 'a', 'b')`);
    expect(() => sql(`UPDATE audit_log SET actor = 'z'`)).toThrow(/append-only/);
    expect(() => sql(`DELETE FROM audit_log`)).toThrow(/append-only/);
  });

  it('no raw SMS or image columns exist', () => {
    const cols = db.raw.prepare(`SELECT name FROM pragma_table_info('incoming_credits')`).all().map((r) => r.name);
    expect(cols).not.toContain('body');
    expect(cols).not.toContain('raw');
  });
});

// Minimal D1 API over node:sqlite for fast deterministic tests. Real local D1 is exercised separately via
// `wrangler d1 migrations apply --local` and the wrangler-dev smoke script.
// shortcut: implements only the D1 surface this codebase uses (prepare/bind/first/all/run/batch/exec).
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { clock } from '../../apps/worker/src/core.ts';

export const D1_MAX_COMPOUND_TERMS = 5;
type Value = string | number | null | boolean;

class Stmt {
  constructor(
    private db: DatabaseSync,
    private sql: string,
    private values: Value[] = [],
  ) {}
  bind(...values: Value[]) {
    if (values.some((v) => v === undefined)) throw new Error(`D1_TYPE_ERROR: undefined bound in ${this.sql}`);
    return new Stmt(this.db, this.sql, values);
  }
  private args(): SQLInputValue[] {
    return this.values.map((v) => (typeof v === 'boolean' ? Number(v) : v));
  }
  async first<T>(col?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.args()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (col ? row[col] : { ...row }) as T;
  }
  async all<T>() {
    const results = this.db.prepare(this.sql).all(...this.args()).map((r) => ({ ...r })) as T[];
    return { results, success: true, meta: {} };
  }
  async run() {
    return this.runSync();
  }
  runSync() {
    // Like D1, a batched SELECT returns its rows.
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) return { results: this.db.prepare(this.sql).all(...this.args()).map((r) => ({ ...r })), success: true, meta: { changes: 0, last_row_id: 0 } };
    const r = this.db.prepare(this.sql).run(...this.args());
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export function createD1(): D1Database & { raw: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  // "Now" inside the database (unixepoch() without arguments) follows the test clock; unixepoch(text) stays SQLite's own.
  db.function('unixepoch', () => Math.floor(clock.now() / 1000));
  const api = {
    raw: db,
    prepare: (sql: string) => {
      // 034C: Cloudflare D1 refuses a compound SELECT of more than 5 terms (SQLITE_MAX_COMPOUND_SELECT); node:sqlite allows 500.
      if ((sql.match(/\b(UNION|INTERSECT|EXCEPT)\b/gi)?.length ?? 0) + 1 > D1_MAX_COMPOUND_TERMS) throw new Error('D1_ERROR: too many terms in compound SELECT: SQLITE_ERROR');
      return new Stmt(db, sql);
    },
    async batch(stmts: Stmt[]) {
      db.exec('BEGIN');
      try {
        const out = stmts.map((s) => s.runSync());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return api as unknown as D1Database & { raw: DatabaseSync };
}

const root = join(import.meta.dirname, '..', '..');
export const migrationsDir = join(root, 'apps', 'worker', 'migrations');

export function migrate(db: D1Database & { raw: DatabaseSync }) {
  for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) db.raw.exec(readFileSync(join(migrationsDir, f), 'utf8'));
}

export function seed(db: D1Database & { raw: DatabaseSync }) {
  db.raw.exec(readFileSync(join(root, 'apps', 'worker', 'seed', 'local.sql'), 'utf8'));
}

/** The local seed on a pre-0008/0010 schema (tests that start from migration 0001 and migrate forward): without the later price columns. */
export function seedLegacy(db: D1Database & { raw: DatabaseSync }) {
  const sql = readFileSync(join(root, 'apps', 'worker', 'seed', 'local.sql'), 'utf8').replace(', influencer2_price_minor, reference_price_minor', '').replace("315000, 300000, 300000, 330000, 'active'", "315000, 300000, 'active'");
  db.raw.exec(sql);
}

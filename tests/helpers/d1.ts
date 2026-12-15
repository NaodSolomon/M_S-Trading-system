// Minimal D1 API over node:sqlite for fast deterministic tests. Real local D1 is exercised separately via
// `wrangler d1 migrations apply --local` and the wrangler-dev smoke script.
// shortcut: implements only the D1 surface this codebase uses (prepare/bind/first/all/run/batch/exec).
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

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
    const r = this.db.prepare(this.sql).run(...this.args());
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export function createD1(): D1Database & { raw: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const api = {
    raw: db,
    prepare: (sql: string) => new Stmt(db, sql),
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

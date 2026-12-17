// Durable managed-OCR state (007E WO-007E-04/06): usage ledger (daily and monthly request, page and estimated-spend
// limits), extraction cache and administrative switches, in one SQLite file per environment (node:sqlite, no new
// dependency). Survives restarts; safe across concurrent jobs and processes (BEGIN IMMEDIATE + busy timeout).
//
// Money is an APPLICATION ESTIMATE, never a provider billing limit and never exactly-once: an attempt is counted at its
// reserved pages when it starts, corrected to the pages Mistral reports, released only when Mistral refused it before
// processing (4xx, 429). A reservation left by a crashed process stays counted at its full estimate.
// The cache holds permitted fields and check names only: no file bytes, no OCR text, no names, no annotation.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const ENVIRONMENTS = ['local', 'staging', 'production'];
const MICRO = 1_000_000;

/** UTC calendar keys: Mistral bills by calendar month; the day key resets at 00:00 UTC (03:00 Addis). */
export const periodOf = (ms) => {
  const iso = new Date(ms).toISOString();
  return { day: iso.slice(0, 10), month: iso.slice(0, 7) };
};

/**
 * 007F WO-007F-04: the ledger could not be trusted. The processor then runs WITHOUT managed OCR (local reading only)
 * instead of starting a fresh budget: 'state_lost' (the ledger was created here before and is gone), 'state_corrupt'
 * (unreadable or failing its integrity check), 'state_unavailable' (folder or file cannot be opened).
 */
export class ManagedStateError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const files = (dir, environment) => ({ file: join(dir, `managed-ocr-${environment}.sqlite`), marker: join(dir, `managed-ocr-${environment}.initialized`) });

/**
 * Deliberate restart of the ledger after a confirmed loss (managed-admin.mjs reinit): removes the marker so the next
 * start initializes a new, empty ledger. Only when the ledger file itself is gone.
 */
export function acknowledgeStateLoss({ dir, environment }) {
  const { file, marker } = files(dir, environment);
  if (existsSync(file)) throw new Error('the ledger file exists: nothing to acknowledge');
  rmSync(marker, { force: true });
}

export function openState({ dir, environment, now = Date.now }) {
  if (!ENVIRONMENTS.includes(environment)) throw new Error(`MANAGED_OCR_ENVIRONMENT must be one of ${ENVIRONMENTS.join(', ')}`);
  if (!dir) throw new Error('MANAGED_OCR_STATE_DIR is required when managed OCR is enabled');
  const { file, marker } = files(dir, environment);
  const fresh = !existsSync(file);
  // The marker sits beside the ledger: a ledger that is gone while its marker remains was lost, not never created. (If
  // the whole folder or volume is lost, both are gone and this looks like a first start: see the runbook, backups and the
  // provider-side spending limit.)
  if (fresh && existsSync(marker)) throw new ManagedStateError('state_lost', 'the managed-OCR usage ledger was created here before and is missing; managed OCR stays off (restore the ledger from backup, or confirm the loss with managed-admin.mjs reinit)');
  let db;
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    db = new DatabaseSync(file);
  } catch {
    throw new ManagedStateError('state_unavailable', 'the managed-OCR state folder or ledger cannot be opened');
  }
  let check;
  try {
    db.exec('PRAGMA busy_timeout = 5000'); // first: another process writing is a wait, never "corrupt"
    check = Object.values(db.prepare('PRAGMA quick_check').get() ?? {})[0];
  } catch (e) {
    check = e;
  }
  if (check !== 'ok') {
    db.close();
    if (/locked|busy/i.test(String(check?.message ?? ''))) throw new ManagedStateError('state_unavailable', 'the managed-OCR usage ledger stayed locked by another process; managed OCR stays off for this start');
    throw new ManagedStateError('state_corrupt', 'the managed-OCR usage ledger is unreadable or fails its integrity check; managed OCR stays off (restore it from backup)');
  }
  try {
    chmodSync(file, 0o600); // owner only (no effect on Windows)
  } catch {
    /* best effort */
  }
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, env TEXT NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL,
      reserved_pages INTEGER NOT NULL, actual_pages INTEGER, micro_usd INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'unbilled')));
    CREATE INDEX IF NOT EXISTS usage_day ON usage (env, day);
    CREATE INDEX IF NOT EXISTS usage_month ON usage (env, month);
    CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, env TEXT NOT NULL, at INTEGER NOT NULL, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS flags (name TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);`);
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  const totals = (col, key, ledger = environment) =>
    db.prepare(`SELECT count(*) AS requests, coalesce(sum(CASE WHEN status != 'unbilled' THEN coalesce(actual_pages, reserved_pages) ELSE 0 END), 0) AS pages, coalesce(sum(micro_usd), 0) AS micro FROM usage WHERE env = ? AND ${col} = ?`).get(ledger, key);

  if (!existsSync(marker)) writeFileSync(marker, JSON.stringify({ environment, created: new Date(now()).toISOString() }) + '\n', { mode: 0o600 });

  return {
    file,
    environment,
    /** 'first' when this start created the ledger (logged), 'existing' otherwise. */
    initialized: fresh ? 'first' : 'existing',
    /**
     * @param limits {{ day: {requests, pages, usd}, month: {requests, pages, usd} }}
     * reserve(pages) -> { id } | { refused: 'daily_requests' | 'daily_pages' | ... }
     * scope (MC-LIVE-CORRECTIONS-021): a separately counted ledger in the same file, e.g. 'sms' for merchant SMS text extraction
     * (one unit per request); document OCR keeps the unscoped ledger and its pages.
     */
    budget({ limits, pricePer1000Pages, scope = null, mode = 'capped' }) {
      // 028: 'unlimited' skips the limit checks only; every request is still reserved, settled and counted below.
      if (mode !== 'capped' && mode !== 'unlimited') throw new Error(`unknown budget mode ${mode}`);
      if (mode === 'capped' && !limits) throw new Error('capped budget needs limits');
      const unlimited = mode === 'unlimited';
      const ledger = scope ? `${environment}:${scope}` : environment;
      const microPerPage = Math.round((pricePer1000Pages / 1000) * MICRO);
      const check = (t, lim, scope, pages) =>
        t.requests + 1 > lim.requests ? `${scope}_requests` : t.pages + pages > lim.pages ? `${scope}_pages` : t.micro + pages * microPerPage > Math.round(lim.usd * MICRO) ? `${scope}_spend` : null;
      return {
        reserve(pages) {
          const p = periodOf(now());
          return tx(() => {
            const refused = unlimited ? null : check(totals('day', p.day, ledger), limits.day, 'daily', pages) ?? check(totals('month', p.month, ledger), limits.month, 'monthly', pages);
            if (refused) return { refused };
            const r = db.prepare('INSERT INTO usage (env, at, day, month, reserved_pages, micro_usd, status) VALUES (?, ?, ?, ?, ?, ?, ?)').run(ledger, now(), p.day, p.month, pages, pages * microPerPage, 'reserved');
            return { id: Number(r.lastInsertRowid) };
          });
        },
        /** Mistral answered: replace the estimate with the pages it reports (unknown -> keep the estimate). */
        settle(id, actualPages) {
          if (!Number.isInteger(actualPages) || actualPages < 0) return void db.prepare(`UPDATE usage SET status = 'settled' WHERE id = ? AND status = 'reserved'`).run(id);
          db.prepare(`UPDATE usage SET status = 'settled', actual_pages = ?, micro_usd = ? WHERE id = ? AND status = 'reserved'`).run(actualPages, actualPages * microPerPage, id);
        },
        /** Refused before processing (4xx, 429): counts as a request, not as pages or spend. */
        release(id) {
          db.prepare(`UPDATE usage SET status = 'unbilled', actual_pages = 0, micro_usd = 0 WHERE id = ? AND status = 'reserved'`).run(id);
        },
        snapshot() {
          const p = periodOf(now());
          const fmt = (t, lim) => ({ requests: t.requests, pages: t.pages, estimatedUsd: t.micro / MICRO, limits: lim });
          const open = db.prepare(`SELECT count(*) AS n FROM usage WHERE env = ? AND status = 'reserved' AND at < ?`).get(ledger, now() - 10 * 60_000).n;
          return { ...(scope ? { scope } : {}), mode, day: { period: p.day, ...fmt(totals('day', p.day, ledger), limits?.day ?? null) }, month: { period: p.month, ...fmt(totals('month', p.month, ledger), limits?.month ?? null) }, staleReservations: open, pricePer1000Pages };
        },
      };
    },
    cache({ ttlMs }) {
      const stats = { hits: 0, misses: 0, stores: 0 };
      return {
        stats: () => ({ ...stats, entries: db.prepare('SELECT count(*) AS n FROM cache WHERE env = ?').get(environment).n, ttlHours: ttlMs / 3_600_000 }),
        get(key) {
          if (ttlMs <= 0) return undefined;
          const row = db.prepare('SELECT at, value FROM cache WHERE key = ? AND env = ?').get(key, environment);
          if (!row || now() - row.at > ttlMs) {
            if (row) db.prepare('DELETE FROM cache WHERE key = ?').run(key);
            stats.misses++;
            return undefined;
          }
          stats.hits++;
          return JSON.parse(row.value);
        },
        set(key, value) {
          if (ttlMs <= 0) return;
          db.prepare('INSERT INTO cache (key, env, at, value) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET at = excluded.at, value = excluded.value').run(key, environment, now(), JSON.stringify(value));
          stats.stores++;
        },
        purge: () => Number(db.prepare('DELETE FROM cache WHERE env = ?').run(environment).changes),
        prune: () => Number(db.prepare('DELETE FROM cache WHERE env = ? AND at < ?').run(environment, now() - ttlMs).changes),
      };
    },
    flag: (name) => db.prepare('SELECT value FROM flags WHERE name = ?').get(name)?.value ?? null,
    setFlag(name, value) {
      if (value === null) db.prepare('DELETE FROM flags WHERE name = ?').run(name);
      else db.prepare('INSERT INTO flags (name, value, at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, at = excluded.at').run(name, String(value), now());
    },
    /** Usage rows older than `days` (kept 400 days by default: a year of monthly reconciliation plus a margin). */
    pruneUsage: (days = 400) => Number(db.prepare('DELETE FROM usage WHERE (env = ? OR env LIKE ?) AND at < ?').run(environment, `${environment}:%`, now() - days * 86_400_000).changes),
    close: () => db.close(),
  };
}

/**
 * Run-scoped in-memory budget with the same interface (benchmark): limits for this run only, never the processor's
 * ledger. 007F: it also tells measured from estimated usage. A request is `accepted` when Mistral answered with JSON
 * (pages measured from usage_info.pages_processed, or estimated when it reports none), `rejected` when Mistral refused it
 * before processing (4xx/429, not billed), `unresolved` when the outcome is unknown (timeout, dropped connection,
 * unreadable reply): counted at its reserved estimate, because it may have been billed. Guard refusals send nothing.
 */
export function memoryBudget({ maxRequests, maxSpendUsd, pricePer1000Pages }) {
  const s = { requests: 0, accepted: 0, rejected: 0, refused: 0, measured: 0, estimatedSettled: 0, micro: 0 };
  const per = Math.round((pricePer1000Pages / 1000) * MICRO);
  const open = new Map();
  let seq = 0;
  return {
    reserve(pages) {
      const refused = s.requests + 1 > maxRequests ? 'run_requests' : s.micro + pages * per > Math.round(maxSpendUsd * MICRO) ? 'run_spend' : null;
      if (refused) {
        s.refused++;
        return { refused };
      }
      s.requests++;
      s.micro += pages * per;
      open.set(++seq, pages);
      return { id: seq };
    },
    settle(id, actual) {
      const pages = open.get(id);
      if (pages === undefined) return;
      open.delete(id);
      s.accepted++;
      if (Number.isInteger(actual) && actual >= 0) {
        s.measured += actual;
        s.micro += (actual - pages) * per;
      } else s.estimatedSettled += pages;
    },
    release(id) {
      const pages = open.get(id);
      if (pages === undefined) return;
      open.delete(id);
      s.rejected++;
      s.micro -= pages * per;
    },
    snapshot() {
      const unresolvedPages = [...open.values()].reduce((a, b) => a + b, 0);
      const estimated = s.estimatedSettled + unresolvedPages;
      return {
        run: {
          requests: s.requests,
          accepted: s.accepted,
          rejected: s.rejected,
          unresolved: open.size,
          refusedByGuard: s.refused,
          pages: { measured: s.measured, estimated, total: s.measured + estimated },
          estimatedUsd: s.micro / MICRO,
          limits: { requests: maxRequests, usd: maxSpendUsd },
        },
        pricePer1000Pages,
      };
    },
  };
}

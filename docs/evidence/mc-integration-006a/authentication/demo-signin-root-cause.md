# Demo dashboard sign-in error: root cause (WO-099)

Date: 2026-12-14. Reproduced on a **copy** of the demo database (`apps/worker/.wrangler/state-demo2` copied to
`state-repro-006a`), served by a temporary Worker on port 8797 started exactly like `npm run dev:demo`. The owner's
demo Worker on 8789 was not stopped or restarted.

## Owner's symptom
Sign-in link opens a page with a "Sign in" button; pressing it returns `{"error":"internal_error"}`. The normal
dashboard (8787) works.

## Evidence
Applied migrations per local database (`SELECT name FROM d1_migrations`):

| Database | Used by | Migrations applied |
|---|---|---|
| `.wrangler/state` | `npm run dev` (8787) | 0001–0005 |
| `.wrangler/state-demo2` | `npm run dev:demo` (8789) | 0001–0003 only |
| `.wrangler/state-live` | `npm run dev:live` (8788) | 0001–0003 only |

Reproduction (code value redacted):

```
GET  /dashboard/login?code=<code>   -> 200 (page with Sign in button)
POST /dashboard/login                -> 500 {"error":"internal_error"}
Worker log: unhandled D1_ERROR: no such table: rate_events: SQLITE_ERROR
```

After `wrangler d1 migrations apply DB --local --persist-to .wrangler/state-repro-006a` (0004, 0005):

```
POST /dashboard/login (new code)     -> 303 -> /dashboard
POST /dashboard/login (same code)    -> 401 (single use still enforced)
```

## Root cause
The per-visitor failed-sign-in limit added in MC-OVERNIGHT-002 (SEC-03) reads the `rate_events` table created by
migration 0005. The demo database was never migrated past 0003, because the 0004/0005 instructions only named the
normal database (`npm run db:migrate:local`). The query threw, and the Worker's generic error handler answered with
the API-style JSON error. Nothing in the sign-in code itself was wrong, and authentication was not weakened to fix it.

## Fix
1. Demo database backed up, then migrated 0004–0005 (see `demo-database.md`).
2. `npm run dashboard:login` and the new `npm run dashboard:login:demo` refuse to issue a link when the target
   database has unapplied migrations, and print the exact migrate command.
3. The sign-in page shows a branded "temporary service error" page (HTTP 503) instead of raw JSON if the database
   fails during sign-in; the API error contract for `/dashboard/api/*` is unchanged.
4. Regression tests: `tests/e2e/dashboard-auth.test.ts`.

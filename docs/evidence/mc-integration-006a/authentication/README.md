# Dashboard sign-in (WO-099..102)

- `demo-signin-root-cause.md`: why the demo Worker returned `{"error":"internal_error"}` (missing migrations 0004/0005 → no `rate_events` table) and the fix.
- `demo-database.md`: backups, migrations applied, row counts before/after, isolation of the databases.
- `login-script-checks.txt`: `npm run dashboard:login:demo` error paths, run against an isolated Worker.
- `signin-*.png`: the branded sign-in pages on the isolated demo copy (port 8798). States: ready, invalid link, already used (HTTP 401), sign-in required. Desktop 1366 px and mobile 390 px. Expired, access-denied, too-many-attempts and temporary-error states are covered by `tests/e2e/dashboard-auth.test.ts`.

# Dashboard roles on the real runtime (007C WO-223)

`wrangler dev` (workerd + local D1) on 127.0.0.1:8799, fresh database `state-007c-smoke` with migrations 0001–0009,
the example (fake) variables plus `SUPPORT_TICKETS_ENABLED=true` and `DASHBOARD_ROLES=9000101:support,9000102:finance`.
Sign-in: `scripts/dashboard-login.mjs` issues a single-use code; a POST to `/dashboard/login` sets the session cookie.
Codes and cookies are not recorded here. Synthetic ids only.

| User | Sign-in | `/dashboard/api/me` | `/dashboard/api/analytics` | `/dashboard/api/support/tickets` |
|---|---|---|---|---|
| example admin (owner by default) | ok | `{"role":"owner","analytics":true,"support":true}` | 200 | 200 |
| 9000101 (support) | ok | `{"role":"support","analytics":false,"support":true}` | **403** | 200 |
| 9000102 (finance) | ok | `{"role":"finance","analytics":true,"support":false}` | 200 | **403** |
| 9000999 (no role) | refused (no code issued) | 401 | 401 | 401 |

Same rules as `tests/e2e/support.test.ts` "roles and access (WO-223)", here on workerd instead of the test D1 shim.

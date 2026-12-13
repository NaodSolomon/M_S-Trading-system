# Demo and live-test databases (WO-100)

Date: 2026-12-14.

- `npm run dev:demo` serves port 8789 from `apps/worker/.wrangler/state-demo2` (confirmed in `apps/worker/package.json`).
  `npm run dev:live` serves 8788 from `.wrangler/state-live`. `npm run dev` serves 8787 from `.wrangler/state`.
- Backups taken before migrating (git-ignored, kept outside the session scratchpad):
  `apps/worker/.wrangler/backups/state-demo2-20261214-pre0004`, `apps/worker/.wrangler/backups/state-live-20261214-pre0004`.
- Migrations 0004 and 0005 applied to both (additive: new columns, tables and indexes only).

| Database | participants | enrollments | claims | credits | allocations | reports | entitlements | audit |
|---|---|---|---|---|---|---|---|---|
| state-demo2 before | 127 | 83 | 76 | 56 | 54 | 7 | 53 | 4 |
| state-demo2 after | 127 | 83 | 76 | 56 | 54 | 7 | 53 | 4 |
| state-live before | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 3 |
| state-live after | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 3 |

- Synthetic dashboard administrator `9000001` is `ADMIN_TELEGRAM_IDS` in `apps/worker/.dev.vars.example`, which
  `dev:demo` loads.
- Check on the owner's running demo Worker (not restarted): new sign-in code → `POST /dashboard/login` 303 →
  `/dashboard` 200 → `/dashboard/api/analytics` returns data.
- The four databases stay separate: each script passes its own `--persist-to`; the login scripts take the same path.

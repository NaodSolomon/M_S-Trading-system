# Customer enrollment website: RETIRED (WO-098, 2026-12-14)

The owner rejected the customer enrollment website. It was removed from the Worker in MC-INTEGRATION-006A:

- No environment can turn it on: the `ENROLLMENT_WEBSITE_ENABLED` and `WEBSITE_DEMO` settings no longer exist, and
  `npm run dev:demo` no longer passes a website flag.
- Removed: the page, `/api/config`, `/api/enroll`, `/api/claims`, `/api/enrollment`, `/api/demo/login`, `/api/logout`,
  `/api/receipt-hints`, the browser receipt reader (`/receipt.js`, `/dist/*`) and the static-asset setting that served it.
- `/` now redirects to `/dashboard`, which asks for sign-in. The logo and favicon are still served for the dashboard.
- Kept: Telegram enrollment, the shared enrollment and claim service (`apps/worker/src/enrollment/service.ts`), native
  receipt processing, the dashboard and its API. The old code stays in Git history (last version: commit `215b72b`).

To demonstrate the product, use the Telegram bot (mock or live test) and the dashboard:
`npm run dev:demo`, then `npm run dashboard:login:demo`. See `docs/runbooks/client-dashboard.md`.

The separate M_S Trading marketing website is a different project and is not in this repository.

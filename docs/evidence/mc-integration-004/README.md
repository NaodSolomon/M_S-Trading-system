# MC-INTEGRATION-004 evidence (synthetic only)

Everything here was produced on 2026-12-12 from **synthetic** data on local instances. Nothing comes from a real customer, bank, wallet, phone or Telegram chat. The dashboard logo in the screenshots is the watermarked development asset (MC-BRAND-001), shown for private local review only.

| File | What it shows | How it was produced |
|---|---|---|
| `dashboard-login-form.png` | Sign-in page: the code is only used when the button is pressed | headless Edge against the demo Worker (8789) |
| `dashboard-desktop-{overview,marketing,funnel,financial,operations,reports}.png` | The six dashboard pages at 1366 px | same, after `npm run demo:data` |
| `dashboard-mobile-{overview,marketing,funnel,financial,operations}.png` | The same pages at 390 px (no horizontal overflow measured on any page) | same |
| `sample-daily-email.html`, `sample-daily-email-mobile.png` | Influencer 1 daily email for 2026-12-11 from the synthetic dataset (HTML part; the plain-text part is generated alongside) | dashboard report preview |
| `sample-export.csv` | Aggregate CSV export: no names, IDs or references | `/dashboard/api/export.csv?range=campaign` |
| `analytics-check.json` | 9 ranges and filters × 20 values: expected (independent calculation) vs API, 0 mismatches | `node scripts/demo-data.mjs --out …` |
| `receipts/` (local only, git-ignored) | Synthetic receipt images used for OCR testing | not committed: they imitate a real bank layout (MC-PRIV-001) |

## Synthetic dataset (demo instance)

127 users (124 in the campaign, 3 legacy), 83 enrollments, 76 claims, 54 verified payments, a refund, an access revocation without refund, an unmatched credit, an unresolved CBE receipt-link credit, and two users exactly at and 1 ms before an Addis midnight.

| Check | Result |
|---|---|
| Campaign totals | revenue 167,700.00 ETB (CBE 81,000 / 26; telebirr 86,700 / 28), discounts 10,500 ETB (35 discounted, 19 regular), pending 12 claims / 38,100 ETB, refunds 3,000 ETB, net 164,700 ETB |
| Values that differ from the independent calculation | 0 of 181 |
| Scheduler | run twice: 7 daily snapshots (7-day catch-up), each delivered once, status `simulated` |

## Database migration evidence

**Upgrade of the owner's existing local database** (`apps/worker/.wrangler/state`, used by 8787):
1. A full backup was taken to the session scratchpad.
2. The upgrade was rehearsed on a copy.
3. Migration 0002 was then applied.

| Table | Before | After (rehearsal and real) |
|---|---|---|
| participants | 17 | 17 (all labelled `legacy`, no source inferred) |
| enrollments | 17 | 17 |
| incoming_credits | 49 | 49 |
| allocations | 10 | 10 |
| devices | 7 | 7 |
| audit_log | 98 | 98 |

The 8787 health check returned 200 afterwards. Three later synthetic emulator regression payments brought the local credits to 52.

**Fresh database:** `npm run db:migrate:demo` applied 0001 and 0002 to an empty database (`.wrangler/state-demo`). The updated smoke test then passed 24/24 on a fresh isolated Worker.

## Security verification (automated unless stated)

| Area | Result | Where |
|---|---|---|
| Unrelated, outgoing, OTP and balance SMS rejected; balance never stored | PASS | Kotlin `SmsParserTest`, `DevelopmentTemplatesTest` (25 synthetic fixtures); emulator: 3 unauthorized senders dropped |
| Raw SMS not stored | PASS | smoke "no raw SMS stored"; device events carry parsed fields only |
| Receipts never leave the browser; no third-party OCR; no auto-approval | PASS | `receipt.js` same-origin only (headless Edge request log); claims always go to review unless an independent credit matches |
| Exact integer money; immutable price, pricing basis and first touch | PASS | unit, e2e, schema tests; DB triggers |
| Duplicate payment, claim replay, unique allocation, concurrent approvals | PASS | e2e; smoke on real D1 |
| Unresolved CBE reference cannot be claimed or auto-matched; spoofed placeholder rejected | PASS | `unresolved-credit.test.ts` |
| Unauthorized Telegram accounts, forwarded, group and bot-sent commands, callback tampering and replay | PASS | `telegram-bot.test.ts`, `attribution.test.ts` |
| Dashboard: 401 without a session (page, API, CSV); single-use code; viewer removal ends access; no PII in CSV or email | PASS | `dashboard-reports.test.ts`; headless check on the demo Worker |
| Secrets: tracked files scanned; `.dev.vars` and `.dev.vars.live` git-ignored and untracked; no token printed | PASS | `npm run secrets:check` (187 files); `telegram-check --config` |
| Mock vs live isolation; synthetic vs genuine | PASS | separate ports and databases (8787, 8788, 8789); production config refuses synthetic events |
| Evidence exclusion | PASS | `private-evidence/` and `docs/evidence/mc-integration-004/receipts/` git-ignored; `private-evidence/` is empty |

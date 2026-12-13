# Controlled real email: acceptance record (WO-106/107)

One real email, owner-authorized in MC-INTEGRATION-006A. Synthetic data only. Sent 2026-12-14 01:48 EAT
(2026-12-13 22:48:11 UTC).

| # | Stage | Result | Evidence |
|---|---|---|---|
| 1 | Synthetic report generated | DONE: report `r_nc6htts43wks`, Addis day 2026-12-13, Influencer 1 affiliate link only | `report-snapshot.json` |
| 2 | Metrics independently verified | DONE: 15/15 report values (and 267/267 analytics values) match `scripts/demo-data.mjs`'s own calculation | `synthetic-campaign-check.json` |
| 3 | HTML email rendered | DONE: approved layout plus a SYNTHETIC banner and the `[TEST]` subject | `test-email.html`, `test-email-desktop.png`, `test-email-mobile.png` |
| 4 | Plain-text email rendered | DONE | `test-email.txt` |
| 5 | Resend API request submitted | DONE: once, idempotency key `email-acceptance:r_nc6htts43wks:1` | `send-result.json` |
| 6 | Provider accepted the request | DONE: HTTP 200 with message id `01a27197-9c4b-7c78-bef0-77d2fc0a5e19` (0.8 s) | `send-result.json` |
| 7 | Provider reported delivery | **NOT AVAILABLE BY API**: the key is sending-only (`restricted_api_key`, HTTP 401 on `GET /emails/:id`). Check the message in the Resend dashboard → Emails | `provider-status.json` |
| 8 | Owner confirmed Gmail receipt | **PENDING (owner)** | — |
| 9 | Owner approved the real email's appearance | **PENDING (owner)** | — |

- Recipient: the single owner-authorized address (masked here: `naod.s…@gmail.com`). Fixed in the script; no other
  address can be used.
- Sender: `M_S Trading test <onboarding@resend.dev>` (Resend's shared test sender; no domain or DNS change).
- Subject: `[TEST] M_S Trading — Daily Influencer Performance Report`.
- Expected values (Addis day 2026-12-13, affiliate link): new users 3, registrations started 3, completed 2, verified
  paying 1, pending 2, admitted 1, verified revenue 3,000.00 ETB, registration rate 66.7 %, payment rate 33.3 %; to date
  41 users, 17 verified enrollments, 51,000.00 ETB, conversion 41.5 %. Nothing about Influencer 2, M_S Trading ads or
  client-wide revenue; no names, Telegram IDs or references.
- Idempotency and single send: a marker file (`apps/worker/.wrangler/email-live-test.json`, git-ignored) was written
  before the request; a second `--send` was refused ("Only one is authorized; not sending again"). No retry happened.
- Known cosmetic flaw in the sent email: the campaign line reads "Trading Masterclass (SYNTHETIC) (SYNTHETIC TEST
  DATA)" because the demo campaign name already carries the label. The script now adds the label only once; the email
  was not resent.
- Final configuration: no environment sends real email automatically. `.dev.vars` and `.dev.vars.live` leave
  `EMAIL_MODE` unset (disabled); `.dev.vars.example` uses `mock`; the production template has `EMAIL_MODE=disabled`,
  `EMAIL_LIVE_ENABLED=false`. `.dev.vars.email-test` holds only the key and is loaded by no npm script.
- What to check in Gmail (stages 8–9): inbox and spam folder, sender shown as "M_S Trading test", banner at the top,
  figures above, desktop and phone views.

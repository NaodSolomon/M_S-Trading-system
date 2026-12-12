# Evidence: MC-INTEGRATION-005A (2026-12-12)

All data is SYNTHETIC: invented ids, names, references and amounts. Telegram and email used mock transports. No real payment, customer, chat or credential appears here.

| File | What it shows |
|---|---|
| `telegram-transcripts.md` | Mock Telegram transcripts: Flow A (Influencer 1 link, 3,000 ETB), Flow B Influencer 2 (3,000 ETB) and M_S Trading (3,300 ETB), verification → invite → admission, and edge cases (invalid code, unanswered `/register`, manipulated callback, another user's button, replayed button, photo refused, `/cancel`, `/help`). `getFile` calls: 0 |
| `analytics-check.json` | Independent analytics check on real local D1 (`state-demo2`): 267/267 values match |
| `dashboard-{desktop,mobile}-{overview,marketing,financial}.png` | Corrected dashboard: three active sources, "Not yet attributed" note, revenue by source |
| `sample-daily-email.html`, `sample-daily-email-{mobile,desktop}.png` | Revised Influencer 1 email (affiliate link only). Compare with `../mc-integration-004/sample-daily-email-mobile.png` (approved design) |
| `website/{desktop,mobile}-NN-*.png`, `website/stages.txt` | Optional website: 20 stages × 2 viewports. `00-before-initial` is the page at 39358a5 (no button); `01`–`19` the new page: initial, question, fees, validation, screenshot/PDF recognition, wrong amount, pending, rejected → resubmit, manual entry, verified, switch account, affiliate link, Influencer 2, invalid link, no sign-in configured, closed. `stages.txt` records what each screenshot asserted |
| `smoke-fresh-db.txt` | `scripts/smoke-local.mjs` on a fresh database: 28/28 |
| `smoke-upgraded-copy-without-test-scheduled.txt` | Copy of the owner's 8787 database (migration 0003 applied), Worker started like the owner's (no `--test-scheduled`): 26/28, reproducing MC-REPORT-001 |
| `smoke-upgraded-copy-with-test-scheduled-run{1,2}.txt` | Same copy with the new `npm run dev` flags: 28/28 twice |
| `demo-receipts/` (**not committed**, git-ignored) | Synthetic receipt images and PDF at the real fees, used for the website demo (MC-PRIV-001) |

How the screenshots were made: headless Microsoft Edge (playwright-core) against an isolated `wrangler dev` on 127.0.0.1:8791 with its own scratch database and the fake example configuration. The owner's Workers on 8787 and 8789 were not used for the captures.

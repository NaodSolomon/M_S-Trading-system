# MC-LIVE-TESTING-018: no receipt-count limit, demonstration reset for every customer

Date: 2026-12-16. Branch `fix/mc-live-testing-018`, baseline `69d0c37` (MC-FINAL-INTEGRATION-017). Code commit `fb10807`.

## 1. Executive summary

| Work order | Outcome |
| --- | --- |
| WO-01 No receipt-count limit | **Done.** The 10-a-day limit and its "Too many receipts" message are removed; nothing replaces them |
| WO-02 Demo reset for every customer | **Done, with one limit.** `/start` restarts at the language picker for everyone, no allowlist. An already-enrolled customer replays the conversation but keeps their enrollment (section 6) |
| WO-03 Setting off = normal behaviour | **Done.** Controlled only by `DEMO_RESET_ON_START`; missing or malformed = off |
| WO-04 Nothing else regressed | `npm run verify`: **935 passed, 2 known skips, 0 failed**; no processor, Android or CBE/Telebirr code changed |
| WO-06 Deployment | Worker only, no migration. Commands in section 12 |

**One decision the founder should know about.** An enrollment cannot be recreated: the database allows one per customer, and its price and attribution are locked by database triggers. So for a customer who has **already** registered, "restart registration" means a replay: welcome, video, the discount for the category already recorded, Complete Registration, then their existing enrollment. They cannot be asked the Bertemios / M_S Trading question again, and they cannot pick a different category. A fresh Telegram account is still needed to test a different category.

## 2. The previous receipt-upload limit

- **Where:** `queueReceipt` in `apps/worker/src/receipts/index.ts`.
- **What it did:** counted the customer's `receipt_queued` audit rows in the last 24 hours. At 10 it returned `rate_limited`, and `customer.ts` showed message `too_many_receipts` (EN-50): "Too many receipts were sent. Please enter the transaction reference manually."
- **Why it bit:** every attempt counted, including failed and repeated ones, so a customer retrying a CBE PDF reached 10 quickly.

## 3. Exactly what was removed

- The count query and the `RECEIPT_LIMITS.perUserPerDay` constant.
- The `rate_limited` result and its branch in `customer.ts`.
- The now-unused message `too_many_receipts` (EN-50): removed from `messages.ts` and from both generated catalogues, so the catalogue went from 69 to 68 messages.
- The matching query-plan line in the campaign-scale test.
- The `receipt_queued` audit rows are **still written**: they are history, and no code reads them for a limit.
- Docs that described the limit now say there is none.

It applies to every customer, CBE and Telebirr, screenshots and PDFs, after failed or repeated attempts, in demo and commercial mode. No higher number, cooldown or daily quota replaces it.

## 4. Safeguards that remain

| Safeguard | Where |
| --- | --- |
| One active receipt job per customer (a second file while one is being read gets "still reading") | `queueReceipt` (unchanged) |
| The same file is read once per enrollment; a repeat reuses the earlier result | `queueReceipt` (unchanged) |
| File type, 10 MB size and 10,000 px side limits | `RECEIPT_LIMITS`, `attachmentOf` (unchanged) |
| The 60-second verification deadline; processor limits; Mistral spend limits and the local fallback | Worker and processor (unchanged) |
| Merchant evidence, exact reference, exact principal, receiving account, one credit per reference, one allocation per credit | Payment code (unchanged) |
| 5 manual-reference attempts per 24 hours (D-115) | Claim code (unchanged; **not** a receipt limit) |

The D-115 limit still applies to a customer's payment attempts, and a receipt that yields a reference becomes such an attempt. A customer who keeps uploading receipts that do **not** produce a usable reference is never blocked. One who reaches 5 attempts that each produced a reference is, as before. You said not to touch that restriction, so I did not.

## 5. Global demo reset: behaviour

Applies only when `DEMO_RESET_ON_START` is exactly `true` and `ENVIRONMENT` is not `production`. It needs no allowlist, administrator role or special account.

| Customer when they send `/start` | What happens |
| --- | --- |
| New, or registered nothing yet | Language, recorded source, link attribution, open questionnaire, unfinished steps and support-message state are cleared (as before). The language picker follows |
| Enrolled, **unpaid** | Language, open prompts and unfinished payment steps are cleared. Language picker, welcome, **Register Now** (video, then the discount for the category already recorded), **Complete Registration** then shows the existing pending-payment menu. No new enrollment, same price |
| Enrolled, **paid** | Same replay. Complete Registration then shows their existing access, as a repeated press always did. Nothing new is issued |
| Claim waiting for verification, or a receipt being read | **Nothing is reset.** `/start` shows the verification status. The result is decided normally |

Repeated `/start` is safe in every row. A customer whose last attempt ended gets the replay like any other enrolled customer.

## 6. Paid customers and financial records

Reset never touches: merchant SMS and transactions, credits, allocations, enrollments, entitlements, commissions, invitations, claims, reference uniqueness, revenue, influencer attribution or the audit log (it only adds a `demo_reset` row). For an enrolled customer it changes only their language, open prompts and unfinished steps, plus a settings flag saying "replay in progress".

Tests prove, for a paid Kmoney customer who pressed `/start` three times and replayed the registration each time:
- credits, allocations, entitlements, commissions, paid enrollments, outbox rows, claims, audit rows (other than `demo_reset`) and influencer emails are identical before and after;
- the invitation link is the same;
- a second customer typing the same paid reference is rejected.

## 7. Active payment processing

If a claim is `pending` or `review`, or a receipt job is `queued` or `processing`, `/start` does not reset anything. A test shows the claim stays pending, the language stays, and when the merchant SMS arrives later the claim is approved and allocated normally. That test fails if the protection is removed.

## 8. Required configuration

Only `DEMO_RESET_ON_START` in `apps/worker/wrangler.staging.jsonc`: `"true"` during acceptance, `"false"` afterwards. The Worker already ignores it in production and requires exactly `"true"`.

## 9. Files changed

`git diff --stat 69d0c37 fb10807`: 13 files.
- Worker: `apps/worker/src/receipts/index.ts`, `apps/worker/src/telegram/customer.ts`, `apps/worker/src/telegram/messages.ts`.
- Generated catalogues: `docs/localization/telegram-message-catalog-en.md`, `docs/localization/telegram-message-catalog-am.md`.
- Tests: `tests/e2e/demo-reset.test.ts`, `tests/e2e/telegram-native.test.ts`, `tests/e2e/payment-audit-013.test.ts`, `tests/e2e/campaign-scale.test.ts`.
- Docs: `docs/decisions/REGISTER.md` (D-118), `docs/registers/ISSUES.md` (MC-018-1, MC-018-2), `docs/architecture/native-telegram-receipt-processing.md`, `docs/runbooks/receipt-processor-local-testing.md`, this report.

## 10. Regression results

`npm run verify`, exit 0: secrets check OK (786 files), 68 messages and 26 buttons checked, lint, typecheck, **935 passed, 2 skipped (known opt-in), 0 failed**, build OK (Worker dry run: 1275.25 KiB, gzip 275.61 KiB).

| Required check | Test |
| --- | --- |
| More receipts than the old limit (here 13 in a row, all unsuccessful) | `telegram-native`: "duplicates: … no daily limit (018)" |
| Failed attempts do not block; CBE and Telebirr, screenshots and PDFs | Same test; the six payment journeys in `payment-audit-013` (unchanged, passing) |
| One active job per customer; same file reuses its result | Same test (still-reading, one job, earlier result) |
| Invalid files refused; no duplicate allocation | Existing receipt and payment tests (unchanged, passing) |
| New customer; unpaid customer; no allowlist or admin; another customer unaffected | `demo-reset`: "unpaid, enrolled customer restarts…", "no allowlist or role…" |
| Previously rejected customer restarts | Same replay path (enrolled, no waiting claim) |
| Paid customer replays; reference cannot be reused; nothing duplicated; no extra influencer email | `payment-audit-013`: "a paid customer replays…" |
| Active processing not orphaned | `payment-audit-013`: "a customer whose payment is being verified is not reset…" |
| Setting off restores normal recovery; `TRUE`, `1`, empty, `yes` do not activate it | `demo-reset`: "switching the setting off…" and the configuration test |
| Production ignores the setting | `demo-reset` and `commercial-runtime` (unchanged) |

Not re-run for this change but unchanged and still in the passing suite: the CBE JSON and gzip tests, Kmoney-only reports, Telebirr automatic verification, localization, prices and commissions.

## 11. Database migrations

None. The replay flag is a row in the existing `settings` table.

## 12. Deployment commands (owner's PC, PowerShell)

Staging is already at `69d0c37`, so this release fast-forwards. Nothing else is redeployed: no processor, Docker image, Android build, webhook, secret or migration.

```powershell
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Cfg  = "$Stg\apps\worker\wrangler.staging.jsonc"
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null

# 1. Verify the commit
git -C $Repo log --oneline -2                      # fb10807 (or the report commit after it), then 69d0c37
git -C $Repo status --short                        # nothing

# 2. Fast-forward the staging worktree (the git-ignored config is not touched by the merge)
git -C $Stg status --short                         # nothing
git -C $Stg log --oneline -1                       # 69d0c37
git -C $Stg merge --ff-only fix/mc-live-testing-018
git -C $Stg diff --name-only 69d0c37 HEAD -- apps/worker/migrations   # must print nothing

# 3. Change ONLY DEMO_RESET_ON_START (backup first; UTF-8 without BOM)
Copy-Item $Cfg "$env:USERPROFILE\ms-backups\wrangler.staging.before-018.jsonc"
$old = [System.IO.File]::ReadAllText($Cfg)
$new = [regex]::Replace($old, '"DEMO_RESET_ON_START"\s*:\s*"false"', '"DEMO_RESET_ON_START": "true"')
if ($new -eq $old) { throw "DEMO_RESET_ON_START was not 'false' in the file; stop and check" }
[System.IO.File]::WriteAllText($Cfg, $new, (New-Object System.Text.UTF8Encoding $false))

# 4. Verify nothing else changed: exactly one line differs
Compare-Object (Get-Content "$env:USERPROFILE\ms-backups\wrangler.staging.before-018.jsonc") (Get-Content $Cfg)
#   expect exactly two rows: the old "false" line (<=) and the new "true" line (=>)

# 5. Record the current deployed version (for rollback), 6. back up D1
cd "$Stg\apps\worker"
npx wrangler deployments list --config wrangler.staging.jsonc       # note the newest Version ID
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-018-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"

# 7. Dry run, 8. deploy
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

Then, from any Telegram account (admin or not): `/start` shows the language picker. A customer who uploads several receipts in a row, one finished before the next, is never shown "too many receipts".

## 13. Turning demo reset off

```powershell
$old = [System.IO.File]::ReadAllText($Cfg)
$new = [regex]::Replace($old, '"DEMO_RESET_ON_START"\s*:\s*"true"', '"DEMO_RESET_ON_START": "false"')
if ($new -eq $old) { throw "DEMO_RESET_ON_START was not 'true' in the file; stop and check" }
[System.IO.File]::WriteAllText($Cfg, $new, (New-Object System.Text.UTF8Encoding $false))
cd "$Stg\apps\worker"
npx wrangler deploy --config wrangler.staging.jsonc
```

- **At once** after that deploy: `/start` follows the normal rules. No new enrollment, state reset or database change is needed.
- **A customer left mid-replay** (language cleared) is asked for their language once, then lands on their own status. Their enrollment and payments are as they were.

## 14. Rollback

```powershell
cd "$Stg\apps\worker"
npx wrangler rollback <Version ID noted in step 5> --config wrangler.staging.jsonc
Copy-Item "$env:USERPROFILE\ms-backups\wrangler.staging.before-018.jsonc" $Cfg -Force   # only if you also want the old setting file back
```

- This returns the Worker to the 017 behaviour: the 10-a-day limit comes back, and `DEMO_RESET_ON_START` again only resets customers without an enrollment.
- Data is not changed by this release, so the D1 export is only a precaution.

## 15. Remaining notes

- **Not tested against live Telegram or a real customer:** all tests use the in-memory database and mock Telegram.
- **Unlimited receipts means unlimited processor work** for a customer who keeps uploading, one at a time. The existing spend limits and one-active-job rule bound the cost; nothing else does, by your decision.
- **A replayed customer is asked their language again.** That is the intended picker, but it also clears their saved language until they choose.
- The replay shows the discount for the customer's recorded category at the **current** price list; the enrollment itself stays at its frozen price.

## 16. Commit

Code `fb10807`; this report is in the commit after it, on `fix/mc-live-testing-018`.

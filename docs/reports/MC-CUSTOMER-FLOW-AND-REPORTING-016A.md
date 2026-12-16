# MC-CUSTOMER-FLOW-AND-REPORTING-016A: customer flow and temporary report email

Date: 2026-12-16. Branch `fix/mc-customer-flow-reporting-016a`, baseline `d2b936c` (MC-FINAL-E2E-015). CBE JSON integration was not started.

| Issue | Outcome |
| --- | --- |
| WO-01 `/start` showed "verification is taking longer" | **Root cause found and fixed** |
| WO-02 "Your registration has been completed" before payment | **Fixed** (EN and AM); bot profile text is a BotFather setting (procedure below) |
| WO-03 Telebirr screenshot failed, typed reference worked | **No code defect reproduced**; cause needs one read-only query on the live database |
| WO-04 Report email per confirmed influencer payment | **Implemented** behind a switch, off by default; real delivery needs a Resend sender you set up. **Superseded in part by MC-FINAL-INTEGRATION-017: Kmoney only, Bertemios never (D-116 final)** |

## 1. WO-01: why `/start` said "verification is taking longer"

**Root cause, confirmed from the code.**
- `/start` for a registered, unpaid customer shows the latest payment claim.
- When that claim had ended with `verification_timeout`, it showed the timeout message again, with **Submit Receipt Again** and **Contact Support**. Those are exactly the message and buttons the founder saw.
- The founder's enrollment has at least one such historical claim; /diagnose counts five timed-out claims across all customers.
- No new claim existed and none was created. `/start` only displays; the timeout notice itself is sent once per claim.
- The wording ("is taking longer than expected") made a finished attempt look like it was still running.

**Correction.**
- An ended attempt is now history. `/start` and **Check Status** show the pending-payment menu (Payment Information, Submit Receipt, Contact Support).
- The customer still gets the outcome once, at the moment the attempt ends: inline, or as the notice.
- Two outcomes keep their own explanation, because the customer must act differently: "payment already used" and "amount differs".

| Customer state | `/start` now shows |
| --- | --- |
| New | Welcome, Register Now, About |
| Registration started, not completed | That step (unchanged) |
| Registered, no payment submitted | Pending-payment menu |
| Attempt in progress (claim open, or receipt being read) | Its progress message (unchanged) |
| Last attempt rejected or timed out | Pending-payment menu (was: the old outcome again) |
| Paid, invitation issued or joined | Access information (unchanged) |

Clearing the Telegram chat history changes nothing: the enrollment, attribution and frozen price are stored by Telegram ID.

**To confirm it on the founder's own account** (read-only; replace `<TELEGRAM_ID>` with your own numeric ID; prints no reference):

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT e.status AS enrollment, e.pricing_basis, (SELECT count(*) FROM payment_claims c WHERE c.enrollment_id = e.id) AS claims, (SELECT count(*) FROM payment_claims c WHERE c.enrollment_id = e.id AND c.status IN ('pending', 'review')) AS open_claims, (SELECT c.status || ' ' || coalesce(c.review_reason, '') || ' ' || c.entry_method || ' ' || c.created_at FROM payment_claims c WHERE c.enrollment_id = e.id ORDER BY c.created_at DESC LIMIT 1) AS last_claim, (SELECT count(*) FROM receipt_jobs j WHERE j.enrollment_id = e.id AND j.status IN ('queued', 'processing')) AS active_receipts, (SELECT f.step FROM bot_flows f WHERE f.telegram_user_id = p.telegram_user_id) AS open_step, (SELECT count(*) FROM outbox o WHERE o.status = 'pending' AND instr(o.payload, '\"chatId\":\"' || p.telegram_user_id || '\"') > 0) AS queued_messages FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = '<TELEGRAM_ID>'"
```

The expected result is `open_claims = 0`, `active_receipts = 0`, and `last_claim` beginning with `rejected verification_timeout`.

## 2. WO-02: wording

| | Before | Now |
| --- | --- | --- |
| EN | 🎉 Your registration has been completed. … Your enrollment is pending payment verification. | ⏳ Your enrollment is pending payment verification. |
| AM | 🎉 ምዝገባዎ ተጠናቋል። … ምዝገባዎ የክፍያ ማረጋገጫ በመጠባበቅ ላይ ነው። | ⏳ ምዝገባዎ የክፍያ ማረጋገጫን በመጠባበቅ ላይ ነው። |

- The pending sentence now appears once, at the top.
- Enrollment ID, the fee line and the buttons are unchanged.
- No other message announced success before verification. The "Congratulations" messages announce the discount, and "payment has been verified" comes after allocation.
- The review catalogues in `docs/localization/` were regenerated.

**Bot profile description** ("restricted testing environment…").
- It is not set by the application: no code calls `setMyDescription`. It was typed in BotFather.
- To update it, open BotFather in Telegram and send `/mybots`. Choose @mstrading1bot, then **Edit Bot**, **Edit Description** (the text shown before Start) and **Edit About** (the profile text). Send the new text for each.
- Suggested controlled-testing text, if you want it:
  > M_S Trading Masterclass enrollment. We are currently running controlled acceptance testing; registration and payment verification are being tested with selected participants.

## 3. WO-03: Telebirr screenshot versus typed reference

**What was checked.**
- **Same rules after reading.** A screenshot and a typed reference meet the same merchant-evidence rules: a credit with that reference from the linked phone, the exact principal, the active link, the payment window, the 60-second deadline and duplicate protection.
- **Receipt contradictions.** A screenshot is also checked against itself. A principal different from the price, a total more than 100 ETB above it, or a printed failed or pending status rejects it. Missing values contradict nothing.
- **Extraction on fictional layouts.** Realistic fictional Telebirr layouts went through the real Mistral-field rules: the in-app success screen, a table version, the web receipt, and one with a balance and short code. All kept the 10-character reference, with no uncertainty or conflict. None was mistaken for a CBE FT reference.
- **Locally, it works.** The Telebirr screenshot, PDF and typed journeys pass end to end (release 015 tests, still passing).

**Why a screenshot can fail where typing works** (the code paths; which one happened is unknown):

1. **The merchant SMS had not arrived** within 60 seconds of the upload. Reading plus waiting share one deadline, so the attempt ends as `verification_timeout`; a later typed reference matches at once. The five historical timeouts fit this pattern.
2. **The reader was not sure of the reference.** Uncertain, a confusable character, or a disagreement with the QR or the parser makes the bot ask the customer to type it. That is the designed safe path, not a failure.
3. **The screenshot contradicted the price**: the principal read as a different number, the total outside the tolerance, or the printed status "pending".
4. **The reference was misread** (wrong reference, no credit), ending in a timeout.

**Found, deliberately not changed.** An amount printed as `-3,000.00 (ETB)`, the in-app format, is not parsed, because of the parentheses. The receipt then simply carries no amount, which blocks nothing. Fixing it would start rejecting screenshots whose large number is the total including the fee, and it needs a processor rebuild. That can wait for genuine evidence.

**Evidence needed.** Run this read-only query within 7 days of the attempt (receipt rows are deleted after 7 days). It prints no reference.

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT j.created_at, j.provider, j.kind, j.status, j.error, round((julianday(j.finished_at) - julianday(j.created_at)) * 86400) AS seconds_to_read, json_extract(j.result, '$.reference') IS NOT NULL AS reference_read, json_extract(j.result, '$.uncertain') AS uncertain, json_extract(j.result, '$.conflict') AS conflict, json_extract(j.result, '$.amountMinor') AS principal_read, json_extract(j.result, '$.totalMinor') AS total_read, json_extract(j.result, '$.status') AS printed_status, json_extract(j.result, '$.reasons') AS reasons, c.status AS claim, c.review_reason, (SELECT count(*) FROM incoming_credits k WHERE k.provider = c.provider AND k.reference_norm = c.reference_norm) AS exact_credit, (SELECT round((julianday(k.received_at) - julianday(j.created_at)) * 86400) FROM incoming_credits k WHERE k.provider = c.provider AND k.reference_norm = c.reference_norm) AS credit_arrived_seconds_after_upload, (SELECT count(*) FROM payment_claims m WHERE m.enrollment_id = j.enrollment_id AND m.entry_method = 'manual' AND m.status = 'approved' AND m.reference_norm = json_extract(j.result, '$.reference')) AS same_reference_as_typed FROM receipt_jobs j LEFT JOIN payment_claims c ON c.receipt_job_id = j.id WHERE j.telegram_user_id = '<TELEGRAM_ID>' ORDER BY j.created_at DESC LIMIT 10"
```

| Result | Cause |
| --- | --- |
| `review_reason = verification_timeout`, `credit_arrived_seconds_after_upload` above 60, `same_reference_as_typed = 1` | 1: the SMS was late; nothing to fix in reading |
| `uncertain = 1` or `conflict = 1`, no claim | 2: the bot asked for the reference (designed) |
| `review_reason` starting `receipt_` | 3: the screenshot contradicted the price; send `principal_read`, `total_read`, `printed_status` |
| `same_reference_as_typed = 0`, `exact_credit = 0` | 4: misread reference; send a redacted screenshot (names, phone digits and balance covered, reference visible) |
| `status = failed`, `error = timeout` | Reading took longer than the deadline; send the processor log line `receipt route:` for that time |

The genuine payment already allocated by typed reference was not reused in any test.

## 4. WO-04: temporary report email per confirmed payment

**Behaviour.**
- With `INFLUENCER_REPORT_MODE=per_payment`, each confirmed and allocated Kmoney payment queues one report email (017: Bertemios removed).
- The email is queued in the same database step as the allocation: it cannot exist without a confirmed payment.
- It is sent by the existing outbox, only to `EMAIL_TEST_RECIPIENT`, never to the influencer's address.

**Content.**
- The existing daily report layout and database figures (allocations, commission ledger), for that payment's Addis day up to the moment of sending.
- A banner and subject mark it as a demonstration.
- No customer names, references, phone numbers or Telegram IDs.

**Bertemios.** ~~Same layout, titled "Customers who chose Bertemios in the questionnaire", without commission rows.~~ **Rejected by the founder in MC-FINAL-INTEGRATION-017 (D-116 final): Bertemios never triggers a report, in either mode. The Bertemios layout was removed.**

**What never sends.**
- M_S Trading customers.
- Rejected, pending or duplicate attempts.
- Payments confirmed before the mode was switched on.
- Retries: one outbox row per allocation, and the same provider idempotency key on every retry.

**Isolation.**
- An email failure never touches the payment or the invitation.
- After 5 failed attempts the row is marked `failed` and administrators are alerted.

**Never both modes.** In `per_payment` mode the daily report is neither generated nor delivered. Daily rows already queued wait and resume when the mode is switched back; rows older than 7 days are skipped, as before.

**Provider: Resend, the provider already in the code.** Nothing new was added.

- **Sender.** Real delivery needs a Resend API key and a sender Resend accepts.
  - The earlier acceptance used Resend's shared test sender `onboarding@resend.dev`. That sender can only reach **the email address that owns the Resend account** (D-10).
  - To reach Milkyassisay01@gmail.com, choose one:
    - **A (no domain, free):** create a Resend account signed up with Milkyassisay01@gmail.com, create a sending API key, and use `EMAIL_FROM="M_S Trading <onboarding@resend.dev>"`.
    - **B:** verify a domain you control in Resend (SPF and DKIM DNS records) and use an address on it.
  - The Gmail address cannot itself be the sender.
- **Staging rule.** Staging also requires `INFLUENCER_1_EMAIL` to equal `EMAIL_TEST_RECIPIENT`. That is an existing guard that keeps test data away from the real influencer.

**Demonstration configuration.** In the staging worktree, `apps/worker/wrangler.staging.jsonc` `vars`. Change only these lines and keep everything else, including `MASTERCLASS_VIDEO_FILE_ID`.

```jsonc
"INFLUENCER_REPORT_ENABLED": "true",
"INFLUENCER_REPORT_MODE": "per_payment",
"EMAIL_MODE": "resend",
"EMAIL_LIVE_ENABLED": "true",
"EMAIL_TEST_RECIPIENT": "Milkyassisay01@gmail.com",
"INFLUENCER_1_EMAIL": "Milkyassisay01@gmail.com",
"EMAIL_FROM": "M_S Trading <onboarding@resend.dev>",
```

Then set the key as a secret. You type it at the prompt; it is never stored in a file:

```powershell
npx wrangler secret put RESEND_API_KEY --config wrangler.staging.jsonc
```

**Restoring the daily commercial mode** (one report a day at 00:05 Addis Ababa time, to the influencer's own address):

```jsonc
"INFLUENCER_REPORT_MODE": "daily",
"INFLUENCER_1_EMAIL": "<Kmoney's real address>",
```

Real influencer delivery happens only in production (`ENVIRONMENT=production`); in staging the test-recipient guard stays. To stop all report email, set `"INFLUENCER_REPORT_ENABLED": "false"` or `"EMAIL_LIVE_ENABLED": "false"`.

## 5. Test results

`npm run verify`: **exit 0**.
- Secrets check OK (783 files); 69 messages and 26 buttons checked; lint and typecheck clean.
- 64 test files passed, 1 skipped. **913 passed, 2 skipped (known opt-in), 0 failed** (907 before, plus 6 new).
- Worker build (wrangler dry run) OK.

New tests are in `tests/e2e/payment-audit-013.test.ts`. They cover all fifteen required checks:

| Check | Test |
| --- | --- |
| 1–5 | "/start reflects the current state": new, unpaid, cleared history, old timeout (no new claim, job or message), attempt in progress |
| 6 | "neither language announces a completed registration" |
| 7–8 | Release 015's six-journey test: Telebirr screenshot and typed reference, separate fictional transactions |
| 9 | Release 013/015 negative tests, plus a rejected attempt with someone else's reference in the new email test |
| 10, 12, 13 | "a confirmed Kmoney payment sends one report, only to the test recipient…; retries never duplicate it" |
| 11 | "Bertemios gets its own report without commission; …" (017: replaced by "D-116 final (017): Bertemios, M_S Trading, rejected and duplicate attempts send nothing; an obsolete queued Bertemios job is not delivered") |
| 14 | "daily mode … switching back restores the midnight report" |
| 15 | "an email that keeps failing never reverses the payment or blocks the invitation" |

Existing tests were updated only for the new wording, and in one place for the new Status behaviour after a rejection. None were removed.

## 6. Files changed

- `apps/worker/src/telegram/messages.ts`: the registered message, EN and AM.
- `apps/worker/src/telegram/customer.ts`: ended attempts shown as history; a submission still answers with its outcome.
- `apps/worker/src/core.ts`: `INFLUENCER_REPORT_MODE`.
- `apps/worker/src/payments/index.ts`: queues the demonstration email with the allocation.
- `apps/worker/src/jobs/outbox.ts`: `influencer_report` handler.
- `apps/worker/src/reports/daily.ts`: `sendPaymentReport`; Bertemios section; daily mode paused in demonstration mode.
- `docs/localization/telegram-message-catalog-{en,am}.md` (regenerated).
- Tests: `payment-audit-013`, plus wording updates in `admin-presentation`, `attribution`, `enrollment-journey`, `final-pricing`, `intro-video`, `telegram-final`, `telegram-first`.
- `docs/decisions/REGISTER.md` (D-116), `docs/registers/ISSUES.md`, this report.

## 7. Deployment

| Component | Needed? |
| --- | --- |
| Cloudflare Worker | **Yes** |
| Worker configuration | Only for the email demonstration (section 4) |
| Email provider | Only for the email demonstration: Resend account and secret (section 4) |
| Receipt processor | No (unchanged) |
| Android | No (unchanged) |
| D1 migrations | None (the outbox accepts any kind) |

`wrangler.staging.jsonc` is git-ignored, so the fast-forward below does not touch it, and your video ID setting stays.

```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
git -C $Stg status --short                                          # expect nothing tracked changed
git -C $Stg merge --ff-only fix/mc-customer-flow-reporting-016a
git -C $Stg diff --name-only 82026df HEAD -- apps/worker/migrations # must print nothing
cd "$Stg\apps\worker"
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-016a-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

For the email demonstration, edit the config and set the secret (section 4) **before** the deploy.

## 8. Client acceptance checklist

1. `/start` on the founder's account: the pending-payment menu, not "taking longer".
2. A fresh account registers: "⏳ Your enrollment is pending payment verification", in English and in Amharic.
3. A Telebirr payment by screenshot on a new, genuine payment. If it fails, run the section 3 query before doing anything else.
4. A Telebirr payment by typed reference on another new payment: approved, invitation received.
5. Email demonstration: a Kmoney-link payment approved, then one email at the test address within about a minute. A Bertemios payment: none (017). An M_S Trading payment: none.
6. After the demonstration, switch back to `daily` and redeploy.

## 9. Rollback

- **Code:** `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc`. `npx wrangler deployments list` shows the version IDs.
- **Email only:** set `INFLUENCER_REPORT_MODE` to `daily` (or `EMAIL_LIVE_ENABLED` to `false`) and redeploy. Queued demonstration emails are then skipped.

## 10. Final commit

Code, tests and report: `b3c9238` on `fix/mc-customer-flow-reporting-016a` (this line was added in the commit after it).

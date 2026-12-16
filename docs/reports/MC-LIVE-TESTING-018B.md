# MC-LIVE-TESTING-018B: category re-selection in demonstration reset

Date: 2026-12-16. Branch `fix/mc-live-testing-018b`, baseline `daea7d6` (MC-LIVE-TESTING-018). Code commit `b3a5992`.

## 1. Executive summary

| Work order | Outcome |
| --- | --- |
| WO-01 Complete reset | **Done.** With `DEMO_RESET_ON_START=true`, any customer restarts the whole journey and can pick a different category: language, welcome, video, questionnaire or Kmoney link, discount, Complete Registration, payment instructions |
| WO-02 Integrity | **Done, with one migration (0014).** An unpaid enrollment is re-priced in place through a narrow database door; a paid customer's replay is display-only |
| WO-03 Claim limit | **Reported (section 6).** Unchanged |
| WO-04 Normal behaviour | Setting `false`, missing or malformed = ordinary behaviour; customer-initiated changes stay impossible |
| WO-05 Tests | `npm run verify`: **939 passed, 2 known skips, 0 failed**; Worker build and dry run OK |

**A migration is needed** (`0014_enrollment_reselect_guard.sql`). Why, and why it is safe, is in section 4. Without it the Worker still runs, and a re-selection is simply refused (the customer sees their existing enrollment).

## 2. What the customer experiences (demonstration reset on)

| Customer | `/start` and the journey |
| --- | --- |
| New, or registered nothing | As before: language picker, welcome, questionnaire or link, Complete Registration |
| **Unpaid, enrolled** | Language picker, welcome, **Register Now**, video, then the ordinary question (**Bertemios** / **M_S Trading**) or, after `/start ref_<code>`, the validated Kmoney link. The discount shown is for the category just chosen. **Complete Registration** re-prices the **same enrollment** (same ID) and shows the pending-payment screen with the new fee. Repeatable any number of times |
| **Paid** | The same journey, but the choice is only displayed. **Complete Registration** shows their existing access. Nothing is created or changed |
| Claim being verified, or receipt being read | Not reset. `/start` shows the verification status |

- **Kmoney stays restricted.** The questionnaire still offers only Bertemios and M_S Trading. Kmoney is reachable only through a valid referral link, as in the commercial flow.
- **No allowlist, administrator role or special account.**

## 3. Prices

Unchanged pricing rules (`priceOf`). With the test campaign: Kmoney 3,000, Bertemios 3,000, M_S Trading 3,150 ETB. The tests check the fee after each change and that the next payment is matched at the new amount.

## 4. Implementation and database integrity

**Why a migration.** Two triggers made price, referral and pricing basis unconditionally immutable (`enrollments_immutable`, `enrollments_pricing_basis_immutable`), and each customer has exactly one enrollment per campaign. Creating a second enrollment would need a rebuild of the enrollments table and everything that references it. The smaller change is to replace the two triggers.

**What 0014 does.** It drops and recreates those two triggers. No table, column or row changes. They now also allow an update when **all** of these hold:
1. The enrollment is `pending_payment`.
2. No claim for it is `pending`, `review` or `approved`.
3. A row `enrollment_reselect:<enrollment id>` exists in `settings`.
4. For the first trigger: participant, campaign and currency are unchanged.

**What stays immutable, always:** a paid, cancelled or refunded enrollment; participant, campaign and currency; any update without the authorization row; any update while a claim is open.

**Who writes the authorization row.** Only `reselectEnrollment`, which runs only in demonstration reset (`DEMO_RESET_ON_START=true`, ignored in production). It writes the row, updates the enrollment, and deletes the row in one batch, and deletes it again afterwards even on failure. The tests show no row is left behind.

**What the update changes.** Price, referral (affiliate), pricing basis and `created_at`. It resets `created_at` so the 72-hour payment window starts from the new registration. An audit row `enrollment_reselected` records old and new category and price.

**Claims and history.**
- Claims stay attached to the same enrollment and are never touched. A decided claim is final (`claims_transition`), and each keeps the `amount_minor` it was made with.
- A claim being verified blocks the change.
- **Display caveat:** the administrator claim view prints the enrollment's *current* price beside an old claim, as it always has.
- Commission rows, allocations, credits, entitlements, invitations and the audit log are never written by the reset. Unpaid enrollments have none of the first four.

**Paid replay.** The answer is stored under `demo_choice:<telegram id>` in `settings`. The participant, enrollment, commission, entitlement and access are never written. A test replays as M_S Trading, Bertemios and through the link, and compares every record before and after.

**Unpaid, in more detail.** At `/start` the participant's recorded source and link are cleared (the existing audited admin_correction path), exactly as for a customer who never registered. The ordinary questionnaire and first-touch rules then run again; the new attribution is recorded; Complete Registration re-prices the enrollment from it.

## 5. Files changed

- Migration: `apps/worker/migrations/0014_enrollment_reselect_guard.sql` (new).
- Worker: `apps/worker/src/enrollment/service.ts` (`reselectEnrollment`), `apps/worker/src/attribution/index.ts` (replay mode, questionnaire answer in replay), `apps/worker/src/telegram/customer.ts` (`demoReset`, registration screens).
- Tests: `tests/e2e/demo-reset.test.ts`, `tests/e2e/payment-audit-013.test.ts`, `tests/integration/migrations-0012-0013.test.ts` (its pin on "no later migration than 0013" now expects 0014 and also checks a paid enrollment is still immutable after it).
- Docs: `docs/decisions/REGISTER.md` (D-119), `docs/registers/ISSUES.md` (MC-018-3), this report.

## 6. The five-claims allowance (D-115): exact behaviour

Read from `submitClaim` in `apps/worker/src/enrollment/service.ts`; **unchanged**.

1. **Counted by enrollment ID** (one per customer). Not by Telegram ID or customer ID directly.
2. **Every claim row counts, whatever its status** (pending, review, approved, rejected), if created in the last 24 hours.
3. **CBE and Telebirr share the one allowance.**
4. **Screenshot, PDF and typed references share it.** The entry method is not considered.
5. **Repeated references count.** Each accepted submission is a row, even for the same reference. Attempts refused before a row exists (invalid reference, verification unavailable, a claim already open) do not count.
6. **Rolling window.** Each claim stops counting 24 hours after it was created. The sixth is allowed as soon as the oldest of the last five is older than 24 hours.
7. **Demonstration reset does not change it.** The enrollment ID and claim rows are untouched. Re-selecting a category keeps the same enrollment, so the allowance carries over (a test shows this).

One customer reaching the limit does not affect anyone else (tested with two customers).

## 7. Regression results

`npm run verify`, exit 0: secrets check OK (788 files), 68 messages and 26 buttons checked, lint, typecheck, **939 passed, 2 skipped (known opt-in), 0 failed**, build OK (Worker dry run 1278.88 KiB, gzip 276.56 KiB).

| Required check | Test |
| --- | --- |
| Restart an unpaid enrollment; pick a different category; correct fee; no second enrollment | `demo-reset`: "018B: an unpaid enrollment is restarted and re-priced…" (M_S → Bertemios → Kmoney link → M_S) |
| Historical claim kept; new price paid and admitted | `payment-audit-013`: "an ended claim is kept as it was; after re-selecting…" |
| No change during active verification | Same file: "a claim being verified blocks the change…"; and "a customer whose payment is being verified is not reset" (018) |
| Database refuses without authorization, with an open claim, when paid; identity and currency always | `demo-reset`: "the database refuses a re-pricing…"; `migrations-0012-0013` |
| Paid customer replays category selection; no financial record changes | `payment-audit-013`: "a paid customer replays the registration…" (three replays; participant, enrollment, commission, outbox, influencer email all unchanged) |
| Used references not reusable | Same test (a second customer typing the paid reference is rejected) |
| Disabling restores normal behaviour; invalid values do not enable it | `demo-reset`: "switching the setting off…" and the configuration test |
| Independent claim limits per customer | `payment-audit-013`: "the five-claims allowance (D-115) is per enrollment…" |
| Unlimited receipt uploads preserved | `telegram-native` (13 receipts in a row, from 018) |

## 8. Database migration: necessity and compatibility

- **Necessity:** section 4. There is no way to change an unpaid enrollment's price while the triggers are unconditional.
- **Forward:** applying 0014 on a database with paid and unpaid enrollments, claims and allocations leaves every row unchanged (tested).
- **Older Worker + new triggers:** compatible. The old Worker never updates those columns.
- **New Worker + old triggers (migration not applied):** a re-selection is refused by the database and the customer sees their existing enrollment. Nothing breaks, but the feature does not work.
- **Recommended order:** apply the migration, then deploy the Worker.

## 9. Deployment commands (owner's PC, PowerShell)

Staging is at `69d0c37` plus whatever you deployed for 018. If 018 is already merged and deployed, only the new commits come in; if not, this branch contains 018 as well.

```powershell
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Cfg  = "$Stg\apps\worker\wrangler.staging.jsonc"
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null

# 1. Verify the commit and fast-forward staging (the git-ignored config is not touched)
git -C $Repo log --oneline -3
git -C $Stg status --short                         # nothing
git -C $Stg log --oneline -1                       # note it (69d0c37 or the 018 commit)
git -C $Stg merge --ff-only fix/mc-live-testing-018b
git -C $Stg diff --name-only 69d0c37 HEAD -- apps/worker/migrations   # expect only 0014_enrollment_reselect_guard.sql

# 2. Demo reset setting: already "true" if you deployed 018. Check; change only if needed (backup first, one line differs)
Select-String -Path $Cfg -Pattern '"DEMO_RESET_ON_START"'
#   If it shows "false": use the section 13 commands of docs/reports/MC-LIVE-TESTING-018.md with true/false swapped.

# 3. Record the current version (rollback) and back up D1
cd "$Stg\apps\worker"
npx wrangler deployments list --config wrangler.staging.jsonc       # note the newest Version ID
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-018b-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"

# 4. Apply the migration, then deploy
npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc     # expect only 0014 pending
npx wrangler d1 migrations apply DB --remote --config wrangler.staging.jsonc
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc

# 5. Read-only checks: the two triggers exist; no authorization row is left behind
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'enrollments_%' ORDER BY name"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT count(*) AS leftover FROM settings WHERE key LIKE 'enrollment_reselect:%'"   # 0
```

No processor, Docker, Android, webhook or secret change.

**Turning it off later:** set `DEMO_RESET_ON_START` to `"false"` with the section 13 commands of the 018 report, and redeploy. Normal behaviour returns at once. The migration can stay: with the setting off, nothing writes the authorization row.

## 10. Rollback

1. **Behaviour only:** set `DEMO_RESET_ON_START` to `false` and redeploy.
2. **Worker:** `npx wrangler rollback <version id from step 3> --config wrangler.staging.jsonc`. The migration can stay.
3. **Remove the database door (only if you want it gone):**
   ```sql
   DROP TRIGGER enrollments_immutable;
   CREATE TRIGGER enrollments_immutable BEFORE UPDATE OF price_minor, currency, affiliate_id, participant_id, campaign_id ON enrollments
   BEGIN SELECT RAISE(ABORT, 'enrollment price/attribution/identity is immutable'); END;
   DROP TRIGGER enrollments_pricing_basis_immutable;
   CREATE TRIGGER enrollments_pricing_basis_immutable BEFORE UPDATE OF pricing_basis ON enrollments
   BEGIN SELECT RAISE(ABORT, 'enrollment pricing basis is immutable'); END;
   ```
   Run with `npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "..."`, one statement at a time. Roll the Worker back first.
4. No data is changed by this release except enrollments that a demonstration customer re-selects. The D1 export from step 3 is the restore point.

## 11. Limits and risks

- **Demonstration only.** Nothing here runs in production, and the Worker ignores the setting there.
- **An abandoned unpaid reset** (customer pressed `/start`, then stopped) leaves the participant's source empty while the enrollment keeps its previous category and price. It still pays correctly; only the funnel count by participant category is off, for that demonstration customer, until they finish or reset again.
- **A re-selected enrollment's registration date becomes the date of the re-selection.** That is deliberate, for the payment window.
- **Re-selection is by Complete Registration**, not by `/start`: until the customer completes it, the enrollment keeps its old price. A payment made in between is matched at the old price.
- **Not tested against live Telegram:** all tests use the in-memory database and mock Telegram. The migration was applied only to in-memory databases here.

## 12. Commit

Code `b3a5992`; this report is in the commit after it, on `fix/mc-live-testing-018b`.

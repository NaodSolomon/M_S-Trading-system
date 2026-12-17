# Release 022: staging deployment and rollback (owner-operated)

Staging only. Every command below is run by the owner. The agent ran none of them: no deploy, no remote migration, no secret, no push.

- Branch `feature/mc-integrated-release-022`. The commit is in the report: `docs/reports/MC-INTEGRATED-RELEASE-022.md`.
- Worker config: `apps\worker\wrangler.staging.round2.jsonc`. Binding `DB`, database `ms-trading-enrollment-staging-round2`.
- Never use the archived database `1a663198-…`.

## 0. What ships switched off

| Switch | Where | Default | Turn on only after |
|---|---|---|---|
| Manual CBE verification (`manual_cbe` setting) | Dashboard › Support (owner) | off | migration 0016 is applied and a reviewer is configured |
| `PDF_RECEIPT_ENABLED` | Worker var | off (absent = off) | an explicit decision; screenshots and typed references are unaffected |
| `CBE_RECEIPT_RETRIEVAL=browser_json` | processor env | `direct_json` | CBE's written authorization plus the probe passes from the VPS (runbook `cbe-browser-002.md`) |
| `EMAIL_MODE=gmail` | Worker var plus 3 secrets | unchanged (`mock`/`resend`) | the OAuth steps in `gmail-email-022.md` |

## 1. Back up, then apply migrations (additive only)

```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
# bring the 022 commit into the deployment worktree the same way as earlier releases (fast-forward; no local edits there)
cd "$Stg\apps\worker"
$CFG = "wrangler.staging.round2.jsonc"
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-022-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler d1 migrations list DB --remote --config $CFG
#   expected pending: 0016_manual_cbe_verification, 0017_device_stage_counters (and 0015 if release 021 phase 2 was never applied;
#   0015 only adds empty sms_candidates columns and is harmless when Mistral SMS extraction stays off)
npx wrangler d1 migrations apply DB --remote --config $CFG
```

What the migrations do:

- **0016:** adds nullable columns to `payment_claims`, `sms_candidates` and `outbox`, plus two indexes, plus the append-only table `manual_verifications`. Existing rows get NULL, which means "automatic route".
- **0017:** adds the table `device_stage_counters` (counts only).
- Neither one runs an UPDATE or DELETE on existing rows. Tested on a populated database from 0011 onward and on a clean database.

## 2. Worker variables (in `wrangler.staging.round2.jsonc`)

- **Reviewer accounts:** add them to `DASHBOARD_ROLES`, e.g. `"<owner id>:owner,<reviewer id>:reviewer"`. Keep the existing entries. `reviewer` is a new role: CBE queue and customers only. It has no analytics and no switch.
- **PDF:** do NOT add `PDF_RECEIPT_ENABLED`, so it stays off.
- **Gmail (optional now):** follow `docs/runbooks/gmail-email-022.md` §3. Secrets go through `npx wrangler secret put … --config $CFG` from the authorize script's pipe, never as arguments.
- Report mode is per-payment in staging and daily in production (production forces daily).

```powershell
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-022
npx wrangler deploy --config $CFG
npx wrangler deployments list --config $CFG | Select-Object -First 8    # note the previous version id for rollback
```

## 3. Receipt processor (only needed for the browser option and the disguised-PDF guard on the processor side)

- The Worker alone already blocks PDFs: it refuses before download, and a disguised PDF is caught at the file pass-through. Redeploying the processor is optional for 022.
- If you redeploy it: use the default image only (no Chromium) and `CBE_RECEIPT_RETRIEVAL` unset. Follow the 020B §12 steps 3–5 with `V=final-022-<short commit>`. The rollback image `final-021-…`/`final-020b-…` stays in place.

## 4. Merchant phone

- If B shipped a new APK, install it over the old one (`adb install -r` or open the file on the phone). Do not uninstall: that keeps the pairing.
- The APK path and checksum are in `docs/reports/telebirr-receiver-022-findings.md`.

## 5. Smoke checks (read-only)

1. Bot `/health` and `/diagnose`: the Telegram, database and processor lines are as before. `/devices` shows the new stage counters.
2. Dashboard: sign in as owner. **Support** shows Manual CBE verification OFF, Live · refreshed …, and the phone and processor pills. A `reviewer` sees Support only. A `viewer` gets no Support page, and the API returns 403.
3. Telegram, telebirr: send a screenshot or a typed reference. The invitation arrives with no "may take 2 minutes" after it.
4. Telegram, PDF: send any PDF. The customer gets "PDF receipts are currently not supported…". Nothing appears in `receipt_jobs`.

## 6. Turning manual CBE on (after the checks)

1. Dashboard › Support › **Switch manual CBE ON**, then confirm. From then on, new CBE claims (screenshot or typed, all funnels, EN/AM) wait in the queue with one customer notice. The automatic CBE matcher and receipt enrichment are skipped for them.
2. Reviewer workflow:
   1. Take the case (5-minute lease, renewable).
   2. Reserve the matching merchant SMS.
   3. Open the official receipt link from that SMS, or check the merchant statement.
   4. Type the FT reference, the principal amount, the account suffix, the status and the time from that evidence.
   5. Tick the confirmation, then **Verify payment**.
3. The server re-checks every value and allocates through the same atomic ledger as automatic matching: one allocation, entitlement, invitation and commission.
4. Cases never expire by time. Over 5 minutes they turn high priority and the owner gets one Telegram alert. At 15 minutes they turn critical.

**Switching OFF:**
- New CBE claims use the automatic path again. Open manual cases stay in the queue until a reviewer decides them.
- If automatic CBE is not ready, a CBE submission gets the existing "verification unavailable" answer, as in 021. With manual ON, CBE claims are accepted even when automatic CBE is not ready.

## 7. Rollback

- **Manual CBE:** switch OFF first. Decide or leave the open cases; they stay visible. Nothing is lost, and the cases simply wait.
- **Worker:** run `npx wrangler rollback <previous version id> --config $CFG`.
  - The 021 code ignores the new columns and tables, so the migrations stay. There is no destructive down-migration and no direct UPDATE.
  - The 021 code does not understand the manual route: a manual claim still open at rollback time would then expire under the 120-second rule. Drain the queue before rolling back.
- **Processor:** 020B §13 with the previous image tag.
- **Restore point:** the D1 export from step 1. No step changes a financial record.

# Support dashboard final stability (032) — deployment, acceptance and support guide

Written for: the founder (deployment and acceptance) and customer support reviewers (section 4).

Branch `fix/mc-support-dashboard-final-stability-032`. **Worker only**: no migration, no new setting, no receipt processor,
Android or Gmail change. `git diff a54db59 HEAD` touches no `wrangler*.jsonc`, `migrations/`, `services/` or `apps/android-receiver/` file.

## 1. Look at the branch and the local demo

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
git log --oneline -4 fix/mc-support-dashboard-final-stability-032
git diff --stat a54db59 fix/mc-support-dashboard-final-stability-032 -- apps/worker/src
npm run demo:032          # http://localhost:8032/  · pick owner, rev1, rev2, rev3, support or viewer
```

- Fictional data held in memory. Ctrl+C stops the demo; running it again resets it.
- Use a private browser window for each person to see two reviewers at once.
- The 031 demo still works: `npm run demo:031` (port 8031).

## 2. Deploy to round-2 staging (after your approval)

Run these from the staging worktree:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker
git -C ..\.. status --short                       # must be clean
git -C ..\.. log --oneline -1                     # note the deployed commit

# Backups: the configuration file and the database
$stamp = Get-Date -Format yyyyMMdd-HHmm
New-Item -ItemType Directory -Force ..\..\backups | Out-Null
Copy-Item wrangler.staging.round2.jsonc ..\..\backups\wrangler.staging.round2.$stamp.jsonc
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config wrangler.staging.round2.jsonc --output ..\..\backups\d1-round2-pre032-$stamp.sql

# The Worker version running now, for rollback
npx wrangler deployments list --config wrangler.staging.round2.jsonc   # copy the newest Version ID into $Prev
$Prev = '<version id>'

# Fast-forward. This fails, changing nothing, if staging is not an ancestor of 032.
git -C ..\.. merge --ff-only fix/mc-support-dashboard-final-stability-032

# The settings must be unchanged:
Select-String -Path wrangler.staging.round2.jsonc -Pattern 'OUTBOX_REQUEST_BATCH|OUTBOX_SCHEDULED_BATCH|AUTO_MATCH_TELEBIRR_ENABLED|AUTO_MATCH_CBE_ENABLED|PDF_RECEIPT_ENABLED|SMS_CANDIDATE_RETENTION_DAYS|EMAIL_MODE|INFLUENCER_REPORT_MODE'
#   expect 50, 50, true, false, false, 30, gmail, per_payment

npx wrangler deploy --config wrangler.staging.round2.jsonc --dry-run --outdir ..\..\dist\worker-staging-032
npx wrangler deploy --config wrangler.staging.round2.jsonc            # only after you approve
```

Gmail sender, recipient, refresh token, secrets and the merchant phone pairing are not touched. There is nothing to set.

## 3. Staging smoke test (about 10 minutes, two reviewers)

1. Sign in as reviewer A on a desktop and reviewer B on a phone. Open Support › CBE manual queue.
2. A opens a case. Wait 30 seconds and check:
   - the page and the evidence list do not jump;
   - Verify says "Take this case before verifying";
   - the disabled button looks disabled (dashed outline).
3. A presses "Take / renew this case". In the evidence panel, type the fee in Amount and press Enter, then press "Reserve for this case" on the customer's SMS. Its ID fills the form.
4. B opens the same case. It shows "Another reviewer holds this case", and Verify and the decisions are disabled. If B presses Take anyway, the server refuses and the page answers "Another reviewer currently holds this case".
5. A fills the form with the **official receipt** details, ticks the confirmation and presses Verify.
   - The result appears beside the buttons.
   - The invitation status reads "queued" and then "accepted by Telegram".
   - "Accepted" means Telegram took the message, not that the customer has read it.
6. Merchant SMS tab:
   - open one SMS and wait 30 seconds: it stays open;
   - a new SMS arriving does not move the page.
7. Sign out in another tab. Within 3 seconds the first tab removes the SMS and customer evidence and asks you to sign in.
8. Read-only check: `SELECT count(*) FROM allocations WHERE claim_id = '<claim>'` returns 1.

## 4. Customer support: how to verify a manual CBE payment

1. **Queue:** take the oldest case first. Priority is Normal under 5 minutes, High from 5 minutes, Critical from 15 minutes.
   - Cases never expire.
   - A reopened case keeps its original waiting time.
2. **Review → "Take / renew this case".** You hold it for 5 minutes; press it again while you work. Nobody else can act on the case while you hold it. If you leave, press Release.
3. **Customer evidence (left panel)** is what the customer sent: untrusted.
   - The screenshot and the reference are claims, not proof.
   - "Same reference claimed by another customer" means stop and escalate.
4. **Merchant evidence (middle panel)** is what the merchant phone received.
   - It is sorted with your reserved SMS first, then the closest in time to the customer's submission.
   - Search by amount, date range, phone, last 4 digits of the receiving account, SMS ID or FT reference. Results come 25 per page.
   - **Most CBE SMS contain no FT reference.** Press "View text", then "Open official receipt", and read the FT reference there.
   - An amount and time match is never proof by itself.
5. **Reserve for this case** on the SMS you checked. Its ID fills the form.
6. **Verification panel (right):**
   - enter the official FT reference, the credited amount, the receiving account, the status and the date and time;
   - tick "I confirmed these facts in independent merchant evidence, not the customer's screenshot";
   - press Verify.
   - If Verify is disabled, the line under the buttons says why.
7. **Read the result beside the buttons:**
   - "The credited amount is less than the required enrollment fee": reject as insufficient, or escalate.
   - "This SMS has already been allocated to a payment": stop. That money is already used.
   - "Another reviewer currently holds this case": leave it.
8. **Rejections** send the customer a message for the reason you chose. Only choose a reason you have checked.
   - "Payment not found" first asks you to confirm the statement, phone and bank access were all working; if any was down, escalate instead.
   - The customer may resubmit after 24 hours.
9. **Notification status** after a decision:
   - "queued": waiting to be sent.
   - "accepted by Telegram": Telegram took it.
   - "delivery failed": tell the owner.
   - "outcome unknown": Telegram may or may not have delivered it. It is **not** re-sent automatically; the customer can use /access to get the same link.
10. If the page says "Connection problem", it keeps your work and retries every 3 seconds. If it says "sign in again", sign in. Nothing you typed was submitted.

## 5. Rollback

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker
npx wrangler rollback $Prev --config wrangler.staging.round2.jsonc
git -C ..\.. reset --keep <previously deployed commit>      # only if the worktree must match the rolled-back Worker
```

- Nothing in the database changes shape, so rollback needs no data step.
- Customers rejected with the two new reasons keep the message they received. After a rollback, new rejections for those reasons send the earlier general message.

## 6. Founder acceptance checklist

| # | Check | Pass |
|---|---|---|
| 1 | Open SMS stays open and nothing scrolls during 10 refreshes (30 s), desktop and phone | ☐ |
| 2 | Evidence search finds the customer's newest SMS first, and an older one by date or page 2 | ☐ |
| 3 | No result claims an FT reference the SMS does not contain | ☐ |
| 4 | Verify disabled before Take, with the reason shown; disabled buttons look disabled in Classic and Midnight | ☐ |
| 5 | Wrong amount refused beside the buttons in a sentence; no allocation created | ☐ |
| 6 | Successful verification: one allocation, one invitation; status "queued" then "accepted by Telegram" | ☐ |
| 7 | Second reviewer sees "Another reviewer holds this case" within 3 s; Verify and decisions disabled; a Take attempt is refused | ☐ |
| 8 | Owner reassign releases a held case; only Take comes back for others | ☐ |
| 9 | Already-used SMS cannot verify a second case (page and server) | ☐ |
| 10 | Wrong-account and failed-payment rejections send their specific EN/AM message | ☐ |
| 11 | Signing out in another tab wipes evidence from the open page; nothing auto-submits | ☐ |
| 12 | Phone (390 px): queue as cards, no side-scroll of the page; Take, Reserve and Verify reachable | ☐ |
| 13 | A native Amharic speaker approves the two new Amharic messages (P-032-01, P-032-02) | ☐ |

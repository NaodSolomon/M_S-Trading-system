# MC-039A runbook: Grant / Deny for manual CBE payments

For the founder. Release commit: `5cea75956d73`, built on MC-039 (`6896b90`). **Worker only**: no database migration, no VPS change, no new app, no new setting. Nothing here has been run against staging.

## 1. Deploy (PowerShell), after MC-039 is live

```powershell
$Root = "C:\Users\naods\Documents\Projects\MS-Trading"; $Stg = "$Root\Masterclass-enrollment-cloud-staging"
$G = "5cea75956d73"; $CFG = "wrangler.staging.round2.jsonc"
cd "$Stg\apps\worker"
git -C $Stg status --short --untracked-files=no          # must print nothing
git -C $Stg merge-base --is-ancestor 6896b90 HEAD; $LASTEXITCODE            # must print 0: MC-039 is in the folder. If 1, finish the MC-039 runbook first
npx wrangler deployments list --config $CFG              # WRITE DOWN the current version (your MC-039 version): it is the rollback
git -C $Stg merge --ff-only $G                           # STOP if it is not a fast-forward
git -C $Stg diff --name-only 6896b90 HEAD -- apps/worker/migrations services apps/android-receiver     # must print nothing
npm ci --prefix $Stg                                     # about 30 s, "added 258 packages"
npx wrangler deploy --dry-run --config $CFG              # expected about 1504 KiB / gzip 336 KiB, no error
npx wrangler deploy --config $CFG                        # the deployment
```

Reload every open dashboard page once.

## 2. How to use it

**Support → CBE manual queue → Review.** Four boxes show what the customer sent, what the merchant phone received, the official bank receipt, and what is missing. The official link comes only from the merchant's own SMS, never from a customer.

- **Grant Access → Confirm Grant.** Nothing to type. The invitation goes out by itself. If a red box says the grant is blocked, recorded evidence contradicts it (for example too little money, or a transaction already used).
- **Deny → choose a reason → Confirm Deny.** The customer is told automatically in their language.
- A CBE SMS usually does not show the FT reference. Under "Possible SMS", open the receipt and compare the reference before you grant.
- The former detailed form is under **Advanced**.

**Customers who timed out: Support → Timed out → Reopen for review**, then Grant or Deny. Reopening approves nothing. The customer keeps their own fee and does not pay again.

## 3. Rollback

```powershell
cd "C:\Users\naods\Documents\Projects\MS-Trading\Masterclass-enrollment-cloud-staging\apps\worker"
npx wrangler rollback <the version written down in step 1> --config wrangler.staging.round2.jsonc
```

The database needs nothing. Payments already granted stay valid, and reopened cases stay in the queue, where the former form decides them.

## 4. Five-minute acceptance

Use a test Telegram account for 1 to 4, never a customer's case.

1. Set CBE to Manual. Register the test account and send a made-up reference such as `FT26TEST0001`.
2. Support → Review: the four boxes, a green **Grant Access**, a red **Deny**.
3. Deny → "Merchant SMS not received" → Confirm Deny. The bot says verification is delayed and not to pay again.
4. Send the same reference again. It is accepted at once; deny it with "Incorrect transaction reference". Do not grant it: a grant is a real approval and counts as revenue.
5. Support → Timed out: the customers of the CBE failure are listed. Open one whose payment you can see in the merchant statement: Reopen for review → check → Grant Access → Confirm Grant. The page says "Access granted" and then "Invitation: accepted by Telegram".
6. Press Back, open the queue again: the case is gone. Set CBE back to the mode you want.

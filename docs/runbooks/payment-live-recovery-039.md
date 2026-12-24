# MC-039 runbook: CBE hotfix, Android update, influencer switch

For the founder. Nothing here has been run against staging, the VPS, the bank or a phone. Each part can be deployed on its own.

| Part | Commit (`$A` below) | Component | Status |
|---|---|---|---|
| A. CBE hotfix (contains MC-038) | `20696e8` | receipt processor (VPS) and Worker | ready to deploy |
| B. Payment history and truthful counters (contains A, and the customer-retry fix 039C) | `98b3e93` | Worker, then the phone app 0.5.6 | ready to deploy |

The receipt processor is the same in every commit of this table: build it once (A1).

## A. CBE hotfix

### A0. Decide first

1. **Until this is deployed, should CBE be on Manual?** Automatic can still fail as it did on 24 December, and the customer then times out. On the dashboard, CBE verification mode "Manual" sends new CBE payments to your reviewers, who check them against the merchant statement. Recommended if somebody can watch the queue. Telebirr is not affected either way.
2. **Turn off the two testing switches (recommended: yes, both).** They are `"true"` on the live Worker:
   - `DEMO_RESET_ON_START`: when an unpaid customer presses /start and registers again, the enrollment gets a new date. A payment made more than 60 minutes before that date is refused (`outside_payment_window`). So a customer who paid, timed out and pressed /start later is refused although the money arrived. Reproduced locally: refused with the switch on, approved with it off (`docs/evidence/mc-payment-live-recovery-039/01-cbe/demo-reset-effect.txt`).
   - `TEST_RESET_ENABLED`: shows the owner a "Reset all testing data" button, which deletes every customer, claim, credit and invitation record.

   Step A2 contains the command. Skip that command to keep them as they are.

### A1. Receipt processor (VPS) first

On the PC (PowerShell):

```powershell
$Root = "C:\Users\naods\Documents\Projects\MS-Trading"
$A = "20696e8"; $V = "hotfix-039a-$A"
git -C "$Root\Masterclass-enrollment-039" archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" $A
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
```

On the VPS. The running service is not touched until the last command:

```bash
V=hotfix-039a-20696e8
sha256sum ~/ms-trading-$V.tar.gz                         # equals the PowerShell hash
readlink /opt/ms-trading/current                         # expected: /opt/ms-trading/releases/final-037-6f59c9d (the rollback folder)
sudo docker tag ms-trading/receipt-processor:browser ms-trading/receipt-processor:browser-before-039    # the rollback image
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile --target browser -t ms-trading/receipt-processor:browser-$V .
sudo docker tag ms-trading/receipt-processor:browser-$V ms-trading/receipt-processor:browser
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
```

Check:

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker inspect $C --format '{{.State.Health.Status}} restarts={{.RestartCount}}'      # healthy restarts=0 (give it 30 s)
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:browser-$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker logs --tail 30 $C | grep -E "polling|CBE receipt enrichment"                   # "... enrichment ON ..."
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current                           # only after "healthy" and "running"
```

If the processor is away for 3 minutes or more, the Worker switches CBE to Manual by itself (existing rule). Then choose Automatic again on the dashboard.

No setting in `processor.staging.env` changes.

### A2. Worker

```powershell
$Root = "C:\Users\naods\Documents\Projects\MS-Trading"; $Stg = "$Root\Masterclass-enrollment-cloud-staging"
$A = "20696e8"; $CFG = "wrangler.staging.round2.jsonc"
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG              # current version expected: af082efe-fcc3-41a7-8b39-2ea73614cb3e. WRITE IT DOWN: it is the rollback
npx wrangler d1 time-travel info ms-trading-enrollment-staging-round2 --config $CFG     # WRITE DOWN the bookmark: a restore point, just in case
git -C $Stg status --short --untracked-files=no          # must print nothing
git -C $Stg merge --ff-only $A                           # 6f59c9d -> 20696e8; STOP if it is not a fast-forward
git -C $Stg diff --name-only 6f59c9d HEAD -- apps/worker/migrations        # must print nothing (no migration)
```

Decision A0.2, testing switches off (skip this block to keep them on):

```powershell
$P = (Resolve-Path $CFG).Path
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
Copy-Item $P "$env:USERPROFILE\ms-backups\$CFG.before-039a"
$t = [IO.File]::ReadAllText($P) -replace '("(?:DEMO_RESET_ON_START|TEST_RESET_ENABLED)"\s*:\s*)"true"', '$1"false"'
[IO.File]::WriteAllText($P, $t, (New-Object Text.UTF8Encoding $false))
Select-String -Path $P -Pattern 'DEMO_RESET_ON_START|TEST_RESET_ENABLED'   # both "false"
```

Deploy:

```powershell
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-039a
npx wrangler deploy --config $CFG
```

### A3. Check, and recover the customer of 24 December

1. In the bot, `/diagnose` as admin. Line `4b CBE mode` now gives the reason after `automatic_degraded`, for example `(1 receipt(s) being retried)`.
2. The incident's receipt is read again by itself: within about 2 minutes, or one hour after the last failed CBE receipt if there was one. Look at it (read-only, no customer data):

```powershell
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT enrichment_status, verification_status, attempts, last_error, updated_at FROM merchant_transactions WHERE sms_candidate_id = 'sc_cc455biq58n2'"
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT id, status, price_minor, created_at FROM enrollments WHERE id = 'e_m2qvvx48q25a'"
```

   - `enriched` / `corroborated`: the payment is confirmed by the bank's receipt. Ask the customer to press Submit Receipt, choose CBE and type the **same** reference. **No second payment.**
   - `failed` / `response_not_observed`, 3 attempts: send me the log line below. Verify this customer against the merchant statement meanwhile.
   - The enrollment's `created_at` is after `2026-12-24T16:17`: the customer pressed /start (switch A0.2) and will be refused as `outside_payment_window`. Tell me before asking them to try again.
3. On the VPS, for every CBE receipt from now on: `sudo docker logs --since 30m ms-receipts-staging-receipt-processor-1 | grep "CBE enrichment"`

| The line contains | What the bank's site did | What happens next |
|---|---|---|
| `outcome=ok` | receipt read | credit recorded, a waiting claim is matched |
| `request=failed net_error=ERR_…` | the bank connection failed | retried after 30 s, 5 min, 30 min, then up to 3 days; admin alert after the third try |
| `request=not_sent` | the page loaded but never asked for the transaction | two more tries (30 s, 5 min), then final with an alert. Three such receipts in an hour switch CBE to Manual (existing rule) |
| `category=access_challenge`, `http_401`, `http_403` | the bank refused automated access | never retried; CBE goes to Manual |

Other customers still waiting after a CBE timeout (ids and times only):

```powershell
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT p.enrollment_id, max(p.created_at) last_try, count(*) tries FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id WHERE p.provider = 'cbe' AND p.review_reason = 'verification_timeout' AND e.status = 'pending_payment' GROUP BY p.enrollment_id ORDER BY last_try DESC LIMIT 50"
```

### A4. Rollback

Each half on its own. The database needs nothing.

```powershell
npx wrangler rollback <the version written down in A2> --config $CFG      # also brings back the old switch values and removes MC-038
```

```bash
sudo docker tag ms-trading/receipt-processor:browser-before-039 ms-trading/receipt-processor:browser
cd /opt/ms-trading/releases/final-037-6f59c9d
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/final-037-6f59c9d /opt/ms-trading/current
```

### A5. Optional live probe (this contacts the bank: running it is your authorization)

It shows, before switching over, whether the VPS can read a genuine receipt now. Run it after the `docker build` in A1. The link goes into a hidden prompt; the output has statuses, timings and true/false values only.

```bash
cd /opt/ms-trading/releases/$V
read -rs -p 'CBE receipt link: ' CBE_RECEIPT_LINK; echo; export CBE_RECEIPT_LINK
sudo --preserve-env=CBE_RECEIPT_LINK docker run --rm -e CBE_RECEIPT_LINK -e CBE_EXPECTED_RECEIVER_SUFFIX=2065 -e CBE_AUTOMATED_ACCESS_AUTHORIZED=yes \
  --memory=1g --pids-limit=512 --shm-size=256m --read-only --tmpfs /tmp:size=256m --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$PWD/scripts/cbe-browser-probe.mjs:/app/scripts/cbe-browser-probe.mjs:ro" \
  ms-trading/receipt-processor:browser-$V node scripts/cbe-browser-probe.mjs
unset CBE_RECEIPT_LINK
```

## B. Payment history and counters on the merchant phone

No customer payment depends on this part. It shows what the phone did with each payment message, and removes one real delay: a new payment SMS waited behind old retries after a short internet failure.

The two halves work alone. New app with the old Worker: messages are listed, but only as "Received by the server". Old app with the new Worker: works as before. No migration, no new permission.

### B1. Worker first

The same steps as A2 with `$A = "98b3e93"` (skip the testing-switch block if you have already done it) and `--outdir ..\..\dist\worker-staging-039b`. Check: `/devices` in the bot now shows a real "last merchant credit from this phone" and the phone's totals.

### B2. Then the phone

| File | `Masterclass-enrollment-039\apps\android-receiver\releases\MS-Trading-Payment-Receiver-v0.5.6-diagnostic.apk` |
|---|---|
| Size | 2,833,282 bytes |
| SHA-256 | `d49475dcb37e4084405f4ef24c5a44d6d1e586149df0f4ff03894a425ad49b26` |
| Version | 0.5.6-diagnostic, version code 11 (0.5.5 is 10) |
| Signing certificate | the same as 0.5.5: SHA-256 `e359e7d5…4730c6` |

**Never uninstall the app and never clear its data: that would delete the pairing.** If Android offers only that, or says "App not installed", stop and tell me.

1. On the phone, open the app and take a photo of the main screen (device, totals, "Waiting to upload").
2. Check the file on the PC: `Get-FileHash <file> -Algorithm SHA256`.
3. Bring the file to the phone the way you did with 0.5.5, tap it and choose **Update**. Or by USB: `adb install -r <file>`.
4. Open the app. It must show `v0.5.6-diagnostic`, `revision 98b3e93` and, under Device pairing, the same ending as before: `Paired · device …wph98b`.
5. Tap **Sync now**, then **Payment history**. Earlier messages are there too: up to 200 that the server has from this phone, and what 0.5.5 itself recorded in about the last week.

What the words and numbers mean: `docs/runbooks/payment-system-diagnostics.md`, section 3.

### B3. Look at these once

| Look at | Expected | Why |
|---|---|---|
| "About these totals" on the main screen | It says the phone was paired before 0.5.1 | Explains why captured (34) and queued (27) differ: 14 were captured under app 0.4.0, which had no upload counters |
| **Uploads** on the main screen, "found by inbox recovery" | 5 (my inference from the reported totals; 0.5.5 counted it but never showed it) | With 5, the 27 queued messages are fully explained. Another number: tell me |
| **The 3 refused messages** | Listed as "Refused by the server: received before the owner's testing reset" if they are at most about a week old, otherwise only counted. The refusal is final | If one was a real customer's payment, only the merchant statement shows it. Check the days before the reset by hand |
| **The 9 unclear messages** | 7 of them date from app 0.4.0, which told nobody; for the later ones the administrator got a message | They have an amount but were not clearly an incoming payment. Compare those days with the merchant statement |
| `/devices` in the bot | "not forwarded" split by reason | Send me that text if "payment while capture off" is not 0 |

### B4. Way back

- Phone: 0.5.5 can go back over 0.5.6 without losing the pairing, only by USB: `adb install -r -d <the 0.5.5 file>`. Tapping the 0.5.5 file does not work, because Android refuses an older version. Do not uninstall.
- Worker: `npx wrangler rollback <the version written down before B1> --config $CFG`. The new app keeps working with it.

### B5. Only the Samsung can show this

Tested on Android 14 and 17 emulators with fictional messages. Still to be seen on the SM-M135FU with real ones:

1. The update keeps the pairing, and the totals continue.
2. A real Telebirr and a real CBE payment appear in the history within seconds, with the app closed and the screen off for an hour (Samsung's battery setting for the app: **Unrestricted**).
3. Mobile data off, one payment, data on: the message goes out by itself.
4. After restarting the phone, the next payment arrives without opening the app.

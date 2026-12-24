# MC-040 runbook: CBE V2 receipts

For the founder. Nothing here has been run against the VPS, staging or the bank.

**Release commit: `6d3fb6858397`** (MC-040 + MC-040-CLOSURE), built on `5cea75956d73`. The closure changed only the Worker. The receipt processor is identical to the reviewed `d2568400d2e2`, so the VPS steps keep that commit, and an image already built from it stays valid.

| Part | Commit to use |
|---|---|
| Receipt processor (steps 1 to 3) | `d2568400d2e2` |
| Worker (step 4) | `6d3fb6858397` |

| Component | Deploy? | Why |
|---|---|---|
| Receipt processor (VPS) | **Yes** | It reads the new CBE receipts. This alone fixes the defect |
| Worker (Cloudflare) | **Yes, second** | Only for recovery: one more try for receipts that were given up. New payments do not need it |
| Android app, database migration, settings, secrets | **No** | Nothing changed |

**Order:** build on the VPS → test one genuine receipt (step 2) → switch the processor → Worker → choose Automatic → one real payment. Leave CBE on Manual until step 5. Customers keep being served through Grant / Deny in the meantime.

## 1. Build on the VPS (the running service is not touched)

On the PC (PowerShell):

```powershell
$Root = "C:\Users\naods\Documents\Projects\MS-Trading"
$R = "d2568400d2e2"; $V = "cbe-v2-040-$R"
git -C "$Root\Masterclass-enrollment-040" archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" $R
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
```

On the VPS:

```bash
V=cbe-v2-040-d2568400d2e2
sha256sum ~/ms-trading-$V.tar.gz                         # equals the PowerShell hash
readlink /opt/ms-trading/current                         # WRITE IT DOWN: the rollback folder
sudo docker tag ms-trading/receipt-processor:browser ms-trading/receipt-processor:browser-before-040    # the rollback image
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile --target browser -t ms-trading/receipt-processor:browser-$V .
```

## 2. The live test (it contacts the bank: running it is your authorization)

It opens one genuine receipt with the new image and prints only yes/no values, statuses and timings. It has no access to the Worker, the database, Telegram or Mistral, so it cannot approve, credit or send anything. Use a receipt link from an incoming payment SMS.

```bash
cd /opt/ms-trading/releases/$V
read -rs -p 'CBE receipt link: ' CBE_RECEIPT_LINK; echo; export CBE_RECEIPT_LINK
sudo --preserve-env=CBE_RECEIPT_LINK docker run --rm -e CBE_RECEIPT_LINK -e CBE_EXPECTED_RECEIVER_SUFFIX=2065 -e CBE_AUTOMATED_ACCESS_AUTHORIZED=yes \
  --memory=1g --pids-limit=512 --shm-size=256m --read-only --tmpfs /tmp:size=256m --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$PWD/scripts/cbe-browser-probe.mjs:/app/scripts/cbe-browser-probe.mjs:ro" \
  ms-trading/receipt-processor:browser-$V node scripts/cbe-browser-probe.mjs
unset CBE_RECEIPT_LINK
```

**Pass:** all of these.

```
"linkVersion": "v2", "endpointVersion": "v2", "transactionHttpStatus": 200, "validJson": true, "schema": "v2",
"financialSchemaCompatible": true, "issues": [], "errorCategory": null, "cleanedUp": true
```

| Instead you see | Meaning | Do |
|---|---|---|
| `http_401`, `http_403`, `access_challenge` | the bank refuses automated access | **Stop. Do not repeat it.** Stay on Manual and ask CBE |
| `schema_not_recognized`, or `…_missing` in `issues` | the answer looks different from what you showed me | Stay on Manual; send me the whole output (it holds no customer data) |
| `transaction_response_not_observed` or `…_timeout` | the page asked another address | Same. `otherJson` shows where, without the token |
| `receiving_account_mismatch` | the link is of another account | Use a link from a payment **received** on 2065 |

Do not go on unless it passed.

## 3. Switch the receipt processor

```bash
cd /opt/ms-trading/releases/$V
sudo docker tag ms-trading/receipt-processor:browser-$V ms-trading/receipt-processor:browser
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
C=ms-receipts-staging-receipt-processor-1
sleep 30; sudo docker inspect $C --format '{{.State.Health.Status}} restarts={{.RestartCount}}'      # healthy restarts=0
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:browser-$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker logs --tail 30 $C | grep -E "polling|CBE receipt enrichment"                   # "... enrichment ON ... via browser_json ..."
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current                           # only after "healthy" and "running"
```

## 4. Worker

```powershell
$Root = "C:\Users\naods\Documents\Projects\MS-Trading"; $Stg = "$Root\Masterclass-enrollment-cloud-staging"
$R = "6d3fb6858397"; $CFG = "wrangler.staging.round2.jsonc"
cd "$Stg\apps\worker"
git -C $Stg status --short --untracked-files=no          # must print nothing
npx wrangler deployments list --config $CFG              # WRITE DOWN the current version: it is the rollback
git -C $Stg merge --ff-only $R                           # 5cea759 -> 6d3fb68; STOP if it is not a fast-forward
git -C $Stg diff --name-only 5cea75956d73 HEAD -- apps/worker/migrations apps/android-receiver     # must print nothing
npm ci --prefix $Stg
npx wrangler deploy --dry-run --config $CFG              # expected about 1506 KiB / gzip 336 KiB, no error
npx wrangler deploy --config $CFG
```

## 5. Look first, then choose Automatic

Read-only overview: the mode, all receipts by state, what each unresolved receipt needs, and the enrollments still waiting. No names or references are shown.

```powershell
$Q = "$Root\Masterclass-enrollment-040\docs\evidence\mc-cbe-v2-receipt-compatibility-040\06-recovery-queries.sql"
Get-Content $Q | Where-Object { $_ -like 'SELECT*' } | ForEach-Object { npx wrangler d1 execute DB --remote --config $CFG --command $_ }
```

Then, on the dashboard, set the CBE verification mode to **Automatic**. This is your authorization for two things:

- New CBE payments are verified automatically again.
- Receipts that failed before are read again, **one at a time**. Those still waiting continue; those given up get exactly one more try, whatever it answers. Reading a receipt approves nobody: it records the payment the merchant SMS already reported.

Cases that are with a reviewer stay with the reviewer. SMS texts, and with them the links, are deleted after 7 days: receipts from 24 December can be read until 31 December, later only by Grant.

## 6. Check

1. VPS: `sudo docker logs --since 30m ms-receipts-staging-receipt-processor-1 | grep "CBE enrichment"` shows `error=none api=v2 … outcome=ok`.
2. The bank's time is read as Addis Ababa time. Compare the two times; they should be minutes apart. **If they differ by about 3 hours, set CBE to Manual and tell me** (payments would then be refused, never wrongly approved):

```powershell
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT id, verification_status, sms_received_at, transaction_at FROM merchant_transactions WHERE extraction_source LIKE 'json%' ORDER BY updated_at DESC LIMIT 5"
```

3. Ask one customer whose CBE payment timed out to press **Try again** and send the **same** reference. They are approved and get the invitation. **No second payment.**
4. One new real CBE payment of 3,150 ETB: approved by itself, one invitation.

Only after 1 to 4 is automatic CBE verification really back. If three receipts fail within an hour, the system goes back to Manual by itself, as before.

## 7. Rollback

First set CBE to Manual. The database needs nothing.

```bash
sudo docker tag ms-trading/receipt-processor:browser-before-040 ms-trading/receipt-processor:browser
OLD=<the folder written down in step 1>
cd $OLD
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
sudo ln -sfn $OLD /opt/ms-trading/current
```

```powershell
npx wrangler rollback <the version written down in step 4> --config $CFG
```

Each half can go back on its own. Payments already verified stay valid. A receipt that is in its extra try (`final_retry`) is harmless to the older Worker: it follows that version's own retry limit (nine at most).

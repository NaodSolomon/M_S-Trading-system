# Payment performance finalization (033): deployment, rollback and founder acceptance

This runbook is for the founder, who operates it.

- **What changes:**
  - the Cloudflare Worker;
  - the receipt processor (browser image);
  - one additive, index-only migration, `0018_lookup_indexes.sql`, with three `CREATE INDEX IF NOT EXISTS` and no data or column change. Its measured benefit is in the report §6.
  - There is **no new Worker variable**.
- **Order:** migration 0018, then the Worker, then the processor, in the same session. 0018 is harmless to the running Worker, so it can be applied any time before. Each works with the other's previous version (the 033 processor sends one extra header that an older Worker ignores; an older processor simply leaves the new "processor retrieval" line at `unknown`).
- **Never:** print a receipt link, token, account, name or SMS body. Stop at any 401, 403, challenge page or login from CBE: keep Manual on and do not retry or work around it.

## 0. New settings at a glance

| Where | Name | Values | Default | Meaning |
|---|---|---|---|---|
| Processor env | `CBE_RETRIEVAL_CONCURRENCY` | 1–4 | 1 | Official receipts read at the same time. Independent of `RECEIPT_PROCESSOR_CONCURRENCY` (screenshots). Anything else: the processor refuses to start. |
| Processor env | `CBE_BROWSER_MODE` | `persistent`, `per_receipt` | `persistent` | One Chromium kept running, with a fresh empty context per receipt. `per_receipt` restores the pre-033 behaviour without a new image. |
| Dashboard (owner) | CBE verification mode | Automatic / Manual | today's value | Stored in D1 settings (`manual_cbe`, `cbe_mode_requested`, `cbe_auto_hold`). No redeploy, no restart, no secret change. |

Everything else stays exactly as it is today:
- Worker: `AUTO_MATCH_CBE_ENABLED=true`, `AUTO_MATCH_TELEBIRR_ENABLED=true`, `OUTBOX_REQUEST_BATCH=50`, `OUTBOX_SCHEDULED_BATCH=50`, `PDF_RECEIPT_ENABLED=false`, `SMS_CANDIDATE_RETENTION_DAYS=30`, `EMAIL_MODE=gmail`, `INFLUENCER_REPORT_MODE=per_payment`.
- VPS: `CBE_RECEIPT_ENRICHMENT=on`, `CBE_RECEIPT_JSON=on`, `CBE_RECEIPT_RETRIEVAL=browser_json`, `CBE_AUTOMATED_ACCESS_AUTHORIZED=yes`, `RECEIPT_PROCESSOR_CONCURRENCY=2`, `MANAGED_OCR=mistral`, `MANAGED_OCR_BUDGET_MODE=unlimited`.
- Unchanged too: Gmail credentials, merchant phone pairing, the staging database and the image target `browser`.

## 1. Inspect the branch and run the local demo (read-only)

```powershell
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
$B    = "feature/mc-payment-performance-finalization-033"
cd $Repo
git log --oneline -5 $B
git diff --stat fix/mc-support-dashboard-final-stability-032..$B -- apps services deploy
npm run demo:032          # the fictional demo world with the 033 page at http://localhost:8032 (Ctrl+C to stop; run again to reset)
```

## 2. Before you start (read-only, staging)

```powershell
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$CFG  = "wrangler.staging.round2.jsonc"     # round-2 staging only; never the archived 1a663198-… database
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG | Select-Object -First 3      # WRITE DOWN the current version id as $Prev
Select-String -Path $CFG -Pattern 'AUTO_MATCH_CBE_ENABLED|AUTO_MATCH_TELEBIRR_ENABLED|OUTBOX_REQUEST_BATCH|OUTBOX_SCHEDULED_BATCH|PDF_RECEIPT_ENABLED|SMS_CANDIDATE_RETENTION_DAYS|EMAIL_MODE|INFLUENCER_REPORT_MODE'
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT key, value FROM settings WHERE key IN ('manual_cbe','auto_match','receipt_processor_seen_at')"
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) jobs, (SELECT count(*) FROM merchant_transactions WHERE enrichment_status IN ('pending','processing')) cbe_waiting, (SELECT count(*) FROM payment_claims WHERE status IN ('pending','review')) open_claims"
```

The `Select-String` output must still show `AUTO_MATCH_CBE_ENABLED` = `true`. 033 does not touch the staging config file.

## 3. Back up, fast-forward, dry run, deploy the Worker

```powershell
git -C $Stg status --short                     # must print nothing
git -C $Stg merge --ff-only $B                 # stop if this is not a fast-forward
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations   # must print exactly apps/worker/migrations/0018_lookup_indexes.sql
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
Copy-Item "$Stg\apps\worker\$CFG" "$env:USERPROFILE\ms-backups\$CFG.before-033"
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-033-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler d1 migrations list DB --remote --config $CFG       # expect only 0018_lookup_indexes.sql pending; STOP if anything else is listed
npx wrangler d1 migrations apply DB --remote --config $CFG      # three CREATE INDEX IF NOT EXISTS; seconds on staging-sized tables
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('enrollments_participant','sms_candidates_credit','payment_claims_enrollment')"   # 3 rows
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-033
npx wrangler deploy --config $CFG              # only after the founder's approval
```

## 4. The browser processor (VPS)

Keep the running browser image as the rollback image, then build the 033 browser image from the exact commit.

```powershell
cd $Repo
$V = "final-033-" + (git rev-parse --short $B)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" $B
# copy the archive to the VPS home directory (scp or your usual tool)
```

```bash
V=final-033-xxxxxxx                                    # the value printed above
sudo docker tag ms-trading/receipt-processor:browser ms-trading/receipt-processor:browser-before-033   # rollback image; never delete it
P=$(readlink /opt/ms-trading/current); echo "$P"       # write down: the release folder to roll back to
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile --target browser -t ms-trading/receipt-processor:browser-$V .
F=/opt/ms-trading/shared/processor.staging.env
sudo cp -p $F $F.before-033
grep -q '^CBE_RETRIEVAL_CONCURRENCY=' $F || echo 'CBE_RETRIEVAL_CONCURRENCY=1' | sudo tee -a $F >/dev/null     # Profile A
grep -E '^(CBE_RECEIPT_ENRICHMENT|CBE_RECEIPT_JSON|CBE_RECEIPT_RETRIEVAL|CBE_AUTOMATED_ACCESS_AUTHORIZED|CBE_RETRIEVAL_CONCURRENCY|CBE_BROWSER_MODE|RECEIPT_PROCESSOR_CONCURRENCY|MANAGED_OCR|MANAGED_OCR_BUDGET_MODE)=' $F
sudo docker tag ms-trading/receipt-processor:browser-$V ms-trading/receipt-processor:browser
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
```

Always pass **both** compose files. Without `compose.browser.yaml`, the default image has no Chromium.

### Check readiness (counts and states only)

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker inspect $C --format '{{.Config.Image}} {{.State.Health.Status}}'    # ms-trading/receipt-processor:browser healthy
sudo docker logs --tail 20 $C | grep -E "polling|CBE"                          # "CBE receipt enrichment ON (1 retrieval slot, persistent browser; ...)"
sudo docker exec $C node -e "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/ready').then(r=>r.json()).then(h=>console.log(JSON.stringify({ready:h.ready,slots:h.concurrency,cbe:h.cbeEnrichment})))"
sudo docker stats --no-stream $C                                               # write down CPU % and MEM USAGE idle, then during a receipt
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current               # only after "healthy" and "ready": true
```

The `cbe` block shows:
- `concurrency`, `browser` (`persistent`), and `jobs` (leased, done, failed);
- `smsToLeaseMs`, the time from SMS recorded to retrieval start;
- `pool`: `browserStarts`, `browserCrashes`, `launchFailures`, `launchBackoff`, `browserRecycles`, `contextCleanupFailures`, `browsersAlive`, `active`/`peakActive`, `coldMs`, `warmMs` (p50, p95, max) and outcomes by category.

## 5. Deployment profiles for the current VPS (2 vCPU, 3.7 GiB, browser container 1.5 GiB / 1 CPU)

| Profile | Settings | When |
|---|---|---|
| **A: conservative (start here)** | `CBE_RETRIEVAL_CONCURRENCY=1`, `RECEIPT_PROCESSOR_CONCURRENCY=2`, `CBE_BROWSER_MODE=persistent` | First live acceptance. One Chromium, one context at a time. |
| **B: improved** | `CBE_RETRIEVAL_CONCURRENCY=2`, the rest as A | Only after A has run real receipts and `docker stats` during two simultaneous receipts stays under about 1.1 GiB and CPU is not pinned at 100% for long. |
| **C: campaign** | Same as B. Do not go to 3–4 on this VPS. | 3–4 is allowed by the code for a larger host only, after CBE confirms that the request rate is acceptable. Telebirr needs nothing from this profile: it never waits for the browser. |

- **Upgrade trigger:** consider a larger host only when `/diagnose` line 4b shows receipts waiting for longer than a few minutes during real traffic, or `docker stats` shows memory near the 1.5 GiB limit. No purchase is authorized by this release.
- **Revert any profile:** set the value back in `$F`, then run the compose command above. Queued work stays in D1 and is leased again.

## 6. Founder live acceptance checklist (staging)

Each step uses real phones and small genuine payments. Record the result and time next to each one.

1. **Telebirr unchanged:** pay, send the screenshot, and expect the invitation within the usual time. `/diagnose` line 9b shows Telebirr p50/p95.
2. **CBE automatic, typed reference:** pay to the client's merchant account (not a personal receipt), then type the FT.
   - Expect approval without a reviewer.
   - On the VPS, `cbe.pool.warmMs` appears from the second receipt on: the browser was reused.
3. **CBE automatic, screenshot:** as step 2, but send the screenshot instead of typing the reference.
4. **Two CBE payments back to back:** only one browser start (`browserStarts` stays 1) and `contextCleanupFailures` stays 0.
5. **Mode switch to Manual on the dashboard (owner):**
   - New CBE payments wait in the manual queue.
   - Telebirr still approves automatically.
   - The audit shows `manual_cbe_on`.
6. **Back to Automatic:** the strip shows "Automatic verification, operational" once a real receipt has been read. If it says "Manual fallback", read the reason shown.
7. **Fallback check (do not provoke the bank):** stop the processor container for 4 minutes (`sudo docker stop $C`).
   - Expect "Manual fallback (receipt processor disconnected)" and one admin alert.
   - Start it again (`sudo docker start $C`).
   - Automatic does **not** come back by itself: press Automatic. That is the intended behaviour.
8. **Dashboard:**
   - Opening a case shows only that case. Back to queue returns to the same place.
   - A typed SMS ID shows its exact status.
   - Expired SMS text says "Text expired".
   - About 7 h 45 min after sign-in, a session warning appears.
9. **Real devices:** repeat step 8 on Samsung Chrome and on iPhone Safari. The agent tested emulated viewports only.

## 7. Rollback

**Worker:**

```powershell
cd "$Stg\apps\worker"
npx wrangler rollback $Prev --config $CFG
```

- The 0018 indexes can stay: the older Worker uses them too, and they change no data. To remove them anyway:
  `npx wrangler d1 execute DB --remote --config $CFG --command "DROP INDEX IF EXISTS enrollments_participant; DROP INDEX IF EXISTS sms_candidates_credit; DROP INDEX IF EXISTS payment_claims_enrollment"`.
  Leave the `d1_migrations` row alone.
- The new settings keys stay and are ignored by the older Worker.
- If Manual was in effect when you rolled back, the older Worker keeps it. Switch it with the older dashboard control.

**Processor, without a new image:**

```bash
sudo sed -i 's/^CBE_BROWSER_MODE=.*//' $F && echo 'CBE_BROWSER_MODE=per_receipt' | sudo tee -a $F >/dev/null
```

Then recreate with the same two-file compose command.

**Processor, to the previous image:**

```bash
sudo cp -p $F.before-033 $F
sudo docker tag ms-trading/receipt-processor:browser-before-033 ms-trading/receipt-processor:browser
cd $P
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
sudo ln -sfn $P /opt/ms-trading/current
```

Queued receipts, the state volume, the Mistral usage ledger and the secrets are untouched by every rollback.

## 8. Repeat the local measurements

```powershell
cd $Repo
npm run bench:033                                   # browser pool at concurrency 1/2/4 vs per-receipt (mock site)
$env:LOAD_033 = '1'; $env:LOAD_OUT = 'docs/evidence/mc-payment-performance-finalization-033/06-measurements/load-033'
npm run load:campaign -- -t 033; Remove-Item Env:LOAD_033, Env:LOAD_OUT   # mixed-provider campaign (mocks)
npm run evidence:033                                # dashboard screenshots
node tests/evidence/payment-performance-033/summarize.mjs   # tables into 06-measurements/SUMMARY.md
```
Add `$env:LOAD_SCALE = 'quick'` for a shorter campaign run. The bench writes to `06-measurements/`; the campaign writes to the `LOAD_OUT` folder (without it, to `docs/reports/load-029`).

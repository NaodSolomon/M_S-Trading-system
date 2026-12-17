# Final integration and live reliability (034A): deployment, recovery, testing reset, rollback

This runbook is for the founder, who operates it. It **supersedes** `payment-performance-finalization-033.md` and `android-sms-recovery-034.md` for deploying this release. Those two stay as background.

Report: `docs/reports/MC-FINAL-INTEGRATION-AND-LIVE-RELIABILITY-034A.md`.

- **Release:** branch `fix/mc-final-integration-and-live-reliability-034a`. Use the commit printed by `git log -1` (see §1).
- **What deploys:**
  - migration `0018_lookup_indexes.sql` (3 indexes, no data change);
  - the Worker;
  - the browser receipt processor (new image);
  - Android **0.5.2** (versionCode 7).
- **Order:** back up → migration 0018 → Worker → processor → APK → recovery → acceptance.
- **Never:**
  - paste SMS text, account numbers, receipt links, tokens or pairing codes into chat, tickets or logs;
  - edit payment tables by hand;
  - uninstall the merchant app;
  - retry or work around a CBE 401/403/challenge.

## 0. Settings

| Where | Name | Value for this release | Default if absent |
|---|---|---|---|
| Processor | `CBE_RETRIEVAL_CONCURRENCY` | **1** | 1 |
| Processor | `RECEIPT_PROCESSOR_CONCURRENCY` | **2** (unchanged) | 1 |
| Processor | `CBE_BROWSER_MODE` | **persistent** | persistent |
| Worker | `TEST_RESET_ENABLED` | `true` on round-2 staging only if you want Testing tools; **never** in production | off |
| D1 setting | `test_reset_database` = `authorized` | staging only, set by hand (§9) | absent = refused |

Unchanged and to be kept:
- **Worker:** `AUTO_MATCH_CBE_ENABLED=true`, `AUTO_MATCH_TELEBIRR_ENABLED=true`, `OUTBOX_REQUEST_BATCH=50`, `OUTBOX_SCHEDULED_BATCH=50`, `PDF_RECEIPT_ENABLED=false`, `SMS_CANDIDATE_RETENTION_DAYS=30`, `EMAIL_MODE=gmail`, `INFLUENCER_REPORT_MODE=per_payment`, `MERCHANT_SMS_SENDERS=CBE:cbe,127:telebirr`.
- **VPS:** `CBE_RECEIPT_ENRICHMENT=on`, `CBE_RECEIPT_JSON=on`, `CBE_RECEIPT_RETRIEVAL=browser_json`, `CBE_AUTOMATED_ACCESS_AUTHORIZED=yes`, `MANAGED_OCR=mistral`, `MANAGED_OCR_BUDGET_MODE=unlimited`.
- **Also unchanged:** Gmail credentials, the staging database, the image target `browser` and the compose browser override.

## 1. Inspect the release and capture the current state (read-only)

```powershell
$Fix = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-android-fix"
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$B   = "fix/mc-final-integration-and-live-reliability-034a"
$CFG = "wrangler.staging.round2.jsonc"            # round-2 staging; never the archived 1a663198-… database
git -C $Fix log --oneline -6 $B                   # write down the top commit
git -C $Fix diff --stat a1c1320 $B -- apps services deploy
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG | Select-Object -First 3        # WRITE DOWN the current version id as $Prev
Select-String -Path $CFG -Pattern 'ENVIRONMENT|AUTO_MATCH|OUTBOX_|PDF_RECEIPT|SMS_CANDIDATE_RETENTION|EMAIL_MODE|INFLUENCER_REPORT_MODE|DEMO_RESET_ON_START|TEST_RESET_ENABLED|MERCHANT_SMS'
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) jobs, (SELECT count(*) FROM merchant_transactions WHERE enrichment_status IN ('pending','processing')) cbe_waiting, (SELECT count(*) FROM payment_claims WHERE status IN ('pending','review')) open_claims, (SELECT count(*) FROM allocations) allocations"
```

Collect the incident evidence too: send `/devices` as admin and keep the full reply for `d_pa55edfu72xq` and `d_nsagxkwph98b`. The "not forwarded" counters decide which hypothesis in the report is true.

## 2. Back up

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
Copy-Item "$Stg\apps\worker\$CFG" "$env:USERPROFILE\ms-backups\$CFG.before-034a"
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-034a-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
```

## 3. Migration 0018 and the Worker

```powershell
git -C $Stg status --short                                   # must print nothing
git -C $Stg fetch $Fix "${B}:${B}"
git -C $Stg merge --ff-only $B                               # STOP if this is not a fast-forward
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations   # exactly apps/worker/migrations/0018_lookup_indexes.sql
npx wrangler d1 migrations list DB --remote --config $CFG    # only 0018 pending; STOP if anything else is listed
npx wrangler d1 migrations apply DB --remote --config $CFG
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('enrollments_participant','sms_candidates_credit','payment_claims_enrollment')"   # 3 rows
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-034a
npx wrangler deploy --config $CFG
```

The merge does not change `wrangler.staging.round2.jsonc`. Your live values stay as they are.

## 4. Browser receipt processor (VPS)

```powershell
cd $Fix
$V = "final-034a-" + (git rev-parse --short $B)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" $B
# copy the archive to the VPS home directory
```

```bash
V=final-034a-xxxxxxx                                    # the value printed above
sudo docker tag ms-trading/receipt-processor:browser ms-trading/receipt-processor:browser-before-034a   # rollback image; keep it
P=$(readlink /opt/ms-trading/current); echo "$P"         # write down: release folder to roll back to
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile --target browser -t ms-trading/receipt-processor:browser-$V .
F=/opt/ms-trading/shared/processor.staging.env
sudo cp -p $F $F.before-034a
grep -q '^CBE_RETRIEVAL_CONCURRENCY=' $F || echo 'CBE_RETRIEVAL_CONCURRENCY=1' | sudo tee -a $F >/dev/null
grep -q '^CBE_BROWSER_MODE=' $F || echo 'CBE_BROWSER_MODE=persistent' | sudo tee -a $F >/dev/null
grep -E '^(CBE_RECEIPT_ENRICHMENT|CBE_RECEIPT_JSON|CBE_RECEIPT_RETRIEVAL|CBE_AUTOMATED_ACCESS_AUTHORIZED|CBE_RETRIEVAL_CONCURRENCY|CBE_BROWSER_MODE|RECEIPT_PROCESSOR_CONCURRENCY|MANAGED_OCR|MANAGED_OCR_BUDGET_MODE)=' $F
sudo docker tag ms-trading/receipt-processor:browser-$V ms-trading/receipt-processor:browser
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
```

Always pass **both** compose files. Without `compose.browser.yaml`, the default image has no Chromium.

**Readiness** (counts and states only):

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker inspect $C --format '{{.Config.Image}} {{.State.Health.Status}}'     # ms-trading/receipt-processor:browser healthy
sudo docker logs --tail 20 $C | grep -E "polling|CBE"                           # "CBE receipt enrichment ON (1 retrieval slot(s), persistent browser; ...)"
sudo docker exec $C node -e "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/ready').then(r=>r.json()).then(h=>console.log(JSON.stringify({ready:h.ready,slots:h.concurrency,cbe:h.cbeEnrichment})))"
sudo docker stats --no-stream $C
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current                # release pointer: only after healthy and ready:true
```

Do not raise `CBE_RETRIEVAL_CONCURRENCY` above 1 until real receipts have been read and `docker stats` with two receipts at once stays under about 1.1 GiB (033 profile B). Never above 2 on this VPS.

## 5. Android 0.5.2 (update in place; never uninstall)

- **APK:** `C:\Users\naods\Documents\Projects\Masterclass-enrollment-android-fix\apps\android-receiver\app\build\outputs\apk\production\debug\app-production-debug.apk`
- **Version:** 0.5.2, versionCode 7, 2,589,654 bytes.
- **SHA-256:** `188b2333844ee4469e9b11e6b00f1e0be7c6030792c2766e4e10fcb458e8fe48`

```powershell
cd "$Fix\apps\android-receiver"
$env:ANDROID_HOME = "G:\Android\SDK"
.\gradlew.bat :parser:test :app:assembleProductionDebug          # only if you rebuild (the checksum then changes)
G:\Android\SDK\build-tools\36.0.0\apksigner.bat verify --print-certs app\build\outputs\apk\production\debug\app-production-debug.apk
#   Signer certificate SHA-256 MUST be e359e7d55681e21c0422d44abc3a3a985ab3d82b5592942c49117d44544730c6 (same as the installed 0.5.0)
Get-FileHash app\build\outputs\apk\production\debug\app-production-debug.apk -Algorithm SHA256
```

Install over the current app: `adb install -r app-production-debug.apk`, or copy it to the phone and choose "Update".
- The header must show **v0.5.2**.
- "Device pairing" must still show `…xph98b`.
- It must not ask to pair again.

## 6. Recover the 17 Dec messages (no new transfer)

1. On the phone, tap **Sync now**. "Merchant account link" reads **Telebirr NOT linked** for `d_nsagxkwph98b`; that is expected.
2. Tap **Recover missed payment messages**, read the dialog, tap **Recover**, and allow **SMS** when Android asks. The result shows counts only.
   - **Expected:** both messages recovered. The exact wordings pass the phone screen; this is tested in `ProductionWording034ATest`.
   - **"No message from the authorized senders in the recovery window":** the SMS is older than 7 days, older than the current capture consent, or not from `127`/`CBE`. Use the manual statement path (step 6).
3. In Telegram, send `/sms_candidates`. You should see:
   - **Telebirr:** a candidate with 3,150 ETB and its transaction number, at its original arrival time.
   - **CBE:** a candidate with 3,150 ETB, account …2065, "reference missing". This is normal for CBE: the FT comes from the official receipt.
4. **Telebirr:** first check the payment in the merchant statement (time, amount, transaction number), then link the phone (§7). The credit is recorded at once.
5. **CBE:** no link is needed. The receipt is read automatically (Automatic mode), or by a reviewer in the manual queue (Manual mode).
   - `/diagnose` line 4b shows the receipt queue.
   - A credit appears only when the official receipt agrees with the SMS on amount and receiving account and the status is successful.
6. The customers' earlier attempts stay **verification_timeout**: late evidence never approves an expired attempt. Each customer taps **Submit Receipt Again** and sends the **same** reference, and is approved at once. **Nobody pays a second time.**
   - If recovery cannot produce a candidate, use the manual CBE desk or the statement check per `payment-verification.md`.

## 7. Link the re-paired phone (audited, per device)

```text
/associate                                                   # lists phones and usable captured messages
/associate sc_<id> telebirr merchant app 17 Dec 13:44 3150 ETB ref …<last 4> checked by <you>
/devices                                                     # d_nsagxkwph98b: telebirr account link active
/revoke_device d_pa55edfu72xq                                # old pairing; its history is kept
```

- **If the only copy of a message was captured by the OLD phone**, the new phone's recovery answers "duplicate" and creates no second candidate. That is the cross-device dedupe working. Link the new phone with **one fresh small Telebirr test payment** received by the new phone, then use its candidate in `/associate`. The test payment becomes an available credit that no claim will match.
- Never copy keys or transfer a link by model, SIM or label. Never edit the database by hand.
- **"An unfinished link to another account exists":** `node scripts/merchant-association.mjs list`, then `... revoke --id ma_… --reason "replaced by d_nsagxkwph98b" --by <you>`. Review the printed SQL, then run it with `npx wrangler d1 execute DB --remote --config $CFG --file <saved.sql>`.

## 8. Founder acceptance checklist (real phone, real services)

Record pass or fail and the time for each. Nothing below has been run by the agent.

| # | Check | Pass when |
|---|---|---|
| 1 | Install 0.5.2 over 0.5.0/0.5.1 | v0.5.2, same `…xph98b`, no re-pair, queue unchanged |
| 2 | Recover the 17 Dec Telebirr SMS | one candidate at the original time (§6) |
| 3 | Recover the 17 Dec CBE SMS | one candidate and one merchant transaction; no second copy on a second run |
| 4 | Backend candidates | `/sms_candidates` shows both, amounts 3,150, no FT invented for CBE |
| 5 | Secure link | `/associate` with checked evidence; `/devices` shows the link on `…xph98b` |
| 6 | CBE official JSON | `/diagnose` 4b: receipt read. The credit carries an FT, 3,150 ETB, account …2065 and a successful status. Note the time from SMS to credit. |
| 7 | Existing payments without a second transfer | each customer resubmits the same reference and is approved once |
| 8 | No duplicates | one entitlement, one commission (Kmoney only), one invitation per enrollment |
| 9 | Manual CBE fallback | switch to Manual: CBE waits in the desk while Telebirr stays automatic. Stopping the processor for 4 min triggers the fallback and one alert. Automatic needs your press. |
| 10 | Fresh Telebirr and CBE payments | small genuine payments, screen on and screen off; captured and credited within a minute |
| 11 | Network outage | airplane mode 2 min during a payment: the item waits, then uploads |
| 12 | Phone restart | one more payment captured without opening the app |
| 13 | Browser timings | `/ready` cbe.pool: `coldMs` once, then `warmMs` on later receipts; `browserStarts` stays 1 |
| 14 | Invitation ownership | the link works only for the paying account |
| 15 | Gmail | the affiliate report reaches the test recipient once per payment |
| 16 | Dashboard on Samsung Chrome and iPhone Safari | queue, workspace, lookup, session warning |
| 17 | Testing reset (staging) | §9: preview, cancel (nothing changes), reset; payments and devices unchanged |
| 18 | Production reset impossible | §10: refused on a production deployment even by a hand-made request |
| 19 | Constraints active | §10 query unchanged before and after |
| 20 | Samsung battery | app Battery = Unrestricted; not in Sleeping or Deep sleeping apps |

## 9. Testing tools (repeat the registration journey)

These tools are for repeating the registration journey with your existing Telegram test accounts.
- **What it clears:** language, recorded source, link attribution, unfinished questions and conversation steps.
- **What it keeps:** claims, credits, allocations, commissions, invitations, entitlements, merchant SMS, devices, account links, settings and the audit log. They are never deleted.
- **Unpaid enrollment:** kept and re-priced when you complete registration again.
- **Paid account:** only replays the conversation, and only when reset individually. The payment, entitlement and access stay, and the used reference stays used.

To enable it on round-2 staging:

```powershell
# 1) in $CFG, under vars: "TEST_RESET_ENABLED": "true"   (ENVIRONMENT is already "test"), then:
npx wrangler deploy --config $CFG
# 2) mark this database as a testing database (once; a deliberate act, not available in the dashboard):
npx wrangler d1 execute DB --remote --config $CFG --command "INSERT INTO settings (key, value) VALUES ('test_reset_database', 'authorized') ON CONFLICT (key) DO UPDATE SET value = 'authorized'"
```

To use it:
1. Open a **new** `/dashboard` link from the bot. The tools need a sign-in within the last 15 minutes.
2. Go to **Testing tools**. All five conditions must show ✓:
   - environment `test`;
   - the flag;
   - the database marker;
   - signed in as owner;
   - a recent sign-in.
3. Enter a Telegram user ID and press **Preview reset of this account**, or press **Preview reset of all eligible test accounts**. The preview lists each account type with its count. "All" skips paid accounts and accounts whose claim or receipt is being verified.
4. Press **Cancel** to change nothing, or **OK** to reset. If anything changed since the preview, nothing is done and you are asked to preview again. Each run is audited (`test_reset`, `test_reset_run`).
5. On the phone, send `/start`.

Notes:
- **`DEMO_RESET_ON_START=true`** is still in the round-2 config. Every `/start` already runs the same non-financial reset for the person who sends it. Keep it or switch it off; Testing tools work either way.
- **Fresh accounts** are never needed. To test with a brand-new identity, use another Telegram account.
- **For a full clean start, use "Reset all testing data"** (034B, below).

### 9a. Reset all testing data (034B)

You decided that round-2 is a testing database and that every new payment test uses a fresh transfer. This action clears all testing activity in one step.

- **Gates:** the same five gates as above, re-checked by the server.
- **Confirmation:** a dialog lists the record counts first.
- **Deleted:**
  - participants, enrollments, conversation and bot state (`bot_conversations`, `bot_flows`, `bot_prompts`);
  - payment claims, receipt jobs and their OCR results;
  - merchant SMS (`sms_candidates`), merchant transactions (CBE enrichment jobs and results), credits and credit observations;
  - allocations, entitlements, invites and joins;
  - commission earnings, influencer report records and manual verifications;
  - support tickets, messages and drafts;
  - attribution corrections, all outbox notifications and rate-limit counters;
  - the per-customer settings (`demo_replay:*`, `demo_choice:*`, `intro_video:*`, `enrollment_reselect:*`).
  - Freeing the claims and credits frees every previously used transaction reference.
- **Kept:**
  - devices and pairing keys, device nonces and diagnostics, merchant account links;
  - campaigns, prices and affiliates;
  - every other setting (auto-match, CBE mode, the testing marker, admin menus, processor status);
  - dashboard logins and sessions (you stay signed in);
  - Telegram update ids;
  - the append-only audit log, which records the reset as `test_data_reset` with the deleted counts;
  - the schema, indexes, constraints and triggers.
- **How the history guards are handled:** `commission_earnings`, `manual_verifications` and `attribution_corrections` normally refuse deletion. The reset drops those three guard triggers, deletes and recreates each from its own stored definition, all inside one atomic batch. If any step fails, nothing changes.
- **Fresh session:** the reset time is stored as `test_reset_at`.
  - Any merchant SMS whose SMS time is before it is refused with `before_test_reset`. That covers one still queued on the phone or recovered from its inbox. The phone then drops it from its queue.
  - SMS received after the reset are processed normally.
  - A receipt or CBE result that the processor was still working on finds no job row and is refused (`not_leased`). Nothing is recreated.
  - The phone's own SMS inbox is never touched.
- **Not changed outside the database:** Telegram is not contacted, so earlier test members stay in the private group, and invitation links already created stay valid until they expire or you revoke them.

Use it:
1. Make sure nobody is mid-payment-test. A customer tapping a button during the reset may get an error and must press `/start` again.
2. Open a **new** `/dashboard` link from the bot, then go to **Testing tools**, then **Reset all testing data**. Read the counts and press **OK**.
3. The page shows "Done" and the new **Last full reset** time. Customers, Payments and the Support desk are now empty. Merchant devices still show as connected.
4. Before the next group-admission test, in Telegram:
   - remove the earlier test accounts from the private group (group, then Members, then Remove);
   - optionally revoke old invite links (group, then Invite links).
   - Otherwise an account that is still a member sees the group without going through the join request.
5. On the test phone: `/start`, choose a language, register and pay with a **new** transfer.

Verify the reset from the command line if you wish (read-only):

```powershell
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT (SELECT count(*) FROM participants) participants, (SELECT count(*) FROM incoming_credits) credits, (SELECT count(*) FROM devices WHERE status='active') devices, (SELECT count(*) FROM merchant_account_associations WHERE status='active') links, (SELECT value FROM settings WHERE key='test_reset_at') reset_at"
```

Undo: none. Take the D1 backup in §2 first if you may want the old test data back (Time Travel: `npx wrangler d1 time-travel restore`).

## 10. Production configuration (pre-launch checklist)

- `TEST_RESET_ENABLED` absent or `false`, and `DEMO_RESET_ON_START` absent or `false`. `/health` names either if it is set in production.
- `ENVIRONMENT=production`. Testing tools are then refused by the server: `POST /dashboard/api/testing/reset` answers 403 even when built by hand, and the page hides the item.
- Do **not** create the `test_reset_database` setting in the production database. Check:
  `npx wrangler d1 execute DB --remote --config <prod cfg> --command "SELECT count(*) FROM settings WHERE key = 'test_reset_database'"` returns 0.
- Constraints and indexes are still present. Run this before and after any change; the list must be unchanged:
  `npx wrangler d1 execute DB --remote --config <cfg> --command "SELECT type, name FROM sqlite_master WHERE type IN ('index','trigger') ORDER BY name"`.
- Telegram access restrictions as you intend for production (`MASTERCLASS_CHAT_ID`, join-request mode), unchanged by this release.

## 11. Rollback

**Worker:** `npx wrangler rollback $Prev --config $CFG`.
- The 0018 indexes can stay.
- The new settings keys are ignored by older Workers.
- Testing tools disappear with the rollback.

**Processor, without a new image:** set `CBE_BROWSER_MODE=per_receipt` in `$F` and recreate with the two-file compose command.

**Processor, previous image:**

```bash
sudo cp -p $F.before-034a $F
sudo docker tag ms-trading/receipt-processor:browser-before-034a ms-trading/receipt-processor:browser
cd $P
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
sudo ln -sfn $P /opt/ms-trading/current
```

**APK:** a downgrade needs `adb install -r -d <older apk>`.
- A phone paired on 0.5.0 keeps its key in both directions.
- A phone re-paired on 0.5.1/0.5.2 may hold its key under the second alias, which 0.5.0 cannot use. Re-pair after downgrading, then repeat §7.

Every rollback leaves these untouched: queued receipts, the processor state volume, the Mistral usage ledger, secrets, payments and the audit log.

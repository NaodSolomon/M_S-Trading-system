# MC-ANDROID-RECEIVER-FINAL-RELIABILITY-024: Android receiver final reliability

Written for: the founder.

- **Branch:** `fix/mc-android-receiver-final-reliability-024`. Base: `459aea1` (023).
- **Timebox:** 58 minutes, from 07:01:59 to about 07:59:59 EAT, 2026-12-17.
- **Commits:**
  - `4c37979`: Worker, contracts and tests.
  - `f3da440`: receiver app and parser policy.
  - This report.
- **Status:** locally tested on the Worker side.
  - **The Kotlin app was not compiled.** The new parser tests (`QueuePolicyTest`) **were not run**, because there is no offline Gradle here.
  - Nothing was deployed, built as an APK, pushed or changed remotely.
  - No real SMS, Telegram, bank or Mistral call was made.

## 1. Gaps A–E

| Gap | Cause | Fix | Status |
|---|---|---|---|
| **A. Auth refusal diagnostics** | A refused signature reached the phone as a bare 401. The server recorded nothing usable, and recording the claimed device id would trust a spoofable header. | **Worker:** `deny()` logs `device_auth_refused` with the reason code only. It writes no device id, no D1 row and no `last_seen_at`, and makes no "operational" update.<br>**Phone:** counts `authRefused`, keeps `lastRefusal` (a fixed enum) and reports both on the next successful heartbeat. The status line reads `phone problems: … refused N (last: reason)`.<br>A **clock** refusal (still stale after the existing Date-header correction) is told apart from a **pairing** refusal. It says "turn on automatic date and time" and never advises re-pairing. | Worker tested. Phone not compiled. |
| **B. A 400 blocked the queue and heartbeat** | One malformed event made the Worker answer 400 for the whole batch. The phone then returned `Result.failure()` and skipped the heartbeat. | **Worker:** the envelope is still checked strictly (400: empty list, more than 50 events, extra keys). Each event is then validated on its own. An invalid event with a usable id gets the ack `rejected / invalid_event`; the valid ones in the same batch are accepted.<br>**Phone:** a whole-request 400 or 413 is counted as `protocolError` and shown as a blocking incident ("app or server update needed"). The queue is **kept**, it retries with backoff, and **the heartbeat still runs**. No mass quarantine. | Worker tested (`receiver-024`: mixed batch, envelope 400). Phone not compiled. |
| **C. Counters were inaccurate** | "sent" counted re-sends as deliveries. A partial ack made `while(true)` re-post the same unacknowledged items. `lastSyncAt` moved without any server reply. | "sent" is relabelled **upload attempts**. Acks are counted only for ids in the batch just sent.<br>Fewer acks than events counts `unacked` and **stops this run** (no spin); the rest retries later.<br>`lastSyncAt` moves only after a server reply, and `lastError` clears only when nothing failed. New counters: `unacked`, `unreadable`, `expired`, `withdrawn`, `protocolError`, plus the oldest waiting age. | Phone not compiled. The Worker accepts and shows the counters (tested). |
| **D. Unreadable encrypted queue files** | `peek(50)` picked files before decrypting them. 50 unreadable files blocked every later event forever. The read path could also **create a new Keystore key**. | Files are decrypted one by one, oldest first.<br>A file that can never be read (bad tag, shorter than IV + tag, key permanently invalidated, key missing while files exist) is deleted and counted as `unreadable`. Its plaintext is never seen or logged.<br>A temporary Keystore or storage failure deletes nothing and retries.<br>Reading never creates a key (`existingKey()`); writing keeps the same alias `mc_queue_aes` as 0.4.0. There is no insecure fallback. | Phone not compiled. |
| **E. Consent withdrawal still uploaded queued raw SMS** | Withdrawal stopped new captures only; raw items already queued were still uploaded. | **Turning capture off** shows a confirmation saying how many waiting raw messages will be deleted unsent. It also says the phone inbox is untouched and that turning capture back on captures only new messages.<br>On confirm, consent is cleared and every queued `sms_raw` item is deleted (`withdrawn` count). Parsed, content-free payment events stay.<br>A second guard runs at send time: a raw item older than the current consent (10-minute tolerance) is never uploaded. This also covers items left by a failed deletion, and a regrant does not replay old ones. | Phone not compiled. Policy is in `QueuePolicy.disposition` (tests written, not run). |

## 2. Scheduling and local retention (§3)

These are unchanged from the 023 review:
- **Triggers:** a new SMS or "Sync now" queues one unique WorkManager chain `sync` (APPEND_OR_REPLACE, CONNECTED).
- **Heartbeat:** a 15-minute periodic `heartbeat` work. It survives reboot (WorkManager persistence).
- **Retries:** our own `RetryPolicy` (10 s, 20 s, 40 s, then 60 s, about 60 times), then the periodic heartbeat takes over.
- **Single flight:** one process-wide lock, so uploads never run in parallel.

There is no foreground service, no battery-policy bypass and no inbox scan.

**Local retention:** a queued item older than 30 days by its own `occurredAt` (phone time plus the server-corrected offset) is deleted unsent and counted `expired`. The queue cap stays at 2,000 items; overflow is counted as `dropped`, as before.

## 3. Fixed 30-day raw SMS retention (§4)

- **Anchor:** the SMS's first arrival on the phone, `min(occurred_at, received_at)` (`SMS_ARRIVAL`).
  - A late upload no longer extends retention.
  - A future-stamped event (up to the existing +5-minute tolerance) is capped at server receipt time.
  - `purge_after` is set to `min(occurredAt, now) + 30 d` at both insert sites.
- **Fixed policy:** `RAW_SMS_RETENTION_DAYS = 30` in code. `SMS_CANDIDATE_RETENTION_DAYS` is now **ignored**. Staging currently sets it to `"7"`, so after deploying 024, staging keeps raw text for 30 days instead of 7. Text already purged stays gone.
- **Read guard:** the Support list, the detail view and manual verify hide the body from the instant it turns 30 days old, even before the minute cron purges it. A manual case can therefore never use text older than 30 days.
- **Purge, every minute:**
  - At 30 days, the body (the text including the receipt link) is set to NULL, **including for a candidate reserved by an open manual case**.
  - An unreserved row is deleted. A row reserved by an open (`pending`/`review`) case keeps only its structured facts (amount, provider, time) until that case closes, then it is deleted.
  - If no eligible evidence remains, the case stays in review or escalates. It is never approved from a screenshot or a statement alone.
- **Never deleted by this purge:** allocations, canonical replay keys, entitlements, commissions or audit records.
- **Tests:** `receiver-024` covers late and future anchoring. The two `integrated-022` retention tests cover:
  - a reservation at 24 h, with the text gone at 31 days;
  - at 30 days + 1 s, the read guard hides the text before the purge;
  - the purge keeps only the reserved facts;
  - a re-upload with the same event id is a duplicate and does not restore the text;
  - the row is deleted after the case closes.

  `sms-capture`, `cbe-enrichment`, `payment-audit-013` and `merchant-association` were moved from 8 to 31 days.

### Retention table

| Data | Where | Kept | Removed by |
|---|---|---|---|
| Local encrypted queue (parsed events and raw captures waiting to upload) | Phone, `noBackupFilesDir/queue`, AES-GCM Keystore | Until acknowledged. At most 30 days after arrival. Raw items are also removed on consent withdrawal. | Ack, 30-day local expiry, withdrawal, unreadable-file discard (each counted) |
| Raw SMS text, including the CBE receipt link | Server `sms_candidates.body` | 30 days from first arrival on the phone, fixed | Minute cron, with the read guard at 30 days |
| Raw SMS text of an **allocated** payment | Server `sms_candidates.body` | **Beyond 30 days** (existing MC-SMS-FASTTRACK-002 policy, used by the phone's verified payment history) | Not purged. **Owner decision needed:** see §8. |
| Structured merchant evidence (amount, provider, reference, time) | `sms_candidates` facts, `merchant_transactions`, `incoming_credits` | Unreserved and unallocated rows: deleted at 30 days. Facts of a row reserved by an open case: kept until the case closes. Credits and merchant transactions: existing policy, unchanged. | Minute cron / existing jobs |
| Financial and audit records (allocations, entitlements, commissions, replay keys, audit log) | D1 | Permanent (unchanged) | Never by this work |
| Original SMS on the phone | Phone SMS inbox | The merchant's own messages app decides | Never touched by the receiver app |

## 4. Batching and concurrency (§5)

### Current limits

| Layer | Limit |
|---|---|
| Android upload | 20 events per batch and at most 48 KiB per body (`QueuePolicy.fit`: Amharic and escaped text cannot exceed the Worker's 64 KiB). One upload at a time. |
| Worker `/device/events` | At most 50 events and 64 KiB per request. Events are ingested one after another. Idempotent via `UNIQUE(device_id, event_id)`. |
| D1 | One writer. Allocation is atomic: there is at most one allocation per credit. |
| Receipt processor | **One job at a time** (sequential poll, download, read and post loop). |
| CBE browser retrieval | One browser at a time, OFF by default. |
| Deadlines | Telebirr customer verification: 120 s. Manual CBE review: none. |

### Local burst results (`tests/e2e/receiver-024.test.ts`, in-memory SQLite)

All results come from the in-memory test database. They say nothing about D1 or network latency.
- **Load:** 50 customers and 100 SMS, sent in batches of 20, with two batches posted concurrently.
- **Results:**
  - Resending every batch gave only duplicates.
  - A conflicting claim was refused.
  - Allocations, entitlements, commissions and invites each came to exactly 50.
  - No credit had more than one allocation.
  - A 17 ETB noise SMS was never allocated.
- **Timing:** 6 batches; p50 24.4 ms, p95 54.2 ms, max 54.2 ms per batch.
- The 10- and 50-message cases are covered within the same run: the first batches, then the 50-customer total.

### Receipt processor concurrency: not changed (unverified)

- The Worker side is already safe for concurrent processors: lease assignment is a conditional `UPDATE` with a per-lease token, and `/file` and `/result` require that token.
- The processor itself assumes one job at a time:
  - its shared `busy` and `status` health state;
  - the single forked reader child, recycled on memory;
  - the Mistral spend guard.
- I did **not** add a cap of 2, because I could not prove it safe in this timebox. The default and behaviour are unchanged.
- **Load-test plan before raising it:**
  1. Make `busy` a counter and give each job its own reader child, or run a second container on the same token.
  2. Push 20 synthetic receipts through the local Worker.
  3. Confirm that no job is posted twice, that the 120 s deadlines hold, that peak memory stays under the container limit, and that the Mistral spend count matches the number of jobs.

## 5. Compatibility and migrations

- **Migrations:** none. 024 adds no schema change. The 022 preconditions still apply: back up, then apply 0016 and 0017.
- **Phone 0.4.0 against Worker 024:** works unchanged. The heartbeat base fields are accepted, and a valid batch behaves exactly as before.
- **Phone 0.5.0 against an older Worker:** the heartbeat falls back step by step (024 fields, then 022 fields, then legacy stages, then base) on 400.
- **Kept unchanged:** the event format, event ids, signing key `mc_device_sign`, queue key `mc_queue_aes`, package name and pairing.
- **Worker rollback to 023:** works. A phone batch containing one invalid event would then get a whole-request 400 again. 0.5.0 keeps the queue and shows a protocol incident; it does not drop anything.

## 6. Owner steps

### 6.1 Build and upgrade APK 0.5.0 (versionCode 5)

Run in `apps\android-receiver`, with the usual G: SDK and Gradle home mounted:

```powershell
.\gradlew :parser:test :app:assembleProductionDebug
apksigner verify --print-certs app\build\outputs\apk\production\debug\app-production-debug.apk   # SHA-256 must match the installed 0.4.0 certificate
adb install -r app\build\outputs\apk\production\debug\app-production-debug.apk
```

- Sign with the same `%USERPROFILE%\.android\debug.keystore` as 0.4.0. **Never create a new key.**
- **Never uninstall.** Uninstalling wipes the pairing key and the queue, and creates a device id with no merchant link.
- If the install reports `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, **stop**. Do not uninstall to get around it.
- If `:parser:test` or compilation fails, stop and send me the output. The app has not been compiled yet.
- After installing, Details must show the same device id, and Sync must succeed.

### 6.2 Staging Worker (round 2)

- Config: `apps\worker\wrangler.staging.round2.jsonc`, binding `DB`, database `840bd5d6-ac64-4098-9fcf-b0a9352701b5`.
- The archived `1a663198-6d25-403e-a7e3-6668a5795c7b` is never touched.

```powershell
cd apps\worker
$CFG = "wrangler.staging.round2.jsonc"
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-024-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler d1 migrations list DB --remote --config $CFG     # 024 adds none; apply 0016/0017 only if still listed
npx wrangler d1 migrations apply DB --remote --config $CFG
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-024
npx wrangler deploy --config $CFG
npx wrangler deployments list --config $CFG | Select-Object -First 8
```

- Deploy the Worker **before** installing 0.5.0. 0.5.0 also works against 023, but its new diagnostics only appear with 024.
- `SMS_CANDIDATE_RETENTION_DAYS` can stay set; 024 ignores it.
- **Rollback:** `npx wrangler rollback <previous version id> --config $CFG`. There is no schema difference to undo. The APK does not need rolling back.

## 7. Phone acceptance (physical, owner-operated)

Record each step's result. None of these was done here.

1. **Upgrade:** after `adb install -r`, the device id is the same, consent is still on, and the old queue is still present (Details: Queued).
2. **Screen off:** lock the phone for 20 minutes, then send a legitimate small Telebirr payment. Within about 15 minutes of unlocking (or immediately, if the network allows), the claim is verified.
3. **Offline, then online:** turn on airplane mode, receive 2 payment SMS (Queued 2), then turn airplane mode off. Both upload, Details shows upload attempts going up, and each payment is allocated exactly once.
4. **Queue and heartbeat:** the dashboard phone status refreshes within 15 minutes. The "phone problems" line is empty on a healthy phone.
5. **Clock correction:** set the phone clock 10 minutes off with automatic time OFF and sync. Expect either success (corrected by the Date header) or "Phone date and time differ…". It must never say "pair again". Turn automatic time back on and sync.
6. **Capture readiness:** Details shows capture ready and the authorized senders loaded.
7. **Consent revoke and regrant:**
   - Turn capture off. The dialog shows the waiting count.
   - Confirm. The queued raw items are gone, the `withdrawn` count is set, and the inbox is unchanged.
   - Turn capture back on. Only new SMS are captured; nothing old is replayed.
8. **Legitimate SMS:**
   - One genuine Telebirr payment: auto-verified, with an invite.
   - One genuine CBE SMS: appears in Dashboard › Support for manual handling.

   No CBE automatic verification is claimed.
9. **No duplicate payment:** press Sync now three times after step 8. Allocations, entitlements and invites do not increase.

## 8. Risks and open items

- **Not compiled or tested on a device:** Kotlin compilation, `QueuePolicyTest`, Doze, Samsung/OEM standby, force-stop and real delivery are all unverified. Nothing here claims they are fixed.
- **Allocated-payment SMS text past 30 days:** kept by the existing MC-SMS-FASTTRACK-002 policy, for the phone's verified history. The work order's "never past 30 days" wording covers reserved cases (enforced); applying it to allocated payments too is **your decision**. It would be a one-line change to the purge and the history route.
- **Receipt processor concurrency** stays at 1 (unverified for 2). See §4.
- **Count writes are not atomic:** a withdrawal running at the same moment as a sync could undercount one diagnostic counter. This never affects which events are sent.
- **CBE automatic verification** is not claimed fixed.

## 9. Verification

`npm run verify` was run at `f3da440` and exited 0:
- Typecheck and lint pass.
- Tests: **1,222 passed, 2 skipped (the known opt-in ones), 0 failed**, in 78 test files plus 1 skipped. That is up from 1,216 at 023: the 6 new `receiver-024` tests. The updated retention and 400 tests are counted in the same total.
- Worker `wrangler deploy --dry-run`: bundled, 1,381.92 KiB (gzip 301.66 KiB).
- The Kotlin parser tests were **not run**, and the app was **not compiled**.

# MC-TELEBIRR-RECEIVER-001 findings (release 022)

Scope: the merchant SMS receiver path, from the Android `SMS_RECEIVED` broadcast to a Telebirr credit. Method: I read the code
(`apps/android-receiver`, `apps/worker/src/device`, `apps/worker/src/merchant`, `packages/contracts`) and tested in isolation.
I did not touch a phone, real SMS, staging data or any credentials. Telebirr sender `127`, CBE sender `CBE`.

## What the incident evidence already settles

- **The SMS reached Android.** SMS permission was on and "SMS seen" kept rising. That counter goes up in `SmsReceiver`
  before any filtering, so the OS delivered the broadcasts. This is not a carrier-delivery failure, as far as the phone's own
  counter shows. If a particular payment SMS is missing from the phone's **Messages app**, that one is a carrier/provider issue.
- **The 18:49 claim and the 18:53 credit are arrival timing, not loss.** The credit was accepted; the 120 s claim deadline is
  policy and was not changed. Test: `telebirr-receiver-022 › late credit after a claim`.
- **`account_ref = null` is correct for Telebirr.** The active association supplies the account. Nothing backfills it (tested).

## Findings

Confidence levels: **proven** = the code path exists and a test shows it; **suspected** = plausible, not shown for this
incident; **not a defect** = checked, behaves correctly.

| # | Finding | Confidence | Fix |
|---|---|---|---|
| F1 | Any `401`, including a phone clock more than 5 min off (`stale`), made the app say "Re-pair". Re-pairing creates a **new device id with no Telebirr association**. SMS captured under an unlinked id stays a pending candidate and never becomes an automatic credit. Three device ids exist from repeated pairing; only `d_pa55edfu72xq` is linked. | Code path **proven**. Its part in the incident is **suspected** (see the staging check below) | The phone corrects its signing clock from the server's `Date` header (skews over 60 s only) and retries a `stale` refusal once. If the clock is still off, the app retries and says "turn on automatic date and time". On other refusals the app uses the reason code and never advises re-pairing. The re-pair dialog now warns that the merchant-account link must be set up again |
| F2 | The heartbeat reported only seen / ignored / unparsed / parsed. With "SMS seen" rising, nobody could tell **capture off** from **captured**, **queued**, **sent** or **refused**. | **Proven** (diagnostic gap) | Phone stage counters per reason, plus server-side acknowledgement counters (below) |
| F3 | The overall status said **"Operational"** while capture was off. The sender list arrives only in a heartbeat reply (at pairing, then every 15 min or more), and consent is a separate manual step after that. Until both, every Telebirr SMS was counted as "ignored" and nothing else happened. | **Proven** | New state **"Capture not ready"**, shown before "Operational", with the cause (no sender list / no consent) and a button that fixes it. New counter `ignCaptureOff` = authorized payment SMS that arrived while capture was off. `captureReady` is in the heartbeat and shows in `/devices` and `/diagnose` |
| F4 | `occurredAt` was the service-centre timestamp. If it is more than 5 min ahead of the server, the Worker answers `rejected: future_timestamp`, which is **final**: the phone deletes the event. | Code path **proven**. Not shown to have happened (no phone logs) | `occurredAt = min(service-centre time, phone arrival time corrected by the server clock)`. The event id still uses the service-centre time, so duplicates stay idempotent |
| F5 | An authorized sender's message with an amount but an unclear direction (AMBIGUOUS) stayed on the phone, counted locally only. The backend never heard of it. | **Proven** (silent discard) | It now sends a content-free `unparsed` notice (provider and time only, never the text), which the Worker already supports: an audit row and an admin alert, never a candidate or a credit. The provider of each sender comes from the heartbeat reply (`config.providers`). A message with only an outgoing word (the merchant's own transfer or debit) is now "not a payment" and is never reported. The consent text says this |
| F6 | After an app update or restart, already-queued events waited for the next periodic sync (15 min or more, longer in Doze) or for the next SMS. | **Proven** (delay, not loss) | Opening the app re-schedules the heartbeat and uploads anything already queued. Only the app's own queue: the inbox is never read |
| F7 | A Keystore or storage failure while queuing would crash the broadcast. | Code path only | Caught and counted as a drop, which shows on the phone and to the admin |
| F8 | An upload delayed by several minutes. Uploads are normal (not expedited) WorkManager jobs with a CONNECTED constraint. In Doze or a low app-standby bucket (Samsung "sleeping apps"), Android can hold them until a maintenance window. | **Suspected**. It would explain an 18:49 → 18:53 gap, but so would carrier delivery | Not changed. It cannot be verified without a device. Option for a device-tested release: expedited work for the SMS-triggered upload (needs `getForegroundInfo` below API 31). Founder check: exempt the app from battery optimization (Settings → Apps → Battery → Unrestricted) |

**Not defects (checked):**
- Broadcast handling is synchronous and short (parse, one AES-GCM file write, WorkManager enqueue). It finishes before `onReceive` returns, so nothing is lost if the process dies afterwards and no `goAsync` is needed.
- Multipart: the framework delivers every part of one concatenated SMS in one broadcast, in order. The app joins them per sender.
- The event id comes from (sender, service-centre time, body), so a duplicate broadcast overwrites one queue file.
- A queue item is deleted only after the server acknowledges it. Network errors and 5xx retry at 10/20/40/60 s.
- The Worker is idempotent per (device, event) and per provider reference.
- Pairing, consent and the sender list are kept in SharedPreferences and the Keystore, which survive an app update. The version went 0.4.0 → 0.5.0 (code 4 → 5) under the same application id: no uninstall, no re-pair.

**Sender normalization:** the phone and the Worker both trim and upper-case. `+127` is **not** treated as `127`, by design:
that would adopt an unapproved alias. If the network ever delivers `+127`, it now shows as `ignSender` rising at the same
time as a payment, so the founder can see it. That is **suspected only**: the two accepted SMS prove that `127` arrives as `127`.

**Residual risk (not changed):**
- `/device/events` validates the whole batch. One event that fails the schema would make every later upload answer 400 (head-of-line block). The current app never produces such an event.
- After 60 consecutive fast failures (about an hour), only the 15-minute periodic sync retries until a success.

## Stage counters

- **Phone (heartbeat `stages`, all optional, older apps still accepted):** received (seen), parsed, unparsed, captured, ambiguous, ignSender, ignNotPayment, ignCaptureOff, ignored (pre-022 total), queued, sent, accepted, duplicate, rejected. Also captureReady, lastAckAt, clockOffsetS. Numbers, booleans and times only.
- **Worker (migration `0017_device_stage_counters.sql`, new table, depends only on `devices`):** `ack_accepted`, `ack_duplicate` and `rejected_<reason>` per device, each with its last time. Counting is best-effort: if 0017 is not applied, ingestion still works (tested).
- **`deviceHealth(env)`** (`apps/worker/src/device/health.ts`): a JSON-safe summary per device for the dashboard Support section. Fields: id, label, status, last contact, last heartbeat, recentContact, app version, SMS permission, captureReady, queue depth, clock offset, phone stages (whitelisted keys only), the phone's last ack, server acks and refusals by reason with the last ack time, last credit, telebirrLinked.
- **`/devices` and `/diagnose`** show capture readiness, the telebirr link, why messages were not forwarded, upload results and server acknowledgements. No SMS text, sender, amount, reference or name anywhere (tested).

## Staging check for F1 (read-only, for the lead)

```sql
SELECT device_id, provider, verification_status, count(*) FROM sms_candidates GROUP BY 1, 2, 3;
SELECT id, status, created_at, last_seen_at FROM devices ORDER BY created_at;
```

Telebirr candidates that are `pending` under a device id other than `d_pa55edfu72xq` mean the SMS was captured, but by an
unlinked pairing. In that case, F1 is the incident's cause. For a single message, compare `occurred_at` (service-centre time)
with `received_at` (server). A gap of minutes is the carrier or the phone's upload (F8), not loss.

## Founder acceptance (on the phone; the app must be 0.5.0)

1. **Before any payment**, the app's Overall status must not say "Capture not ready". If it does, either tap Sync now (no
   sender list yet) or tap "Review and allow capture" (no consent). `/devices` must show `capture ready; telebirr account
   link active` for `d_pa55edfu72xq`, and only that device active. Revoke the others with `/revoke_device`.
2. Send one small Telebirr payment to the merchant account. Then check each step, in order:
   - **In the phone's Messages app?** If not, the carrier never delivered it: escalate to Ethio telecom/telebirr, not the app.
   - **Seen by the app?** Details → "Messages checked": "SMS seen" went up by 1.
   - **Captured?** "Captured payment messages … sent for review" went up by 1. If "Not forwarded … while capture was off" went up instead, capture was off. If "other senders" went up, the sender was not `127` exactly.
   - **Queued and sent?** Details → "Uploads": queued +1, then sent +1 and accepted +1, with "last server receipt" just now. "Waiting to upload" is back to nothing.
   - **Backend candidate?** `/devices` → `server: accepted` went up by 1. `/sms_candidates` (or `/diagnose` line 3) shows a telebirr candidate from `d_pa55edfu72xq`.
   - **Credit?** `/diagnose` line 5 shows `telebirr available backend-sms-v1` (or allocated, once a claim matches).
3. Type the reference in the bot only **after** step 2 shows the credit. That avoids the 120 s deadline race of 18:49/18:53.
4. Install 0.5.0 over 0.4.0 (no uninstall). The device id in Details → "Device pairing" must stay the same and Sync now must succeed. No new device may appear in `/devices`.

## APK

**Not built.** The Android SDK (`ANDROID_HOME=G:\Android\SDK`) and the Gradle home (`G:\Android\Gradle`) are on drive G:,
which is not mounted on this machine. The app module was therefore not compiled. Its Kotlin changes were only reviewed by
hand. The pure-JVM parser module holds the tested logic: IntakeRoute, MerchantCapture, ReceiverStatus and ClockSkew.
Build with the existing setup and the debug keystore of the previous builds. Never create a new key.
`./gradlew :parser:test :app:assembleProductionDebug :app:assembleSyntheticDebug`

## Test results (2026-12-17)

- Kotlin parser module: `GRADLE_USER_HOME=<temp> ./gradlew --no-daemon --configure-on-demand :parser:test`. BUILD SUCCESSFUL: 36 tests, 0 failures (IntakeRouteTest 9, MerchantCaptureTest 8, DevelopmentTemplatesTest 8, SmsParserTest 8, ReceiverStatusTest 2, RetryPolicyTest 1).
- Worker: `npx vitest run tests/e2e/telebirr-receiver-022.test.ts` passed 13/13. With sms-capture, device-reconciliation, sms-match, auto-approval, merchant-association and migrations-0012-0013: 135/135. `tsc --noEmit` and `eslint` on the changed files are clean.

# MC-ANDROID-SMS-RECOVERY-034: merchant SMS capture, pairing and payment recovery

Branch `fix/mc-android-sms-recovery-034`, based on `a1c1320` (MC-032). Nothing was deployed, and no staging or production database was touched. Runbook: `docs/runbooks/android-sms-recovery-034.md`.

**Status: built and tested locally; NOT yet accepted on the real merchant phone. The live incident is not resolved until runbook §6 passes.**

## 1. Root-cause investigation

The pipeline was traced in code from SMS reception to incoming credit: `SmsReceiver` (manifest `SMS_RECEIVED`, `BROADCAST_SMS`-protected) → parts joined per sender → `SmsParser` (production template list is **empty**, so every message falls through to screening) → `MerchantCapture.screen` (authorized sender, never-capture words, amount, incoming vs outgoing words) → `IntakeRoute` (consent) → `EventQueue` (AES-GCM, Keystore key, no-backup storage) → WorkManager unique chain `sync` and periodic `heartbeat` (CONNECTED) → signed `POST /device/events` → Worker `authenticate` → `ingestRawSms` (sender allowlist, never-capture recheck, extraction) → `sms_candidates` → `recognizeCandidates` (only under an ACTIVE device↔account association) → `incoming_credits` → claim matching.

### 1.1 Confirmed (from the code, reproduced in tests)

| # | Finding | Effect in this incident |
|---|---|---|
| C1 | **A re-paired phone is a new device with no account association.** `pair()` always generates a new key and the server issues a new `d_…` id. The association (migration 0013) is per device, by design. `recognizeCandidates` records a credit only for a device with an ACTIVE association. | Even a captured SMS on `d_nsagxkwph98b` would have stayed a pending candidate and never become a credit automatically. Reproduced in `android-recovery-034.test.ts`. |
| C2 | **A failed re-pair broke the working pairing.** The old code deleted the Keystore key *before* sending the pairing code. A wrong, used or expired code (or no network) left the old device id signed by a key the server does not know: every upload was refused (`bad_signature`) while the screen advised not to re-pair. | Possible contributor to the decision to re-pair. Fixed. |
| C3 | **Lifetime counters carried into a new pairing.** Stage counters are per installation and were never reset on pairing, so the new device reported "captured 14, unclear 7" that it never captured, and /devices attributed them to `d_nsagxkwph98b`. | Misleading health. Fixed (counters restart on a successful pairing; the queue, consent and senders are kept). |
| C4 | **"Operational" meant "heartbeat succeeded".** `ReceiverStatus` is driven by the last server contact, and the text said "Payment messages are recognized and uploaded automatically", whatever happened to payment SMS. | The app looked healthy while no payment SMS had reached the server. Fixed (§2). |
| C5 | **No recovery path existed.** The app held only `RECEIVE_SMS`. A payment SMS that arrived while the receiver was not running (force-stopped, deep sleep, mid-update) or not forwarded could never be sent later. Sync now = drain the app's own queue + heartbeat; it never looks at the inbox. | The 17 Dec SMS, present in Samsung Messages, could not reach the server. Fixed (§2, explicit recovery). |
| C6 | **Server duplicate check was per device.** `sms_raw` dedupe used `(device_id, event_id)`, so the same SMS uploaded by the old and the new pairing (old queue drained after re-pair, or recovered) made two candidates and two admin alerts. A second *credit* was already impossible (`(provider, reference)` unique). | Fixed: dedupe on `event_id` (a hash of sender, service-centre time and text). |
| C7 | **A timed-out customer attempt is never approved by late evidence.** This is by design (`auto-approval.test.ts`): the customer must resubmit, and is then approved at once. | Recovery instructions must include "Submit Receipt Again" with the same reference (runbook §4.5). No code change. |

Checked and **not** a fault: `RECEIVE_SMS` is declared and requested correctly, and the receiver is registered in the manifest, so it runs without the app open. Multipart SMS are delivered in one broadcast and joined. Sender normalisation is `trim().uppercase()` on both phone and Worker (127 and CBE match). An APK update keeps prefs, Keystore keys and the queue (same package and signing key). Re-pairing does **not** drop queued items: they upload under the new pairing. A Keystore failure is counted as `dropped`, and undecryptable, expired or withdrawn items are counted, so none of those disappear silently. Outgoing messages (`sent/paid/transferred…`) and OTPs are rejected on the phone and again on the Worker.

### 1.2 Hypotheses for the 17 Dec SMS (need the evidence in runbook §1)

The phone saw exactly **one** more SMS between the old device's last report (29) and the new one's (30), and neither "captured" nor "unclear" changed. So either:

- **H1: the payment SMS reached the app and was classified "not forwarded"**: `ignNotPayment` (the screen saw an outgoing word such as "paid", "sent" or "purchase", or a never-capture word, in this Telebirr wording), `ignSender` (sender list empty or different at that moment), or `ignCaptureOff`. Which counter rose by one in `/devices` decides this. If it is `ignNotPayment`, the 0.5.1 recovery will also refuse it (same screen; runbook §4.2 says so), and the wording needs a reviewed screen change. I did **not** loosen the screen without the real template.
- **H2: the payment SMS never reached the app**, and the +1 is another message. The likely cause is Samsung background restriction: an app in "Deep sleeping apps", or force-stopped, gets no `SMS_RECEIVED` broadcasts until opened. The SMS may also have arrived after the new device's last heartbeat. The 0.5.1 recovery covers this case directly.
- **Inconsistent counters, unexplained:** the new device's report shows 14 captured + 7 unclear but **0 upload attempts, 0 acknowledged, queue 0**. Those 21 queue writes can only leave the queue as sent (counted) or as expired / withdrawn / unreadable (counted on the "phone problems" line). If that line is empty, the reported figures may mix server-side and phone-side numbers. Please keep the full `/devices` text. Not resolved here.

The order of re-pairing versus payment is still unconfirmed, as the work order says. Nothing above assumes it.

## 2. Implemented fixes

**Android 0.5.1 (versionCode 6)**
- **Explicit missed-SMS recovery** (`InboxRecovery` in `parser`, `Recovery` in `Receiver.kt`, button "Recover missed payment messages"). It runs only when the merchant taps the button, after an app dialog that names the senders and the start time. `READ_SMS` is declared and requested at that moment only: never at start, never silently. On Android 8+ the system may grant it without its own prompt because `RECEIVE_SMS` is in the same group, so the app dialog is the consent step. The inbox query is limited in SQL to the authorized senders and the window, so other people's messages are not even loaded. The window is at most **7 days** and never before the **current** capture consent (so messages from a withdrawn period are not recovered), with at most 300 rows. Every row goes through the live path (`Intake` → `MerchantCapture`), so only an incoming payment is uploaded, an unclear one sends only the content-free notice, and outgoing messages, OTPs and other text are never uploaded. occurredAt is the inbox row's own arrival time. The event id is the same hash as the live broadcast (sender | service-centre time | text). Rows already in the queue or acknowledged are skipped on the phone, and the Worker answers `duplicate` for anything it already has. 30-day expiry still applies in the queue and on the Worker. A recovered SMS is a candidate like a live one, and nothing is approved because it was recovered (§2 Worker; C7).
- **Safe re-pairing.** The new key goes under the other Keystore alias. The server address, device id and alias switch only after the server accepts the code. On failure the new key is deleted and the old pairing keeps working. An APK update keeps the pairing: the 0.5.0 alias is the default.
- **Per-pairing diagnostics.** A successful pairing restarts the stage counters, last acknowledgement, last refusal and error state. The queue, consent, sender list and "dropped" count are kept. The success message names the new device and asks for the admin link and the revocation of the old one.
- **Honest status.** The title is "Operational" only when the server says this phone is linked (or cannot say); otherwise it reads "Connected · link missing". The text states server contact and the **last payment message received by the server** separately. New rows: Merchant account link, Last server contact (status check), Last payment message received by server, Last verified payment (from the backend history), Recovered from inbox, the newest SMS's route reason (e.g. "authorized sender, not an incoming payment"), and pairing time. Counts and reason codes only; no text, account or link is logged or shown.

**Worker** (`apps/worker/src/device/index.ts`, 2 changes)
- `sms_raw` duplicate check across devices (`WHERE event_id = ?`), see C6.
- The heartbeat reply adds `config.linked` (providers with an ACTIVE association for **this** device; no digits). It is additive: 0.5.0 ignores it, and the strict heartbeat request contract is unchanged.

**Not changed:** sender allowlist, never-capture and direction rules, signature verification, freshness, nonce, association triggers, matching, pricing, invitations, commissions, Gmail reports. **No migration.**

### Limitations
- Recovery relies on the inbox having `date_sent` equal to the broadcast's service-centre time, and the body equal to the joined parts (the usual Samsung behaviour). If a ROM stores them differently, a recovered copy of an already-uploaded SMS gets a new id: it can then create a second *candidate*, never a second *credit*.
- Recovery cannot help with H1-type wording (the screen is unchanged on purpose).
- Samsung battery settings must be set by hand (runbook §6.6). The app cannot exempt itself.
- Acked-id memory on the phone is bounded (1000, arbitrary eviction). The server dedupe is the backstop.
- Not run on a device or emulator in this timebox (none attached): update-in-place, recovery UI, pairing failure and reboot are verified by build, unit tests and code review only. Runbook §6 covers them on the real phone.

## 3. Regression test results (local)

- `:parser:test`: **49 tests, 0 failures** (6 new `InboxRecoveryTest`: id equals live id, sender/window/consent bounds, 7-day cap, no consent or senders = nothing, dedupe, outgoing/OTP still screened out).
- `:app:assembleProductionDebug`: **BUILD SUCCESSFUL**.
- Worker `vitest run` (unit + integration + e2e): see §3.1. New `tests/e2e/android-recovery-034.test.ts` (4 tests): heartbeat `linked` per device and a re-paired phone unlinked; the incident replay (re-pair → missed SMS → customer timeout → recovered SMS with original time → pending without link → `/associate` with that candidate → `/revoke_device` old → customer resubmits → exactly 1 credit, 1 allocation, 1 entitlement, 1 commission, 1 paid, invitation; a re-sent copy is a duplicate); cross-device duplicate is one candidate, revocation keeps history and stops the old key; expired, outgoing and OTP via recovery never credit.

Work-order matrix: 1 genuine incoming (parser + e2e) ✔ · 2 outgoing ✔ · 3 unrecognized sender ✔ · 4 duplicate ✔ · 5 multipart (live path unchanged; recovery uses stored full body) ◐ · 6 offline/online (queue unchanged; `receiver-024`) ✔ · 7 re-pair with queued evidence (e2e cross-device) ✔ · 8 update preserving pairing (code: default alias; **device not tested**) ◐ · 9 recovery ✔ (logic and server), UI not on device ◐ · 10 concurrent SMS (`receiver-024` burst) ✔ · 11 new device without association ✔ · 12 secure reassociation ✔ · 13 expired retention ✔ · 14 credit reuse prevention ✔ · 15 no duplicate payment/commission/invitation ✔. CBE, manual CBE, screenshot, invitation, affiliate and Gmail suites are in the full run (§3.1).

### 3.1 Full Worker suite
`npx vitest run`: **86 files passed, 1 skipped; 1316 tests passed, 2 skipped, 0 failed** (the skips are pre-existing). `npm run typecheck`: clean. `eslint` on the changed Worker and test files: clean.
The first full run had 4 failures in `sms-capture` and `telebirr-receiver-022`: strict `toEqual` on the heartbeat `config`, which now also carries `linked`. Those assertions were updated to include `linked: []`, keeping them strict. In that first run, `support-desk-032` also reported a timed-out `afterAll` browser-close hook after all 9 of its tests had passed. It passes alone and in the second full run (environment load, not a code fault).

## 4. Corrected APK
`C:\Users\naods\Documents\Projects\Masterclass-enrollment-android-fix\apps\android-receiver\app\build\outputs\apk\production\debug\app-production-debug.apk`. Package `et.masterclass.receiver`, versionCode 6, versionName 0.5.1, 2,656,460 bytes (build output, not committed).

## 5. Checksum and signing
- SHA-256 `46f529c1e91bbd1bc433df09cfc9ea3aadaf528eedf3e9be018dc524d1ebe2b5`
- Signer certificate SHA-256 `e359e7d55681e21c0422d44abc3a3a985ab3d82b5592942c49117d44544730c6` (CN=Android Debug, v2 scheme, verifies). That is **identical** to the deployed 0.5.0 APK (`Masterclass-enrollment-012/.../app-production-debug.apk`, versionCode 5, read only), so it installs as an update without uninstalling.

## 6–13. Worker changes, migration, deployment, recovery, reassociation, acceptance, rollback
- Worker changes: §2 (needed for C6 and for the phone's link status). Migration: **none**.
- Staging commands: runbook §2. Existing payment recovery: runbook §4. Merchant device reassociation: runbook §5 (existing audited `/associate <candidate> <evidence>` + `/revoke_device`; no SQL by hand, no credential copying, nothing transferred by model). Phone acceptance checklist: runbook §6. Rollback: runbook §7.

## 14. Integration with the parallel MC-033 branch
- Touched outside the Android app: `apps/worker/src/device/index.ts` (two hunks: the `ingestRawSms` duplicate check, and the heartbeat reply), and the new files `tests/e2e/android-recovery-034.test.ts`, this report and the runbook. No migration number used.
- Merge 034 into the 033 branch (or both into main) with `git merge fix/mc-android-sms-recovery-034`. If 033 also edits `ingestRawSms` or the heartbeat handler, keep both changes. The 034 hunks are self-contained single statements. Then run `npx vitest run tests/e2e/android-recovery-034.test.ts tests/e2e/receiver-024.test.ts` and the full suite.
- If 033 changes the customer timeout or resubmission flow, re-check the incident test's "Submit Receipt Again" step.

## Unfinished in this timebox
- On-device verification (update, recovery UI, wrong-code re-pair, reboot, Samsung sleep): to be done in runbook §6.
- Root cause of the specific 17 Dec SMS: needs the `/devices` counters (runbook §1) and the result of the recovery run (runbook §4.2).

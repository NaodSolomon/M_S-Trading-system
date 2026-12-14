# MC-INTEGRATION-007A: Android receiver readiness, SMS-first verification, targeted OCR corrections

Branch `work/mc-integration-007a`, from `1f33edc` (MC-AUDIT-001). 14 December 2026. Nothing pushed, merged or deployed. No SMS sent, no payment, no Telegram call, no email.

Classification key used below: **local** (unit or in-memory Worker tests on this laptop), **synthetic** (invented data), **fictional** (the audited QA dataset), **emulator**, **physical device**, **genuine notification**, **production**. Nothing in this batch is physical-device, genuine or production verified.

## A. Summary

- An installable QA APK and an unsigned production-candidate APK are in `artifacts\mc-integration-007a\`, with checksums and build information. The QA build can now be tested on a real phone: a clearly marked SYNTHETIC text sent from a second phone is recognised. Ordinary personal messages still produce nothing.
- Claims now keep what the receipt said (amount, reference, recipient digits, status), what the customer confirmed, how the claim was entered and which values the customer changed. Reviewers see all of it in `/claim` with warnings. The order price stays the only amount that allocation accepts.
- `/approve_statement` now requires the amount seen in the statement; a different amount is refused.
- Partial receipt reads are kept: the customer is asked only for the missing reference or amount.
- Reader: screenshots on the fictional set now take one OCR pass (median 2.0 s, was 8.6 s), and amount and status are read 19 of 19 (was 13 and 15), with no wrong value. The older suite is unchanged with 0 incorrect unflagged.
- `npm run verify`: 322 passed, 2 skipped (opt-in), 0 failed. Kotlin: 16 passed.

## B. Work orders

| WO | Status | Note |
|---|---|---|
| 139 Preflight | COMPLETE | JDK 17.0.20, SDK `G:\Android\SDK`, Gradle 8.14.3 wrapper; variants `syntheticDebug`, `productionDebug`, `productionRelease`; no release signing config |
| 140 Receiver reliability | COMPLETE (review) + one fix | Pipeline reviewed; the gap was physical-phone testability (MC-AND-001), fixed for QA. No retry, queue or permission change was needed or made |
| 141 Receiving-event backend | COMPLETE | 12 direct checks pass |
| 142 SMS-first architecture | COMPLETE | Scenarios C to H tested; A and B covered by the native-receipt and partial-read tests |
| 143 Claim data integrity | PARTIALLY COMPLETE | Evidence columns, reviewer view and statement amount done. Manual entry does not yet ask for the amount (see Y) |
| 144 Partial extraction | COMPLETE | |
| 145 OCR performance | COMPLETE | |
| 146 Parser | COMPLETE for amounts, status, "reference is X"; provider rules untouched | |
| 147 APKs | COMPLETE (QA installable; production unsigned) | |
| 148 Physical-phone guide | COMPLETE | `docs/runbooks/physical-phone-acceptance-007a.md` |
| 149 Regression | COMPLETE except the isolated Worker smoke (not run) | |
| 150 Handoff and registers | COMPLETE | |

## C. Android changes

Interface unchanged. `SmsParser.Template` gains `anySender` (default false). A template with it is tried only when no template allowlists the sender, and only produces a match or Ignored, never "unparsed", so personal messages create no event. `SyntheticTemplates.PHONE_QA` holds the two SYNTHETIC credit wordings with `anySender`. The synthetic (QA) flavor now uses `ALL + PHONE_QA + DevelopmentTemplates.ALL`. The production flavor still has an empty list. Version 0.2.0, code 2. WorkManager retry policy unchanged.

Reviewed and found sound, unchanged: runtime RECEIVE_SMS only, no READ_SMS; multipart joined per sender; duplicate broadcasts share an event id and overwrite one queue file; encrypted queue in no-backup storage; events removed only on a server acknowledgement; reboot handled by WorkManager's persisted work (its boot receiver is in the merged manifest); heartbeat reports permission and queue depth.

Two pre-existing edge cases, recorded, not changed: a queue file that can no longer be decrypted stays at the front of the queue; a batch refused with HTTP 400 blocks the queue until re-pairing. Neither was reproduced, and both need a phone to verify.

## D. Supported SMS

| Template | Build | Sender | Status |
|---|---|---|---|
| `synthetic-cbe-v1`, `synthetic-telebirr-v1`, reversal | QA | `SYN-CBE`, `SYNTELEBIRR` (emulator) | Synthetic |
| `synthetic-*-phone-v1` | QA | any number, text must start "SYNTHETIC" | Synthetic, new |
| `dev-cbe-credit-v1` | QA only | `CBE` | Provisional genuine format, **unvalidated**; no reference in the message (receipt-link hash only) |
| `dev-telebirr-credit-v1` | QA only | `127` | Provisional, **unvalidated**; sender seen only on outgoing messages so far |
| none | Production | | Empty until formats are confirmed with matched evidence |

## E. Unsupported or unverified

Every genuine format is unverified. Not supported: reversal and debit messages from providers, any other bank, Amharic-language notifications, RCS or chat messages. A sender name is never treated as proof of origin.

## F. Backend receiving-event results (synthetic, local)

All pass: valid event accepted once; same event again "duplicate"; another event with the same reference "duplicate, reference already recorded"; wrong key, unknown device, revoked device, modified body and replayed nonce return 401; zero, negative, fractional and oversized amounts and an unknown provider return 400; non-ETB rejected; a credit to an unknown account is recorded as evidence but cannot pass review without a flag; a credit without a reference needs the receipt-link hash and gets a placeholder that can never be claimed; synthetic events are refused in production.

## G. SMS-first behaviour

A claim never creates a credit; a credit never approves a claim by itself. With automatic matching off, a matching credit moves the claim to review; a reviewer approves with `/approve` (credit exists) or `/approve_statement` (statement checked, amount typed). Wrong amounts are refused by the allocation guard even for a reviewer. An allocated credit cannot fund a second enrollment.

## H. Claim data integrity

Migration `0006_claim_evidence.sql` (additive, nullable columns; no trigger or row changed): `entry_method`, `receipt_job_id`, `receipt_amount_minor`, `declared_amount_minor`, `receipt_reference`, `receipt_receiver_suffix`, `receipt_status`, `edited_fields`. NULL means not known; the fee is never written into them. Manual entry keeps the receipt job attached when a receipt was sent first.

**Applying it to your databases is your step.** It was applied only to in-memory test databases. For a local database: `cd apps\worker; npx wrangler d1 migrations apply DB --local` (8787 database) or with `--persist-to .wrangler/state-live` / `state-demo2`. Back up the `.wrangler` folder first.

## I. OCR results (laptop)

| | Before (audit) | After |
|---|---|---|
| OCR passes, fictional screenshots | 5 each | 1 each |
| Median / max, fictional screenshots | 8.6 s / 11.0 s | 2.0 s / 2.4 s |
| Amount exact, fictional (19) | 13 | 19 |
| Status exact, fictional (19) | 15 | 19 |
| Wrong values, fictional | 0 | 0 |
| Older suite | 14 / 9 / 4 / 5, 0 incorrect | 14 / 9 / 4 / 5, 0 incorrect |

How: rotation retries only when the first pass scores under 60 confidence; the single-column pass only when rows rebuilt from the first pass's word boxes reveal a two-column layout. A first version used the rebuilt rows directly as text; on the scanned R04 fixture that produced wrong payer digits (6678 for 5678) unflagged, so it was changed to use them only as a layout test. Encoding the canvas once was not needed: the repeated passes are gone. JPEG hand-off was not introduced.

## J. Remaining OCR defects

References on the fictional set: 0 of 19, by design (hyphenated, fictional providers). R12-rot (rotated two-column) still falls back. English only. Genuine accuracy unknown. The rotation threshold of 60 is tuned on synthetic screens.

## K to O. APKs

See `docs/evidence/mc-integration-007a/apk-build-information.md`.

- QA: `C:\Users\naods\Documents\Projects\Masterclass-enrollment\artifacts\mc-integration-007a\MS-Trading-Receiver-007A-QA.apk`, SHA-256 `da60b9909939be4a15566f5d634aeb83d8c577b56dcf2b87045100c53c63c359`, debug-signed, installable.
- Production candidate: `...\MS-Trading-Receiver-007A-Production-Candidate-UNSIGNED.apk`, SHA-256 `511e0fba70f29eb085d33335b669a904a337ead93bd2655c23f871a97486e13d`, **unsigned, not installable**.
- Both: Android 8.0 (API 26) minimum, target API 35, any processor.

## P to S

See the runbook: installation (`adb install -r`), isolated Worker on 8797 with its own database, `adb reverse tcp:8797 tcp:8797`, pairing code with `node scripts/local-pair-code.mjs --persist .wrangler/state-phone`, and AND-PHY-01 to 26.

## T. Regression

`npm run verify`: secrets scan, localization, lint, type check, build OK; 27 files passed, 1 skipped; 322 passed, 2 skipped, 0 failed (baseline 303 + 18 new SMS-first tests + 1 parser test). Kotlin parser tests 16 passed. Acceptance suites as in I. Not run: isolated Worker smoke, emulator install of the new APK, physical phone.

006C interactive QA on the 19 fictional scenarios: first rerun 13 of 19, because the harness's simulated customer did not know the new partial-read step (it waited for "Enter Reference Manually"). The harness now types the reference when only the reference is asked for, then confirms. After that: **19 of 19 in English and 19 of 19 in Amharic**; harness tests 32 passed. The application decides nothing differently in those scenarios. Claims now carry the read amount.

Changed tests: 14 `/approve_statement` calls now include the amount (required by MC-PAY-002); one assertion now expects the new usage message. No assertion was removed. The MC-AUDIT-001 reproduction tests describe behaviour at `9bc8c6e` and now fail where this batch fixed it, as intended. They are not part of `npm test`.

## U. Release blockers

Unchanged from the audit: genuine matched CBE and telebirr evidence, a payer-ownership rule, a policy that an SMS credit alone is not proof, CBE reference resolution, physical-phone acceptance, release signing, privacy and retention (including the new claim columns), production configuration, and payment architecture under Telegram's rules. Automatic matching stays off.

## V. Owner decisions

1. Approve the manual-entry amount question (existing wording P18 "Enter the amount shown on your receipt…", unapproved) and the under/overpayment policy.
2. Retention of the new claim evidence columns.
3. Whether the QA build may carry the provisional genuine templates on your phone (it does now, events flagged synthetic, local only).
4. Who creates and keeps the release signing key.
5. The earlier MC-AUDIT-001 decisions, especially payer ownership.

## W. Git

Branch `work/mc-integration-007a`; commit listed in the handoff. Base `1f33edc`.

## X. Rollback

`git checkout work/mc-audit-001` (code). If migration 0006 was applied to a local database, restore the `.wrangler` backup; the columns are nullable and unused by older code, so leaving them is harmless. On a phone: uninstall the QA app (removes its key and queue) or install the previous APK over it only with `adb install -r -d`.

## Y. Not completed

- Manual entry asking for the amount (needs wording approval and a policy decision). The QA harness's simulated customer will need the same small update when that lands.
- `claim_received` still states the order price as "Amount submitted".
- Statement date as a command argument.
- Isolated Worker smoke test; installing the new APK on the emulator.
- Receipt amount conflicts with a QR amount; rotated two-column reading (AUD-14); per-field confidence (AUD-15); CBE candidate ranking (AUD-17); wrong-account approval override (AUD-18).

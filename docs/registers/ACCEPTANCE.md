# Acceptance register

Created in MC-INTEGRATION-003 (no acceptance register existed in the repository). Results are what was actually run.
- PASS: executed and met the expectation.
- FAIL: executed and did not.
- NOT RUN: not executed (with the reason).
- BLOCKED: waiting on an owner or client input.

Synthetic data only, unless a row says otherwise.

## Android receiver (emulator `Adulis_Pixel_8a_API_37`, `emulator-5554`, synthetic flavor)

### Definitions and results (permanent record; definitions from MC-INTEGRATION-004 §7)

"Previous" is the result established before MC-INTEGRATION-004. "Rerun 2026-12-12" is what was actually executed again in MC-INTEGRATION-004 (emulator-5554 against the 8787 Worker, synthetic APK upgraded with `adb install -r`; script and output summary in `docs/reports/MC-INTEGRATION-004.md` §11).

| ID | Definition | Previous | Rerun 2026-12-12 (MC-INTEGRATION-004) |
|---|---|---|---|
| AND-01 | APK compilation and installation | PASS (owner) | PASS: `./gradlew :parser:test :app:assembleSyntheticDebug :app:assembleProductionDebug` built; `adb install -r` succeeded |
| AND-02 | Application startup | PASS (owner) | PASS (implicit): app ran and synced after the upgrade; not separately inspected on screen |
| AND-03 | SMS reception permission | PASS (owner) | PASS: RECEIVE_SMS still granted after upgrade |
| AND-04 | Device pairing | PASS (owner) | PASS (preserved): same device `d_s2r5ykcsx2mj`; signed events accepted. Fresh pairing not repeated on the emulator |
| AND-05 | Synthetic CBE SMS parsing | PASS (owner) | PASS: `FTRG359822` recorded as 330000, account 1234, payer 9876, `synthetic-cbe-v1`, `timeSource=received` |
| AND-06 | Backend synchronization | PASS (owner) | PASS: events reached the backend automatically |
| AND-07 | Automatic background synchronization | PASS (owner) | NOT RERUN |
| AND-08 | Backend interruption and recovery | PASS functionally, slow (owner); fixed and re-measured in MC-INTEGRATION-003 (AND-R4) | NOT RERUN |
| AND-09 | Duplicate SMS prevention | PASS (owner) | PASS: `FTRD359822` sent twice → one credit |
| AND-10 | Synthetic Telebirr SMS | PASS (after MC-BUG-003) | PASS: `TBRG359822` recorded as 300000 |
| AND-11 | Unrelated SMS rejection | PASS (owner) | PASS: senders `FAKETELEBR`, `251911000000`, `CBE` (synthetic body) produced no credit; device queue empty |
| AND-12 | Screen-off operation | PASS (owner) | NOT RERUN |
| AND-13 | Internet disconnection recovery | PASS functionally, unmeasured (owner); measured in MC-INTEGRATION-003 (AND-R5) | NOT RERUN |
| AND-14 | Device restart recovery | PASS (owner); MC-INTEGRATION-003 AND-R6 | NOT RERUN |
| AND-15 | Multiple consecutive payments | PASS (owner burst: 10 payments, 31,500 ETB, no loss or duplicates) | NOT RERUN |
| AND-16A | Owner physical-device feasibility | NOT RUN | DEFERRED (owner unavailable). Procedure: `docs/runbooks/physical-device-testing.md` |
| AND-16B | Client physical-device acceptance (Samsung Galaxy M13 SM-M135FU, Android 14) | NOT RUN | DEFERRED to Mon 14 Dec. Procedure: `docs/runbooks/samsung-m13-client-acceptance.md` |
| AND-17 | Genuine provider and matched payment verification | BLOCKED (no matched pairs; D02/D03) | BLOCKED. `private-evidence/` contains no files; development parsers for the supplied structures exist but are inactive (25 synthetic fixtures, `DevelopmentTemplatesTest`) |
| AND-08 / AND-13 re-test | Automatic recovery after backend outage / connectivity loss | See "Sync recovery" below | 2026-12-11, MC-INTEGRATION-003 |
| AND-R1 | APK upgrade with `adb install -r` keeps pairing, permission and Keystore key | PASS: `firstInstallTime` 2026-12-11 21:14:14 unchanged; RECEIVE_SMS granted; device `d_s2r5ykcsx2mj`; signed syncs accepted after upgrade | MC-INTEGRATION-003 |
| AND-R2 | Normal sync latency (target ≤ 5 s) | PASS: 0.585, 0.206, 0.178, 0.23 s, SMS sent → backend accepted | `recovery-runs.jsonl` |
| AND-R3 | Layout: status, server URL, pairing input and buttons visible; keyboard does not cover the focused field | PASS | `after-ui.png`, `after-ui-keyboard.png` |
| AND-R4 | Backend recovery ≤ 60 s (5-min and 2-min outages) | PASS 3/3: 12.2, 2.6, 0.16 s (baseline before fix: 299.6 s) | `recovery-runs.jsonl` |
| AND-R5 | Connectivity recovery ≤ 60 s (2-min outages) | PASS 2/2: 2.5, 0.7 s | same |
| AND-R6 | Queue persists across a device restart while offline; syncs after reconnect without opening the app | PASS: queue 1 → 1 across the reboot; accepted 15.7 s after the network was restored | same |
| AND-R7 | CBE 330000 and Telebirr 300000 captured with the correct account and payer | PASS | MC-INTEGRATION-003 §10 |
| AND-R8 | Same reference in two SMS gives one credit | PASS | same |
| AND-R9 | Unauthorized senders (`FAKETELEBR`, `251911000000`, `CBE`) dropped on the device | PASS | same |
| AND-R10 | Kotlin parser tests; synthetic and production debug APKs via the Gradle wrapper | PASS (6/6; both built) | same §9 |

## Telegram

| ID | Check | Result | Source |
|---|---|---|---|
| TG-01 | Bot identity via getMe matches brand metadata | PASS: id 9098408345, "M_S Trading", @mstrading01bot | `npm run telegram:check` |
| TG-02 | getWebhookInfo | PASS: no webhook set; 0 pending updates (URL never printed) | same |
| TG-03 | Mock customer commands, deep links, status, help, errors | PASS (11 tests) | `tests/e2e/telegram-bot.test.ts` |
| TG-04 | Admin authorization: forwarded commands, group commands, bot senders, callbacks, replayed updates, non-admin lookups | PASS | same |
| TG-05 | Access: identity-bound invite, forwarded-link decline, consumed/expired/revoked links, revocation, retries | PASS (existing and new tests) | `enrollment-access.test.ts`, `telegram-bot.test.ts` |
| TG-06 | Polling bridge: allowlist, single instance, offset persistence, graceful stop, bounded retries, redaction | PASS (fake Telegram API + real Worker app) | `tests/integration/telegram-bridge.test.ts` |
| TG-L1…L32 | Controlled live scenarios (L19–L22 added in MC-INTEGRATION-004; L1, L19, L20, L22 revised and L23–L32 added in MC-INTEGRATION-005A) | DEFERRED (live testing not authorized in 004 or 005A). Group and admin configured; second participant missing | `docs/runbooks/telegram-local-testing.md` |
| TG-07 | Offline live-test configuration check | PASS except "second test participant configured" (MISSING) on 2026-12-12; **all PASS on 2026-12-14** (6A-TG-02) | `node scripts/telegram-check.mjs --config` |
| TG-08 | Questionnaire callbacks: replayed, manipulated, expired, foreign, group, bot-sent | PASS | `tests/e2e/attribution.test.ts` |
| TG-09 | Bot lacking invite rights: 5 bounded attempts, then failed + admin alert, no access | PASS | `tests/e2e/enrollment-access.test.ts` |

## Attribution, analytics, reporting, dashboard (MC-INTEGRATION-004, synthetic)

| ID | Check | Result | Source |
|---|---|---|---|
| ATT-01 | Flow A: valid link → influencer1/affiliate_link, 3,000 ETB, no question | PASS | `attribution.test.ts`, `telegram-bot.test.ts` |
| ATT-02 | Flow B under the MC-INTEGRATION-004 rules (five answers) | PASS then; **superseded** by ATT-07 (owner decision D21) | `attribution.test.ts` (005A version) |
| ATT-03 | Invalid link → no discount, question asked | PASS | same |
| ATT-04 | First touch preserved (code and DB trigger); legacy labelling of existing rows | PASS | same; real-D1 upgrade of the owner's local database (counts unchanged) |
| ATT-05 | Price tampering ignored; price and pricing basis immutable | PASS | same; `schema.test.ts` |
| ATT-06 | Admin correction with reason and audit; non-admin refused; price unchanged | PASS | same |
| AN-01 | Analytics: hand-computed expectations incl. Addis boundaries, cohort vs period, zero denominators, refunds | PASS (13 tests) | `tests/unit/analytics.test.ts` |
| AN-02 | Real local D1: 181 values over 9 ranges and filters vs independent calculation; categories mutually exclusive | PASS under the 004 rules; **superseded** by AN-04 | `docs/evidence/mc-integration-004/analytics-check.json` |
| AN-03 | Full synthetic journey (WO-037 steps 1–19) reflected exactly in analytics and the daily report | PASS | `tests/e2e/journey.test.ts` |
| RPT-01 | Daily report: one per Addis day, deduplicated, immutable, Influencer 1 only, no personal data | PASS | `dashboard-reports.test.ts`; demo instance: scheduler run twice → 7 reports, 1 attempt each |
| RPT-02 | Mock delivery retry / permanent / ambiguous / missing recipient / disabled / live-mode fail-closed / resend | PASS | same |
| RPT-03 | Real email delivery | NOT RUN (not authorized; no provider or recipient) | — |
| DASH-01 | Auth: single-use code, POST-only consumption, expiry, viewer removal, logout, 401 for page/API/CSV without session | PASS | `dashboard-reports.test.ts`; demo instance via headless Edge |
| DASH-02 | Six pages render on desktop (1366 px) and phone (390 px) without horizontal overflow; no console errors | PASS (synthetic data) | `docs/evidence/mc-integration-004/dashboard-*.png` |
| DASH-03 | Dashboard on real Android/iPhone browsers | NOT RUN | — |
| RCPT-01 | Receipt text extraction: principal amount (not total debited, fees, VAT, balance), reference, provider, payer suffix | PASS (unit, 7 synthetic text fixtures) | `tests/unit/receipt-extraction.test.ts` |
| RCPT-02 | Browser OCR / PDF text / QR on synthetic images in headless Edge: reference and amount correct in 5/5 files; rejection paths (fake PNG, broken PDF, 9 MB); no CSP violation; same-origin only | PASS (synthetic layouts) | MC-INTEGRATION-004 report §12 |
| RCPT-03 | Synthetic-layout OCR field accuracy (Node) | 28/31 correct, 0 wrong values (3 not found) | same |
| RCPT-04 | Accuracy on genuine receipts | NOT RUN (no genuine files in `private-evidence/`) | — |
| AND-R11 | Kotlin parser + development-template tests | PASS 14/14 (SmsParser 5, RetryPolicy 1, DevelopmentTemplates 8) | `./gradlew :parser:test`, 2026-12-12 |
| SMOKE-01 | Updated smoke test on a fresh isolated Worker (real workerd + local D1) | PASS 24/24 | `SMOKE_URL=…8789 node scripts/smoke-local.mjs` |
| SMOKE-02 | Smoke test against the owner's 8787 Worker | NOT RUN (MC-ENV-002: needs an owner restart first) | — |

## Financial integrity (automated)

| ID | Check | Result |
|---|---|---|
| FIN-01 | Integer minor units (330000 / 300000) end to end | PASS (unit, e2e, smoke) |
| FIN-02 | Enrollment price, attribution and identity immutable (trigger) | PASS (schema test; smoke "immutable price trigger active") |
| FIN-03 | One allocation per credit; concurrent approvals → exactly one | PASS (e2e; smoke on real D1) |
| FIN-04 | Manual review gate (auto-match off) | PASS (smoke "auto-match off -> claim in review") |
| FIN-05 | Synthetic events isolated (flagged; refused in production config) | PASS (e2e) |

## MC-INTEGRATION-007C (2026-12-15; local; synthetic and fictional only, no genuine receipts; laptop container, not the VPS; no physical phone, no live Telegram)

| ID | Check | Result | Evidence |
|---|---|---|---|
| 7C-01 | `npm run verify` (secrets 668 files, l10n 60 messages / 22 buttons, lint, typecheck, tests, Worker build) | PASS: 372 passed, 2 skipped (opt-in), 0 failed (007B: 337) | `docs/evidence/mc-integration-007c/regression/verify-full.txt` |
| 7C-02 | Kotlin parser tests (Android source unchanged since 007B) | PASS 18/18 | `./gradlew :parser:test` |
| 7C-03 | Isolated smoke on `wrangler dev` (8799, fresh database, migrations 0001–0009), Bertemios claim at 315000 | PASS 31/31 | `regression/smoke-isolated-8799.txt` |
| 7C-04 | Dashboard roles on the real runtime: owner both sections, support no analytics, finance no tickets, unknown user refused | PASS | `regression/dashboard-roles-runtime-8799.md` |
| 7C-05 | Parser on perfect text (WO-185): A 19/27, S 20/20, B 0/19 (correct), 0 unsafe | PASS (the parser loses no acceptable reference) | `ocr-benchmark/README.md` |
| 7C-06 | OCR benchmark, same 66 documents: automatic references 007B 27, 007C Tesseract 29, PaddleOCR 35, hybrid 36; unsafe 0 for every engine | PASS (synthetic/fictional; genuine accuracy not measured) | `ocr-benchmark/summary.json` |
| 7C-07 | 32-fixture synthetic acceptance, Tesseract and hybrid | PASS: 15 exact / 8 safe fallback / 4 flagged / 5 rejected; **0 incorrect unflagged** (007B: 14/9/4/5/0; the intermediate page-mode bug gave 1 incorrect, fixed as MC-REC-018) | `receipt-acceptance-32/`, `receipt-acceptance-32-hybrid/` |
| 7C-08 | 19 fictional fixtures through the isolated harness, hybrid engine, EN and AM | PASS 19/19 and 19/19 (fictional formats refused by design; amounts read) | `qa-harness/` |
| 7C-09 | Reader in a 2 vCPU / 4 GB hardened container: Tesseract 12/20 at 266 MiB; hybrid 19/20 at 726 MiB; PaddleOCR 19/20 at 795 MiB; no OOM | PASS after fixing MC-OCR-001 (oneDNN made PaddleOCR fail 0/20) | `container/README.md` |
| 7C-10 | Hybrid processor in the paddle image: `/health` and `/ready` 200, container `healthy`, non-root | PASS (local Worker through a relay) | `container/README.md` |
| 7C-11 | Two readers in one 2 vCPU container | FAIL as a configuration (no throughput gain, hit the 64-process limit, 1 receipt fell back): run one processor | `container/results.json` |
| 7C-12 | Three-tier pricing and WO-213 mixed campaign: 945,000 collected, 50,000 commission, 895,000 company share; Bertemios no commission; dashboard = email | PASS (automated) | `tests/e2e/commission.test.ts`, `attribution.test.ts` |
| 7C-13 | Credit with no recorded receiving account cannot be approved (MC-PAY-004) | PASS (automated) | `financial-integrity.test.ts` |
| 7C-14 | Customer support: tickets, replies in the customer's language, notes never sent, idempotent replies, retries, roles on every route, off by default | PASS (automated, mock Telegram) | `tests/e2e/support.test.ts` |
| 7C-15 | About text exactly as supplied, same in both languages, one message within the 4,096-unit Telegram limit | PASS (automated) | `tests/unit/about-content.test.ts` |
| 7C-16 | Genuine CBE / telebirr receipts (set C), genuine SMS and notification formats | BLOCKED (none supplied) | MC-REC-003, MC-AND-005 |
| 7C-17 | Production APK signing | BLOCKED (no authorization to create a client key; 007B unsigned candidate unchanged) | MC-AND-006 |
| 7C-18 | Real VPS measurement | NOT RUN (no access; specification unverified) | `docs/runbooks/ovhcloud-vps-deployment.md` |
| 7C-19 | Founder checklist G-01..G-18 (Telegram test accounts, phone, dashboard) | NOT RUN (founder) | `docs/runbooks/founder-acceptance-007c.md` |
| 7D-A1 | Worker-level Telegram test-user gate, all 25 WO-007D-05 cases through the webhook route | PASS (automated, mock and stubbed live transport) | `tests/e2e/telegram-gate.test.ts` (20 tests), `tests/integration/telegram-bridge.test.ts`, `tests/unit/production-config.test.ts` (staging template) |
| 7D-A2 | Cloud staging: authorized admin and customer, unauthorized account, dashboard, isolation | NOT RUN (owner: deployment not authorized for the developer) | `docs/runbooks/cloudflare-staging-deployment.md` §10–14 |

## MC-INTEGRATION-007B (2026-12-14; local, synthetic and fictional; emulator; no physical phone, no live Telegram)

| ID | Check | Result | Evidence |
|---|---|---|---|
| 7B-01 | `npm run verify` (secrets, l10n 54 messages / 21 buttons, lint, typecheck, tests, Worker build) | PASS: 337 passed, 2 skipped (opt-in), 0 failed | `docs/evidence/mc-integration-007b/verify-full.txt` |
| 7B-02 | Kotlin parser tests | PASS 18/18 | `./gradlew :parser:test` |
| 7B-03 | Isolated smoke on `wrangler dev` (8799, fresh database, migrations 0001–0007) | PASS 31/31 | report §H |
| 7B-04 | 32-fixture synthetic receipt acceptance | PASS: 14 exact / 9 safe fallback / 4 flagged / 5 rejected as expected; 0 incorrect unflagged (same as 007A) | `docs/evidence/mc-integration-007b/receipt-acceptance-32/` |
| 7B-05 | 19 eligible fictional fixtures, EN and AM | PASS 19/19 and 19/19 (provider and reference unsupported by design; amount read) | `docs/evidence/mc-integration-007b/fictional-19/` |
| 7B-06 | Final EN/AM conversation: no confirm/edit, no amount/payer questions, one test notice at /start | PASS (automated) | `telegram-native`, `telegram-first`, `telegram-bot`, `sms-first-007a` tests |
| 7B-07 | Commission: 500 ETB per verified Influencer 1 payment; 1/10/100/1,000 payments; mixed 100/50/100 = 780,000 / 50,000 / 730,000 ETB; dashboard = email; no duplicate earning | PASS (automated) | `tests/e2e/commission.test.ts` |
| 7B-08 | Wrong-recipient credit refused on `/approve` | PASS (automated) | `financial-integrity.test.ts` |
| 7B-09 | Cross-channel corroboration: same facts give one credit and two observations, no alert; different facts give an alert | PASS (automated) | `device-reconciliation.test.ts` |
| 7B-10 | QA APK 0.3.0 `adb install -r` over 0.2.0 keeps pairing and key | PASS (emulator) | signed heartbeat accepted; `android-qa-0.3.0-after-upgrade.png` |
| 7B-11 | Ordinary SMS counted (seen 1, ignored 1), no event, no credit | PASS (emulator) | report §D |
| 7B-12 | Synthetic bank SMS end to end on the emulator with 007B | NOT RUN (would write into the founder's phone database) | covered by 7B-03 and e2e |
| 7B-13 | Notification channel on a device | NOT RUN (needs notification access on a device) | founder F-15 |
| 7B-14 | Founder checklist F-01..F-18 (unified env, both Telegram test accounts, physical phone) | NOT RUN (founder) | `docs/runbooks/founder-acceptance-007b.md` |
| 7B-15 | Genuine receipts, SMS and notification formats | BLOCKED (no genuine evidence) | — |
| 7B-16 | Production APK | Built, **unsigned, not installable** | report §I |

## MC-INTEGRATION-007A (2026-12-14; local, synthetic and fictional; no physical phone used)

| ID | Check | Result | Classification | Evidence |
|---|---|---|---|---|
| 7A-AND-01 | Kotlin parser tests (16, incl. any-sender QA templates) | PASS | Locally verified | `docs/evidence/mc-integration-007a/kotlin-tests.txt` |
| 7A-AND-02 | QA APK built, debug-signed, verifies, min SDK 26, target 35, no native code, no embedded secrets | PASS | Locally verified | `apk-metadata.txt`, `apk-build-information.md` |
| 7A-AND-03 | Production-candidate APK | BUILT, UNSIGNED: not installable | Locally verified | same |
| 7A-AND-04 | Install and run on the emulator | NOT RUN (this batch) | | |
| AND-PHY-01..26 | Physical-phone acceptance | NOT RUN: owner to perform (`docs/runbooks/physical-phone-acceptance-007a.md`) | | |
| 7A-BE-01 | Receiving-event route, 12 direct checks (valid, wrong key, unknown, revoked, duplicate, modified body, replay, bad amounts, unsupported provider/currency, wrong account, missing reference, synthetic in production) | PASS | Synthetic test verified | `tests/e2e/sms-first-007a.test.ts` |
| 7A-PAY-01 | Claim keeps receipt evidence separately; partial reads; statement approval needs the amount; scenarios C to H | PASS | Synthetic test verified | same |
| 7A-OCR-01 | Older 32-fixture suite after the reader change | PASS: 14 exact, 9 safe fallback, 4 flagged, 5 rejected, 0 incorrect unflagged | Synthetic | `acceptance-32-run.txt` |
| 7A-OCR-02 | New fictional set (19): amount 19/19, status 19/19, 0 wrong, 1 OCR pass per screenshot, median 2.0 s | PASS | Fictional, laptop | `v3-reader-007a.md` |
| 7A-QA-01 | 006C interactive QA, 19 fictional scenarios, after updating the harness customer for the partial-read step | PASS: 19/19 EN, 19/19 AM | Fictional, harness | restricted reports `private-qa/ms-trading-v3/reports/run-all-*-007a.json` |
| 7A-VER-01 | `npm run verify` | PASS: 322 passed, 2 skipped (opt-in), 0 failed | Locally verified | `verify-full.txt` |
| 7A-SMOKE-01 | Isolated Worker smoke | NOT RUN (time) | | |
| 7A-GEN-01 | Genuine CBE / telebirr notification or receipt | NOT RUN: no genuine evidence | | |

## MC-INTEGRATION-006C (2026-12-14; audited FICTIONAL dataset in an isolated in-memory Worker; mock Telegram; simulated reviewer)

| ID | Check | Result | Evidence |
|---|---|---|---|
| 6C-FIX-01 | Dataset integrity: 20 manifest entries, 19 inputs (12 PNG, 7 PDF) + 1 held, 20/20 SHA-256 recomputed and matching, distinct, magic bytes, audit CSV agrees, private-qa/ git-ignored | PASS (13/13 checks) | `docs/evidence/mc-integration-006c/fixture-integrity.txt` |
| 6C-QA-01 | All 19 eligible scenarios, English conversation, actual vs restricted expected outcome | PASS 19/19 (simulated reviewer; see caveat in the report) | `scenario-results-en.md` |
| 6C-QA-02 | All 19 eligible scenarios, Amharic conversation | PASS 19/19; extraction identical to English | `scenario-results-am.md`, `transcripts-am.json` |
| 6C-QA-03 | Test entitlement sink: accepted scenarios end in exactly one mock invite; no real Telegram call; held fixture never runs | PASS (6 simulated entitlements per language) | scenario results |
| 6C-QA-04 | Harness automated tests (invented scenarios): empty events inject nothing, delayed events, ledger outage/recovery, untrusted + trusted, bad signature 401, replay, amount disagreement EN/AM, scenario independence, unknown/held file refusal | PASS 9/9 | `tests/e2e/qa-harness.test.ts` |
| 6C-QA-05 | Policy unit tests (adapter, ledger, reviewer, label mapping, restricted-data isolation static check) | PASS 23/23 | `tests/unit/qa-policy.test.ts` |
| 6C-RCP-01 | Fictional receipt extraction: provider 0/19 (unsupported, by design), reference 0/19 (hyphenated, by design), amount 13/19 exact (was 2/19), status 15/19; 0 incorrect unflagged | RECORDED (not a pass/fail of genuine accuracy) | `receipt-extraction.md` |
| 6C-RCP-02 | 32-fixture synthetic receipt regression after the reader changes | PASS: 14 exact (was 9), 9 fallback, 4 flagged, 5 rejected, 0 incorrect unflagged | `receipt-regression/` |
| 6C-VER-01 | `npm run verify` | PASS: 303 passed, 2 skipped (opt-in), 0 failed | `verify-full.txt` |
| 6C-SMOKE-01 | Isolated Worker smoke on this batch's code (port 8797, own database, example vars) | PASS 31/31 | `smoke-test-results.txt` |
| 6C-CTR-01 | Linux image rebuilt with the new reader; offline (`--network none`) receipt read inside the image | PASS (R02-std exact, R03 exact, encrypted refused) | `container/` |
| 6C-LIVE | Genuine receipts, genuine payment verification, live Telegram, real group admission | NOT RUN (not authorized / no evidence) | — |

## MC-INTEGRATION-006B (2026-12-14; synthetic fixtures; mock Worker/reader on a fake clock; owner results as reported)

Owner results below are as reported by the owner on 2026-12-14 and are not re-run by the agent. Earlier rows are kept as they were.

| ID | Check | Result | Evidence |
|---|---|---|---|
| 6B-OWN-01 | Smoke on the owner's restarted 8787 (supersedes SMOKE-02 "NOT RUN" rows) | **PASS 31/31 (owner-confirmed)**; MC-REPORT-001 closed | owner report |
| 6B-OWN-02 | Gmail inbox receipt of the 006A Resend test email (6A-EML-02) | **PASS (owner-confirmed)**; no further email sent | owner report |
| 6B-OWN-03 | Email appearance approval | NOT CONFIRMED (separate from delivery) | — |
| 6B-OWN-04 | Classic dashboard | ACCEPTED (owner) | — |
| 6B-OWN-05 | Midnight dashboard | Inspected, NOT ACCEPTED as final; refinement DEFERRED (owner) | — |
| 6B-PRC-01 | Fixed 4 s retry for unreachable/timeout/5xx; no give-up; 429 Retry-After; 401/403 stops without restart loop; no overlapping requests; shutdown cancels the wait | PASS (22 fake-clock tests) + real container: polls 4 s apart, `/ready` 503, 0 restarts | `retry-timing-results.json`, `container/run-unreachable.txt` |
| 6B-PRC-02 | Download interruption: before/during download, recovery, cancellation (409), lease ending, 413/unsupported not re-downloaded, reader crash survived | PASS (mock Worker) | `processor-recovery-results.json` |
| 6B-PRC-03 | Result submission: Worker down after OCR then back (OCR once, same body), lost ack then 409, cancelled/superseded 409, rejected 400, lease ending; Worker refuses an expired-lease result and a stale holder | PASS (mock + real Worker routes) | `result-submission-recovery.md` |
| 6B-PRC-04 | Health: liveness vs readiness; starting/reconnecting/disconnected/busy/operational/configuration_error; no token/lease/reference in health | PASS (unit + container) | `processor-health-results.md` |
| 6B-RCP-01 | Synthetic extraction acceptance, 32 cases (R01-R17 incl. variants + 7 PDF/QR cases), production isolated reader | 9 exact, 5 flagged, 13 safe fallback, 5 rejected as expected, **0 incorrect unflagged** after MC-REC-007 fix (2 before), 0 unexpected failures | `receipt-acceptance-summary.md` |
| 6B-RCP-02 | Genuine CBE / telebirr receipts (G01-G03) | NOT RUN (owner-supplied authorized evidence needed) | — |
| 6B-RCP-03 | Amharic-script receipts | NOT RUN; OCR has the English model only | — |
| 6B-Q-01 | Queue regression: 100/250/500 waiting jobs (mock reader), busy vs down, cancellation, late result | see `queue-regression-results.md` | `queue-staged-run.txt` |
| 6B-FIN-01 | Targeted financial/receipt regression after the processor and Worker changes | PASS 109/109 | `financial-integrity-results.md` |
| 6B-VER-01 | `npm run verify` | PASS (see report for counts) | `verify-full.txt` |
| 6B-CTR-01 | Linux amd64 image rebuilt with the 006B code and run | PASS after MC-CTR-001 fix | `container/` |
| 6B-SMOKE-01 | Isolated Worker smoke on this batch's code | NOT RUN (time budget) | — |
| LIVE-* | Live Telegram, physical phones, genuine payments | NOT RUN | — |

## MC-INTEGRATION-006A (2026-12-14; synthetic; mock Telegram; one real email)

Levels: **auto** = automated test; **local** = real `wrangler dev` + local D1; **sim** = simulated clock or mock reader; **real** = a real external service. Nothing here is live-Telegram, physical-device or genuine-provider acceptance. WO-109/110 (new receipt fixtures, expanded OCR/PDF/QR acceptance) are **DEFERRED BY OWNER**, neither passed nor failed: `docs/runbooks/receipt-acceptance-testing.md`.

| ID | Check | Result | Evidence |
|---|---|---|---|
| 6A-WEB-01 | Customer website gone from every environment: `/` → `/dashboard`, old `/api/*` and page routes 404, no flag can turn it back on | PASS (auto + local) | `f1f0ae5`; smoke "customer website removed" |
| 6A-AUTH-01 | Demo sign-in internal_error reproduced on a copy, root cause found (missing migrations 0004/0005), fixed; verified on the owner's own 8789 | PASS (local) | `authentication/demo-signin-root-cause.md`, `demo-database.md` |
| 6A-AUTH-02 | Login scripts (`dashboard:login`, `dashboard:login:demo`): Worker down, missing migrations, unknown admin, wrong environment give actionable errors | PASS (local) | `authentication/login-script-checks.txt` |
| 6A-AUTH-03 | Branded sign-in states (ready, invalid, expired, already used, access denied, required, 503) with single use, CSRF, expiry, role checks kept | PASS (auto + local screenshots) | `dashboard-auth.test.ts`; `authentication/*.png` |
| 6A-DSH-01 | Classic theme unchanged apart from the theme switch; Midnight theme with persisted choice | PASS (auto + local); owner approval of Midnight NOT RUN | `dashboard-auth.test.ts`; `dashboard-classic/`, `dashboard-midnight/` |
| 6A-DSH-02 | Both themes at 360/375/390/412/768/1024/1440/1920 px: no sideways scroll, no console errors; all six pages at 1440 and 390 | PASS (local, Edge emulation; 48 checks per theme) | `overflow-report.json` in each folder |
| 6A-DSH-03 | Dashboard on real phones | NOT RUN | — |
| 6A-EML-01 | One real synthetic report email via Resend to the owner-authorized address | PASS (real): HTTP 200, message id recorded, sent once, no retry | `email-delivery/README.md`, `send-result.json` |
| 6A-EML-02 | Gmail inbox receipt, spam check, desktop/phone appearance | NOT RUN (owner to confirm) | morning checklist part B |
| 6A-EML-03 | No environment sends real email automatically after the test | PASS (config review) | `email-delivery/README.md` |
| 6A-TG-01 | Second test account 1418141322 allowlisted as an ordinary customer; refused 17 admin/dashboard commands with no side effects; primary 477462298 keeps admin rights | PASS (auto, mock) | `test-accounts.test.ts`; `telegram/config-check.txt` |
| 6A-TG-02 | Offline live-test configuration check | PASS (all items incl. second participant) | `node scripts/telegram-check.mjs --config` |
| 6A-FIN-01 | 16 financial-integrity / duplicate-claim scenarios (11 new tests + existing coverage) | PASS (auto; payment suites 98/98) | `financial-integrity/README.md`, `test-run.txt` |
| 6A-Q-01 | Receipt queue at 100/250/500 jobs, 0.8 s and 2.5 s per job, processor down, busy processor (MC-REC-004) | PASS 8/8 (sim; not real OCR throughput) | `queue-load-tests/queue-run.txt` |
| 6A-SCALE-01 | 25k participants / 5k paid and 50k / 10k: analytics totals exact; endpoint 492 ms / 1119 ms; report 1.07 s / 2.25 s; claim path ≈ 3–4 ms | PASS (local, in-process node:sqlite; not Cloudflare D1) | `queue-load-tests/campaign-scale-run.txt` |
| 6A-CTR-01 | Processor container: linux/amd64 build, non-root, read-only root, 1 GiB / 64 pids, healthy; EN screenshot and AM PDF read through it; restart and wrong-token behaviour | PASS (local Docker) | `container/README.md` |
| 6A-VER-01 | `npm run verify` (secrets 481 files, catalogue, lint, typecheck, 246 passed + 2 opt-in skipped in 24 files, Worker build) | PASS, first run | `regression/verify-full.txt` |
| 6A-SMOKE-01 | Smoke on an isolated copy of the demo database (8798) | PASS 31/31 | `regression/smoke-isolated-8798.txt` |
| SMOKE-02 | Smoke on the owner's 8787 | NOT RUN (8787 not answering, MC-ENV-003; MC-REPORT-001 open) | — |
| LIVE-* | Live Telegram (0/36), physical phones (AND-16A/16B), genuine providers (AND-17), deployment | NOT RUN (not authorized in this batch) | — |

## MC-OVERNIGHT-002 (2026-12-13; synthetic; mock Telegram and email; emulator, no physical phone)

Level of each result: **auto** = automated test; **mock** = simulated Telegram/email; **emu** = Android emulator; **local** = real `wrangler dev` + local D1. Nothing here is physical-device, live-Telegram or genuine-provider acceptance.

| ID | Check | Result | Evidence |
|---|---|---|---|
| ON2-AND-01 | Redesigned receiver screen: one overall status, details list, settings/pairing section, version and environment footer | PASS (emu) | `docs/evidence/mc-overnight-002/android/after-*.png` |
| ON2-AND-02 | Overall-status rule (unpaired, permission, action required, disconnected, sync pending, stale, operational) | PASS (auto) | `ReceiverStatusTest.kt`; Kotlin `:parser:test` 15/15 |
| ON2-AND-03 | In-place update (`adb install -r`) keeps pairing `d_s2r5ykcsx2mj`, SMS permission and first-install time | PASS (emu) | `android/README.md` |
| ON2-AND-04 | Server down: retries 10/20/40 s stay "Disconnected", no false "successful sync" (MC-AND-004) | PASS (emu) | `android/after-disconnected.png`, logs in `android/README.md` |
| ON2-AND-05 | Recovery from Disconnected to Operational after the server returns | NOT RUN (needs the owner's 8787 running) | — |
| ON2-AND-06 | Font scale 1.3, 720×1280 small screen, keyboard keeps the focused field visible, content never under the status bar | PASS (emu) | `android/after-font-1.3.png`, `after-small-screen-font-1.3.png`, `after-keyboard.png` |
| ON2-AND-07 | New screen design approved by the owner | NOT RUN (owner review; founder manual C-03) | — |
| ON2-AND-08 | Synthetic and production debug APKs build | PASS | hashes in `android/README.md` |
| ON2-DSH-01 | Six dashboard pages at 1440, 1280, 1024, 768, 412, 390, 375, 360 px: no sideways scroll, no console errors | PASS (local, Edge browser emulation; 48 captures) | `dashboard/viewport-check.json`, `dashboard/after/` |
| ON2-DSH-02 | Keyboard: visible focus on every control, Enter switches pages, every chart has a table view | PASS (local) | `dashboard/keyboard-check.txt` |
| ON2-DSH-03 | Receipt reader poll status on Operations (recent / not polling) | PASS (auto) | `dashboard-reports.test.ts` |
| ON2-DSH-04 | Dashboard on real phones; owner's approval of the look | NOT RUN | — |
| ON2-TG-01 | Shorter language-settings prompt, localized receipt status labels, fee-matched amount example | PASS (auto, mock) | `7aa0cdc`; telegram tests |
| ON2-REC-01 | OCR look-alike characters in a reference are flagged for the customer, never changed | PASS (auto) | `7aa0cdc`; receipt tests |
| ON2-REC-02 | Load: 10 consecutive, 25 simultaneous, 50 queued synthetic receipts; large and malformed inputs | PASS (local, synthetic) | `processor-load.md`, `processor-load.json`, `processor-load-1core.json` |
| ON2-REC-03 | Processor/Worker restart, expired lease, duplicate result, stale result, cancellation, language change, auth failure | PASS (auto + local) | `processor-recovery.md` |
| ON2-SEC-01 | Security review fixes SEC-01…SEC-06c each with a regression test | PASS (auto) | `security-findings.md` |
| ON2-EML-01 | Resend transport with mocked HTTP: success, temporary and permanent failure, unknown outcome not resent, fails closed unless fully configured | PASS (auto, mock HTTP) | `ae34991`; email tests |
| ON2-EML-02 | Real email delivery | NOT RUN (not authorized; no provider account) | — |
| ON2-RPT-01 | Populated campaign: one new daily report generated and inspected; duplicate scheduler runs add nothing; analytics 267 + report 15 checks | PASS 282/282 (local) | `reporting-verification.md`, `analytics-and-report-check.json` |
| ON2-DEP-01 | Processor container image builds | NOT RUN then (Docker engine not running); PASS in 006A (6A-CTR-01) | MC-DEPLOY-001 |
| ON2-TEST-01 | Five consecutive full test runs after the MC-TEST-001 fix | PASS 5/5 (208/208 each) | `mc-test-001-run1..5.txt` |
| VER-02 | Final `npm run verify` (secrets 394 files, catalogue check, lint, typecheck, 229 tests in 20 files, Worker build) | PASS, first run, no reruns | `verify-final.txt` |
| SMOKE-06 | Smoke on the isolated 8796 Worker (fresh DB, `--test-scheduled`) | PASS 31/31 | `smoke-isolated-8796-final.txt` |
| SMOKE-02 | Smoke on the owner's 8787 | NOT RUN (owner action; MC-REPORT-001 open) | — |
| LIVE-* | Live Telegram scenarios (0/36), physical phones (AND-16A/16B), genuine provider evidence (AND-17) | NOT RUN (not authorized in this batch) | — |

## MC-INTEGRATION-005B (2026-12-13, synthetic; mock Telegram, generated receipts)

Nothing live was run: no Telegram message, no email, no phone, no real receipt. No Android source changed, so no APK was rebuilt and the Kotlin tests were not rerun (AND-R11 stands). The approved Android and email designs were not touched. TGF-02 (attachments never downloaded) is **superseded** by RX-01..RX-10: files are now read by the receipt processor.

| ID | Check | Result | Source |
|---|---|---|---|
| L10N-01 | First contact: bilingual welcome W00 exactly, two equal buttons, no price/question/discount, no auto-selected language | PASS (mock) | `telegram-native.test.ts`, `telegram-bot.test.ts`; `transcript-en.md` |
| L10N-02 | English and Amharic selection; saved language survives a Worker restart; returning user not asked again | PASS (mock) | `telegram-native.test.ts`; smoke "language saved (am)" |
| L10N-03 | `/language` and menu **Change Language**: confirmation W01 + same step; invalid, 8-day-old, foreign-user and group presses change nothing; replay idempotent | PASS (mock) | `telegram-native.test.ts` |
| L10N-04 | Language change keeps attribution, affiliate, price, enrollment, claim, pending receipt job; notices rendered in the language saved at delivery | PASS (mock) | `telegram-native.test.ts` |
| L10N-05 | Every message in both languages with identical placeholders; renders without `{…}`; Amharic text is Ethiopic; Amharic button labels have no English in parentheses; variables HTML-escaped | PASS (63 messages, 25 buttons) | `telegram-native.test.ts` |
| L10N-06 | All 58 M-/N-series IDs in both specifications mapped (M24–M29 admin, English by design) | PASS (scripted comparison) | `docs/localization/localization-coverage-report.md` |
| L10N-07 | Amharic rendering on a real phone | NOT RUN (live L3) | — |
| PRC-02 | No price or discount before the source is known (EN/AM); affiliate entry shows only 3,000; Influencer 2 3,000; M_S Trading 3,300 | PASS (mock) | `telegram-native.test.ts`; `affiliate-and-questionnaire.md` |
| ATT-13 | Valid link recorded before the language step and unchanged through language changes; invalid link gives the two-option question and no discount | PASS (mock) | same |
| NAV-01 | Button-driven journey from start to claim without typing a command; commands kept as shortcuts; old/foreign flow buttons refused (rotating nonce) | PASS (mock) | `telegram-first.test.ts`, `telegram-native.test.ts` |
| RX-01 | Photo (PNG/JPEG/WebP) → processor → details → Confirm → canonical claim at the fee; not "verified"; enrollment stays unpaid | PASS (mock + real reader) | `telegram-native.test.ts` |
| RX-02 | PDF with text layer + QR; scanned PDF via OCR | PASS (synthetic) | `receipt-reader.test.ts`, `telegram-native.test.ts` |
| RX-03 | QR decoding; OCR/QR disagreement → conflict → another receipt or manual entry; 0/O, 1/I misreads not a conflict | PASS (synthetic) | same |
| RX-04 | Correction: Edit Details → reference / amount; amount ≠ fee → mismatch, nothing submitted; payer digits asked when absent | PASS (mock) | `telegram-native.test.ts` |
| RX-05 | Unsupported type, oversized, bad signature, malformed, encrypted, >10-page PDF, decompression-bomb header → refusal with guidance | PASS | `receipt-reader.test.ts`, `telegram-native.test.ts` |
| RX-06 | Processor down → nothing queued, manual offered; job not picked up in 3 min → timeout notice; job-time limit → `timeout`, processor keeps working (MC-REC-001 regression) | PASS | same |
| RX-07 | Duplicates (same file while reading / after), one open job per user, 10 per day | PASS (mock) | `telegram-native.test.ts` |
| RX-08 | Wrong state (not registered, no flow, provider not chosen); cancel during processing → result 409, no message | PASS (mock) | same |
| RX-09 | Processor routes: 404 without token, 401 wrong token, strict result schema (extra field, fractional amount, unknown error → 400), file only while leased | PASS | `telegram-native.test.ts`, smoke |
| RX-10 | Privacy: only permitted fields stored, no file bytes, deletion after 7 days; token and Telegram file URL never in customer messages or lease responses; processor logs carry no token, reference or amount | PASS | `telegram-native.test.ts`, `receipt-processor.test.ts` |
| RX-11 | Real processor service: lease → download → read → post, `--once`, single instance, gives up on 401, refuses plain http to a remote host and short tokens | PASS | `receipt-processor.test.ts`; manual second-instance check |
| RX-12 | End to end on real `wrangler dev` (8796, fresh DB) with the processor: EN screenshot 3.1 s and AM PDF 1.1 s from sending to details; claims created | PASS (synthetic) | `workerd-receipt-demo-en-screenshot.txt`, `-am-pdf.txt` |
| RX-13 | Benchmark (synthetic): 0.3–0.9 s per receipt, 2.9 s rotated, peak RSS ≈ 280 MB | MEASURED | `receipt-benchmark.json` |
| RX-14 | Accuracy on genuine CBE / telebirr receipts | NOT RUN (no authorized genuine files; MC-REC-003) | — |
| RX-15 | Live Telegram file download (`getFile` against the real API) | NOT RUN (live testing not authorized) | — |
| WEB-05 | Customer website off by default (`/`, `/api/*` 404); dashboard and brand assets served; full enrollment without any website route | PASS | `telegram-native.test.ts`; smoke "customer website off by default" |
| MOCK-01 | Mock file/call routes only with mock mode + `ENVIRONMENT=local` + loopback + webhook secret | PASS | `telegram-native.test.ts` |
| MIG-01 | Migration 0004 on a fresh database and on a copy of the owner's 8787 database: tables added; 24 participants / 24 enrollments / 23 claims / 58 credits / 14 allocations / 148 audit rows identical before and after; languages NULL (picker at next contact) | PASS (copy only; the real 8787 database is not migrated) | report §Migrations |
| SMOKE-06 | Updated smoke on a fresh isolated Worker (8796) | PASS 31/31 | `smoke-isolated-8796.txt` |
| SMOKE-02 | Smoke against the owner's 8787 Worker | NOT RUN (8787 not running; MC-REPORT-001 open) | — |
| VER-02 | `npm run verify` (secrets, lint, typecheck, 208 tests, build) | PASS (run 1); full test runs: 2 of 4 passed 208/208, 2 failed only on the bridge timeout (MC-TEST-001) | `verify-run1.txt`, `vitest-run2.txt`, `vitest-run3.txt` |
| TG-L1…L36 | Controlled live scenarios (rewritten for 005B) | NOT RUN (not authorized; second participant missing) | `docs/runbooks/telegram-local-testing.md` |

## MC-INTEGRATION-005A (2026-12-12, synthetic; mock Telegram and email)

Owner approvals recorded (appearance only, not runtime behaviour): **Android receiver visuals on the emulator** (MC-BUG-002) and **influencer email design**. Neither component's design was changed in 005A; no Android source changed, so no APK was rebuilt and the Kotlin tests were not rerun (AND-R11 stands: 14/14 on 2026-12-12 in 004).

| ID | Check | Result | Source |
|---|---|---|---|
| ATT-07 | Direct-entry question has exactly two buttons (Influencer 2 name, M_S Trading); no Influencer 1 / friend / organic / other / unknown / not sure | PASS | `attribution.test.ts`; transcripts; website `*-02-source-question.png` |
| ATT-08 | Removed answers refused at every layer: callback codes `i1`/`or`/`ot`, website contract, `/correct_source`, DB triggers (insert and update) | PASS | `attribution.test.ts` |
| ATT-09 | Unanswered question stays `pending`: cannot register, no price, never counted as M_S Trading | PASS | `attribution.test.ts`, `telegram-first.test.ts`, smoke |
| ATT-10 | Influencer 1 only with a valid link; invalid, disabled and other-campaign codes give no discount and show the two-button question; repeated link changes nothing | PASS | `attribution.test.ts`, transcripts |
| ATT-11 | Admin correction cannot create Influencer 1 (no link evidence); only influencer2 / client_ads with reason and audit; existing price unchanged | PASS | `attribution.test.ts` |
| ATT-12 | Migration 0003 on an existing database keeps legacy rows unchanged and maps them to `legacy_*` (never M_S Trading, never link traffic) | PASS (test) and on real local D1: owner's `state` and `state-demo` row counts identical before and after | `attribution.test.ts`; report §Migrations |
| PRC-01 | Prices 330000 / 300000 / discount 30000 in integer minor units; Influencer 1 link and Influencer 2 → 300000, M_S Trading → 330000; no stacking; price immutable; client-supplied amount or price ignored | PASS | `domain.test.ts`, `attribution.test.ts`, `website-demo.test.ts` (re-sign-in cannot reprice), smoke |
| TGF-01 | Bot-only journeys for all three sources to admission, no website call; amount never typed by the customer | PASS (mock) | `telegram-first.test.ts`; `docs/evidence/mc-integration-005a/telegram-transcripts.md` |
| TGF-02 | Photo / document never downloaded (`getFile` never called); polite refusal | PASS (mock) | same |
| TGF-03 | Claim conversation: invalid input, `/cancel`, open claim, rejected-claim resubmission, 30-min expiry, isolation from other users and groups, enrollment closed | PASS (mock) | `telegram-first.test.ts` |
| TGF-04 | Repeated `/start` resumes without a duplicate participant or a repeated question | PASS (mock) | same; transcripts |
| TGF-05 | Telegram-first block against real `wrangler dev` + local D1 | PASS | smoke (fresh and upgraded copies) |
| AN-04 | Real local D1: **267 values** (9 ranges/filters × 23, 5 marketing rows × 7, no-other-category, mutual exclusivity) vs independent calculation under the final rules | PASS 267/267 (fresh `state-demo2`, 2026-12-12) | `docs/evidence/mc-integration-005a/analytics-check.json` |
| AN-05 | Dashboard shows three active sources, a separate "Not yet attributed" note and a separate legacy table | PASS (synthetic) | `dashboard-reports.test.ts`; `dashboard-*-marketing.png` |
| RPT-04 | Influencer 1 email contains affiliate-link performance only; no self-reported block; no Influencer 2 report | PASS | `dashboard-reports.test.ts`; demo run: 7 reports, all `influencer1`, all `simulated` |
| RPT-05 | Email design unchanged apart from the removed section | PASS (visual comparison) | `sample-daily-email-mobile.png` (005A) vs (004) |
| RPT-06 | Leftover 6-hour `report` outbox rows are never sent; history kept | PASS | `reports-admin.test.ts`; smoke on upgraded copy (4 history rows kept) |
| WEB-01 | Optional website first screen has a working next step in every configuration (demo, https widget, no sign-in configured, closed) | PASS (desktop 1366 px, mobile 390 px) | `docs/evidence/mc-integration-005a/website/` |
| WEB-02 | Demo mode only with `WEBSITE_DEMO=true` + `ENVIRONMENT=local` + loopback host; synthetic login passes the real check; tampered login refused; logout keeps enrollment and price | PASS | `website-demo.test.ts`; spoofed-host probe |
| WEB-03 | All website stages demonstrated: initial, sign-in, question, regular / link / Influencer 2 fees, validation, screenshot and PDF recognition, manual entry, wrong amount, pending, rejected → resubmit, verified, switch account, invalid link, no sign-in, closed | PASS (synthetic, headless Edge) | `website/stages.txt` and 40 screenshots |
| WEB-04 | Website on real Android / iPhone browsers | NOT RUN | — |
| SMOKE-03 | Smoke on a copy of the owner's database with migration 0003, started like the owner's 8787 (no `--test-scheduled`) | 26/28: the two scheduler failures reproduced | `smoke-upgraded-copy-without-test-scheduled.txt` |
| SMOKE-04 | Same copy started with `--test-scheduled` (new `npm run dev`) | PASS 28/28, twice | `smoke-upgraded-copy-with-test-scheduled-run*.txt` |
| SMOKE-05 | Fresh database | PASS 28/28 | `smoke-fresh-db.txt` |
| SMOKE-02 | Smoke against the owner's 8787 Worker after restart with the new `npm run dev` | NOT RUN (owner action; MC-REPORT-001 stays open until then) | — |
| VER-01 | `npm run verify` (secrets scan, lint, typecheck, 173 tests, Worker build) | PASS on the final code (one earlier full run: 172/173, bridge timeout, MC-TEST-001) | report §Tests |


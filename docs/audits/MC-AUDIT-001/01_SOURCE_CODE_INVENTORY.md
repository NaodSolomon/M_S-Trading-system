# 1. Source code inventory

41 files, 6,306 lines, read in full at commit 9bc8c6e. The same data is in [source-inventory.json](source-inventory.json). Finding ids refer to [13_FINDINGS_REGISTER.md](13_FINDINGS_REGISTER.md).

Two things the list makes plain. First, "confidence scoring" (step 20) has no code of its own: there is one `uncertain` flag and one `conflict` flag, both set in `reader.mjs`. Second, the receipt reader is 300 lines; most of the path from a receipt to an entitlement lives in the Worker.

## Where each pipeline step lives

| # | Step | Files |
|---|---|---|
| 1 | Telegram attachment reception | `telegram/webhook.ts` |
| 2 | Telegram file retrieval | `telegram/client.ts` |
| 3 | Attachment validation | `receipts/index.ts`, `receipt-processor/limits.mjs`, `receipt-processor/sniff.mjs` |
| 4 | Receipt job creation | `receipts/index.ts`, `migrations/0004_language_receipt_jobs.sql` |
| 5 | Job queuing | `receipts/index.ts` |
| 6 | Job leasing | `receipts/index.ts`, `receipt-processor/poller.mjs`, `migrations/0005_security_hardening.sql` |
| 7 | Processor communication | `receipts/index.ts`, `receipt-processor/server.mjs`, `receipt-processor/poller.mjs` |
| 8 | Attachment download | `receipt-processor/poller.mjs` |
| 9 | Image preprocessing | `receipt-processor/reader.mjs`, `receipt-processor/limits.mjs` |
| 10 | OCR invocation | `receipt-processor/isolated.mjs`, `receipt-processor/reader-child.mjs`, `receipt-processor/reader.mjs` |
| 11 | PDF extraction | `receipt-processor/isolated.mjs`, `receipt-processor/reader.mjs` |
| 12 | QR decoding | `receipt-processor/reader.mjs` |
| 13 | Provider identification | `src/index.ts` |
| 14 | Transaction reference parsing | `src/index.ts` |
| 15 | Monetary amount parsing | `src/index.ts` |
| 16 | Date and time extraction | `src/index.ts` |
| 17 | Payer and recipient extraction | `src/index.ts` |
| 18 | Transaction status recognition | `src/index.ts` |
| 19 | Candidate selection | `src/index.ts`, `receipt-processor/reader.mjs` |
| 20 | Confidence scoring | `receipt-processor/reader.mjs` |
| 21 | Field merging | `receipt-processor/reader.mjs` |
| 22 | Result serialization | `receipts/index.ts`, `receipt-processor/poller.mjs`, `receipt-processor/reader.mjs` |
| 23 | Result submission | `receipts/index.ts`, `receipt-processor/poller.mjs` |
| 24 | Customer confirmation | `telegram/customer.ts`, `telegram/messages.ts`, `migrations/0004_language_receipt_jobs.sql` |
| 25 | Manual correction | `telegram/customer.ts`, `telegram/messages.ts` |
| 26 | Payment claim creation | `telegram/customer.ts`, `enrollment/service.ts`, `migrations/0001_init.sql` |
| 27 | Android device-event ingestion | `device/index.ts`, `src/index.ts`, `parser/SmsParser.kt`, `parser/RetryPolicy.kt`, `receiver/Receiver.kt`, `receiver/Sync.kt` |
| 28 | SMS parsing | `parser/SmsParser.kt`, `parser/DevelopmentTemplates.kt`, `parser/SyntheticTemplates.kt`, `receiver/Templates.kt` |
| 29 | Merchant-credit creation | `device/index.ts`, `src/index.ts`, `migrations/0001_init.sql` |
| 30 | Financial reconciliation | `payments/index.ts`, `jobs/scheduled.ts`, `src/index.ts` |
| 31 | Administrator review | `payments/index.ts`, `admin/index.ts` |
| 32 | Payment allocation | `payments/index.ts`, `migrations/0001_init.sql` |
| 33 | Entitlement creation | `payments/index.ts`, `access/index.ts`, `migrations/0001_init.sql` |
| 34 | Invitation generation | `access/index.ts`, `jobs/outbox.ts` |
| 35 | Cancellation | `receipts/index.ts`, `telegram/customer.ts` |
| 36 | Duplicate detection | `receipts/index.ts`, `enrollment/service.ts`, `payments/index.ts`, `device/index.ts`, `migrations/0001_init.sql`, `migrations/0005_security_hardening.sql` |
| 37 | Retention and deletion | `receipts/index.ts`, `jobs/scheduled.ts`, `migrations/0004_language_receipt_jobs.sql` |
| 38 | Operational health reporting | `receipts/index.ts`, `admin/index.ts`, `src/core.ts`, `receipt-processor/server.mjs`, `receipt-processor/poller.mjs` |

## Files

### `apps/worker/src/telegram/webhook.ts` (137 lines, Worker)

- **Purpose:** Telegram entry point: secret check, update de-duplication, routing of messages, buttons, join requests
- **Main functions:** handleUpdate, handleCallback, mountWebhook
- **Depends on:** hono; customer.ts; admin; access
- **Called by:** Telegram (webhook) or the local polling bridge
- **Feeds:** customer.ts attachment()/plainText(); admin commands
- **Tests:** tests/e2e/telegram-bot.test.ts, telegram-native.test.ts
- **Observations:** Forwarded messages are refused before any handler. Mock file routes exist only in local mock mode.

### `apps/worker/src/telegram/client.ts` (136 lines, Worker)

- **Purpose:** Bot API transport (disabled, mock, live) and file download by file_id
- **Main functions:** telegram, downloadFile, mockTelegram
- **Depends on:** fetch
- **Called by:** receipts/index.ts; access; customer.ts
- **Feeds:** Receipt bytes to the processor
- **Tests:** tests/e2e/telegram-native.test.ts
- **Observations:** Size cap enforced while streaming; the token-bearing URL is never returned or logged.

### `apps/worker/src/receipts/index.ts` (248 lines, Worker)

- **Purpose:** Attachment validation from Telegram metadata, receipt job queue, leases, result contract, timeouts, retention
- **Main functions:** attachmentOf, queueReceipt, receiptResult, outcomeOf, sweepReceiptJobs, mountReceipts
- **Depends on:** zod; core.ts; client.ts
- **Called by:** customer.ts; processor (3 routes); scheduled.ts
- **Feeds:** customer.ts onReceiptFinished(); receipt_jobs table
- **Tests:** tests/e2e/telegram-native.test.ts, receipt-queue.test.ts, campaign-scale.test.ts
- **Observations:** AUD-10 (all-or-nothing outcome), AUD-19 (limits). Declared MIME gates the queue; real type is sniffed later by the reader.

### `apps/worker/src/telegram/customer.ts` (628 lines, Worker)

- **Purpose:** Customer conversation: language, attribution, registration, payment flow, receipt confirmation, correction, manual entry
- **Main functions:** attachment, applyOutcome, confirmView, confirm, submit, flowText, flowAction, cancel, renderNotice
- **Depends on:** domain; enrollment/service.ts; receipts; messages.ts
- **Called by:** webhook.ts; outbox (notices)
- **Feeds:** enrollment/service.ts submitClaim()
- **Tests:** tests/e2e/telegram-native.test.ts, telegram-first.test.ts, telegram-bot.test.ts
- **Observations:** AUD-01, AUD-10, AUD-11, AUD-12, AUD-13.

### `apps/worker/src/telegram/messages.ts` (304 lines, Worker)

- **Purpose:** English and Amharic message catalogue
- **Main functions:** t, label, birr, MESSAGES, BUTTONS
- **Depends on:** -
- **Called by:** customer.ts; access
- **Feeds:** Customer text
- **Tests:** tests/e2e/telegram-native.test.ts (catalogue coverage)
- **Observations:** New wording for AUD-10/12 needs owner approval.

### `apps/worker/src/enrollment/service.ts` (63 lines, Worker)

- **Purpose:** Enrollment creation at the server-side price; payment claim creation
- **Main functions:** createEnrollment, submitClaim, enrollmentOpen
- **Depends on:** domain; payments
- **Called by:** customer.ts; tests/helpers/enrollment-harness.ts
- **Feeds:** payments tryMatchClaim()
- **Tests:** tests/e2e/journey.test.ts, financial-integrity.test.ts
- **Observations:** AUD-01: line 55 writes the order price as the claim amount.

### `apps/worker/src/payments/index.ts` (276 lines, Worker)

- **Purpose:** Reconciliation, allocation, manual approval paths, rejection, refunds, reversals
- **Main functions:** tryMatchClaim, allocate, approveWithCredit, approveFromStatement, linkCredit, unresolvedCandidates, rejectClaim, recordRefund, reverseCredit, onCreditRecorded
- **Depends on:** domain evaluateMatch; core.ts
- **Called by:** enrollment/service.ts; device/index.ts; admin; scheduled.ts
- **Feeds:** allocations, entitlements, outbox issue_invite
- **Tests:** tests/e2e/device-reconciliation.test.ts, financial-integrity.test.ts, unresolved-credit.test.ts, enrollment-access.test.ts
- **Observations:** AUD-02, AUD-03, AUD-17, AUD-18, AUD-24, AUD-25.

### `apps/worker/src/device/index.ts` (201 lines, Worker)

- **Purpose:** Device pairing, signed request authentication, event ingestion into merchant credits
- **Main functions:** authenticate, signedJson, ingest, derToP1363, mountDevice
- **Depends on:** @mc/contracts; WebCrypto; payments
- **Called by:** Android receiver
- **Feeds:** incoming_credits; payments onCreditRecorded()
- **Tests:** tests/e2e/device-reconciliation.test.ts
- **Observations:** AUD-04: the event has no sender or text to check.

### `apps/worker/src/admin/index.ts` (266 lines, Worker)

- **Purpose:** Administrator bot commands (review, approve, reject, devices, exports, health)
- **Main functions:** commands, isAdmin
- **Depends on:** payments; core.ts
- **Called by:** webhook.ts
- **Feeds:** payments functions
- **Tests:** tests/e2e/telegram-bot.test.ts, reports-admin.test.ts
- **Observations:** AUD-17, AUD-18: /claim does not show receipt-read values or payer digits of unresolved credits.

### `apps/worker/src/access/index.ts` (170 lines, Worker)

- **Purpose:** Invitation links bound to one Telegram account, join-request approval, reissue
- **Main functions:** issueInvite, handleJoinRequest, reissueInvite
- **Depends on:** client.ts
- **Called by:** outbox; webhook.ts
- **Feeds:** invites, joins
- **Tests:** tests/e2e/enrollment-access.test.ts
- **Observations:** Join approved only for the account the link was issued to. No finding.

### `apps/worker/src/jobs/outbox.ts` (78 lines, Worker)

- **Purpose:** Delivery of queued messages and invites with retry states
- **Main functions:** processOutbox
- **Depends on:** access; customer.ts renderNotice()
- **Called by:** webhook, device and receipt routes; cron
- **Feeds:** Telegram
- **Tests:** tests/e2e/device-reconciliation.test.ts (M1)
- **Observations:** -

### `apps/worker/src/jobs/scheduled.ts` (27 lines, Worker)

- **Purpose:** Cron: outbox, re-match of pending claims, receipt job sweep, reports
- **Main functions:** runScheduled
- **Depends on:** payments; receipts
- **Called by:** Cloudflare cron
- **Feeds:** -
- **Tests:** tests/e2e/dashboard-reports.test.ts, receipt-queue.test.ts
- **Observations:** -

### `apps/worker/src/core.ts` (199 lines, Worker)

- **Purpose:** Environment, fail-closed configuration, clock, ids, audit, rate limits, settings
- **Main functions:** config, clock, auditStmt, outboxStmt, alertAdmins
- **Depends on:** -
- **Called by:** everything
- **Feeds:** -
- **Tests:** tests/unit/production-config.test.ts
- **Observations:** Synthetic events and templates are refused outside local/test.

### `packages/domain/src/index.ts` (307 lines, Domain)

- **Purpose:** Pure rules: reference normalization, amounts, match decision, receipt text extraction
- **Main functions:** normalizeReference, parseEtbToMinor, evaluateMatch, extractReceiptDetails, principalAmount, labeledReference, accountSuffixes, receiptStatus
- **Depends on:** -
- **Called by:** Worker; reader.mjs
- **Feeds:** Extracted fields; match decisions
- **Tests:** tests/unit/domain.test.ts, receipt-extraction.test.ts
- **Observations:** AUD-07, AUD-08, AUD-09, AUD-22. All patterns are marked provisional in the code.

### `packages/contracts/src/index.ts` (90 lines, Contracts)

- **Purpose:** Strict wire schemas for device events and pairing
- **Main functions:** deviceCreditEvent, deviceReversalEvent, deviceUnparsedEvent, deviceEventsRequest
- **Depends on:** zod
- **Called by:** device/index.ts
- **Feeds:** -
- **Tests:** tests/e2e/device-reconciliation.test.ts
- **Observations:** No sender, no message text by design.

### `services/receipt-processor/server.mjs` (81 lines, Processor)

- **Purpose:** Process entry: token, health and readiness port, wiring
- **Main functions:** readToken, health server
- **Depends on:** poller.mjs; isolated.mjs
- **Called by:** npm run receipt:processor; container CMD
- **Feeds:** -
- **Tests:** tests/integration/receipt-processor.test.ts
- **Observations:** Refuses plain http to non-local Workers.

### `services/receipt-processor/poller.mjs` (236 lines, Processor)

- **Purpose:** Lease, download, read, post loop with fixed 4 s retries and lease awareness
- **Main functions:** createPoller, download, post, processJob, retryAfterMs
- **Depends on:** -
- **Called by:** server.mjs
- **Feeds:** Worker /receipts routes
- **Tests:** tests/unit/receipt-poller.test.ts
- **Observations:** One job at a time. No finding.

### `services/receipt-processor/isolated.mjs` (95 lines, Processor)

- **Purpose:** Runs the reader in a child process with a heap cap, hard timeout and memory-based recycling
- **Main functions:** createIsolatedReader, childEnv
- **Depends on:** node:child_process
- **Called by:** server.mjs; acceptance.mjs
- **Feeds:** reader-child.mjs
- **Tests:** tests/integration/receipt-isolation.test.ts
- **Observations:** Secrets are stripped from the child environment.

### `services/receipt-processor/reader-child.mjs` (21 lines, Processor)

- **Purpose:** Child process shell around the reader
- **Main functions:** -
- **Depends on:** reader.mjs
- **Called by:** isolated.mjs
- **Feeds:** -
- **Tests:** tests/integration/receipt-isolation.test.ts
- **Observations:** -

### `services/receipt-processor/reader.mjs` (301 lines, Processor)

- **Purpose:** Image decode and scaling, QR decode, OCR passes, PDF text and rendering, field merging, reference re-check
- **Main functions:** createReader, readImage, readPdf, ocr, combine, permittedFields, checkReference, rotated, qrOf
- **Depends on:** tesseract.js 7.0.0; pdfjs-dist 6.5.438; jsqr 1.4.0; @napi-rs/canvas 1.2.1; @mc/domain
- **Called by:** reader-child.mjs; tests; cli.mjs
- **Feeds:** Result JSON
- **Tests:** tests/integration/receipt-reader.test.ts; acceptance.mjs
- **Observations:** AUD-05, AUD-06, AUD-14, AUD-15, AUD-16, AUD-23.

### `services/receipt-processor/limits.mjs` (13 lines, Processor)

- **Purpose:** Size, pixel, page and time limits
- **Main functions:** LIMITS
- **Depends on:** -
- **Called by:** reader.mjs; isolated.mjs
- **Feeds:** -
- **Tests:** tests/integration/receipt-reader.test.ts
- **Observations:** AUD-19.

### `services/receipt-processor/sniff.mjs` (37 lines, Processor)

- **Purpose:** File type from magic bytes; image size from the header before decoding
- **Main functions:** sniff, imageSize
- **Depends on:** -
- **Called by:** reader.mjs; fixtures.mjs
- **Feeds:** -
- **Tests:** tests/integration/receipt-reader.test.ts
- **Observations:** -

### `services/receipt-processor/acceptance.mjs` (139 lines, Processor (test tool))

- **Purpose:** Generates and classifies the older 32 synthetic fixtures
- **Main functions:** CASES, classify
- **Depends on:** fixtures.mjs; isolated.mjs
- **Called by:** manual run
- **Feeds:** evidence files
- **Tests:** -
- **Observations:** AUD-21.

### `services/receipt-processor/fixtures.mjs` (323 lines, Processor (test tool))

- **Purpose:** Programmatic synthetic receipt images and PDFs
- **Main functions:** profileImage, receiptImage, receiptPdf, textPdf, imagePdf
- **Depends on:** @napi-rs/canvas; qrcode
- **Called by:** acceptance.mjs; tests; bench.mjs
- **Feeds:** -
- **Tests:** -
- **Observations:** AUD-21.

### `services/receipt-processor/bench.mjs` (85 lines, Processor (test tool))

- **Purpose:** Timing benchmark on generated fixtures
- **Main functions:** -
- **Depends on:** reader.mjs
- **Called by:** npm run receipt:bench
- **Feeds:** -
- **Tests:** -
- **Observations:** -

### `services/receipt-processor/load.mjs` (192 lines, Processor (test tool))

- **Purpose:** Bounded load test of the reader
- **Main functions:** -
- **Depends on:** isolated.mjs
- **Called by:** manual run
- **Feeds:** -
- **Tests:** -
- **Observations:** -

### `services/receipt-processor/cli.mjs` (39 lines, Processor (test tool))

- **Purpose:** Read one local file and print the fields
- **Main functions:** -
- **Depends on:** reader.mjs
- **Called by:** npm run receipt:read
- **Feeds:** -
- **Tests:** -
- **Observations:** The tool to use on genuine samples locally.

### `apps/android-receiver/parser/src/main/kotlin/et/masterclass/receiver/parser/SmsParser.kt` (163 lines, Android)

- **Purpose:** Sender allowlist, strict template matching, amount and time parsing, event id and wire JSON
- **Main functions:** SmsParser.parse, parseAmountMinor, parseMessageTime, eventId, toEventJson
- **Depends on:** JDK only
- **Called by:** Receiver.kt
- **Feeds:** Event JSON
- **Tests:** apps/android-receiver/parser/src/test/.../SmsParserTest.kt, DevelopmentTemplatesTest.kt
- **Observations:** AUD-04. Message text never leaves the phone.

### `apps/android-receiver/parser/src/main/kotlin/et/masterclass/receiver/parser/DevelopmentTemplates.kt` (47 lines, Android)

- **Purpose:** Provisional templates for genuine CBE and telebirr credit messages (inactive)
- **Main functions:** DevelopmentTemplates.ALL
- **Depends on:** -
- **Called by:** tests only
- **Feeds:** -
- **Tests:** DevelopmentTemplatesTest.kt
- **Observations:** CBE template has no reference: AUD-17. Telebirr sender "127" unconfirmed for credits.

### `apps/android-receiver/parser/src/main/kotlin/et/masterclass/receiver/parser/SyntheticTemplates.kt` (33 lines, Android)

- **Purpose:** Invented templates for the synthetic app flavor
- **Main functions:** SyntheticTemplates.ALL
- **Depends on:** -
- **Called by:** synthetic flavor
- **Feeds:** -
- **Tests:** SmsParserTest.kt
- **Observations:** -

### `apps/android-receiver/parser/src/main/kotlin/et/masterclass/receiver/parser/RetryPolicy.kt` (19 lines, Android)

- **Purpose:** Sync retry schedule
- **Main functions:** RetryPolicy.delaySeconds
- **Depends on:** -
- **Called by:** Sync.kt
- **Feeds:** -
- **Tests:** RetryPolicyTest.kt
- **Observations:** -

### `apps/android-receiver/app/src/main/kotlin/et/masterclass/receiver/Receiver.kt` (123 lines, Android)

- **Purpose:** SMS broadcast receiver, Keystore signing key, encrypted bounded queue
- **Main functions:** SmsReceiver, DeviceKey, EventQueue, Prefs
- **Depends on:** Android Keystore
- **Called by:** Android system broadcast
- **Feeds:** Sync.kt
- **Tests:** emulator acceptance AND-01..15 (manual)
- **Observations:** Receiver requires the BROADCAST_SMS permission from the sender (system only).

### `apps/android-receiver/app/src/main/kotlin/et/masterclass/receiver/Sync.kt` (144 lines, Android)

- **Purpose:** Signed upload of queued events, acknowledgements, heartbeat
- **Main functions:** ServerApi.post, SyncWorker
- **Depends on:** WorkManager
- **Called by:** Receiver.kt; periodic work
- **Feeds:** Worker /device/events
- **Tests:** emulator acceptance (manual)
- **Observations:** A 401 (revoked, or phone clock more than 5 minutes off) stops fast retries until re-pairing.

### `apps/android-receiver/app/src/production/kotlin/et/masterclass/receiver/Templates.kt` (7 lines, Android)

- **Purpose:** Production template list
- **Main functions:** ACTIVE_TEMPLATES
- **Depends on:** -
- **Called by:** Receiver.kt
- **Feeds:** -
- **Tests:** -
- **Observations:** Empty: the production app forwards nothing yet (AUD-22).

### `apps/worker/migrations/0001_init.sql` (234 lines, Database)

- **Purpose:** Core tables, unique keys, state-transition and allocation guard triggers
- **Main functions:** payment_claims, incoming_credits, allocations, entitlements, invites, joins
- **Depends on:** -
- **Called by:** -
- **Feeds:** -
- **Tests:** tests/integration/schema.test.ts
- **Observations:** AUD-01 (claim columns), AUD-18 (guard does not check account).

### `apps/worker/migrations/0004_language_receipt_jobs.sql` (50 lines, Database)

- **Purpose:** bot_flows and receipt_jobs tables
- **Main functions:** -
- **Depends on:** -
- **Called by:** -
- **Feeds:** -
- **Tests:** tests/integration/schema.test.ts
- **Observations:** bot_flows.amount_minor is the only place the read amount is held before submission.

### `apps/worker/migrations/0005_security_hardening.sql` (20 lines, Database)

- **Purpose:** Lease token, rate events
- **Main functions:** -
- **Depends on:** -
- **Called by:** -
- **Feeds:** -
- **Tests:** tests/integration/schema.test.ts
- **Observations:** -

### `tests/qa/policy.ts` (238 lines, Test harness)

- **Purpose:** QA event adapter, mock ledger view, simulated reviewer, canonical outcome mapping
- **Main functions:** adaptEvent, ledgerAt, review, canonical
- **Depends on:** -
- **Called by:** tests/qa/harness.ts
- **Feeds:** -
- **Tests:** tests/unit/qa-policy.test.ts
- **Observations:** AUD-20.

### `tests/qa/harness.ts` (343 lines, Test harness)

- **Purpose:** One isolated scenario end to end through the real Worker with a simulated customer and reviewer
- **Main functions:** runScenario
- **Depends on:** tests/helpers
- **Called by:** tests/qa/cli.ts
- **Feeds:** -
- **Tests:** tests/e2e/qa-harness.test.ts
- **Observations:** AUD-20.

### `tests/qa/dataset.ts` (117 lines, Test harness)

- **Purpose:** Dataset integrity checks and file identification by hash
- **Main functions:** loadDataset, identify
- **Depends on:** -
- **Called by:** tests/qa/cli.ts
- **Feeds:** -
- **Tests:** tests/e2e/qa-harness.test.ts
- **Observations:** -

### `tests/helpers/d1.ts` (76 lines, Test harness)

- **Purpose:** SQLite stand-in for Cloudflare D1 used by all Worker tests
- **Main functions:** createD1, migrate, seed
- **Depends on:** node:sqlite
- **Called by:** all e2e tests
- **Feeds:** -
- **Tests:** -
- **Observations:** Real migrations are applied; D1-specific behaviour (limits, latency) is not exercised.

## Installed versions that matter

| Package | Version | Licence |
|---|---|---|
| tesseract.js (with tesseract.js-core, WebAssembly build of Tesseract) | 7.0.0 | Apache-2.0 |
| @tesseract.js-data/eng, model `4.0.0_best_int` (LSTM, integer) | 1.0.0 | MIT (package) |
| pdfjs-dist | 6.5.438 | Apache-2.0 |
| jsqr | 1.4.0 | Apache-2.0 |
| @napi-rs/canvas | 1.2.1 | MIT |
| hono | 5.0.1 | MIT |
| zod | 4.6.6 | MIT |
| Node.js | 22.19.0 | - |

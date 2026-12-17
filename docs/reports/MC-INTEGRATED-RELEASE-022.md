# MC-INTEGRATED-RELEASE-022: integrated release report

Written for: the founder and whoever deploys staging.

- **Branch:** `feature/mc-integrated-release-022`, from `8038235` (MC-CBE-BROWSER-001). The commits are in §8.
- **Timebox:** 180 minutes from 02:40 EAT, 17 Dec 2026.
- **What the agent did not do:** deploy, apply remote migrations, set secrets, push, make live Telegram, Gmail, Mistral or CBE calls, or upload genuine data. Every test uses fictional data, an in-memory database, mock Telegram and mocked providers.

## 1. Work orders

| # | Work order | Status | Default after deploy |
|---|---|---|---|
| A | MC-CBE-MANUAL-BACKUP-001: manual CBE verification and the dashboard Support section | Implemented and tested locally | OFF (owner switch) |
| B | MC-TELEBIRR-RECEIVER-001: Android SMS → backend trace and stage counters | Worker side and parser tested; app 0.5.0 source changed but **APK not built** (no Android SDK on this PC) | counters on |
| C | MC-TELEGRAM-RACE-001: stale "may take 2 minutes" after verification or invite | Fixed and tested locally | on (bug fix) |
| D | MC-CBE-BROWSER-002: optional browser retrieval in the processor | Implemented and tested against a mock only; image not built | `direct_json` |
| E | MC-EMAIL-GMAIL-001: Gmail API transport and OAuth authorize script | Implemented and tested with mocks; no real OAuth or send | unchanged mode |
| PDF | PDF intake control | Implemented and tested locally | OFF |

None of this is genuine acceptance. CBE is **not** fixed: that needs the authorized probe from the VPS plus a receiving-account match.

## 2. A: manual CBE verification

**Switch**
- The `manual_cbe` setting is changed from Dashboard › Support by the owner only (`cbe_switch` permission). Each change is audited with the number of open cases.
- Turning it off never closes open manual cases.

**Routing** (`enrollment/service.ts`)
- While the switch is ON, every new CBE claim is stored with `route='manual'`: screenshot or typed, all three funnels, EN or AM.
- The customer gets one notice (P-022-01).
- No automatic matcher (`tryMatchClaim` returns `manual`), no enrichment lease (204), and no `x-enrichment-due` hint.
- A manual claim is accepted even when automatic CBE is not ready.

**No maximum wait**
- `expireClaimAttempts` skips manual claims, so the 120-second rule does not apply to them. Automatic claims are unchanged.
- Age counts from `queued_at`, which a reopened case inherits.
- At 2 minutes the case shows "Waiting for merchant evidence", never "failed".
- 5 minutes and up is high priority, with one deduplicated owner alert. 15 minutes and up is critical.
- The queue is ordered by `queued_at`, then id.

**Reviewer workspace** (Dashboard › Support)
- Tabs:
  - **CBE manual queue**.
  - **Merchant SMS**, with states available, reserved, used (read-only) and disputed.
  - **All customers**: search, filters, 50 per page. With 3,000 customers a page plus a search took well under 1.5 s.
- 3-second polling while visible:
  - one request at a time;
  - late answers dropped;
  - an ETag that ignores ages (304 when nothing else changed);
  - a stale banner after 10 s without a fresh answer;
  - ages tick every second from server time;
  - the open form is never re-rendered.
- **Case lease:** 5 minutes, renewable. A second reviewer gets 409. The owner can free a case.
- **SMS reservation:** 5 minutes, only under the case lease. Customer OCR is shown as "not bank-verified", and the form is never prefilled from it.

**Verify** (`payments/manual.ts`)
- The server re-checks everything:
  - the lease;
  - the claim is open and on the manual route;
  - the enrollment is pending;
  - the FT reference equals the customer's;
  - the principal equals the frozen fee exactly (less is `insufficient_amount`; more is `overpayment`, escalate);
  - the currency is ETB;
  - `cbe:<suffix>` is in `RECEIVING_ACCOUNTS`;
  - the status word means success;
  - the time is inside the payment window;
  - no rival claim and no disputed merchant transaction;
  - no prior use of the credit;
  - the SMS is pending, unconsumed, from an active phone, and agrees on amount and account.
- Then one batch writes: the credit (conditional on the SMS still being unused), the SMS consumed, a `manual_verifications` row (append-only), and `allocate()`. This is the same atomic ledger, so there is one allocation, entitlement, invite and commission.
- Unique keys and the allocation guard absorb double clicks, two reviewers and automatic races.

**Decisions**
- **Request clearer receipt/reference:** the customer can resubmit at once, and the queue age is kept.
- **Rejections:** transaction already used (neutral wording, P-022-02), insufficient amount, wrong receiving account, failed/reversed/invalid.
- **Payment not found:** needs the reviewer's confirmation that the statement was checked and the sources are healthy. The customer can reopen only after 24 hours (P-022-05) and the queue age is kept.
- **Escalate:** alerts the owner.
- A rejection never consumes an SMS.

**Permissions**
- New role `reviewer`: queue and customers only.
- `support` gets customers only. `viewer` and `finance` get no Support desk.
- Every route is checked on the server. Every view and decision is audited.

**Data retention:** the SMS purge keeps rows reserved for open cases. It also keeps pending CBE SMS of an open manual claim's amount that arrived inside that claim's payment window, at most 7 days past their normal purge date.

**Migration 0016:** additive only. Nullable columns, indexes, and the `manual_verifications` table with append-only triggers. Preservation is tested on a populated database.

## 3. B: Telebirr receiver

Full findings: `docs/reports/telebirr-receiver-022-findings.md`.

The incident evidence shows the SMS reached Android (permission granted, "SMS seen" rising, credits accepted). This was not a carrier problem.

**Root causes and fixes**

| # | Finding | Confidence | Fix |
|---|---|---|---|
| F1 | Any server refusal, including a phone clock off by more than 5 minutes, told the merchant to re-pair. Re-pairing creates a new device id with no telebirr account link, so SMS captured under it never become automatic credits. This fits the three device ids seen. | Code path proven; role in the incident **suspected** | The phone corrects its signing clock from the server `Date` header and retries once. A revoked pairing says "ask the admin". The re-pair dialog warns that the link must be set up again. |
| F2 | The heartbeat could not tell "capture off" from captured, queued, sent or refused. | Proven gap | Stage counters (below). |
| F3 | The app showed "Operational" while capture was off: no sender list yet, or no consent. | Proven | New "Capture not ready" state, plus the counter `ignCaptureOff`. |
| F4 | A service-centre time ahead of the server was refused for good (`future_timestamp`). | Path proven; not seen in this incident | `occurredAt` = the earlier of the service-centre time and the corrected arrival time. Event ids are unchanged. |
| F5 | An authorized-sender message with an amount but unclear direction stayed on the phone silently. | Proven | It now sends a content-free `unparsed` notice: an audit row and an alert, never a credit. |
| F6 / F7 | Queued events waited after an update or restart. A Keystore or storage error crashed SMS handling. | Proven | Uploads are rescheduled when the app opens. The error is now caught and counted. |
| F8 | Doze or app standby upload delay. | Suspected | Not changed; needs a device. |

**Staging check that confirms F1** (owner, read-only):
`SELECT device_id, provider, verification_status, count(*) FROM sms_candidates GROUP BY 1,2,3`.
Pending telebirr candidates under any device id other than the linked one confirm it.

**Stage counters**
- The phone heartbeat reports received, captured, the reasons messages were ignored, queued, sent, accepted, duplicate and rejected, plus `captureReady` and `clockOffsetS`. All fields are optional, so older apps are still accepted.
- The server counts its acknowledgements in migration 0017 (`device_stage_counters`, additive). Counting can never fail an upload.
- Shown in `/devices`, `/diagnose` and the dashboard Support strip (contact, SMS permission, capture readiness). No SMS text, sender, amount or reference is shown.

**Android build**
- versionCode 5, versionName 0.5.0. The parser module passes 36 Kotlin tests.
- The app module was **not compiled** and **no APK was built**: the configured SDK and Gradle home are on drive G:, which is not mounted, and this PC has no other Android SDK.
- To build: `./gradlew :parser:test :app:assembleProductionDebug :app:assembleSyntheticDebug`, signed as for 0.4.0. Install over 0.4.0 without uninstalling.

## 4. C: stale pending notice (root cause, high confidence)

**Receipt path**
- `onReceiptFinished` → `submitFromFlow` returned `claim_received` even when `submitClaim` had just approved the claim inline.
- That notice was queued *after* the `issue_invite` row the allocation inserted. The outbox runs in creation order, so the customer got the invitation and then "Verifying… may take up to 2 minutes".
- Found by reading the code path. The tests below cover it now; they were written after the fix, so they never showed the old behaviour failing.

**Typed path:** the inline webhook reply could race a concurrent outbox run (cron or the device route) that sent the invitation first.

**Fix** (small, in place)
- An inline approval maps to `claim_approved`, which sends nothing: the invitation is the answer.
- Pending notices re-check at send time and are skipped once the claim is no longer pending.
- A per-chat hold (an `outbox` row of kind `hold` with `sending_until`, at most 30 s) is set before the claim is created and released after the reply. While it is held, the invitation for that chat is put back by 3 s and sent once by the next outbox run.

**Tests:** typed and screenshot approvals, a notice queued before the SMS, and a deferred invite (one `createChatInviteLink`).

## 5. PDF intake

`PDF_RECEIPT_ENABLED` is off when absent.

**With it off**
- A PDF document (by MIME type or `.pdf` name) is refused in the webhook before any download.
- The customer sees P-022-06 in their language and stays on the receipt step.
- No job, no claim, no OCR.
- **Disguised PDF** (PDF bytes sent as a photo or image): the processor sniffs magic bytes, so before 022 it would have reached Mistral. The Worker now checks `%PDF-` at `/receipts/jobs/:id/file`, fails the job with `pdf_disabled` and tells the customer. Tested: Mistral was never called.
- The receipt prompts drop "PDF" (P-022-07 … P-022-09).

**With it on:** unchanged. The earlier PDF suites run with it explicitly enabled in the shared test env.

**In-flight jobs:** PDF jobs already queued before the switch keep draining normally. Only new PDF intake is refused.

## 6. D and E

**D (browser retrieval)**
- New `services/receipt-processor/cbe-browser.mjs`.
- `CBE_RECEIPT_RETRIEVAL=browser_json` also needs `CBE_AUTOMATED_ACCESS_AUTHORIZED=yes` and `playwright-core`; otherwise enrichment does not start.
- It never falls back to `direct_json`.
- No CAPTCHA bypass, proxy, login or copied headers. Official hosts only. The account-match rule is unchanged.
- `receiving_account_mismatch`: the credit-side mapping was verified correct (high confidence). The most likely cause is a link from a debit SMS, which the probe now flags as `expected_account_is_payer_side`.
- Runbook: `docs/runbooks/cbe-browser-002.md`.
- **Unverified:**
  - the `browser` Docker target has never been built;
  - the image size and memory figures are estimates;
  - the compose limits (`pids_limit: 64`, 64 MB `/tmp`) are probably too small for Chromium.

**E (Gmail)**
- `reports/gmail.ts`: OAuth refresh-token flow and an RFC 2822 message. Refresh and send failures are classified, and an unknown outcome is `ambiguous`, never auto-resent.
- It never sends via both Gmail and Resend.
- `scripts/gmail-authorize.mjs`: loopback plus PKCE. It never prints a token and refuses to write secrets to a terminal (pipe into `wrangler secret put`).
- Reports: per-payment in staging, daily only in production.
- Runbook: `docs/runbooks/gmail-email-022.md`.
- No real OAuth or send was made.

## 7. Verification (run on this PC, 17 Dec 2026)

| Check | Result |
|---|---|
| `npm run verify` (secrets, l10n, lint, typecheck, tests, build) on the final tree | **pass**: 77 test files, 1,205 passed, 2 known opt-in skips, 0 failed (baseline 1,121) |
| New 022 tests (`tests/e2e/integrated-022.test.ts`) | 18/18. Covers manual CBE in 3 funnels × EN/AM, screenshot, no expiry at 2 min and 24 h, ages and priority at 1:59, 2:00, 4:59, 5:00, 5:01, 15:00 and 24 h, verify with wrong amount, overpayment, receiver, currency, reference and status, two reviewers, double click, auto/manual race, used transaction, not-found with 24 h reopen, resubmission, permissions, ETag 304, and 3,000 customers. Also the race fix (typed, screenshot, notice-before-SMS, deferred invite) and the PDF gate (EN/AM, filename spoof, byte spoof with no OCR call, flag on). |
| Receiver (B) | 13/13 Worker e2e. 36/36 Kotlin parser tests (`./gradlew :parser:test`). |
| Gmail (E) | 16 transport and 7 authorize tests. Mocked only. |
| Browser (D) | 118/118 in its scope (probe 35, retrieval 30, cbe-receipt 53). Against a mock only. |
| Existing suites | Assertions are unchanged. Old PDF suites run with `PDF_RECEIPT_ENABLED='true'` set in the shared test env. Four tests were updated for intended changes: nav count 7→8, `/me` adds three flags, migration list adds 0016 and 0017, and the preservation test checks the new nullable columns are NULL. |
| Worker bundle | `wrangler deploy --dry-run` (example staging config): 1,376 KiB, gzip 300 KiB. No upload. |
| Migrations | Clean local D1 via `wrangler d1 migrations apply --local` (scratch folder): 0001–0017 applied. Populated database from 0011: rows unchanged (integration test). |
| Not run | APK build, Android app module compile, any device test, Docker `browser` target build, real browser click-through of the Support page, anything remote. |

## 8. Commits, deployment, rollback

| Commit | Scope |
|---|---|
| `4ff6b4c` | D: browser_json retrieval (processor, probe, Dockerfile target, runbook) |
| `f11aa46` | B: receiver source 0.5.0, stage counters, migration 0017 |
| `e4f64b6` | E: Gmail transport and authorize script, runbook |
| `adfed39` | A, C, PDF, plus the shared wiring (config, outbox, diagnostics, dashboard) |
| `2dee6a7` | A security fixes from the automated review: only the lease holder can release or escalate; manual-case SMS retention is capped at 7 days past purge |
| (docs commit, last) | report, runbook, acceptance checklist |

The intermediate commits D, B and E are scoped by file. Shared files (`core.ts`, `outbox.ts`, `admin/*`) landed with `adfed39`, so only the final commit is meant to build on its own.

- Staging deployment and rollback: `docs/runbooks/integrated-release-022-staging.md`.
- Founder acceptance checklist: `docs/handoff/MC-INTEGRATED-RELEASE-022-Founder-Acceptance.docx`, with a Markdown copy beside it.

## 9. Messages awaiting approval

P-022-01 … P-022-09 (in `apps/worker/src/telegram/messages.ts`) are `approved:false`.
- The English follows the work order wherever it gave text.
- The Amharic is proposed and needs review by a native speaker.
- The catalogues `docs/localization/telegram-message-catalog-{en,am}.md` were regenerated.

## 10. Limits and risks

- CBE automatic verification is still blocked. Manual CBE is the supported path until the authorized VPS probe and the account match pass.
- The manual workspace was tested through its API and a parsed page script. No real-browser click-through was run.
- Rolling back to 021 while manual cases are open would let 021 expire them under the 120-second rule. Drain the queue first (runbook §7).
- The hold-and-defer design delays an invitation only while a reply to the same chat is still being sent. The invitation is then sent on the next outbox run: the scheduled run or the next webhook, at most about a minute later. A crash mid-send can stretch that to the 5-minute lease.

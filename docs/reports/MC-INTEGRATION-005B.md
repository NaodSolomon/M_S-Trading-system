# MC-INTEGRATION-005B: Bilingual Telegram experience, native receipt recognition, pre-live preparation

**Classification: LOCAL SYNTHETIC MVP.** Everything below ran locally with mock Telegram and generated (synthetic) receipts. No real Telegram message, email, payment or receipt was used. Nothing was pushed, merged or deployed. BotFather was not changed.

## 1. Executive summary

- The customer journey now happens entirely in Telegram, in **English or Amharic**. First-time customers see the bilingual welcome (exact package copy) with two buttons, `🇪🇹 አማርኛ` and `English`. The choice is saved and can be changed later with `/language` or the menu button.
- The journey is **button-driven**. Slash commands remain as shortcuts (ten-command menu prepared, not applied).
- No price is shown before the source is known. A valid Influencer 1 link is recorded before the language step and skips the question (3,000 ETB). Direct entry gets exactly two choices: Influencer 2 (3,000 ETB) or M_S Trading (3,300 ETB).
- Customers can send **receipt screenshots (photo or file) and PDFs** in the chat. A separate local **receipt processor** reads them: OCR via Tesseract, PDF text via pdf.js, QR via jsQR. It shows the details for the customer to confirm or edit. Typed reference entry is always available as the fallback.
- Reading a receipt never verifies a payment; the existing independent verification rules are unchanged. Payment collection and automatic matching stay off.
- The **customer website is retired**: it is off by default and the code is kept. The client dashboard and reporting are unchanged.
- **Tests:**
  - 208/208 automated tests in the full pipeline (35 new).
  - Isolated smoke test: 31/31.
  - Independent analytics check re-run on 005B code: 267/267.
  - Receipt benchmark measured on this laptop.
- **Accuracy on genuine receipts is unknown** (only synthetic layouts were tested). Your Worker on 8787 has **not** been re-tested (MC-REPORT-001 stays open).

## 2. Git

| | |
|---|---|
| Starting branch / commit | `work/mc-integration-005a` @ `443317f` |
| Working branch | `work/mc-integration-005b` (local only) |
| Commits | `47c217a`: owner's EN/AM specifications, unchanged copies. `f88a546`: code and tests (WO-064…079). Docs, evidence and the `cli.mjs --write-fixtures` helper: the commit that adds this report |
| Push / merge / deploy | None / none / none |
| Left untracked on purpose | `.impeccable/` (unapproved design-hook suppression), `docs/evidence/mc-integration-005a.zip` (your file) |

## 3. Work order register

| WO | Title | Status | Notes |
|---|---|---|---|
| WO-064 | Localization specification integration | COMPLETE | 58/58 spec IDs mapped; catalogues generated from source |
| WO-065 | Bilingual welcome and language selection | COMPLETE | Exact copy; two equal buttons; no auto-selection; affiliate context survives |
| WO-066 | Persistent language settings | COMPLETE | Migration 0004 `participants.language` (CHECK en/am); `/language`, menu button, replay/expiry protection |
| WO-067 | Final English conversation | COMPLETE | Revised spec plus package rules (no prices before attribution, no persuasion) |
| WO-068 | Amharic conversation | COMPLETE, wording partly pending | 37 messages and 24 buttons from the owner documents; 26 messages and 1 button proposed (owner review, MC-L10N-001) |
| WO-069 | Button-driven navigation | COMPLETE | Ten commands kept as shortcuts; BotFather menu prepared, not applied (D-005B-2) |
| WO-070 | Retire customer website | COMPLETE | `ENROLLMENT_WEBSITE_ENABLED` off by default; `/` and `/api/*` return 404; dashboard kept |
| WO-071 | Native Telegram attachments | COMPLETE (mock) | Photo, JPEG/PNG/WebP documents, PDF; size/type/signature/dimension/page limits; per-user daily limit |
| WO-072 | Receipt-processing service | COMPLETE (local) | `services/receipt-processor`, pull model, token-authenticated, single instance; production host not chosen (D-005B-5) |
| WO-073 | Screenshot OCR | COMPLETE (synthetic) | Principal amount, not total debited; rotated and compressed photos read; genuine accuracy unknown |
| WO-074 | Native PDF extraction | COMPLETE (synthetic) | Text layer first; scanned PDFs rendered and OCR'd; protected/malformed refused |
| WO-075 | QR recognition | COMPLETE (synthetic) | QR decoded from images and rendered PDF pages; disagreement treated as unreadable |
| WO-076 | Receipt submission conversation | COMPLETE (mock) | Provider → file → read → confirm/edit → payer digits if missing → canonical claim |
| WO-077 | Privacy, security, error recovery | COMPLETE | Privacy line rewritten for server-side reading; retention 7 days (provisional, D-005B-4) |
| WO-078 | Performance | COMPLETE | Measured on synthetic fixtures; see section 9 |
| WO-079 | Integrated regression | COMPLETE with one intermittent failure | See section 11; MC-TEST-001 and MC-REPORT-001 stay open |
| WO-080 | Live test preparation | COMPLETE (not executed) | L1–L36 checklist, startup commands, troubleshooting for "/start does not respond" |

## 4. Localization coverage

Full detail: `docs/localization/localization-coverage-report.md`.

- **English:** 63 messages and 25 buttons, all present.
- **Amharic:** the same 63 messages and 25 buttons, all present.
- **Owner-approved wording** (from the specifications or the package): 37 messages and 24 buttons.
- **Proposed, not approved:** P01–P26 (states the documents don't cover, such as "registration closed", "file too big", "still reading") and P27 (the "Change Language" button label). The Amharic BotFather command descriptions are also proposed. All are listed side by side in section 3 of the coverage report.
- **Admin messages (M24, M29) and admin commands** stay English, as the package requires.
- **Automated checks:** the same placeholders in both languages, no leftover `{…}`, Amharic text contains Ethiopic script, and no English in parentheses on Amharic buttons.

## 5. Bilingual welcome and language settings

```
Welcome to M_S Trading!
እንኳን ወደ M_S Trading በደህና መጡ!

Please select your preferred language.
እባክዎ የሚመርጡትን ቋንቋ ይምረጡ።
[🇪🇹 አማርኛ] [English]
```

- Shown on first contact only, and to existing participants without a saved language at their next interaction.
- Telegram's language setting is not used to pre-select anything.
- The choice is stored in `participants.language`.
- `/language` and the menu button show the picker again. The confirmations are exactly "Your language has been updated to English." and "የቋንቋ ምርጫዎ ወደ አማርኛ ተቀይሯል።". The customer then returns to the same step (including a pending receipt job).
- **A language change touches nothing else:** source, affiliate, fee, enrollment, claim, job, invitation and membership are unchanged.
- **Queued notices** (approval, rejection, invitation, receipt results) are written when sent, in the language saved at that moment. Invitation expiry is shown in Addis Ababa time.
- **Protections:**
  - Language buttons only work for the customer they were sent to, in a private chat.
  - They expire after 7 days.
  - Values other than en/am are rejected.

Design: `docs/architecture/telegram-language-management.md`.

## 6. Customer journey

Full diagram: `docs/architecture/telegram-first-enrollment.md`. In short:

1. Bilingual welcome.
2. Affiliate fee screen, or the two-option question followed by the fee.
3. Register Now.
4. Payment Information and Submit Receipt.
5. CBE or telebirr.
6. Send a screenshot or PDF, or enter the reference manually.
7. "Receipt received" while it is read.
8. The details are shown: Confirm, Edit Details, or Send Another Receipt.
9. The 4 payer digits are asked for if the receipt had none.
10. The claim is submitted: "We have received your payment details."
11. Check Status at any point.
12. An admin approves after checking merchant evidence.
13. Personal invitation, then join request, then admitted.

How the journey behaves:
- Repeated `/start` resumes where the customer left off and never asks the source question again.
- Interrupted steps expire after 30 minutes.
- Old buttons from earlier steps are refused politely.

## 7. Native receipt-processing architecture

Design: `docs/architecture/native-telegram-receipt-processing.md`.

- **Pull model.** The Worker queues a job (D1 `receipt_jobs`). The processor polls `POST /receipts/jobs/lease`, then fetches `GET /receipts/jobs/:id/file`: the Worker downloads the file from Telegram and passes the bytes through, so the bot token and Telegram file URLs never leave the Worker. The processor then posts `POST /receipts/jobs/:id/result` with a strict schema of permitted fields only.
- **Authentication.** Bearer `RECEIPT_PROCESSOR_TOKEN` (32+ characters). The routes return 404 when the token is unset. Plain http is refused for non-local addresses.
- **Limits and timing.**
  - Files: 10 MB, 10,000 px per side, 40 megapixels, 10 PDF pages (3 read).
  - Processing: 60 s per job; a lease lasts 2 min; 2 attempts.
  - Fallbacks: a job not picked up within 3 min fails over to manual entry; with no poll for 2 min the processor counts as down and new receipts go straight to manual entry.
  - 10 receipts per customer per day.
- **Privacy.** Files are processed in memory and never written to disk. Names, balances and raw text never leave the processor. Results (permitted fields) are deleted after 7 days. The customer is told receipts are read by the system; there is no claim that the file stays on the phone and no promise about Telegram's own copies.
- **No third-party OCR or AI service is used.**

## 8. Recognition results (synthetic fixtures only)

| Input | Result |
|---|---|
| CBE screenshot PNG with QR | 8 fields: provider, reference (QR confirms the OCR reading), principal 3,000 ETB (not total debited or fees), payer and receiver suffixes, status, date |
| telebirr JPEG | 5 fields, amount 3,300 ETB |
| Telegram-compressed photo (45 %), small | Read |
| Photo rotated 90° | Read after rotation retries (slowest case, about 2.9 s) |
| WebP | Read (reader test) |
| Receipt missing reference or amount | Partial fields; customer fills in the rest |
| OCR and QR disagree | Flagged; nothing pre-filled; customer sends another receipt or types the reference |
| CBE PDF with text layer | Read from the text layer; QR decoded from the rendered page |
| Scanned telebirr PDF | OCR'd; **reference read as `TBSYNO00042` instead of `TBSYN00042`** (letter O for digit 0). The customer must correct it on the confirm screen. Recorded under MC-REC-003 |
| Password-protected, malformed, wrong-type, oversized files | Refused with a specific message and the manual-entry button |

**Genuine CBE/telebirr receipt accuracy has not been tested.** No real receipts were available (MC-REC-003, release gate).

## 9. Measured performance

Machine: i7-12700H, 16 GB, Node 22.19, other projects open. 5 runs per fixture; one reader, sequential.

| Fixture | Median | Max |
|---|---|---|
| PNG screenshot with QR | 821 ms | 837 ms |
| JPEG | 642 ms | 655 ms |
| Compressed photo | 691 ms | 771 ms |
| Rotated photo | 2,876 ms | 3,036 ms |
| PDF with text layer | 314 ms | 472 ms |
| Scanned PDF | 724 ms | 777 ms |
| Protected PDF (refused) | 1 ms | 2 ms |

- **Startup:** reader startup 1.13 s; restart 1.05 s.
- **Throughput:** 5 receipts back to back took 5.2 s.
- **Timeout:** the timeout path returns in 0.4 s and the reader recovers.
- **Memory:** 114 MB at start, 276 MB peak.
- **Install size:** about 135 MB.
- **End to end** (real local workerd plus processor): English screenshot, details shown in 3.1 s; Amharic PDF, 1.1 s.
- **Disk:** no temporary files.

Evidence: `docs/evidence/mc-integration-005b/receipt-benchmark.json`.

## 10. Production hosting recommendation and cost

- **Host:** your laptop must not be the production processor. Use a small always-on Linux VM or container with 1 vCPU, 1 GB RAM and about 1 GB disk.
- **Network:** outbound HTTPS to the Worker only; no inbound port.
- **Runtime:** Node 22 under systemd or a container restart policy. `RECEIPT_PROCESSOR_TOKEN` is set on the host and as a Worker secret.
- **Capacity:** at about 1 s per receipt, one core is far beyond this campaign's volume.
- **Cost:** nothing was purchased or priced. The candidate is the cheapest always-on tier of a reputable provider that meets 1 vCPU / 1 GB; check current prices before deciding (D-005B-5). The Cloudflare Worker and D1 free plan are unchanged.

## 11. Automated test results (actual)

| Run | Result |
|---|---|
| `npm run verify` (secrets scan 287 files, eslint, tsc, vitest, Worker build) | **Pass**: 208/208 tests, build 1,105 KiB (`verify-run1.txt`) |
| Full vitest, run 2 | 208/208 (`vitest-run2.txt`) |
| Full vitest, run 3 | **207/208**: `telegram-bridge.test.ts` hit its 30 s timeout (`vitest-run3.txt`) |
| Overall today | 2 of 4 full runs failed, each only on the bridge test; it passes alone (14.8 s). MC-TEST-001 stays open, cause not established |
| New tests | 35: `telegram-native` 25, `receipt-reader` 8, `receipt-processor` 2 (spawns the real `server.mjs`) |
| Existing tests changed | `telegram-first` (rewritten for buttons), `telegram-bot` (plain-text reply now repeats the question) |
| Previously existing coverage | Payments, analytics, reports, dashboard auth, Android contracts: all still in the 208 |
| Regression check | The processor-crash-after-timeout fix (MC-REC-001): the test was confirmed to fail without the fix |
| Kotlin parser tests and Android builds | **Not run**: no Android source changed in 005B (approved design untouched) |

Coverage of the 52 areas listed in WO-079:
- Covered by named tests in `telegram-native`, `receipt-reader` and `receipt-processor`, plus the existing suites: items 1–52 except two.
- Item 26, Unicode rendering on real phones, is not testable locally; live scenario L4 covers it.
- Item 48, email appearance, is covered by the existing report test; the email code is unchanged.

## 12. Smoke and integration runs (actual)

| Run | Result |
|---|---|
| `smoke-local.mjs` on an isolated Worker (port 8796, fresh DB `.wrangler/state-005b`) | **31/31 pass** (`smoke-isolated-8796.txt`). New checks: website off, bilingual picker first, language saved, tampered removed-answer callback rejected, receipt routes (wrong token 401) |
| Real workerd + real processor (`receipt:demo`) | English screenshot and Amharic PDF both went through to a claim; a second processor was refused; logs held only job-id prefixes and field counts |
| Independent analytics check, `demo:data` on a fresh isolated DB (port 8798, 005B code) | **267/267** values match (`analytics-check.json`) |
| Migration 0004 on a **copy** of your 8787 database | Applied cleanly; row counts identical before and after (24 participants, 24 enrollments, 23 claims, 58 incoming credits, 14 allocations, 148 audit rows) |
| **Your 8787 Worker** | **Not tested**: it was not running during this batch. MC-REPORT-001 stays open |

All test Workers and processors I started were stopped by their own task or process id. Ports 8787, 8788 and 8789 were not touched.

## 13. Startup commands (PowerShell, repository root)

**Normal local stack (mock Telegram):**

```powershell
npm install                                   # adds the receipt processor libraries
# add RECEIPT_PROCESSOR_TOKEN (32+ chars) to apps/worker/.dev.vars, see receipt-processor-local-testing.md
npm run db:migrate:local                      # migration 0004, BEFORE restarting 8787
npm run dev                                   # Worker on 8787 (terminal 1)
npm run smoke:local                           # closes MC-REPORT-001 if all pass
npm run receipt:processor                     # processor (terminal 2); Ctrl+C to stop
Invoke-RestMethod http://127.0.0.1:8790/health
npm run receipt:demo                          # synthetic screenshot through the bot
npm run receipt:demo -- --pdf --lang am       # synthetic PDF, Amharic
```

**Controlled live test** (when you authorize it; see `docs/runbooks/telegram-local-testing.md`):

```powershell
npm run db:migrate:live
npm run dev:live                                                                              # terminal 1, port 8788
npm run receipt:processor -- --worker http://127.0.0.1:8788 --vars apps/worker/.dev.vars.live # terminal 2
npm run telegram:bridge                                                                       # terminal 3
```

**Background processes needed for a live test:** the live Worker, the receipt processor and the polling bridge. Each runs in the foreground of its own window and stops with Ctrl+C.

**Other tools:**
- `npm run receipt:read -- <file>` reads one file.
- `node services/receipt-processor/cli.mjs --write-fixtures <dir>` writes 6 synthetic receipts for live tests.
- `npm run receipt:bench` runs the benchmark.
- `npm run verify` runs the full pipeline.

## 14. Live-testing instructions

`docs/runbooks/telegram-local-testing.md` now has 36 scenarios (L1–L36, all **NOT RUN**). They cover:
- English and Amharic welcome, language persistence and switching.
- Affiliate link and direct question, pricing, buttons, recovery.
- Native screenshot and PDF, QR, confirm and edit, manual fallback, processing errors.
- Payment status, invitation, forwarded-invite rejection, admission.
- Admin authorization, dashboard, reports.

Section 2a is a troubleshooting table for "/start does not respond" (Worker or bridge not running, wrong token, test-user allowlist, webhook secret, conflicting webhook, several pollers, wrong address, processor missing or rejected). The receipt processor has its own runbook: `docs/runbooks/receipt-processor-local-testing.md`. Monday's client checklist (`monday-acceptance.md`) gained gates and rows for language, native receipts and the processor host.

## 15. Remaining defects and open issues

| ID | Issue | State |
|---|---|---|
| MC-REPORT-001 | Scheduled-report smoke failures on your 8787 | Fixed in code; 8787 not re-tested |
| MC-TEST-001 | Intermittent bridge-test timeout under full-suite load | Open, cause not established |
| MC-REC-003 | Accuracy on genuine receipts unknown; scanned synthetic PDF misreads O/0 in one reference | Open (release gate) |
| MC-L10N-001 | 27 proposed texts and the Amharic command descriptions not approved | Open (owner) |
| MC-PRIV-002 | Server-side receipt reading and 7-day retention need privacy approval | Open (owner/client) |
| MC-ENV-002 | 8787 used a stale token at the last check | Open until you restart it |
| MC-ACCESS-001 | Removing already-admitted members on revocation | Deferred (policy) |
| MC-BRAND-001 | Watermarked logo | Open (release blocker) |

Fixed in this batch:
- MC-REC-001: the processor crashed after a timeout.
- MC-REC-002: an OCR worker leaked on timeout.
- MC-TG-004: callbacks didn't record the display name.

## 16. Missing client/owner configuration and decisions

1. Approve or edit the proposed texts P01–P27 and the Amharic command descriptions (D-005B-1, D-005B-2).
2. Confirm the receipt amount must equal the fee before a claim is submitted (D-005B-3).
3. Approve the 7-day retention of receipt results and the privacy wording (D-005B-4, MC-PRIV-002).
4. Choose the production processor host (D-005B-5).
5. Authorize applying the ten-command BotFather menu.
6. Second Telegram test participant; allow `PAYMENT_FLOW_ENABLED=true` on the isolated live-test Worker (D27).
7. Influencer 1 name and email; Influencer 2 name; official course name, description, support contact and payment wording.
8. Licensed logo; payment-architecture decision; matched genuine CBE and telebirr samples (SMS plus receipts).

## 17. Release blockers (unchanged plus new)

- **Payments:**
  - Payment architecture under Telegram rules.
  - Genuine matched CBE and telebirr evidence.
  - Telebirr incoming sender.
  - Payer verification.
  - CBE reference resolution.
- **Receipts:** genuine receipt OCR accuracy; production processor host.
- **Wording and privacy:** approval of the proposed translations; privacy and retention approval.
- **Live and device testing:**
  - Controlled live Telegram acceptance (L1–L36).
  - Owner phone and client Samsung M13 acceptance.
- **Brand and email:**
  - Licensed logo.
  - Email recipient, sender and delivery test.
- **Release:**
  - Dashboard viewer configuration.
  - Production configuration.
  - Client acceptance.
  - Release authorization.

## 18. Rollback

- **Code:** `git checkout work/mc-integration-005a` (the previous batch); this branch is local only.
- **Database:** migration 0004 is additive (one nullable column, two new tables). The previous code ignores them, so no database rollback is needed.
- **Website:** to bring the website back temporarily, set `ENROLLMENT_WEBSITE_ENABLED=true`.
- **Receipt reading:** to disable it, remove `RECEIPT_PROCESSOR_TOKEN` from the Worker. Customers are then offered typed reference entry only.

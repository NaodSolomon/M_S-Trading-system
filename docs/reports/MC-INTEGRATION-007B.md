# MC-INTEGRATION-007B: Receipt processing, payment verification, financial accounting and pre-handoff acceptance

Date: 2026-12-14. Branch `work/mc-integration-007b` (git worktree `C:\Users\naods\Documents\Projects\Masterclass-enrollment-007b`), based on `3483d1c` (007A). Not pushed, not merged, not deployed.

Classification used throughout: **unit/e2e** = automated test in an in-memory Worker; **local runtime** = `wrangler dev` with workerd and a local D1 database; **emulator** = Android emulator; **physical** = a real phone; **genuine** = real bank or telebirr evidence. Nothing in this batch is physical-device verified, genuine-evidence verified or production verified.

## A. Executive summary

**What was wrong.** The client demo failed for four separate reasons, not one:

1. The demo receipts were the fictional LAB BANK / LAB WALLET QA fixtures. One was byte-identical to the fixture the dataset marks as held. Production rules correctly do not recognise their provider or their hyphenated references, so every demo receipt fell back to manual entry.
2. The Telegram bot (Worker 8788, `state-live`) and the Android receiver (Worker 8797, `state-phone`) wrote to **different databases**. A phone credit could never meet a Telegram claim.
3. The phone's database showed heartbeats only: no SMS event was ever recorded. Nothing on the phone could say whether SMS broadcasts reached the app at all.
4. The conversation used developer wording with extra steps: confirm and edit screens, amount and payer questions, and the TEST BOT banner repeated on every message.

**What was fixed (all automated-test verified, local only):**
- Your final EN-01..EN-55 English and Amharic conversation. One-step claims: no confirm or edit screens, no amount or payer questions. The test notice appears once, at /start, in the test environment only.
- A unified isolated environment (Worker 8798, new `state-unified` database) for the bot, receipt reader and phone. No database was merged.
- Count-only SMS stage diagnostics on the phone and in `/devices`.
- A notification-listener second channel in the QA build only, and cross-channel corroboration (one credit, several observations).
- A guard that refuses wrong-recipient credits on every approval path.
- The affiliate commission ledger (500 ETB per verified Influencer 1 payment), reconciled across the dashboard and the daily email.
- `/affiliate_links` from the active database code.
- 007B QA APK (0.3.0, installable) and an unsigned production candidate.

**Unresolved:**
- Genuine CBE and telebirr receipt and SMS formats: no genuine evidence was available.
- Payer ownership.
- Production signing.
- Payment policy.
- Live Telegram and physical-phone acceptance, which need the founder.

**Founder acceptance:** ready. Follow `docs/runbooks/founder-acceptance-007b.md`.

**Commercial production activation:** **not ready.** See section J.

## B. Root-cause analysis

| # | Symptom | Root cause | Evidence | Fix | Regression test | Result |
|---|---|---|---|---|---|---|
| 1 | Every receipt led to manual reference entry | Demo used the fictional QA fixtures. Their provider names and hyphenated references are not production formats; one file is identical (1,428,826 bytes) to the held fixture. Production rules must not accept them. | 19-fixture run: provider UNSUPPORTED 19/19, reference not extracted 19/19, amount read; the 32-fixture synthetic CBE/telebirr suite reads references | Not a reader defect. The flow now asks **only** for the reference (EN-20), never for amount or payer digits. A certain read creates the claim at once (EN-24). | `telegram-native` (27), `sms-first-007a` (18), QA harness (9) | Pass |
| 2 | Reader "did not extract references" | (a) Fictional formats, as above. (b) An OCR-only reference (no QR or PDF text) is checked by three re-reads; when they disagree it is flagged `uncertain`. Example: synthetic telebirr `TBSYN00042` was re-read as `TBSYNO00042`. | Instrumented re-read, recorded in `tests/integration/receipt-processor.test.ts` | Kept, deliberately. With no confirm screen, an uncertain reference is asked for rather than silently used ("never silently select an incorrect transaction reference"). QR- or text-confirmed references become claims immediately. | `receipt-processor.test.ts` (4, real reader in a child process) | Pass |
| 3 | SMS sync "did not work" | Confirmed: separate databases (8788 and 8797). Phone database: two devices, heartbeats only, no credit ever, `lastSmsAt` null. **Not established** why no SMS became an event. Hypotheses: the texts arrived as RCS/chat (no SMS broadcast), or the typed SYNTHETIC text did not match exactly. | `state-phone` read-only queries (WO-151/158) | Unified environment. Stage counters (SMS seen / ignored / bank format not recognised / recognised) in the app and in `/devices`, so the next phone test shows which stage fails. QA-only notification channel for RCS. | `device-reconciliation` (stage counts, channel), Kotlin 18/18, emulator check (below) | Unit and emulator pass; physical **not run** |
| 4 | Too many intermediate messages | Confirm/edit/amount/payer steps; receipt-read notices before the claim | Old flow in `customer.ts` | Removed. Receipt → claim (EN-24), or one reference question (EN-20). | `telegram-native`, `telegram-first` | Pass |
| 5–6 | "🧪 TEST BOT…" on every message, EN and AM | `view()` prepended the notice to every reply | Old `customer.ts` | EN-55 text, prefixed **once**, at /start, EN and AM, only when `TELEGRAM_MODE=live` outside production | `telegram-native` | Pass |
| 7 | Messaging not polished | Developer wording | — | Founder EN-01..EN-55 catalogue, approved, with AM wording. Command menu prepared with founder EN/AM descriptions (not applied to BotFather). | `l10n:check` (54 messages, 21 buttons) | Pass |
| 8 | Android and Telegram in separate environments | As in row 3 | — | `npm run dev:unified` (8798, `state-unified`); bridge via `BRIDGE_WORKER_URL`; processor `--worker`; phone via `adb reverse tcp:8798` | Isolated smoke on `wrangler dev`, 31/31 | Local runtime pass; founder run **pending** |

**Also found and fixed (WO-163):** `/approve` and `/link_credit` could allocate a credit recorded on an account that is not a configured receiving account. The recipient was a review warning only. `allocate()` now refuses it on every path. Test: refused with a reason, no allocation and no commission, the credit stays available, and a control with the merchant account is still allocated.

## C. Receipt-processing results

Synthetic and fictional only. No genuine receipt was available (WO-157 blocked).

| Suite | Before (007A) | After (007B) |
|---|---|---|
| 32 synthetic CBE/telebirr fixtures | 14 exact / 9 safe fallback / 4 flagged / 5 rejected as expected; 0 incorrect unflagged | **Identical:** 14 / 9 / 4 / 5; **0 incorrect unflagged** |
| 19 eligible fictional fixtures, EN | 19/19 expected outcomes | **19/19.** Amount read in all; provider and reference not supported (by design); 18 references typed, 1 receipt has no reference |
| Same, AM | 19/19 | **19/19** |
| Held fixture | Not executed | Not executed (dataset rule) |

What changed in the reader: nothing. 007B changed only what happens after a read:
- **Certain reference:** the claim is created immediately.
- **Uncertain, conflicting or missing reference:** the customer is asked for the reference only.
- **Unreadable file:** EN-47, or EN-48 while processing is unavailable, with manual entry.
- **Amount:** never asked of the customer and never replaced by the fee. A receipt amount that differs from the fee is stored as evidence, and the reviewer is warned.

Reader time (wall, per file, this laptop with the emulator running):

| Set | n | Median | p95 | Max |
|---|---|---|---|---|
| 32 synthetic (files that reached the reader) | 23 | 606 ms | 1,481 ms | 1,625 ms |
| 19 fictional, screenshots | 12 | 1,536 ms (EN) / 1,509 ms (AM) | 1,731 / 1,810 ms | 1,810 ms |
| 19 fictional, PDFs | 7 | 351 / 368 ms | 1,207 / 1,196 ms | 1,207 ms |

Screenshot median is under the 3-second target. CPU, memory and concurrency were **not re-measured** in this batch; the reader code is unchanged since 007A. The 95% genuine-reference and 99% amount targets **cannot be measured** without genuine receipts. Unsupported formats: any non-CBE/telebirr provider, hyphenated references, and genuine layouts not yet seen.

## D. Android receiving results

| Item | Result | Class |
|---|---|---|
| SMS parse, synthetic and provisional genuine templates, channel JSON, heartbeat JSON | 18/18 Kotlin tests | unit |
| QA APK 0.3.0 installed over 0.2.0 with `adb install -r` | Success. Same device id (…24cri3); signed heartbeat accepted, so the Keystore key and pairing survived | emulator |
| An ordinary SMS from 5550100 | `received 1, ignored 1`; no event, queue empty, no credit written | emulator |
| Heartbeat to the 007A phone Worker (8797) | Accepted through the fallback (old Worker refuses `stages`, retry without it) | emulator + local runtime |
| UI | New "Messages checked" row and "Notification access (test build)" row; layout unchanged. `docs/evidence/mc-integration-007b/android-qa-0.3.0-after-upgrade.png` | emulator |
| Synthetic bank SMS end to end on 007B | **Not run on the emulator**: it would have written a credit into your phone database. Covered by the smoke test (signed device credit, 31/31) and e2e tests. | local runtime |
| Notification listener | Built and declared in the QA build only. **Not exercised** (it needs notification access granted on a device). | unit (wire format) |
| Physical phone (AND-PHY-*) | **Not run** | — |

Sync and recovery (WO-159): no sync defect was reproduced. Events stay in the encrypted queue until the server acks them. The 4-second processor retry and the WorkManager policy are unchanged.

## E. Conversation compliance

- **English and Amharic:**
  - The catalogue is replaced by your EN-01..EN-55 texts, all marked approved, and generated into `docs/localization/telegram-message-catalog-{en,am}.md`.
  - Placeholders are checked as identical in both languages.
  - Buttons that were removed: confirm, edit, field_reference, field_amount.
- **Removed messages:**
  - Details confirmation and the edit menu.
  - Amount and payer-digit questions.
  - The receipt-read summary.
  - The repeated test banner.
- **QA notice:** EN-55, once at /start, only when `TELEGRAM_MODE=live` and not production. Production shows no test wording.
- **Other surfaces:**
  - Dashboard: the "SYNTHETIC DATA" chip and banner appear only when synthetic payments exist or synthetic events are allowed.
  - Email: the SYNTHETIC banner is preview-only; scheduled reports never carry it.
  - Android production build: no test banner.
- **Remaining localisation dependencies:**
  - Course facts (EN-39/40) and support contact (EN-41/42) show the fallback texts until you configure them.
  - The BotFather command menu is prepared but not applied.
  - The founder documents themselves remain untracked owner input in the main checkout.

## F. Financial accounting

- **Rule.** 500 ETB (50,000 minor) fixed per verified Influencer 1 payment, that is an enrollment with `pricing_basis = influencer1_link`, an affiliate, and an allocation. Company share = gross − commission, for example 3,000 → 500 + 2,500. Influencer 2 and direct enrollments earn none (no approved rule).
- **Database (migration 0007):**
  - Table `commission_earnings`: UNIQUE on allocation and on enrollment, a CHECK that company = gross − commission, money columns immutable, no delete, and status changes only from earned to on_hold.
  - The earning is written in the **same batch** as the allocation and only if the allocation row exists. A refused or repeated approval therefore earns nothing.
  - Backfill for existing Influencer 1 allocations is labelled `migration_0007_backfill`.
  - Also adds claim evidence columns, `incoming_credits.channel`, `credit_observations` and `invites.notified_at`.
- **Refund or reversal:** the earning moves to `on_hold` with the reason. Nothing is deleted and nothing is marked paid; there is no payout logic, and the payout policy is yours.
- **Dashboard and email:** both use the same `computeAnalytics` function.
  - Dashboard: commission KPIs on Overview, Marketing and Financial. Revenue after commission is labelled "before other expenses; not profit", and the note says "Earned is not paid".
  - Email: rows for commission per payment, commission earned and M_S Trading share. The approved design is unchanged.
  - CSV: commission and company-share columns.
- **Acceptance tests:**
  - 1 / 10 / 100 / 1,000 payments through the real `allocate()`.
  - The mixed case 100 Influencer 1 + 50 Influencer 2 + 100 direct gives 780,000 ETB gross, 50,000 ETB commission and 730,000 ETB company, with dashboard = email.
  - A repeated approval and a duplicate allocate: no second earning.
  - Pending, rejected, wrong-amount and wrong-recipient claims: no earning.
  - Triggers block edits and deletes.
- **No duplicate commissions** is enforced by the database (UNIQUE constraints) as well as by the code path.

## G. Security

Preserved, and re-tested by the suite:
- Device signatures, nonce replay protection and the freshness window.
- Synthetic events refused outside local/test.
- Exact reference matching; auto-match off.
- Payer binding is a separate review reason; receipt payer digits are labelled "not ownership proof".
- The allocation guard: amount = price = claim.
- Append-only audit and ledger.
- Admin-only commands, with forwarded and group commands refused.

New in this batch:
- Wrong-recipient refusal on every allocation path.
- Corroboration only when every fact is identical; any difference keeps the first record and alerts admins.
- The notification channel exists in the QA build only, forwards only recognised credits and reversals, and stores nothing else.
- Stage diagnostics are counts only: no message content or sender.

Secrets: `secrets:check` OK. No tokens, pairing codes or login links appear in code, evidence or this report; the restricted QA reports stay in `private-qa/` (git-ignored).

## H. Testing

| Check | Result |
|---|---|
| `npm run verify` (secrets, l10n, lint, typecheck, vitest, Worker build) | See `docs/evidence/mc-integration-007b/verify-full.txt`: **337 passed, 2 skipped (opt-in), 0 failed** (29 files); Worker dry-run build OK (1,112 KiB) |
| Kotlin parser tests | 18 passed, 0 failed |
| Isolated smoke, `wrangler dev` 8799, fresh database with migrations 0001–0007 | 31/31 PASS |
| 32-fixture synthetic receipt acceptance | 14/9/4/5, 0 incorrect unflagged |
| 19-fixture fictional QA, EN and AM | 19/19 and 19/19 |
| Emulator upgrade and SMS-intake check | Pass (section D) |
| Tests changed | Expectations moved to the new flow, for example "Are these details correct?" → EN-24. None removed or weakened; new assertions added, such as a conflicting-amount duplicate alongside the identical-facts case |
| Needs the founder | Live Telegram end to end (WO-174), physical phone (WO-175, AND-PHY-01..26 and F-01..F-18) |
| Blocked by missing genuine evidence | WO-154, WO-157; genuine SMS and notification formats; accuracy targets |

## I. Deliverables

**Git** (branch `work/mc-integration-007b`, from `3483d1c`):
- `a8149bf` commission ledger, dashboard and report (WO-168..172)
- `8a7fc1c` founder conversation, one-step claims, single notice (WO-164..166)
- `a892e01` receiving-side diagnostics, notification channel, corroboration, unified env (WO-158..162)
- `cb3d89b` `/affiliate_links` (WO-167)
- `3760863` wrong-recipient guard (WO-163)
- One final docs commit (this report, registers, runbook, evidence)

**Migration:** `apps/worker/migrations/0007_commission_channels_final_flow.sql`. It was **not applied** to any of your existing databases: they run 007A code. It was applied to a fresh smoke database (8799, since removed from use) and is applied to `state-unified` when you run the runbook's first-time step; that database does not exist yet. Backups taken before the batch are in `apps/worker/.wrangler/backups/pre-007b-20261214/` in the main checkout.

**APKs** (`C:\Users\naods\Documents\Projects\Masterclass-enrollment\artifacts\mc-integration-007b\`, git-ignored):

| File | Variant | Version | SHA-256 | Signing |
|---|---|---|---|---|
| `MS-Trading-Receiver-007B-QA.apk` | syntheticDebug, `et.masterclass.receiver.synthetic` | 0.3.0-synthetic (code 3), min SDK 26, target 35 | `72617465b0f74800138ad1dd3c24f566f97f90fee2aa172b45764d6ae92e7876` | Laptop debug certificate (SHA-256 `e359e7d5…30c6`, same as 007A); verifies; installable with `adb install -r` |
| `MS-Trading-Receiver-007B-Production-Candidate-UNSIGNED.apk` | productionRelease, `et.masterclass.receiver` | 0.3.0 (code 3) | `5cdcf878eeab53924a9fb4d104c51ea35f89e9d7f74723141138145ae9343244` | **Unsigned. Does not verify. Not installable.** No listener, no templates (empty until genuine formats are approved). |

**Documents:** `docs/runbooks/founder-acceptance-007b.md` (startup, pairing, F-01..F-18 checklist, counters, stop), this report, the register updates, `docs/localization/*` catalogues, and `docs/architecture/telegram-first-enrollment.md` (command menu).

**Startup:** see the runbook, section 2 (unified Worker 8798, bridge with `BRIDGE_WORKER_URL`, processor `--worker … --health-port 8791`, `adb reverse tcp:8798`).

**Deployment (WO-180):** the existing runbooks still apply (`docs/runbooks/production-deployment.md`, `ovhcloud-vps-deployment.md`, `backup-and-recovery.md`). They are provider-portable: the VPS hosts only the receipt reader. New for production: apply migration 0007, set `RECEIVING_ACCOUNTS` to the real accounts (wrong-recipient credits are now refused), and set `TELEGRAM_BOT_USERNAME` for `/affiliate_links`. Nothing was deployed.

**Rollback:**
- Code: `git switch work/mc-integration-007a`. The 007B branch and worktree stay untouched.
- Phone: `adb install -r -d <007A QA apk>` keeps data; pair again if you moved it to 8798.
- Databases: your 8787/8788/8789/8797 databases were not migrated. `state-unified` is new; delete the folder to remove it.
- Restore an older state from `.wrangler/backups/pre-007b-20261214/` only if needed.

## J. Founder action items and blockers

**Do next (acceptance):**
1. Run `docs/runbooks/founder-acceptance-007b.md` F-01..F-18 with both test accounts. Record PASS/FAIL. F-04 and F-13 answer the open SMS question.
2. If F-04 shows "0 SMS seen", try F-15 (notification access) and tell us what the counters show.
3. Approve or adjust the wording in Telegram as you go; the catalogue is generated from the code.

**Decisions needed:**
- The real Influencer 1 affiliate code (CREATOR is synthetic).
- Commission payout and settlement policy.
- The refund policy for commissions that are already earned.
- Whether Influencer 2 gets any rule.
- Real receiving accounts (`RECEIVING_ACCOUNTS`).
- Under- and overpayment policy (currently refused).
- Whether to apply the BotFather command menu.
- Production signing keystore (yours or the client's).

**Release blockers (production activation):**
- Genuine CBE and telebirr incoming SMS samples (D02/D03). Templates exist for the QA build only and are unvalidated.
- Genuine receipts, for the accuracy targets.
- Payer ownership verification.
- Telegram payment-policy decision (D01).
- Physical-phone acceptance on the client Samsung M13.
- A signed production APK.
- Privacy and retention approval.
- The licensed logo (MC-BRAND-001).
- Production infrastructure provisioning and monitoring.

Until these clear: payment flow off, auto-match off, human review on.

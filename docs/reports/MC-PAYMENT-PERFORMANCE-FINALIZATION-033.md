# MC-PAYMENT-PERFORMANCE-FINALIZATION-033: report

Written for: the founder.

**Branch and commits**
- Branch `feature/mc-payment-performance-finalization-033`, created from `a1c1320` (032).
- `751966c`: processor changes (persistent browser, retrieval slots, announced enrichment, health).
- `bfa3e8b`: Worker changes (mode switch and fallback, 30 s first retry, migration 0018, workspace, lookup, expired text, session end, diagnostics, Amharic flag). It also updates the tests those changes affect.
- `746b683`: load harness, evidence capture and browser bench.
- A fourth commit fixes 3 test expectations (§9). A last commit holds this report, the runbook and the evidence (`git log -5`).

**Time:** 13:51 to about 14:55 EAT on 2026-12-17, about 65 minutes of the 120-minute timebox.

**What deploys**
- Migration `0018_lookup_indexes.sql` (three indexes only).
- The Worker.
- The browser receipt processor (new image).
- There is **no Android change** and no new Worker variable. Two processor variables are new; both default to today's behaviour or better: `CBE_RETRIEVAL_CONCURRENCY=1` and `CBE_BROWSER_MODE=persistent`.
- Exact steps: `docs/runbooks/payment-performance-finalization-033.md`.

**What is proven and what is not.** Everything below was run on this workstation, against mocked CBE, Telegram, Mistral and Gmail. Nothing in this release has been run against CBE, Cloudflare, the OVH VPS or real phones.
- The only live figure is your earlier VPS probe: 12.1 s browser start, 24.5 s total. That probe used a personal receipt, so it correctly ended in `receiving_account_mismatch`.
- A real automatic CBE approval on the client's merchant account is still unproven. It is step 2 of the acceptance checklist.

## 1. Completion

| Task | Status | What was done | How it was verified |
|---|---|---|---|
| 033A persistent Chromium | **COMPLETE** (local) | One Chromium is kept running, and every receipt gets a fresh, empty context that is closed afterwards (success, failure or timeout). Nothing is shared between receipts: cookies, storage, cache and navigation are all per context. Every network control is unchanged: allowlist, HTTPS and port, public-address check, DNS pinning, redirect checks, exact token, size caps, refusal on 401/403/challenge. **DNS:** when a pinned address changes, the browser is recycled once the receipts in flight finish; pinning is never loosened. It also recycles after 200 receipts and closes after 10 minutes idle. A crash marks in-flight receipts as a retryable network failure, and the next receipt starts a new browser. After 3 failed launches it waits 60 s before trying again: no restart loop. Shutdown closes the browser. `CBE_BROWSER_MODE=per_receipt` restores the old behaviour without a new image. | 9 tests with real local Chromium: one launch for many receipts with no cookie or storage crossing between receipts and the same results as per-receipt; cold vs warm; 2 slots never exceeded and a slow receipt does not hold the other; more callers than slots wait; DNS change recycles (never widened); a crash ends only its receipts; launch back-off; recycle after N, idle close and graceful close; config values. Local cold/warm measurement (§6.1). |
| 033B retrieval concurrency | **COMPLETE** (local) | `CBE_RETRIEVAL_CONCURRENCY` accepts 1–4 and defaults to 1; any other value refuses to start. The CBE slots are separate from the screenshot slots (`RECEIPT_PROCESSOR_CONCURRENCY`). A slot leases a job only when it is free, so nothing waits inside the processor while its lease runs out. The Worker's existing lease is still the single owner of a merchant transaction, so two slots never read the same receipt. Retry classes and limits are unchanged. | Unit tests at 1, 2 and 4 slots (peak contexts never exceed the setting). Bench at 1/2/4 slots (§6.2). The load harness runs mixes with duplicate SMS, timeouts and crashes. |
| 033C enrichment latency | **COMPLETE** (local) | The Worker already announces due CBE work on the processor's 2 s screenshot-job poll (`x-enrichment-due`). Idle CBE slots now wake on that signal instead of sleeping 30 s, and the 30 s idle poll stays only as a fallback. There are no new requests to Cloudflare: the announcement rides on the poll that already runs. **Finding:** after one transient failure the first retry waited 5 minutes, which is longer than the 120 s customer deadline. The customer therefore always ended in `verification_timeout` (the credit stayed available). The first retry is now after 30 s; later retries are unchanged (5 min … 24 h). | The load harness showed the problem (95/100 allocated) and the fix (100/100). Existing retry-schedule tests were updated (§9). The processor reports `smsToLeaseMs` (SMS recorded → retrieval start) in `/ready`. |
| 033D Telebirr performance | **COMPLETE** (local) | Reviewed the whole route: Android batch → candidate → credit → match → allocation → entitlement → outbox. Nothing was rewritten, and the deterministic SMS parser is untouched. Query plans were recorded under load. They showed three full table scans on hot paths: the enrollment lookup by participant (run about 5 times per customer interaction), SMS candidates by credit, and claims by enrollment. Migration 0018 adds an index for each. The remaining scans are on two tiny configuration tables. Android 0.5.0 batching needed no change. | Load scenario: 100 merchant SMS in two batches, 50 claims at once, and a same-reference race. It asserts no scan on any hot table. Local index measurement (§6.4). |
| 033E provider isolation | **COMPLETE** (local) | Telebirr never waits for the browser. CBE runs on its own slots and its own Worker queue, while Telebirr matching runs in the Worker on SMS arrival and on claim. | Load scenario: one CBE retrieval hangs until its timeout while 20 Telebirr customers (typed and screenshot) all allocate. Mixed runs show Telebirr allocations completing before the CBE retries (§6.3). |
| 033F Automatic/Manual switch and fallback | **COMPLETE** (local) | **Owner switch** on the dashboard, stored in D1 settings. No environment file, secret, shell command or redeploy is involved. A reviewer sees the status only. **Automatic is in effect only when all of these hold:** `AUTO_MATCH_CBE_ENABLED=true` (the deployment-level disable always wins), the processor reported `browser_json` within the last 2 minutes, and no hold is set. Otherwise the strip says why. **Automatic falls back to Manual on:** a CBE access refusal (401/403/challenge), 3 or more final retrieval failures within an hour, or a processor that was seen and then went silent for 3 minutes. Each fallback is audited and sends one admin alert. It never switches back by itself. After a refusal, the owner must confirm that it was resolved with the bank. Claims already waiting stay where they are; manual waiting is still indefinite. | 8 end-to-end tests: readiness, an override by the deployment variable, a reviewer refused, the refusal fallback with confirmation, the failure-count fallback, the processor-silent fallback, a never-seen processor not causing a switch, and claims in flight during a switch (one allocation). Screenshots M01–M04, F01–F02. |
| 033G dedicated workspace | **COMPLETE** | Opening a case hides the queue and tabs and shows only that case, with "← Back to queue" at the top and bottom. Back returns to the same scroll place. If anything was typed, it first asks "Discard what you entered for this case? Nothing has been submitted." | Browser test with 105 cases: scroll place restored; the dialog appears only when something was typed. Screenshots W01–W05 (desktop, 390 px phone, Midnight). |
| 033H exact SMS ID lookup | **COMPLETE** | Typing an SMS ID shows that SMS's exact status: available, reserved for this case, reserved for another case, used, disputed, text expired (facts kept), not found, or not a valid SMS ID. Answers that arrive late are ignored. | Browser test of each status. Screenshots L-*. |
| 033I expired SMS text | **COMPLETE** | An SMS whose text has passed retention shows "Text expired" (with an explanation on hover) instead of a View button. In search it reads "Text expired (retention): verify with a fresh merchant statement or escalate." The amount, time and status are kept. | Browser test; screenshot E01. One 030 assertion changed (§9). |
| 033J session end | **COMPLETE** | The 8 h server session is unchanged and is not extended. 15 minutes before the end a banner says when it ends, asks to finish or release the case, and explains how to sign in again (/dashboard in the bot). At the end the page wipes merchant evidence and shows the sign-in message. If the network or session drops during an action, it says the outcome is **unknown**, that the action may or may not have been recorded, and not to repeat it before refreshing. Nothing is resubmitted. Browser storage still holds only the theme name. | Browser test: the warning, the end, an answer lost after the server acted (status unknown, exactly one request sent), and no SMS text loaded after the end. Screenshots S01–S02. |
| 033K browsers and viewports | **PARTIAL** | Firefox was fixed by installing the build that matches playwright-core 1.66 (a test tool only; nothing new in production). | The 032 and 030 dashboard suites passed 18/18 in Chromium, Firefox and WebKit. They were re-run on the final page at 14:48 and passed 18/18 in each (`08-browsers/`). Viewports covered: 360, 390, 430 and 820 px plus 1280 and 1440 desktop, in both themes. **Not done:** real Samsung Chrome and iPhone Safari (checklist step 9). These were emulated viewports, not devices. |
| 033L Amharic P-032-01/02 | **COMPLETE** | The wording is byte-for-byte unchanged. The two messages are marked `approved: true`, with a note that the founder approved them, not a certified translator. The catalogues were regenerated. | A test compares the exact Amharic strings with your text and checks that each rejection reason picks its own message in EN and AM with the same buttons. |
| 033M mixed-provider load | **COMPLETE** (simulated) | Six mixes (5/10/25/50/100% CBE and 100% Telebirr), bursts of 10/25/50/100, and 3,000 registrations with 1,800 paying over a simulated hour for each mix. Faults are injected: every 5th CBE retrieval fails once, plus a hung retrieval, duplicate SMS, duplicate reference, a Telegram 429, and switching to Manual during the workload. | §6.3. Invariants are checked in every run. |
| 033N diagnostics | **COMPLETE** | Processor `/ready` → `cbeEnrichment`: slots, browser mode, jobs, SMS-to-retrieval-start time, browser starts/crashes/recycles, launch backoff, context cleanup failures, active and peak contexts, cold and warm p50/p95/max, and outcomes by category. `/diagnose` gains line 4b (CBE mode, processor retrieval, receipts waiting, in progress, oldest) and line 9b (claim-to-allocation p50/p95/max for Telebirr and CBE). It shows counts and times only: no SMS text, link, token, account, name or reference. | Unit and e2e tests. A grep of the health output found no sensitive fields. |
| Docker images | **BLOCKED here** | The Docker daemon is not running on this workstation, and starting it was out of scope. Neither the default nor the browser image was built. | Not claimed. The runbook builds the browser image on the VPS before switching. |

## 2. Configuration

| Where | Name | Values | Default |
|---|---|---|---|
| Processor | `CBE_RETRIEVAL_CONCURRENCY` | 1–4 | 1 |
| Processor | `CBE_BROWSER_MODE` | `persistent`, `per_receipt` | `persistent` |
| Dashboard (owner) | CBE verification mode | Automatic / Manual | today's value |

Preserved as you have them:
- Worker: `AUTO_MATCH_CBE_ENABLED=true`, `AUTO_MATCH_TELEBIRR_ENABLED=true`, `OUTBOX_REQUEST_BATCH=50`, `OUTBOX_SCHEDULED_BATCH=50`, `PDF_RECEIPT_ENABLED=false`, `SMS_CANDIDATE_RETENTION_DAYS=30`, `EMAIL_MODE=gmail`, `INFLUENCER_REPORT_MODE=per_payment`.
- VPS: the `browser` image target and the compose browser override, `CBE_RECEIPT_RETRIEVAL=browser_json`, `RECEIPT_PROCESSOR_CONCURRENCY=2`, Mistral unlimited mode.

## 3. Automatic/Manual behaviour

- **Manual:** new CBE claims go to the reviewer queue. Waiting stays indefinite and the 5/15-minute priority is unchanged. Telebirr is unaffected.
- **Automatic requested, not ready:** the strip names the reason, and CBE claims are handled manually meanwhile. The reasons are: the deployment variable is off, the processor has not been seen, the processor's retrieval is not `browser_json`, or a hold is set.
- **Fallback:** described in 033F above. The bank-refusal fallback is the strict one: nothing is retried, and Automatic needs your explicit confirmation.
- **The Telegram customer messages are unchanged.**

## 4. Preserved and untouched

- Reference, amount, currency, status, time and receiving-account checks.
- Merchant SMS and device identity.
- One allocation per credit, entitlement and invitation security.
- Pricing and commissions.
- Outbox order and the 429 handling.
- Gmail.
- Mistral screenshot reading.
- Deterministic Telebirr parsing.
- PDF off.
- SMS retention.
- The 24-hour reopening rule and the 120 s deadline.
- A customer screenshot alone still never creates a credit.
- The competing-claim rule: two customers claiming the same reference are both refused. The load test confirmed that this works under a race.

## 5. Findings

1. **5-minute first CBE retry.** This was the largest real defect. One transient bank or network failure turned a valid CBE payment into a customer timeout. The first retry is now after 30 s. The cost is at most one extra bank request per failing receipt.
2. **Three full table scans** on hot paths, fixed by migration 0018 (§6.4).
3. **Fallback trigger too eager.** In a first version, a processor that had never polled switched to Manual. Now only a processor that was seen and then went silent does. A never-seen processor shows as "not ready", which is truthful but does not flip your choice.
4. **Session warning and device clock.** The warning is computed from the server's clock offset. It does nothing before the first successful refresh, so a wrong phone clock cannot sign anyone out early.
5. **Earlier lease check too broad.** A rejected or accepted SMS was refused as "already used". Only an SMS with a credit is refused as used now; the existing unavailable path handles the rest.

## 6. Measurements (local, mocked)

### 6.1 Browser start (local Chromium, local mock receipt page)
- Pre-033 (new browser per receipt): median **427 ms** per receipt, 5 browser starts for 5 receipts.
- 033: the first receipt took 352 ms. Warm receipts had a median of **108 ms**, with 1 browser start for 10 receipts.
- On your VPS, a browser start took 12.1 s of the 24.5 s probe. The persistent browser should remove that from every receipt except the first after a start or recycle. **This is expected, not measured live.** Check `cbe.pool.warmMs` against `coldMs` in `/ready` (checklist step 2).

### 6.2 Retrieval slots
Setup: 12 receipts queued at once, local headless Chromium, a mock receipt site, and a **modeled** 2 s bank response. This is a local Windows measurement, not CBE or the VPS. Full table: `06-measurements/SUMMARY.md`.

| Configuration | All 12 done | Receipts/min | Wait + read p50 / max | Browser starts | Extra Chromium memory (peak) |
|---|---|---|---|---|---|
| Pre-033, browser per receipt, 1 slot | 36.0 s | 20 | 18.4 s / 36.0 s | 12 | 180 MB |
| 033 persistent, 1 slot | 25.8 s | 28 | 13.0 s / 25.8 s | 1 | 189 MB |
| 033 persistent, 2 slots | 13.0 s | 55 | 6.6 s / 13.0 s | 1 | 253 MB |
| 033 persistent, 4 slots | 6.7 s | 107 | 4.5 s / 6.7 s | 1 | 378 MB |

- Locally, a browser start costs about 1 s per receipt. On your VPS it was 12 s, so the saving there should be larger. That is the expectation to confirm live.
- With the browser kept running, a receipt's time is almost only the bank's response: warm p50 was 2.14–2.16 s against the modeled 2 s.
- Each extra slot adds about 60 MB here. Two slots stay far below the 1.5 GiB container limit.
- On the VPS, the CPU limit (about 1 CPU) is more likely to be the bound. That is why profile B waits for a `docker stats` check.

### 6.3 Mixed providers and the simulated hour
Setup: the real Worker code against an isolated local database, with CBE retrieval, Telegram, Mistral and Gmail mocked. Times are on the **simulated clock**. Every 5th CBE retrieval fails once (network). Outbox batches 50/50 as in staging. Full tables: `06-measurements/SUMMARY.md`; raw data: `load-033/results.json` and `.csv`. The 18 load scenarios passed in 617 s on this workstation.

**100 customers per mix**
- All 100 were allocated in every mix (5, 10, 25, 50 and 100% CBE, and 100% Telebirr).
- Exactly 1 allocation per credit, and no "verifying" notice after an invitation.
- Telebirr claim → invitation: p50 under 1 s, p95 6–8 s, max 14 s.
- CBE claim → invitation: p95 72–75 s, max 77 s. That includes the injected failures retried after 30 s, so it is inside the 120 s deadline.
- Before 033 (5-minute first retry), the same run allocated 95 of 100: every customer whose receipt failed once timed out.

**Bursts (25% CBE)**
- 10, 25, 50 and 100 customers at once: all allocated.
- The worst case is 100 at once: Telebirr p95 87 s and CBE p95 90 s, inside 120 s.
- Bursts deliberately run the outbox only after everyone has arrived (the 029 worst case), so these times are mostly outbox draining.

**3,000 registrations, 1,800 paying, 30 payments a minute, simulated hour**
- 1,800 of 1,800 allocated for every mix, including 100% CBE with 600 injected failures (0 final failures).
- Duplicate allocations and entitlements: none (1 per credit, 1 per enrollment).
- Statements per scheduled run: 13 (p50 = p95 = max), so the cron does not grow with the backlog.
- Each hour took 89–110 s of local time, with peak memory of the test process 366–389 MB.

**033E isolation:** 20 of 20 Telebirr claims (typed and screenshot) were allocated while one CBE retrieval was still hung.

**033D Telebirr**
- 100 merchant SMS in two batches: upload 13 ms, extraction 137 ms (local).
- 50 claims at once: 49 allocated. The 50th pair deliberately shared one reference, and both were refused as `competing_claim` (existing policy).
- 62 distinct statements, and **no unindexed scan on a payment table**.

**Capacity, in plain terms**
- With the mocks, nothing in the Worker limits 30 payments a minute.
- Live, the limits will be:
  - Telebirr: Telegram delivery (already handled by the outbox).
  - CBE: the bank's real response time × slots. At the VPS's 24.5 s per receipt (cold), 1 slot reads about 2.4 receipts a minute. With a warm browser, if CBE answers in about 12 s, 1 slot reads about 5 a minute and 2 slots about 10.
  - That covers the 5–25% CBE mixes (1.5–7.5 CBE payments a minute). It does not cover 50–100% CBE at 30 a minute. Those customers would pass the 120 s deadline and get the existing timeout message. They can submit again once the receipt has been read, or a reviewer handles them in Manual.
- These figures are **theory**. Measure them in checklist step 4.

### 6.4 Index benefit (migration 0018)
Local node:sqlite, in memory (not D1). Looking up a customer's enrollment by Telegram ID, as every bot interaction does:

| Enrollments | Without index | With index |
|---|---|---|
| 100 | 8 µs | 3 µs |
| 3,000 | 92 µs | 5 µs |
| 10,000 | 279 µs | 5 µs |

- Without the index, cost grows with every enrollment, because each lookup reads the whole table. During the campaign that is about 5 lookups per interaction, so tens of thousands of row reads per minute of D1 time.
- **Deployment:** additive `CREATE INDEX IF NOT EXISTS`, with no data change, so it is safe to apply while the old Worker runs.
- **Rollback:** not needed (an index never changes results). Optional `DROP INDEX` lines are in the runbook.

## 7. VPS profiles

- **A (start):** 1 CBE slot, 2 screenshot slots, persistent browser.
- **B:** 2 CBE slots, only after A has read real receipts and `docker stats` with two receipts at once stays under about 1.1 GiB.
- **C (campaign):** same as B on this VPS. 3–4 slots are for a larger host only, and only after CBE accepts that request rate.
- The local bench (§6.2) and the simulated hour (§6.3) both show that CBE capacity is bound by the bank's response time and the 120 s deadline, not by Chromium.
- No purchase is recommended now. The upgrade trigger is in runbook §5.

## 8. Risks and remaining work

- No live CBE automatic approval yet. The account check is unchanged and will refuse a receipt for any other account.
- A persistent browser holds about 190 MB of memory (local Windows measurement) between receipts until the 10-minute idle close. This is within the 1.5 GiB limit but is measured on Windows, not the VPS.
- The 30 s first retry sends one extra request to CBE per failing receipt. If CBE ever rate-limits, the existing 429 handling and the fallback apply.
- Firefox, WebKit and Chromium were tested; real Samsung and iPhone were not.
- Docker images were not built here.
- The 031 and 032 evidence scripts were adjusted for the Back button but were not re-run.
- The Amharic wording is founder-approved, not certified.

## 9. Tests added or changed

- **Added:**
  - `cbe-browser-pool-033` (9 tests).
  - `cbe-mode-033` (8).
  - `amharic-p032-033` (2).
  - 3 browser tests in `support-desk-032` (033G, 033H/I, 033J).
  - The 033 load section (opt-in, `LOAD_033=1`).
- **Changed, with reasons (each has a comment in the test):**
  - `cbe-enrichment` and `payment-audit-013`: the retry schedule now starts at 30 s (033C). The DNS/network test now expects the 30 s retry to run, and the 429 test expects the next attempt at +30 s.
  - `support-desk-032` (case switch) and `support-desk-refresh-030`: press Back before opening another case, because the queue is hidden while a case is open (033G).
  - `support-desk-refresh-030`: an expired SMS shows the "Text expired" label, not View (033I).
  - `cbe-browser-retrieval`: one line checks the new startup log wording.
- **Nothing removed or skipped.** Full `npm run verify` (secrets, l10n, lint, typecheck, tests, build): **1,334 passed, 2 known skips, 0 failed**. That is the 1,312 baseline plus 22 new tests.
- The first full run found 3 more assertions that pinned exact shapes the 033 additions extend. They were updated with comments:
  - `support.test.ts`: `/me` now includes `sessionExpiresAt` (033J);
  - `migrations-0012-0013`: the list now ends at 0018;
  - `cbe-diagnostics-020`: a 401/403 trace now carries `refused: true` (033F).
- The Worker dry run passes (local config; 1,443.90 KiB, 319.73 KiB gzipped).
- Load: the 18 scenarios of the 033 section passed.
- Bench: 1/1.
- Evidence capture: 18 screenshots.

## 10. Deployment, rollback, demo, checklist

- **Deploy:** runbook §3 (migration 0018, then the Worker) and §4 (browser image on the VPS, tagging the current one as `:browser-before-033` first).
- **Rollback:** runbook §7.
  - Worker: `wrangler rollback` to the recorded version.
  - Processor: `CBE_BROWSER_MODE=per_receipt` without a rebuild, or retag `:browser-before-033`.
  - Indexes: may stay.
- **Demo:** `npm run demo:032`, then open http://localhost:8032. The 033 workspace, lookup, expired label, mode strip and session banner are all in it.
- **Founder acceptance:** runbook §6 (9 steps, real phones, small genuine payments).

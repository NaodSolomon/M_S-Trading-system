# MC-FINAL-INTEGRATION-AND-LIVE-RELIABILITY-034A

Written for: the founder.

| | |
|---|---|
| Branch | `fix/mc-final-integration-and-live-reliability-034a` (worktree `Masterclass-enrollment-android-fix`) |
| Built from | MC-034 `670fb67`, with MC-033 `38130d8` merged in (common base `a1c1320`) |
| Commits | `6b9d73c` merge · `ab8b72f` code and tests · this report and the runbook (the docs commit after `ab8b72f`) |
| Original branches | Not modified |
| Staging branch | Not merged. Staging head `a54db59` is an ancestor of this branch, so the update is a fast-forward |
| Deployed / pushed | Nothing. No remote D1, credential, configuration or provider-account change |
| Elapsed | 15:05 to 15:26 EAT, 17 Dec 2026 (about 21 minutes of the 90-minute timebox) |
| Deploy guide | `docs/runbooks/final-integration-and-live-reliability-034a.md` (replaces the 033 and 034 runbooks for this release) |

## 1. Summary

- **One release now contains both MC-033 and MC-034.** The merge was clean: the two work orders changed different files, and only 033 has a migration (`0018_lookup_indexes.sql`).
- **The parsers needed no change.** Both exact production wordings pass every stage, on the phone and on the Worker. New tests now lock this in.
- **Telebirr root cause, confirmed:** the re-paired phone (`d_nsagxkwph98b`) has no Telebirr account association. Any Telebirr SMS it uploads is recorded as a pending candidate, never a credit.
- **Common cause for both providers, confirmed:** the 17 Dec SMS never reached the server (uploads 0, server accepted 0). Why the phone did not upload them is **not proven**; see §3.
- **New: owner-only Testing tools reset.** It is off by default, enforced on the server, never touches financial or device records, and is refused in production.
- **Android 0.5.2 (versionCode 7) is built and signed** with the same certificate as the installed 0.5.0.
- **Results:** full verify **1,346 passed / 2 known skips / 0 failed**. Android parser tests 53/53. Worker dry run passed. Quick campaign load run 25/25.
- **Live acceptance has not been performed.** Everything here is local and uses mocked services.

## 2. Task A: what was integrated

All 033 and 034 fixes are present, and their own test suites run inside the full verify:

| From | Fixes | Suites (all passing) |
|---|---|---|
| MC-033 | Persistent Chromium with a fresh context per receipt. Separate CBE and screenshot slots (`CBE_RETRIEVAL_CONCURRENCY`, `CBE_BROWSER_MODE`). 30 s first transient retry. Event-driven enrichment wake-up. Migration 0018. Telebirr isolated from the browser. Owner automatic/manual CBE switch with automatic fallback and authorized recovery. Dashboard workspace, session-expiry warning, exact SMS ID lookup, expired-SMS indicators. Amharic wording unchanged | `cbe-mode-033`, `cbe-enrichment`, `cbe-proactive-027`, `cbe-browser-retrieval`, `support-desk-032`, processor pool unit tests, `campaign-033` load |
| MC-034 | Safe re-pairing (a failed re-pair keeps the working credentials). Per-pairing diagnostics. Consented 7-day missed-SMS recovery. 30-day retention. Cross-device `event_id` dedupe. Correct association status. Audited `/associate` | `android-recovery-034`, `receiver-024`, `device-reconciliation`, Kotlin parser tests |

Changes to existing assertions:
- `tests/e2e/support.test.ts`: `/me` now also returns `testing: false` for a non-owner.
- `tests/e2e/dashboard-auth.test.ts`: the page now has 9 sections instead of 8, because of the new hidden Testing section.

Both changes carry a comment explaining why. No test was removed and no security assertion was weakened.

## 3. Task B: the live incident

### Confirmed

1. **Re-pairing created a new device with no association.**
   - `d_nsagxkwph98b` is a new device identity, and the Telebirr association belonged to `d_pa55edfu72xq`.
   - `recognizeCandidates` records a Telebirr credit only under an ACTIVE association for the uploading device.
   - So even a successful upload would have given a pending candidate (plus an admin alert), not a credit.
   - Reproduced in `live-reliability-034a`, test "re-paired unlinked device".
2. **No SMS reached the server.** The phone reported upload attempts 0, queue 0, acknowledged 0 and server accepted 0. Without a server event there can be no credit for either provider, so both customers' verifications timed out.
3. **The phone's screening accepts both exact wordings.** With sender list {`127`, `CBE`} and capture consent, both are CAPTURE and RAW (`ProductionWording034ATest`). This rules out rejection by screening (H1) for these exact texts.
4. **The CBE path needs no association.**
   - A CBE credit comes from the official receipt JSON: reference, amount, and receiving account 2065.
   - Once the SMS uploads, CBE would have worked. Proven with a mocked official response.
5. **The diagnostic counters were misleading.** As MC-034 found, "captured 14" counted historical messages, not uploads. 034 now shows the counters per pairing.

### Not proven (hypotheses)

| # | Hypothesis | How to settle it |
|---|---|---|
| H2 | The SMS broadcast never reached the app: app not running, force-stopped, in deep sleep, or mid-update during the re-pair | Check Android battery and "Sleeping apps" settings and the per-pairing counters in 0.5.2 after a fresh test payment. **Samsung battery restriction is not confirmed.** |
| H3 | The phone's sender ID differs from `127` / `CBE` (for example a longer alias), so screening marked the SMS unauthorized | In 0.5.2 diagnostics, the per-pairing "unauthorized sender" count rises after a payment; the recovery screen shows the message as not eligible |
| H4 | The sender list had not yet arrived on the new pairing when the SMS came in. It arrives on the first heartbeat reply | Same counters. Recovery (runbook §6) captures the message later in any case |

Recovery (runbook §6) takes the already-received messages from the phone's inbox, with consent. No second transfer is needed.

## 4. Tasks C and D: exact SMS formats, stage by stage

Fixtures are sanitized. The links are fictional and were never contacted (only mocked handlers are called).

| Stage | Telebirr `DLH4OT6UXC` | CBE (link, no FT) | Before 034A | After 034A |
|---|---|---|---|---|
| Phone sender allowlist | `127` listed | `CBE` listed | Pass | Pass, now tested |
| Phone NEVER / OTP filter | Not matched | Not matched | Pass | Pass, now tested |
| Phone amount and direction | ETB 3,150.00, incoming | ETB 3,150.00, incoming | Pass | Pass. Outgoing variant REJECTED |
| Consent route | RAW with consent, ignored without | Same | Pass | Pass, now tested |
| Inbox recovery eligibility | Eligible, live event ID | Eligible | (034) | Pass, now tested |
| Worker allowlist / NEVER | Accepted | Accepted | Pass | Pass |
| Cross-device dedupe | (034) | A duplicate returns `duplicate` | Pass | Pass |
| Extraction | 315000 ETB, ref exact, incoming. Payer phone not taken as an account. Balance ignored | 315000 ETB, account 2065, review `reference_missing_or_ambiguous`. Official link recognized, feedback link ignored. Token not used as an FT | Pass | Pass |
| Credit | Created only under an ACTIVE association. Without one: pending plus admin alert | `merchant_transactions` row, then JSON gives FT, principal 315000 and account 2065, then a credit | Pass | Pass |
| O vs 0 | `DLH40T6UXC` claim not paid; `DLH4OT6UXC` paid | n/a | Pass | Pass, now tested |
| Customer paid and invited | Yes | Yes (commission 0, standard funnel) | Pass | Pass |

Known gap:
- The Worker does not parse the Telebirr printed time ("17/12/2026 13:44:33"). `occurred_at` is the phone's arrival time.
- This is unchanged behaviour: payments are matched on reference, amount and account, not time.
- The work order asked for 10:44:33Z. Arrival is normally seconds later, but this field is not yet the printed time. Listed in §11.

## 5. Task E: the CBE path

Proven with mocks in `live-reliability-034a` and the 033 suites:
- only the approved `mbreciept.cbe.com.et` `/v2-` link is retrieved;
- the feedback URL is never retrieved;
- the page fallback is not called when JSON succeeds.

Unchanged rules:
- Exact FT, principal, ETB, success status, time and receiving account are all required.
- An inconsistent JSON (debit total contradicting the credited amount) produced **no credit** in testing. That is the existing amount safeguard working.
- Browser failure, transient retry, access refusal, automatic/manual switching and fallback during a processor interruption are covered by `cbe-mode-033`, `cbe-enrichment` and `cbe-proactive-027`.
- No bypass of bank challenges, no proxies, no new libraries.

## 6. Task F: `status_missing` and multiple payments

- **`status_missing`** is a reason on the customer's **screenshot** (no printed status). It is secondary.
- A screenshot is an untrusted claim and never approves on its own.
- The 17 Dec claims failed because **no merchant credit existed**, not because of `status_missing`. No change made.
- **Two genuine payments for one enrollment:**
  - first credit: 1 allocation, 1 entitlement, 1 invite;
  - second credit: stays `available` for support to handle. It is never deleted or double-allocated.
  - A paid customer is not offered "Submit Receipt" again.

## 7. Task G: association and recovery

- **Re-pairing:** the new device gets no association automatically. Linking it is the audited `/associate` step (runbook §7).
- **Old SMS already on the old device:** a duplicate `event_id` from the new device is reported as a duplicate. It is not re-credited and not deleted.
- **Pending candidates on the unlinked device:** they stay pending. After `/associate`, a fresh small test payment on the new phone proves the path end to end.
- Unassociated evidence never becomes a credit.

## 8. Tasks H and I: Testing tools reset

### What it does

The Dashboard gets an owner-only **Testing tools** page with two actions:
- reset one Telegram account;
- reset all eligible accounts, up to 100 per run.

It reuses the existing `/start` demo-reset logic (`resetJourney`):
- **unpaid** account: conversation, attribution and category are cleared, so the customer can choose a source and category again and is re-priced;
- **paid** account: conversation only ("replay"). Its payment, entitlement and invite stay;
- **busy** account (pending or review claim, queued or processing receipt job): skipped.

### Server-side gates

Every gate is re-checked on each API call; hiding the page is not the control:

| Gate | Condition |
|---|---|
| environment | `ENVIRONMENT == "test"` and not production |
| flag | `TEST_RESET_ENABLED == "true"` (default false). Production config validation **refuses** the flag |
| database | The setting `test_reset_database = authorized` is present in this D1. It is set deliberately with `wrangler` and cannot be set from the dashboard |
| owner | The `test_reset` permission, owner only |
| recent sign-in | The session was created within the last 15 minutes |

### Request rules

- Writes need a JSON content type (otherwise 415) plus the SameSite=Strict cookie.
- Reset requires a preview first and `confirm: true`. If the eligible count changed since the preview, the reset returns 409 `preview_changed`.
- A refusal returns 403 `test_reset_unavailable` with the failed gate names, and is audited as `test_reset_refused`.
- Each reset is audited as `test_reset` per account, plus one `test_reset_run`.

### Atomicity and races

- The busy check runs inside the same D1 batch as the changes. The audit insert and every update carry `NOT (busy)`.
- So a claim or receipt job that starts mid-reset makes that account a no-op.
- Tested: the outbox is unchanged.

### Never touched

Credits, allocations, entitlements, invites, claims, merchant transactions, SMS candidates, devices, associations, audit rows and constraints.

### Never triggered

Telegram messages, email, Mistral or CBE requests, channel removals.

A used transaction reference stays used: a fresh account cannot redeem it (tested). There is **no** whole-database wipe and nothing runs automatically on `/start`.

### Staging finding

The staging config already has `DEMO_RESET_ON_START="true"`. That is the older per-user `/start` reset, with the same financial protections. It must be `false` before launch (runbook §10).

## 9. Task J: query plans

Run with SQLite `EXPLAIN QUERY PLAN` on the full migrations:

| Query | Plan |
|---|---|
| Reset preview, all accounts | One participants scan, bounded to 100 per run. Indexed subqueries (`enrollments_participant`, `claims_one_open`, `receipt_jobs_user`) |
| Reset preview, one account | Indexed |
| Credit by (provider, reference) | Indexed |
| SMS by credit | Indexed |
| Claims by enrollment | Indexed |
| Claim by reference | Indexed (`claims_reference`) |
| 034 `event_id` dedupe | Scans a covering index, bounded by 30-day retention (already marked as a `shortcut:` in 034) |

No new migration. 0018 is the only migration since staging.

## 10. Task K: regression results

| Check | Result |
|---|---|
| `npm run verify` on `ab8b72f` | **1,346 passed, 2 known opt-in skips, 0 failed** (90 files) |
| Merge-only verify (before the 034A changes) | 1,338 / 2 / 0 |
| `live-reliability-034a` (new) | 8 / 8 |
| Demo-reset suites (`commercial-runtime`, `demo-reset`, `payment-audit-013`) after the refactor | 112 / 112 |
| Android `:parser:test` | 53 / 53 (4 new) |
| Worker dry run (`wrangler deploy --dry-run`) | Passed, 1,455 KiB (gzip 323 KiB) |
| Campaign load harness, quick scale (029 plus 033 mixed-provider) | 25 / 25 |

Load results are mocked and in virtual time, not live:
- at most 1 allocation per credit and 1 invite per entitlement;
- 0 failed or expired claims;
- 0 verifying notices after an invitation;
- peak RSS 159 MB;
- Telebirr p95 stays about 6–7.6 s at 5–50 % CBE share, while CBE p95 is about 72–75 s.

### The 41 items, mapped to tests

| # | Item | Covered by |
|---|---|---|
| 1–2 | Exact Telebirr and CBE SMS | `live-reliability-034a`, `ProductionWording034ATest` |
| 3 | CBE link plus feedback URL | `live-reliability-034a` (only the receipt link is retrieved) |
| 4–5 | Outgoing, OTP, unrelated | `live-reliability-034a`, Kotlin tests, `merchant-sms` |
| 6–7 | Missed-SMS recovery, failed re-pair | `android-recovery-034`, Kotlin tests |
| 8–9 | Reassociation, cross-device duplicate | `android-recovery-034`, `live-reliability-034a`, `device-reconciliation` |
| 10 | Simultaneous SMS batches | `device-reconciliation`, campaign load |
| 11–13 | Screenshot first, merchant first, typed reference | `integrated-022`, `auto-approval`, `mistral-led-021` |
| 14–19 | Proactive enrichment, transient failure and recovery, access refusal, mode switch, fallback | `cbe-enrichment`, `cbe-proactive-027`, `cbe-mode-033` |
| 20 | Concurrent Telebirr and CBE | `campaign-033` load, `cbe-mode-033` |
| 21–24 | Reused or competing reference, wrong account, short amount | `auto-approval`, `financial-integrity`, `integrated-022`, `payment-audit-013`, `live-reliability-034a` (O/0) |
| 25 | Several payments for one enrollment | `live-reliability-034a` |
| 26–27 | Invitation ownership, outbox ordering | `telegram-delivery-029a`, `telegram-final`, load checks |
| 28–29 | Affiliate attribution, Gmail reporting | `attribution`, `commission`, `dashboard-reports`, `outbox-028b`, `gmail-authorize` |
| 30 | English and Amharic messages | Existing journey and localization suites (033 wording unchanged) |
| 31 | PDF disabled | `integrated-022` |
| 32–33 | Dashboard refresh, session security | `support-desk-refresh-030`, `support-desk-032`, `dashboard-auth` |
| 34–41 | Reset: one, bulk, unauthorized, production, financial history, pairing, used references, in-flight jobs | `live-reliability-034a` (reset tests) |

## 11. Task L: APK

| | |
|---|---|
| Path | `apps/android-receiver/app/build/outputs/apk/production/debug/app-production-debug.apk` |
| Version | 0.5.2 / versionCode 7, package `et.masterclass.receiver` (unchanged) |
| Size | 2,589,654 bytes |
| SHA-256 | `188b2333844ee4469e9b11e6b00f1e0be7c6030792c2766e4e10fcb458e8fe48` |
| Signer (v2) SHA-256 | `e359e7d55681e21c0422d44abc3a3a985ab3d82b5592942c49117d44544730c6`, **identical to the installed 0.5.0**, so it installs over it and keeps pairing, keys and the queue |
| Build | `.\gradlew.bat :parser:test :app:assembleProductionDebug` with `ANDROID_HOME=G:\Android\SDK`: BUILD SUCCESSFUL |

The APK was not installed or distributed. The version label in the header reads the installed versionName, so it will show v0.5.2.

## 12. Known limitations

- **The live SMS loss is not explained.** H2–H4 above remain. Only a real-phone test can settle them.
- **Telebirr printed time is not parsed.** The arrival time is used. Matching is not affected.
- **The bulk reset affects every eligible test account on that database.** It is limited to 100 per run, skips busy accounts and keeps paid accounts' entitlements. There is no full wipe, by design.
- **Docker images were not built** (no Docker daemon on this machine). The browser image is unvalidated until the VPS build in runbook §4.
- **CBE browser timings are one live probe** (24.5 s total). The profile stays at `CBE_RETRIEVAL_CONCURRENCY=1`.
- **The `event_id` dedupe scans a covering index.** Bounded by retention; fine at campaign scale.
- **MC-035 is not implemented, as instructed:** no customer-supplied CBE link fallback and no statement-only approval.

## 13. Live acceptance blockers (founder, real devices)

1. Install 0.5.2 over 0.5.0. Confirm the pairing is still present.
2. Recover the 17 Dec Telebirr and CBE messages (§6). Confirm the server candidates.
3. Run `/associate` for the new phone and verify existing eligible payments, without a second transfer.
4. CBE official JSON on the client's **own** merchant receipt. The earlier probe used a personal receipt and showed an account mismatch, as expected.
5. Fresh Telebirr and CBE payments with the screen off; a network-outage recovery test.
6. Invitation ownership, Gmail report to the test recipient, dashboard on Samsung and iPhone.
7. Testing tools: confirm they work on staging, then confirm they are refused once `ENVIRONMENT=production`.
8. Before launch: `DEMO_RESET_ON_START=false`, `TEST_RESET_ENABLED=false`.

Deployment, rollback and the full checklist: `docs/runbooks/final-integration-and-live-reliability-034a.md`.

## 14. Addendum MC-TEST-DATABASE-FULL-RESET-034B

**Founder decision:** round-2 is a testing database, and every new payment test uses a fresh transfer. This addendum adds **Reset all testing data** to the existing Testing tools page. There is no production preparation and no Android change.

- **Where it lives:** `apps/worker/src/dashboard/testing.ts` (`wipeAll`, plus two routes), the panel in `dashboard/page.ts`, and the SMS-time cut-off in `device/index.ts`.
- **Gates:** the same five server-side gates as the 034A reset.
  - The request must also carry `confirm: true` and the phrase `RESET`.
  - The page shows record counts before the confirmation, then "Done" and the last reset time.
- **Deleted, in foreign-key order inside one D1 batch:**
  - joins, invites, entitlements;
  - commission earnings, manual verifications, allocations;
  - credit observations, SMS candidates, merchant transactions, incoming credits;
  - payment claims, receipt jobs (including OCR results);
  - bot conversations, flows and prompts;
  - support drafts, messages and tickets;
  - attribution corrections, enrollments, participants;
  - influencer reports, outbox, rate-limit counters;
  - per-customer settings keys.
- **History guards:** three tables refuse DELETE by trigger. The batch drops each guard, deletes, and recreates it from its stored `sqlite_master` definition, so the guard is in place before commit. If a guard is missing, the reset refuses to run.
- **Preserved:**
  - devices, pairing keys, nonces and diagnostics;
  - merchant account links;
  - campaigns, prices, affiliates;
  - all other settings (auto-match, CBE mode, testing marker);
  - dashboard logins and sessions;
  - Telegram update ids;
  - the audit log (it gains one `test_data_reset` row);
  - schema, indexes, constraints and triggers.
  - Gmail, Mistral, CBE browser and Telegram configuration live in Worker and VPS settings and are not touched.
- **Fresh session:** `settings.test_reset_at` holds the reset time.
  - A device event whose SMS time is earlier is refused (`before_test_reset`) and leaves the phone queue.
  - Late receipt, CBE-enrichment and SMS-extraction results need their leased row, which no longer exists, so they are refused and recreate nothing.
- **External Telegram state is not changed:** earlier test members stay in the group and created invite links stay valid. Runbook §9a lists the manual steps.

**Tests** (`live-reliability-034a`, 2 new, 10/10 in the file). The tests check that:
- a reviewer, production, a missing marker and a missing confirmation phrase are all refused and nothing is deleted;
- Telebirr, CBE and affiliate-commission activity is fully cleared;
- the phone, its link, prices, affiliates, marker, nonces and the owner session are kept, and the three guards exist afterwards;
- a reset during an in-flight CBE retrieval leaves nothing recreated;
- an old queued SMS is refused;
- the same Telegram account registers from the start at its affiliate price;
- fresh Telebirr and CBE payments are credited, matched, approved and invited without re-pairing or re-linking.

**Regression and dry run:**
- Full verify, first run: 1,346 passed, 2 failed. Both failures were timeouts under parallel load in unrelated files (`telegram-native`, `receipt-benchmark`); both files pass alone (38/38). Second run: **1,348 passed, 2 known skips, 0 failed** (exit 0).
- Worker dry run: passed (1,460 KiB).

**Deploy:** Worker only, with no migration and no processor or APK change. Fast-forward staging, dry run and deploy as in §3 of the runbook. The `TEST_RESET_ENABLED` flag and the database marker from §9 must already be set.

**Limits:**
- The cut-off uses the phone's SMS time, so a badly wrong phone clock could misclassify a message.
- DDL inside a D1 batch was proven locally on SQLite only. If D1 refused it, the batch fails as a whole and nothing is deleted.

## 15. Addendum MC-TEST-RESET-D1-COMPATIBILITY-034C

**Live incident:** on staging Worker `b4468601`, `POST /dashboard/api/testing/wipe/preview` returned `internal_error` with `D1_ERROR: too many terms in compound SELECT`. Nothing was deleted.

**Root cause:**
- `wipeCounts()` in `dashboard/testing.ts` built one query, `SELECT '<table>' t, count(*) n FROM <table> UNION ALL …`, with 25 terms (24 tables plus the per-customer settings).
- D1 allows at most 5 terms in a compound SELECT.
- The reset itself calls the same helper to record the deleted counts, so it would have failed the same way.
- The local tests passed because node:sqlite allows 500 terms.

**Fix:**
- Each count is now its own `SELECT count(*)` statement, sent together in one `DB.batch()`. The response shape is unchanged.
- No other compound query exceeds the limit: the only other one, in `reports/gmail.ts`, has 2 terms.

**The test database stand-in now behaves like D1 here** (`tests/helpers/d1.ts`):
- it refuses a compound SELECT of more than 5 terms with D1's error text, for every test in the suite;
- a batched SELECT returns its rows, as D1 does.
- Against the old code, the 034B test now fails with the exact live error.

**Checked on the real local D1 engine** (wrangler `--local`, a scratch database with all 18 migrations):
- 6 terms fail with "too many terms in compound SELECT"; 5 terms work.
- The trigger definitions in `sqlite_master` can be read.
- The full reset sequence (drop 3 guards, 24 deletes, delete the per-customer settings, recreate the 3 guards) runs: 31 statements, success.
- The guard definitions are identical afterwards. `PRAGMA foreign_keys` = 1.

**Tests:** `live-reliability-034a` now has 11 tests. The new ones check the 5-term refusal, that the preview returns 200 with exactly the expected 25 count keys, and that the reset completes, as described in §14.

**Migration:** none. **Deploy:** Worker only.

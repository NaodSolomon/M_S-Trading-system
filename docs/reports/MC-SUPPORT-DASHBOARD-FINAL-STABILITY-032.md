# MC-SUPPORT-DASHBOARD-FINAL-STABILITY-032 — report

Written for: the founder.

**Branch and commits**
- Branch: `fix/mc-support-dashboard-final-stability-032`, created from `c5f1210` (031, which descends from 030B `a54db59`).
- Code commit: `8f37fe7`. A second commit holds the ranking fix, the case-switch fix, the evidence tooling, the evidence and this report (see `git log -2`).

**Time:** 12:15:50 to about 13:20 EAT on 2026-12-17, about 65 minutes of the 120-minute timebox.

**Deployment:** Worker only. No migration, no new setting, no new dependency, and no change to the receipt processor, Android or Gmail.

## 1. Completion

| Task | Status | What was done | How it was verified |
|---|---|---|---|
| 032A keyed DOM updates | **COMPLETE** | Queue, Merchant SMS, customer list, status strip and the workspace evidence list update by key. Unchanged rows keep their DOM nodes; only changed cells are rewritten; new rows are inserted in place; reordered rows are moved, not rebuilt; gone rows are removed. Stale answers are dropped. A failed poll keeps the page and shows a quiet "Connection problem" line. A 401 or 403 wipes all merchant evidence. All text is still set with `textContent`; no `innerHTML`. **Defect found and fixed (it was already in 030B):** opening another case left the previous case's form on screen until the new one loaded, so anything typed in that moment went into the wrong form and was lost. The old form now goes at once, and a late answer for a case no longer open is ignored. | Browser tests track node identity through 5 unchanged refreshes (0 rows added or removed), an insert, an in-place update, a reorder, a removal, a failed poll, typing, scroll, a late search answer, a late case answer and expired text. The case-switch test fails on the old code. Local measurement: 1 node added and 1 removed per refresh on the 100-row SMS view, against 24 on 030B (§4). |
| 032B flaky benchmark | **COMPLETE** (root cause fixed; see the limit) | The paid-engine refusal test started 4 Node child processes one after another (about 210–313 ms each when the machine is idle). Under browser-test CPU load, the four together passed 5 s. They now run at the same time. The assertions and the 5 s timeout are unchanged. | 20 of 20 runs passed beside 2 concurrent browser-test runs (the test took 505–870 ms). Full verify passed 4 times in a row on this branch (§3). |
| 032C searchable SMS | **COMPLETE** | New `GET /dashboard/api/cbe/sms`: bounded and paginated (25 per page), with filters for SMS ID, FT reference, amount, date range, phone, account suffix and state (eligible, available, reserved, used, disputed, all). Ranking: reserved for this case, then usable SMS before SMS another case holds, then exact reference, then the fee, then closest in time to the customer's submission. (The first capture showed SMS held for other cases at the top: unreserved rows compared as NULL and sorted last. Fixed with `IS` comparisons.) The workspace has search, View text, official receipt link, Reserve and Release in one place, with no copying of IDs between tabs. CBE SMS without an FT reference say so; nothing is inferred. | Server test with 105 same-amount SMS: every one is reachable across pages with no duplicates; the newest comes first; an old one is found by date; the insufficient one by amount; a reserved one ranks first; an SMS another case holds drops out of the first page. Browser test: filters and the reserved selection survive refreshes and pagination. 3 reviewers race to take and reserve, then a double verify: exactly 1 allocation. |
| 032D compact workspace | **COMPLETE** | Three areas: customer evidence (marked untrusted), merchant evidence (scroll box limited to 26 rem), and verification with decisions. At 1200 px and wider the actions panel is sticky. Up to 900 px (phones and tablets) the queue shows as cards. From 1280 px the queue table fits without side-scroll: cells wrap and padding is tighter. Both themes. | Browser test at 360, 390, 430 and 820 px: cards, no page side-scroll, and Take and Verify reachable. At 1280 and 1440 px the queue table fits its box. At 1440 × 900, Verify stays on screen after scrolling to the bottom. Screenshots A01 and A04 on desktop and phone. |
| 032E inline feedback | **COMPLETE** | Every action answers beside its buttons. Known codes become sentences; raw codes are not shown to reviewers (they remain in the audit log). One action at a time ("Working…", `aria-busy`), no automatic retry, and success only after the server answers 200. | Browser test: a double-click on Verify sends 1 request; an insufficient amount gives the sentence, not the code, with no allocation. Screenshots A07 and A11. |
| 032F disabled controls | **COMPLETE** | Disabled buttons have a dashed muted outline and a not-allowed cursor in Classic and Midnight. Verify states why it is unavailable. A button is enabled only when the server would accept its action now. | Browser test checks the computed style in both themes. A10, A14, A15 and A16 show each reason. Two 030 assertions changed (§6). |
| 032G bilingual rejections | **COMPLETE** (Amharic not reviewed by a native speaker) | New EN and AM messages for wrong receiving account (P-032-01) and failed, reversed or invalid (P-032-02), sent only when the reviewer recorded that reason. Codes, state changes, retry rules and buttons are unchanged. "Payment not found" already states the 24-hour rule and "do not pay again". | A test covers all 6 codes in EN and AM through the real bot and outbox: each sends its own message and keeps its buttons. Transcripts are in `05-transcripts`. **The Amharic was checked only by template review, not by a fluent speaker.** |
| 032H delivery status | **COMPLETE** | New `GET /dashboard/api/cbe/claims/:id/delivery`, read from the outbox. After a decision the workspace shows the claim status and each message as queued, accepted by Telegram ("does not prove the customer has read it"), delivery failed, outcome unknown (not re-sent automatically), or Telegram pause. Read-only, so it can never send anything. | Browser test: queued plus Telegram pause, then accepted after the pause clears; 3 more refreshes still give 1 invitation. The demo data holds real failed (5 attempts) and outcome-unknown invitations produced by the outbox. |
| 032I concurrency, priority, sessions | **COMPLETE** | Roles are unchanged: only owner and reviewer can see merchant SMS and search. Priority and the indefinite wait are unchanged (5 and 15 minutes, oldest first). An expired session (401) or a removed role wipes the strip, queue, workspace and open SMS; a sign-in link appears and nothing is resubmitted. Nothing is stored in `localStorage` or `sessionStorage` except the theme name. | Server test with 3 reviewers and the owner: one take wins; others cannot reserve, verify or decide; owner reassign works; the stale holder's verify is refused; a double verify gives 1 allocation; removing a role refuses access at once. Browser test: a deleted session and a removed role wipe the page. |
| 032J verification and evidence | **COMPLETE** (Firefox untested) | Full verify, Worker dry run, 32 screenshots (25 desktop, 7 phone), recording, EN and AM transcripts, PDF walkthrough, local measurements, and the 032 demo (`npm run demo:032`). | §3. All 9 browser tests in `support-desk-032` pass in **Chromium** and in **WebKit 27.2**: the installed Windows build, which is close to Safari but is not an iPhone. **Firefox is untested**: the installed build (1572) does not work with this playwright-core (1.66), and downloading a new one was out of scope. |

## 2. Findings, before and after

- **D1, newest SMS not offered.**
  - Before: the workspace listed the 20 oldest same-amount SMS, so a customer's new SMS was never offered once 20 older ones were waiting.
  - After: SMS closest to the customer's submission come first, then all the rest, 25 per page.
  - An SMS reserved for this case is always first; SMS held for other cases come after all usable ones.
  - Amount and time only order the list. `verifyManual` still decides, unchanged.
- **D2, feedback out of view.** Results now appear beside the buttons that were pressed. The top-of-page message is used only for page-level problems such as connection or sign-out.
- **D3, raw codes.** 32 server codes map to sentences, for example: insufficient_amount → "The credited amount is less than the required enrollment fee." Unknown codes fall back to a generic sentence.
- **D4, disabled looked enabled.** Disabled buttons now look disabled, and Verify gives the first blocking reason.
- **D5/D6, layout.**
  - The SMS list sits in a bounded scroll box (25 per page), so the decisions are no longer 20 SMS further down.
  - Queue cells wrap, so the table fits at 1280 and 1440 px. The first 032 capture showed the Review button cut off by about 40 px.
  - Up to 900 px the queue shows as cards. The first capture also showed a squeezed caption on phones; it is now full width.
- **D7, generic rejection text.** It now names the cause, but only when that reason was recorded.
- **What 030/030B left behind.** Each refresh rebuilt the list and then put the scroll and open SMS back afterwards. Now unchanged rows are never rebuilt, and that restoring code only covers the rows that do change.
- **Observed and kept as it was:**
  - Take stays pressable while another reviewer holds the case; the server refuses it with "Another reviewer currently holds this case". The 030 test expects this.
  - A 30-day-old SMS whose text has expired still appears as "Available" in the search with "Text expired…". Verifying with it is refused (`evidence_text_expired`), as before.
  - **A small gap, not fixed.** If a reviewer types an SMS ID by hand, the live line names its state ("used") only when that SMS is among the newest 100 or in the current search results. Otherwise the line stays neutral. Verify still gives "This transaction has already been used" from the claim's own evidence check, and the server refuses (screenshot A09: 409 `competing_claim`). Reserving from the search list, the normal way, always shows the state.

## 3. Tests and repeated runs

| Run | Result |
|---|---|
| Baseline (031) | 1,303 passed · 2 skipped · 0 failed |
| Full `npm run verify` #1 (after the code commit) | **1,311 passed · 2 skipped · 0 failed**; Worker dry run passed |
| Full `npm run verify` #2 and #3 | **1,312 passed · 2 skipped · 0 failed** each; Worker dry run passed |
| Full `npm run verify` #4, on the final code (after the ranking fix) | **1,312 passed · 2 skipped · 0 failed**; Worker dry run passed (1,426.51 KiB, gzip 315.15 KiB) |
| Benchmark under contention | **20/20 passed**; the refusal test took 505–870 ms (limit 5,000 ms) |
| New `tests/e2e/support-desk-032.test.ts` | 9 tests: 3 server-level and 6 in the browser; all pass in Chromium and WebKit |
| 030, 030B, 032 and support browser suites run together | 1 failure in 9 combined runs before the case-switch fix (below); 6/6 runs passed after it |

**The intermittent 030 failure seen during this work.** Once in 9 combined runs, the 030 test failed: "expected 'Not taken yet…' to contain 'used (read-only)'". It was not CPU load. The test clicks Review on a second case and types into `#ws-sms` straight away. The wait found the **previous** case's form, which was still on screen, so the typing went there and was replaced when the new case loaded. That is the case-switch defect fixed in 032A; a new test reproduces it and fails on the old code.

The 2 skips are the known opt-in ones. No test was removed or skipped.

## 4. Local performance (measured on this PC, fictional data; not Cloudflare)

Dataset: 70 enrollments, 199 CBE SMS (170 of them 3,000 ETB), 35 open manual cases, 3 reviewers and the owner. Numbers are from the final capture run.

| Page, Merchant SMS view, 100 rows, about 10 unchanged refreshes | 030B (`a54db59`) | 032 |
|---|---|---|
| DOM nodes added per refresh | 24 | 1 |
| DOM nodes removed per refresh | 24 | 1 |
| Script time per refresh | 1.64 ms | 1.55 ms |
| Layout time per refresh | 0.85 ms | 0.17 ms |
| Style recalculation per refresh | 0.37 ms | 0.03 ms |
| Layouts per refresh | 4 | 1 |

The 030B figure is low only because most of its polls were 304 answers: it rebuilt everything only when data changed. The 1 node left on 032 is the "Live · refreshed hh:mm:ss" pill text.

Server timings: in-process Worker with in-memory SQLite. Reads are p50 / p95 over 20 requests; actions were timed once.

| Request | Size | p50 | p95 |
|---|---|---|---|
| Refresh, full answer | 59.2 KB | 2.6 ms | 3.2 ms |
| Refresh, unchanged (304) | 0 | 2.4 ms | 2.9 ms |
| Workspace search (default ranking, by amount, page 5) | about 10 KB | 0.8 ms | 1.0–1.2 ms |
| Claim detail | 10.9 KB | 1.0 ms | 1.2 ms |
| Take case / reserve SMS / release SMS / release case | – | 0.4–0.7 ms each | – |
| Verify (allocation, entitlement, invitation queued) | – | 1.4 ms | – |
| 3 reviewer sessions polling at the same moment | – | 6.7 ms for all three | – |

- These are local in-process numbers. **D1 on Cloudflare will be slower**; use them only to compare one route with another.
- The refresh is unchanged in size: about 59 KB full, 0 bytes on a 304.
- Search returns at most 26 rows without SMS text, about 10 KB.
- Raw SMS text is fetched only when a reviewer presses View text.

## 5. Evidence

Folder: `docs/evidence/mc-support-dashboard-final-stability-032/`

| Subfolder | Contents |
|---|---|
| `01-before-after` | 031 compared with 032 screenshots |
| `02-dashboard-desktop` | A01–A20 at 1440 × 900 |
| `03-dashboard-mobile` | at 390 × 844 |
| `04-live-interaction-recording` | WebM recording plus observations |
| `05-transcripts` | EN and AM, labelled *mocked local transcript*, not Telegram screenshots |
| `06-performance` | measurements |
| `07-review-documents` | index, coverage matrix, PDF walkthrough |

The ZIP is `docs/evidence/MS-Trading-Support-Dashboard-Final-032.zip`. It is not committed: it only repeats the committed folder and the runbook.

- Regenerate: `npm run evidence:032` (about 3 minutes).
- Explore: `npm run demo:032`, then open http://localhost:8032.

## 6. What was preserved, and the changed assertions

**Unchanged** (`git diff a54db59` touches none of this code):
- allocation, verification and duplicate rules, and `verifyManual`;
- price, commission and affiliate code;
- the Telebirr and CBE automatic paths, Mistral and the PDF gate;
- the Telegram outbox ordering, timeout and rate-limit code;
- Gmail;
- SMS retention and the device endpoints;
- Android, migrations and settings.

The prices in the demo database are unchanged: 3,150 ETB for M_S Trading, and 3,000 ETB for Kmoney and Bertemios.

**Two assertions changed in `tests/e2e/support-desk-refresh-030.test.ts`.** Both follow 032F's "restore only the actions that are genuinely permitted"; the server already refused both actions.
1. After another reviewer releases the case, the test used to expect Verify enabled. It now expects Take enabled, Verify disabled, and the reason "Take this case before verifying". The server requires the lease (`lease_required`).
2. Before Take, it used to expect the first decision button enabled. It now expects it disabled, with Take enabled. The server refuses decisions without the lease.

## 7. Remaining risks

- **Staging is not proven.** Everything here ran locally against mocked Telegram, Mistral and CBE with fictional data. Section 3 of the runbook covers the staging check with two reviewers.
- **Amharic.** P-032-01 and P-032-02 need native-speaker approval.
- **Browsers.** The new browser tests passed in headless Chromium and in the Windows WebKit build. Firefox, real Safari and phone browsers were not tested.
- **Session length.** The 8-hour session is fixed and not renewed (unchanged), so a reviewer signed in at the start of a shift is signed out mid-shift and must open a new link from the bot.
- **Merchant SMS tab.** It still shows the newest 100 SMS (unchanged). Older SMS are reached through the workspace search.

## 8. Deployment, demo, checklist, support guide

All in `docs/runbooks/support-dashboard-final-stability-032.md`:
- §2: deploy, with backups, a dry run and the settings check;
- §3: staging smoke test;
- §4: customer support operating guide;
- §5: rollback;
- §6: founder acceptance checklist.

Local demo: `npm run demo:032`.

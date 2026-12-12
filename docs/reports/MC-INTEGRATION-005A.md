# MC-INTEGRATION-005A: final owner feedback, attribution corrections, Telegram-first enrollment, optional website, scheduled reporting

Date: 2026-12-12. Branch `work/mc-integration-005a` (local only). **Classification: LOCAL SYNTHETIC MVP.** Live Telegram, genuine payments, physical-device acceptance and real email delivery remain deferred. Nothing was pushed, merged or deployed; no real Telegram message or email was sent; no money moved.

## 1. Executive summary

- **Attribution follows the final rules.** Influencer 1 is attributed only by a validated affiliate link (3,000 ETB). The bot question has exactly two buttons: the Influencer 2 name (3,000 ETB) and M_S Trading (3,300 ETB). Retired answers are refused at four layers (callback, website contract, admin correction, database trigger). Unanswered users stay pending and are never counted as M_S Trading. Historical answers are kept and reported separately as legacy.
- **Telegram-first enrollment.** A customer can register, submit a payment reference, see their status and receive their invite entirely in the bot. The bot and the optional website share one enrollment and claim service. Receipt files sent to the bot are politely refused and never downloaded; the customer types the reference.
- **Dashboard and email corrected.** The dashboard shows the three active sources, a "Not yet attributed" note and a separate legacy table. The independent check matches **267/267** values. The Influencer 1 email now contains affiliate-link performance only; its approved design is unchanged.
- **Scheduled reporting (MC-REPORT-001).** Three causes were found: the owner's 8787 was started without `--test-scheduled`, so no report was ever generated, and the 6-hour check counted historical rows. All are fixed in code. A copy of the owner's database reproduces the failure (26/28) and passes 28/28 with the new `npm run dev`. **The owner's running 8787 has not been re-tested**, so MC-REPORT-001 stays open until it is restarted and the smoke test re-run.
- **Optional website.** New two-column layout, clear progress and fee presentation. The missing continue button (MC-UI-002) is fixed. A local-only demo mode lets the owner click through all stages; 20 stages are captured on desktop and phone.
- **Tests:** `npm run verify` passes (secrets scan, lint, typecheck, **173/173** tests, build). Smoke: 28/28 on a fresh database and 28/28 twice on an upgraded copy.

## 2. Commits

| | |
|---|---|
| Starting commit | `39358a5` (work/mc-integration-004) |
| Final commit | see `git log -1` on `work/mc-integration-005a` (this report is in the last commit) |

| Commit | Content |
|---|---|
| `2d868c4` | feat: final attribution rules and Telegram-first enrollment (WO-052..057) |
| `e3fe035` | fix: scheduled reporting smoke failures on the normal Worker (WO-061, MC-REPORT-001) |
| `f6b6683` | test: demo dataset and independent analytics check for the final attribution rules (WO-054) |
| `78bc76b` | feat: optional website layout, first-screen CTA and local demo mode (WO-058..060, MC-UI-002) |
| last | docs: MC-INTEGRATION-005A report, architecture, runbooks, registers, evidence (WO-062/063) |

## 3. Work order register

| WO | Title | Status | Notes |
|---|---|---|---|
| WO-052 | Final marketing attribution correction | COMPLETE | Additive migration 0003; no record reclassified or deleted |
| WO-053 | Final discount and pricing rules | COMPLETE | All listed cases tested (§9) |
| WO-054 | Client analytics correction | COMPLETE | 267/267 independent values |
| WO-055 | Daily influencer email correction | COMPLETE | Content-only change; design comparison in evidence |
| WO-056 | Telegram-first customer enrollment | COMPLETE (mock) | Live behaviour unverified (L1–L32 not run); BotFather menu not changed |
| WO-057 | Telegram receipt-processing architecture | COMPLETE (decision + mock) | Native attachment OCR deliberately **not** implemented; manual reference entry; options documented (MC-TG-003) |
| WO-058 | Optional website design | COMPLETE (local) | Real phones not tested |
| WO-059 | Missing website CTA | COMPLETE (local) | Root cause §11 |
| WO-060 | Website demo mode | COMPLETE (local) | All 15 requested stages plus 5 more captured |
| WO-061 | MC-REPORT-001 scheduled reporting | PARTIALLY COMPLETE | Fixed and verified on a copy of the owner's database; the owner's running 8787 must be restarted and re-tested (not authorized for me) |
| WO-062 | Integrated regression testing | COMPLETE | Kotlin tests and APK builds not rerun: no Android source changed (instructed to avoid unnecessary Android builds) |
| WO-063 | Owner acceptance and live-test preparation | COMPLETE | Live scenarios prepared, none executed |

## 4. Final marketing attribution model

| Source | Established by | Fee | In Influencer 1 email | Commission evidence |
|---|---|---|---|---|
| Influencer 1 | Validated affiliate link only | 3,000 ETB | Yes (only this) | Yes |
| Influencer 2 | Bot question (self-reported) | 3,000 ETB | Never; no email for Influencer 2 | No |
| M_S Trading | Bot question (self-reported) | 3,300 ETB | Never | — |
| Pending (internal) | Question not answered | none until answered | Never | — |
| Legacy (internal) | Recorded before 005A | as originally quoted | Never | — |

**Final question:** "How did you hear about our Trading Masterclass?" → `[<INFLUENCER_2_NAME>]` `[M_S Trading]`. Callback payload `src:<12-char nonce>:(i2|ad)`.

Legacy treatment: participants who answered Influencer 1 (without a link), friend or other under the earlier rules keep their stored values. They are reported as `legacy_influencer1_self`, `legacy_organic` and `legacy_other`, never as M_S Trading or link traffic. A `legacy_influencer1_self` participant who registers later keeps the 3,000 ETB they were quoted (D22, **provisional**, needs your confirmation). Details: `docs/architecture/marketing-attribution.md`.

## 5. Database migrations

Migration `0003_active_sources_bot_claims.sql`, additive only:
- triggers `participants_active_source_insert` and `participants_active_source_update`, which block any new or changed row with an inactive source or an Influencer 1 row without link evidence;
- table `bot_conversations` for the 30-minute claim conversation (no raw text, no receipt).

Applied to real local databases after backups. Row counts were identical before and after:

| Database | participants | enrollments | claims | credits | allocations | outbox | reports | audit |
|---|---|---|---|---|---|---|---|---|
| owner's `apps/worker/.wrangler/state` (8787) | 20 | 20 | 19 | 55 | 12 | 40 | 0 | 122 |
| owner's old `.wrangler/state-demo` (8789) | 127 | 83 | 76 | 56 | 54 | 0 | 7 | 13 |

Fresh installation: `state-demo2` and two scratch databases migrated 0001→0003 cleanly. Backups of the owner's databases before 0003 are in the session scratchpad (`C:\Users\naods\AppData\Local\Temp\claude\s\996559531599\scratchpad\backup-pre-0003-state-195252`, `...\backup-pre-0003-state-demo-195306`). The system may clear that folder; copy them somewhere permanent if you want to keep them.

## 6. Telegram-first customer journey

`/start [ref_CODE]` → two-button question (skipped with a valid link) → `/register` (enrollment at the server's price) → pay outside Telegram → `/pay` → CBE/telebirr → reference → last 4 payer digits → "received and being verified" → admin approval after checking merchant evidence → personal invite → join request → admitted. `/status`, `/access`, `/cancel`, `/support` and `/help` work at every stage. A repeated `/start` resumes the current state. Transcripts: `docs/evidence/mc-integration-005a/telegram-transcripts.md`. Final command list (MC-TG-002): `/start /masterclass /register /pay /status /access /cancel /support /help`. The BotFather menu is unchanged.

## 7. Native Telegram receipt-processing limitations (WO-057)

The website's OCR, PDF and QR reading runs in the customer's browser. The bot has no browser, so it would have to download the file. Cloudflare Worker CPU and memory limits make Tesseract/pdf.js on the server unreliable, and downloading receipts would bring names and account fragments onto our infrastructure (consent, retention and privacy-notice changes needed). Sending them to third-party OCR is not allowed. **MVP decision:** the bot refuses files politely, never calls `getFile`, and asks for the typed reference. A file sent to the bot is still stored by Telegram like any chat message; we never claim otherwise. Options if wanted later: a Telegram Mini App reusing the browser reader, separate OCR compute with in-memory processing, or QR-only reading. Recognition never authorizes a payment in any option.

## 8. Website design improvements (WO-058)

- **Layout:** two columns at 960 px and wider: course and fee information on the left, a sticky Enroll card on the right. On phones the Enroll card comes right after the fees, so the main action is visible early.
- **Information:** fee tiles (regular 3,300 / partner discount 3,000), a four-step "How enrollment works" list, a 1–4 progress bar in the card, state panels (loading, closed, sign-in, question, payment form, status with pills), clear validation with `aria-invalid`, and the privacy note placed below.
- **Content:** nothing invented. The course text comes only from `COURSE_DESCRIPTION`; unset shows "Course details are shared by M_S Trading."
- **Unchanged:** browser-local receipt recognition still works on the new page. Before and after screenshots: `website/*-00-before-initial.png` vs `*-01-initial.png`.

A layout bug found during the captures was fixed before commit: button styles overrode the `hidden` attribute, so bot links showed when no bot was configured.

## 9. Pricing tests (WO-053)

| Case | Result | Where |
|---|---|---|
| Valid affiliate link → 300000, no question | PASS | `attribution.test.ts`, transcripts, website stage 13 |
| Invalid / disabled / other-campaign code → no discount, two-button question | PASS | `attribution.test.ts`, transcripts, website stage 17 |
| Repeated affiliate entry → unchanged | PASS | `attribution.test.ts` |
| Direct entry → question; Influencer 2 → 300000; M_S Trading → 330000 | PASS | `attribution.test.ts`, `telegram-first.test.ts`, smoke |
| Missing answer → pending, cannot register | PASS | `attribution.test.ts`, transcripts |
| Removed category / manipulated callback (`i1`, `or`, `ot`, wrong shape) → refused | PASS | `attribution.test.ts`, transcripts |
| Replayed callback / other user's button → no change | PASS | same |
| Price manipulation (client amount, `priceMinor`) → ignored or refused | PASS | `attribution.test.ts`, website stage 7 |
| Attribution overwrite (later link, later answer, re-sign-in with a different answer) → first touch kept, price unchanged | PASS | `attribution.test.ts`, `website-demo.test.ts` |

## 10. Scheduled reporting failure root causes (WO-061, MC-REPORT-001)

1. **"scheduled handler runs" failed.** The owner's 8787 was started with `wrangler dev --local --ip 127.0.0.1` without `--test-scheduled`; `GET /__scheduled` returned 404.
2. **"daily influencer report snapshots … (0 rows, 1 expected)" failed.** It followed from cause 1: the scheduler never ran on 8787, so no report existed for 11 Dec (the campaign opened 2026-12-10T21:00Z). Report generation itself works.
3. **"no 6-hour affiliate reports queued" failed.** A separate cause: the owner's database holds 4 historical outbox `report` rows, all `sent` on 2026-12-11 (18:50 and 22:24 UTC), before the 6-hour reports were retired. The old check counted every row, so it could never pass on an upgraded database.

Fixes:
- `npm run dev` now includes `--test-scheduled`.
- The smoke check now counts only pending rows or rows created during the run, verifies period alignment and influencer for each expected day, runs the cron twice, and prints a 404 hint.
- A new check confirms new snapshots are affiliate-link only.
- The outbox handler closes any leftover `report` row as `skipped` without sending; history rows are kept.
- No smoke assertion was removed.

Verification on a copy of the owner's database (port 8790): without the flag 26/28 (the same two scheduler failures); with it 28/28 twice. After the runs it held exactly one report row (Influencer 1, 2026-12-10T21:00Z → 2026-12-11T21:00Z) and the 4 history rows were still `sent`. Fresh database: 28/28.

## 11. Missing CTA root cause (WO-059, MC-UI-002)

The only continue step was Telegram's Login Widget. The page injects it only when `TELEGRAM_BOT_USERNAME` is set, and it is unset in `.dev.vars.example` and `.dev.vars`. The widget also cannot run on `http://127.0.0.1`, because Telegram requires the bot's registered https domain. So the first screen had nothing to press; there was no JavaScript error and no CSP block.

Fix: the first screen always offers a next step:
- in local demo mode, a synthetic demo sign-in;
- on https with a bot username, the real widget;
- otherwise, "Website sign-in is not available here" with the reason, a Telegram bot link (when configured) and Try again.

Tested for: unauthenticated visitor, demo, mock (no sign-in configured), valid sign-in, invalid (tampered) sign-in, replayed sign-in, enrollment closed, and an invalid referral link, on desktop and phone viewports. Expired sign-ins are covered by the existing `auth_date` test.

Demo gating: `WEBSITE_DEMO=true` **and** `ENVIRONMENT=local` **and** a loopback request host. Any other combination, a tunnel or a spoofed Host header gets 404. The synthetic login is signed with the bot token and goes through the real `/api/enroll` check. There is no production bypass.

## 12. Automated test counts

| | Count |
|---|---|
| Worker tests at start (MC-INTEGRATION-004) | 160 |
| Worker tests now | **173** in 15 files: new `telegram-first.test.ts` (5) and `website-demo.test.ts` (4), new attribution and domain tests, several updated for the new rules |
| Final `npm run verify` | PASS: secrets scan (263 files), lint, typecheck, 173/173, Worker build (1047 KiB / gzip 218 KiB) |
| Intermittent | One full verify run before the final one: 172/173, the bridge test timed out at 30 s under load; alone 3/3 in about 15 s. Separately, earlier in the batch, the "Vitest failed to find the runner" error appeared for 4 runs and then stopped. Root causes not established; MC-TEST-001 stays open |
| Skipped | none |
| Kotlin parser tests (14) and both APK builds | NOT RERUN in 005A (no Android source changed); last PASS 2026-12-12 in MC-INTEGRATION-004 |
| Android emulator regression (AND-01…15) | NOT RERUN in 005A (no Android or device-API change); previous results stand. The device API path is still covered by the smoke test (pairing + signed events on real workerd) |
| Live Telegram (L1–L32), physical phones, real email | NOT RUN (deferred) |

## 13. Smoke test results

| Target | Result |
|---|---|
| Fresh database (scratch, port 8791) | 28/28 PASS (`smoke-fresh-db.txt`) |
| Copy of the owner's database, started like 8787 (no `--test-scheduled`) | 26/28: scheduler failures reproduced |
| Same copy, new `npm run dev` flags | 28/28 PASS, twice |
| **Owner's running 8787** | **NOT RUN by me.** Your last run: 21/3. Re-run after the restart (§16) |

The smoke test has 28 checks: the original 24, plus 4 new ones (affiliate-link-only snapshots, the Telegram-first block, removed questionnaire answers refused, and the stricter 6-hour check).

## 14. Analytics verification

`npm run demo:data` against a freshly built `state-demo2` checks 267 values: 9 ranges and filters × 23 values, 5 per-category marketing rows × 7 values, a no-other-category check and mutual exclusivity (124 = 124). All 267 match an independent calculation the script makes from the records it generated (`analytics-check.json`). The 181-value check from 004 used the old rules and is superseded.

## 15. Approved designs preserved

- **Android receiver:** no Android source changed; package id, name, layout, insets, keyboard behaviour and launcher identity untouched. MC-BUG-002 is recorded as visually approved on the emulator (appearance only; physical devices pending).
- **Influencer email:** same HTML structure, Arial/Helvetica stack, spacing, colours and plain-text format; only the self-reported section was removed. Compare `docs/evidence/mc-integration-004/sample-daily-email-mobile.png` with `docs/evidence/mc-integration-005a/sample-daily-email-mobile.png`.
- **`.impeccable/config.json`:** still untracked and **not committed**. It suppresses one design-hook rule (`overused-font`) for the value `arial`, with a written reason. It is narrow by rule and value but **not by file**: it would also silence Arial findings on other pages. Recommendation: commit it only if you approve; otherwise delete `.impeccable/`. The folder also holds a tool cache (`hook.cache.json`) that should not be committed either way.

## 16. Owner startup commands (PowerShell, repository root)

| Purpose | Command |
|---|---|
| Normal Worker (restart yours: `Ctrl+C`, then) | `npm run dev` (port 8787, now with `--test-scheduled`) |
| Corrected smoke test on 8787 | `npm run smoke:local` (expect 28 checks) |
| Trigger the scheduler by hand | `Invoke-WebRequest "http://127.0.0.1:8787/__scheduled?cron=5+21+*+*+*"` |
| Demo Worker (stop your old 8789 first) | `npm run dev:demo` → http://127.0.0.1:8789 (uses `state-demo2`, already loaded) |
| Demo dataset check | `npm run demo:data` (267 values; run before the website demo) |
| Demo smoke | `npm run smoke:demo` (adds smoke data to the demo database) |
| Dashboard sign-in (demo) | `node scripts/dashboard-login.mjs --user 9000001 --persist .wrangler/state-demo2 --base http://127.0.0.1:8789`, open the link, press **Sign in** |
| Dashboard sign-in (8787) | `npm run dashboard:login -- --user <an ADMIN_TELEGRAM_IDS id>` |
| Influencer email preview | Dashboard → Influencer reports → Preview (after the scheduler has run once on that Worker) |
| Mock scheduled run + dedup check (demo) | run `Invoke-WebRequest "http://127.0.0.1:8789/__scheduled?cron=5+21+*+*+*"` twice; the second run adds no rows and no second delivery |
| Optional website demo | http://127.0.0.1:8789/ on the demo Worker; reviewer: `npm run demo:approve -- <claimId>` (add `reject` to reject). Full steps: `docs/runbooks/optional-website-demo.md` |
| Full verification | `npm run verify` |

## 17. Demonstration instructions

- Telegram flows (mock): `npx vitest run tests/e2e/telegram-first.test.ts` and read `telegram-transcripts.md`.
- Questionnaire and pricing: `npx vitest run tests/e2e/attribution.test.ts`.
- Dashboard: sign in as above → Marketing (three sources, pending note) → Financial → Influencer reports.
- Website: `docs/runbooks/optional-website-demo.md` (17-step walk-through).
- Live Telegram later: `docs/runbooks/telegram-local-testing.md` L1–L32.

## 18. Screenshot evidence

`docs/evidence/mc-integration-005a/` (index in its `README.md`):
- `website/` (40 screenshots);
- `dashboard-{desktop,mobile}-{overview,marketing,financial}.png`;
- `sample-daily-email-*.png`;
- `telegram-transcripts.md`, `analytics-check.json`, `smoke-*.txt`.

## 19. Remaining defects and open items

| ID | Item |
|---|---|
| MC-REPORT-001 | Open until the owner's 8787 is restarted with `npm run dev` and `npm run smoke:local` passes |
| MC-ENV-002 | Cause of the earlier 8787 shutdown not established; stale-token symptom likely gone after your restart but not re-probed |
| MC-TEST-001 | Two intermittent test symptoms, causes not established |
| MC-TG-002 | Code aligned; BotFather menu still to be set (L32) |
| MC-TG-003 | No receipt-file reading in the bot (accepted for MVP) |
| MC-PAY-001 | CBE opaque receipt token: manual linking only; exact resolution unverified |
| MC-ACCESS-001 | Removing already-admitted members: policy pending |
| MC-BRAND-001 | Watermarked logo: release blocker |
| Website | The telebirr screenshot's provider is not recognized (white-on-blue header); the customer picks it |

## 20. Deferred testing

Live Telegram L1–L32; the owner's 8787 smoke re-run; AND-16A (owner phone) and AND-16B (client Samsung M13, Monday 14 Dec); AND-17 (genuine matched payments); genuine receipt OCR accuracy; website and dashboard on real Android and iPhone browsers; real email delivery; Kotlin tests and APK builds (unchanged Android code).

## 21. Owner decisions and information needed (one list)

1. Restart 8787 with `npm run dev` and run `npm run smoke:local` (closes MC-REPORT-001 if 28/28).
2. Confirm D22: legacy "Influencer 1 (self-reported)" participants keep the 3,000 ETB they were quoted.
3. Decide D27: allow `PAYMENT_FLOW_ENABLED=true` on the isolated live-test Worker for the bot registration scenarios L23–L30 (synthetic references only).
4. Approve or delete `.impeccable/config.json` (repo-wide Arial suppression).
5. Second Telegram test participant ID.
6. Influencer 1 name and email address; Influencer 2 name (`INFLUENCER_2_NAME` is the button label).
7. Official masterclass name, course description, support contact, payment instructions text, brand colours.
8. Licensed, watermark-free logo.
9. Whether receipt-file reading in Telegram is wanted later (Mini App, OCR compute or QR-only), or typed references stay.
10. Policy for removing already-admitted members after a refund or revocation.
11. Payment architecture under Telegram's rules; payer verification and the named manual reviewer.
12. Genuine matched CBE and telebirr samples; confirmation of the telebirr incoming sender; direct-wallet or merchant workflow; receiving-account configuration.
13. Email provider and approved sender; dashboard viewer IDs; public URL; privacy and retention decisions; production release approval.

## 22. Release blockers (unchanged gates plus 005A items)

- Payment architecture under Telegram rules.
- Controlled live Telegram acceptance (L1–L32) and a second test participant.
- Physical devices: owner phone (AND-16A) and client Samsung M13 (AND-16B).
- Payment evidence: genuine matched CBE and telebirr payments (AND-17), the telebirr incoming sender, payer ownership verification, and CBE exact-reference resolution or an approved manual fallback.
- Genuine receipt OCR accuracy (website only).
- Real Android and iPhone browser checks (website and dashboard).
- Privacy and retention decisions.
- Licensed logo (MC-BRAND-001).
- Influencer 1 name and email, and the Influencer 2 name.
- Email: production provider, approved sender, and a real delivery test.
- Dashboard viewer authorization.
- Production configuration, client acceptance, and production release approval.

Passing local tests does not make this production-ready.

## 23. Git status and rollback

- Local branch `work/mc-integration-005a`. Not pushed, not merged, not deployed. The working tree after the final commit is clean apart from untracked `.impeccable/` and the git-ignored demo receipts.
- **Rollback of code:** `git checkout work/mc-integration-004` (or `git checkout 39358a5`).
- **Rollback of databases:**
  - Migration 0003 only adds two triggers and one table and changes no rows. The 004 code ignores the table; the triggers would refuse new retired answers.
  - For a full restore, stop the Worker and replace `apps/worker/.wrangler/state` (or `state-demo`) with the scratchpad backups listed in §5.
  - `state-demo2` was created in this batch and can be deleted.
- **Rollback of the Worker scripts:** the old `npm run dev` lacked `--test-scheduled`, and the old `dev:demo` used `state-demo`.

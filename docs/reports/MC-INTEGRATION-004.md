# MC-INTEGRATION-004: autonomous product completion (WO-027 … WO-051)

**Classification: LOCAL SYNTHETIC MVP.** Not production-ready.
- Live Telegram, real email delivery, genuine matched payments and physical-device acceptance were deferred by instruction.
- No live test was executed.
- Nothing was pushed, merged or deployed.
- No real Telegram message, email or payment was sent.

Branch `work/mc-integration-004`, from `ad61b41` (`work/mc-integration-003`, clean tree). Executed 2026-12-12 without owner interaction.

## 1. Executive summary

**Built and verified locally with synthetic data:**
- **Two-influencer marketing attribution.**
  - First touch, enforced by a database trigger.
  - Influencer 1's validated affiliate link (no question asked).
  - A direct-entry Telegram questionnaire with narrowly scoped single-use callbacks.
  - Server-side pricing: Influencer 1 (link or self-reported) and Influencer 2 pay 3,000 ETB; everyone else pays 3,300 ETB.
  - Audited admin corrections that never change an existing price.
- **Client analytics.**
  - An authenticated read-only dashboard served by the Worker: six pages, mobile and desktop, filters and an aggregate CSV.
  - Built from canonical records only; period activity and acquisition cohort are separate.
  - On real local D1, 181 dashboard values matched an independent calculation exactly.
- **Daily Influencer 1 email.**
  - Immutable daily snapshots at 00:05 EAT, with persistent delivery tracking.
  - Bounded retries, ambiguous-outcome protection and audited manual resend.
  - Mock transport only: recorded as SIMULATED, never "sent". Influencer 2 can't receive one (database CHECK constraint).
  - The 6-hourly external affiliate reports were removed.
- **Payment evidence work.**
  - Inactive development parsers for the supplied genuine CBE and telebirr incoming structures, with 25 synthetic fixtures.
  - A safe unresolved-reference path for CBE SMS that has no FT reference: placeholder, never auto-matched, admin link with reason.
  - Browser-side receipt OCR, PDF text and QR assistance that never uploads documents or approves anything.
  - CBE receipt-reference research.
- **Telegram configuration.** The live-test config was prepared and an owner typo fixed (MC-CFG-001). An offline configuration check was added. No API call was made.
- **Operations.** Physical-device and Samsung M13 runbooks, the Monday acceptance update, an isolated demo instance (`npm run dev:demo`) and local-only helpers for dashboard sign-in and receiver pairing.

**Not done (deferred or blocked):**
- Live Telegram scenarios (0/22).
- Physical phones (AND-16A/B).
- Genuine provider verification (AND-17; `private-evidence/` is empty).
- Real email.
- Restarting the owner's 8787 Worker (MC-ENV-002, not authorized). **Note:** the 8787 Worker stopped running between 17:33 and 17:49 EAT, cause unknown (see MC-ENV-002). It was not restarted; run `npm run dev` to start it. Its database is intact.

## 2. Git

| Item | Value |
|---|---|
| Start | `ad61b41` on `work/mc-integration-003` |
| Branch | `work/mc-integration-004` (local only) |
| Commits | `e77577c` Android development parsers (WO-030/031) · `16f056d` receipt OCR/PDF/QR + research (WO-032–035) · `ba8f064` attribution, questionnaire, analytics, dashboard, daily email (WO-027–031, 036–051) · `9afd110` demo instance, dataset check, evidence · `ba2d8aa` journey + permission-failure tests (WO-029/037) · final docs commit adding this report |
| Push / merge / deploy | none / none / none |

## 3. Work order status

| WO | Status | Notes |
|---|---|---|
| WO-027 Telegram configuration | PARTIALLY COMPLETE | Live config set (group, admin, allowlist), offline check added, isolation verified. Second participant pending. MC-ENV-002 investigated (a fresh instance passes 24/24) but not resolved: 8787 needs an owner restart |
| WO-028 Customer commands | COMPLETE (mock) | All nine commands handled; BotFather menu unchanged (recommended menu in MC-TG-002) |
| WO-029 Access management | COMPLETE (mock) | Existing tests plus a bot-permission failure test. Removing already-joined members stays manual (policy Q40, MC-ACCESS-001). Live scenarios deferred |
| WO-030 Telebirr parser | COMPLETE (inactive dev parser) | Sender 127 provisional; extra numeric field not interpreted; not wired into the app |
| WO-031 CBE parser | COMPLETE (inactive dev parser + server path) | No FT fabricated; opaque token hashed into a placeholder; manual link only |
| WO-032 CBE receipt research | COMPLETE | `docs/research/cbe-receipt-resolution.md`: facts vs hypotheses, secure resolver design, conclusion: keep manual review |
| WO-033 Screenshot OCR | PARTIALLY COMPLETE | Works on synthetic layouts; genuine-layout accuracy unverified (no files); real phones not tested |
| WO-034 PDF extraction | PARTIALLY COMPLETE | Text layer plus limited-page OCR fallback, limits enforced; encrypted PDFs and genuine telebirr image PDFs not tested |
| WO-035 QR recognition | PARTIALLY COMPLETE | jsQR decodes synthetic QR; real receipt QR payloads unknown (no genuine files) |
| WO-036 Physical device preparation | COMPLETE (preparation); tests DEFERRED | Two runbooks plus a pairing helper; no test marked passed |
| WO-037 Integrated journey | COMPLETE (synthetic) | Steps 1–19 in `tests/e2e/journey.test.ts` (discounted CBE plus regular telebirr) |
| WO-038 Security and privacy | COMPLETE (automated/local) | See §14 |
| WO-039 Client acceptance preparation | COMPLETE (procedure) | `monday-acceptance.md` updated; nothing executed |
| WO-040 Attribution schema | COMPLETE | Additive migration 0002; legacy labelling |
| WO-041 Questionnaire | COMPLETE (mock) | Flows A/B, callback security |
| WO-042 Pricing | COMPLETE | Server-side; immutable; corrections audited |
| WO-043 Lifecycle events | COMPLETE | From canonical records; idempotent |
| WO-044 Analytics API | COMPLETE | Ranges, filters, Addis days, definitions |
| WO-045 Dashboard | COMPLETE (local) | Six pages; real-phone browsers not tested |
| WO-046 Aggregation | COMPLETE | Mutually exclusive categories; Influencer 1 breakdown; aggregate CSV |
| WO-047 Daily email | COMPLETE (mock) | HTML plus text; no PII; link vs self-reported separate |
| WO-048 Scheduling | COMPLETE (mock) | `5 21 * * *`; 6-hour external reports removed |
| WO-049 Reliability | COMPLETE (mock) | Idempotency, bounded retries, ambiguous, resend, skips |
| WO-050 Dashboard authentication | COMPLETE (local) | Client viewer identity pending |
| WO-051 Integrated tests | COMPLETE (synthetic) | 57-item mapping in §10; Android item = emulator regression |

## 4. Changed files (`ad61b41..HEAD`)

- **Worker:**
  - New modules: `src/attribution/`, `src/analytics/`, `src/dashboard/{index,auth,page}.ts`, `src/reports/daily.ts`.
  - Changed: `core.ts`, `device/`, `payments/`, `enrollment/`, `telegram/{customer,webhook}.ts`, `admin/`, `jobs/scheduled.ts`, `reports/index.ts`, `index.ts`, `wrangler.jsonc`, `public/receipt.js`, `public/_headers`, `migrations/0002_attribution_analytics_reports.sql`, `.dev.vars.example`, `package.json`.
- **Packages:** `domain/src/attribution.ts` (new), `domain/src/index.ts`, `contracts/src/index.ts`.
- **Android:** `parser/SmsParser.kt`, `DevelopmentTemplates.kt` (new), tests and fixtures, README.
- **Scripts:** `vendor-receipts.mjs`, `demo-data.mjs`, `dashboard-login.mjs`, `local-pair-code.mjs` (new); `smoke-local.mjs`, `telegram-check.mjs` (changed).
- **Tests:**
  - New: `attribution`, `dashboard-reports`, `unresolved-credit`, `journey`, `analytics`, `receipt-extraction`, plus `helpers/device.ts` and receipt fixtures.
  - Updated: `schema`, `enrollment-access`, `telegram-bot`, `reports-admin`, `helpers/env.ts`.
- **Docs:** this report; research; 4 architecture docs; 6 runbooks; 3 registers; evidence.

## 5. Database migration (0002, additive)

- **participants:** `acquisition_source`, `attribution_method`, `attribution_affiliate_id`, `source_selected_at`, `registration_started_at`. Existing rows are labelled `legacy`. First-touch trigger.
- **New tables:**
  - `attribution_corrections` (append-only).
  - `bot_prompts`.
  - `dashboard_logins`, `dashboard_sessions`.
  - `influencer_reports` (unique per campaign + influencer + day; `CHECK influencer='influencer1'`; immutable snapshot).
- **Other columns:** `enrollments.pricing_basis` (immutable), `entitlements.revoked_at`, `incoming_credits.time_source`.
- **New trigger:** reference immutability on `incoming_credits` (only a placeholder may be replaced, once, while available).

Evidence (fresh install and upgrade of the owner's local database with identical row counts): `docs/evidence/mc-integration-004/README.md`.

## 6. Architecture decisions

D11–D20 and I14–I20 in `docs/decisions/REGISTER.md`. The key points:
- First touch is final.
- Self-reported acquisition is never commission evidence.
- Corrections never reprice an enrollment.
- Analytics come from canonical records in two views.
- Questionnaire callbacks are the only callbacks acted on.
- Receipt recognition runs in the browser.
- Mock deliveries are `simulated`, never `sent`.
- The demo runs on an isolated instance.

## 7. Features implemented

The details are in the architecture docs:
- `marketing-attribution.md`
- `analytics-metric-definitions.md`
- `daily-influencer-reporting.md`
- `receipt-recognition.md`

Operator guides are in `docs/runbooks/`.

## 8. Bugs discovered, resolved, remaining

**Resolved:**
- MC-CFG-001: live admin ID set to the group ID.
- MC-UI-001: dashboard chart text scaling.
- MC-SMOKE-001: smoke keep-alive reset.
- MC-DOC-001: `setWebhook` `allowed_updates` missing `callback_query`, which would break the questionnaire in a deployment.
- MC-TG-002: missing handlers (code side).
- MC-PAY-001: mitigated by the manual unresolved-reference path.
- Lint error in the receipt section, found and fixed during the batch.

**Remaining:**
- MC-ENV-002 (owner restart).
- MC-BRAND-001 (licensed logo).
- MC-TEST-001: bridge test timed out once under heavy load, passed on rerun.
- MC-ACCESS-001: member removal, policy.

Full list: `docs/registers/ISSUES.md`.

## 9. Automated test results

| Suite | Result |
|---|---|
| Secrets scan | OK (187 files) |
| Lint / typecheck | clean / clean |
| Vitest | **160/160 passed** (13 files) in the final run. The first full `npm run verify` run had 1 timeout in `telegram-bridge.test.ts` (MC-TEST-001); it passed alone (2/2) and in two full reruns. A later `npm run verify` run once failed to load every test file ("no tests"), error text not captured; it did not reproduce, and the final `npm run verify` passed end to end (exit 0). Both are recorded as MC-TEST-001 |
| Worker build (`wrangler deploy --dry-run`) | OK: 1028.33 KiB / gzip 212.75 KiB (943.55 KiB before receipt support; no OCR, PDF or QR library in the Worker bundle) |
| Smoke, fresh isolated Worker (real workerd + local D1) | **24/24** |
| Smoke against 8787 | not run (MC-ENV-002) |
| Kotlin `:parser:test` | **14/14** (SmsParser 5, RetryPolicy 1, DevelopmentTemplates 8) |
| APKs | synthetic debug 2,547,471 B; production debug 2,547,659 B; both built |

**Test counts.**
- 100 at the start.
- 5 obsolete 6-hour report tests removed; 2 replacement tests added.
- 63 tests added in new or extended files: attribution 15, dashboard-reports 11, unresolved-credit 5, analytics 13, receipt-extraction 17, journey 1, enrollment-access +1.
- Result: 160. No test was skipped.

## 10. WO-051 coverage (57 items)

| # | Item | Test / evidence |
|---|---|---|
| 1–8 | Valid/invalid link; I1 self; I2; ads; organic; unknown; legacy | `attribution.test.ts` (Flow A/B, `it.each` per source, migration labelling); `telegram-bot.test.ts` |
| 9–10 | Repeated /start; one participant | `telegram-bot.test.ts` (/start), `attribution.test.ts` |
| 11–15 | Valid answer; manipulated, replayed, expired, foreign callback | `attribution.test.ts` "a replayed, manipulated, expired, foreign or group callback changes nothing" |
| 16–20 | Discounted, regular, price manipulation, immutable price, attribution preserved | `attribution.test.ts`, `enrollment-access.test.ts`, `schema.test.ts`, `journey.test.ts` |
| 21–22 | Authorized / unauthorized correction | `attribution.test.ts` |
| 23–27 | Duplicate claim, duplicate credit, unique allocation, rejection, reversal | `enrollment-access.test.ts`, `device-reconciliation.test.ts`, `journey.test.ts`, smoke |
| 28–31 | Invitation, duplicate invite, admission, revocation | `enrollment-access.test.ts`, `telegram-bot.test.ts`, `journey.test.ts` |
| 32–42 | Unique users, source aggregation, funnel, revenue, discount, provider, date filters, custom boundaries, Addis day boundaries, period vs cohort, division by zero | `analytics.test.ts`; `demo-data.mjs` (181 values incl. boundary users) |
| 43–45 | Dashboard auth, unauthorized access, CSV | `dashboard-reports.test.ts`; headless check (401 page/API/CSV) |
| 46–54 | Email content, campaign-to-date, scheduling, dedupe, failure/retry, missing recipient, no Influencer 2, no other-influencer data, no PII | `dashboard-reports.test.ts`, `journey.test.ts`; demo scheduler run twice |
| 55 | Android regressions | emulator rerun (§11) + Kotlin 14/14 |
| 56 | Worker regressions | full suite + smoke |
| 57 | Telegram security regressions | `telegram-bot.test.ts`, `attribution.test.ts`, bridge test |

## 11. Manual synthetic tests (emulator and local instances)

**Emulator** `emulator-5554` (`Adulis_Pixel_8a_API_37`), synthetic APK upgraded with `adb install -r` against 8787:
- The upgrade kept the install: `firstInstallTime` stayed 2026-12-11 21:14:14 and `lastUpdateTime` became 2026-12-12 17:22:38.
- RECEIVE_SMS stayed granted, and the device kept the ID `d_s2r5ykcsx2mj`.

Results:
- CBE `FTRG359822` recorded as 330000, account 1234, payer 9876, `timeSource=received`.
- Telebirr `TBRG359822` recorded as 300000.
- A duplicate reference gave one credit.
- `FAKETELEBR`, `251911000000` and `CBE` were dropped, and the device queue was empty.
- 3 synthetic credits were added to the owner's local database, which now holds 52.

The rerun AND items are listed in `ACCEPTANCE.md`; AND-07, -08 and -12…-15 were not rerun this time.

**Demo instance 8789** (isolated database, fake example config):
- Smoke test: 24/24.
- Demo dataset: 181/181 values matched.
- Scheduler run twice: 7 reports, one simulated delivery each.
- Pairing helper: pair 200.

## 12. Browser testing and receipt recognition

**Headless Edge (local, synthetic):**
- Dashboard: 6 desktop and 5 mobile pages, no console errors, no horizontal overflow at 390 px.
- Sign-in and reuse refusal both worked.

**Receipt page** (run during this batch, synthetic images):
- Reference and amount correct in 5/5 files.
- The clean CBE QR decoded.
- A fake PNG, a broken PDF and a 9 MB file were rejected.
- No CSP violations; all requests same-origin.
- Node OCR accuracy on synthetic layouts: 28/31 fields correct, 0 wrong values. The misses were provider ×2 (white-on-colour headers) and payer digits ×1 (low-resolution image).

**Not tested:**
- Genuine receipts: none available.
- Real Android Chrome or iPhone Safari.
- Encrypted PDFs.
- Slow networks.

## 13. Email generation

A sample is in `docs/evidence/mc-integration-004/sample-daily-email.html` and `sample-daily-email-mobile.png`. It was generated from the synthetic dataset for 2026-12-11. No email was sent; delivery is mock only.

## 14. Security findings

Summary table: `docs/evidence/mc-integration-004/README.md`. Points to note:
1. SMS sender IDs, receipts, PDFs and QR codes are **not** proof of payment. Approval still needs an independent credit plus a reviewer, or verified auto-match, which is off.
2. Dashboard access does not rely on URL secrecy. Every request is authorized, and codes are single-use and consumed by POST only.
3. The owner's live-test admin ID was a group ID (fixed); `telegram-check --config` now catches this.
4. P-256 device signing kept, because it is the Android Keystore design (MC-SEC-001).
5. Synthetic receipt images are not committed (MC-PRIV-001).

**Remaining privacy decisions (D06):** retention periods for claims, credits, audit log and report snapshots; consent text; deletion requests.

## 15. Known limitations

- The whole campaign is loaded into memory per analytics request. That is fine below about 50k rows; move aggregation into SQL beyond that.
- Dashboard charts are drawn for the width at load time; resizing redraws only when you switch tabs.
- Development parsers are unverified against genuine messages. Sender 127 is unconfirmed for incoming credits, and the meaning of telebirr's extra numeric field is unknown.
- CBE credits without FT can't be auto-matched at all.
- Physical-phone credit capture can't be tested until real templates or a test-only development build are approved (D20).

## 16. Missing configuration and owner decisions

Consolidated in the handoff (section E of the final message). Startup validation lists the missing names on admin `/health` and dashboard → Operations (for example `SUPPORT_CONTACT`, `PUBLIC_BASE_URL`, `COURSE_DESCRIPTION`, `INFLUENCER_1_NAME`, `INFLUENCER_2_NAME`, `DASHBOARD_VIEWER_IDS`).

## 17. Release blockers

D01 payment architecture under Telegram rules · genuine matched CBE and telebirr evidence (AND-17) · CBE reference resolution or approved manual fallback (manual path built, needs approval) · payer ownership verification and a named reviewer (D05) · client physical-device acceptance (AND-16B) · privacy and retention (D06) · Telegram chat ownership and admin authorization (D07) · controlled live Telegram acceptance (L1–L22) · licensed logo (MC-BRAND-001) · email recipient approval, production sender verification and delivery testing (D16) · dashboard viewer configuration (D17) · real Android and iPhone browser checks · client acceptance · production release authorization (D10).

## 18. Startup instructions (PowerShell, repository root)

```powershell
# Your normal mock Worker (port 8787). Restart it once to clear MC-ENV-002.
npm run dev

# Isolated demo instance (port 8789, its own database, fake config)
npm run db:migrate:demo; npm run db:seed:demo      # first time only
npm run dev:demo                                   # terminal 1
npm run demo:data                                  # terminal 2: synthetic campaign + 181-value check
node scripts/dashboard-login.mjs --user 9000001 --persist .wrangler/state-demo --base http://127.0.0.1:8789
Invoke-WebRequest "http://127.0.0.1:8789/__scheduled?cron=5+21+*+*+*"   # daily report generation + mock delivery
npm run smoke:demo                                 # smoke test; adds rows, so run it on a fresh demo database

# Customer enrollment page:   http://127.0.0.1:8787/  (or :8789 for the demo instance)
# Dashboard on 8787:          npm run dashboard:login -- --user <an ADMIN_TELEGRAM_IDS id>
# Receiver pairing (mock):    npm run pair:local
# Verification:               npm run verify;  cd apps/android-receiver; ./gradlew :parser:test :app:assembleSyntheticDebug :app:assembleProductionDebug
# Live-test config check:     node scripts/telegram-check.mjs --config
```

## 19. Rollback

- **Code:** `git checkout work/mc-integration-003` (`ad61b41`). Nothing was pushed or merged.
- **Database:** migration 0002 is additive. To return the owner's local database to its exact pre-0002 state, stop 8787 and replace `apps/worker/.wrangler/state` with the backup at `C:\Users\naods\AppData\Local\Temp\claude\s\996559531599\scratchpad\db-backup-pre-0002\state`. The scratchpad can be cleared by the system, so copy it somewhere durable if you want to keep it. The newer synthetic credits since then would be lost.
- **Demo data:** delete `apps/worker/.wrangler/state-demo`. It never affects 8787.
- **Live-test config:** the previous `.dev.vars.live` is in the scratchpad (`dev.vars.live.bak`).
- **Emulator:** reinstall the previous APK with `adb install -r`, which keeps pairing and keys.

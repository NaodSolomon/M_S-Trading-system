# MC-OVERNIGHT-001 run ledger

- Authorization: MC-OVERNIGHT-001 (owner), batches N1–N5, local only.
- Branch: `work/mc-overnight-001` (from `work/wo-00-decisions`)
- Baseline SHA: `0a1eac0` (planning baseline). `a5c9ac2` tracks the two owner-provided docs unchanged.
- Start: 2026-12-10 20:28 UTC (23:28 Addis Ababa)
- Status: IN PROGRESS

## Documents read
README.md, SETUP.md, MASTER-PROMPT.md, PLAYBOOK.md, WO-00…WO-14, decisions/REGISTER.md, requirements/scope.md, requirements/client-questionnaire.md, reports/TEMPLATE.md.
`LAUNCH-FIRST-ADDENDUM.md` and `OVERNIGHT-EXECUTION.md` are not at those names; the content exists as
`docs/work-orders/06_Launch_First_Execution_Addendum.md` and `docs/work-orders/07_Overnight_Execution_Prompt.md`
(untracked at start; committed unchanged in `a5c9ac2`). No previous WO reports existed.

## Environment (actual)
| Tool | Status |
|---|---|
| Node / npm | v22.19.0 / 11.11.1 |
| JDK | Temurin 17.0.20.1 |
| Gradle / kotlinc | not installed |
| Android SDK | **BLOCKED** — `ANDROID_HOME=G:\Android\SDK` but drive G: is not mounted (`Test-Path G:\` = False). Not installed by the agent (would require accepting the Android SDK licence on the owner's behalf). |
| adb / physical device | none available to the agent |

## Planned batches
N1 foundation/schema/feasibility · N2 manual enrollment→access slice · N3 Android receiver + device sync + matching · N4 affiliate reports + admin + receipt intake · N5 verification + handoff.

## Batch log
(updated after each batch)

### N1 — Foundation, schema, feasibility harness — DONE (local)
Changed: `package.json`, `package-lock.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.nvmrc`, `.env.example`, `.github/workflows/ci.yml`, `scripts/check-secrets.mjs`, `apps/worker/{package.json,wrangler.jsonc,.dev.vars.example,migrations/0001_init.sql,seed/local.sql,src/core.ts,src/telegram/client.ts,src/index.ts}`, `packages/{domain,contracts}`, `tests/{helpers,unit,integration,fixtures}`, `docs/decisions/REGISTER.md`, `docs/evidence/device-feasibility-checklist.md`.
Pinned: hono 5.0.1, zod 4.6.6, wrangler 4.173.1, typescript 6.0.3, vitest 5.1.2, eslint 10.16.0.

| Check | Command | Result |
|---|---|---|
| Unit + schema tests | `npx vitest run` | PASS: 2 files, 34 tests |
| Typecheck | `npm run typecheck` | PASS (exit 0) |
| Lint | `npm run lint` | PASS (exit 0) |
| Real local D1 migration | `npm run db:migrate:local` | PASS: 33 commands; 7 triggers present |
| Local seed | `npm run db:seed:local` | PASS: campaign mc1 330000/300000 |
| Worker bundle | `npm run build` (wrangler `--dry-run`) | PASS |
| Android APK | — | BLOCKED: no Android SDK (G: missing), no Gradle |
| Physical device / paired evidence | — | NOT RUN: checklist written; provider status BLOCKED |

Acceptance: schema invariants (unique enrollment, immutable price/attribution, single allocation with exact-match trigger guard, provider-reference uniqueness, append-only audit, lossless Telegram IDs, no raw SMS/image columns) PASS (synthetic). Production provider status BLOCKED.

### N2 — Local enrollment→access vertical slice — DONE (synthetic, mock Telegram)
Changed: `apps/worker/src/{enrollment/index.ts,enrollment/page.ts,payments/index.ts,access/index.ts,admin/index.ts,telegram/webhook.ts,jobs/outbox.ts,jobs/scheduled.ts,index.ts}`, `migrations/0001_init.sql` (+`refunded_at`; never applied outside disposable local state), `tests/helpers/env.ts`, `tests/e2e/enrollment-access.test.ts`.

| Check | Command | Result |
|---|---|---|
| All tests | `npx vitest run` | PASS: 3 files, 49 tests |
| Typecheck / lint | `npm run typecheck`, `npm run lint` | PASS |

Acceptance (all synthetic, mock Telegram transport, no real chat or payment):
- Direct 330000 / referral 300000, first-touch frozen, direct user cannot switch to referral later: PASS
- Unknown code, tampered/replayed/expired Telegram login, forged cookie: PASS
- Wrong amount, malformed reference, second open claim, resubmission after rejection: PASS
- Stolen receipt (two registrants, one reference) → both to review; concurrent approvals → exactly 1 allocation/entitlement/invite job: PASS
- Exact-amount guard: referral claim cannot take a 3300 credit: PASS
- Manual review requires reason; actor audited; non-admin and empty allowlist denied; `admin_denied` audited: PASS
- Join link: `creates_join_request=true`, no `member_limit`; forwarded link declined; owner admitted; link revoked; reuse, expiry, refund, wrong chat declined; ambiguous approve retried safely; `USER_ALREADY_PARTICIPANT` treated as admitted; `/link` reissue owner-only: PASS
- Pause/resume, payment-flow flag off → 503, webhook secret + update_id dedupe: PASS
- Real Telegram test chat: NOT RUN (no authorized bot/chat; `TELEGRAM_MODE=disabled` by default)

### N3 — Android receiver, device sync, automated reconciliation — DONE (synthetic); APK BLOCKED
Changed: `apps/worker/src/device/index.ts`, `apps/worker/src/admin/index.ts` (+`/paircode`, `/devices`, `/revoke_device`), `apps/worker/src/index.ts`, `tests/e2e/device-reconciliation.test.ts`, `apps/android-receiver/**` (Gradle wrapper 8.14.3 with pinned SHA-256, `parser` JVM module, `app` module with production/synthetic flavors), `.gitignore`.

| Check | Command | Result |
|---|---|---|
| Worker tests | `npx vitest run` | PASS: 4 files, 72 tests |
| Typecheck / lint | `npm run typecheck`, `npm run lint` | PASS |
| Kotlin parser tests (JVM) | `GRADLE_USER_HOME=<scratch> gradle --configure-on-demand :parser:test` | PASS: 5 tests, 0 failures (synthetic fixtures `synthetic-sms-v1.txt`) |
| Gradle attempt 1 | same, default Gradle home | FAIL: `native-platform.dll` could not load (sandbox); fixed by attempt 2 with a scratch `GRADLE_USER_HOME` |
| APK build (`:app:assemble*`) | — | BLOCKED: no Android SDK. App sources not compiled; owner must build once the SDK is available. |
| Emulator / physical device | — | NOT RUN |

Acceptance (synthetic):
- Device auth: one-time expiring pairing code; ECDSA P-256 DER signatures; tampered body, wrong key, stale timestamp, replayed nonce, unknown and revoked device rejected; nonce stored only after a valid signature: PASS
- Strict schema (unknown keys such as `raw` rejected, debit type rejected, ≤50 events, 64 KB cap); event age independent of request freshness (6 h offline accepted, future/ancient rejected); synthetic refused when not allowed and always in production: PASS
- Idempotency: same eventId → `duplicate`; same provider reference from a new event → `duplicate`/`reference_already_recorded` + admin alert; late SMS after manual statement approval does not double-count: PASS
- Matching: receipt-first and SMS-first auto-approval only with exact provider/reference/amount/currency, allowlisted account, verified template, payer hint bound, window, env flag AND runtime switch. Disabled flag, wrong account, unbound payer, unverified template, stale credit, underpayment → review, never entitlement. Underpaid credit cannot be manually approved: PASS
- Reversal of allocated credit → credit reversed, admin alert, access unchanged (manual decision): PASS
- Health: `/devices` shows permission/queue/last contact; silence flagged as "unknown, not evidence of no payments"; no references shown: PASS
- Kotlin: synthetic CBE/Telebirr credits and reversal parsed; OTP, debit, unknown sender and personal SMS ignored; unknown template from allowlisted sender → `unparsed` without content; production allowlist parses nothing; stable event id across duplicate broadcasts; event JSON matches the Worker contract and carries no SMS text: PASS
- Android offline queue / restart / revoked permission on a device: NOT RUN (needs SDK + device)

### N4 — Affiliate reports, admin controls, receipt intake — DONE (synthetic, mock send)
Changed: `apps/worker/src/reports/index.ts`, `apps/worker/src/jobs/scheduled.ts`, `apps/worker/src/admin/index.ts` (+`/report`, `/retry`, `/export`), `packages/domain/src/index.ts` (amount-extraction fix), `tests/e2e/reports-admin.test.ts`, `tests/fixtures/synthetic/receipts.json`, `.gitattributes`.

| Check | Command | Result |
|---|---|---|
| All tests | `npx vitest run` | PASS: 5 files, 81 tests |
| Typecheck / lint / secrets | `npm run typecheck`, `npm run lint`, `npm run secrets:check` | PASS (104 files scanned) |

Defects found and fixed during N4:
- Receipt amount hint read the tail digits of a reference (`0CK7ABC123 ETB 3,000.00` → 123 ETB). Fixed (currency-first, boundary for number-first) + regression fixture. Hints are untrusted suggestions; server still requires amount == price.
- Report SQL used `?1/?2` numbered parameters, which D1 supports but the node:sqlite test shim mis-binds. Switched to plain `?` placeholders.

Acceptance (synthetic):
- Windows [start,end) at 00/06/12/18 Addis (21/03/09/15 UTC); empty windows report zeros; late payment counted in the window it was confirmed; refunds separate; cumulative totals; referral-only (direct enrollment excluded); no references, Telegram IDs or names in report text: PASS
- Durable key `report:<campaign>:<affiliate>:<windowStart>`; re-run adds nothing; catch-up up to 8 windows on every 5-min tick; stops after the window containing campaign close: PASS
- No configured recipient → `skipped`, never sent. Recipient only from `affiliates.report_chat_id` config: PASS
- Definite Telegram error → retry with backoff; network/unknown outcome → `ambiguous`, admin alerted, no auto-resend; `/retry` (admin-only) re-queues with duplicate warning: PASS
- Admin: `/report` preview (completed + partial window, recipient state), `/export` CSV to the requesting admin only, formula-injection safe, audited; non-admin denied: PASS
- Receipt intake: page accepts JPEG/PNG ≤ 5 MB, decodes QR on-device (BarcodeDetector), image never uploaded; `/api/receipt-hints` caps text at 2000 chars; manual entry always available: PASS (server/unit). Real Android Chrome / iPhone Safari: NOT RUN. Tesseract OCR: deferred (I06).
- Live delivery of a synthetic report to the creator's chat: NOT RUN (no authorized bot)

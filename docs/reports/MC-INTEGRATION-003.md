# MC-INTEGRATION-003: bug resolution, brand integration and Telegram bot integration

- Date: 2026-12-11 (UTC) / 2026-12-12 (Addis Ababa)
- Branch: `work/mc-integration-003`, created from `51a5f3e` (`work/mc-overnight-001`). Nothing pushed, merged or deployed.
- **Final classification: LOCAL SYNTHETIC MVP.** No controlled live Telegram runtime test was executed, because the test group and test user IDs are not yet supplied. Only the read-only bot identity calls ran against the real Telegram API. Not production-ready (see section 16).

## 1. Executive summary
- **Slow recovery after an outage is fixed on the emulator.** After a 5-minute backend outage, a payment used to reach the backend 299.6 s after the backend came back. It now takes 0.16–12.2 s across 3 runs; the design bound is 60 s.
- **The receiver screen is fixed.** Status text no longer sits under the title bar, the layout handles the keyboard, and the upgrade preserved pairing, the SMS permission and the Keystore key.
- **Gradle wrapper builds work again.** The cause was my own cache override in the previous session (see section 5).
- **M_S Trading branding is integrated** on the web page, the Android app and bot messages. The supplied logo is an **Adobe Stock watermarked preview**: a licensed original is a release blocker.
- **The bot is verified.** `@mstrading01bot` (ID 9098408345, "M_S Trading") matches the brand file; no webhook is set.
- **New bot and local-testing features:**
  - Customer commands, admin lookups and access revocation.
  - Hardened dispatch: forwarded, group and bot messages and callbacks are never executed.
  - A tested local long-polling bridge and a fully separate live-test Worker and database.
- **Tests:** 100/100 automated tests, smoke 19/19 on real workerd, Kotlin parser 6/6, and the emulator regression passes.

## 2. Commits
| Commit | Work order |
|---|---|
| `51a5f3e` | starting point (MC-BUG-003) |
| `19a0375` | WO-017: capped sync retry (MC-BUG-001) |
| `17f66ae` | WO-018: layout and insets (MC-BUG-002) |
| `0f29981` | WO-020: brand integration |
| `1f9422b` | WO-023/024/025: customer and admin bot, hardened dispatch |
| `8d42b85` | WO-021/022: identity check, polling bridge, live-test configuration |
| this commit | WO-019 notes, WO-026 results, report, registers, runbook, evidence |

## 3. Work order status
| WO | Status |
|---|---|
| WO-017 Automatic recovery | DONE (emulator). Physical device not tested (AND-16) |
| WO-018 UI overlap | DONE |
| WO-019 Gradle reproducibility | DONE: wrapper builds parser tests and both APKs; no repo change needed |
| WO-020 Brand identity | DONE. Pending items: licensed logo, masterclass name, brand colours, bot profile photo upload (owner, via BotFather) |
| WO-021 Bot configuration | DONE: identity verified, webhook checked, three separate configurations |
| WO-022 Local live harness | DONE and tested offline. Not started live (no authorized participants or group yet) |
| WO-023 Customer bot | DONE (mock-verified) |
| WO-024 Admin bot | DONE (mock-verified) |
| WO-025 Access management | Mock-verified. Live tests L9–L16 BLOCKED (test group, owner ID, second participant) |
| WO-026 Integrated regression | DONE for everything executable; live Telegram not run |

## 4. Files changed (`51a5f3e..HEAD`)
- **Android:**
  - `Sync.kt` and `Receiver.kt` (Prefs) for the retry change.
  - `MainActivity.kt` and `AndroidManifest.xml` for the layout fix.
  - `res/values/strings.xml` and `res/mipmap-*/ic_launcher.png` for branding.
  - `parser/.../RetryPolicy.kt` and `RetryPolicyTest.kt`.
  - `README.md`.
- **Worker:**
  - `telegram/customer.ts` (new), `telegram/webhook.ts`, `admin/index.ts`.
  - `core.ts`: new optional `PUBLIC_BASE_URL` and `SUPPORT_CONTACT`.
  - `access/index.ts`: branded invite text.
  - `enrollment/index.ts`, `enrollment/page.ts` and `enrollment/brand-assets.ts` (generated).
  - `package.json`: `dev:live`, `db:migrate:live`, `db:seed:live`.
  - `.dev.vars.live.example`.
- **Scripts:**
  - New: `telegram-lib.mjs`, `telegram-check.mjs`, `telegram-bridge.mjs`, `telegram-live-grant.mjs`, `android-recovery-test.mjs`.
  - `smoke-local.mjs`: new `SMOKE_PERSIST` option.
- **Tests:** `tests/e2e/telegram-bot.test.ts` and `tests/integration/telegram-bridge.test.ts`.
- **Brand:** `assets/branding/` (original logo and brand-info.md as supplied, derivatives, `make-derivatives.ps1`).
- **Config:** root `package.json` (telegram and live scripts), `.gitignore` (example file), `eslint.config.js` (script globals).
- **Docs:**
  - This report.
  - `docs/registers/ISSUES.md` and `ACCEPTANCE.md` (new).
  - `docs/runbooks/telegram-local-testing.md` (new).
  - `docs/decisions/REGISTER.md` (I08–I13).
  - `README.md`.
  - `docs/evidence/mc-integration-003/`.

## 5. Bugs resolved
| ID | Cause | Fix |
|---|---|---|
| MC-BUG-001 slow recovery | WorkManager 30 s exponential backoff (gaps of 30, 60, 120, 240, 480 s…). A new SMS was appended *behind* the job that was backing off, so it inherited the long wait | The worker schedules its own retries: 10 s, 20 s, 40 s, then every 60 s, for 60 failures (about 1 h); after that, the 15-minute periodic sync. A lock prevents the periodic and one-time syncs from draining in parallel. Encrypted queue, signed requests, idempotent event IDs and the CONNECTED constraint are unchanged; no foreground service |
| MC-BUG-002 UI overlap | targetSdk 35 forces edge-to-edge; content was drawn under the system action bar | NoActionBar theme with an in-layout title. ScrollView padded by the real system-bar, cutout and IME insets (no fixed offsets). Dark status-bar icons; primary text colour; server URL shown |
| MC-ENV-001 Gradle "download failure" | During MC-BUG-003 I set `GRADLE_USER_HOME` to an empty scratch folder, which forced a fresh download, and that hit a network error. Your configured cache `G:\Android\Gradle` already held the checksum-verified 8.14.3 distribution (since 12/11 08:24). The URL works now (307 to GitHub, range fetch 206) | Use the wrapper with the normal environment. Checksum and TLS validation untouched. Fallback documented in the receiver README |
| MC-TG-001 bridge retried forever | A successful poll reset the failure counter even when forwarding failed | Counter resets only after a fully delivered batch. Caught by the new test before any live use |

## 6. Bugs and issues remaining
See `docs/registers/ISSUES.md`.
- **MC-BRAND-001** (watermarked logo; release blocker).
- **MC-ENV-002:** your running mock Worker on 8787 was started before the real token was put in `.dev.vars`, so it still verifies logins with the placeholder token. Restart `npm run dev`. This is why the smoke test against 8787 failed 6 checks; it passes 19/19 on a fresh instance.
- **Fast retries cover the first ~hour of an outage.** Longer outages recover on the 15-minute periodic sync. On physical devices, Doze and OEM battery savers can delay this further. Untested (AND-16).

## 7. Recovery latency (actual measurements)
**Method:** `scripts/android-recovery-test.mjs`. All times are on the host clock. The backend's acceptance time is the server `received_at`. Device logcat times were shifted by a measured offset (device − host ≈ −0.91 s).
- "Backend outage" = iptables REJECT of 10.0.2.2:8787 inside the emulator. Your Worker kept running; it was not stopped.
- "Network" = emulator Wi-Fi and mobile data off.
- Raw data: `docs/evidence/mc-integration-003/recovery-runs.jsonl`.

| Run | App | Outage | SMS → accepted | Backend/network back → accepted | Notes |
|---|---|---|---|---|---|
| baseline-normal | old | none | 0.404 s | — | |
| baseline-backend-300s | old | 300 s backend | 298.4 s | 0.275 s | **Not representative:** the 15-min periodic heartbeat came due at the moment of recovery. Backoff gaps of 30/60/120 s were observed; the next scheduled attempt was +240 s |
| baseline-backend-300s-run2 | old | 300 s backend | 597.7 s | **299.6 s** | SMS sync queued behind the earlier backing-off job; next attempt 480 s later |
| after-normal ×4 | new | none | 0.585 / 0.206 / 0.178 / 0.23 s | — | Target ≤ 5 s: met |
| after-backend-300s-1 | new | 300 s backend | 310.8 s | **12.2 s** | 8 failed attempts on schedule 10/20/40/60/60… |
| after-backend-300s-2 | new | 300 s backend | 300.7 s | **2.6 s** | |
| after-backend-120s | new | 120 s backend | 118.2 s | 0.16 s | The scheduled attempt happened to land at recovery |
| after-network-120s-1 | new | 120 s network | 120.5 s | **2.5 s** | No attempts while offline (constraint) |
| after-network-120s-2 | new | 120 s network | 118.7 s | **0.7 s** | |
| after-restart-while-offline | new | offline + guest reboot | — | **15.7 s** after network restored | Queue file count 1 before and 1 after reboot; app not opened; includes Wi-Fi re-association; signed request accepted, so the Keystore key survived |

**Targets:** normal ≤ 5 s met. Backend recovery ≤ 60 s met in 3/3 runs (worst 12.2 s); the design bound is the 60-s retry interval plus OS scheduling. Connectivity recovery ≤ 60 s met in 2/2 runs. These are emulator results, not guarantees of Android scheduling on a physical device.

## 8. Android screenshot evidence
- `docs/evidence/mc-integration-003/before-ui.png`: status lines hidden under the "Masterclass Receiver" title bar.
- `after-ui.png`: all status lines, server URL, pairing field and buttons visible below the status bar.
- `after-ui-keyboard.png`: keyboard open; the focused pairing field and both buttons stay visible.

## 9. Build results
| Build | Command | Result |
|---|---|---|
| Kotlin parser tests | `./gradlew :parser:test --rerun-tasks` | PASS: 6 tests (SmsParserTest 5, RetryPolicyTest 1), 0 failures |
| Synthetic debug APK | `./gradlew :app:assembleSyntheticDebug` | BUILD SUCCESSFUL; SHA-256 `ba2b1f08b516c491ef6fa4612afcc336e272fcc0259bc867fda00ad476c57f7f` (final rebuild) |
| Production debug APK | `./gradlew :app:assembleProductionDebug` | BUILD SUCCESSFUL; SHA-256 `4b1b026e9189827448416b599b40edc32f0541e308be8a1ef33096c146457ef6` |
| Worker bundle | `npm run build` (dry run) | OK, 943.55 KiB / gzip 188.93 KiB |

Debug APKs are not byte-reproducible. The installed copy was built at 01:22 local from sources identical to the committed tree. versionCode stays 1; package ID `et.masterclass.receiver(.synthetic)` is unchanged.

## 10. Automated test results
| Suite | Result |
|---|---|
| `npm run verify` (secrets check, lint, typecheck, tests, build) | PASS. Secrets check: 136 files. Tests: 7 files, **100 passed** (87 existing, 11 bot, 2 bridge) |
| Smoke against real workerd and local D1 (fresh instance :8789, scratch database, mock Telegram) | **19/19 PASS** |
| Smoke against your running :8787 | 13 pass / 6 fail, caused only by MC-ENV-002 (stale token in the running process). Confirmed by probe: a placeholder-signed login returns 200, a real-token-signed login returns 401 |
| Android regression (emulator, after upgrade) | PASS: CBE `FTRG901343` 330000 (account 1234, payer 9876, `synthetic-cbe-v1`); Telebirr `TBRG901343` 300000 (5678 / 1111, `synthetic-telebirr-v1`); one reference sent twice gives exactly one credit; senders `FAKETELEBR`, `251911000000` and `CBE` give no credits; device queue empty |

**AND-01…AND-15:** the item-by-item definitions are not in the repository, so the list was not re-run line by line. Equivalent coverage was executed: pairing preserved, permission, CBE and Telebirr capture and amounts, unauthorized senders, duplicates, offline queue across a restart, outage recovery, layout and keyboard.

**Local database effect:** your local database went from 29 to 47 incoming credits (+18 synthetic: 17 CBE, 1 Telebirr; 0 non-synthetic; references unique). I also added one synthetic enrollment (test ID 7399999001) while diagnosing MC-ENV-002. Nothing was reset or deleted.

## 11. Telegram identity verification
`npm run telegram:check` (read-only; the token is never printed or passed as an argument):

- API connectivity: OK
- Bot ID: 9098408345
- Bot display name: M_S Trading
- Bot username: @mstrading01bot
- Webhook set: no
- Pending updates: 0

This matches `assets/branding/brand-info.md` (display name "M_S Trading", username @mstrading01bot). The token is in the git-ignored, untracked `apps/worker/.dev.vars`.

## 12. Live Telegram tests actually executed
Only `getMe` and `getWebhookInfo`. No messages were sent, no updates consumed, no group modified, no webhook changed, and the bridge was never started against the real bot. Scenarios L1–L18 in the runbook are **NOT RUN (BLOCKED)**.

## 13. Mock Telegram test results
All passed (`tests/e2e/telegram-bot.test.ts`, existing e2e suites):
- **`/start`:** brand, fees 3,300 / 3,000 ETB from the database, steps; no records created.
- **Deep links:** `ref_CREATOR` recognised, `ref_BOGUS` regular fee, script injection not echoed.
- **Closed enrollment:** no registration steps.
- **`/status`:** none → incomplete → verifying → confirmed → invited → admitted; another user sees only their own record.
- **Help, support, unknown commands and plain text** all get friendly replies.
- **Escalation attempts:** forwarded `/paircode` from the admin, group commands and bot senders are not executed; callbacks are answered, not acted on; the non-admin `/participant`, `/enrollment`, `/revoke_access` and `/health` are denied and audited, with nothing leaked.
- **Admin commands:** lookups and health work. `/revoke_access` requires a reason, revokes the entitlement and open links, declines later joins, blocks `/link` and is idempotent.
- **Replays:** a replayed update is processed once.
- **Bridge:** see TG-06.

## 14. Security validation
- **Secrets:** `.dev.vars` and `.dev.vars.live` are git-ignored and untracked. The secrets scanner passes. The token appears in no tracked file, output, argument or commit. The bridge test asserts the token and webhook secret never appear in its output.
- **No public exposure:** the bridge accepts only a loopback Worker URL. No tunnel, deployment or webhook change.
- **No authentication bypass:** the bridge uses the Worker's normal webhook secret check and update_id dedupe. It refuses to start without a 16+ character secret and an authorized test-user allowlist.
- **Admin escalation paths closed:** forwarding, callbacks, group commands, bot senders, replays and user-supplied IDs (all queries parameterized; lookups only in admin private chats).
- **Gates unchanged:** payment flow, auto-match, synthetic-event and production template gates. `PAYMENT_FLOW_ENABLED=false` in the live-test configuration.
- **Android:** queue encryption, Keystore signing and `allowBackup=false` are unchanged.
- **Emulator only:** `adb root` was used for the iptables outage simulation. The emulator guest was rebooted once for the restart test (no wipe, no cold boot, app data kept).

## 15. Missing owner and client configuration
1. **Test group:** a private test group with `@mstrading01bot` as admin with "Invite users via link". Its ID goes in `MASTERCLASS_CHAT_ID` in `.dev.vars.live`.
2. **Test accounts:** the owner's admin Telegram ID (`ADMIN_TELEGRAM_IDS`) and at least one second participant (`TELEGRAM_TEST_USER_IDS`).
3. **Webhook secret:** replace the well-known placeholder `TELEGRAM_WEBHOOK_SECRET` in `.dev.vars` with a random value, then restart the Workers.
4. **Logo:** a licensed, watermark-free logo original.
5. **Brand details:** the masterclass name and brand colours (both "[Enter …]" in brand-info.md). Upload `assets/branding/derived/telegram-profile-640.jpg` as the bot photo via BotFather `/setuserpic`, after replacing the logo.
6. **Support and URL:** a support contact (`SUPPORT_CONTACT`) and the public enrollment URL (`PUBLIC_BASE_URL`) for production.
7. **Restart your mock Worker on 8787** so it loads the current `.dev.vars`.

## 16. Release blockers
- D01 payment architecture (Telegram rules).
- D02/D03 genuine CBE and Telebirr evidence (AND-17).
- D04 physical merchant device (AND-16), including recovery under Doze.
- D05 payer verification.
- D06 privacy and retention.
- D07 chat ownership and admins.
- D10 production release.
- MC-BRAND-001 licensed logo.
- Controlled live Telegram tests L1–L18.
- Real Android and iPhone browser enrollment.

## 17. Startup instructions (PowerShell, repository root)
- **Mock demo Worker:** `npm run dev`. Port 8787. Restart it to pick up `.dev.vars` changes.
- **Emulator build and upgrade:**
  ```powershell
  cd apps/android-receiver
  ./gradlew :app:assembleSyntheticDebug
  adb -s emulator-5554 install -r app/build/outputs/apk/synthetic/debug/app-synthetic-debug.apk
  ```
- **Recovery measurement:** `node scripts/android-recovery-test.mjs backend 300` (needs `adb root`), `network 120`, or `none 0`.
- **Bot check:** `npm run telegram:check` (add `--recent` to list the IDs of recent senders and chats).
- **Live tests:**
  1. `npm run db:migrate:live`, then `npm run db:seed:live` (once).
  2. Terminal 1: `npm run dev:live` (port 8788).
  3. Terminal 2: `npm run telegram:bridge`.
  4. Stop with `npm run telegram:bridge:stop` or Ctrl+C.

  Full steps are in `docs/runbooks/telegram-local-testing.md`.

## 18. Rollback
- **Code:** check out `work/mc-overnight-001` (`51a5f3e`); this branch is local only. Or revert individual commits from section 2.
- **App:** rebuild at `51a5f3e` and run `adb -s emulator-5554 install -r <apk>`. The versionCode is the same (1), so the upgrade path keeps pairing and data.
- **Live-test database:** delete `apps/worker/.wrangler/state-live`. It never affects `apps/worker/.wrangler/state`.
- **Bot:** nothing to roll back. No webhook, profile, command list or chat was changed.

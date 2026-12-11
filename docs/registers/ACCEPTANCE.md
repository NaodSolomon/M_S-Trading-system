# Acceptance register

Created in MC-INTEGRATION-003 (no acceptance register existed in the repository). Results are what was actually run.
- PASS: executed and met the expectation.
- FAIL: executed and did not.
- NOT RUN: not executed (with the reason).
- BLOCKED: waiting on an owner or client input.

Synthetic data only, unless a row says otherwise.

## Android receiver (emulator `Adulis_Pixel_8a_API_37`, `emulator-5554`, synthetic flavor)

| ID | Check | Result | Date / source |
|---|---|---|---|
| AND-01…AND-15 | Owner's basic emulator acceptance list | PASS (owner manual test, before this package). AND-08 and AND-13 passed functionally, but recovery was slow or unmeasured | Owner report |
| AND-08 / AND-13 re-test | Automatic recovery after backend outage / connectivity loss | See "Sync recovery" below | 2026-12-11, MC-INTEGRATION-003 |
| AND-16 | Physical merchant device | BLOCKED (no device) | — |
| AND-17 | Genuine CBE / Telebirr SMS verification | BLOCKED (no paired real samples; D02/D03) | — |
| AND-R1 | APK upgrade with `adb install -r` keeps pairing, permission and Keystore key | PASS: `firstInstallTime` 2026-12-11 21:14:14 unchanged; RECEIVE_SMS granted; device `d_s2r5ykcsx2mj`; signed syncs accepted after upgrade | MC-INTEGRATION-003 |
| AND-R2 | Normal sync latency (target ≤ 5 s) | PASS: 0.585, 0.206, 0.178, 0.23 s, SMS sent → backend accepted | `recovery-runs.jsonl` |
| AND-R3 | Layout: status, server URL, pairing input and buttons visible; keyboard does not cover the focused field | PASS | `after-ui.png`, `after-ui-keyboard.png` |
| AND-R4 | Backend recovery ≤ 60 s (5-min and 2-min outages) | PASS 3/3: 12.2, 2.6, 0.16 s (baseline before fix: 299.6 s) | `recovery-runs.jsonl` |
| AND-R5 | Connectivity recovery ≤ 60 s (2-min outages) | PASS 2/2: 2.5, 0.7 s | same |
| AND-R6 | Queue persists across a device restart while offline; syncs after reconnect without opening the app | PASS: queue 1 → 1 across the reboot; accepted 15.7 s after the network was restored | same |
| AND-R7 | CBE 330000 and Telebirr 300000 captured with the correct account and payer | PASS | MC-INTEGRATION-003 §10 |
| AND-R8 | Same reference in two SMS gives one credit | PASS | same |
| AND-R9 | Unauthorized senders (`FAKETELEBR`, `251911000000`, `CBE`) dropped on the device | PASS | same |
| AND-R10 | Kotlin parser tests; synthetic and production debug APKs via the Gradle wrapper | PASS (6/6; both built) | same §9 |

## Telegram

| ID | Check | Result | Source |
|---|---|---|---|
| TG-01 | Bot identity via getMe matches brand metadata | PASS: id 9098408345, "M_S Trading", @mstrading01bot | `npm run telegram:check` |
| TG-02 | getWebhookInfo | PASS: no webhook set; 0 pending updates (URL never printed) | same |
| TG-03 | Mock customer commands, deep links, status, help, errors | PASS (11 tests) | `tests/e2e/telegram-bot.test.ts` |
| TG-04 | Admin authorization: forwarded commands, group commands, bot senders, callbacks, replayed updates, non-admin lookups | PASS | same |
| TG-05 | Access: identity-bound invite, forwarded-link decline, consumed/expired/revoked links, revocation, retries | PASS (existing and new tests) | `enrollment-access.test.ts`, `telegram-bot.test.ts` |
| TG-06 | Polling bridge: allowlist, single instance, offset persistence, graceful stop, bounded retries, redaction | PASS (fake Telegram API + real Worker app) | `tests/integration/telegram-bridge.test.ts` |
| TG-L1…L18 | Controlled live scenarios | BLOCKED: no test group ID, admin ID or test participant IDs supplied | `docs/runbooks/telegram-local-testing.md` |

## Financial integrity (automated)

| ID | Check | Result |
|---|---|---|
| FIN-01 | Integer minor units (330000 / 300000) end to end | PASS (unit, e2e, smoke) |
| FIN-02 | Enrollment price, attribution and identity immutable (trigger) | PASS (schema test; smoke "immutable price trigger active") |
| FIN-03 | One allocation per credit; concurrent approvals → exactly one | PASS (e2e; smoke on real D1) |
| FIN-04 | Manual review gate (auto-match off) | PASS (smoke "auto-match off -> claim in review") |
| FIN-05 | Synthetic events isolated (flagged; refused in production config) | PASS (e2e) |

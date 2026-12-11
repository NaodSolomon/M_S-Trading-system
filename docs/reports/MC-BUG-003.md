# MC-BUG-003 report: synthetic Telebirr sender ID incompatibility

- Status: FIXED (synthetic/emulator only). Unblocks AND-10.
- Branch: `work/mc-overnight-001` (commit SHA in the owner handoff message)
- Date: 2026-12-11

## Cause
The emulator (`adb emu sms send`) rejects alphanumeric senders longer than 11 characters, the GSM alphanumeric originator limit. `SYN-TELEBIRR` is 12 characters. The error text ("bad phone number format …") is misleading: `SYN-CBE` with its hyphen is accepted, while `FAKETELEBIRR` (12 characters, alphanumeric) is rejected the same way. `SYNTELEBIRR` is 11 characters.

## Change (synthetic only)
| File | Change |
|---|---|
| `apps/android-receiver/parser/.../SyntheticTemplates.kt` | `synthetic-telebirr-v1` senders `SYN-TELEBIRR` → `SYNTELEBIRR` |
| `apps/android-receiver/parser/src/test/resources/synthetic-sms-v1.txt` | Two Telebirr fixtures renamed (`syntelebirr` lowercase kept to test case-insensitive matching); new fixture: valid Telebirr body from retired `SYN-TELEBIRR` → `ignored` |
| `apps/android-receiver/README.md` | Sender name |

Not changed: production template allowlist (still empty), parsing regexes, references, reconciliation, device authentication, server code. `PAYMENT_FLOW_ENABLED` and `AUTO_MATCH_*` untouched.

## Results (actual)
| Check | Command / action | Result |
|---|---|---|
| Kotlin parser tests | `gradle --configure-on-demand :parser:test` (standalone Gradle 8.14.3; the wrapper failed to download its distribution, network error) | PASS: 5 tests, 0 failures; fixture test covers all 10 records |
| Synthetic APK | `gradle :app:assembleSyntheticDebug` | BUILD SUCCESSFUL. `app-synthetic-debug.apk` SHA-256 `edc2f1639f5751ab93187e4d639d2825d0ee34b2af5b841cca3eb0378079bd0c` |
| Reinstall | `adb -s emulator-5554 install -r …` | Success. `firstInstallTime` unchanged (21:14:14); RECEIVE_SMS still granted; prefs keep device `d_s2r5ykcsx2mj` and server `http://10.0.2.2:8787` |
| Telebirr reception + sync | `adb emu sms send SYNTELEBIRR "…Transaction ID TBMCB003A1."` | Emulator `OK`. Local backend recorded `TBMCB003A1` telebirr 300000, account 5678, payer 1111, `synthetic-telebirr-v1`, device `d_s2r5ykcsx2mj`, at 19:49:03.795Z (about 1.5 s after send). Signed request accepted, so the Keystore key was preserved. |
| CBE regression | `adb emu sms send SYN-CBE "…Ref FTMCB003C1."` | `OK`; recorded `FTMCB003C1` cbe 330000, `synthetic-cbe-v1` at 19:49:04.316Z |
| Unauthorized senders | `251911000000` (numeric) and `FAKETELEBR` with valid Telebirr bodies (`TBMCB003X1`, `TBMCB003X2`) | Emulator `OK`; no credits recorded; device queue empty (dropped on device) |
| Retired sender | `adb emu sms send SYN-TELEBIRR …` | Emulator refuses (`KO`); parser fixture proves it would be ignored |
| Worker regression | `npx vitest run` | PASS: 5 files, 87 tests (no server code changed) |

Live vs simulated: emulator plus local backend, synthetic messages only. No real device, provider, payment or chat was involved. App data was not uninstalled or wiped, the emulator was not restarted, and the local DB was not reset.

## Rollback
Revert this commit and reinstall the previous synthetic APK with `adb install -r`.

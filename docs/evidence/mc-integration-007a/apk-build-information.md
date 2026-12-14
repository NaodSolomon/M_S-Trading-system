# APK build information (MC-INTEGRATION-007A)

Built 2026-12-14 on the development laptop from branch `work/mc-integration-007a`:
`./gradlew --no-daemon :parser:test :app:assembleSyntheticDebug :app:assembleProductionDebug :app:assembleProductionRelease` → BUILD SUCCESSFUL (Gradle 8.14.3 wrapper, JDK 17.0.20, Android SDK G:\Android\SDK, build-tools 36.0.0 for inspection). Kotlin parser tests: 16 passed, 0 failed.

The APK files are in `C:\Users\naods\Documents\Projects\Masterclass-enrollment\artifacts\mc-integration-007a\` (git-ignored; binaries are never committed). This file is copied there as `APK-BUILD-INFORMATION.md`.

| | QA (physical-phone acceptance) | Production candidate |
|---|---|---|
| File | `MS-Trading-Receiver-007A-QA.apk` | `MS-Trading-Receiver-007A-Production-Candidate-UNSIGNED.apk` |
| Gradle variant | `syntheticDebug` | `productionRelease` |
| Application id | `et.masterclass.receiver.synthetic` | `et.masterclass.receiver` |
| Version | 0.2.0-synthetic (code 2) | 0.2.0 (code 2) |
| Min / target / compile SDK | 26 (Android 8.0) / 35 / 35 | 26 / 35 / 35 |
| Architecture | Any (no native libraries) | Any |
| Size | 2,548,278 bytes | 1,934,305 bytes |
| SHA-256 | `da60b9909939be4a15566f5d634aeb83d8c577b56dcf2b87045100c53c63c359` | `511e0fba70f29eb085d33335b669a904a337ead93bd2655c23f871a97486e13d` |
| Signing | Android debug certificate of this laptop (v2 scheme), certificate SHA-256 `e359e7d5…30c6`. Verifies. Installable | **Unsigned. Does not verify. Not installable.** |
| Debuggable | Yes | No |
| Cleartext HTTP | Allowed (for `adb reverse` to `http://127.0.0.1:8797`) | Not allowed; the app also refuses non-https server addresses |
| Message templates | SYNTHETIC emulator senders; SYNTHETIC text from any phone (QA only); provisional genuine CBE/telebirr formats (unvalidated) | None (empty until genuine formats are approved) |
| Events | Always flagged `synthetic`; refused by a Worker whose ENVIRONMENT is not local/test | Real |
| Embedded secrets | None found: no server address, token, pairing code or key in the code (scanned) | Same |

Permissions (both): RECEIVE_SMS (runtime), INTERNET, ACCESS_NETWORK_STATE; WAKE_LOCK, RECEIVE_BOOT_COMPLETED and FOREGROUND_SERVICE come from WorkManager (persisted sync work survives a reboot). No READ_SMS.

Supported devices: Android 8.0 or newer on any processor. Client phone Samsung Galaxy M13 (SM-M135FU, Android 14, API 34) is within range; not tested on it.

## Production signing (not done)

A production release needs a release keystore that belongs to the client or owner, created once and kept offline with a backup (losing it means the app can never be updated in place). Then either add a `signingConfigs.release` read from local, uncommitted properties, or sign the unsigned APK: `zipalign -p 4 in.apk aligned.apk` then `apksigner sign --ks <keystore> --out signed.apk aligned.apk`, and `apksigner verify --print-certs signed.apk`. The QA build and a release build have different app ids, so they can sit side by side on one phone; the production app cannot replace the QA app.

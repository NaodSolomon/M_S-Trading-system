# Merchant SMS receiver (Android)

Minimal Kotlin app: receives **new** incoming SMS (RECEIVE_SMS only, no READ_SMS), parses only allowlisted
credit templates, queues parsed fields encrypted on the device, and syncs signed events to the Worker.

- `parser/`: pure Kotlin/JVM parsing and event mapping. `./gradlew :parser:test --configure-on-demand` (no Android SDK needed).
  `DevelopmentTemplates` (`dev-*`) hold provisional, unvalidated templates for the genuine CBE/Telebirr credit formats, tested against invented fixtures only; no flavor uses them until matched evidence and approval (D02/D03).
- `app/`: Android app. Flavors:
  - `production`: **empty template allowlist** until real paired CBE/Telebirr evidence exists (D02–D04).
  - `synthetic`: invented `SYN-CBE` / `SYNTELEBIRR` templates for emulator testing; events flagged `synthetic=true` and refused by a production server.

Build (needs Android SDK 35 + JDK 17; set `sdk.dir` in `local.properties` or `ANDROID_HOME`):
```
./gradlew :app:assembleSyntheticDebug     # emulator test build
./gradlew :app:assembleProductionDebug    # device feasibility build (parses nothing until templates are added)
```
Use the wrapper with your normal `GRADLE_USER_HOME` (it caches the checksum-verified 8.14.3 distribution). If the download fails behind a flaky network, retry later or place the verified `gradle-8.14.3-bin.zip` (SHA-256 in `gradle/wrapper/gradle-wrapper.properties`) yourself; never disable checksum or TLS validation.

Sync recovery: after a failed upload the app retries at 10 s, 20 s, 40 s, then every 60 s for about an hour, then every 15 minutes (periodic sync). Measure on the emulator with `node scripts/android-recovery-test.mjs <backend|network|none> <seconds>` (backend mode needs `adb root`).

Emulator test: run the Worker locally (`npm run dev`), pair with server URL `http://10.0.2.2:8787` (synthetic flavor only),
then `adb emu sms send SYN-CBE "SYNTHETIC CBE: Account ****1234 credited with ETB 3,300.00 from ****9876. Ref FT00A1234567."`

Security: P-256 signing key is generated in Android Keystore (not exportable); queue files are AES-GCM encrypted with a
Keystore key in no-backup storage; `allowBackup=false`; SMS text is hashed for the event id and never stored or sent.
Rotation: Settings and pairing → "Pair this phone" (confirms, then creates a new key) + admin `/revoke_device <old id>`.

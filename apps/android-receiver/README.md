# Merchant SMS receiver (Android)

Minimal Kotlin app: receives **new** incoming SMS (RECEIVE_SMS only, no READ_SMS), parses only allowlisted
credit templates, queues parsed fields encrypted on the device, and syncs signed events to the Worker.

- `parser/`: pure Kotlin/JVM parsing and event mapping. `./gradlew :parser:test --configure-on-demand` (no Android SDK needed).
- `app/`: Android app. Flavors:
  - `production`: **empty template allowlist** until real paired CBE/Telebirr evidence exists (D02–D04).
  - `synthetic`: invented `SYN-CBE` / `SYN-TELEBIRR` templates for emulator testing; events flagged `synthetic=true` and refused by a production server.

Build (needs Android SDK 35 + JDK 17; set `sdk.dir` in `local.properties` or `ANDROID_HOME`):
```
./gradlew :app:assembleSyntheticDebug     # emulator test build
./gradlew :app:assembleProductionDebug    # device feasibility build (parses nothing until templates are added)
```
Emulator test: run the Worker locally (`npm run dev`), pair with server URL `http://10.0.2.2:8787` (synthetic flavor only),
then `adb emu sms send SYN-CBE "SYNTHETIC CBE: Account ****1234 credited with ETB 3,300.00 from ****9876. Ref FT00A1234567."`

Security: P-256 signing key is generated in Android Keystore (not exportable); queue files are AES-GCM encrypted with a
Keystore key in no-backup storage; `allowBackup=false`; SMS text is hashed for the event id and never stored or sent.
Rotation: "Pair this phone (new key)" + admin `/revoke_device <old id>`.

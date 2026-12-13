# Physical Android device testing (WO-036): AND-16A owner phone, AND-16B client phone

**Nothing in this runbook has been run.** Every result starts as NOT RUN. Emulator results are not physical-device evidence. For the client's Samsung Galaxy M13 on Monday 14 Dec 2026, also follow `samsung-m13-client-acceptance.md`.

| ID | Device | Purpose |
|---|---|---|
| AND-16A | Owner's own phone | Feasibility: can a real phone install the receiver, hold RECEIVE_SMS, pair, stay in sync in the background and recover? |
| AND-16B | Client's Samsung Galaxy M13 (SM-M135FU, Android 14 / API 34, One UI 6.1, Knox 3.10) | Acceptance on the real merchant phone |

## What a physical phone can and cannot test today

| Capability | Today | Why |
|---|---|---|
| Install, startup, SMS permission, pairing, heartbeat, background scheduling, restart, upgrade, privacy | Testable | The synthetic build talks to the local Worker over USB (`adb reverse`) |
| Capturing a **real** CBE/Telebirr credit | **Blocked** | The production build has an empty template allowlist. The development parsers for the supplied structures (`DevelopmentTemplates.kt`) are deliberately not wired in, and real templates need matched samples and approval (D02/D03, AND-17) |
| Capturing a synthetic credit | **Not possible** on a real phone | Synthetic templates require the senders `SYN-CBE`/`SYNTELEBIRR`. A real phone can't receive an SMS from an alphanumeric sender you control, and a message from a normal number is rejected by design |
| Screen-off / Doze for hours | Limited | USB keeps the phone charging, which suspends Doze. A true Doze test needs Wi-Fi access to a backend: either an approved HTTPS test deployment (D10) or an approved LAN binding. Neither is authorized yet |

Owner decision needed (checklist E-14): whether to allow a **test-only** build that activates the development templates on the owner's phone for AND-16A credit capture. Until then, credit capture on a phone stays NOT RUN.

## 1. Prepare the PC (once)

```powershell
adb version                      # Android platform-tools on PATH
cd apps/android-receiver
./gradlew :parser:test :app:assembleSyntheticDebug :app:assembleProductionDebug
Get-FileHash app/build/outputs/apk/synthetic/debug/app-synthetic-debug.apk -Algorithm SHA256
```
Record the APK SHA-256 in the results. Start the local Worker you will test against (normal: `npm run dev` on 8787). Do not stop someone else's running Worker; use the demo instance (`npm run dev:demo`, 8789) if 8787 must stay as it is.

## 2. Phone setup

1. Settings → About phone → Software information → tap **Build number** 7 times → Developer options → **USB debugging** on.
2. Connect the USB cable and accept the "Allow USB debugging?" prompt with the PC fingerprint.
3. Identify the device: `adb devices -l`. Record the serial, then use `-s <serial>` on every command if more than one device is listed (the emulator counts).
4. Record the model and Android version: `adb -s <serial> shell getprop ro.product.model` and `getprop ro.build.version.release`.

## 3. Install and pair

```powershell
adb -s <serial> install -r apps/android-receiver/app/build/outputs/apk/synthetic/debug/app-synthetic-debug.apk
adb -s <serial> reverse tcp:8787 tcp:8787        # phone's 127.0.0.1:8787 -> PC's Worker (USB only, nothing exposed)
```

1. Open **M_S Trading Receiver** (synthetic build: amber "SYNTHETIC TEST BUILD" chip) and grant the SMS permission when asked.
   - If Android shows "Restricted setting", the phone's owner may allow it under App info → ⋮ → Allow restricted settings. That is Android's own documented flow.
   - Do not use other workarounds, and never root.
2. Get a pairing code. With a live bot, the admin sends `/paircode`. With a local mock Worker the bot reply goes nowhere, so run `npm run pair:local` instead (8787), or `node scripts/local-pair-code.mjs --persist .wrangler/state-demo` for the demo instance. It is single use and valid 15 minutes.
3. Server URL `http://127.0.0.1:8787`, then enter the pairing code and press Pair. The production build accepts only `https://`.
4. Check the pairing:
   - The app shows "Registered" and a device ID.
   - Admin `/devices` lists it with "recent contact".
   - The dashboard Operations tab shows the device.

## 4. Test matrix

Record PASS / FAIL / NOT RUN, the time and the evidence: a screenshot, `adb logcat -s McSync`, `/devices` output.

| # | Scenario | How | Expected |
|---|---|---|---|
| P1 | APK installation | step 3 | installs; version shown |
| P2 | SMS permission feasibility | App info → Permissions | SMS allowed; app Details shows "SMS permission: Granted" |
| P3 | Keystore registration and pairing | step 3 | paired; private key never leaves the phone (nothing to export) |
| P4 | Local backend connectivity | press Sync | "last sync" updates; Worker log shows `/device/heartbeat` 200 |
| P5 | Background sync | leave the app; wait 15–20 min | heartbeat arrives without opening the app (`/devices` last contact moves) |
| P6 | Screen-off (USB connected) | lock screen 20 min | heartbeat continues (Doze suspended while charging, noted) |
| P7 | Network recovery | `adb reverse --remove-all` 3 min, then restore | `McSync failed #n`, then `ok` within about 60 s of restoring |
| P8 | Backend outage recovery | stop the Worker 3 min (your own test instance only), restart | recovers within about 60 s (fast retries 10/20/40/60 s) |
| P9 | Restart recovery | `adb reboot`; then `adb reverse tcp:8787 tcp:8787` again | heartbeat resumes without opening the app |
| P10 | Queue persistence | needs a recognized SMS: **blocked** (see above) | — |
| P11 | Upgrade preservation | `adb install -r` a rebuilt APK | `firstInstallTime` unchanged (`adb shell dumpsys package et.masterclass.receiver.synthetic \| findstr Time`); permission kept; same device ID; next sync accepted |
| P12 | Samsung battery optimization | Settings → Apps → M_S Trading Receiver → Battery → **Unrestricted**; Settings → Battery → Background usage limits → **Never sleeping apps** → add | setting recorded; P5–P9 repeated with it |
| P13 | Extended Doze | needs a reachable HTTPS test backend or approved LAN access: **blocked** | — |
| P14 | Privacy | `adb logcat -d -s McSync` and app storage | no SMS text, balance, OTP or full account numbers in logs; queue file encrypted |
| P15 | Other SMS | send any normal SMS to the phone | ignored; nothing reaches the server |

## 5. Rollback and cleanup

- Remove the USB forward: `adb -s <serial> reverse --remove-all`.
- Revoke the device in the backend (admin `/revoke_device <id>`). Its events are then refused.
- To remove the test app from the **owner's** phone, use Settings → Apps → Uninstall. Never uninstall from the client phone without the client's say-so.
- Turn USB debugging off afterwards (client phone: always).
- Never root, never sideload other tools, never change the default SMS app.

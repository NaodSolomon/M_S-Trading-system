# Samsung Galaxy M13 client acceptance (AND-16B), Monday 14 December 2026

**Not run.** This is the procedure for the day. The device is the client's merchant phone:
- Samsung Galaxy M13, model SM-M135FU.
- Android 14 (API 34), One UI 6.1, Knox 3.10.

Use `physical-device-testing.md` for the generic steps. This file adds the client-specific parts and the order of the day. The overall Monday checklist is `monday-acceptance.md`.

## Before the client arrives

| Item | Owner | Status |
|---|---|---|
| Written consent from the merchant to install a receiver that reads incoming payment SMS (privacy notice, D06) | Client | OPEN |
| Decision on the permitted payment architecture (D01) | Client + developer | BLOCKED |
| A reachable backend for the phone: approved test deployment with HTTPS (D10), or a USB-only session with `adb reverse` against the owner's PC | Owner | OPEN |
| APK built and its SHA-256 recorded; production flavor only if real templates were approved, otherwise the synthetic flavor for platform checks | Developer | — |
| A named reviewer with access to the merchant statements (D05) | Client | BLOCKED |
| Matched sample pairs per provider: a customer receipt and the merchant SMS for the **same** transfer, redacted copies stored outside Git in `private-evidence/` | Owner/client | OPEN |

If D01 or the consent is missing, do **platform checks only** (sections 1–3). Collect no real payments.

## 1. Device facts (record privately, not in Git)

`adb devices -l`, `getprop ro.product.model` (expect `SM-M135FU`), `getprop ro.build.version.release` (expect `14`), `getprop ro.build.version.sdk` (expect `34`). Note the One UI version from Settings → About phone → Software information. Note the SIM(s) that receive the CBE and telebirr SMS.

## 2. Install and pair

As in `physical-device-testing.md` §3. Client-specific:
- Use the client's own Telegram admin account for `/paircode` only after it is listed in `ADMIN_TELEGRAM_IDS`. The client's admin identity is still pending.
- Label the device "Merchant phone (client)".
- **Knox / work profile.** If the phone has a Knox or work profile, install in the **personal** profile, where the SMS arrive. Do not change Knox policies.

## 3. Samsung background settings (One UI 6.1)

1. Settings → Apps → M_S Trading Receiver → Battery → **Unrestricted**.
2. Settings → Battery → Background usage limits:
   - **Put unused apps to sleep**: either off, or the app listed under "Never sleeping apps".
   - Make sure the app is not under "Sleeping apps" or "Deep sleeping apps".
3. Settings → Apps → M_S Trading Receiver → Mobile data → **Allow background data usage** on.
4. Settings → Device care → **Auto optimization**: note whether a daily restart is scheduled. If so, P9 (restart recovery) must pass.
5. Photograph or screenshot each setting for the private evidence store. Crop out notifications and personal information.

## 4. Acceptance matrix (record PASS / FAIL / NOT RUN / BLOCKED, time, evidence)

| # | Check | Pass condition | Result |
|---|---|---|---|
| M1 | Installation | installs; correct flavor and SHA-256 | NOT RUN |
| M2 | SMS permission | granted through Android's own prompt | NOT RUN |
| M3 | Pairing / Keystore | app shows "Paired · device …<last 6>" and, after Sync now, **Operational**; `/devices` lists it | NOT RUN |
| M3a | Screen on the M13 (redesign cb9e6c6) | header, Overall status card and Details readable at the phone's font size; no text under the status or navigation bar; pairing code field visible above the keyboard | NOT RUN |
| M4 | Background execution (15–30 min, app closed) | heartbeats continue | NOT RUN |
| M5 | Screen-off 30+ min, **not charging** | heartbeats continue or recover at wake | NOT RUN (needs a Wi-Fi-reachable backend) |
| M6 | Network outage 3 min (flight mode) | during the outage, Sync now shows **Disconnected** and "Last successful sync" does not advance (MC-AND-004); recovers to **Operational** within about 60 s after reconnect | NOT RUN |
| M7 | Device restart | resumes without opening the app | NOT RUN |
| M8 | Genuine telebirr incoming credit, small amount, **only if D01 allows** | sender recorded; fields match the customer's receipt; balance discarded; **no automatic approval** | NOT RUN |
| M9 | Genuine CBE incoming credit, small amount, **only if D01 allows** | amount and account suffix match; FT reference absent, so the credit is stored under a placeholder and needs `/link_credit` with a reason | NOT RUN |
| M10 | Matched SMS and receipt verification | a reviewer compares the SMS credit with the receipt and statement, then approves with `/approve` or `/link_credit` | NOT RUN |
| M11 | Outgoing payment / OTP / balance SMS on the same phone | ignored; nothing stored | NOT RUN |
| M12 | Privacy | `adb logcat -d -s McSync` shows no SMS content; nothing but the allowed fields reach the server | NOT RUN |
| M13 | Upgrade preservation (`adb install -r`) | pairing, permission and key kept | NOT RUN |

M8/M9 also need the real templates (D02/D03, AND-17). Until then, a genuine SMS is ignored by the receiver; that is expected, not a failure.

## 5. Handoff to the merchant

- Show the Overall status card: **Operational** is normal; amber (Sync pending, Disconnected, Status unknown) usually clears by itself or with Sync now; red (Action required, Permission required, Not paired) needs the admin. Show the Details rows (SMS permission, last sync, waiting to upload).
- Explain what to do when the phone is replaced or lost: tell the admin, who runs `/revoke_device`, then pair the replacement.
- Explain not to clear the app's data, which would require re-pairing, and not to put the app to sleep.
- Turn **USB debugging off** before handing the phone back.

## 6. Rollback

- Revoke the device (`/revoke_device <id>`). The server refuses its events from then on.
- Uninstall only with the merchant's permission (Settings → Apps → Uninstall).
- No data on the phone is needed after revocation. The queue holds only unsynced credits, encrypted.

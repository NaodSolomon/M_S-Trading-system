# Physical device and paired-evidence feasibility checklist (WO-02)

Status: **NOT RUN**: needs the real merchant phone and authorized paired samples. Nothing below has been tested on a real device.
Keep real screenshots, SMS text and account numbers in `private-evidence/` (git-ignored) or another approved private store, never in Git.

## A. Device facts (record privately; summarize here without numbers)
- [ ] Manufacturer / model / Android version / build: ______
- [ ] Dedicated business phone or personal: ______
- [ ] SIM layout: which SIM receives CBE SMS, which receives Telebirr SMS: ______
- [ ] Merchant written consent to process designated incoming payment SMS only (date, who): ______

## B. Install and permission (debug APK from `apps/android-receiver`)
1. Build: `cd apps/android-receiver && gradle assembleDebug` (needs Android SDK 35 + JDK 17); record SHA-256 of `app/build/outputs/apk/debug/app-debug.apk`.
2. Install via `adb install` or file transfer with "install unknown apps" enabled for the installer only.
3. Open app, tap **Grant SMS permission**. Record: dialog shown? granted? any "restricted setting" block (Android 13+ sideload)? ______
4. Pair: admin sends `/paircode` to the bot (test bot only), enters the code in the app. Record result: ______

## C. Paired transfers (merchant-authorized, small representative amounts)
For each provider and each supported channel, at least 3 transfers. For each, record privately: receipt screenshot, merchant SMS, and fill:

| # | Provider/channel | SMS arrived? sender ID | Reference in SMS == receipt? (exact, case, leading zeros) | Amount/currency exact? | Account suffix present? | Payer identity present? | Delay | App detected? |
|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | |

## D. Robustness
- [ ] Duplicate SMS delivery → one credit (server acks `duplicate`)
- [ ] App killed / phone rebooted → new SMS still captured, queue flushes
- [ ] Airplane mode 10 min → events queued, delivered when online, `occurredAt` preserved
- [ ] Permission revoked → app shows "permission missing"; heartbeat reports it
- [ ] Debit, OTP, and unrelated SMS → ignored (nothing sent)

## E. Outcome per provider
| Provider | Permission | Real SMS | Reference match | Amount | Recipient context | Payer binding | Auto-match decision |
|---|---|---|---|---|---|---|---|
| CBE | NOT RUN | NOT RUN | NOT RUN | NOT RUN | NOT RUN | NOT RUN | BLOCKED |
| Telebirr | NOT RUN | NOT RUN | NOT RUN | NOT RUN | NOT RUN | NOT RUN | BLOCKED |

If any column fails: keep that provider's auto-match disabled and use authorized manual statement review (`/approve_statement`).
After real evidence: write a parser from the real template, add its ID to `ALLOWED_TEMPLATES`, and replace synthetic fixtures with redacted real-derived ones.

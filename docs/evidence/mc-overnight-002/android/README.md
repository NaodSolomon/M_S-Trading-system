# WO-081 Android receiver: evidence (emulator only)

Emulator `emulator-5554` (Adulis_Pixel_8a_API_37, 1080x2400). Synthetic build `et.masterclass.receiver.synthetic`,
installed in place with `adb install -r` (no uninstall, no wipe). Pairing (`d_s2r5ykcsx2mj`), SMS permission
(granted, USER_SET) and `firstInstallTime` 2026-12-11 21:14 were unchanged after each install. Physical-device
(Samsung M13) appearance is NOT verified.

| File | What it shows |
|---|---|
| before-main.png | Previous screen (text block + buttons). Its "Last successful sync 9:54 PM" was false: see bug below. |
| after-main.png | New screen: navy header, overall status card, details. |
| after-sync-requested.png | Immediately after "Sync now". |
| after-disconnected.png | Owner Worker on 8787 is down: state "Disconnected", error shown, retries 10/20/40 s held the state. The "3 minutes ago" sync value is the last false stamp written by the old build before the fix. |
| after-settings.png | "Settings and pairing" expanded (server address, pairing code, pair, key warning). |
| after-keyboard.png | Pairing-code field focused: scrolled above the keyboard; navy strip keeps the clock readable. |
| after-font-1.3.png | System font scale 1.3 (restored to 1.0 afterwards). |
| after-small-screen-font-1.3.png | 720x1280 @320 dpi (360x640 dp) + font 1.3 (size, density and font restored afterwards). |

## Bug found and fixed (MC-AND-004)

`SyncWorker` recorded "last successful sync" and cleared the error after any run, including runs that sent nothing.
Every 15 minutes the heartbeat failed (server down), and the 10 s fast retry ran without the heartbeat flag, sent
nothing, logged `ok` and stamped a fresh successful sync. Log before the fix:

```
21:54:18 attempt queue=0 heartbeat=true
21:54:20 failed #1; next fast retry in 10s
21:54:30 attempt queue=0 heartbeat=false
21:54:30 ok
```

Fix: success is recorded only after a server reply; a retry repeats the same check (heartbeat flag carried); "Sync
now" and post-pairing sync always send a heartbeat. After the fix, with the server down:

```
22:12:49 attempt queue=0 heartbeat=true
22:12:51 failed #1; next fast retry in 10s
22:13:01 attempt queue=0 heartbeat=true
22:13:03 failed #2; next fast retry in 20s
22:13:23 attempt queue=0 heartbeat=true
22:13:26 failed #3; next fast retry in 40s
```

Recovery to "Operational" after the server returns was NOT re-run (it needs the owner's 8787 Worker). The event
upload path is unchanged apart from marking the run as contacted.

## Builds

- `:parser:test` 15/15 (14 existing + ReceiverStatusTest).
- `app-synthetic-debug.apk` SHA-256 prefix 0551bc081c2d7639; `app-production-debug.apk` 992e4f736bc8d8c7.

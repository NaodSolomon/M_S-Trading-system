# Phone tests of MC-039B

All names, amounts, codes and references are invented. The app ran on Android emulators and talked over HTTPS to the real Worker code with a local database. No real phone, bank or Telegram was involved.

**Final file:** `MS-Trading-Payment-Receiver-v0.5.6-diagnostic.apk`, commit `98b3e93`, SHA-256 `d49475dcb37e4084405f4ef24c5a44d6d1e586149df0f4ff03894a425ad49b26`. Android 14 is the merchant phone's version.

| File | App | Android | What it shows |
|---|---|---|---|
| `before-0.5.5.txt` | shipped 0.5.5 | 17 | The client's report reproduced: two payments accepted by the server, history empty, "0 recognized", "last credit never" |
| `suite-final.txt` | **final file** | 14 | The complete test: fresh Telebirr and CBE messages, ordinary SMS, one-time code, foreground, background, app process dead, offline, lost reply, missing acknowledgement, refusal, inbox recovery, restart of the app, capture off, totals, export |
| `rollback-final.txt` | final → 0.5.5 → **final** | 14 | The way back in place, the shipped app's behaviour after a 14 s server failure, and the update again |
| `restart-final.txt` | **final file** | 14 | Phone restarted with a payment waiting |
| `power-loss.txt` | `91b6b0e` | 14 | The emulator stopped without a shutdown while a payment waited; the payment was still there and went out by itself |
| `update-path.txt` | 0.4.0 → 0.5.5 → `91b6b0e` | 14 | The merchant phone's own path: pairing, key, consent, totals and a waiting payment kept |
| `outage-055.txt` | shipped 0.5.5 | 17 | Its own journal: new messages wait behind old retries |
| `outage-056.txt` | `d064d0a`, `91b6b0e` | 14, 17 | Server failures of 14 s and 45 s with the new app |
| `two-uploads-dropped.txt` | `d064d0a`, then `91b6b0e` | 17 | A waiting payment sent as soon as the status check gets through: 48.8 s before, 12.4 s after |
| `queue-write-race.txt` | the two ways of writing a file | PC | 20,000 messages written while another thread reads: 146 and 119 lost before, none after |
| `doze-and-storage.txt` | `14e1307` | 17 | Deep and light sleep, restricted battery bucket, storage failure and recovery |
| `devices-before-after.txt` | old and new Worker | | The bot's `/devices` text |
| `export.txt` | **final file** | 14 | The diagnostic report of the test phone |
| `main-1.png`, `main-2.png`, `history.png`, `details.png` | **final file** | 14 | The new screens |

After `91b6b0e` only three sentences on the main screen and in the export changed (`1a8a910`, `98b3e93`).

**Three results that need a word**

- In `suite-final.txt` the first export check says FAIL because the digits `3150` were found. They are part of the phone's uptime clock (`"up":731501`), not an amount. The check now compares whole numbers and passes on the same package; the second look is in the file.
- "29 messages" in `suite-final.txt` and "29 rows" in `rollback-final.txt` are the lines that fitted on the test display, not the whole history. The app restart was repeated with the whole list: 56 lines before and after. `restart-final.txt` also reads the whole list: 56 lines, then 58 with the two new messages.
- After `adb reboot`, the Android 14 emulator's radio does not reconnect and drops every SMS before Android sees it. The restart test therefore restarts the emulator's radio service. A real phone has no such step.

# Physical-phone acceptance: MS Trading Receiver 007A (QA build)

For the owner, on Windows PowerShell, with your own Android phone connected to the laptop by USB. Nothing here is deployed, bought or exposed to the internet. The phone talks to an **isolated local Worker** (its own database, port 8797) through the USB cable. Your normal Worker on 8787 is not touched.

Nothing below has been run on a physical phone yet. Every AND-PHY result is yours to record.

## What the QA build is

| | QA build (install this) | Production candidate |
|---|---|---|
| File | `C:\Users\naods\Documents\Projects\Masterclass-enrollment\artifacts\mc-integration-007a\MS-Trading-Receiver-007A-QA.apk` | `...\MS-Trading-Receiver-007A-Production-Candidate-UNSIGNED.apk` |
| App id | `et.masterclass.receiver.synthetic` | `et.masterclass.receiver` |
| Signed | Yes, Android debug key of this laptop | **No. Not installable** until signed with a release key |
| Server address | `http://` allowed (for the USB link) | `https://` only |
| Events | Always marked `synthetic`; the Worker refuses them unless `ENVIRONMENT` is local or test | Real |
| Recognised messages | SYNTHETIC test texts from the emulator senders or **from any phone**; the provisional genuine CBE and telebirr formats (unvalidated) | **None** (empty list until genuine formats are approved) |

Requirements: Android 8.0 (API 26) or newer, any processor (no native code). Target API 35. Permissions: receive SMS (asked at runtime), internet, network state; WorkManager adds wake lock, boot completed and foreground service so queued events survive a reboot. The app never asks for READ_SMS and never reads the inbox.

**Privacy note.** Because the QA build contains the provisional genuine CBE and telebirr templates, a real incoming CBE or telebirr credit notification on your phone will be parsed and its fields (amount, last 4 digits of the payer and receiving accounts, transaction number or the hash of the receipt link) sent to the laptop's isolated Worker. Message text, names and balances never leave the phone. Uninstall the QA app when you finish (the app has no unpair button).

## 1. Check the files

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment\artifacts\mc-integration-007a
Get-FileHash .\MS-Trading-Receiver-007A-QA.apk -Algorithm SHA256
Get-Content .\APK-SHA256.txt
```

The two QA hashes must be equal.

## 2. Start the isolated test Worker (laptop)

Terminal 1, once (creates the separate database):

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment\apps\worker
npx wrangler d1 migrations apply DB --local --persist-to .wrangler/state-phone
npx wrangler d1 execute DB --local --persist-to .wrangler/state-phone --file seed/local.sql
```

Then, each session:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment\apps\worker
npx wrangler dev --local --ip 127.0.0.1 --port 8797 --test-scheduled --persist-to .wrangler/state-phone --env-file .dev.vars.example
```

Leave it running. It listens on `127.0.0.1` only. It uses mock Telegram (nothing is sent), test environment rules, receiving accounts `cbe:1234` and `telebirr:5678`, and automatic matching off.

Check it (Terminal 2): `Invoke-WebRequest http://127.0.0.1:8797/health -UseBasicParsing | Select-Object StatusCode`. Expect 200.

## 3. Connect the phone

1. On the phone: Settings > About phone > tap "Build number" seven times. Then Settings > Developer options > USB debugging: on.
2. Connect the USB cable and accept the "Allow USB debugging" prompt on the phone.
3. Terminal 2:

```powershell
$adb = "G:\Android\SDK\platform-tools\adb.exe"
& $adb devices -l
```

Your phone must be listed as `device` (not `unauthorized`). If the emulator is also running, add `-s <serial>` from that list to every command below.

## 4. Install (AND-PHY-01)

Check whether an earlier QA build is installed:

```powershell
& $adb shell pm list packages et.masterclass.receiver
& $adb shell dumpsys package et.masterclass.receiver.synthetic | Select-String versionName
```

Install, keeping data if an earlier QA build from this laptop is present:

```powershell
& $adb install -r "C:\Users\naods\Documents\Projects\Masterclass-enrollment\artifacts\mc-integration-007a\MS-Trading-Receiver-007A-QA.apk"
```

Expect `Success`. `-r` keeps the pairing, the device key and any queued events.

If you see `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, the installed copy was signed by another computer. Uninstalling removes its pairing, its key and any events not yet sent. Do it only if that copy holds nothing you need: `& $adb uninstall et.masterclass.receiver.synthetic`, then install again.

**Without USB:** copy the APK to the phone (cable, cloud drive or email to yourself), open it, and allow "Install unknown apps" for the app you opened it with when Android asks. You still need USB, or the LAN option in section 9, to reach the laptop.

## 5. Link the phone to the laptop

```powershell
& $adb reverse tcp:8797 tcp:8797
& $adb reverse --list
```

On the phone, `http://127.0.0.1:8797` now reaches the laptop's isolated Worker through the cable. The emulator address `10.0.2.2` does **not** work on a physical phone. Repeat `adb reverse` after every reconnect.

## 6. Pair (AND-PHY-02 to 05)

1. Terminal 2, make a one-time code (valid 15 minutes; never commit or share it):

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment
node scripts/local-pair-code.mjs --persist .wrangler/state-phone
```

2. Open "MS Trading Receiver" on the phone (AND-PHY-02).
3. Server address: `http://127.0.0.1:8797`. Code: the 8 characters printed. Tap Pair (AND-PHY-03).
4. Tap "Grant SMS permission" and allow (AND-PHY-04).
5. Tap "Sync now". The status should show a recent successful sync and no error (AND-PHY-05).

Confirm on the laptop:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment\apps\worker
npx wrangler d1 execute DB --local --persist-to .wrangler/state-phone --command "SELECT id, label, status, last_seen_at, last_status FROM devices"
```

## 7. Test messages

**Never send anything that imitates a bank.** The QA build accepts a clearly marked SYNTHETIC text from any phone. From a second phone, send an ordinary SMS to the test phone with exactly this text (change only the reference for each new test; 6 to 32 capital letters or digits):

```
SYNTHETIC CBE: Account ****1234 credited with ETB 3,000.00 from ****0001. Ref QATEST0001.
```

or

```
SYNTHETIC telebirr: You received ETB 3,300.00 from ****0001 to wallet ****5678. Transaction ID QATEST0002.
```

These are reported as **simulated** results: a real SMS was received and processed by the real app, but its content is a test text, not a bank notification.

Genuine notifications: if you receive a real CBE or telebirr credit while paired, the provisional templates may recognise it. Record it as "genuine notification" only together with the matching statement line. A real notification that the app ignores is also a useful result: write down the sender name shown in the Messages app (not the message text) and the app's "last message" status.

See what the Worker recorded:

```powershell
npx wrangler d1 execute DB --local --persist-to .wrangler/state-phone --command "SELECT event_id, provider, reference_norm, amount_minor, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at FROM incoming_credits ORDER BY received_at DESC LIMIT 5"
npx wrangler d1 execute DB --local --persist-to .wrangler/state-phone --command "SELECT at, actor, action FROM audit_log ORDER BY id DESC LIMIT 10"
```

## 8. Checklist

Record PASS, FAIL or NOT RUN with the time and what you saw. "Simulated" means a SYNTHETIC text from your second phone.

| ID | Do this | Expected |
|---|---|---|
| AND-PHY-01 | Install (section 4) | `Success` |
| AND-PHY-02 | Open the app | Status screen, no crash |
| AND-PHY-03 | Pair (section 6) | "Paired"; a `devices` row with status active |
| AND-PHY-04 | Grant SMS permission | Permission shown as granted |
| AND-PHY-05 | Sync now | Last successful sync updates; `last_seen_at` set |
| AND-PHY-06 | Send the SYNTHETIC CBE text | The app's "last message" updates within seconds |
| AND-PHY-07 | Check `incoming_credits` | One row: cbe, `QATEST0001`, 300000, account 1234, payer 0001, template `synthetic-cbe-phone-v1`, synthetic 1 |
| AND-PHY-08 | Check `audit_log` / no 401 in the app | No `unauthorized` error; signature accepted |
| AND-PHY-09 | App status after sync | Queue 0, last sync updated (the phone removes an event only after the Worker acknowledges it) |
| AND-PHY-10 | Same as 07 | The evidence is recorded once |
| AND-PHY-11 | Send a normal personal SMS, e.g. "see you at 5, 3,000 ETB" | Nothing recorded, nothing queued |
| AND-PHY-12 | Send `CBE: Account ****1234 credited with ETB 3,000.00 from ****0001. Ref QATEST0003.` (no SYNTHETIC prefix) | Ignored: nothing recorded |
| AND-PHY-13 | Turn on airplane mode (or turn off Wi-Fi and data) | App shows offline on next sync |
| AND-PHY-14 | While offline, send a SYNTHETIC text with reference `QATEST0004` (the second phone's SMS still arrives once mobile service returns, or keep mobile network on and stop the laptop Worker instead) | "Waiting to upload" shows 1 message |
| AND-PHY-15 | Restore connectivity | Synced automatically within about a minute (retries at 10 s, 20 s, 40 s, then every 60 s); row appears |
| AND-PHY-16 | Ask the second phone to resend the exact same text | A second SMS is a new message: if its reference is the same, the Worker keeps the first credit and answers "duplicate"; one row only |
| AND-PHY-17 | Swipe the app away, reopen | Pairing and status kept |
| AND-PHY-18 | With the app closed, send a SYNTHETIC text (`QATEST0005`) | Recorded without opening the app |
| AND-PHY-19 | Queue one event offline (`QATEST0006`), reboot the phone, reconnect USB, run `adb reverse` again | Event is sent after reboot without opening the app (may take up to the 15-minute periodic sync if no new SMS arrives; "Sync now" sends it at once) |
| AND-PHY-20 | Settings > Apps > MS Trading Receiver > Permissions > SMS: deny | App shows permission required; heartbeat reports it; texts are not received |
| AND-PHY-21 | Grant it again | Texts received again |
| AND-PHY-22 | Tap Sync now | Immediate sync |
| AND-PHY-23 | Stop the laptop Worker (Ctrl+C in Terminal 1) and send a SYNTHETIC text (`QATEST0007`) | "Waiting to upload" shows 1 and a "will retry" message |
| AND-PHY-24 | Start the Worker again (section 2), `adb reverse` again if needed | Event arrives automatically |
| AND-PHY-25 | Inspect `incoming_credits` and the app storage | Only parsed fields; no message text, names or balances |
| AND-PHY-26 | Section 10 | A received credit alone does not enroll or admit anyone |

## 9. Alternative: home Wi-Fi instead of USB

Only on a private network you trust. Start the Worker with `--ip 0.0.0.0` instead of `127.0.0.1`, find the laptop address with `ipconfig` (IPv4 of the Wi-Fi adapter, e.g. `192.168.1.20`), and use `http://192.168.1.20:8797` in the app. Allow port 8797 only on the Private network profile when Windows asks, never Public. Stop the Worker when finished. Every route of this test Worker is then reachable from the Wi-Fi; prefer USB.

## 10. A receiving event alone does not enroll anyone (AND-PHY-26)

With the credit from AND-PHY-07 recorded, nothing is paid, no entitlement exists and no invite is made:

```powershell
npx wrangler d1 execute DB --local --persist-to .wrangler/state-phone --command "SELECT (SELECT count(*) FROM allocations) allocations, (SELECT count(*) FROM entitlements) entitlements, (SELECT count(*) FROM invites) invites"
```

Expect `0 0 0`. A claim with the same reference would go to review (automatic matching is off) and still needs an admin approval.

## 11. Finish

```powershell
& $adb reverse --remove-all
```

Stop the Worker with Ctrl+C. The test database stays in `apps\worker\.wrangler\state-phone` (git-ignored); delete that folder to start fresh. To remove the app, uninstall it from the phone; optionally mark it revoked in the test database: `npx wrangler d1 execute DB --local --persist-to .wrangler/state-phone --command "UPDATE devices SET status = 'revoked' WHERE status = 'active'"`.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `unauthorized` or "revoked or clock wrong; re-pair" | The phone's clock is more than 5 minutes off, or the device was revoked. Set automatic time; pair again with a new code |
| "Offline or unreachable" while USB is connected | Run `adb reverse tcp:8797 tcp:8797` again; check Terminal 1 is running |
| Pairing fails | Code expired (15 min) or used; make a new one. Address must be exactly `http://127.0.0.1:8797` |
| A SYNTHETIC text is not recognised | The text must match exactly, including the full stop at the end and `****` before the digits; some phones change `*` when typing, so paste it |
| Nothing at all arrives on the phone | Check the second phone sent a normal SMS, not RCS chat or iMessage (disable chat features for the test) |

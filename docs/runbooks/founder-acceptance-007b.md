# Founder acceptance guide (MC-INTEGRATION-007B)

For the founder, on Windows PowerShell. Everything here is local and synthetic. No real money is sent and nothing is deployed. Telegram messages go only to the two authorised test accounts and the private test group. The receiving phone recognises only texts that start with `SYNTHETIC`.

Paths used below:

```powershell
$W = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-007b"   # the 007B code (git worktree, branch work/mc-integration-007b)
$M = "C:\Users\naods\Documents\Projects\Masterclass-enrollment"        # your main checkout: secrets files, databases, bridge
$adb = "G:\Android\SDK\platform-tools\adb.exe"
```

## 1. What changed for you

| Area | Before (demo) | Now |
|---|---|---|
| Receipt | Confirm or edit screens, and questions for amount and payer digits | No confirm or edit screens. A clearly read receipt becomes a claim at once ("We have received your payment details…"). The bot asks for the reference **only** when it could not read it with certainty. |
| Test banner | "🧪 TEST BOT…" on every message, in both languages | Shown **once**, at /start, and only in the live-test environment |
| Wording | Developer wording | Your final EN-01..EN-55 texts, English and Amharic |
| Telegram and Android | Separate databases (8788 and 8797), so a credit could never meet a claim | One isolated **unified** Worker (8798) for the bot, the receipt reader and the phone |
| Phone diagnostics | Nothing showed whether an SMS ever reached the app | "Messages checked: N SMS seen · recognised · bank format not recognised", also in admin `/devices` |
| RCS / chat messages | Not seen at all | QA build only: optional notification access as a second channel |
| Affiliate links | Built by hand | Admin `/affiliate_links` prints the link from the active code |
| Commission | Not calculated | 500 ETB per verified Influencer 1 payment, shown in the dashboard and the daily email |

## 2. Start the unified environment (once per session)

Your existing services keep running. The unified Worker uses its own new database, `state-unified`; nothing is merged or copied.

**Terminal 1: unified Worker (port 8798).** The first time only, prepare the database:

```powershell
cd "$W\apps\worker"
npx wrangler d1 migrations apply DB --local --persist-to "$M\apps\worker\.wrangler\state-unified"
npx wrangler d1 execute DB --local --persist-to "$M\apps\worker\.wrangler\state-unified" --file seed/local.sql
```

Then start it each time:

```powershell
cd "$W\apps\worker"
npx wrangler dev --local --ip 127.0.0.1 --port 8798 --test-scheduled --persist-to "$M\apps\worker\.wrangler\state-unified" --env-file "$M\apps\worker\.dev.vars" --env-file "$M\apps\worker\.dev.vars.live"
```

Check it: `Invoke-WebRequest http://127.0.0.1:8798/health -UseBasicParsing | Select-Object StatusCode` should return 200.

**Terminal 2: move the Telegram bridge to 8798.** One bot can only have one bridge.

```powershell
cd $M
npm run telegram:bridge:stop
$env:BRIDGE_WORKER_URL = "http://127.0.0.1:8798"; npm run telegram:bridge
```

Expect `bridge up: @mstrading01bot -> http://127.0.0.1:8798/telegram/webhook`. To go back to the old Worker later: stop the bridge, `Remove-Item Env:BRIDGE_WORKER_URL`, and start it again.

**Terminal 3: a receipt reader for 8798.** Use a second health port so your existing reader on 8790 keeps running.

```powershell
cd $M
npm run receipt:processor -- --worker http://127.0.0.1:8798 --health-port 8791
```

**Phone (USB).** Install the 007B QA build over the old one. `-r` keeps the app's data and its key.

```powershell
& $adb devices
& $adb install -r "$M\artifacts\mc-integration-007b\MS-Trading-Receiver-007B-QA.apk"
& $adb reverse tcp:8798 tcp:8798
```

Get a pairing code for the unified Worker, either with `/paircode` in Telegram (admin account) or with:

```powershell
cd $W; node scripts/local-pair-code.mjs --persist "$M\apps\worker\.wrangler\state-unified"
```

In the app, open Settings and pairing, set the server address to `http://127.0.0.1:8798`, enter the code and tap Pair this phone. **This moves the phone to the unified Worker.** Its old pairing with 8797 stops working. The 8797 records stay as they are, and you can pair back later with a new code from 8797.

The 007B app also works with the old 8797 Worker. Its heartbeat falls back automatically (checked on the emulator). Do not turn on notification access while it is paired with 8797: the old Worker does not understand notification events.

## 3. Acceptance checklist

Record PASS, FAIL or NOT RUN for each step, with the time. Customer steps use the second account (1418141322). Admin steps use your account (477462298).

| # | Do | Expect |
|---|---|---|
| F-01 | Customer: `/start` | One test notice (EN and AM), then the bilingual welcome with English and አማርኛ buttons. The notice does not repeat on later messages. |
| F-02 | Choose English, answer the source question with M_S Trading, tap Register Now | The fee, 3,300 ETB, shows once. Only one price ever appears. |
| F-03 | Submit Receipt → CBE → tap **Enter Reference Manually** → type `QATEST0101` | "We have received your payment details. Your payment is being verified." No amount or payer question. |
| F-04 | From a second phone, text the receiving phone: `SYNTHETIC CBE: Account ****1234 credited with ETB 3,300.00 from ****0001. Ref QATEST0101.` | Within seconds the app shows a new "Last recognized payment message", and "Messages checked" goes up by 1 seen and 1 recognised. |
| F-05 | Admin: `/devices` | Your phone, a recent contact, SMS permission granted, and the "messages seen … recognised …" counts |
| F-06 | Admin: `/pending`, then `/claim <id>` | The claim is in review: auto-match is off, the payer is not bound, and the credit is synthetic. The credit QATEST0101 for 3,300 ETB is shown. |
| F-07 | Admin: `/approve <claimId> founder acceptance F-07 (synthetic)` | Allocated. The customer gets the invitation to the **private test group** (EN-31). |
| F-08 | Customer: `/status`, then `/access` | Status says confirmed. `/access` shows the same link again (EN-32); no second link is created. |
| F-09 | Customer (new account or a new test): send a **screenshot** of a receipt | If the reader is sure of the reference, the claim is created at once (EN-24). If not, it asks only for the reference (EN-20); type it, and the claim is created. Neither path shows a confirm or edit screen. |
| F-10 | Send an unsupported file (for example a .txt) | EN-47 with [Send Another Receipt] [Enter Reference Manually] |
| F-11 | Repeat F-01 to F-03 in አማርኛ | The same steps in your Amharic wording. The test notice appears once. |
| F-12 | Customer: change language in the middle of a step (`/language`) | The step continues in the new language; nothing is lost. |
| F-13 | Text the receiving phone an ordinary message, for example "hello" | Counted as seen and ignored. No event and no alert. |
| F-14 | Text the same `SYNTHETIC CBE` line a second time | No second credit. The app uploads it and the Worker marks it "corroborated". |
| F-15 | (Optional, only if your messages arrive as chat/RCS) In the app, tap Notification access (test build) and allow it | "Notification access: On". A SYNTHETIC text arriving as a chat message is then recognised, and counted under notifications. |
| F-16 | Admin: `/affiliate_links` | `https://t.me/mstrading01bot?start=ref_CREATOR`. CREATOR is the **synthetic** test code; the real Influencer 1 code is still your decision. |
| F-17 | Open that link with a fresh test account and register | Fee 3,000 ETB. Influencer 1 attribution. |
| F-18 | Dashboard: `node scripts/dashboard-login.mjs --user 477462298 --persist "$M\apps\worker\.wrangler\state-unified" --base http://127.0.0.1:8798 --vars "$M\apps\worker\.dev.vars"` (run in `$W`) | The Overview shows Affiliate commission. After an approved Influencer 1 payment: commission 500 ETB, company share 2,500 ETB. |

Never text anything that imitates a bank. A message without the `SYNTHETIC` prefix from an unknown number is ignored by design.

## 4. Reading the phone counters

| What you see | Meaning | What to do |
|---|---|---|
| 0 SMS seen after you sent a text | No SMS broadcast reached the app. Usually the message came as RCS (chat), or SMS permission is missing. | Check permission. Turn off chat features for that conversation, or use F-15. |
| Seen goes up, recognised stays 0, "bank format not recognised" goes up | The message came from a bank sender but did not match an approved format | Expected for genuine bank texts. Genuine formats are not approved yet. |
| Seen and ignored go up | Not a payment message (or a SYNTHETIC text typed with a difference) | Paste the exact SYNTHETIC line |
| Recognised goes up but "Waiting to upload" stays above 0 | The phone cannot reach the Worker | Check `adb reverse tcp:8798 tcp:8798` and Terminal 1 |

## 5. Stop

Press Ctrl+C in Terminals 1 and 3, then run `npm run telegram:bridge:stop` in Terminal 2. To return to your previous setup, start the bridge without `BRIDGE_WORKER_URL`.

## 6. What this does not prove

Synthetic texts and fictional receipts prove only that the system behaves correctly. They do not prove that genuine CBE or telebirr messages are recognised, that a payer owns the account, or that money arrived. Genuine formats, payer verification, production signing and payment policy remain open (see the 007B report, section J).

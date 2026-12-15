# Telegram local testing (controlled live tests)

For the owner. Runs the real bot `@mstrading01bot` against a Worker on your PC, with no public URL, tunnel or deployment. Commands are for Windows PowerShell, run from the repository root unless a step says otherwise.

**Rules for every live session**
- Use only a **dedicated private test group**. Never use the real masterclass group.
- Only accounts listed in `TELEGRAM_TEST_USER_IDS` are processed. The bridge confirms and drops updates from anyone else without forwarding them.
- Payment collection stays off (`PAYMENT_FLOW_ENABLED=false`). Test entitlements are synthetic and live only in the separate live-test database.
- Never paste the bot token into a command, chat, screenshot or tracked file. It belongs in `apps/worker/.dev.vars` only.

## Three separate configurations

| Purpose | How it runs | Telegram | Database |
|---|---|---|---|
| Mock regression (automated) | `npm test` | in-process mock; no network | in-memory |
| Local mock demo / Android receiver | `npm run dev` (port 8787) | `TELEGRAM_MODE=mock` from `.dev.vars` | `apps/worker/.wrangler/state` |
| **Controlled live test** | `npm run dev:live` (port 8788) + bridge | `TELEGRAM_MODE=live` from `.dev.vars.live` | `apps/worker/.wrangler/state-live` |
| Future production | Cloudflare deploy with `wrangler secret put` (not set up; release gate D10) | webhook | Cloudflare D1 |

`.dev.vars` holds the token and webhook secret and stays untracked. `.dev.vars.live` holds only non-secret overrides and is loaded after `.dev.vars`. Both are git-ignored; check with `git check-ignore -v apps/worker/.dev.vars apps/worker/.dev.vars.live`.

## 0. Status (updated MC-INTEGRATION-006A, 2026-12-14)

Prepared offline. **No live scenario has been run** (L1–L36 all NOT RUN). MC-OVERNIGHT-002 added migration 0005 (receipt lease tokens, per-visitor rate limits): run `npm run db:migrate:live` before starting the live-test Worker, or receipt scenarios fail with `poll failed: HTTP 500`. It also refined the wording (shorter language-change prompt, localized receipt status words, fee-based amount example, a check prompt for references OCR may have misread). MC-INTEGRATION-005B changed the bot again: bilingual welcome and saved language, button-driven navigation, and receipts sent as photos or PDFs inside Telegram (read by the local receipt processor). See `docs/architecture/telegram-language-management.md` and `docs/architecture/native-telegram-receipt-processing.md`. `apps/worker/.dev.vars.live` contains:
- Test group: `-1005742914896` ("Test1").
- Admin: `477462298` (@Nadoom360).
- Test-user allowlist: `477462298,1418141322` (set in MC-INTEGRATION-006A, WO-108).
- Second test account `1418141322` (@Tsionasegidd) is an **ordinary customer**: it is not in `ADMIN_TELEGRAM_IDS` and not in `DASHBOARD_VIEWER_IDS`. `node scripts/telegram-check.mjs --config` reports "second test participant configured" (evidence: `docs/evidence/mc-integration-006a/telegram/config-check.txt`). The mock test `tests/e2e/test-accounts.test.ts` checks this exact pair: the secondary account is refused 17 admin and dashboard commands, and the primary keeps admin rights.

### Two-account test matrix (WO-108)

| Role in L-table | Account | Rights | Used for |
|---|---|---|---|
| **A** (admin) | 477462298 @Nadoom360 | admin, dashboard | approvals, rejections, lookups, `/paircode`, `/dashboard`, revocation; also acts as customer **P** where a scenario needs two customers (L25–L28) |
| **S** (secondary) | 1418141322 @Tsionasegidd | ordinary customer only | every scenario that needs a non-admin: **P** in L1–L5, L9–L24, L30, L33 (denied `/dashboard`); **Q** in L3, L26, L31 |

Constraints with only two accounts:
- "Fresh account" scenarios (L1, L3, L6) can each be run once per account on a given live-test database. S is fresh now; 477462298 already exists in `state-live`. For a second fresh run, either use a third account or (owner decision) delete `apps/worker/.wrangler/state-live` as described in section 4.
- L6–L7 (affiliate link) need a fresh account: run them with S **instead of** L1–L2 if the affiliate path is the priority, or after a fresh live-test database.
- L26 and L31 use A as P (the invite owner) and S as Q (the intruder).
- Never add 1418141322 to `ADMIN_TELEGRAM_IDS` or `DASHBOARD_VIEWER_IDS`.

Check the configuration at any time, offline. It sends nothing to Telegram and prints no token, secret or ID:
```powershell
node scripts/telegram-check.mjs --config
```

## 1. One-time setup

1. **Webhook secret.** In `apps/worker/.dev.vars`, set `TELEGRAM_WEBHOOK_SECRET` to a random value of 16 or more characters. Generate one with:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   ```
   Then restart any Worker that is already running, because it reads `.dev.vars` only at startup.
2. **Verify the bot.** This is read-only and prints no token:
   ```powershell
   npm run telegram:check
   ```
   Expected: `API connectivity: OK`, `Bot username: @mstrading01bot`, `Webhook set: no`. If a webhook is set, **stop**: polling cannot run while it is set, and it must not be deleted without your decision.
3. **Create the private test group.** In Telegram: New Group → add `@mstrading01bot` → open the group settings → Administrators → add the bot with **Invite users via link** enabled. That permission is needed to create links and approve join requests. Make the group private.
4. **Collect the IDs.** Message the bot from every test account (send `/start`), post any message in the test group, then run:
   ```powershell
   node scripts/telegram-check.mjs --recent
   ```
   It lists user IDs and the group ID (starts with `-100`). It does not consume the updates and prints no message text.
5. **Create the live overrides** and fill in the IDs:
   ```powershell
   Copy-Item apps/worker/.dev.vars.live.example apps/worker/.dev.vars.live
   notepad apps/worker/.dev.vars.live
   ```
   - `MASTERCLASS_CHAT_ID`: the test group ID.
   - `ADMIN_TELEGRAM_IDS`: the owner's test admin ID.
   - `TELEGRAM_TEST_USER_IDS`: the admin plus each test participant, comma-separated with no spaces, for example `477462298,<second id>`. Include at least one second account, for the forwarding and authorization tests.
   - The admin and group are already filled in. Add the second participant's ID, then run `node scripts/telegram-check.mjs --config` again.
6. **Optional, for the registration and receipt scenarios (L11–L29).** Register Now and Submit Receipt need `PAYMENT_FLOW_ENABLED=true` in `apps/worker/.dev.vars.live`; with `false` the bot answers "Enrollment is not open yet". In this isolated live-test Worker it only lets test accounts type a **synthetic** reference into `state-live`; no money moves and nothing is charged. Turning it on is your decision; leave it `false` to run only the language, attribution, admin and access scenarios. Also set `INFLUENCER_2_NAME` and, if you have them, `PAYMENT_INSTRUCTIONS` (test wording only) and `SUPPORT_CONTACT`.
7. **Receipt processor token (native receipts, L13–L24).** Add a random value of 32 or more characters as `RECEIPT_PROCESSOR_TOKEN` in `apps/worker/.dev.vars` (the processor reads it from there; it is never printed):
   ```powershell
   node -e "console.log('RECEIPT_PROCESSOR_TOKEN=' + require('crypto').randomBytes(24).toString('hex'))"
   ```
   Paste the printed line into `.dev.vars` with Notepad. Without it the bot still works and offers manual reference entry only.
8. **Synthetic receipt files for the receipt scenarios.** Keep them outside the repository (they are banner-marked test files, not receipts):
   ```powershell
   node services/receipt-processor/cli.mjs --write-fixtures $env:USERPROFILE\Desktop\ms-synthetic-receipts
   ```
   Send them to the bot from the test phone (save them to the phone first, or use Telegram Desktop).
9. **Create the live-test database.** This is separate from your normal local database:
   ```powershell
   npm run db:migrate:live
   npm run db:seed:live
   ```

## 2. Start and stop

Run each in its own PowerShell window, from the repository root, in this order.

Terminal 1, the live-test Worker (first time only: `npm run db:migrate:live` and `npm run db:seed:live`; after pulling, run `npm run db:migrate:live` again; migrations 0004 and 0005 are needed):
```powershell
npm run dev:live
```
Wait for `Ready on http://127.0.0.1:8788`. Stop it with `Ctrl+C`.

Terminal 2, the receipt processor (only for receipt scenarios; one instance at a time):
```powershell
npm run receipt:processor -- --worker http://127.0.0.1:8788   # token comes from apps/worker/.dev.vars (dev:live loads it too); do not pass --vars .dev.vars.live
```
Wait for `receipt processor polling http://127.0.0.1:8788`. Health check from any terminal: `Invoke-RestMethod http://127.0.0.1:8790/health`. Stop it with `Ctrl+C` (it finishes the current receipt first). It uses about 70 MB idle plus a reader child of about 220–390 MB per receipt (measured in MC-OVERNIGHT-002; the child is replaced past 450 MB).

Terminal 3, the polling bridge (one instance at a time):
```powershell
npm run telegram:bridge
```
Wait for `bridge up: @mstrading01bot -> http://127.0.0.1:8788/telegram/webhook; N test user(s)`.

To stop the bridge, press `Ctrl+C` in its terminal, or run this from any terminal:
```powershell
npm run telegram:bridge:stop
```
It exits within about 2 seconds and prints `bridge stopped cleanly`.

Shut down in reverse order: bridge, processor, Worker.

Bridge and processor logs never show message text, tokens, references or amounts: the bridge shows the update number, type and the last three digits of the user ID; the processor shows the first characters of the job ID, the file kind, the number of fields found and the time taken.

## 2a. Troubleshooting: `/start` gets no reply

Work down this list; most cases are the first three.

| Check | How | Fix |
|---|---|---|
| Worker not running | Terminal 1 shows `Ready on http://127.0.0.1:8788`; `Invoke-RestMethod http://127.0.0.1:8788/health` returns `ok` | Start `npm run dev:live` |
| Bridge not running | Terminal 3 shows `bridge up…` and a line per update | Start `npm run telegram:bridge` |
| Your account is not on the allowlist | The bridge logs the update as dropped; since 007D the Worker also refuses it (`telegram update refused` in Terminal 1) | Add your ID to `TELEGRAM_TEST_USER_IDS` in `.dev.vars.live`, restart the Worker and the bridge. A malformed list (letter, `;`, trailing comma) refuses everyone; admin `/health` says so |
| Wrong bot token | `npm run telegram:check` says the token is missing or not valid | Fix `TELEGRAM_BOT_TOKEN` in `.dev.vars`; restart everything |
| Webhook secret mismatch | Bridge: `rejected the webhook secret (403)` | The Worker started before you changed `.dev.vars`; restart the Worker |
| A webhook is set on the bot | Bridge refuses to start: `webhook is set`; `npm run telegram:check` shows `Webhook set: yes` | Stop. Do not delete it without the owner's decision |
| Two pollers | Bridge: `Another bridge is running` or `409` | Stop the other copy (`npm run telegram:bridge:stop`), or the other program polling this bot |
| Wrong Worker address | Bridge banner shows a different port | The bridge targets 8788 by default; start the live Worker, not `npm run dev` (8787) |
| Old buttons | Tapping a button on a message older than 7 days shows "This option is no longer available" | Send `/start` for a fresh message |

Receipt-specific:

| Symptom | Cause | Fix |
|---|---|---|
| "Receipt processing is temporarily unavailable" right after sending a receipt | Processor not running, or it has not polled in the last 2 minutes | Start terminal 2; wait for its first poll; tap **Try Again** |
| Processor: `receipt routes off (404…)` | The Worker has no `RECEIPT_PROCESSOR_TOKEN` (32+ characters) | Add it to `.dev.vars` (setup step 7), restart the Worker |
| Processor: `token rejected (401)` then exits | The processor and Worker read different tokens | Both read `apps/worker/.dev.vars`; make sure no `RECEIPT_PROCESSOR_TOKEN` environment variable overrides it in the processor window |
| Processor: `Another receipt processor is running` | Health port 8790 is taken | Close the other processor window |
| "Receipt received" but no details after a minute | Processor busy or stalled | Check its log; after 3 minutes the job times out and the customer is told processing is unavailable |

## 3. Live test scenarios

Accounts: **A** = admin (477462298), **P** = first test participant, **Q** = second test participant. With the two configured accounts, see the matrix in section 0: S (1418141322) plays P or Q, and A plays P only where two customers are needed. Reset a test account between runs only by using a different account; there is no customer reset command. Expected texts are quoted from `docs/localization/telegram-message-catalog-en.md` / `-am.md`; check the Amharic renders correctly on the phone.

| # | Action | Expected result |
|---|---|---|
| L1 | P (never used the bot) sends `/start` | The bilingual welcome exactly as in the catalogue (W00), with two equal buttons **[🇪🇹 አማርኛ] [English]**. No price, no question, no discount |
| L2 | P taps **English** | "Welcome to M_S Trading! … How did you hear about our masterclass?" with **exactly two buttons**: the Influencer 2 name and **M_S Trading**. No price |
| L3 | Q (fresh) taps **🇪🇹 አማርኛ** | The same question in Amharic (M07), Ethiopic text renders correctly, same two buttons |
| L4 | P sends `/start` again | No language picker; the question again in English |
| L5 | P sends `/help`, taps **Change Language**, taps **🇪🇹 አማርኛ**; then sends `/language` and taps **English** | Picker appears; "የቋንቋ ምርጫዎ ወደ አማርኛ ተቀይሯል።" followed by the same step in Amharic; then "Your language has been updated to English." and the same step in English |
| L6 | A fresh account opens `https://t.me/mstrading01bot?start=ref_CREATOR`, taps Start, picks a language | Picker first (no fee). Then M01: "Your enrollment fee is **3,000 ETB**." No question. 3,300 never shown |
| L7 | That account changes language twice; A sends `/participant <id>` | Fee stays 3,000 ETB; admin sees Influencer 1, affiliate link |
| L8 | A fresh account opens a link with `ref_NOPE` | Picker, then "We could not recognize that link. How did you hear about our masterclass?" and the two buttons. No discount from the link |
| L9 | P taps **M_S Trading**, then taps it again, then types `hello` | "Thank you!" (toast) and "Your enrollment fee is **3,300 ETB**."; second tap: "We have already received your answer…"; `hello`: "Sorry, I did not understand that…" with menu buttons |
| L10 | Q answers **Influencer 2** | "Your enrollment fee is **3,000 ETB**." |
| L11 | P taps **Register Now**; later sends `/start` | M02 with masked enrollment ID and 3,300 ETB, buttons Payment Information / Submit Receipt / Contact Support; `/start` shows the same state, no question |
| L12 | P taps **Payment Information** | The configured test payment text plus "Never share your PIN, password or one-time verification code." |
| L13 | P taps **Submit Receipt**, then **CBE** | "Which payment service did you use?" [CBE] [telebirr] [Cancel]; then the receipt request with the privacy line and [Enter Reference Manually] [Cancel] |
| L14 | P sends `synthetic-telebirr-3300.jpg` as a **photo** after choosing telebirr (processor running) | "Receipt received. We are reading the payment details." then within about 5 s the details: telebirr, reference ending 0042, 3,300 ETB, [Confirm] [Edit Details] [Send Another Receipt] |
| L15 | P taps **Confirm**, enters 4 digits when asked, then taps **Check Status** | M05 asks for 4 digits (this receipt has no account suffix); M06 "We have received your payment details…"; status N05. **Never "verified"** at this stage |
| L16 | A second account: send `synthetic-cbe-3000.png`, tap **Edit Details → Amount**, type `2,500`, tap **Confirm** | Details update to 2,500 ETB; Confirm shows the amount-mismatch message (proposed P17); nothing submitted |
| L17 | Send `synthetic-cbe-3000.pdf` as a **file** | Details from the PDF text layer; reference ending 001A, QR agrees |
| L18 | Send `synthetic-telebirr-3300-scanned.pdf`; then the same PNG once as photo, once as file | Scanned PDF is OCR-read (a character of the reference may be misread: correct it with Edit Details); both photo and file forms are read |
| L19 | Send any `.txt` or `.zip` file, then `synthetic-protected.pdf` | "We could not open this file…" (N11) both times; nothing else happens |
| L20 | Stop the processor (Ctrl+C); wait 2 minutes; send a receipt; start the processor; tap **Try Again** and resend | N12 "temporarily unavailable" with [Try Again] [Enter Reference Manually]; after restart the receipt is read |
| L21 | Tap **Enter Reference Manually**, type `FT26LIVE0001`, then `4821` | Reference accepted, digits asked, M06 |
| L22 | Send a receipt and tap **Cancel** before the details arrive | "The current step has been cancelled…"; **no** details message arrives later |
| L23 | Send a receipt and immediately change language with `/language` | "We are still reading…" in the new language; the details arrive in the new language |
| L24 | Send the same file twice quickly, then once more after the details | Second: "We are still reading your previous receipt…"; third: the same details again without a new read |
| L25 | A: `/claim <id>`, then `/approve_statement <id> live test synthetic approval`; run `Invoke-WebRequest "http://127.0.0.1:8788/__scheduled?cron=*/5+*+*+*+*"` | The customer gets M30 in their language with a **[Join Masterclass]** button and the expiry in Addis Ababa time |
| L26 | Q opens P's invite link and requests to join | Declined; Q not admitted |
| L27 | P taps **Join Masterclass** and requests to join; then `/start` | Approved; P in the test group; `/start` shows M33 "Welcome back! …joined the masterclass community." |
| L28 | P (after leaving) taps **Community Access** / `/access` twice within 10 minutes | "A new personal invitation is on its way." then "An invitation was sent recently…" |
| L29 | A: `/reject <id> live test rejection` for another account's claim | That customer receives N07 in their current language with [Submit Receipt Again] [Contact Support] |
| L30 | P sends `/health` and `/paircode`; A forwards one of A's own `/paircode` messages; A sends `/stats` in the test group | P: "Sorry, I did not understand that…" (audited `admin_denied`); forward: "Forwarded messages are not processed…"; group: no reply |
| L31 | Grant Q (`node scripts/telegram-live-grant.mjs <Q id>`, run the scheduled URL); A: `/revoke_access <Q enrollment id> live test revocation`; Q uses the link and taps **Community Access** | Q's join declined; "Your masterclass access is not active…" |
| L32 | Remove the bot's "Invite users via link" permission; grant a tester; run the scheduled URL after each wait | Invite creation retried (2, 4, 8, 16 min); after the 5th failure the admin gets an alert with `/retry <id>`. Restore the permission |
| L33 | A sends `/dashboard`, opens the link **on the PC**, signs in; opens Marketing | Test accounts under Influencer 1 (link), Influencer 2 or M_S Trading as answered; accounts that only picked a language are under "Not yet attributed"; P sending `/dashboard` gets "Sorry, I did not understand that…" |
| L34 | Run the scheduled URL after 00:05 Addis time; open Influencer reporting in the dashboard | One daily report for the previous Addis day, delivery marked **SIMULATED** (no email is sent) |
| L35 | Stop the Worker while the bridge runs; P sends `/start`; restart the Worker and the bridge | Bridge stops after bounded retries; after restart P's `/start` is answered once |
| L36 | Owner action: set the BotFather menu to the ten commands in `docs/architecture/telegram-first-enrollment.md`, then open the menu in P's chat | Exactly `/start /masterclass /register /pay /status /access /cancel /support /help /language`. Closes MC-TG-002 |

Removing an already-joined member is a manual chat-owner action (policy Q40). The bot does not kick members.

## 4. After testing

1. Stop the bridge, then the processor, then the Worker.
2. Optionally remove the bot from the test group.
3. The live-test data stays in `apps/worker/.wrangler/state-live`. Delete that folder only if you want a fresh live-test database; it never affects `apps/worker/.wrangler/state`.
4. Delete the synthetic receipt files from the phone and the Desktop folder.
5. Write the results of L1–L36 into the next report. Do not mark unexecuted scenarios as passed.

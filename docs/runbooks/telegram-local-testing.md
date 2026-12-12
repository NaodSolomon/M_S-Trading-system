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

## 0. Status (MC-INTEGRATION-004, 2026-12-12)

Prepared offline. **No live scenario has been run yet** (L1–L22 all NOT RUN). `apps/worker/.dev.vars.live` now contains:
- Test group: `-1005742914896` ("Test1").
- Admin: `477462298` (@Nadoom360).
- Test-user allowlist: `477462298` only.

A second test participant is still missing, so the forwarding and authorization scenarios (L10, L14, L15) cannot run yet.

Check the configuration at any time, offline. It sends nothing to Telegram and prints no token, secret or ID:
```powershell
node scripts/telegram-check.mjs --config
```
Today it reports one missing item: `second test participant configured`.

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
6. **Create the live-test database.** This is separate from your normal local database:
   ```powershell
   npm run db:migrate:live
   npm run db:seed:live
   ```

## 2. Start and stop

Terminal 1, the live-test Worker:
```powershell
npm run dev:live
```
Wait for `Ready on http://127.0.0.1:8788`. Stop it with `Ctrl+C`.

Terminal 2, the polling bridge (one instance at a time):
```powershell
npm run telegram:bridge
```
Wait for `bridge up: @mstrading01bot -> http://127.0.0.1:8788/telegram/webhook; N test user(s)`.

To stop the bridge, press `Ctrl+C` in its terminal, or run this from any terminal:
```powershell
npm run telegram:bridge:stop
```
It exits within about 2 seconds and prints `bridge stopped cleanly`.

Bridge log lines show only the update number, the update type or command name, and the last three digits of the user ID. If the bridge stops with an error, read the last line:

| Message | Meaning |
|---|---|
| `Another bridge is running` | A second copy was started. |
| `webhook is set` | Polling is blocked; ask the owner. Nothing was deleted. |
| `409` | Another program is polling this bot. |
| `rejected the webhook secret (403)` | The Worker and bridge use different `.dev.vars`; restart the Worker. |
| `Worker unreachable; stopping` | Start the Worker first. Unconfirmed updates are re-delivered on the next start, and the Worker ignores duplicates. |

## 3. Live test scenarios

Record the actual result of each one (pass, fail, or not run). "A" is the admin account, "P" the test participant, "Q" a second test participant.

| # | Who / action | Expected |
|---|---|---|
| L1 | P sends `/start` (no link, first time) | "Welcome to M_S Trading.", then the question "How did you hear about our Trading Masterclass?" with five buttons: Influencer 1, Influencer 2, M_S Trading advertisements, Friend or recommendation, Other / Not sure. The influencer names stay placeholders until `INFLUENCER_1_NAME` and `INFLUENCER_2_NAME` are set |
| L2 | Q (a fresh account) opens `https://t.me/mstrading01bot?start=ref_CREATOR` and taps Start | "Referral code CREATOR recognised" (the seed's synthetic code). **No question.** "Your enrollment fee: 3,000 ETB (includes the 300 ETB partner discount)" |
| L3 | A fresh account opens a link with `ref_NOPE` | "That referral link is not valid, so no referral was recorded.", then the source question. The link gives no discount |
| L4 | P sends `/status`, `/help`, `/support`, `/xyz`, then plain text | No enrollment yet; customer help only; support guidance; "Unknown command."; "I only understand commands." |
| L5 | A sends `/help`, `/health`, `/stats` | Admin help plus customer commands; health with `Telegram mode: live`; stats |
| L6 | P sends `/health` and `/paircode` | "Unknown command." Audited as `admin_denied`; nothing disclosed |
| L7 | A forwards one of A's own `/paircode` messages back to the bot | "Forwarded messages are not processed." No code is created |
| L8 | A sends `/stats` **in the test group** | No reply in the group |
| L9 | Grant P a synthetic entitlement: `node scripts/telegram-live-grant.mjs <P id>`, then `Invoke-WebRequest "http://127.0.0.1:8788/__scheduled?cron=*/5+*+*+*+*"` | P receives "M_S Trading: your enrollment is confirmed…" with a personal join link (24 h) |
| L10 | Q opens P's link and requests to join | Declined. Q is not admitted |
| L11 | P opens the link and requests to join | Approved; P is in the test group; link revoked afterwards. `/status` shows "admitted" |
| L12 | P opens the same link again (after leaving the group) | Declined (link consumed) |
| L13 | A sends `/participant <P id>`, then `/enrollment <id shown>` | Enrollment `[paid] 3,300 ETB direct`, claim list (none), access state |
| L14 | Grant Q (`telegram-live-grant.mjs <Q id>`, run the scheduled URL); A sends `/revoke_access <Q enrollment id> live test revocation`; Q then uses the link | Access revoked; Q's request declined; Q's `/link` reply: "No active enrollment" |
| L15 | Within 10 minutes of a link, Q sends `/link` twice | Second reply: "A link was issued recently…" (cooldown) |
| L16 | Remove the bot's "Invite users via link" permission; grant a new tester; run the scheduled URL | Invite creation fails and is retried with backoff (2, 4, 8, 16 min). Locally nothing runs on a timer, so re-run the scheduled URL after each wait. After the 5th failure the item is `failed` and the admin gets an alert with `/retry <id>`. Restore the permission afterwards |
| L17 | Stop the Worker (`Ctrl+C` in terminal 1) while the bridge runs; P sends `/start`; restart the Worker | Bridge logs forward failures and stops after bounded retries. Restart the bridge: P's `/start` is answered once |
| L18 | Stop the bridge with `npm run telegram:bridge:stop` | `bridge stopped cleanly`; no lock file left in `apps/worker/.wrangler/telegram-bridge/` |
| L19 | P (from L1) taps "M_S Trading advertisements", then taps it again, then sends `/start` again | First tap: "Thank you, recorded." and a fee of 3,300 ETB. Second tap: changes nothing. `/start` again: no question |
| L20 | A fresh account answers "Influencer 2" | Fee 3,000 ETB (partner discount). Admin `/participant <id>` shows the source as Influencer 2, self-reported |
| L21 | A sends `/dashboard` in the private chat, opens the link in a browser **on the PC** (it points to 127.0.0.1:8788, which a phone cannot reach) and presses Sign in; then opens the same link again; P sends `/dashboard` | A's dashboard opens (read-only). The reused link is refused. P gets "Unknown command." |
| L22 | A sends `/correct_source <P id> organic customer corrected their answer` | The source changes and an audit entry is written. The existing enrollment price is **not** changed |

Removing an already-joined member is a manual chat-owner action (policy Q40). The bot does not kick members.

## 4. After testing

1. Stop the bridge, then the Worker.
2. Optionally remove the bot from the test group.
3. The live-test data stays in `apps/worker/.wrangler/state-live`. Delete that folder only if you want a fresh live-test database; it never affects `apps/worker/.wrangler/state`.
4. Write the results of L1–L18 into the next report. Do not mark unexecuted scenarios as passed.

# Telegram configuration runbook (MC-TELEGRAM-FINAL-001)

This covers the command menus, the presentation mode, the About content and the checks after a change. Every command below runs from the repository root in PowerShell. Nothing here sets a webhook, deploys, changes a secret or touches D1. Those steps belong to the deployment chat.

## 1. Configuration names

| Name | Values | Effect | Staging today |
|---|---|---|---|
| `PRESENTATION_MODE` (new) | unset / `qa` / `demo` | Wording only, on the non-production **live** bot. `demo` shows the restricted-demonstration disclosure at `/start` instead of the TEST BOT notice. Any other value means `qa`. Ignored in production, and `/health` lists it there as ignored. | unset (`qa`) |
| `ENVIRONMENT` | `test` / `production` / `local` | `production` removes every test notice and the tester gate. **Never set it to production just to hide the notice.** | `test` |
| `TELEGRAM_MODE` | `live` / `mock` / `disabled` | Notices appear only with `live` outside production | `live` |
| `TELEGRAM_TEST_USER_IDS` | comma-separated user ids | Read only by the local polling bridge (`npm run dev:live`). The Worker ignores it: every Telegram user may use the customer commands (D-81). | not set on the cloud Worker |
| `ADMIN_TELEGRAM_IDS` | user ids | `/health` and the admin commands; admin command menu | admin test account |
| `DASHBOARD_VIEWER_IDS`, `DASHBOARD_ROLES` | user ids / `id:role` | `/dashboard` | as configured |
| `SUPPORT_CONTACT` | text | Contact shown by `/support` (EN-41). Unset: EN-42 official-channel fallback. **Not** the Grade 12 username from the About copy. | unset |
| `SUPPORT_TICKETS_ENABLED` | `true` / unset | `/support` opens a ticket conversation | false |
| `PAYMENT_FLOW_ENABLED`, `AUTO_MATCH_*`, `ALLOW_SYNTHETIC_EVENTS`, `EMAIL_MODE`, `MASTERCLASS_CHAT_ID` | — | Release gates, unchanged by this batch | off / empty |

No database migration and no new secret.

## 2. Presentation mode

**Internal QA** (default, current staging): leave `PRESENTATION_MODE` unset.

**Restricted client demonstration:** set the plain variable `PRESENTATION_MODE` to `demo` in the staging Worker configuration. Use the `vars` block of `apps/worker/wrangler.staging.jsonc`, or `.dev.vars.live` for the local live bot. Keep `ENVIRONMENT=test`, the tester list, and the payment, auto-match and synthetic gates off. Then:
- Listed testers see, once at `/start`, in English and Amharic: "RESTRICTED DEMONSTRATION: real enrollment and payments are not available in this bot. Do not send any money."
- No other message carries a notice. Register and payment answer EN-09 "Registration is not open at the moment", because the payment flow is off.
- Before the demonstration, brief the participants that this is a restricted demonstration. The disclosure at `/start` is the in-bot record.

**Reverse:** remove the variable, or set it to `qa`.

**Commercial production:** `ENVIRONMENT=production`. No notice is shown and `PRESENTATION_MODE` is ignored. Production also requires the open release gates (founder decision register CD-09, CD-12, and the 007-series blockers).

## 3. Command menus

The founder can edit the descriptions in `scripts/telegram-commands.json`. The Amharic entries stay unregistered until all three are marked `"am_approved": true`.

```powershell
# Dry run (default): prints the menus, contacts nobody. Use the real admin ids.
npm run telegram:commands -- --admins <adminId1>,<adminId2>
```

Expected output:
- **default:** `/start`, `/status`, `/help`.
- **each admin chat:** `/start`, `/status`, `/help`, `/dashboard`, `/health`.

Applying the menus is **not authorized in this batch.** When it is, it uses `TELEGRAM_BOT_TOKEN` from `apps/worker/.dev.vars`, which must be the token of the bot being configured:

```powershell
npm run telegram:commands -- --admins <adminIds> --apply              # sets only menus that differ; refuses to replace a different existing menu
npm run telegram:commands -- --admins <adminIds> --apply --overwrite  # only after reviewing a founder-entered menu
```

Running it again is safe: unchanged menus report `unchanged`. A menu entered in BotFather that differs is reported as `refused` and left alone, unless `--overwrite` is given. The admin menu goes to each admin's private chat (`scope: chat`), so customers never see `/dashboard` or `/health`. Seeing a command never authorizes it.

**Remove the menus** later (authorized only): call Telegram's `deleteMyCommands` for the same scopes, or set them in BotFather.

## 4. About content

See `docs/content/masterclass/README.md`. In short: save `about.en.txt` (or the corrected `about.am.txt`) as UTF-8, then run:

```powershell
node scripts/about-content.mjs
npm run verify
```

## 5. Checks after a change

```powershell
npm run verify                      # secrets, localization, lint, types, tests, Worker build
npm run l10n:catalog                # regenerate the review catalogues after editing messages.ts
npm run telegram:commands -- --admins <adminIds>   # dry run of the menus
```

In the bot, as a listed tester:
- `/start` shows the notice that matches the presentation mode.
- `/help` buttons match the state (`docs/architecture/telegram-conversation-final.md` §4).
- `/about` shows the full text with the buttons under the last part.
- As admin, `/health` shows `Presentation: qa` or `Presentation: demo`.

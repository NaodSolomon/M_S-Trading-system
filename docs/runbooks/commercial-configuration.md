# Commercial configuration, private group and activation (MC-FINAL-CONFIG-002)

Owner-operated. Nothing here was run. Every value marked **OWNER** is supplied by the founder or client; none is invented here. Wrangler commands start with the block at the top of `cloudflare-staging-deployment.md` (Set-Location to the Worker folder, Test-Path, `--config`); production uses its own file and `--config ".\wrangler.production.jsonc"`.

## 1. Settings (actual variable names)

| Name | Controlled acceptance (staging) | Commercial operation | Source |
|---|---|---|---|
| `ENVIRONMENT` | `test` (keep: it is the staging isolation) | `production` | fixed |
| `TELEGRAM_MODE` | `live` | `live` | fixed |
| `TELEGRAM_BOT_USERNAME` | `mstrading1bot` | the production bot's username | OWNER |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (32+) | secrets | secrets (production bot) | OWNER |
| `ADMIN_TELEGRAM_IDS` | numeric ids | numeric ids | OWNER (secret) |
| `DASHBOARD_VIEWER_IDS` / `DASHBOARD_ROLES` | optional | optional | OWNER (secret) |
| `PUBLIC_BASE_URL` | staging Worker URL | production Worker URL | OWNER |
| Campaign prices (database) | reference 330000, M_S Trading 315000, Kmoney 300000, Bertemios 300000 | same | see `final-configuration.md` |
| `SUPPORT_CONTACT` | `@M_STrading_MASTERCLASS, @M_STrading2` | same | confirmed |
| `SUPPORT_TICKETS_ENABLED` | `false` | `false` | confirmed |
| `MASTERCLASS_VIDEO_FILE_ID` | from `/videoid` | from `/videoid` in the production bot (file ids are per bot) | OWNER |
| `MASTERCLASS_VIDEO_PUBLIC` | `false` | `true` only if public distribution is approved | OWNER decision |
| `MASTERCLASS_CHAT_ID` | test group `-100…` | the client's private group `-100…` | OWNER (section 3) |
| `MERCHANT_SMS_SENDERS` | empty, or the verified sender ids as `ID:cbe,ID:telebirr` | the verified sender ids | OWNER (from the merchant phone, with consent) |
| `RECEIVING_ACCOUNTS` | `cbe:<last4>,telebirr:<last4>` | same | OWNER (private) |
| `PAYMENT_INSTRUCTIONS`, `PAYMENT_INSTRUCTIONS_AM` | private text | private text | OWNER (private) |
| `PAYMENT_FLOW_ENABLED` | `false` until acceptance of payments | `false` until section 5 is complete, then `true` | OWNER decision |
| `AUTO_MATCH_CBE_ENABLED`, `AUTO_MATCH_TELEBIRR_ENABLED` | `false` | `false` until genuine templates are approved and tested; runtime switch `/automatch on\|off` | OWNER decision |
| `ALLOWED_TEMPLATES` | empty | empty until templates are approved | fixed |
| `ALLOW_SYNTHETIC_EVENTS` | `false` | `false` (ignored in production anyway) | fixed |
| `DEMO_RESET_ON_START` | `true` only during demonstrations | `false` (ignored in production anyway) | fixed |
| `RECEIPT_PROCESSOR_TOKEN` (32+) | secret, same value on the processor | secret | OWNER |
| Processor `MANAGED_OCR` (processor.env) | unset (local OCR only) | `mistral` **only** after the written privacy authorization (checks P1..P6 in `mistral-ocr-acceptance.md`), plus `MISTRAL_API_KEY` and the daily/monthly limits | OWNER decision |
| `INFLUENCER_PROGRAM_ENABLED` | `false` | `false`; `true` only when the client works with an influencer again (`payment-live-recovery-039.md`, part C) | FOUNDER decision D-127 |
| `INFLUENCER_1_NAME`, `INFLUENCER_2_NAME` | `Kmoney`, `Bertemios` | same | confirmed |
| `INFLUENCER_1_EMAIL` | the founder's own address | `kennayoseph@gmail.com` (secret) | confirmed |
| `EMAIL_TEST_RECIPIENT` | the founder's own address (only for a live email test) | **absent** | fixed |
| `EMAIL_MODE`, `EMAIL_LIVE_ENABLED`, `RESEND_API_KEY`, `EMAIL_FROM` | `mock` / `false` | `resend` / `true`, key (secret), a sender on a domain verified in Resend | OWNER |
| `INFLUENCER_REPORT_ENABLED` | `false` | `true` | fixed |
| Cron triggers | none | `* * * * *` (every minute: 120-second attempt deadline, outbox) and `5 21 * * *` (daily report 00:05 Addis time) | in the production template |
| `REFERENCE_REDEMPTION`, `MANUAL_APPROVAL_OVERRIDE` | `false`, `false` | `false`, `false` until the genuine acceptance in `automatic-payment-approval.md`; then `true`, `false` | Automatic approval switches (MC-FINAL-OCR-011B); the override is emergency-only |

Commercial hygiene: `/health` lists "Remove staging-only settings" if `EMAIL_TEST_RECIPIENT`, `DEMO_RESET_ON_START=true` or `ALLOW_SYNTHETIC_EVENTS=true` are left in a production Worker (they are ignored there, but should not be present). Mock email shows as "Disabled (simulation only)" in `/health` and "Simulated" in the dashboard Operations, never as sent.

## 2. Presentation and runtime in commercial operation
The dashboard sign-in page carries no preview or payment-status chip in any environment. Payment collection status is shown in the dashboard Operations section and in `/health`. A "Test data" notice appears on the analytics page only when recorded verified payments really are test payments. The production Android flavor has no synthetic templates, no test channel and no test labels (all are compiled only into the synthetic flavor), so APK 0.4.0 is unchanged. No development command exists in any menu or handler (tested).

## 3. Private masterclass group (the bot is `@mstrading1bot`)
1. **Create** a private group in Telegram and convert it to a supergroup if it is not one (Group settings > Group type: Private; make sure it has no public @username). Join requests are what the bot uses: it creates one link per paying customer with "approve new members" (`creates_join_request`). Never create a public or unrestricted link.
2. **Add the bot as administrator:** group > Administrators > Add administrator > `@mstrading1bot`. Give only **Invite users via link** (needed to create and revoke the personal links and to approve join requests). Leave everything else off.
3. **Group id:** open the group in Telegram Web; the number after `#` is `-<digits>`; the group id is `-100` followed by those digits (for example web URL `#-1234567890` gives `-1001234567890`).
4. **Verify (read-only, changes nothing).** With the bot's token in `apps/worker/.dev.vars` (never pasted anywhere else):
```powershell
Set-Location "C:\Users\naods\Documents\Projects\Masterclass-enrollment-final-release"
node scripts/telegram-check.mjs --group -1001234567890
```
It prints OK/FAIL for: id form, supergroup, private, the bot is administrator, may invite users, the webhook is set and subscribes to `chat_join_request` (or has no filter). The group id is masked in the output.
5. **Configure:** set `MASTERCLASS_CHAT_ID` in the untracked config and deploy. `/health` then no longer lists "Masterclass private group".
6. **Join-request subscription:** the webhook registration in the staging runbook lists `allowed_updates` = message, callback_query, chat_join_request; step 4 confirms it from Telegram's side.
7. **Test the identity-bound invitation** with two Telegram accounts you control, an administrator-approved synthetic enrollment in staging (never a commercial group): customer A is verified by `/approve_statement`; A taps Community Access, opens the personal link and requests to join: approved. Customer B opens A's link: **not approved** (left pending, audited). A reuses the consumed link: refused. An expired link (24 h) is refused; A taps Community Access again for a new one.
8. **Refund or revoked access:** `/refund <enrollmentId> <reason>` or `/revoke_access <enrollmentId> <reason>`: the entitlement is revoked, open links are revoked, and later join requests are refused. A registered customer, a submitted receipt or an accepted SMS candidate never grants access: only your approval of a matched payment creates the entitlement (tested).

## 4. Commercial activation sequence
1. Finish acceptance on staging (menu, `/health`, video, prices, group test, report test email to yourself with `EMAIL_TEST_RECIPIENT`).
2. Production Worker from `wrangler.production.example.jsonc`: new D1 database, migrations `0001`..`0011` (`production-deployment.md`), production campaign seed with the real affiliate code and dates, secrets, `ENVIRONMENT=production`, no `EMAIL_TEST_RECIPIENT`, `DEMO_RESET_ON_START=false`.
3. Set the production webhook, command menu (`node scripts/telegram-commands.mjs --admins <ID> --apply`), `MASTERCLASS_CHAT_ID`, `MASTERCLASS_VIDEO_FILE_ID`.
4. Install the receiver APK on the merchant phone (consent first); approve genuine CBE and Telebirr templates from real messages; set `MERCHANT_SMS_SENDERS`; keep automatic matching off at first.
5. Resend: verify the sender domain, set the key and `EMAIL_FROM`, then `EMAIL_MODE=resend`, `EMAIL_LIVE_ENABLED=true`, `INFLUENCER_1_EMAIL`.
6. Only after section 5 below is resolved: `PAYMENT_FLOW_ENABLED=true`, then (separately, later) `AUTO_MATCH_*` and `/automatch on`.

## 5. Telegram payment-platform compliance: unresolved, must be settled before enabling collection
Telegram's Bot Developer Terms and Bot Payments documentation say that digital goods and services sold in a bot must use Telegram Stars (currency XTR) and may not be processed through third-party payment providers; non-compliant bots can be made inaccessible in store versions of Telegram or be terminated from the Bot Platform. Telegram follows Apple's and Google's definitions of digital goods. A live online masterclass with access to a private Telegram group is very likely a digital service. This system collects the fee **outside Telegram** (CBE bank transfer, Telebirr) and the bot asks for a receipt reference, which is not a Telegram payment provider, but it is a sale conducted inside the bot. Whether that is permitted is **not settled by this repository**: it needs the founder's written decision (and legal or Telegram-support advice) before `PAYMENT_FLOW_ENABLED=true`. Options to evaluate, none implemented: sell outside the bot and let the bot only verify and admit; use Telegram Stars; or obtain Telegram's written confirmation. Also confirm Ethiopian rules for online payments, the privacy notice for SMS capture and for Mistral processing, and tax or invoicing requirements. Sources: https://core.telegram.org/bots/payments-stars and https://telegram.org/tos/bot-developers.

## 6. Still owner-supplied
Production bot token and username, administrator ids, group id, video file id and public decision, merchant sender ids and genuine templates, receiving accounts and instructions, Mistral authorization, Resend domain and key, real Kmoney affiliate code, campaign dates, final wording approvals, the Grade 12 extra discount amount, and the compliance decision in section 5.

# Production deployment runbook

**Do not run any of this without separate written authorization from the owner.** Production deployment has not
been authorized. Payment collection, automatic matching and email stay off until their release gates pass (§12).
Never paste a secret into chat, into a file in the repository or into a command line that gets logged.
`wrangler secret put` prompts for the value.

## Target architecture (selected by the owner, 2026-12-14)

Dedicated to this project, not shared with any other:

| Part | Service | Recurring cost (checked 2026-12-14) |
|---|---|---|
| Worker (bot webhook, dashboard, processor and device API, crons) | Cloudflare **Workers Paid** | $5.00/month minimum |
| Database (system of record) | Cloudflare **D1**: one production and one staging database | Included in Workers Paid at this volume |
| Receipt processor | **OVHcloud VPS-1**, Ubuntu 24.04 x86-64, Docker | $5.35/month (no commitment) + $0.50 Standard backup option |
| Daily Influencer 1 email | **Resend Free** | $0 (needs a verified domain, about $11.17/year for a .com) |
| Monitoring | UptimeRobot Free, healthchecks.io Free, Workers Logs | $0 |
| Android receiver | Client's Samsung Galaxy M13 | none |

Budget check (15 USD/month, 45 USD for the first three months): `docs/research/production-hosting-cost-analysis.md`
§7. Architecture and reasons: `docs/architecture/production-deployment.md`.

## 0. Before you start (owner)

- [ ] Release authorization recorded in `docs/decisions/REGISTER.md`.
- [ ] A card or PayPal account that works for foreign USD charges, in the account holder's own name.
- [ ] Licensed logo in place of the watermarked one (MC-BRAND-001).
- [ ] Two bots from BotFather: the **production** bot and a separate **staging** bot. Keep both tokens in a password
      manager.
- [ ] Node 22 and the repository on the owner's PC (`npm ci` done). All `npx wrangler` commands run in `apps/worker`.

## 1. Cloudflare account, Workers Paid and spend alerts

1. Create the Cloudflare account. Turn on two-factor authentication. On the PC, run `npx wrangler login`.
2. Subscribe to **Workers Paid** from the Workers & Pages section of the dashboard. It costs $5/month per account and
   includes, each month: 10 million requests, 30 million CPU milliseconds, 25 billion D1 rows read, 50 million D1 rows
   written and 5 GB of D1 storage. Overage prices are in the cost analysis. Payment: Visa, Mastercard, American Express,
   Discover, UnionPay, PayPal, Apple Pay, Google Pay or Link. Prepaid and gift cards may be refused.
3. **Spend alerts (email only, no blocking):**
   - Billing → Billable Usage: a **budget alert** at $2 of usage-based spend. This is on top of the $5 subscription.
     Alerts are checked daily and never pause anything.
   - Billing → Spend Management: you can add a Workers **email alert**. Do **not** set a Workers spending *limit*
     (usage block) for now. When reached, a limit stops every Worker on the account, and with it the bot. A limit set
     from the dashboard also has no email recipient until one is added with the `cf` CLI
     (https://developers.cloudflare.com/billing/manage/spend-management/).

## 2. One config file, two environments

Copy the template once. The copy is ignored by git:

```powershell
cd apps/worker
copy wrangler.production.example.jsonc wrangler.production.jsonc
```

Leave the top level as production. Then add a `staging` environment **inside** the same file, just before the final
`}`. Wrangler names it `ms-trading-enrollment-staging`. `vars` and `d1_databases` are not inherited, so they are
repeated in full:

```jsonc
  ,"env": {
    "staging": {
      "d1_databases": [
        { "binding": "DB", "database_name": "ms-trading-enrollment-staging", "database_id": "REPLACE_WITH_STAGING_D1_ID", "migrations_dir": "migrations" }
      ],
      "triggers": { "crons": ["*/5 * * * *", "5 21 * * *"] },
      "vars": {
        "ENVIRONMENT": "test",            // dashboard shows "SYNTHETIC TEST ENVIRONMENT"; never real customers here
        "TELEGRAM_MODE": "live",
        "PAYMENT_FLOW_ENABLED": "false",
        "AUTO_MATCH_CBE_ENABLED": "false",
        "AUTO_MATCH_TELEBIRR_ENABLED": "false",
        "ALLOWED_TEMPLATES": "",
        "RECEIVING_ACCOUNTS": "",
        "PUBLIC_BASE_URL": "https://ms-trading-enrollment-staging.REPLACE_ACCOUNT.workers.dev",
        "INFLUENCER_REPORT_ENABLED": "true",
        "EMAIL_MODE": "mock",
        "EMAIL_LIVE_ENABLED": "false",
        "EMAIL_FROM": ""
      }
    }
  }
```

Rules:
- Every command for staging adds `--env staging`. Commands without it act on **production**.
- Staging uses its own bot, D1 database, webhook secret and processor token. Never reuse production values there.
- Staging must never hold real customer data or genuine receiving accounts.
- `ALLOW_SYNTHETIC_EVENTS` stays unset in production. The code refuses synthetic data there in any case, because
  `ENVIRONMENT=production`.

## 3. D1 databases and migrations

Create both databases. `weur` (Western Europe) is a location hint, close to Telegram's servers. Cloudflare does not
guarantee the hint (https://developers.cloudflare.com/d1/configuration/data-location/).

```powershell
npx wrangler d1 create ms-trading-enrollment --location=weur            # copy database_id into the top-level d1_databases
npx wrangler d1 create ms-trading-enrollment-staging --location=weur    # copy database_id into env.staging
```

First migration, staging first:

```powershell
npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc --env staging
npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc
npx wrangler d1 migrations list DB --remote --config wrangler.production.jsonc      # "No migrations to apply"
```

**The campaign (007C).** Migrations 0008 (Bertemios price column) and 0009 (support tables) are part of the set above.
Then create the campaign and Kmoney's affiliate row from the template, after replacing every `REPLACE_…` value
(opening and closing times, Kmoney's affiliate code: none of them is known yet, MC-CFG-002):

```powershell
copy seed\production-campaign.example.sql seed\production-campaign.sql   # git-ignored copy; edit the REPLACE_ values
npx wrangler d1 execute DB --remote --config wrangler.production.jsonc --env staging --file seed/production-campaign.sql
npx wrangler d1 execute DB --remote --config wrangler.production.jsonc --file seed/production-campaign.sql
```

It sets "2027 The Elite Circle Masterclass" with 330000 / 300000 (Kmoney) / 315000 (Bertemios) minor units.

**Every later migration** (migrations are additive; never edit one that is already applied):
1. Export production and note the time (`docs/runbooks/backup-and-recovery.md`, "Before every migration").
2. Apply to staging, deploy the new code to staging, and test it.
3. Apply to production, then deploy production immediately. The new code expects the new schema.

## 4. Secrets

Each command prompts for its value. Run the set once for production, and once more with `--env staging` (using the
staging values):

```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN       --config wrangler.production.jsonc
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET  --config wrangler.production.jsonc   # 32+ random characters
npx wrangler secret put RECEIPT_PROCESSOR_TOKEN  --config wrangler.production.jsonc   # 32+ random characters
npx wrangler secret put ADMIN_TELEGRAM_IDS       --config wrangler.production.jsonc   # comma-separated numeric IDs
npx wrangler secret put DASHBOARD_VIEWER_IDS     --config wrangler.production.jsonc   # client viewer IDs (Decision D-22)
npx wrangler secret put DASHBOARD_ROLES          --config wrangler.production.jsonc   # optional (007C): id:role,… with owner|finance|support|viewer
npx wrangler secret list --config wrangler.production.jsonc                           # names only, never values
```

To make a random value for the two 32-character secrets, run
`node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`. Paste the output straight into the
prompt. It contains only letters, digits, `-` and `_`, which Telegram allows in a webhook secret. `RESEND_API_KEY` and
`INFLUENCER_1_EMAIL` come later, only with email approval (§8).

## 5. Deploy, and Cron Triggers

Fill `PUBLIC_BASE_URL` and the other `REPLACE_` values. Leave every release-gate flag `"false"` (§12).

```powershell
npx wrangler deploy --config wrangler.production.jsonc --dry-run --outdir ../../dist/worker-prod   # build check
npx wrangler deploy --config wrangler.production.jsonc --env staging                              # staging first
npx wrangler deploy --config wrangler.production.jsonc                                            # production
```

Check: `https://<worker>.workers.dev/health` returns `{"ok":true}`. In a private chat with the bot, an admin's
`/health` command lists any missing configuration.

**Cron Triggers** deploy with the Worker, from `triggers.crons`. There is no separate step:
- `*/5 * * * *`: outbox, matching safety net, report catch-up.
- `5 21 * * *`: 00:05 Addis time. Cron times are UTC. This one runs the daily Influencer 1 report.

Confirm both appear under the Worker's Settings → Triggers in the dashboard. Workers Paid allows 1,000 per account,
and cron runs are billed as ordinary requests and CPU time. The staging Worker runs the same crons, which costs a few
thousand requests a month. To stop staging crons, set `"crons": []` in `env.staging` and redeploy staging.

## 6. Telegram webhook

There is no script for this on purpose: it changes a live bot. Do it once for the production bot with the production
Worker URL, and once for the staging bot with the staging URL. Send one request from the owner's machine, with the
token read from a prompt (PowerShell 7):

```powershell
$token  = Read-Host 'Bot token' -AsSecureString | ConvertFrom-SecureString -AsPlainText
$secret = Read-Host 'Webhook secret (same as the Worker secret)' -AsSecureString | ConvertFrom-SecureString -AsPlainText
$body = @{ url = 'https://<worker>.workers.dev/telegram/webhook'; secret_token = $secret; allowed_updates = @('message','callback_query','chat_join_request'); drop_pending_updates = $true } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setWebhook" -ContentType 'application/json' -Body $body
(Invoke-RestMethod "https://api.telegram.org/bot$token/getWebhookInfo").result | Select-Object pending_update_count, last_error_message, allowed_updates
Remove-Variable token, secret
```

`allowed_updates` must contain exactly `message`, `callback_query` and `chat_join_request`. Without
`callback_query`, the questionnaire buttons are silently dropped (MC-DOC-001). `npm run telegram:check` reports
whether a webhook is set without printing its URL. Stop the local polling bridge first: Telegram allows a webhook or
polling, not both.

## 7. Receipt processor (OVHcloud VPS-1)

Follow `docs/runbooks/ovhcloud-vps-deployment.md`, from ordering to monitoring. In short: Ubuntu 24.04, SSH keys only,
ufw allowing only SSH in, unattended upgrades, Docker from Docker's repository. Then run
`deploy/receipt-processor/compose.yaml` unchanged (4 GB RAM, default memory settings), with:

- `RECEIPT_WORKER_URL` = the production Worker URL;
- `RECEIPT_PROCESSOR_TOKEN` in `processor.env` (mode 600), the same value as the Worker secret.

No inbound application port is opened. For staging receipt tests, run the processor on the owner's PC against the
staging URL (`docs/runbooks/receipt-processor-local-testing.md`). Alternatively, unpack a second copy in its own folder
on the VPS with the staging URL and token. Two containers at 1 GB each fit in 4 GB.

## 8. Email (later, separately approved)

Follow `docs/runbooks/email-production-configuration.md`. Until then, `EMAIL_MODE` stays `disabled` in production;
reports are still generated and wait as `pending`. The one-off owner-authorized test send is described in
`docs/runbooks/email-live-acceptance.md`. Resend Free facts (checked 2026-12-14):

- 3,000 emails/month and 100/day. That is plenty: about 30 a month are needed. Data retention is 30 days.
- The shared `onboarding@resend.dev` sender only reaches the Resend account owner's own address. To email the
  influencer you need a **verified domain** (SPF and DKIM DNS records). If you verify a subdomain such as
  `mail.<domain>`, the sender must use that subdomain.
- Use a key with **sending access**, limited to that domain. A sending-only key cannot read delivery status (the API
  answers 401). Check deliveries in the Resend dashboard, or with a separate full-access key that never goes into the
  Worker.

## 9. Dashboard access

- Viewer Telegram IDs go in the `DASHBOARD_VIEWER_IDS` secret.
- Roles (007C): admins are `owner` and viewers are `viewer` unless `DASHBOARD_ROLES` says otherwise, for example
  `111:finance,222:support`. Finance and viewer see analytics only; support sees only Customer Support; only owner
  sees both. The server enforces this on every route.
- Customer Support appears only with `SUPPORT_TICKETS_ENABLED="true"` (keep `"false"` until the support staff are
  named and the support wording is approved, MC-SUP-001).
- A viewer sends `/dashboard` to the bot in a private chat, then opens the single-use link within 10 minutes. Sessions
  last 8 hours.
- To remove access, update the secret without that ID. The viewer's next request is refused.

## 10. Android receiver (Samsung Galaxy M13)

**Production endpoint.** The production flavour (`et.masterclass.receiver`) accepts only `https://`. At pairing,
enter the production `PUBLIC_BASE_URL` (for example `https://ms-trading-enrollment.<account>.workers.dev`). Its template
allowlist is **empty** until genuine CBE/telebirr evidence is approved, so it parses nothing yet. That is expected.

**Release signing.** Signing keys never go into the repository.

```powershell
# Once: create the release key. Keep it offline with a backup: losing it means the app can never be updated in place.
keytool -genkeypair -v -keystore ms-trading-release.jks -alias receiver -keyalg RSA -keysize 3072 -validity 10000
cd apps/android-receiver
./gradlew :app:assembleProductionRelease
# Sign the unsigned APK (build-tools in the Android SDK):
zipalign -p -f 4 app/build/outputs/apk/production/release/app-production-release-unsigned.apk receiver-aligned.apk
apksigner sign --ks ..\..\..\ms-trading-release.jks --ks-key-alias receiver --out receiver-release.apk receiver-aligned.apk
apksigner verify --print-certs receiver-release.apk
```

Use the existing runbooks rather than copies of them:

| Step | Where |
|---|---|
| Installation on the M13 and pairing (`/paircode` from an admin listed in `ADMIN_TELEGRAM_IDS`) | `docs/runbooks/samsung-m13-client-acceptance.md` §2, which builds on `docs/runbooks/physical-device-testing.md` §3 |
| SMS permission (RECEIVE_SMS only, no READ_SMS) | Granted at first start. Shown on the app's Details rows and in the admin `/health` output ("SMS permission granted / MISSING") |
| Background sync (Battery "Unrestricted", never-sleeping apps, background data) | `samsung-m13-client-acceptance.md` §3 |
| Connectivity recovery: retries at 10 s, 20 s, 40 s, then every 60 s for about an hour, then every 15 minutes | `apps/android-receiver/README.md` ("Sync recovery") |
| Device replacement or loss: `/revoke_device <id>`, then `/paircode` on the new phone | `samsung-m13-client-acceptance.md` §5–§6 and `docs/runbooks/backup-and-recovery.md` |

A release-signed app has a different signature from the debug builds. Uninstall the debug build on that phone first.
Uninstalling deletes its pairing, so pair again afterwards.

## 11. Monitoring, usage and billing

- **UptimeRobot (free):** an HTTP monitor on `https://<worker>.workers.dev/health`, every 5 minutes.
- **healthchecks.io (free):** the processor heartbeat cron on the VPS (`ovhcloud-vps-deployment.md` §12).
- **Workers Logs** (observability is on in the template): errors and CPU time per request. The Worker logs error
  messages only, never request bodies. Live view: `npx wrangler tail --config wrangler.production.jsonc`.
- **Usage, weekly for the first month:** the Worker's Metrics tab in the dashboard (requests, CPU time) and the D1
  database's Metrics tab (rows read and written, storage). Expected traffic: the processor's idle polling is about
  1.3 million requests/month (one poll every 2 s). Crons add about 8,700. Staging adds its own polls when a staging
  processor runs. All of this is far below the 10 million included. CPU time has not been measured on Cloudflare yet:
  read it in Workers Logs during the first week.
- **Billing:** Billing → Billable Usage shows usage-based charges for the current period. The budget alert from §1
  emails you if they pass $2.
- **Daily:** the dashboard Operations page shows the receiver's last contact, the receipt reader's last poll, reviews
  waiting, the email status and failed access operations.

## 12. Release gates: flags that stay off

Until the owner's release decision is recorded in `docs/decisions/REGISTER.md` (gates listed in
`docs/architecture/production-deployment.md`), the production config keeps:

| Setting | Value until release | Opens |
|---|---|---|
| `PAYMENT_FLOW_ENABLED` | `"false"` | Payment collection |
| `AUTO_MATCH_CBE_ENABLED`, `AUTO_MATCH_TELEBIRR_ENABLED` | `"false"` | Automatic matching |
| `ALLOWED_TEMPLATES` | `""` | Genuine SMS templates (also empty in the Android production flavour) |
| `RECEIVING_ACCOUNTS` | `"cbe:2065,telebirr:8269"` (007C, provisional) | Founder-supplied accounts. Not yet seen in a genuine SMS: confirm the suffix format with the first genuine credit (MC-AND-005) |
| `SUPPORT_TICKETS_ENABLED` | `"false"` | Two-way support (needs staff ids and approved wording) |
| `PAYMENT_INSTRUCTIONS`, `PAYMENT_INSTRUCTIONS_AM` | the official merchant details (007C) | Shown only to registered customers, and registering needs `PAYMENT_FLOW_ENABLED`; the Amharic labels await approval |
| `EMAIL_MODE` / `EMAIL_LIVE_ENABLED` | `"disabled"` / `"false"` | Real report email (separate email approval) |
| `ALLOW_SYNTHETIC_EVENTS` | unset | Never in production |
| `ENVIRONMENT` | `"production"` | Keeps synthetic data refused |

The unit test `tests/unit/production-config.test.ts` checks that the template keeps these values. Your own
`wrangler.production.jsonc` is not tested, so compare it with the template before each deploy.

## 13. Backups

D1 is the system of record. Time Travel keeps 30 days on Workers Paid at no extra cost. Take a weekly
`wrangler d1 export` and an extra one before each migration. Steps and restore: `docs/runbooks/backup-and-recovery.md`.
The VPS holds nothing to back up.

## 14. Rollback

| What | How |
|---|---|
| Worker code | `npx wrangler rollback --config wrangler.production.jsonc` (previous version), or redeploy an earlier commit |
| A feature flag | Set it back to `"false"` in `wrangler.production.jsonc` and deploy |
| Database | Migrations are additive. To restore data, use D1 Time Travel (`docs/runbooks/backup-and-recovery.md`) |
| Processor | Retag the previous image and recreate the container (`ovhcloud-vps-deployment.md` §13) |
| Webhook | `deleteWebhook` (same request pattern as §6) stops updates reaching the Worker |
| Android app | Install the previous signed APK over the current one (same key; a lower `versionCode` needs an uninstall and re-pairing) |

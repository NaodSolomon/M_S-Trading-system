# Production deployment runbook

**Do not run any of this without separate written authorization from the owner** (production deployment is not
authorized in MC-OVERNIGHT-002). Payment collection, automatic matching and email stay off until their release gates
pass. Never paste a secret into chat, a file in the repository or a command line that is logged. `wrangler secret put`
prompts for the value.

Architecture and reasons: `docs/architecture/production-deployment.md`.

## 0. Before you start (owner)

- [ ] Release authorization recorded in `docs/decisions/REGISTER.md`.
- [ ] Cloudflare account (Workers Paid recommended), logged in with `npx wrangler login`.
- [ ] A Linux VM with Docker: 2 GB RAM recommended. You need SSH access, and the firewall must allow only SSH in.
- [ ] Licensed logo in place of the watermarked one (MC-BRAND-001).
- [ ] Production bot token from BotFather, held in a password manager.

## 1. Worker and database

```powershell
cd apps/worker
copy wrangler.production.example.jsonc wrangler.production.jsonc   # ignored by git
npx wrangler d1 create ms-trading-enrollment                        # copy the printed database_id into wrangler.production.jsonc
npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc
```

Fill `PUBLIC_BASE_URL` and the other `REPLACE_` values. Leave the release-gate flags `"false"`.

Secrets (each prompts for its value):

```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN --config wrangler.production.jsonc
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET --config wrangler.production.jsonc   # 32+ random characters
npx wrangler secret put RECEIPT_PROCESSOR_TOKEN --config wrangler.production.jsonc   # 32+ random characters
npx wrangler secret put ADMIN_TELEGRAM_IDS --config wrangler.production.jsonc        # comma-separated numeric IDs
npx wrangler secret put DASHBOARD_VIEWER_IDS --config wrangler.production.jsonc      # client viewer IDs (Decision D-22)
```

A random value for the two 32-character secrets:
`node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`. Paste it straight into the prompt.

Build check, then deploy:

```powershell
npx wrangler deploy --config wrangler.production.jsonc --dry-run --outdir ../../dist/worker-prod
npx wrangler deploy --config wrangler.production.jsonc
```

Check: `https://<worker>.workers.dev/health` returns `{"ok":true}`. In a private chat with the bot, an admin's
`/health` command lists the missing configuration.

## 2. Telegram webhook

There is no script for this on purpose: it changes the live bot. One request from the owner's machine, with the token
read from a prompt:

```powershell
$token  = Read-Host 'Bot token' -AsSecureString | ConvertFrom-SecureString -AsPlainText
$secret = Read-Host 'Webhook secret (same as the Worker secret)' -AsSecureString | ConvertFrom-SecureString -AsPlainText
$body = @{ url = 'https://<worker>.workers.dev/telegram/webhook'; secret_token = $secret; allowed_updates = @('message','callback_query','chat_join_request'); drop_pending_updates = $true } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setWebhook" -ContentType 'application/json' -Body $body
Remove-Variable token, secret
```

(`ConvertFrom-SecureString -AsPlainText` needs PowerShell 7.) Verify with `npm run telegram:check`; it reports
whether a webhook is set without printing its URL. Stop the local polling bridge first: Telegram allows only a webhook
or polling, not both.

## 3. Receipt processor VM

On the VM (Debian/Ubuntu with Docker Engine and the compose plugin):

```bash
git clone <repository> ms-trading && cd ms-trading            # or copy a release archive
cp deploy/receipt-processor/.env.example deploy/receipt-processor/.env                # set RECEIPT_WORKER_URL
cp deploy/receipt-processor/processor.env.example deploy/receipt-processor/processor.env
chmod 600 deploy/receipt-processor/processor.env               # put RECEIPT_PROCESSOR_TOKEN in it
docker compose -f deploy/receipt-processor/compose.yaml up -d --build
docker compose -f deploy/receipt-processor/compose.yaml ps        # STATUS should become "healthy"
docker compose -f deploy/receipt-processor/compose.yaml logs --tail 20
```

The log shows `receipt processor polling https://…`. It never prints the token or receipt values. On a 1 GB VM, set
`mem_limit: 768m` in `compose.yaml` and `RECEIPT_RECYCLE_MB=350` in `processor.env`, and add 1 GB of swap.

Updating: `git pull` (or a new archive), then the same `up -d --build`. Docker sends SIGTERM and waits up to 75 s, so
the current receipt finishes first.

## 4. Email (later, separately approved)

Follow `docs/runbooks/email-production-configuration.md`. Until then `EMAIL_MODE` stays `disabled`. Reports are still
generated and wait as `pending`.

## 5. Dashboard access

- Viewer Telegram IDs go in the `DASHBOARD_VIEWER_IDS` secret.
- A viewer sends `/dashboard` to the bot in a private chat, then opens the single-use link within 10 minutes. Sessions
  last 8 hours.
- To remove access, update the secret without that ID; the next request is refused.

## 6. Android receiver release build

The production flavour (`et.masterclass.receiver`) talks only over HTTPS and has an **empty** template allowlist
until genuine evidence is approved. Signing keys never go into the repository.

```powershell
# Once: create the release key, kept offline with a backup (losing it means the app cannot be updated in place).
keytool -genkeypair -v -keystore ms-trading-release.jks -alias receiver -keyalg RSA -keysize 3072 -validity 10000
cd apps/android-receiver
./gradlew :app:assembleProductionRelease
# Sign the unsigned APK (build-tools in the Android SDK):
zipalign -p -f 4 app/build/outputs/apk/production/release/app-production-release-unsigned.apk receiver-aligned.apk
apksigner sign --ks ..\..\..\ms-trading-release.jks --ks-key-alias receiver --out receiver-release.apk receiver-aligned.apk
apksigner verify --print-certs receiver-release.apk
```

Install on the client phone and pair it with `docs/runbooks/samsung-m13-client-acceptance.md`. A release-signed app is
a different signature from the debug builds: uninstall the debug build on that phone first. That deletes its pairing,
so pair again.

## 7. Monitoring

- UptimeRobot (free): HTTP monitor on `https://<worker>.workers.dev/health`, every 5 minutes.
- healthchecks.io (free): optionally add a cron job on the VM, such as
  `*/5 * * * * docker inspect -f '{{.State.Health.Status}}' <container> | grep -q healthy && curl -fsS https://hc-ping.com/<uuid>`.
- Workers Logs (observability is enabled in the template): errors and CPU time per request. The Worker logs error
  messages only, never request bodies.
- Daily: the dashboard Operations page shows the receiver's last contact, reviews waiting, the email status and
  failed access operations.

## 8. Rollback

| What | How |
|---|---|
| Worker code | `npx wrangler rollback --config wrangler.production.jsonc` (previous version), or redeploy an earlier commit |
| A feature flag | Set it back to `"false"` in `wrangler.production.jsonc` and deploy |
| Database | Migrations are additive. To restore data, use D1 Time Travel (`docs/runbooks/backup-and-recovery.md`) |
| Processor | `git checkout <previous tag>` on the VM, then `docker compose ... up -d --build` |
| Webhook | `deleteWebhook` (same request pattern as §2) stops updates reaching the Worker |
| Android app | Install the previous signed APK over it (same key, lower `versionCode` needs an uninstall) |

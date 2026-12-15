# Cloudflare staging deployment: Phase A (MC-INTEGRATION-007D)

Owner-operated. Nothing here was run by the developer. Each step is marked:

- **READ-ONLY**: changes nothing.
- **LOCAL**: changes files or git on this PC only.
- **CLOUD**: changes Cloudflare or Telegram.

Every Wrangler command passes `--config .\wrangler.staging.jsonc` and runs from the staging Worker folder. Wrangler looks for the file relative to the current folder: from any other folder (for example `C:\Users\naods`) it fails with `ENOENT`. Without `--config` it reads `wrangler.jsonc` (the local config). Do not drop either.

**Start every PowerShell window with this block** (it stops if the file is not there; it needs no new environment, credentials or Worker):

```powershell
Set-Location "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker"

if (-not (Test-Path ".\wrangler.staging.jsonc")) {
    throw "Staging configuration file not found"
}

npx wrangler tail --config ".\wrangler.staging.jsonc" --format pretty   # example: live log, READ-ONLY
```

This is a standalone staging configuration: **never add `--env staging`** (that flag belongs to the production file in `production-deployment.md`). An `ENOENT` is a working-directory problem, not a reason to create another environment, regenerate credentials or deploy another Worker. Every `npx wrangler` line below is meant to be run after this block, with `--config wrangler.staging.jsonc` (same file) in the same window.

Set these once per PowerShell window:

```powershell
$Repo  = 'C:\Users\naods\Documents\Projects\Masterclass-enrollment-007d'            # where the Phase A commit was made
$Stg   = 'C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging'   # your deployment worktree
$Origin = 'https://ms-trading-enrollment-staging.<your-workers-subdomain>.workers.dev'  # the intended staging origin
$PhaseA = (git -C $Repo log --format=%H --grep '^feat(007d-a)' -1)                   # the Phase A security commit
```

## 1. Inspect the security commit (READ-ONLY)

```powershell
git -C $Repo log --oneline 75b7c32..$PhaseA          # exactly one commit
git -C $Repo show --stat $PhaseA                      # files changed
git -C $Repo diff 75b7c32 $PhaseA -- apps/worker/src  # the code change (core.ts, webhook.ts, access/index.ts)
git -C $Repo diff --name-only 75b7c32 $PhaseA -- apps/worker/migrations   # must print nothing: no migration
git -C $Repo log --oneline $PhaseA | Select-String 'founder|demo'          # must print nothing from 7d711ec
```

## 2. Bring only Phase A into `deployment/cloudflare-staging` (LOCAL)

The deployment branch is at `75b7c32` and Phase A's parent is `75b7c32`, so this is a fast-forward to that exact commit. Any later Phase B commits are not included.

```powershell
git -C $Stg status --short             # expect only: ?? apps/worker/wrangler.staging.jsonc
Copy-Item "$Stg\apps\worker\wrangler.staging.jsonc" "$env:USERPROFILE\wrangler.staging.backup.jsonc"   # step 3: keep a copy
git -C $Stg merge --ff-only $PhaseA
git -C $Stg log --oneline -2           # top line is the Phase A commit
git -C $Stg check-ignore -v apps/worker/wrangler.staging.jsonc   # now git-ignored, file untouched
```

If `--ff-only` refuses, the branch has moved. Stop and inspect with `git -C $Stg log --oneline 75b7c32..HEAD`; do not force anything.

## 3. Keep your staging configuration (LOCAL)

The merge does not touch your untracked `apps/worker/wrangler.staging.jsonc`: Phase A only adds `wrangler.staging.example.jsonc`, and from now on `.gitignore` hides the filled file. Bring it in line with the template by adding these three entries under `"vars"`, which your file does not have yet:

```jsonc
    "TELEGRAM_BOT_USERNAME": "mstrading1bot",
    "ALLOW_SYNTHETIC_EVENTS": "false",
    "PUBLIC_BASE_URL": "https://ms-trading-enrollment-staging.<your-workers-subdomain>.workers.dev",
```

`PUBLIC_BASE_URL` already exists as `""` in your file, so replace that line instead of adding a second one. Leave out `ADMIN_TELEGRAM_IDS`: it is a secret (step 6), and a var with the same name makes the deploy fail. Compare the result with the template:

```powershell
Get-Content "$Stg\apps\worker\wrangler.staging.example.jsonc"   # READ-ONLY
```

## 4. Check the account and the database (READ-ONLY)

```powershell
cd "$Stg\apps\worker"
npx wrangler whoami                                                   # the M_S Trading account, Workers Paid
npx wrangler d1 list                                                  # ms-trading-enrollment-staging, same id as in your file
npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc   # expect: only 0010_reference_price pending (0001-0009 done); see docs/runbooks/final-configuration.md
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT name, direct_price_minor, referral_price_minor, influencer2_price_minor FROM campaigns"
```

The last command only reads. It should show the synthetic campaign at 330000 / 300000 / 315000.

## 5. Origin (LOCAL)

This is done in step 3 (`PUBLIC_BASE_URL`). Dashboard sign-in links use it, and the Telegram webhook in step 11 is `$Origin/telegram/webhook`. The workers.dev address exists once the first deploy runs.

## 6. Authorized Telegram test users (LOCAL, then CLOUD in step 8)

Write the secrets to a JSON file **outside the repository**. Use JSON rather than .env, because Wrangler expands `$` in .env files. Type the values into Notepad; never paste them into a chat.

```powershell
notepad "$env:USERPROFILE\ms-staging-secrets.json"
```

```json
{
  "TELEGRAM_BOT_TOKEN": "<the @mstrading1bot token>",
  "TELEGRAM_WEBHOOK_SECRET": "<your regenerated webhook secret, 32+ characters>",
  "ADMIN_TELEGRAM_IDS": "<admin test id>"
}
```

- Ids must be digits only, separated by commas.
- There is no tester allowlist (D-81, 2026-12-15): every Telegram user can use the customer commands. Staff commands still need `ADMIN_TELEGRAM_IDS`, `DASHBOARD_VIEWER_IDS` or `DASHBOARD_ROLES`. A `TELEGRAM_TEST_USER_IDS` secret left on the Worker is ignored; remove it with `npx wrangler secret delete TELEGRAM_TEST_USER_IDS --config wrangler.staging.jsonc` when convenient (CLOUD).
- Optional: `DASHBOARD_VIEWER_IDS`, and `RECEIPT_PROCESSOR_TOKEN` (a staging value, never the production one).

If the Worker already exists, compare against the names it already has (READ-ONLY, names only): `npx wrangler secret list --config wrangler.staging.jsonc`.

## 7. Final dry run (READ-ONLY; builds locally)

```powershell
cd "$Stg\apps\worker"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
```

Expect `--dry-run: exiting now.` and bindings listing `DB (ms-trading-enrollment-staging)` with `ENVIRONMENT: "test"`.

## 8. Deploy, with the secrets in the same version (CLOUD)

```powershell
npx wrangler deploy --config wrangler.staging.jsonc --secrets-file "$env:USERPROFILE\ms-staging-secrets.json"
Remove-Item "$env:USERPROFILE\ms-staging-secrets.json"
```

`--secrets-file` uploads the secrets with this version, so the first live version already has its admin ids. Secrets left out of the file are kept, not deleted.

## 9. Changing a secret later (CLOUD)

| Command | Effect |
|---|---|
| `npx wrangler secret put ADMIN_TELEGRAM_IDS --config wrangler.staging.jsonc` | Prompts for the value, **creates and deploys a new version immediately** |
| `npx wrangler versions secret put ADMIN_TELEGRAM_IDS --config wrangler.staging.jsonc` | Creates a version **without deploying**; then `npx wrangler versions deploy --config wrangler.staging.jsonc` |

Both prompt for the value without echoing it. Each creates a new version, which shows in `npx wrangler deployments list`.

## 10. Health (READ-ONLY)

```powershell
Invoke-RestMethod "$Origin/health"                          # ok : True
try { Invoke-WebRequest -Method Post "$Origin/telegram/webhook" -Body '{"update_id":1}' -ContentType 'application/json' } catch { $_.Exception.Response.StatusCode }   # Forbidden (no secret)
```

## 11. Telegram webhook for the staging bot (CLOUD, on Telegram)

The token and secret are read without being shown, and cleared afterwards. Check `getMe` first: it must say `mstrading1bot`, **not** `mstrading01bot` (the local bot, which keeps using the bridge).

```powershell
function Read-Secret($p) { [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host $p -AsSecureString))) }
$tok = Read-Secret 'Staging bot token'
(Invoke-RestMethod "https://api.telegram.org/bot$tok/getMe").result.username        # READ-ONLY: must be mstrading1bot
$sec = Read-Secret 'Webhook secret (same as the Worker secret)'
$body = @{ url = "$Origin/telegram/webhook"; secret_token = $sec; allowed_updates = @('message','callback_query','chat_join_request'); drop_pending_updates = $true } | ConvertTo-Json
Invoke-RestMethod -Method Post "https://api.telegram.org/bot$tok/setWebhook" -Body $body -ContentType 'application/json'   # CLOUD
(Invoke-RestMethod "https://api.telegram.org/bot$tok/getWebhookInfo").result | Select-Object url, pending_update_count, last_error_message   # READ-ONLY
Remove-Variable tok, sec, body
```

## 12. Authorized users (Telegram)

| Who | Send | Expect |
|---|---|---|
| Admin test account | `/start` | Bilingual TEST BOT notice, then the language buttons |
| Admin test account | `/health` | Missing-configuration list. It must **not** mention `TELEGRAM_TEST_USER_IDS` or an allowlist |
| Customer test account | `/start` → English → Bertemios | TEST BOT notice, welcome and fee; Register Now answers that registration is not open (payments off) |

## 13. Unauthorized users

Count the rows before the test:

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT (SELECT count(*) FROM participants) p, (SELECT count(*) FROM telegram_updates) u"   # READ-ONLY
npx wrangler tail --config ".\wrangler.staging.jsonc" --format pretty      # READ-ONLY; leave running in a second window (after the Set-Location block at the top)
```

From a third Telegram account **not** in the list, send `/start`, a text, a photo and a button press if you have one.

Expected:

- The bot does not reply.
- The tail shows `telegram update refused: not a test user`.
- Both counts are unchanged when you re-run the query.

## 14. Dashboard

Admin test account sends `/dashboard`, opens the link (it starts with `$Origin/dashboard/login?code=`) and presses Sign in. The dashboard shows synthetic data only. The customer test account gets "not authorized" unless it is listed in `DASHBOARD_VIEWER_IDS`.

## 15. Rollback

| Step | Command | Kind |
|---|---|---|
| 1. Stop traffic first | `$tok = Read-Secret 'Staging bot token'; Invoke-RestMethod -Method Post "https://api.telegram.org/bot$tok/deleteWebhook"; Remove-Variable tok` | CLOUD |
| 2. See versions | `npx wrangler deployments list --config wrangler.staging.jsonc` | READ-ONLY |
| 3. Roll back the Worker | `npx wrangler rollback <version-id> --config wrangler.staging.jsonc` | CLOUD |
| 4. Undo the git integration | `git -C $Stg reset --keep 75b7c32` (keeps your untracked staging file) | LOCAL |

Since D-81 no version uses a Worker-level allowlist. Rolling back to a version between Phase A and `413aeed` brings the allowlist back and refuses everyone unless `TELEGRAM_TEST_USER_IDS` is set. No migration is involved, so D1 needs no rollback.

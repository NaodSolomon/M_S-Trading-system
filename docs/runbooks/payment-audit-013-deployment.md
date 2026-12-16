# Payment audit 013: deployment and configuration (owner-operated)

Written for: the founder or operator. The coding agent deployed nothing, changed no remote setting and read no remote
data. Diagnose first (section 1), then deploy (2-4), then set up the phone (5), then accept (7).

What changed: Worker code (diagnostics, `/associate`, the CBE receipt wake-up, a status rule, a retry button) and two
processor files (the wake-up). **No database migration. No Android update** (version 0.4.0 production build stays).

## 1. Before deploying: confirm the cause on the live system (READ-ONLY)

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT key, value FROM settings WHERE key = 'auto_match'"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT at, actor, detail FROM audit_log WHERE action = 'auto_match_set' ORDER BY id DESC LIMIT 5"
npx wrangler deployments list --config wrangler.staging.jsonc          # which version is live, and when it was deployed
npx wrangler versions view <version-id> --config wrangler.staging.jsonc # its variables: compare with wrangler.staging.jsonc
```

* `auto_match = off`: that is why `/health` said Disabled with every flag `"true"`. It is fixed by `/automatch on`
  (section 6), not by a deployment.
* No such row: then the live version's variables differ from the file (deployed before the file was edited). Deploying
  (section 3) fixes it.

## 2. Integrate (LOCAL)

```powershell
$Rel = 'C:\Users\naods\Documents\Projects\Masterclass-enrollment-012'
$Stg = 'C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging'
git -C $Rel log --oneline -1 fix/mc-critical-payment-audit-013     # the final commit in docs/reports/MC-CRITICAL-PAYMENT-AUDIT-013.md
git -C $Stg status --short                                         # expect only: ?? apps/worker/wrangler.staging.jsonc
Copy-Item "$Stg\apps\worker\wrangler.staging.jsonc" "$env:USERPROFILE\wrangler.staging.backup-013.jsonc"
git -C $Stg merge --ff-only fix/mc-critical-payment-audit-013       # staging is at 36ca0aa, an ancestor: fast-forward
git -C $Stg diff --name-only 36ca0aa HEAD -- apps/worker/migrations # must print nothing
```

## 3. Worker (CLOUD)

Choose the mode in `wrangler.staging.jsonc` `"vars"` first (all values are strings):

| Mode | `PAYMENT_FLOW_ENABLED` | `AUTO_MATCH_CBE_ENABLED` | `AUTO_MATCH_TELEBIRR_ENABLED` | `REFERENCE_REDEMPTION` | Runtime | Effect |
|---|---|---|---|---|---|---|
| 1. Safe deployment, collection paused | `"false"` | `"false"` | `"false"` | `"false"` | any | Registration only; nobody is asked to pay; claims cannot be submitted |
| 2. Controlled CBE | `"true"` | `"true"` | `"false"` | `"true"` | `/automatch on` | CBE claims verified automatically; telebirr claims refused at submission |
| 3. Controlled telebirr | `"true"` | `"false"` | `"true"` | `"true"` | `/automatch on` | The reverse |
| 4. Both, after acceptance | `"true"` | `"true"` | `"true"` | `"true"` | `/automatch on` | Both verified automatically |
| 5. Emergency shutdown | unchanged | unchanged | unchanged | unchanged | `/automatch off` | New claims refused at once; waiting claims end at their deadline. No deployment needed |

Always, in every mode: `"MANUAL_APPROVAL_OVERRIDE": "false"`, `"ALLOW_SYNTHETIC_EVENTS": "false"`,
`"DEMO_RESET_ON_START": "false"`, `"ALLOWED_TEMPLATES": "cbe-receipt-v1,backend-sms-v1"`,
`"RECEIVING_ACCOUNTS": "cbe:2065,telebirr:8269"`, `"MERCHANT_SMS_SENDERS": "CBE:cbe,127:telebirr"`,
`"triggers": { "crons": ["* * * * *"] }`. An empty `ALLOWED_TEMPLATES` does not switch anything off: it makes every
payment unapprovable (`/health` then says NOT READY).

```powershell
cd "$Stg\apps\worker"
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-013-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc     # expect nothing pending
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

Then in Telegram: `/health`. Each "Automatic ... verification" line now says `Enabled`, `Disabled (<why>)` or
`Enabled, NOT READY (<why>)`. Fix what it names. `/diagnose` shows the pipeline stage by stage.

## 4. Receipt processor (CLOUD; needed for prompt CBE verification)

The Worker now tells the processor at once when an official CBE receipt is waiting; a processor from before this
release still works but only looks every 30 seconds, which can use up a quarter of a customer's 120 seconds.
Follow `release-012-deployment.md` sections 6 and 7 with these names:

```powershell
cd $Rel; git archive --format=tar.gz --output ms-trading-013.tar.gz fix/mc-critical-payment-audit-013
scp ms-trading-013.tar.gz msadmin@<VPS_IP>:~
```

```bash
PROJ=ms-receipts-staging; OLD=/opt/ms-trading/releases/final-36ca0aa; NEW=/opt/ms-trading/releases/audit-013
sudo install -d "$NEW" && sudo tar -xzf ~/ms-trading-013.tar.gz -C "$NEW"
for f in "$OLD"/deploy/receipt-processor/*.env "$OLD"/deploy/receipt-processor/.env; do [ -e "$f" ] && sudo cp -p "$f" "$NEW/deploy/receipt-processor/"; done
sudo docker tag ms-trading/receipt-processor:local ms-trading/receipt-processor:before-013
cd "$NEW" && sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:local -t ms-trading/receipt-processor:013 .
sudo PROCESSOR_ENV_FILE=<your env file name> RECEIPT_WORKER_URL=https://ms-trading-enrollment-staging.milkyassisay02.workers.dev \
  docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml logs --tail 20   # expect "CBE receipt enrichment ON" and "managed OCR mistral-ocr-4-1 first"
```

Processor environment (unchanged; keep your file): `RECEIPT_PROCESSOR_TOKEN`, `MANAGED_OCR=mistral`, `MISTRAL_API_KEY`,
`MANAGED_OCR_ENVIRONMENT=staging`, `CBE_RECEIPT_ENRICHMENT=on`. The usage ledger and cache volume are untouched.

## 5. The merchant phone, once

1. App version **0.4.0, production build**. Server address = the staging Worker URL. Paired (`/paircode`).
2. Tap **Sync now**. The capture row must list `CBE, 127`.
3. Give **consent** in the app. The capture row must read `On for CBE, 127`. (A payment SMS that arrived before this
   was dropped by the phone and cannot be recovered; verify those payments by hand.)
4. Receive one small telebirr payment. `/sms_candidates` (or `/associate` with no arguments) lists it with its id.
5. Find that payment on the telebirr merchant statement, then: `/associate <candidateId> <what you checked>`.
   From then on that phone's telebirr payments become credits by themselves. Pairing the phone again makes a new
   device: repeat this step for it.

CBE needs no link: the official receipt names the receiving account.

## 6. Switch on (owner decision, after section 7 for that provider)

Mode 2, 3 or 4 in the config, deploy, then `/automatch on`. `/health` must read `Enabled` with no "NOT READY".

## 7. Acceptance (genuine, smallest amounts, fresh customer accounts; none of it has been run)

Telebirr (mode 3)
1. [ ] `/health`: `Automatic Telebirr verification: Enabled`. `/diagnose` line 2 shows the phone, SMS permission yes.
2. [ ] Customer registers by the Kmoney link (3,000 ETB), pays, sends the screenshot.
3. [ ] Within a minute: confirmation and a personal invitation, with no administrator command.
4. [ ] `/diagnose`: line 3 `telebirr extracted accepted`, line 5 `telebirr allocated backend-sms-v1`, line 8 `approved`, line 9 invitation `sent`.
5. [ ] The same reference from a second account: refused, with a Submit Receipt Again button.
6. [ ] A reference never paid: the timeout message at about 120 s; the customer can submit again.

CBE (mode 2)
1. [ ] Pay 3,000 ETB to the CBE account. `/diagnose` line 4 goes `pending` then `enriched/corroborated` within seconds.
2. [ ] If line 4 shows `failed unreadable` or `unsupported`: the genuine receipt page is not readable by this system
       (it may be drawn by JavaScript). Stop CBE automatic verification and report the code: this is the one CBE
       unknown that cannot be tested without a genuine receipt.
3. [ ] If `review_reason` shows `receipt_status_not_printed`: expected for receipts without a status line.
4. [ ] Customer sends the CBE receipt: approved and invited.

## 8. Rollback

* Worker: `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc`. No schema changed. A phone link made with
  `/associate` stays valid for the previous code too (same table).
* Processor: `sudo docker tag ms-trading/receipt-processor:before-013 ms-trading/receipt-processor:local`, then the same
  `docker compose ... up -d --no-build --force-recreate` from `$OLD`.
* Immediate stop without any deployment: `/automatch off`.

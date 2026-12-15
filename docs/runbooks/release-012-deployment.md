# Release MC-FINAL-RELEASE-012: deployment (owner-operated)

Written for: the founder or operator who deploys the staging Worker on Cloudflare and the receipt processor on the
OVHcloud VPS. Every command here is run by you; the coding agent ran none of them and has no access to either system.

What ships: the Worker (automatic payment approval, 60-second deadline, timeout message, CBE reference rule) and the
receipt processor (Mistral-first with the CBE reference rule and the coordinated deadline). **No database migration.**
**Automatic approval stays off** until section 8, after the genuine acceptance in `automatic-payment-approval.md` §6.

Order: Worker first, then processor. A processor from before this release keeps working against the new Worker (same
routes and result format; it only gets shorter leases); the new processor needs the new Worker's leases to know the deadline.

## 1. Windows: prepare the release (LOCAL)

```powershell
$Rel = 'C:\Users\naods\Documents\Projects\Masterclass-enrollment-012'           # this release worktree
$Stg = 'C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging' # your deployment worktree
git -C $Rel status --short              # expect nothing
git -C $Rel log --oneline -1            # the final commit named in docs/reports/MC-FINAL-RELEASE-012.md
cd $Rel; npm run verify                 # expect: exit 0, 0 failed
```

## 2. Cloudflare staging: integrate (LOCAL)

The deployment branch is at `97b37b4` (MC-FINAL-PAYMENT-010), an ancestor of this release, so this is a fast-forward.

```powershell
git -C $Stg status --short                                    # expect only: ?? apps/worker/wrangler.staging.jsonc
Copy-Item "$Stg\apps\worker\wrangler.staging.jsonc" "$env:USERPROFILE\wrangler.staging.backup.jsonc"
git -C $Stg merge --ff-only release/mc-final-012
git -C $Stg log --oneline -1                                  # the release commit
git -C $Stg diff --name-only 97b37b4 HEAD -- apps/worker/migrations   # must print nothing: no migration
```

Add to your untracked `apps/worker/wrangler.staging.jsonc` under `"vars"`, **off**:
`"REFERENCE_REDEMPTION": "false"`, `"MANUAL_APPROVAL_OVERRIDE": "false"`; set the cron line to
`"triggers": { "crons": ["* * * * *", "5 21 * * *"] }` if your staging file has cron triggers (it had none).

## 3. D1 backup (READ-ONLY on the database)

```powershell
cd "$Stg\apps\worker"
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-012-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
```

Keep the file private (it holds customer records); never commit it.

## 4. Pending migrations (READ-ONLY)

```powershell
npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc   # expect: nothing pending (0011-0013 applied with 010)
```

If 0011, 0012 or 0013 are still pending (the 010 deployment was skipped), apply them first:
`npx wrangler d1 migrations apply DB --remote --config wrangler.staging.jsonc` (additive tables only).

## 5. Worker: dry run, then deploy (CLOUD)

```powershell
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging   # bindings list shows REFERENCE_REDEMPTION ("false"), MANUAL_APPROVAL_OVERRIDE ("false")
npx wrangler deploy --config wrangler.staging.jsonc                                                # existing secrets are kept
npx wrangler deployments list --config wrangler.staging.jsonc                                      # note the previous version id for rollback
```

In Telegram, as an administrator: `/health` shows automatic verification **Disabled** and no "Manual approval" line.

## 6. OVHcloud: release archive, upload, build (CLOUD)

On Windows:

```powershell
cd $Rel
git archive --format=tar.gz --output ms-trading-012.tar.gz HEAD
scp ms-trading-012.tar.gz msadmin@<VPS_IP>:~
```

On the VPS. First find the running processor's compose project, folder and env file. These keep the Mistral key, the
processor token, the usage ledger and the extraction cache; you will reuse all of them unchanged.

```bash
CID=$(sudo docker ps -q --filter label=com.docker.compose.service=receipt-processor); echo "$CID"   # exactly one id
PROJ=$(sudo docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$CID")
OLD=$(sudo docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$CID")
FILES=$(sudo docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.config_files" }}' "$CID")
echo "$PROJ  $OLD  $FILES"                     # for example ms-receipts-staging  /home/msadmin/masterclass-enrollment/deploy/receipt-processor  .../compose.yaml
sudo ls -l "$OLD"/*.env "$OLD"/.env 2>/dev/null # the env file(s) next to compose.yaml (mode 600); never print their contents
sudo docker volume ls | grep receipt-state     # ${PROJ}_receipt-state: the ledger and cache, kept by using the same -p
```

Back up the Mistral state (processor stopped for a consistent copy, then started again):

```bash
sudo docker stop "$CID"
sudo docker run --rm -v "${PROJ}_receipt-state":/s:ro -v "$HOME":/b alpine tar czf /b/receipt-state-before-012-$(date +%F).tgz -C /s .
sudo docker start "$CID"
```

Unpack the release next to the old one and carry the env files over (copied, not printed):

```bash
NEW=/opt/ms-trading/releases/012
sudo install -d "$NEW" && sudo tar -xzf ~/ms-trading-012.tar.gz -C "$NEW"
for f in "$OLD"/*.env "$OLD"/.env; do [ -e "$f" ] && sudo cp -p "$f" "$NEW/deploy/receipt-processor/"; done
sudo ls -l "$NEW/deploy/receipt-processor/"     # same env file names and modes as in $OLD
```

Build the lightweight default image under the tag compose runs (`:local`), keeping the previous image for rollback:

```bash
sudo docker tag ms-trading/receipt-processor:local ms-trading/receipt-processor:before-012
cd "$NEW"
sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:local -t ms-trading/receipt-processor:012 .
sudo docker run --rm --entrypoint node ms-trading/receipt-processor:012 -e "await import('/app/services/receipt-processor/mistral.mjs'); await import('/app/services/receipt-processor/cbe-receipt.mjs'); await import('/app/services/receipt-processor/routed.mjs'); console.log('modules ok')"
```

(If you knowingly run the hybrid engine, add `--target paddle` to the build and `-f deploy/receipt-processor/compose.hybrid.yaml`
below, exactly as before.)

## 7. Recreate the processor and check its health (CLOUD)

Use the same project name and the same environment variables you started it with (`PROCESSOR_ENV_FILE`, `RECEIPT_WORKER_URL`):

```bash
cd "$NEW"
sudo PROCESSOR_ENV_FILE=<the env file name, e.g. processor.staging.env> RECEIPT_WORKER_URL=<your staging Worker URL> \
  docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml ps                # Up ... (healthy) after about 20 s
sudo docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml logs --tail 20     # "managed OCR mistral-ocr-4-1 first" if it was on before
sudo docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml exec receipt-processor node -e "fetch('http://127.0.0.1:8790/ready').then(async r=>console.log(r.status, JSON.stringify((await r.json()).managedOcr?.managed?.budget ?? {})))"
sudo docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml exec receipt-processor node services/receipt-processor/managed-admin.mjs status
```

Expect `/ready` 200, the budget counters continuing from before (not reset), and managed OCR enabled as before.
The extraction cache keeps its entries, but results cached before this release are not reused: the Mistral prompt
changed (CBE reference rule), and the cache key includes the prompt. Expect one paid read per document seen again.

Smoke test with a fictional receipt exactly as in `mistral-ocr-acceptance.md` (your existing fictional files):
the log line shows `receipt route: managed` and `worker: submit_reference`, under 50 s.

## 8. Merchant-account association and automatic approval (CLOUD, only after the genuine acceptance)

Association (Telebirr; one time per phone): `payment-verification.md` section 4, unchanged.

Activation, one provider at a time, after `automatic-payment-approval.md` §6 passed with a genuine payment:

```powershell
# in wrangler.staging.jsonc "vars": "ALLOWED_TEMPLATES": "cbe-receipt-v1,backend-sms-v1", "REFERENCE_REDEMPTION": "true",
#   "AUTO_MATCH_TELEBIRR_ENABLED": "true"   (CBE later: "AUTO_MATCH_CBE_ENABLED": "true"); MANUAL_APPROVAL_OVERRIDE stays "false"
npx wrangler deploy --config wrangler.staging.jsonc
```

Then `/health` shows `Automatic Telebirr verification: Enabled`. Not done by this release.

## 9. Emergency shutdown (fastest first)

1. Telegram: `/automatch off`. New claims are refused at once; waiting claims end at their deadline. `/automatch on` to resume.
2. Mistral only: `sudo docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml exec receipt-processor node services/receipt-processor/managed-admin.mjs disable` (local OCR reads from the next job).
3. `REFERENCE_REDEMPTION=false` (or the provider flag) and `npx wrangler deploy --config wrangler.staging.jsonc`.
4. Humans in charge again (owner decision only): `MANUAL_APPROVAL_OVERRIDE=true`, deploy; afterwards back to `false`.

## 10. Rollback

* Worker: `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc`. No schema changed. Claims rejected by the
  new version stay rejected (customers can submit again).
* Processor:
  ```bash
  sudo docker tag ms-trading/receipt-processor:before-012 ms-trading/receipt-processor:local
  cd "$OLD/../.."   # the previous checkout or release folder
  sudo PROCESSOR_ENV_FILE=<same> RECEIPT_WORKER_URL=<same> docker compose -p "$PROJ" -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
  ```
  The `${PROJ}_receipt-state` volume is untouched by either direction. If it was damaged, restore
  `~/receipt-state-before-012-<date>.tgz` with the processor stopped (`ovhcloud-vps-deployment.md` §17).
* D1: restore from the section 3 export only for data loss, never to undo a code change.

## What is NOT verified

None of this has run on Cloudflare or the VPS. The VPS paths and the compose project name come from your running
container (section 6), because the agent could not see which layout you used.

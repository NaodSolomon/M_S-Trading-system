# Receipt processor concurrency (026): deployment, acceptance and rollback

This runbook is for the founder, who operates it. It deploys the **processor only**: no Worker change, no migration, no APK.
- **Setting:** `RECEIPT_PROCESSOR_CONCURRENCY`, a whole number from 1 to 8. Unset means 1, which is exactly the pre-026 behaviour. Any other value and the processor refuses to start.
- **Mistral in-flight limit:** `MANAGED_OCR_MAX_CONCURRENCY` follows the setting automatically. Leave it unset. If it is set lower, the processor refuses to start.
- **Mode:** parallel reading applies only to `RECEIPT_EXTRACTION_MODE=mistral`. The legacy local reader always stays one at a time.

## 1. Before you start (read-only)

```powershell
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
$B    = "feature/mc-receipt-processor-concurrency-026"
cd "$Stg\apps\worker"
npx wrangler d1 execute DB --remote --config wrangler.staging.round2.jsonc --command "SELECT (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) AS open_jobs"
#   0 is the quiet moment to switch. Open jobs are not lost either way: they live in D1, and the processor finishes leased jobs on stop.
```

## 2. Build the image, tagged with the 026 commit

Build the archive on your PC:

```powershell
cd $Repo
$V = "final-026-" + (git rev-parse --short $B)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" $B
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
$V
```

Then on the VPS (`ssh ms-trading`), where `V` is the value printed above:

```bash
V=final-026-xxxxxxx
P=$(basename "$(readlink /opt/ms-trading/current)")    # the current working release (021): KEEP its image, it is the rollback
echo "rollback release: $P"
sudo docker image ls ms-trading/receipt-processor     # ms-trading/receipt-processor:$P must be listed; do not remove it
sha256sum ~/ms-trading-$V.tar.gz                      # equals the PowerShell hash
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:$V .
```

## 3. Configure 2 slots and start

```bash
F=/opt/ms-trading/shared/processor.staging.env
sudo cp -p $F $F.before-026
grep -q '^RECEIPT_PROCESSOR_CONCURRENCY=' $F && sudo sed -i 's/^RECEIPT_PROCESSOR_CONCURRENCY=.*/RECEIPT_PROCESSOR_CONCURRENCY=2/' $F || echo 'RECEIPT_PROCESSOR_CONCURRENCY=2' | sudo tee -a $F >/dev/null
grep -E '^(RECEIPT_PROCESSOR_CONCURRENCY|MANAGED_OCR_MAX_CONCURRENCY|RECEIPT_EXTRACTION_MODE)=' $F   # expect CONCURRENCY=2, no MAX_CONCURRENCY line (or >= 2), mode mistral
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
```

## 4. Check readiness and slot metrics

```bash
C=ms-receipts-staging-receipt-processor-1
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker inspect $C --format '{{.State.Health.Status}}'     # healthy within about 20 s
sudo docker logs --tail 20 $C | grep polling                  # "... 2 receipt slots ..." and no 401
sudo docker exec $C node -e "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/ready').then(r=>r.json()).then(h=>console.log(JSON.stringify({ready:h.ready,status:h.status,concurrency:h.concurrency,active:h.active,peak:h.peakActive,free:h.slotsFree,processed:h.processed,failed:h.failed,leaseLost:h.leaseLost,latencyMs:h.latencyMs,mode:h.extractionMode,budget:h.managedOcr?.budget})))"
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current   # only after "healthy" and "ready": true
```

The health output contains counts, milliseconds and budget totals only: no names, references, accounts, images or keys.

## 5. Controlled receipt acceptance (staging, real phone, small genuine payments)

Record every result. All of these are owner-operated; none was run by the developer.

1. **Single Telebirr screenshot:** approved, invitation received. Health shows `processed` +1 and `latencyMs.max` well under 60 s.
2. **Two customers within the same minute** (two accounts, two genuine Telebirr payments, screenshots sent seconds apart): both approved and both invited.
   - Health shows `peakActive: 2`.
   - Each customer receives only their own result.
3. **Same screenshot sent twice by one customer:** the second claim does not create a second payment. The dashboard shows one allocation.
4. **A second customer sends the first customer's screenshot:** no second allocation, and no invitation for the second customer.
5. **A CBE screenshot while a Telebirr screenshot is being read:** the CBE case goes to manual handling exactly as before (Dashboard › Support). The Telebirr one is approved.
6. **Typed reference** (no screenshot): approved as before.
7. **PDF receipt:** still refused (PDF stays disabled).
8. **Restart during reading:** run `sudo docker restart $C` within 2 seconds of a screenshot being sent. The customer is answered within 120 s, either approved or asked for the reference, never twice. `/diagnose` stays clean.
9. After 1–8, health shows `failed` unchanged (or explained), `leaseLost` 0, and the Mistral budget used equal to the number of screenshots.

## 6. Increase only after measured acceptance

- Raise to **4** only if, after at least a day at 2:
  - steps 1–9 passed;
  - `latencyMs.p95` is under 30 s;
  - the Mistral `rate_limited` failure count is 0.
- To raise it, edit `RECEIPT_PROCESSOR_CONCURRENCY=4` in `$F`, then recreate the container (the compose command in §3).
- **8** only after a measured campaign rehearsal, and only together with a budget decision (report §6).

## 7. Back to one slot, without losing queued payments

```bash
sudo sed -i 's/^RECEIPT_PROCESSOR_CONCURRENCY=.*/RECEIPT_PROCESSOR_CONCURRENCY=1/' /opt/ms-trading/shared/processor.staging.env
cd /opt/ms-trading/current
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
```

Receipt jobs are stored in D1 by the Worker, not in the container.
- **On stop:** the processor finishes the jobs it is reading. The stop grace period is 75 s, inside the 120 s lease.
- **A job cut off anyway:** it is re-offered once by the Worker, or answered with the typed-reference request at the deadline.
- **Merchant SMS and payment claims:** untouched.

## 8. Roll back to the previous image (021)

```bash
P=<the rollback release printed in §2>     # e.g. final-021-xxxxxxx
sudo cp -p /opt/ms-trading/shared/processor.staging.env.before-026 /opt/ms-trading/shared/processor.staging.env   # or leave the line: 021 ignores it
sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
cd /opt/ms-trading/releases/$P
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
```

- No data, schema, Worker, Android or Mistral ledger change to undo.
- The ledger volume `ms-receipts-staging_receipt-state` is shared by both images.
- Do not enable CBE browser retrieval as part of any of these steps.

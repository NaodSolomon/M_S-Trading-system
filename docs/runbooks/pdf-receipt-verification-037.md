# PDF receipt verification (MC-037): deployment, acceptance and rollback

Founder-run. Nothing here was run against staging by the developer. Local mocked success is **not** live acceptance.

## 0. What changes, and what does not

| Component | Change | Needed for PDFs? |
|---|---|---|
| Worker | `PDF_RECEIPT_ENABLED=true` (config). Code: diagnostics section 6 by file kind and stage; the reviewer case shows the receipt kind and no broken image for a PDF | **Yes**: the config turns PDF intake on; the code is small and read-only |
| Receipt processor (browser image) | Telebirr `Invoice No.` accepted as the reference; two FTs in one file = conflict; Mistral asked only for pages that exist; optional `MISTRAL_FAILURE_FALLBACK=local` | **Yes**: without it, every Telebirr PDF asks the customer to type the reference |
| Database | none (no migration) | no |
| Android receiver | none | no |
| Bot wording | none (the approved PDF texts EN-17, EN-47, P-TG-02 return automatically when the switch is on) | no |

Deploy the **processor first**, then the Worker with the switch on. A Worker with PDFs on and the old processor still works, but every Telebirr PDF asks the customer to type the reference.

## 1. Identify what is running now

```powershell
$Dev = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-pdf-037"
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$B   = "feature/mc-pdf-extraction-037"
$CFG = "wrangler.staging.round2.jsonc"
git -C $Dev log --oneline -4 $B                    # write down the top commit
git -C $Dev diff --stat b0569fd $B -- apps services deploy
git -C $Stg status --short                         # must print nothing
git -C $Stg log --oneline -1                       # write down (9b857ef at the time of writing)
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG | Select-Object -First 3      # WRITE DOWN the current version id as $Prev
Select-String -Path $CFG -Pattern 'PDF_RECEIPT_ENABLED|AUTO_MATCH|RECEIVING_ACCOUNTS|MERCHANT_SMS'
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) jobs, (SELECT count(*) FROM payment_claims WHERE status IN ('pending','review')) open_claims, (SELECT count(*) FROM allocations) allocations"
```

## 2. Back up

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
Copy-Item "$Stg\apps\worker\$CFG" "$env:USERPROFILE\ms-backups\$CFG.before-037"
```

## 3. Receipt processor (VPS, browser image)

```powershell
cd $Dev
$V = "pdf-037-" + (git rev-parse --short $B)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" $B
# copy the archive to the VPS home directory
```

```bash
V=pdf-037-xxxxxxx                                       # the value printed above
sudo docker tag ms-trading/receipt-processor:browser ms-trading/receipt-processor:browser-before-037   # rollback image; keep it
P=$(readlink /opt/ms-trading/current); echo "$P"         # write down: release folder to roll back to
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile --target browser -t ms-trading/receipt-processor:browser-$V .
F=/opt/ms-trading/shared/processor.staging.env
sudo cp -p $F $F.before-037                              # secrets stay in this file; nothing below prints them
grep -E '^(MANAGED_OCR|MANAGED_OCR_BUDGET_MODE|MANAGED_OCR_MAX_PAGES|RECEIPT_EXTRACTION_MODE|MISTRAL_FAILURE_FALLBACK|RECEIPT_PROCESSOR_CONCURRENCY|CBE_RECEIPT_RETRIEVAL)=' $F
sudo docker tag ms-trading/receipt-processor:browser-$V ms-trading/receipt-processor:browser
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
```

**Optional, only with your decision D-037-2 (section 8):** local reading when Mistral fails. Add the line, then recreate with the same compose command:

```bash
echo 'MISTRAL_FAILURE_FALLBACK=local' | sudo tee -a $F >/dev/null
```

**Readiness and dependency checks** (states and counts only):

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker inspect $C --format '{{.Config.Image}} {{.State.Health.Status}}'          # ...:browser healthy
sudo docker logs --tail 20 $C | grep -E "polling"     # "extraction mode mistral (mistral-ocr-4-1, contract receipt-v2/mistral-led-v1, no local engine)"
                                                       # with the fallback on: "... local tesseract only when Mistral fails"
sudo docker exec $C node -e "fetch('http://127.0.0.1:8790/ready').then(r=>r.json()).then(h=>console.log(JSON.stringify({ready:h.ready,mode:h.extractionMode,ocr:h.ocrEngine,model:h.managedOcr?.managed?.model})))"
# Local fallback dependencies (only if you turn the fallback on): the reader child reads a SYNTHETIC PDF and image inside the container.
sudo docker exec $C sh -c 'cd /tmp && node /app/services/receipt-processor/cli.mjs --write-fixtures /tmp/mc037 && node /app/services/receipt-processor/cli.mjs /tmp/mc037/synthetic-cbe-3000.pdf | head -5 && node /app/services/receipt-processor/cli.mjs /tmp/mc037/synthetic-telebirr-3300-scanned.pdf | head -5; rm -rf /tmp/mc037'
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current    # only after healthy and ready:true
```

Expected: both synthetic reads print `"ok": true`. If the second one fails, leave `MISTRAL_FAILURE_FALLBACK` unset.

## 4. Worker (Windows PowerShell)

```powershell
git -C $Stg fetch $Dev "${B}:${B}"
git -C $Stg merge --ff-only $B                       # STOP if this is not a fast-forward
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations   # must print NOTHING (no migration in 037)
cd "$Stg\apps\worker"
```

**Configuration diff** (the only Worker configuration change): in `wrangler.staging.round2.jsonc`, under `vars`:

```diff
-    "PDF_RECEIPT_ENABLED": "false",
+    "PDF_RECEIPT_ENABLED": "true",
```

```powershell
Select-String -Path $CFG -Pattern 'PDF_RECEIPT_ENABLED'                 # "PDF_RECEIPT_ENABLED": "true"
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-037
npx wrangler deploy --config $CFG
```

Secrets are not touched by `deploy` (no `wrangler secret` command is needed).

## 5. Smoke tests (minutes, no payment)

1. `/diagnose` as admin: section 6 lists receipt jobs as `photo …` / `pdf …` with a stage (`reference_read`, `no_reference`, `uncertain`, `conflict`, or a failure code).
2. A customer at the receipt step sees the approved text that mentions PDF (EN-17 / P-TG-02), in English and Amharic.
3. A corrupted file renamed `.pdf` and a password-protected PDF: the customer gets the existing "file unsupported" or "type the reference" message; nothing is approved; `/diagnose` shows `pdf failed …` or `pdf done no_reference`.

## 6. Founder live acceptance (one new genuine transfer per independent enrollment)

Re-sending the same payment inside a duplicate test is intentional and must add nothing. Record each result.

| # | Test | Pass when |
|---|---|---|
| 1 | Android receiver and merchant association healthy | `/devices` shows the phone current; a 10-birr check SMS is captured |
| 2 | Telebirr screenshot enrollment (existing) | approved without typing; one invitation |
| 3 | **Telebirr PDF** enrollment (the downloadable receipt, sent as a File) | approved without typing. **This also confirms D-037-1**: the PDF's *Invoice No.* equals the merchant SMS *transaction number*. Compare them on the receiver's history before sending |
| 4 | Telebirr typed reference (existing) | approved |
| 5 | CBE screenshot, automatic mode | approved from the official JSON credit |
| 6 | **CBE downloadable PDF**, automatic mode | approved; `/diagnose` shows `pdf done reference_read` |
| 7 | CBE typed reference, automatic mode | approved |
| 8 | **CBE PDF, manual mode** | the case shows `Entry: receipt (pdf)` and the read reference/amount/account; no image button; your verify decision allocates once |
| 9 | CBE screenshot, manual mode | as before (image shown) |
| 10 | Duplicates across formats | the paid customer's payment re-sent as screenshot, PDF and typed reference by a second account: never approved, allocations unchanged |
| 11 | Extraction failure / retry | an unrelated PDF: the customer is asked to type the reference; typing the real one then verifies |
| 12 | Latency and diagnostics | note the time from "Receipt received" to approval for a PDF and a screenshot; `docker logs` shows `job … pdf -> fields:… [managed, worker submit_reference] (… ms)` |
| 13 | After a successful enrollment | Kmoney (or the right affiliate) commission once, one report email, one invitation, the customer actually joins the group |

Real CBE automatic enrollment (5–8) remains subject to this acceptance.

## 7. Rollback

Each component rolls back on its own; the database needs nothing (no migration, no new data shape).

- **PDF intake only (fastest):** set `"PDF_RECEIPT_ENABLED": "false"` in `$CFG` and `npx wrangler deploy --config $CFG`. PDFs are refused before download; queued PDF jobs drain.
- **Worker code:** `npx wrangler rollback $Prev --config $CFG` (the version written down in step 1). Do not `git reset` the staging worktree; if its files must return too: `git -C $Stg revert --no-edit HEAD~N..HEAD` for the 037 commits only.
- **Processor:**

```bash
sudo docker tag ms-trading/receipt-processor:browser-before-037 ms-trading/receipt-processor:browser
cd "$P"          # the release folder written down in step 3
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build --force-recreate
sudo ln -sfn "$P" /opt/ms-trading/current
```

- **Fallback only:** remove the `MISTRAL_FAILURE_FALLBACK` line from `$F` and recreate (no new image).

A processor rolled back while the Worker keeps PDFs on: Telebirr PDFs ask for the typed reference again (safe); CBE PDFs keep working.

## 8. Decisions for the founder

- **D-037-1** Telebirr *Invoice No.* = transaction reference. Evidence: the project's 007D/012 findings on genuine telebirr invoices; the receipt's own "verify the payment" QR carries exactly the invoice number; same 10-character shape as the SMS transaction number. Not yet seen side by side with the merchant SMS of the same payment: acceptance test 3 confirms it. Safe either way: a claim needs the exact merchant credit, so a wrong number matches nothing.
- **037P** Telebirr PDF check: in the Mistral-led mode the local reader child starts on the first telebirr PDF (QR decode, and Tesseract only when the QR does not confirm Mistral), with or without the fallback below. Plan for its memory (about 400 MB peak) on the processor host.
- **D-037-2** `MISTRAL_FAILURE_FALLBACK=local` (off by default, D-126 unchanged). On: a Mistral outage, timeout or invalid reply is read locally (CBE native PDFs: text layer, about 0.4 s; images and scanned PDFs: Tesseract, 2–5 s) instead of asking the customer to type. Cost: the local reader child (about 400 MB peak) starts on the first failure. The local engine does not find the Telebirr invoice reference (customer types it, as today).
- **D-037-3** Reviewer access to the PDF file itself (download from the case). Not built: opening customer PDFs on a reviewer's machine is a security choice.

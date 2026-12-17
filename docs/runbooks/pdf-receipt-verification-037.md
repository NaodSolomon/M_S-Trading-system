# PDF receipt verification (MC-037): deployment, acceptance and rollback

Founder-run. Nothing here was run against staging by the developer. Local mocked success is **not** live acceptance.

**Final code: `3bebf9d`** (MC-037P). Later commits on the branch change documentation only; step 1 checks this. Real acceptance (MC-037Q, 2 genuine PDFs, final pipeline): both final references exact, principals correct (CBE 100.00, not the 100.61 total), customer types nothing. See section 8 for the one open decision (D-037-5, Mistral timeout).

## 0. What changes, and what does not

| Component | Change | Needed for PDFs? |
|---|---|---|
| Worker | `PDF_RECEIPT_ENABLED=true` (config). Code: diagnostics section 6 by file kind and stage; the reviewer case shows the receipt kind and no broken image for a PDF | **Yes**: the config turns PDF intake on; the code is small and read-only |
| Receipt processor (browser image) | Telebirr `Invoice No.` accepted as the reference; two FTs in one file = conflict; Mistral asked only for pages that exist; 037O: complete receipt replies no longer rejected (evidence list); 037P: telebirr PDF profile (10-character rule, receipt QR compared, printed number read locally when needed), which **always uses the local reader child in the Mistral-led mode**; optional `MISTRAL_FAILURE_FALLBACK=local` | **Yes**: without it, CBE PDF replies are rejected and Telebirr PDFs ask the customer to type the reference |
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
git -C $Dev merge-base --is-ancestor 3bebf9d $B; "contains final code: $LASTEXITCODE"   # must print 0
git -C $Dev diff --stat 3bebf9d $B -- apps services packages deploy          # must print NOTHING (docs only after 3bebf9d)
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
Copy-Item "$Dev\docs\runbooks\assets\telebirr-selftest-fictional-037p.pdf" "$env:USERPROFILE\Desktop\"   # FICTIONAL test file (no real payment)
# copy BOTH files to the VPS home directory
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

**Optional, only with your decision D-037-5 (section 8):** one 45 s Mistral attempt instead of 20 s + one retry (all documents). Add both lines, then recreate with the same compose command:

```bash
printf 'MANAGED_OCR_TIMEOUT_MS=45000\nMANAGED_OCR_MAX_RETRIES=0\n' | sudo tee -a $F >/dev/null
```

**Readiness** (states and counts only):

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker inspect $C --format '{{.Config.Image}} {{.State.Health.Status}}'          # ...:browser healthy
sudo docker logs --tail 20 $C | grep -E "polling|MANAGED_OCR"   # "extraction mode mistral (mistral-ocr-4-1, contract receipt-v2/mistral-led-v1, ...)"; no MANAGED_OCR error
sudo docker exec $C node -e "fetch('http://127.0.0.1:8790/ready').then(r=>r.json()).then(h=>console.log(JSON.stringify({ready:h.ready,mode:h.extractionMode,ocr:h.ocrEngine,model:h.managedOcr?.managed?.model})))"
```

**Local reader dependencies: MANDATORY** (037P uses the reader child for every telebirr PDF, fallback on or off). The old `cli.mjs --write-fixtures` check cannot run: `cli.mjs` and `fixtures.mjs` are not in the image. This one uses only files the image has, on the FICTIONAL PDF copied above (pdf.js render, canvas, jsQR, Tesseract, child process):

```bash
sudo docker cp ~/telebirr-selftest-fictional-037p.pdf $C:/tmp/tb-selftest.pdf
sudo docker exec $C node --input-type=module -e '
import { readFileSync } from "node:fs";
import { createIsolatedReader } from "/app/services/receipt-processor/isolated.mjs";
const r = createIsolatedReader(); const b = new Uint8Array(readFileSync("/tmp/tb-selftest.pdf"));
const t0 = Date.now(); const a = await r.read(b, { telebirrPdf: { confirm: "QAG3O3IIK1" } }); const t1 = Date.now();
const c = await r.read(b, { telebirrPdf: { confirm: "QAG3O3HK1" } }); const t2 = Date.now();
const g = (t) => t.replace(/O/g, "0").replace(/[IL]/g, "1");
console.log(JSON.stringify({ qrOnly: a.ok && a.telebirrPdf.qr === "QAG3O3IIK1" && !a.telebirrPdf.printed, qrMs: t1 - t0, qrAndOcr: c.ok && c.telebirrPdf.qr === "QAG3O3IIK1" && c.telebirrPdf.printed.some((t) => g(t) === "QAG30311K1"), ocrMs: t2 - t1, childPeakMb: Math.round((r.usage()?.maxRssKb ?? 0) / 1024) }));
await r.close();'
sudo docker exec -u 0 $C rm -f /tmp/tb-selftest.pdf
```

Expected: `"qrOnly":true` and `"qrAndOcr":true` (developer machine: 0.6 s and 0.9 s, child 223 MB). **Either false: STOP**, roll back the processor (section 7): telebirr PDFs would fall back to the 10-character rule only, and a fallback (if on) would fail.

**Memory on the VPS: MANDATORY.** The browser container is limited to 1,536 MB (`compose.browser.yaml`); Chromium (CBE browser retrieval), the server and the reader child share it. The reader child peaked at 362 MB on the genuine telebirr PDF (developer machine). Measure now, and again after acceptance tests 3 and 6:

```bash
free -m                                                                     # host: write down "available"
sudo docker stats --no-stream --format '{{.Name}} {{.MemUsage}} {{.MemPerc}}' $C
sudo docker exec $C sh -c 'for f in memory.current memory.peak memory.max; do printf "%s " $f; cat /sys/fs/cgroup/$f 2>/dev/null || echo n/a; done'   # bytes
```

Pass: `memory.peak` stays below 1,300 MB (about 85 % of the limit) and host "available" stays above 300 MB. Above that: do not go live; tell the developer (options: raise `mem_limit`, or keep CBE browser retrieval off).

```bash
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current    # only after healthy, ready:true, self-test true and memory pass
```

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
| 3 | **Telebirr PDF** enrollment (the downloadable receipt, sent as a File) | approved without typing. **This also confirms D-037-1**: the PDF's *Invoice No.* equals the merchant SMS *transaction number*. Compare them on the receiver's history before sending. `docker logs`: the job line shows `[managed, worker submit_reference]`; note the time (Mistral took 7–29 s on this layout, see D-037-5); then measure memory (section 3) |
| 4 | Telebirr typed reference (existing) | approved |
| 5 | CBE screenshot, automatic mode | approved from the official JSON credit |
| 6 | **CBE downloadable PDF**, automatic mode | approved; `/diagnose` shows `pdf done reference_read`; the claim's amount is the transferred principal, never the total debited; then measure memory (section 3) |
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
- **Timeout only (D-037-5):** remove the `MANAGED_OCR_TIMEOUT_MS` and `MANAGED_OCR_MAX_RETRIES` lines from `$F` and recreate (no new image).

A processor rolled back while the Worker keeps PDFs on: Telebirr PDFs ask for the typed reference again (safe); CBE PDFs keep working.

## 8. Decisions for the founder

- **D-037-1** Telebirr *Invoice No.* = transaction reference. Evidence: the project's 007D/012 findings on genuine telebirr invoices; the receipt's own "verify the payment" QR carries exactly the invoice number; same 10-character shape as the SMS transaction number. Not yet seen side by side with the merchant SMS of the same payment: acceptance test 3 confirms it. Safe either way: a claim needs the exact merchant credit, so a wrong number matches nothing.
- **037P** Telebirr PDF check: in the Mistral-led mode the local reader child starts on the first telebirr PDF (QR decode, and Tesseract only when the QR does not confirm Mistral), with or without the fallback below. Measured (developer machine): child peak 362 MB on the genuine telebirr PDF; added time 0.35 s when the QR confirms Mistral, about 5 s when the printed number must be read. MC-037Q: Mistral misread the genuine Invoice No. again (two I as H) despite the PDF instruction; the QR check corrected it. Measure memory on the VPS (section 3).
- **D-037-5** Mistral timeout. The genuine telebirr PDF took over 20 s (037N, timed out), 6.7 s (037O) and 28.9 s (037Q); the CBE PDF 4.9 s and 11.2 s. With the default (20 s per attempt; a timeout is never retried, it may have been billed) that telebirr PDF would ask the customer to type the reference 2 times in 3. Option: `MANAGED_OCR_TIMEOUT_MS=45000` + `MANAGED_OCR_MAX_RETRIES=0` (section 3): one attempt that may wait 45 s, within the 47 s ceiling and the 120 s verification deadline; screenshots (usually 4–5 s) are unaffected in practice but lose the one retry after a 5xx/429/network error. Configuration only; rollback = remove the two lines and recreate. Recommended for staging, so test 3 measures it.
- **D-037-2** `MISTRAL_FAILURE_FALLBACK=local` (off by default, D-126 unchanged). On: a Mistral outage, timeout or invalid reply is read locally (CBE native PDFs: text layer, about 0.4 s; images and scanned PDFs: Tesseract, 2–5 s) instead of asking the customer to type. Cost: the local reader child (about 400 MB peak) starts on the first failure. The local engine does not find the Telebirr invoice reference (customer types it, as today).
- **D-037-3** Reviewer access to the PDF file itself (download from the case). Not built: opening customer PDFs on a reviewer's machine is a security choice.

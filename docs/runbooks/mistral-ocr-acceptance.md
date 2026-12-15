# Mistral OCR: founder acceptance (MC-INTEGRATION-007D, Mistral-first since 007E, corrections in 007F)

Owner-operated. The developer made **no** paid request and sent no receipt anywhere.

- Never paste the key into a chat or a file in the repository.
- Steps 1–2 are free.
- Steps 5 and 8 cost money; the benchmark prints an estimate first. Steps 11a and 14 are free.

Run everything from the **007F** worktree in one PowerShell window (it contains the 007E Mistral-first processor plus the 007F corrections; the older 007D/007E worktrees print the confusing `undefined request(s)` line and score currency 0/2):

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-007f
function Read-Secret($p) { [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host $p -AsSecureString))) }
```

## 0. Changes in MC-FINAL-RELEASE-012 (read before re-running)

* **CBE documents:** the prompt now says that on a CBE document the reference is the FT number, never a receipt number,
  invoice id, additional reference or link token, and that an account balance is never an amount. The deterministic check
  over Mistral's own OCR text applies the same CBE rule as the local reader (`resolveCbeReference`): one FT on a document
  naming CBE (not telebirr) is the reference; two FTs stay a conflict. Official CBE receipts (enrichment) also get the
  receipt number, fee and VAT from their own labels. The annotation schema (`receipt-v1`) is unchanged.
* **Cache:** the cache key includes the prompt, so results cached before this release are not reused (one new paid
  read for a document seen again). The usage ledger is unaffected.
* **Time:** each receipt now gets at most 50 s and never more than its customer deadline allows (60 s from arrival);
  `MANAGED_OCR_TIMEOUT_MS` is per request and is cut to what is left. Expect `managed OCR failed: no_time` only for jobs
  that waited in the queue too long.

## 1. Check the key (free)

```powershell
$k = Read-Secret 'Mistral API key'            # typed, not shown
$h = @{ Authorization = "Bearer $k" }
(Invoke-WebRequest https://api.mistral.ai/v1/models -Headers $h -UseBasicParsing).StatusCode   # 200 = key accepted
```

A 401 means the key is wrong or revoked.

## 2. List the OCR models (free)

```powershell
(Invoke-RestMethod https://api.mistral.ai/v1/models -Headers $h).data | Where-Object id -like '*ocr*' | Select-Object id, deprecation
```

Expect `mistral-ocr-4-1` in the list. If it is missing or shows a deprecation date, stop and tell the developer. The processor refuses unpinned names such as `mistral-ocr-latest`.

## 3. Give the key to this window only

```powershell
$env:MISTRAL_API_KEY = $k
Remove-Variable k, h
```

It lives only in this PowerShell window until you close it. On the VPS it goes in `processor.staging.env` or `processor.env` (chmod 600; never committed; a different key per environment).

## 4. Settings

```powershell
$env:MANAGED_OCR = 'mistral'                 # off when absent
$env:MISTRAL_OCR_MODEL = 'mistral-ocr-4-1'   # default; pinned
$env:MANAGED_OCR_FALLBACK = 'local'          # local OCR if Mistral fails or is incomplete
# The processor (not the benchmark) also needs these: its durable usage counters and cache live in this folder.
$env:MANAGED_OCR_ENVIRONMENT = 'local'       # local | staging | production
$env:MANAGED_OCR_STATE_DIR = "$PWD\private-qa\managed-ocr-state"
$env:MANAGED_OCR_DAILY_MAX_REQUESTS = '20'   # durable: survive restarts (UTC day / calendar month)
$env:MANAGED_OCR_DAILY_MAX_USD = '0.10'
$env:MANAGED_OCR_MONTHLY_MAX_USD = '1'
```

- In the Mistral console, also set a workspace spending limit (Billing / Limits). The settings above are this program's own counters, not a limit Mistral enforces.
- The benchmark uses its own run limits (`--max-requests`, `--max-spend`) and does not touch the processor's state file.
- When managed OCR is on, **every** receipt goes to Mistral first, including native-text PDFs (007E, D-85). Local engines only fill gaps or take over when Mistral fails.

Operator commands, free and safe at any time (they never need or print the key):

```powershell
node services/receipt-processor/managed-admin.mjs status       # usage today / this month vs limits, cache, switch
node services/receipt-processor/managed-admin.mjs disable      # stop calling Mistral at the next job (no restart)
node services/receipt-processor/managed-admin.mjs enable
node services/receipt-processor/managed-admin.mjs purge-cache  # delete cached extractions of this environment
```

## 5. Smoke test on a FICTIONAL receipt (about $0.01)

```powershell
node scripts/fictional-receipt.mjs private-qa\fictional
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines mistral --estimate-only --out private-qa\benchmark-results\smoke
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines native,tesseract,mistral --allow-paid --max-requests 4 --max-spend 0.05 --out private-qa\benchmark-results\smoke
```

The files say "SYNTHETIC TEST - NOT PROOF OF PAYMENT" and name a fictional app.

**Expected:**

- `mistral 2/2` for the reference and the principal, and **0 confidently wrong**.
- Provider `n/a`: the specimen is fictional, so the provider is correctly not recognised.
- Currency `2/2` (007F). The local engines now report currency too; a missing currency is scored as missing, not left out.
- `Managed usage (mistral): 2 request(s) sent (2 answered, 0 refused before processing, 0 unknown outcome), 2 page(s) measured, estimated $0.01`. No line may show `undefined`, `NaN` or a bare `0 page(s)` after answered requests.

**Routed check (007F, about $0.01 more):**

```powershell
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines routed --allow-paid --max-requests 4 --max-spend 0.05 --out private-qa\benchmark-results\routed
```

Expected: references, principals and currencies `2/2`; routes `managed 2` (or `quality_recovery`), **not** `manual_review`; "What the Worker would do: submit_reference 2"; Stages show Mistral answered and validated 2, with provider listed as missing (fictional bank, by design). Usage: 2 requests, 2 pages measured. Before 007F the same run showed `manual_review` 2, currency 0/2 and 0 pages.

**If it fails:**

- A failure line with `rejected (HTTP 422)` probably means the API wants `schema_definition` instead of `schema` inside `document_annotation_format`, because the docs disagree on the name. Send the developer that line; it has no values in it.
- `auth`, `billing` or `model_unavailable` means the key, the balance or the model; check steps 1–2.

## 6. Look at the structured result

```powershell
Get-Content private-qa\benchmark-results\smoke\summary.md
(Get-Content private-qa\benchmark-results\smoke\results.private.json | ConvertFrom-Json).rows | Where-Object engine -eq 'mistral' | Select-Object id, ok, error, ms, pages, @{n='fields';e={$_.fields | ConvertTo-Json -Compress}}, @{n='notes';e={$_.notes -join ','}}
```

`annotation` in that file is the validated reply. `notes` lists the checks that fired, for example `confusable_sibling_in_text`.

## 7. Privacy checkpoint: before ANY genuine receipt

Do not run step 8 on genuine receipts until every line is true:

| # | Check | Who |
|---|---|---|
| P1 | The client has authorized, in writing, sending their customers' payment receipts to Mistral AI (a processor outside Ethiopia) | Client |
| P2 | The training opt-out is confirmed for this workspace (Mistral console / help article "opt out of my input or output data being used for training") | Owner |
| P3 | Zero Data Retention is either approved by Mistral for this workspace, or the client accepts Mistral's standard retention after reading the Commercial Terms and DPA | Owner + client |
| P4 | Only the minimum is sent: one receipt per request, at most 3 pages; no Files API; the processor drops names before the Worker | Developer (done) |
| P5 | Benchmark outputs stay in `private-qa\` (git-ignored) and are deleted after review (step 13) | Owner |
| P6 | The test receipts are the founder's own, or used with the payers' permission | Owner |

## 8. Limited benchmark on the authorized development set

```powershell
$G = 'C:\Users\naods\Documents\Projects\Masterclass-enrollment\private-qa\genuine\inputs'
npm run receipt:benchmark -- --dir $G --init-truth --out private-qa\benchmark-results\genuine-truth
notepad private-qa\benchmark-results\genuine-truth\ground-truth.template.json   # fill expected values, Save As ...\ground-truth.json
npm run receipt:benchmark -- --dir $G --truth private-qa\benchmark-results\genuine-truth\ground-truth.json --engines mistral,routed --estimate-only
npm run receipt:benchmark -- --dir $G --truth private-qa\benchmark-results\genuine-truth\ground-truth.json --engines native,tesseract,hybrid,mistral,routed --allow-paid --max-requests 40 --max-spend 0.50 --out private-qa\benchmark-results\genuine-1
```

- Give a screenshot and its invoice the **same** transaction id: 11 documents are 7 transactions.
- Expected estimate: about 28 pages, about $0.14 (Mistral-first: the `routed` engine now also sends the native CBE PDFs).
- In `summary.md`, the `routed` line "final fields from Mistral alone" counts documents Mistral completed by itself. `quality_recovery` and the fallback routes needed a local engine. The `mistral` row never includes local results.
- The `hybrid` engine needs the PaddleOCR environment from 007C. Leave it out if that is not installed.

## 9. Compare with the baseline

`summary.md` has one row per engine from the same run. The columns that matter:

- **Confidently wrong** must be 0.
- **Ref (confident)** and **Principal** are what reduce manual entry.

Earlier local results: Tesseract 3/11, PaddleOCR 7/11, hybrid 7/11 exact references (before the 007D parser fixes).

## 10. Estimated and actual usage

- `summary.md` gives this program's estimate.
- The Mistral console usage page gives the real billed pages and amount. Compare the two; report any big difference.

## 11. Switch managed OCR off, back to local OCR

```powershell
Remove-Item Env:MANAGED_OCR
```

- **Without a restart:** `node services/receipt-processor/managed-admin.mjs disable` (on the VPS: `docker compose -p <project> exec receipt-processor node services/receipt-processor/managed-admin.mjs disable`).
- **Permanently:** set `MANAGED_OCR=off` in the env file, then `docker compose ... up -d` to recreate the container.
- Either way, local OCR (`OCR_ENGINE`) is unchanged and takes over at once.

## 11a. Fallback check (free)

In a new window, use a wrong key: a 401 is refused before processing and not billed.

```powershell
$env:MISTRAL_API_KEY = 'wrong-key-for-fallback-test'
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines routed --allow-paid --max-requests 4 --max-spend 0.05 --out private-qa\benchmark-results\fallback
```

Expected: one `managed OCR failed: auth (HTTP 401)` line, after which managed OCR disables itself. Routes show `local_native_fallback` (PDF) and `local_ocr_fallback` (PNG), and both documents are still read. Since 007F: references, principals and currencies `2/2`; usage "1 request(s) sent (0 answered, 1 refused before processing, 0 unknown outcome)", estimated $0.00; Stages show Mistral attempted 1, failed `auth`, fallback 2. B-12 was provisionally accepted on this scenario (founder, 2026-12-14); rerun once on 007F to confirm the corrected counts.

## 12. Clear the key

```powershell
Remove-Item Env:MISTRAL_API_KEY
```

Closing the window also clears it. If the key was ever shown, pasted or committed, revoke it in the Mistral console and create a new one.

## 13. Remove private benchmark output

```powershell
Remove-Item -Recurse -Force private-qa\benchmark-results\smoke, private-qa\benchmark-results\genuine-1
```

Keep only `summary.md` if you want a record: it has counts, no values, no file names.

## 14. Durable limits and admin switch (B-13, free, no key, no receipt)

Uses a throw-away state folder; it never touches a running processor's volume.

```powershell
Remove-Item Env:MISTRAL_API_KEY -ErrorAction SilentlyContinue
npx vitest run tests/unit/managed-state.test.ts tests/unit/managed-ocr.test.ts
$S = 'private-qa\b13-state'; $A = 'services/receipt-processor/managed-admin.mjs'
node $A status  --dir $S --environment local     # first start: new ledger, usage 0 of the limits
node $A disable --dir $S --environment local     # "adminDisabled": true
node $A status  --dir $S --environment local     # still true (stored, survives restarts)
node $A enable  --dir $S --environment local     # "adminDisabled": false
node $A purge-cache --dir $S --environment local # cache entries deleted: 0
```

Expected: the tests pass (the 007F block covers daily/monthly request, page and spend limits, concurrent reservations from several processes, restart persistence, stale reservations, the breaker and the cases below). `status` prints JSON with no key, reference or name.

**Ledger loss (must NOT give a fresh budget):**

```powershell
Remove-Item "$S\managed-ocr-local.sqlite*"
node $A status --dir $S --environment local                          # managed-admin: state_lost: ... exit code 1
node $A reinit --dir $S --environment local                          # refused: needs --confirm-state-loss
node $A reinit --dir $S --environment local --confirm-state-loss     # acknowledged
node $A status --dir $S --environment local                          # new empty ledger
```

**Corruption:**

```powershell
Set-Content "$S\managed-ocr-local.sqlite" 'not a database'
node $A status --dir $S --environment local                          # managed-admin: state_corrupt: ... exit code 1
Remove-Item -Recurse -Force $S
```

A processor that meets a lost, corrupt or locked ledger at start-up logs `MANAGED OCR OFF: <code>`, shows `managedOcr: {"enabled":false,"reason":"state_corrupt"}` (or `state_lost`, `state_unavailable`) on `/health`, and reads every receipt locally. On the VPS: restore the volume backup, or reconcile usage in the Mistral console, run `reinit --confirm-state-loss` inside the container, then restart. If the whole volume (ledger and marker) is lost, the next start looks like a first start: keep the provider-side spending limit as the real cap.

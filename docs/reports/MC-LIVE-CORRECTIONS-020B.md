# MC-LIVE-CORRECTIONS-020B: Final Telebirr financial interpretation and CBE diagnostic readiness

Branch `fix/mc-live-corrections-020b`, from `f4447bd` (release 020, not deployed). Code commit `8ca7acd`; this report is in the commit after it.
It is deployed together with 020, from `03687ad` (019C, deployed).

Every test uses fictional values, the in-memory database and mocked Telegram, Mistral, CBE and Resend. Nothing was deployed, sent or fetched, and CBE was not contacted.

## 1. Executive summary

| Work order | Result |
|---|---|
| WO-01 Unlimited claims | Unchanged from 020 (D-123). No limit of any kind; tested under `ENVIRONMENT=production`. |
| WO-02 Telebirr derivation | **Implemented, for one layout only** (D-125). On the Telebirr transfer-success screen, principal = total − service fee, in integer minor units. When any part of the evidence is missing, the principal stays unknown and the claim still goes ahead on the merchant credit. The broad 020 rule (unlabelled debit + fee = total) is now limited to that layout. |
| WO-03 CBE | No regression. A CBE page can never be recognised as this layout. The explicit CBE fields and the JSON mapping are unchanged, and the six payment journeys pass. |
| WO-04 CBE diagnostics | The 020 diagnostics are kept. The probe was checked against every item on your list. Owner instructions for `mt_bunn25n4edp9` are in section 8, **to be used only after automated retrieval is authorized**. The actual HTTP error is still unknown. |
| WO-05 Cache | `route-v5` → **`route-v6`**. Nothing is deleted. The retest needs a new file, **and must not re-register first** (section 10). |
| 72-hour window | **The implementation counts it from enrollment creation (registration).** The diagnostics runbook and the 020 retest step are corrected; the policy is unchanged. A demo-reset re-registration resets that time (section 10). |

Readiness:
- **Local automated:** ready (1,036 passed, 2 known skips, 0 failed).
- **Deployment:** ready (020 + 020B, no migration).
- **Genuine acceptance:** pending a genuine screenshot on `route-v6`.
- **Unrestricted launch:** not ready (CBE retrieval authorization).

## 2. Exact changes from release 020

| File | Change |
|---|---|
| `services/receipt-processor/extraction.mjs` | Adds `tbTransfer` (recognises the layout) and the page's service fee read from its own line (`pageFee`, 0 allowed), which must agree with the model's reading (`feeKnown`). The 020 headline-as-total rule now requires `tbTransfer`. The derivation step runs after the currency check. |
| `services/receipt-processor/mistral.mjs` | `POLICY_VERSION = 'route-v6'` |
| `tests/fixtures/telebirr-020.ts` (new) | The fictional genuine-layout fixture, moved out of the unit test. Before, the end-to-end file imported it from the unit test, so those 12 tests ran twice, which is why the total went from 1,041 to 1,036. |
| `tests/unit/telebirr-headline-020.test.ts` | Rewritten for 020B (17 tests) |
| `tests/e2e/payment-audit-013.test.ts` | Derived-principal journey, extra-charge journey (not blocked), retest-path test |
| Docs | D-125, D-124 note, MC-020-2, `payment-system-diagnostics.md` window row, correction in the 020 report |

No Worker source changed in 020B.

## 3. Was principal derivation implemented?

**Yes, narrowly.** Conditions, all required:

1. **The layout:** the OCR text contains "Transfer Money", a "Transaction Number/No" label and one "Service Fee" line. It has no CBE naming, and neither the model's reference nor the parser's is an FT reference. Graphical branding, the customer's chosen provider and a minus sign are not used as evidence.
2. **The total:** either the debit-signed unlabelled headline, when no total is printed (020 rule, now limited to this layout), or a labelled total.
3. **The fee:** the page's fee, read deterministically from its own line, equals the model's fee reading. Zero is allowed when printed as 0.00.
4. **No other charge:** no VAT, tax, levy, commission, charge, stamp, discount or penalty line, and no model `vat`, `levy` or `other_charges`. A VAT line is allowed only when the fee label says it includes VAT; it is then not subtracted again.
5. The currency is ETB, there is no amount conflict, the fee is below the total, and no principal is printed.

Then `amountMinor = totalMinor − pageFee`. The note `principal_derived_total_minus_fee` is recorded, and the "missing" or "inconsistent" amount reasons are cleared.

Where it is not applied, the 020 behaviour holds: the total is kept if established, and the principal is unknown. That blocks nothing, because missing receipt amounts contradict nothing; the merchant credit decides. The local engine is not used for this: its parser already declines an unlabelled amount next to a fee line.

## 4. Evidence for the layout interpretation

- **The genuine screen behind 020 (16 Dec, about 15:26 EAT).** It shows a headline of −3,006.00 (ETB) with no label, "Service Fee: −6.00 ETB", type "Transfer Money", a transaction number, and no principal, total, VAT or other charge line. Field for field, it matches the live job `rj_dk8adc6wjra5tj8v`.
- **The two genuine screenshots of 019B** (`c_7isipciu4xrt`, `c_9gn4n52d7b5n`). Both read 3,006 as principal, and the same payments were then verified by typed reference against merchant credits of exactly 3,000.00.
- Together, two payments show headline = merchant principal + 6.00, and none contradicts it.

## 5. Remaining assumptions and missing evidence

- **No Telebirr documentation.** The rule rests on the screens above, not on provider documentation.
- **One fee level seen.** Only the 6.00 fee for a 3,000 transfer has been observed. Other fee levels are assumed to follow the same headline = principal + fee relation; the arithmetic itself hard-codes nothing.
- **Fee including VAT not confirmed.** No genuine screen has shown an "incl. VAT" fee or a separate VAT line. The VAT-included case follows the founder's "avoid double counting" rule; a separate VAT line without "incl" withholds the principal.
- **The live Mistral annotation was never seen** (as in 020).
- **Risk if an uncharged amount exists.** If a future screen debited a charge it does not print, the derived principal would be wrong, and the screenshot claim would be rejected as `receipt_principal_mismatch`. The customer can then type the reference (claims are unlimited) and be approved on the merchant credit. A genuine screenshot after deployment confirms or refutes the rule (section 14, step 2).

## 6. Examples (fictional)

| Screen | amountMinor | totalMinor | feeMinor | Note |
|---|---|---|---|---|
| Transfer Money, `-3,006.00 (ETB)`, Service Fee `-6.00 ETB` | **300000** (derived) | 300600 | 600 | `principal_derived_total_minus_fee` |
| `-5,012.50 (ETB)`, fee `-12.50 ETB` | 500000 | 501250 | 1250 | |
| `−3,002.37 ETB`, fee `−2.37 (ETB)` | 300000 | 300237 | 237 | U+2212 minus, brackets |
| `-3,000.00 (ETB)`, fee `0.00 ETB` | 300000 | 300000 | — | zero is not a fee field |
| Fee "(incl. VAT)" plus a VAT line | 300000 | 300600 | 600 | VAT not subtracted twice |
| Plus a separate VAT, levy or other charge | — | 300600 | 600 | `principal_not_derived_other_charges`; claim approved on the merchant credit (e2e) |
| No fee line, fee unread, or fee readings disagree | — | — | — | `amount_missing`; reference still submitted |
| Unsigned headline | — | — | 600 | not a debit |
| "Transaction Amount: −3,004.00" printed | 300400 (as printed) | 300600 | 600 | explicit wins; contradicts the price |
| Other type ("Buy Airtime"), no transaction-number label, or CBE naming | — | — | 600 | `principal_unlabelled`; not the layout |
| USD | — | — | — | currency `foreign`; amounts withheld |
| Headline equal to a balance line | — | — | 600 | never a balance |

## 7. CBE regression

| Path | Evidence |
|---|---|
| Customer screenshot, native PDF and scanned PDF (Mistral, then `annotationToFields`) | The new unit test runs a CBE receipt through it: provider cbe, FT reference, 300000 / 300575 / 500, and never total − fee on a CBE page. `cbe-amounts-019c` (13 tests) and the six payment journeys of 015 pass unchanged. |
| Official receipt HTML, PDF and image (enrichment) | `cbe-enrichment`, `cbe-receipt` integration and 019B outage tests pass. Their fields come from CBE's own labels (`extractCbeReceiptText`) and the CBE profile. |
| Structured JSON | `fromTransactionDetail` is unchanged; the 016/017 JSON tests and the 019C mapping tests pass. |
| Policies | 8 enrichment attempts, 7-day SMS retention and the 120 s deadline are unchanged. |

The layout check rejects any text naming CBE and any FT reference, so a CBE layout can never take the Telebirr path.

## 8. CBE diagnostic readiness (WO-04)

**The 020 log line is kept unchanged.** It reads `route=json|page cbe_http_status=… error=… ms=… | outcome=… retryable=… (worker_post_http_status=…)`.

**The probe `scripts/cbe-receipt-probe.mjs`, checked:**

| Requirement | Status |
|---|---|
| Only the supported routes | Yes: `retrieveReceipt`, the receipt page with the processor's host, redirect and size rules, and `retrieveTransactionDetail` on the fixed official JSON path. No headers, cookies or proxies are added. |
| JSON and page told apart | Yes: separate `page` and `transactionDetail` outputs. |
| Actual HTTP status | Yes: JSON `httpStatus`. Since 020, a page failure prints `{ ok: false, error, status }`. |
| CBE versus Worker | The probe never contacts the Worker or D1; every status it prints is CBE's. |
| Nothing private printed | It prints kinds, byte and line counts, field names and yes/no answers only, never the link, token, names, reference, account or amounts. |
| Records untouched | It makes no Worker call, so it cannot change a merchant transaction, create or allocate a credit, or re-queue anything. |

**Diagnosing `mt_bunn25n4edp9`. Only after automated retrieval from CBE is authorized in writing:** the probe itself is an automated request to CBE with a genuine token.

1. Deploy 020 + 020B (section 12), so the probe prints the page status too.
2. On the merchant phone, open the CBE SMS of 16 Dec, about 15:20 EAT (12:20:25 UTC), the one that created `mt_bunn25n4edp9`, and copy only its receipt link. Do not query D1 for the raw SMS.
3. On the VPS:
   ```bash
   cd /opt/ms-trading/current
   read -rs LINK            # paste the link; it is not echoed and not stored in history
   sudo docker exec -i -e LINK="$LINK" ms-receipts-staging-receipt-processor-1 node --input-type=module - < scripts/cbe-receipt-probe.mjs
   unset LINK
   ```
4. Read the result:

   | Output | Meaning |
   |---|---|
   | `transactionDetail.access: 'REFUSED by CBE'`, `httpStatus` 401 or 403 | CBE refuses server retrieval. This is an authorization matter, not a code defect. Nothing is retried; ask CBE for supported access. |
   | `httpStatus: 404` (and the page `status: 404`) | The token is unknown or expired at CBE. |
   | `access: 'granted (HTTP 200, JSON)'` | Retrieval works now, so the 12:20 failure was earlier or transient. Re-queueing `mt_bunn25n4edp9` remains a founder-authorized single-row action (017 §9); nothing re-queues it automatically. |
   | `error: 'unsupported'`, or anything else | Send the output; it contains no private data. |

No CBE retrieval change is made or proposed until that output exists. Mocked tests do not establish the live status.

## 9. Unlimited claims (D-123)

No count exists in any path or environment. 020B adds no limit. The tests for 5, 10, 50 and 100 earlier claims, the production configuration, 50 typed timeouts then approval, six receipt claims then approval, and the safeguards (one open claim, `credit_allocated`, ended enrollments, one active receipt job) all pass. The Mistral daily budget and circuit breaker sit in the processor and are untouched; their own tests pass.

## 10. OCR cache policy and safe retest

**Policy.** `route-v6` is required, because the reading of the same bytes changes (the principal is now derived).
- v4 and v5 cache rows stay on `ms-receipts-staging_receipt-state` and are ignored.
- The Mistral ledger, receipt jobs and claims are untouched.
- Re-reading a file already read under v5 costs one Mistral page.

**The 72-hour window (corrected).** The payment's time (the merchant credit's time) must fall between 1 h before the enrollment was created and 73 h after it. Under demo reset, **Complete Registration re-creates that time** (018B re-selection writes `created_at = now`). So a customer who pays, then replays the registration more than an hour later, has made that payment fall outside the window: the claim is rejected `outside_payment_window` and the credit stays available. The new test "retesting an earlier payment" pins this. The policy is unchanged.

**Safe retest of the live Telebirr receipt** (`e_mhrd55a5tk29`), with no new transfer:

1. Check, read-only, that the payment is still inside the window:
   ```powershell
   npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT e.created_at AS enrolled, c.occurred_at AS paid, c.amount_minor, c.status FROM enrollments e, incoming_credits c WHERE e.id = 'e_mhrd55a5tk29' AND c.provider = 'telebirr' AND c.status = 'available' ORDER BY c.created_at DESC LIMIT 3"
   ```
   It is usable when `amount_minor` is 300000, `status` is `available`, and `paid` is no earlier than `enrolled` − 1 h and no later than `enrolled` + 73 h. No reference is printed.
   - If `enrolled` is later than `paid` + 1 h, the enrollment was re-registered after the payment. That payment can then no longer be approved for it, and records must not be edited. A new small payment, made after the current registration, is the only clean test.
2. Do **not** send `/start` or complete registration again. Send `/status`; it shows Submit Receipt.
3. Submit Receipt, then Telebirr, then a **new** screenshot of the same transaction, or the image sent as a **File**. Not a forwarded copy of the earlier photo, which would reuse the old reading.
4. Expect "Receipt received", then Message A, then approval and the invitation, with nothing typed.

## 11. Regression and build

| Check | Result |
|---|---|
| `npm run verify` (exit 0) | secrets check 800 files OK; 67 messages, 26 buttons; lint; typecheck; **1,036 passed, 2 skipped (known opt-in), 0 failed** (69 files); Worker dry run 1,280.01 KiB, gzip 277.08 KiB |
| Local Node v22.19.0 (the image's) | `POLICY_VERSION` route-v6 |
| Docker image | **Not built here:** Docker Desktop isn't running and was not started. The VPS build is the check. |
| Migrations since `03687ad` | none |

WO-06 coverage, by case:

| Cases | Where |
|---|---|
| 1–14 | unit `telebirr-headline-020` |
| 15–20 | e2e "genuine telebirr layout": approved, extra charge not blocked, no evidence, wrong principal, allocated reference, manual fallback |
| 21 | unit (CBE through the same function) and `cbe-amounts-019c` |
| 22 | JSON tests (016/017/019C) |
| 23–24 | e2e unlimited claims (020) |
| 25 | `cbe-diagnostics-020` and e2e diagnostics |

## 12. Combined deployment (020 + 020B)

| Component | Changes | Independent? |
|---|---|---|
| Worker | 020 only: no claim count, message removed | Yes. With the 019C processor, claims are unlimited but the old Telebirr reading stays. |
| Processor | 020 + 020B: headline rule, derivation, route-v6, diagnostics | Yes. It posts only existing fields and reason codes. With the 019C Worker, the 5-claim limit applies. |
| D1 / config / secrets / Android / webhook | none | — |

Deploy both, Worker first.

**1. Nothing in flight (read-only)**
```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
$B = "fix/mc-live-corrections-020b"
cd "$Stg\apps\worker"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT (SELECT count(*) FROM payment_claims WHERE status IN ('pending','review')) AS open_claims, (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) AS open_jobs"
#   both 0: proceed.
```

**2. Worker** (the git-ignored `wrangler.staging.jsonc` is untouched)
```powershell
git -C $Repo log --oneline -1 $B                                         # the 020B report commit (after 8ca7acd)
git -C $Stg status --short                                               # nothing
git -C $Stg log --oneline -1                                             # 03687ad
git -C $Stg merge --ff-only $B
git -C $Stg diff --name-only 03687ad HEAD -- apps/worker/migrations     # must print nothing
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler deployments list --config wrangler.staging.jsonc            # WRITE DOWN the current (019C) version id
$Prev = "<that version id>"
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-020b-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

**3. Processor archive** (owner's PC)
```powershell
cd $Repo
$V = "final-020b-" + (git rev-parse --short $B)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" $B
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
$V
```

**4. Processor build and start** (`ssh ms-trading`; `V` is the printed value). The release symlink moves only after the health check.
```bash
V=final-020b-xxxxxxx
sha256sum ~/ms-trading-$V.tar.gz                         # equals the PowerShell hash
sudo docker image ls ms-trading/receipt-processor        # final-019c-03687ad stays (rollback image)
readlink /opt/ms-trading/current                         # .../releases/final-019c-03687ad
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:$V .
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
```

**5. Verify, then move the symlink**
```bash
C=ms-receipts-staging-receipt-processor-1
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker inspect $C --format '{{.State.Health.Status}}'     # healthy within about 20 s
sudo docker logs --tail 20 $C                                  # polling; no 401; "CBE receipt enrichment ON ... transaction-detail JSON ON"
sudo docker exec $C node --input-type=module -e "const m=await import('/app/services/receipt-processor/mistral.mjs');const r=await import('/app/services/receipt-processor/routed.mjs');const c=await import('/app/services/receipt-processor/cbe-receipt.mjs');console.log(m.POLICY_VERSION, r.TOTAL_BUDGET_MS, typeof c.describeEnrichment)"   # route-v6 110000 function
sudo docker volume ls | grep ms-receipts-staging_receipt-state   # the same volume: cache and Mistral ledger kept
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current   # only after "healthy"
readlink /opt/ms-trading/current                                   # .../releases/final-020b-...
```
Then `/diagnose` in the bot shows 120 s, the database and Telegram connected, and the processor polling.

**6. Controlled client acceptance:** section 14.

## 13. Rollback

**Processor:**
```bash
P=final-019c-03687ad
sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
cd /opt/ms-trading/releases/$P
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
```
**Worker:**
```powershell
cd "$Stg\apps\worker"
npx wrangler rollback $Prev --config wrangler.staging.jsonc
```
- No data or schema changed, and the D1 export is the restore point.
- After a Worker rollback, the 5-claim limit applies again to new claims.
- Cache rows for v5 and v6 stay and are ignored by `route-v4`.

## 14. Genuine client acceptance checklist

1. `/diagnose`: 120 s, the processor polling; the container prints `route-v6`.
2. **Telebirr screenshot of the genuine layout** (section 10, or a new payment made after registering): no typing, approval, invitation. Optionally run the 019B cache probe: notes `headline_debit_is_total` and `principal_derived_total_minus_fee`; amount 300000, total 300600, fee 600.
3. **`e_mhrd55a5tk29`** (5+ earlier claims): accepted, with no limit message (EN and AM).
4. Telebirr typed reference: approved in seconds.
5. A reference never paid: Message B after about 2 minutes; resubmitting works any number of times.
6. A wrong amount and a reused reference keep their own rejections.
7. **CBE, only after retrieval is authorized:** the `CBE enrichment` log line after the next CBE SMS, or the section 8 probe for `mt_bunn25n4edp9`.
8. Kmoney in English and Amharic: 500 ETB commission and one report after allocation.
9. During testing, do not replay the registration between paying and submitting; that payment would fall outside the window (section 10).

## 15. Commit

Code `8ca7acd`; this report is in the commit after it, on `fix/mc-live-corrections-020b` (020 + 020B combined).

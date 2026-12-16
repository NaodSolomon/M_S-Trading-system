# MC-LIVE-CORRECTIONS-020: Unlimited payment claims, genuine Telebirr layout, CBE retrieval diagnostics

Branch `fix/mc-live-corrections-020`, from `03687ad` (release 019C, deployed). Code commit `284ed68`; this report is in the commit after it.
Every test uses fictional values, the in-memory database and mocked Telegram, Mistral, CBE and Resend. Nothing was deployed, sent or fetched.

## 1. Executive summary

| Work order | Result |
|---|---|
| WO-01 Unlimited claims | **Done.** There was one enforcement point (`submitClaim`, 5 per enrollment per 24 h). It is removed in every environment. The `too_many_claims` result and message (EN-51) are gone. No replacement count was added. Enrollment `e_mhrd55a5tk29` can submit again with no database change. |
| WO-02 Telebirr layout | **Root cause reproduced and fixed.** Mistral's unlabelled headline `-3,006.00 (ETB)` was accepted as the principal. Run on the 019C code, a fictional copy of the screen gives the live job's six values exactly. The headline is now the **total** (`amountMinor` none, `totalMinor` 300600, `feeMinor` 600), and the 3,000 merchant credit decides. |
| WO-03 Cache | `POLICY_VERSION` `route-v4` → **`route-v5`**, and the prompt text changed, so v4 readings are never reused. **Note:** the Worker reuses a finished job when the *same Telegram file* is sent again for the same enrollment. Retesting needs a new screenshot (section 10). |
| WO-04 CBE diagnostics | **Done.** One sanitized log line per enrollment shows each route with CBE's own HTTP status, the outcome, whether it is retried, and the Worker's post status, kept separate. **The cause of `mt_bunn25n4edp9`'s `http_error` is still unknown.** The next enrichment, or the owner probe, will show it. |

Readiness:
- **Local automated:** ready (1,041 passed, 2 known skips, 0 failed).
- **Deployment:** ready. The Worker and the processor change; there is no migration, and either component can go on its own.
- **Genuine client acceptance:** pending. It needs a genuine Telebirr screenshot on the new processor (section 18).
- **Unrestricted commercial launch:** not ready. CBE authorization is unconfirmed (section 19).

## 2. Founder decision D-123: claims are unlimited

Recorded in `docs/decisions/REGISTER.md`. D-115 is struck through and marked **permanently superseded**, and D-110's claim-limit clause is marked superseded.

- **Applies everywhere:** testing and commercial production, CBE and Telebirr, English and Amharic, all three categories, typed, screenshot, PDF and partial-receipt claims.
- **No variants:** no configurable count, no test-only bypass, no production switch.
- **Runbook:** `automatic-payment-approval.md` now says no limit should be restored when testing ends. No document anywhere instructs restoring one.

## 3. Enforcement points removed

| Where | What |
|---|---|
| `apps/worker/src/enrollment/service.ts` | `MAX_CLAIMS_PER_ENROLLMENT = 5` and the 24-hour `count(*)` query. Every path (typed, screenshot, PDF, partial receipt, both languages) creates claims through `submitClaim`; there was no other count. |
| `apps/worker/src/telegram/customer.ts` | `too_many_claims` removed from `SUBMIT_VIEWS`, `submitFromFlow` and `submitView`. An old queued outbox job with that view now renders nothing. |
| `apps/worker/src/telegram/messages.ts` | Message `too_many_claims` (EN-51) deleted. The catalogues are regenerated (67 messages), and the coverage report marks P08 as removed. |
| `tests/helpers/enrollment-harness.ts` | The HTTP 429 mapping is removed. |

No admin diagnostic ever displayed an allowance (`/diagnose` and `/stats` only count claims by status), so nothing changed there.

**Still in place:**
- one open claim per enrollment (`claim_already_open`);
- one active receipt job per customer;
- the same file once per enrollment;
- the 120 s deadline;
- an exact reference, an exact merchant principal and receiving account, and an unused credit (`credit_allocated` on reuse);
- the 72-hour window;
- file-size and format limits, the Mistral budget and circuit breakers;
- device authentication and webhook idempotency.

## 4. Telebirr: live failure reproduced

Live job `rj_dk8adc6wjra5tj8v`:

```
amountMinor 300600, totalMinor null, feeMinor 600, reference found, no uncertainty, no conflict, reasons [provider_unknown]
```

The fixture `tests/unit/telebirr-headline-020.test.ts` (`screen()` / `headlineAnn()`) copies the screen's structure with fictional values:

```
Successful / # -3,006.00 (ETB) / Transaction Time / Transaction Type: Transfer Money / Transaction To / Transaction Number /
Service Fee: -6.00 ETB / Finished
```

There is no "telebirr" text, because the logo is graphical. The Mistral reply puts the headline in `principal_amount` with no label and no total.

Running the **019C** `extraction.mjs` (`03687ad`) on it printed:

```
{"amountMinor":300600,"totalMinor":null,"feeMinor":600,"uncertain":false,"conflict":false,"reference":true,"reasons":["provider_unknown"]}
```

That is identical to the live job. On the new code the same input gives `totalMinor` 300600, `feeMinor` 600, no principal.

## 5. Root cause

`annotationToFields` kept whatever Mistral returned in `principal_amount` unless one of the 019B guards fired. None of them could fire here:
- the label check found no label at all;
- the "principal equals the total while a fee is printed" check needs a total, and none was printed;
- the parser found no labelled total.

The local parser was never the problem. On a page that prints a fee line, it never treats an unlabelled ETB amount as the principal.

In the Worker, `receiptEvidenceReasons` then compared 300600 with the 300000 price and would have rejected the claim as `receipt_principal_mismatch`. For this enrollment, the claim was refused earlier by the claim limit.

## 6. Assumptions still to confirm on a genuine screenshot

- **The live Mistral annotation itself was not seen.** That the headline went into `principal_amount` with no label is inferred: it is the only reading that gives all six observed values.
- **The headline is the total debit** (3,006 = 3,000 + 6). This is consistent with the 3,000 merchant credit of the earlier manual verifications. Telebirr does not document it.
- Section 18, step 2 confirms both. The read-only `scripts/receipt-cache-probe.mjs` (019B) shows the reading's notes; `headline_debit_is_total` is the expected one.

## 7. Financial classification correction (D-124)

The new rule in `services/receipt-processor/extraction.mjs` runs after the 019B guards. A principal is kept only when one of two things holds:
- its printed label is a principal label (`amount`, `principal`, `paid`, `sent`, `transferred`, `settled`, `payment`) and that label appears on the page; or
- the deterministic parser read the same number under such a label.

An unlabelled amount becomes the **total** only when all of these hold:
- it is printed as a debit (leading `-` or `−`);
- a fee is itemised and is smaller than it;
- no total is printed or labelled.

Otherwise it stays **unknown** (`amount_missing`, the existing fallback).

- **Nothing invented:** nothing is subtracted, and no fee or amount is hard-coded.
- **Contradictions survive:** an explicitly labelled wrong principal still contradicts (`receipt_principal_mismatch`), and a total outside 3,000–3,100 still contradicts (`receipt_total_out_of_tolerance`).
- **No gap-filling:** the result carries `amount_inconsistent` ("a total in the principal's place"), so the local engine is not started to fill the gap. If the local engine reads the same 300600, it equals the total and stays unconfirmed.
- **Provider unchanged:** graphical branding still gives `provider_unknown`, which is never treated as Telebirr. The claim's provider is the receiving account the customer chose, as before.
- **Prompt:** `principal_label` must be copied from the page and be null when none is printed, so the model is told not to invent one.

## 8. OCR cache and de-duplication (WO-03)

| Layer | What happens to a receipt read under 019C |
|---|---|
| Processor cache (SQLite on `ms-receipts-staging_receipt-state`) | The key includes `POLICY_VERSION` and the prompt hash. Under `route-v5` the same bytes are read again: one billed Mistral page. v4 rows remain and expire on their own. Nothing is deleted and the ledger is untouched. |
| Worker job de-duplication | `receipt_jobs` is unique per (enrollment, Telegram `file_unique_id`). **The same Telegram file sent again for `e_mhrd55a5tk29` reuses `rj_dk8...` and its 300600 reading.** The claim would be rejected as a principal mismatch: harmless, and the customer can try again now that claims are unlimited. |
| New attempt | A new screenshot, or the same image sent as a *file* (document), is a new `file_unique_id`, so it gets a new job and a new reading under `route-v5`. |
| Allocated references | `credit_allocated`, whatever the reading. |

Historical jobs and claims are not modified. Demo reset re-prices the same enrollment, so de-duplication still applies after `/start`.

## 9. CBE diagnostics (WO-04)

In `services/receipt-processor/cbe-receipt.mjs`, `retrieveReceipt` now returns CBE's HTTP status with each failure, as `retrieveTransactionDetail` already did. `enrichReceipt` takes an optional `trace`. The processor logs one line per enrollment:

```
CBE enrichment mt_bun... route=json cbe_http_status=403 error=http_error ms=812 | outcome=http_error retryable=false (worker_post_http_status=200)
CBE enrichment mt_bun... route=json cbe_http_status=404 error=http_error ms=310 | route=page cbe_http_status=404 error=http_error ms=220 | outcome=http_error retryable=false (worker_post_http_status=200)
enrichment lease: worker_http_status=500
```

The 403 is illustrative only; the live status is unknown.

Three statuses are kept separate:
- **`cbe_http_status`:** CBE's response, per route (`json` = transaction detail, `page` = receipt page). It is `none` for network, DNS and timeout failures.
- **`worker_post_http_status`:** the Worker's answer to the result post. This is the old "post 200".
- **`worker_http_status` on lease:** the Worker's lease response.

**What can make `mt_bunn25n4edp9` `http_error` with JSON on:**
- the JSON returned 401 or 403, which is final and skips the page; or
- the JSON returned another non-2xx status (for example 404), the page route then ran, and the page also returned a non-200, non-5xx status.

The new line tells these apart. `http_error` is final in the Worker, as before, so the transaction is not retried automatically.

To learn its status without a new payment, the owner can run the existing read-only probe (`scripts/cbe-receipt-probe.mjs`, MC-CBE-JSON-INTEGRATION-016 §6) with that SMS's link. It prints both HTTP statuses (the page result now includes `status`) and nothing else.

Retry classes, the 8-attempt schedule (about 68.6 h), 7-day retention, final 401/403/404, unreadable, conflicts and the one-credit rule are unchanged. There are no proxies, no copied headers and no new endpoints.

**Privacy:** the line holds only route names, integers and fixed error codes, plus the first 6 characters of the opaque job id, which is not a payment identifier. The Worker contract is unchanged (`status` is never posted). A test checks that the token, link, host, reference, account, amount and names never appear.

## 10. Safe retest of the live Telebirr receipt (no new transfer)

1. Deploy (section 16).
2. Check the merchant credit is still unused, read-only:
   ```
   SELECT id, amount_minor, status, created_at FROM incoming_credits WHERE provider='telebirr' AND status='available' ORDER BY created_at DESC LIMIT 5
   ```
   It should be 300000 and `available`. **Correction (020B):** the 72-hour window counts from the enrollment's creation (registration), not from the payment: the payment's time must be no earlier than 1 h before the enrollment was created and no later than 73 h after it (see MC-LIVE-CORRECTIONS-020B §10).
3. In Telebirr, open the same transaction and take a **new** screenshot, or send the original image as a **File**. Do not forward the earlier Telegram photo.
4. In the bot: Submit Receipt, then Telebirr, then the new screenshot. Expect "Receipt received", then Message A, then approval and the invitation, without typing anything.
5. If the processor log shows `ok` but the claim is rejected `receipt_principal_mismatch`, the old file was reused: repeat step 3.

## 11. Financial safeguards preserved

- Exact reference and principal matching, the receiving account and merchant-device association.
- Independent merchant evidence, one credit per reference, and atomic allocation.
- Receipt contradictions, the 0–100 ETB total tolerance, and the 120 s deadline with no reopening of ended claims.
- The 72-hour window, unlimited receipt uploads with one active job, the Mistral-first route with local fallback, and the 110 s ceiling.
- CBE JSON mapping and gzip, the retry schedule and retention.
- Messages A and B, demo reset and reselection, migration 0014, Kmoney-only reports, prices, commissions, invitations and Android.

The only policy changed is the claim count.

## 12. Tests

**Unlimited claims:** `tests/e2e/payment-audit-013.test.ts`, "MC-LIVE-CORRECTIONS-020: payment claims are unlimited"
- 5, 10, 50 and 100 earlier claims, mixed providers and repeated references, never block the next; all 100 are kept and the message no longer exists.
- The same under `ENVIRONMENT=production`.
- 50 timed-out typed attempts in the bot, then approval, the invitation and one commission.
- Six screenshot or PDF claims, then the seventh approved.
- Safeguards still hold: `claim_already_open`, `credit_allocated`, `enrollment_expired`, `enrollment_paid`, and the other customer is unaffected.
- Demo reset neither restores a count nor erases history.
- The 014 test is updated: the same-day retry after 5 timeouts is approved.

**Telebirr, unit:** `tests/unit/telebirr-headline-020.test.ts`, 12 tests
- The reproduction.
- Other amounts and fees, including the U+2212 minus.
- A total out of tolerance.
- An invented or non-principal label.
- An explicit principal, an explicit total, and a wrong explicit principal.
- No fee, zero fee and no sign, all left ambiguous.
- Balance; foreign currency.
- An ambiguous character or a confusable sibling in the reference.
- A local merge cannot restore the headline.

**Telebirr, e2e:** "genuine telebirr layout, end to end", through bot → Worker → poller → router → mocked Mistral
- Approved and invited with nothing typed.
- No evidence: Message B.
- A 3,006 merchant credit never matches.
- An allocated reference is refused.
- An uncertain reference gets the manual fallback, and the typed reference is approved.

**Telebirr, existing:** incorrect receiving account (unassociated phone or account), PDF journeys and the managed/local disagreement are covered in the 013/015/019/019B tests, which pass unchanged.

**CBE:**
- Unit `tests/unit/cbe-diagnostics-020.test.ts`: 401 and 403 final with no page attempt; 404 per route; 429 and 500/502/503/504 retryable; page status; network versus timeout; Worker lease and post statuses; a no-leak check.
- E2e "sanitized CBE enrichment diagnostics": 403 final; 404 on both routes; 503 kept pending, then success with exactly one credit; no leaks.
- `tests/integration/cbe-receipt.test.ts`: the retrieval assertions now include `status`.

## 13. Regression and build

| Check | Result |
|---|---|
| `npm run verify` (exit 0) | secrets check 798 files OK; 67 messages, 26 buttons; lint; typecheck; **1,041 passed, 2 skipped (known opt-in), 0 failed** (69 files); Worker dry run 1,280.01 KiB, gzip 277.08 KiB |
| Processor modules on local Node v22.19.0, the image's version | `POLICY_VERSION` route-v5, `TOTAL_BUDGET_MS` 110000, `describeEnrichment` loads |
| Docker image | **Not built here:** Docker Desktop isn't running and was not started. The VPS build in step 4 is the check. |
| Migrations since `03687ad` | none |

## 14. Files changed

**Worker**
- `apps/worker/src/enrollment/service.ts`
- `apps/worker/src/telegram/customer.ts`
- `apps/worker/src/telegram/messages.ts`

**Processor**
- `services/receipt-processor/extraction.mjs`
- `services/receipt-processor/mistral.mjs`
- `services/receipt-processor/cbe-receipt.mjs`
- `services/receipt-processor/cbe-receipt.d.mts`

**Tests**
- `tests/e2e/payment-audit-013.test.ts`
- `tests/integration/cbe-receipt.test.ts`
- `tests/helpers/enrollment-harness.ts`
- `tests/unit/telebirr-headline-020.test.ts` (new)
- `tests/unit/cbe-diagnostics-020.test.ts` (new)

**Docs**
- `docs/decisions/REGISTER.md` (D-123, D-124; D-115 and D-110 marked superseded)
- `docs/registers/ISSUES.md` (MC-020-1/2/3)
- `docs/runbooks/automatic-payment-approval.md`
- `docs/localization/telegram-message-catalog-en.md`, `docs/localization/telegram-message-catalog-am.md`, `docs/localization/localization-coverage-report.md`
- this report

## 15. Deployment components

| Component | Changes? | Independent? |
|---|---|---|
| Cloudflare Worker | yes (claim count, message) | Yes: with the 019C processor, claims are unlimited but the Telebirr headline is still read as principal. |
| Receipt processor | yes (headline rule, route-v5, diagnostics) | Yes: it posts only existing fields and reason codes. With the 019C Worker, the 5-claim limit still applies. |
| D1 schema / config / secrets / Android / webhook | no | — |

Deploy both, Worker first. Neither is time-critical, but a claim open while the Worker is replaced is unaffected either way.

## 16. Deployment (owner)

**1. Nothing in flight (read-only)**
```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
cd "$Stg\apps\worker"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT (SELECT count(*) FROM payment_claims WHERE status IN ('pending','review')) AS open_claims, (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) AS open_jobs"
#   both 0: proceed.
```

**2. Worker** (the git-ignored `wrangler.staging.jsonc` is untouched)
```powershell
git -C $Repo log --oneline -2 fix/mc-live-corrections-020                # 284ed68, then the report commit
git -C $Stg status --short                                               # nothing
git -C $Stg log --oneline -1                                             # 03687ad
git -C $Stg merge --ff-only fix/mc-live-corrections-020
git -C $Stg diff --name-only 03687ad HEAD -- apps/worker/migrations     # must print nothing
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler deployments list --config wrangler.staging.jsonc            # WRITE DOWN the current (019C) version id: $Prev
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-020-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

**3. Processor archive** (owner's PC)
```powershell
cd $Repo
$V = "final-020-" + (git rev-parse --short fix/mc-live-corrections-020)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" fix/mc-live-corrections-020
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
$V
```

**4. Processor** (`ssh ms-trading`; `V` is the printed value)
```bash
V=final-020-xxxxxxx
sha256sum ~/ms-trading-$V.tar.gz                         # equals the PowerShell hash
sudo docker image ls ms-trading/receipt-processor        # final-019c-03687ad stays for rollback
readlink /opt/ms-trading/current                         # .../releases/final-019c-03687ad
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:$V .
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current
```
The same project, env file and volume keep every setting, the Mistral ledger and the cache. Nothing is deleted.

**5. Verify**
```bash
C=ms-receipts-staging-receipt-processor-1
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker inspect $C --format '{{.State.Health.Status}}'     # healthy within about 20 s
sudo docker logs --tail 20 $C                                  # polling; no 401; "CBE receipt enrichment ON ... transaction-detail JSON ON"
sudo docker exec $C node --input-type=module -e "const m=await import('/app/services/receipt-processor/mistral.mjs');const r=await import('/app/services/receipt-processor/routed.mjs');const c=await import('/app/services/receipt-processor/cbe-receipt.mjs');console.log(m.POLICY_VERSION, r.TOTAL_BUDGET_MS, typeof c.describeEnrichment)"   # route-v5 110000 function
readlink /opt/ms-trading/current                               # .../releases/final-020-...
sudo docker volume ls | grep ms-receipts-staging_receipt-state
sudo docker logs --since 24h $C | grep "CBE enrichment"         # after the next CBE SMS: the route and CBE's status
```
Then `/diagnose` in the bot shows 120 s, the database and Telegram connected, and the processor polling.

## 17. Rollback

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
npx wrangler rollback $Prev --config wrangler.staging.jsonc       # the version id written down in step 2
```
- No data or schema changed, and the D1 export from step 2 is the restore point.
- After a Worker rollback, the 5-claim limit applies again to new claims, and `e_mhrd55a5tk29` would be blocked again.
- `route-v5` cache rows stay and are ignored by `route-v4`.

## 18. Genuine client acceptance checklist

1. `/diagnose`: 120 s, the processor polling, `route-v5` (step 5).
2. **Telebirr screenshot, genuine layout** (section 10, or a new 3,000 payment): no typing, approval, invitation. Optionally run the cache probe, which should show `headline_debit_is_total`, `totalMinor` 300600, `feeMinor` 600.
3. **`e_mhrd55a5tk29`** (5+ earlier claims): the submission is accepted, with no limit message, in English and Amharic.
4. Telebirr typed reference: approved in seconds.
5. A reference never paid: Message B after about 2 minutes. Submitting again works as many times as needed.
6. A wrong amount and a reused reference keep their own rejections.
7. **CBE:** after the next genuine CBE SMS, read the `CBE enrichment` log line. It shows the route and CBE's HTTP status. A 401/403 means CBE refuses automated retrieval (an authorization question, not a code defect). Or run the probe on `mt_bunn25n4edp9`'s link.
8. Kmoney in English and Amharic: 500 ETB commission and one report after allocation.

## 19. Remaining operational limitations

- **CBE:** automated retrieval is unauthorized and unconfirmed. `mt_bunn25n4edp9`'s status is unknown until it is logged or probed, and `http_error` is final; re-queueing it needs a founder-authorized single-row action, as for `mt_ps2cit8hmma5` (017 §9).
- **Telebirr:** the headline semantics (D-124) rest on one genuine screen and the merchant credits of earlier payments. A Telebirr screen with no fee line leaves the amount unknown, which is safe: the claim is still decided by the merchant credit.
- **No claim limit:** nothing limits repeated attempts with guessed references except the requirement of an unused merchant credit with the exact reference, principal and receiving account, plus one open claim at a time (D-106 redemption risk unchanged).
- **Resend:** the `onboarding@resend.dev` sender only reaches the Resend account owner.
- **Not run:** the Docker image build, and physical-phone acceptance on the client's device.

## 20. Commit

Code `284ed68`; this report is in the commit after it, on `fix/mc-live-corrections-020`.

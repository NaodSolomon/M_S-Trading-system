# MC-FINAL-INTEGRATION-017: combined release (Kmoney-only reports, CBE JSON compression)

Date: 2026-12-16. Branch `fix/mc-final-integration-017`, baseline `ec1de37` (MC-CBE-JSON-INTEGRATION-016, which contains 016A). Code commit `a4c21e1`.

## 1. Executive summary

| Work order | Outcome |
| --- | --- |
| WO-01 Kmoney-only reports | **Done.** Bertemios and M_S Trading never send a report; checked when the job is queued and again when it is sent |
| WO-02 Combined release | **Ready.** Staging (`aca35c7`) fast-forwards to this branch; nothing diverged |
| WO-03 CBE JSON compression | **Fixed.** `identity` was already requested; a gzip reply is now decoded within limits instead of refused |
| WO-04 CBE validation and probe | Mapping unchanged and confirmed. A CBE refusal (401/403) is now final. The probe also reports content type and encoding |
| WO-05 Telebirr | **Unchanged.** No regression found; no Telebirr source touched |
| WO-06 Regression | `npm run verify`: **931 passed, 2 known skips, 0 failed**; Worker build OK; processor image built and checked |

Readiness: deployable to staging for controlled acceptance. **Not** commercially production-ready: CBE server access is unconfirmed, and nothing here was tested against the genuine CBE service, a genuine payment or a real email send.

## 2. Final D-116 reporting decision

The 016A Bertemios demonstration report is **rejected** by the founder. D-116 now reads, in short:

- `INFLUENCER_REPORT_MODE=per_payment` (temporary): one Kmoney report per confirmed, allocated Kmoney-link payment, only to `EMAIL_TEST_RECIPIENT`.
- Bertemios and direct M_S Trading payments never send a report, in either mode.
- `daily` (default, commercial): one Kmoney report a day at 00:05 Addis Ababa time to `INFLUENCER_1_EMAIL`. Scheduler unchanged.

## 3. Kmoney-only implementation

- **Queued only for Kmoney.** In `allocate()`, the outbox job is inserted in the same database batch as the allocation, only when `pricing_basis = 'influencer1_link'`.
- **Sent only for Kmoney.** `sendPaymentReport` re-reads the allocation and skips anything else. This stops a Bertemios job that the 016A build may have queued: staging is at 016A, so if it ran in `per_payment` mode such jobs can exist. They are skipped, and no live outbox row is edited.
- **Bertemios layout removed.** `buildSnapshot` and `renderReportEmail` are back to their pre-016A form, so the Kmoney layout and commission figures are exactly the daily ones.
- **Unchanged:**
  - de-duplication: outbox `dedupe_key` and Resend idempotency key `influencer-report:<allocationId>`;
  - retries: 5 attempts, then an admin alert;
  - payment safety: an email failure never touches the payment or the invitation;
  - Bertemios enrollment, attribution, questionnaire and pricing.

## 4. CBE compression findings

- **The processor already asks for no compression.** `httpsGet` sends `accept-encoding: identity`, and Node's `https` never decompresses on its own.
- **Why the browser got gzip:** it advertises `gzip, deflate, br`. A standard server answers our request uncompressed.
- **The gap:** a server that ignores `identity` would have been refused as `unsupported` under 016. Which way CBE behaves is unknown until the probe runs, so a bounded gzip decoder was added, built into Node with no new dependency.

## 5. Corrections

| Where | Change |
| --- | --- |
| `apps/worker/src/payments/index.ts` | Report job only for `influencer1_link` |
| `apps/worker/src/reports/daily.ts` | Send-side Kmoney check; Bertemios snapshot and layout removed |
| `services/receipt-processor/cbe-receipt.mjs` | Gzip decoding (below). A 401/403 from the JSON endpoint is final: the page path is not tried |
| `scripts/cbe-receipt-probe.mjs` | Prints `contentType` and `contentEncoding`, through the processor's own retrieval and decoding |

**Gzip safeguards:**
- **Requested encoding:** still `identity`.
- **Accepted encodings:** `gzip` only, or none / `identity`. Anything else (`br`, `deflate`, `x-gzip`, lists) is refused as `unsupported`.
- **Size limits:** compressed at most 256 KiB (the existing download limit) and decompressed at most 256 KiB, enforced by `maxOutputLength`, so a decompression bomb stops at 256 KiB with `too_large`.
- **Bad data:** truncated or corrupt gzip → `unreadable`.
- **Deadline:** the existing per-request deadline is unchanged. Decoding is synchronous and bounded.
- **Privacy:** the decoded buffer is zeroed after parsing and nothing is logged.
- **Unchanged:** host and path allowlist, DNS/SSRF checks, TLS verification, no redirects, no cookies or browser headers, no token guessing.
- **Default:** off. `CBE_RECEIPT_JSON=on` is still required, with `CBE_RECEIPT_ENRICHMENT=on`.

## 6. CBE field mapping and safeguards

Unchanged from 016 and checked against the founder's field list:

| JSON field | Used as | Rule |
| --- | --- | --- |
| `id` | FT reference | Must match the existing 12-character FT rule (not relaxed) |
| `amountCredited` | Merchant principal | Integer minor units; must equal the SMS amount exactly |
| `amountDebited` | Customer total | Never used as principal; total below principal = conflict |
| `amountCreditedWithCurrency`, `amountDebitedWithCurrency`, `debitAmount` | Cross-checks | Disagreement = conflict |
| `creditAccountNo` | Receiving account (last 4) | Must equal the merchant account `2065` |
| `debitAccountNo`, `debitAccountHolder` | Payer details | Never used as the receiving account |
| `creditCurrency` | Currency | Not ETB → no amount recorded → refused |
| `dateTimes` | Time | Used only with a zone; two different times = conflict |
| `status` | Payment status | Only complete / completed / success / successful pass |
| `encodedReceipt` | — | Ignored; never followed or compared |

**What happens to bad evidence:**
- Missing, conflicting or invalid critical fields never create a credit.
- A contradictory JSON answer is final; it is never "repaired" by reading the page.
- An access refusal is final.
- Duplicate protection, the payment window and SMS corroboration are unchanged.

## 7. Git ancestry and integration

- **Branch:** `ec1de37` (016) → `a4c21e1` (017 code) → report commit.
- **Staging worktree:** `deployment/cloudflare-staging` at `aca35c7`, clean. `aca35c7` is an ancestor of this branch, so **`git merge --ff-only` works**.
- **Config file:** `apps/worker/wrangler.staging.jsonc` is git-ignored, so the merge cannot touch it.
- **Config check:** I read its email keys; nothing was changed. They match the demonstration settings: `INFLUENCER_REPORT_ENABLED=true`, `INFLUENCER_REPORT_MODE=per_payment`, `EMAIL_MODE=resend`, `EMAIL_LIVE_ENABLED=true`, the test recipient as both `EMAIL_TEST_RECIPIENT` and `INFLUENCER_1_EMAIL`, and `EMAIL_FROM` on `onboarding@resend.dev`.

## 8. Files changed

`git diff --stat ec1de37 a4c21e1`: 10 files, +96 / −42.
- `apps/worker/src/payments/index.ts`, `apps/worker/src/reports/daily.ts`
- `services/receipt-processor/cbe-receipt.mjs`, `scripts/cbe-receipt-probe.mjs`
- `tests/e2e/payment-audit-013.test.ts`, `tests/integration/cbe-receipt.test.ts`
- `docs/decisions/REGISTER.md` (D-116 final), `docs/registers/ISSUES.md` (MC-017-1, MC-017-2), `docs/reports/MC-CUSTOMER-FLOW-AND-REPORTING-016A.md`, `docs/reports/MC-CBE-JSON-INTEGRATION-016.md` (deployment now points here), this report.

## 9. Regression results

`npm run verify`, exit 0:

| Step | Result |
| --- | --- |
| secrets check | OK, 785 files |
| localization check | 69 messages, 26 buttons |
| lint | OK |
| typecheck | OK |
| tests | **931 passed, 2 skipped (known opt-in), 0 failed**; 64 files + 1 skipped |
| build | OK |

**Reporting checks:**

| # | Check | Test |
| --- | --- | --- |
| 1, 2, 7 | One Kmoney report, test recipient only, retries never duplicate | "a confirmed Kmoney payment sends one report…" |
| 3, 4, 5 | Bertemios, M_S Trading, rejected and duplicate send nothing | "D-116 final (017)…" |
| 8 | Obsolete queued Bertemios job not delivered | Same test. It **fails against the 016A send code**, so the check is proven |
| 6 | No retrospective report after switching to `per_payment` | "daily mode…" |
| 9 | Email failure never reverses payment or blocks invitation | "an email that keeps failing…" |
| 10 | Daily mode restores the midnight report | "daily mode…" |
| 3 (daily) | Daily mode reports Kmoney only | Unchanged daily code (`influencer1_link` only) |

**CBE checks:**

| # | Check | Test |
| --- | --- | --- |
| 1, 2 | Plain and gzip JSON accepted | "017: gzip JSON…", "one GET on the fixed official host…" |
| 3, 4, 5 | Corrupt or truncated, bomb, other encodings refused | "017: gzip JSON…" |
| 6–9 | Missing or conflicting fields, wrong account, wrong principal, bad status | "contradictions are a conflict…"; 016 E2E refusal cases |
| 10 | Duplicate reference → one allocation | 016 E2E duplicate test |
| 11 | Other hosts and redirects refused | "redirects are refused…", host test |
| 12 | Refusal is final, no page fallback | "JSON first…" (401 and 403) |
| 13 | Valid JSON → automatic approval → admission | 016 E2E approval test |
| 14 | Off by default | "017: disabled by default…" |

**Other journeys:** the six payment journeys (CBE and Telebirr × screenshot, PDF, typed) still pass, along with all conversation and localization tests.

## 10. Worker build

Wrangler dry-run as part of `verify`: total upload 1274.79 KiB (gzip 275.57 KiB).

## 11. Processor build

- **Image:** `docker build -f services/receipt-processor/Dockerfile` (default target, the one staging runs) succeeded.
- **Check inside the image:** Node v22.19.0. A gzip transaction-detail reply decoded to `{ ok: true }` through the shipped module.
- **Clean-up:** I removed that test image afterwards.
- **Android:** not rebuilt; no Android source changed.

## 12. Database migrations

None. No schema change, and no live record is modified by this release.

## 13. Deployment (Worker first, then processor)

**Worker.** Owner's PC, PowerShell:

```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
git -C $Stg status --short                      # must print nothing (the git-ignored wrangler.staging.jsonc never shows)
git -C $Stg log --oneline -1                    # aca35c7
git -C $Stg merge --ff-only fix/mc-final-integration-017
git -C $Stg diff --name-only aca35c7 HEAD -- apps/worker/migrations   # must print nothing
cd "$Stg\apps\worker"
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-017-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deployments list --config wrangler.staging.jsonc   # note the current version id, for rollback
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

Then send `/diagnose` to the bot: Database and Telegram connected; the processor still polls.

**Processor.** Owner's PC, in this worktree:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
$V = "final-017-" + (git rev-parse --short fix/mc-final-integration-017)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" fix/mc-final-integration-017
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
$V    # type this value as V on the VPS
```

VPS (`ssh ms-trading`):

```bash
V=final-017-xxxxxxx                      # the value printed above
sha256sum ~/ms-trading-$V.tar.gz        # must equal the PowerShell hash
# How the running container was started: expect image ms-trading/receipt-processor:local and ONLY compose.yaml.
sudo docker inspect ms-receipts-staging-receipt-processor-1 --format '{{.Config.Image}} | {{index .Config.Labels "com.docker.compose.project.config_files"}}'
sudo docker image ls ms-trading/receipt-processor     # the previous tag (expected audit-7011d43) stays for rollback
# If config_files lists compose.hybrid.yaml, stop here and send me that line: the commands below are for the default image.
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

The same project name keeps the volume `ms-receipts-staging_receipt-state`, with its Mistral usage ledger and cache. The env file is the existing `processor.staging.env`, so the Mistral and local-fallback settings are unchanged.

**Verify the active image and health:**

```bash
C=ms-receipts-staging-receipt-processor-1
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker inspect $C --format '{{.State.Health.Status}}'     # healthy (within about 20 s)
sudo docker logs --tail 30 $C            # "receipt processor polling https://..."; no "401"; "transaction-detail JSON off"
sudo docker exec $C node -e "fetch('http://127.0.0.1:8790/health').then(r=>r.json()).then(h=>console.log(h.lastPollOk, h.managedOcr?.enabled))"
sudo docker volume ls | grep ms-receipts-staging_receipt-state
```

## 14. Authorized CBE probe

- **What it does:** one request to the receipt page and one to the transaction-detail JSON, with the processor's own code.
- **What it prints:** status, content type and encoding, field names and yes/no answers. Never the link, token, reference, accounts, names, amounts or raw response.
- **What it never does:** it writes nothing and creates no credit.

Run it on the VPS after the processor update, with the link from the merchant phone's own CBE SMS. Paste the link when `read` waits; it is not echoed.

```bash
cd /opt/ms-trading/current
read -rs LINK
sudo LINK="$LINK" docker exec -i -e LINK ms-receipts-staging-receipt-processor-1 node --input-type=module - < scripts/cbe-receipt-probe.mjs
unset LINK
```

**Ready** when `transactionDetail` shows all of:
- `access: 'granted (HTTP 200, JSON)'`
- `contentType: 'application/json'` and `contentEncoding: 'none'` or `'gzip'`
- `referenceIsFT: true`, `principal: true`, `currencyETB: true`, `receivingAccount: true`, `time: true`
- `status: 'success word'`, `conflict: false`

| Output | Meaning | Next |
| --- | --- | --- |
| `access: 'REFUSED by CBE'` (401/403) | Server access not permitted | Leave off; ask CBE for supported access |
| `error: 'http_error'`, `httpStatus: 404` | Token unknown or expired | Use the newest CBE SMS |
| `error: 'unsupported'` with `contentEncoding` other than none/gzip | An encoding not supported | Send the output |
| `error: 'unsupported'`, `contentType` not JSON | Block or error page | Leave off; send the output |
| `granted` with a `false` or `conflict: true` | Shape differs | Send the output (field names only) |

**HTTP 200 shows technical access, not permission.** Switch on only when the probe passes **and** you have confirmed that automated use is permitted:

```bash
sudo nano /opt/ms-trading/shared/processor.staging.env      # add: CBE_RECEIPT_JSON=on   (CBE_RECEIPT_ENRICHMENT=on must already be there)
cd /opt/ms-trading/current
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo docker logs --tail 5 ms-receipts-staging-receipt-processor-1     # "transaction-detail JSON ON"
```

### The earlier failed transaction `mt_ps2cit8hmma5` (not touched)

- **It will not retry by itself.** It ended `failed` / `unreadable`, which is final.
- **No recovery subsystem was built.** The single-row reset from the 016 report section 8 remains the procedure.
- **Prerequisites, all of them:**
  1. Worker and processor from this release deployed.
  2. Probe passed and permission confirmed.
  3. `CBE_RECEIPT_JSON=on`.
  4. Original SMS still retained (`purge_after` in the future; 7 days from capture).
  5. The merchant payment independently confirmed by the client from the bank.
  6. No credit and no allocation for it yet.
  7. D1 backup taken.
  8. Your explicit authorization for this one operation.

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT m.enrichment_status, m.last_error, s.purge_after > strftime('%Y-%m-%dT%H:%M:%fZ','now') AS sms_kept, s.verification_status, s.credit_id IS NULL AS no_credit FROM merchant_transactions m JOIN sms_candidates s ON s.id = m.sms_candidate_id WHERE m.id = 'mt_ps2cit8hmma5'"
# only if enrichment_status = failed, sms_kept = 1, verification_status = pending, no_credit = 1:
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "UPDATE merchant_transactions SET enrichment_status = 'pending', attempts = 0, last_error = NULL, next_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 'mt_ps2cit8hmma5' AND enrichment_status = 'failed'"
```

The reset only re-queues the official-receipt read. Every check still applies. No credit is ever created by hand, and no payment is marked verified by hand.

## 15. Remaining genuine-data acceptance

1. **CBE:** probe result from the VPS, plus CBE's permission for automated use. Then one genuine CBE payment end to end.
2. **Telebirr screenshot:** cause still unconfirmed (MC-016A-3). The live record found earlier was a CBE photo, not the failed Telebirr screenshot. One genuine Telebirr screenshot test is still needed.
3. **Email:** `onboarding@resend.dev` delivers only to the address that owns the Resend account. If that account is not Milkyassisay01@gmail.com, the send fails, and the payment and invitation are unaffected. The fix is a verified domain sender. One real Kmoney payment then shows whether the email arrives.
4. **Client's merchant phone:** physical acceptance not yet done.

## 16. Rollback

1. **CBE JSON only:** remove `CBE_RECEIPT_JSON=on` and recreate the container (command in section 14).
2. **Processor:**
   ```bash
   P=audit-7011d43
   sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
   cd /opt/ms-trading/releases/$P
   sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
   sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
   ```
3. **Worker:** `npx wrangler rollback <version id noted before deploy> --config wrangler.staging.jsonc`. Roll the processor back first, or switch JSON off, because Workers before 016 refuse `source: 'json'`.
4. **Email demonstration only:** set `INFLUENCER_REPORT_MODE` to `daily`, or `INFLUENCER_REPORT_ENABLED` to `false`, in `wrangler.staging.jsonc` and redeploy the Worker.
5. **Data:** this release writes no data on deployment. The D1 export from section 13 is the restore point.

## 17. Commit

Code `a4c21e1`; this report is in the commit after it, on `fix/mc-final-integration-017`.

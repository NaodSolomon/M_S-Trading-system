# MC-CBE-JSON-INTEGRATION-016: CBE transaction-detail JSON

Date: 2026-12-16. Branch `fix/mc-cbe-json-integration-016`, from `aca35c7`, which contains MC-CUSTOMER-FLOW-AND-REPORTING-016A.

**Summary.**
- The CBE receipt processor can now read the receipt's official transaction-detail JSON instead of the empty receipt page.
- The new path is **off** (`CBE_RECEIPT_JSON` unset). It stays off until the owner probe below shows that CBE serves the JSON to our server. Whether that access is authorized has not been confirmed.
- Everything after reading is unchanged: the Worker's cross-validation, credit creation and automatic matching.
- Verification passes: 929 passed, 2 skipped, 0 failed. The processor image builds.

## 1. Implementation

`services/receipt-processor/cbe-receipt.mjs`:

- **`transactionDetailUrl(link)`** turns an exact, already validated receipt link `https://mbreciept.cbe.com.et/<token>` into `https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/<token>`.
  - The token is taken unchanged from the link in the merchant SMS.
  - Any other input gives no URL.
  - Nothing is enumerated or guessed.
- **`retrieveTransactionDetail(link)`** makes one GET through the existing hardened client.
  - DNS is checked at connect time, so no private, loopback or rebinding address can be reached. TLS is validated.
  - Timeout 15 s; response limit 256 KB.
  - No redirect is followed.
  - Only `application/json` without content encoding is accepted.
  - The response buffer is zeroed after reading.
  - It sends `Accept: application/json` and nothing else from the browser: no cookies, application headers, keys or tokens.
- **`fromTransactionDetail(json)`** maps the fields (section 2) and hands them to the existing field filter.
- **`enrichReceipt`**, when the switch is on, asks for the JSON first.
  - A transaction in the JSON is the answer, and neither the page nor Mistral is used. If the JSON contradicts the SMS, the result is refused; it is never "repaired" by reading the page.
  - Only when the JSON cannot be obtained (network error, refused, malformed) does the existing page path run: HTML, PDF and image, with Mistral first. If the page is also unreadable, the JSON's reason is reported; a transient one such as `timeout` is retried by the Worker as before.
- `server.mjs`: the switch `CBE_RECEIPT_JSON=on`. It works only together with `CBE_RECEIPT_ENRICHMENT=on`, and the startup log shows its state.

Worker: `apps/worker/src/merchant/index.ts` accepts `source: 'json'` in the enrichment result; the source is stored as `json:deterministic`. Nothing else in the Worker changed for 016.

**`encodedReceipt` and other links in the response are ignored.** They are never requested, followed or compared. What `encodedReceipt` encodes is not known, so no equality rule was added.

**The PDF generation endpoint** is not used, called or implemented.

## 2. Field mapping

| JSON field | Becomes | Rule |
| --- | --- | --- |
| `id` | FT transaction reference | Must match the existing CBE FT rule (`FT` + 10 characters, at least one digit); otherwise no reference, so no credit. The work order's example `FTQA0000001` has 11 characters and would be refused; the tests use 12-character fictional references. |
| `amountCredited` | Principal (minor units) | `3000.00` or `3,000.00`, integer arithmetic. Must equal the SMS principal (existing check). |
| `amountDebited` | Total debit | Evidence only. Below the principal means conflict. |
| `amountCreditedWithCurrency`, `amountDebitedWithCurrency` | Consistency check | If present, must be `ETB<the same amount>`, or conflict. |
| `debitAmount` (when `debitCurrency` is ETB) | Consistency check | Must equal `amountCredited`, or conflict. |
| `creditAccountNo` | Receiving account (last 4 digits) | Must equal the SMS account and the configured merchant account (2065) (existing check). |
| `creditCurrency` | Currency | Anything but ETB: amounts are not passed, so the result is ineligible. |
| `dateTimes` | Transaction time | Exactly one instant with its time zone, converted to Addis Ababa time. It must fall on the SMS day or the day before (existing check). No zone: not used (the SMS time is used, as today). Two different instants: conflict. |
| `status` | Status | `COMPLETED` / `SUCCESS` is accepted. Any other word (FAILED, REVERSED, PENDING…) is refused (existing check). A status in an unexpected shape is a conflict. |
| `debitAccountNo`, `debitAccountHolder`, `creditAccountHolder` | Payer suffix and names | Compared with the SMS like the HTML path (existing check); kept only as long as today. |
| `totalChargeAmount`, `serviceChargeValue`, `vatValue`, `drCharge`, `transactionType`, `platformTransactionType`, `processingDate`, `encodedReceipt` | Not used | |

Duplicate protection is unchanged. One FT reference gives at most one credit; a second receipt with the same reference disputes it, and an allocated credit is never allocated again.

## 3. Security safeguards

- One fixed host and path, built from the token of a link that passed the official-link check. The token alphabet is `A-Z a-z 0-9 _ -`, length 8–128.
- No redirect, no URL from the response, no IP literals, no private destinations, TLS validation, 15 s timeout, 256 KB limit.
- No browser cookies, headers or credentials, hard-coded or copied. If CBE requires them, the request is refused (`http_error`, HTTP 401/403) and the access restriction is left in place.
- Logs and the probe print no token, link, name, account, amount or reference.
- JSON is evidence for the existing checks, never approval by itself. A credit still needs the merchant phone's own SMS, an equal principal, the merchant account, the time window and a unique reference.

## 4. Tests

`npm run verify`: **exit 0**.
- Secrets check OK; 69 messages and 26 buttons checked; lint and typecheck clean.
- **929 passed, 2 skipped (known opt-in), 0 failed** (913 before, plus 16 new).
- Worker dry-run build OK.
- Processor image: `docker build -f services/receipt-processor/Dockerfile .` (default target) builds, and the new module loads inside it.

| Required check | Where |
| --- | --- |
| 1 Valid JSON creates an eligible credit | e2e "valid JSON -> corroborated merchant transaction -> credit -> …" |
| 2 Exact FT and principal approved automatically, then invitation and admission | same test |
| 3 Wrong receiving account | e2e refusals: "wrong receiving account" |
| 4 Wrong principal | "principal differs from the SMS" |
| 5 Non-ETB | "non-ETB credit"; integration mapping test |
| 6 Missing, invalid or conflicting fields | "missing reference", "receipt number instead of an FT reference", "contradicting amount fields", "missing principal"; integration conflict test |
| 7 Failed or reversed | "failed status", "reversed status" |
| 8 Duplicate reference | "the same FT reference behind two different SMS links never pays twice" |
| 9 Unauthorized hosts and redirects | integration "one GET on the fixed official host…", "redirects are refused" |
| 10 Malformed JSON, timeout, access denied | integration "… fail safely" |
| 11 Existing CBE formats | integration fallback test, plus every earlier HTML/PDF/image test unchanged |
| 12 Telebirr unchanged | all Telebirr tests unchanged and passing |

Every refusal case also confirms that the customer's typed FT is not approved.

All responses are fictional and mocked (`tests/fixtures/cbe-enrichment.ts` `transactionDetail`). No CBE service was contacted.

## 5. Remaining authorization and connectivity requirements

1. **Authorization.** The endpoint is the one the bank's own receipt page calls. Whether CBE permits a server to call it for the merchant's own receipts, and without the browser's application headers, is **not confirmed**. If the probe shows HTTP 401/403, the path stays off; the next step is asking CBE for supported access, not working around it.
2. **The response shape.** It has been seen once, in a browser. The probe confirms the field names and that each required field is present and usable, from the OVHcloud server itself.
3. **The real FT format.** If the genuine `id` does not match the existing 12-character FT rule, the probe shows `referenceIsFT: false` and nothing is credited.
4. **Time zone of `dateTimes`.** Used only when it carries a zone. The probe shows `time: false` otherwise; the SMS time is then used, which is what happens today.

## 6. Owner connectivity probe (read-only, prints no private data)

It makes one request to the page and one to the JSON, using the link from the merchant phone's own CBE SMS. Run it on the VPS after installing this version (section 7), from the release folder:

```bash
cd /opt/ms-trading/current
read -rs LINK
sudo LINK="$LINK" docker compose -f deploy/receipt-processor/compose.yaml exec -T -e LINK receipt-processor node --input-type=module - < scripts/cbe-receipt-probe.mjs
unset LINK
```

**Ready to switch on** when the output shows:

```
transactionDetail: { access: 'granted (HTTP 200, JSON)', fieldNames: [...], referenceIsFT: true, principal: true,
  currencyETB: true, receivingAccount: true, time: true, status: 'success word', conflict: false }
```

| Output | Meaning | Next |
| --- | --- | --- |
| `access: 'REFUSED by CBE'`, `httpStatus: 401` or `403` | Server access not permitted without what the browser sends | Leave the switch off; ask CBE for supported access |
| `error: 'http_error'`, `httpStatus: 404` | Token unknown or expired | Try the newest CBE SMS |
| `error: 'unsupported'` | Not JSON (perhaps a block page) | Leave off; send the output |
| `access: 'granted…'` with a `false` or `conflict: true` | Shape differs from what was seen | Send the output (field names only) |

**Switch on** by adding `CBE_RECEIPT_JSON=on` to `/opt/ms-trading/shared/processor.staging.env` (017 correction), then recreate the container with the same `docker compose … up -d --no-build --force-recreate` command you use to start it. The startup log then says `transaction-detail JSON ON`.

## 7. Deployment (changed components only)

> **Superseded by `docs/reports/MC-FINAL-INTEGRATION-017.md` section 13.** Deploy the combined 017 release instead. The processor commands below name `processor.env` and the hybrid Compose file; the staging processor uses `processor.staging.env`, project `ms-receipts-staging` and the default image, as in section 13 of the 017 report.

| Component | Needed? |
| --- | --- |
| Cloudflare Worker | **Yes, first**: it must accept `source: 'json'`. This branch also carries the 016A Worker changes. |
| Receipt processor | **Yes**: new code. JSON stays off until section 6 passes. |
| Android | No |
| D1 migrations | None |

**Worker** (owner's PC). The same commands as 016A, with this branch; `wrangler.staging.jsonc` is git-ignored and is not touched:

```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
git -C $Stg status --short
git -C $Stg merge --ff-only fix/mc-cbe-json-integration-016
git -C $Stg diff --name-only 82026df HEAD -- apps/worker/migrations   # must print nothing
cd "$Stg\apps\worker"
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-016-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

**Processor** (the existing update procedure, `docs/runbooks/ovhcloud-vps-deployment.md` sections 10 and 13). Owner's PC, repository root:

```powershell
git archive --format=tar.gz --output ms-trading-016.tar.gz fix/mc-cbe-json-integration-016
scp ms-trading-016.tar.gz msadmin@<VPS_IP>:~
```

VPS:

```bash
V=016
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env           /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.env  /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile --target paddle -t ms-trading/receipt-processor:$V .
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local
sudo docker compose -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.hybrid.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current
```

Use the same `-p`, `-f` and `PROCESSOR_ENV_FILE` options you started the staging processor with; leave out the hybrid file if you run Tesseract only.

## 8. The earlier failed transaction `mt_ps2cit8hmma5`

- **It cannot be retried by the existing implementation.** It ended `failed` with `unreadable`, which is final: the Worker re-offers only `pending` jobs and expired leases, and release 014's re-queue only covers SMS that were never queued. No code was added for it.
- **A retry would be safe in principle.** The same unchanged checks apply, the credit insert is guarded (SMS still pending, no credit yet), and one reference gives one credit.
- **It needs one live record changed,** which is your decision and was not done.
- **It is time-limited.** The SMS text is kept for 7 days after capture (`purge_after`). After that the job fails with `sms_unavailable`, and a new CBE payment must be used.

If you choose to retry, do it only after section 6 passes and the switch is on:

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT m.enrichment_status, m.last_error, m.attempts, s.purge_after, s.verification_status FROM merchant_transactions m JOIN sms_candidates s ON s.id = m.sms_candidate_id WHERE m.id = 'mt_ps2cit8hmma5'"
# only if enrichment_status = failed, purge_after is in the future and verification_status = pending:
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "UPDATE merchant_transactions SET enrichment_status = 'pending', attempts = 0, last_error = NULL, next_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 'mt_ps2cit8hmma5' AND enrichment_status = 'failed'"
```

Within a minute `/diagnose` shows it enriched (or the precise refusal reason). The customer then types the FT reference from their receipt. The payment window still applies: within 72 hours of that customer's registration.

## 9. Rollback

- **Fastest, no rebuild:** remove `CBE_RECEIPT_JSON=on` from `processor.env` and recreate the container. Behaviour is then exactly as before 016.
- **Processor version:** the previous-image procedure in `docs/runbooks/ovhcloud-vps-deployment.md` section 13 ("Roll back to the previous version").
- **Worker:** `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc`. Roll back the processor first, or switch JSON off, because the older Worker refuses `source: 'json'`.

## 10. Files changed

- `services/receipt-processor/cbe-receipt.mjs`, `cbe-receipt.d.mts`, `server.mjs`.
- `apps/worker/src/merchant/index.ts`: one enum value.
- `scripts/cbe-receipt-probe.mjs`: now also probes the JSON.
- `tests/fixtures/cbe-enrichment.ts`, `tests/integration/cbe-receipt.test.ts`, `tests/e2e/payment-audit-013.test.ts`.
- `docs/decisions/REGISTER.md` (D-117), `docs/registers/ISSUES.md`, this report.

## 11. Final commit

Implementation, tests and report: `69d209a` on `fix/mc-cbe-json-integration-016` (this line was added in the commit after it).

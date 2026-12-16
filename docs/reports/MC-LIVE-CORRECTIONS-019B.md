# MC-LIVE-CORRECTIONS-019B: Telebirr receipt amounts and CBE service interruptions

Date: 2026-12-16. Branch `fix/mc-live-corrections-019b`, baseline `80cd693` (release 019, not yet deployed). Code commit `d7f3eb2`. Deployed today: Worker `27a7878` (018B), processor `69d0c37` (017).

## 1. Executive summary

| Work order | Outcome |
| --- | --- |
| WO-01 Principal versus total | **Fixed.** The live result (principal 3,006, no total) is reproduced exactly on the old code with a fictional screen. A number that is a total or fee is never the principal any more |
| WO-02 Provider unknown | **Fixed where it did harm.** A missing provider no longer starts the second (local OCR) reading. The customer's chosen route still never names the receipt's provider |
| WO-03 Reference conflict / uncertainty | **Explained and reduced.** In the reproduction, the conflict came from that unnecessary second reading. Genuine uncertainty still asks for the reference |
| WO-04 CBE interruptions | **Retry window extended** from 35 minutes to about 68.6 hours, for temporary failures only. Refusals and contradictions are unchanged. Outage recovery is tested end to end with a mocked bank |
| WO-05 The two CBE transactions | Analysed (section 11). No live record touched |
| Amharic referral | **Closed** on your confirmation (MC-019-2); no code change |

**Deploy the Worker and the processor** (section 15); there is no migration. `npm run verify`: **978 passed, 2 known skips, 0 failed**.

**What remains assumed:** the genuine screen layout was not seen. Section 4 gives a read-only probe that shows, without the receipt, whether the live readings match the reproduced cause.

## 2. Live evidence (from your report)
- **Case A, `c_7isipciu4xrt`:** principal 300600, total null, reasons `reference_conflict, provider_unknown`.
- **Case B, `c_9gn4n52d7b5n`:** principal 300600, total null, reasons `reference_uncertain, provider_unknown`.
- **Both:** the merchant credit was 300000. Each failed attempt was rejected `receipt_principal_mismatch`; the customer's later manual reference was approved.

## 3. Root cause of the 3,006 "principal"

**The chain, reproduced on the old code** (section 13, first two tests):
1. **The amount.** The screen prints a total and a charge, with no separate line for the amount transferred, for example `Service Charge: -6.00 (ETB)` and `Total Paid Amount: -3,006.00 (ETB)`. Mistral put the printed total in `principal_amount` and left `total_debit` empty. The old checks accepted it: the number is printed on the page, and the text parser had no competing principal to contradict it.
2. **The provider.** The page shows no visible "telebirr" or "Ethio telecom" text (the logo is an image). The provider is left unknown, correctly.
3. **The second reading.** A missing provider made the result "incomplete", so the local OCR re-read the screenshot. Its reading of the reference differed by one character (`S`/`5` in the test), which gives a conflict (case A). When the local engine confirms nothing, the reference stays uncertain (case B).
4. **The customer.** The conflict or uncertainty sends the customer to type the reference. That typed claim carries the receipt reading as evidence, and evidence of principal 3,006 against a fee of 3,000 is a hard reject: `receipt_principal_mismatch`.

**Old code's output for the fictional screen:** `{"amountMinor":300600,"feeMinor":600,"conflict":true,"reasons":["reference_conflict","provider_unknown"]}`, with no total. That is the live signature.

**Ruled out:**
- The Worker: it uses the reading as stored.
- The deterministic text parser: it labels these lines correctly.
- The 019 amount format: already fixed, and the reproduction runs with it.

**Also possible:** the deployed 017 processor could not read `(ETB)` amounts at all (fixed in 019). That turns Mistral's amount into a gap the local OCR fills, and the local engine can supply 3,006 itself. The fix in section 5 also closes that path.

## 4. What still needs the genuine screenshot
- **Assumed:** that the screen has no separate "amount transferred" line and that the 6 ETB is a printed charge. No 6 ETB fee is assumed or hard-coded anywhere.
- **If the genuine screen shows the 3,006 under a principal-looking label** (for example "Amount: -3,006.00" with nothing labelled as a total), nothing on the page proves it is a total. The principal is then 3,006, the claim is still rejected (correctly: no subtraction), and the customer must use **Enter Reference Manually**. That layout would need a separate decision.
- **Read-only probe.** Readings are cached for 24 hours as checked fields only (no image, no text, no names). Run this on the VPS soon:

```bash
cd /opt/ms-trading/current
sudo docker exec -i -e HOURS=48 ms-receipts-staging-receipt-processor-1 node --input-type=module - < scripts/receipt-cache-probe.mjs
```

(`scripts/receipt-cache-probe.mjs` arrives with this release. Before deploying, copy it over from your PC, or run it after the deploy; the old cached rows stay readable.) It prints, per reading: time, policy version, provider, whether a reference was present, flags, amounts, reasons and check notes. Never the reference, a name or an account.

| Probe shows for the failure time | Meaning |
| --- | --- |
| `amountMinor: 300600`, `totalMinor: null`, `provider: null` | Mistral put the total in the principal: this fix |
| `amountMinor: null`, note `principal_unparseable` | The `(ETB)` format (019) plus the local engine supplied 3,006: fixed by 019 and this release |
| `amountMinor: 300600`, `totalMinor: 300600` | Different cause: send me the line |

**If you can,** also send a redacted screenshot: names, phone digits, balance and reference covered, amounts and labels visible.

## 5. The correction (processor)
**`extraction.mjs`.** Mistral's principal becomes **unknown** (reason `amount_inconsistent`) when any of these holds:
- its own label names a total, debit, fee, charge, tax, levy, balance, or "including";
- it equals the printed total although a fee is printed (principal plus a fee cannot equal the principal);
- the page's own labels make that number the total and print no principal.

The page's labelled total is kept as `totalMinor` when Mistral left it empty.
- **Unchanged:** nothing is subtracted, guessed or taken from the enrollment price, and integer minor units are used throughout. A labelled transfer amount that differs from the fee is still rejected (tested with 2,900).

**`routed.mjs`.**
- A missing provider, or an amount that was withheld on purpose, no longer starts the local re-reading. A missing reference, an uncertain reference, a missing amount or a missing date still do.
- In a merge, the local engine's amount fills a gap only when that engine read the **same, unflagged reference** and the number is not the one Mistral read as the total.
- Two engines that disagree on the reference are still a conflict; disagreeing amounts are still withheld.

**`mistral.mjs`.** The cache policy goes from `route-v3` to `route-v4`, so readings checked by the older rules (including 019's) are never reused. The cache is not deleted and the spending ledger is untouched; old rows simply expire after 24 hours.

## 6. Provider recognition
- **Three things are kept apart:** the route the customer picked (the claim's provider, which decides which merchant credits can match), the provider printed on the receipt (evidence only), and the merchant SMS provider.
- **Unclear branding:** "telebirr" is set only when the text names telebirr or Ethio telecom. Otherwise it stays unknown; unknown is never turned into telebirr.
- **A contradiction** is a conflict: tested with a CBE document sent on the Telebirr route. No claim is made and the customer may type the reference.
- **The defect was the side effect, not the unknown provider:** an unknown provider started a re-reading that damaged a good reference.

## 7. Reference confidence and recovery
- **Unchanged:** the look-alike protections (O/0, I/1, S/5, B/8, Z/2), the model's ambiguity flag, the reference-must-be-printed rule and the parser cross-check.
- **Not added:** character substitution, matching against merchant credits, or reference guessing.
- **What changed:** the local engine now re-reads the reference only when the reference itself needs it. An uncertain reference still goes to the local engine; a different local reading is still a conflict and manual entry remains.

## 8. CBE retry behaviour

| Failure | Classified as | Retried |
| --- | --- | --- |
| DNS failure (`EAI_AGAIN`, `ENOTFOUND`) | `network` | yes |
| Connection refused, reset or TLS error | `network` | yes |
| Connect or response timeout | `timeout` | yes |
| HTTP 429, 500, 502, 503, 504 | `unavailable` | yes |
| HTTP 401, 403 (and 404) | `http_error` | **no**: final, with no page fallback for 401/403 (017) |
| A private address in the DNS answer | `private_destination` | no |
| Unreadable or unsupported reply | `unreadable` / `unsupported` | no |
| Contradictory financial fields | enriched as a conflict, no credit | no |

- **Schedule after this release** (D-120): 8 attempts. The waits are 5 min, 30 min, 2 h, 6 h, 12 h, 24 h, 24 h, about 68.6 hours in all, which is inside the 7-day SMS retention. It was 3 attempts in 35 minutes.
- **Restarts:** the state lives in the Worker's database, so the schedule survives processor restarts. A processor that dies mid-lease releases the work after 3 minutes; that attempt is counted.
- **Recovery:** when the service returns, the next due attempt succeeds and the credit is created once. One SMS gives one transaction, and one reference gives one credit.
- **Retention:** after the SMS is purged (7 days) the link is gone and the transaction fails `sms_unavailable`.
- **Order inside one attempt:** the transaction-detail JSON first. If it is unavailable, the receipt page is tried. If both are down, the attempt is `network` or `unavailable` (retried).

## 9. The lease HTTP 500 at 07:38:47
**Not established.**
- **Code:** the lease route has no path that fails by itself; it is two queries and an update. A 500 there means the database or platform raised an error, for example a brief D1 error, or a request served while a Worker version was being deployed.
- **Effect:** it is harmless. No lease was handed out. If the attempt counter was raised before the error, the work is offered again after the 3-minute lease. It is not a bank failure; the bank is contacted only after a lease succeeds.
- **To check (read-only):** compare 07:38 UTC with your deployment times.

```powershell
npx wrangler deployments list --config wrangler.staging.jsonc
```

## 10. Customer timeout and a late credit
The customer has paid, the SMS has reached the Worker, but CBE is down past the 60 seconds. Then:
1. The claim ends `verification_timeout`, and the customer sees the "taking longer" message with **Submit Receipt Again**.
2. CBE recovers and the credit is created by the scheduled retry.
3. **The ended claim is not reopened or allocated.**
4. The customer submits the same reference again and is approved at once. **No second payment.** This is tested end to end.

The limits that apply to the resubmission:
- the 72-hour payment window from registration;
- the 5 attempts in 24 hours.

**Proposed decision, not implemented:** when a credit appears whose reference matches a claim that ended `verification_timeout` for the same customer within the last 72 hours, send that customer one message: "Your payment has now been confirmed by the bank. Tap to complete." with the existing **Submit Receipt Again** button.
- **Benefit:** customers do not have to guess when to retry.
- **Risk:** small. Nothing is allocated without a new claim, and the exact-reference rules still apply.
- **It would need:** one outbox message type, and your approval of the wording in both languages.

## 11. The two unresolved CBE transactions (nothing changed)

| | `mt_ps2cit8hmma5` | `mt_qwrznwuk5xzu` |
| --- | --- | --- |
| State reported | failed, `unreadable`, 1 attempt | pending, `network`, 2 attempts |
| Automatic retry | **No.** `unreadable` is final | **Yes**, while pending. The old Worker allows one more attempt; if this release is deployed while it is still pending, up to 6 more (8 in all) |
| SMS kept until | 22 Dec 2026 19:28 UTC | 23 Dec 2026 08:55 UTC |
| If it ends failed | Founder-authorized re-queue | Same |

**Re-queue**, only with all of these:
1. CBE has confirmed you may retrieve automatically (an HTTP 200 alone is access, not permission).
2. The probe from the 017 report passes.
3. The SMS is still retained.
4. The client has confirmed the payment on the merchant statement.
5. No credit exists for it yet.
6. A D1 backup has been taken.
7. You explicitly authorize this one row.

The counter is **not** reset: with 8 attempts allowed, a failed row with 1 or 3 attempts still has retries left.

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT m.id, m.enrichment_status, m.last_error, m.attempts, s.purge_after > strftime('%Y-%m-%dT%H:%M:%fZ','now') AS sms_kept, s.verification_status, s.credit_id IS NULL AS no_credit FROM merchant_transactions m JOIN sms_candidates s ON s.id = m.sms_candidate_id WHERE m.id IN ('mt_ps2cit8hmma5','mt_qwrznwuk5xzu')"
# only for a row with enrichment_status = failed, sms_kept = 1, verification_status = pending, no_credit = 1, AFTER this release is deployed:
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "UPDATE merchant_transactions SET enrichment_status = 'pending', next_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), last_error = NULL WHERE id = '<ID>' AND enrichment_status = 'failed'"
```

The credit is then created only if CBE answers and every check passes. Nothing is credited or approved by hand.

## 12. Founder decisions open
1. The proposed late-credit message (section 10).
2. The retry schedule (D-120): shorter or longer if you prefer.
3. CBE authorization for automated retrieval: still unconfirmed.
4. If the genuine Telebirr screen labels the 3,006 as "Amount" with no total label (section 4), how to treat that layout.

## 13. Tests added (fictional data, every engine and the bank mocked)
**Telebirr** (`payment-audit-013`, "MC-LIVE-CORRECTIONS-019B…"):

| Test | Shows |
| --- | --- |
| Cases A/B | No branding, total in the principal → principal unknown, total 3,006, no re-reading, automatic approval. **Fails on the old code** with the live signature |
| Model calls the total "Amount" | The page label decides. Fails on the old code |
| Fee structures | 3,000 + 6 = 3,006; no fee; 15 fee; balance printed beside. Each amount in its own field, approved from the screenshot alone |
| Balance offered as principal | Never used. Fails on the old code |
| Labelled transfer 2,900 | Rejected `receipt_principal_mismatch` |
| CBE document on the Telebirr route | Conflict, no claim, manual entry offered |
| Uncertain reference | Second reading runs; a different reading is a conflict; neither amount chosen; typed reference approved |
| No merchant evidence; same SMS twice | Claim ends at the deadline; one credit, one allocation |

**Unit** (`telebirr-amount-019`): principal labels, page total, principal equal to total with a fee, total-only (no subtraction).

**CBE** (`payment-audit-013`, "…CBE receipt service interruptions"):
- DNS failure, then 503, then recovery after the customer's deadline: one credit, the ended claim stays ended, the same reference completes on resubmission, the invitation is sent, a later run finds nothing.
- 429 is retried; 401 and 403 end at once with no retry and no page route.
- A contradiction gives no credit and no retry.
- Retention end gives `sms_unavailable` and no credit.
- Every run is a new processor instance (a restart).

**`cbe-enrichment`:** the full 8-attempt schedule, never early, inside the retention, then the admin alert; exhausted leases.

**`cbe-receipt`:** DNS failure is `network`, a private answer is refused, 429/5xx are `unavailable`, 401/403 are final, timeout is `timeout`.

**Already covered and still passing:** gzip and plain JSON (017), wrong receiving account, duplicates, the six payment journeys including the Telebirr PDF, and manual fallback (019).

**Changed existing tests:** four assertions that expected the old rules are updated. They expected a local amount to fill a gap from a reading that did not identify the same reference, or a missing provider to start the re-reading. No financial assertion was removed.

## 14. Files changed; build results
- **Processor:** `services/receipt-processor/extraction.mjs`, `routed.mjs`, `mistral.mjs`.
- **Worker:** `apps/worker/src/merchant/index.ts` (retry constants only).
- **New script:** `scripts/receipt-cache-probe.mjs`.
- **Tests:** `tests/e2e/payment-audit-013.test.ts`, `tests/e2e/cbe-enrichment.test.ts`, `tests/unit/telebirr-amount-019.test.ts`, `tests/unit/managed-ocr.test.ts`, `tests/unit/receipt-007f.test.ts`, `tests/integration/cbe-receipt.test.ts`.
- **Docs:** `docs/decisions/REGISTER.md` (D-120), `docs/registers/ISSUES.md` (MC-019-2 closed; MC-019B-1/2/3), this report.

**`npm run verify`, exit 0:** secrets check OK (793 files), 68 messages and 26 buttons, lint, typecheck, **978 passed, 2 skipped (known opt-in), 0 failed**, Worker build and dry run OK (1278.96 KiB, gzip 276.60 KiB).

**Processor image: not built here.** Docker Desktop is not running on this PC. The changed modules load under Node v22.19.0, the image's version (`route-v4`, `-3,006.00 (ETB)` reads as 300600 minor units, the merge guard works). The VPS build below is the image check.

## 15. Deployment (releases 019 and 019B together)
**Order:**
1. Worker: the retry schedule takes effect for pending rows.
2. Processor.

**Worker** (owner's PC, PowerShell). Staging is clean at `27a7878`, so it fast-forwards. There are no new migrations since 018B (0014 is already applied).

```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
git -C $Stg status --short                                   # nothing
git -C $Stg log --oneline -1                                 # 27a7878
git -C $Stg merge --ff-only fix/mc-live-corrections-019b
git -C $Stg diff --name-only 27a7878 HEAD -- apps/worker/migrations   # must print nothing
cd "$Stg\apps\worker"
npx wrangler deployments list --config wrangler.staging.jsonc         # note the current Version ID (rollback)
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-019b-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

**Processor** (owner's PC):

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
$V = "final-019b-" + (git rev-parse --short fix/mc-live-corrections-019b)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" fix/mc-live-corrections-019b
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
$V
```

**VPS** (`ssh ms-trading`):

```bash
V=final-019b-xxxxxxx                                   # the value printed above
sha256sum ~/ms-trading-$V.tar.gz                        # equals the PowerShell hash
# Optional, BEFORE replacing the container: the cache probe on the old release (copy the script first):
#   scp scripts/receipt-cache-probe.mjs ms-trading:~   (from the PC), then:
#   sudo docker exec -i -e HOURS=48 ms-receipts-staging-receipt-processor-1 node --input-type=module - < ~/receipt-cache-probe.mjs
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:$V .
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current

C=ms-receipts-staging-receipt-processor-1
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker inspect $C --format '{{.State.Health.Status}}'     # healthy within about 20 s
sudo docker logs --tail 20 $C   # "CBE receipt enrichment ON ... transaction-detail JSON ON"; polling; no 401
sudo docker exec $C node -e "import('/app/services/receipt-processor/mistral.mjs').then(m=>console.log(m.POLICY_VERSION))"   # route-v4
sudo docker volume ls | grep ms-receipts-staging_receipt-state # kept: ledger and cache
```

The same project, env file and volume keep every setting, the Mistral spending ledger and the cache. Old cached readings are ignored because the policy version changed.

**Testing without reusing a paid payment:**
- Use a **new** Telebirr payment by a fresh or reset unpaid customer, and send **its** screenshot.
- A screenshot of an already allocated payment is refused as a used reference whatever it reads; that is correct.
- The same file sent again by the same enrollment reuses the earlier job's result, so use a new screenshot or a new enrollment.

## 16. Rollback
**Processor:**
```bash
P=final-017-69d0c37
sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
cd /opt/ms-trading/releases/$P
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
```
- The 017 image reads with `route-v3` and does not see `route-v4` cache rows.

**Worker:** `npx wrangler rollback <Version ID noted above> --config wrangler.staging.jsonc`.
- Pending enrichment rows then fall back to the 3-attempt limit. A row already past 3 attempts is failed at its next lease expiry or result.
- No data or schema changed.

## 17. Remaining genuine acceptance
1. One new genuine Telebirr screenshot after the processor update: expect "Receipt received", automatic approval and the invitation, without typing.
2. The cache probe output (section 4), and a redacted screenshot if possible.
3. CBE: authorization; then one genuine CBE payment, ideally including a short outage, to see the retry.
4. Carried over: the Resend sender, client phone acceptance, payment-policy approvals.

Mocked tests do not establish commercial readiness.

## 18. Commit
Code `d7f3eb2`; this report is in the commit after it, on `fix/mc-live-corrections-019b`.

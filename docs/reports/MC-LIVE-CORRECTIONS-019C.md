# MC-LIVE-CORRECTIONS-019C: 120-second verification deadline, approved messages, CBE amount regression

Date: 2026-12-16. Branch `fix/mc-live-corrections-019c`, baseline `5be336b` (019B). Code commit `367b26d`. This branch contains 019, 019B and 019C and deploys directly from the live Worker `27a7878` (version `c926806f-c45b-4080-8513-d9403ff0de40`) and processor `final-017-69d0c37`.

## 1. Executive summary

| Work order | Outcome |
| --- | --- |
| WO-01 Deadline 60 s → 120 s | **Done.** One constant is the clock of an attempt; nothing restarts it. A verifiable payment is still approved at once |
| WO-02 Two approved messages | **Done**, English and Amharic verbatim, bold through the bot's existing Telegram HTML |
| WO-03 CBE regression | **No CBE defect found.** The 019/019B corrections hold for CBE; 13 targeted tests; the structured JSON path is untouched |
| WO-04 CBE outage recovery | Preserved. The 8-attempt schedule runs independently of the 120 seconds |
| WO-05 Excluded features | Message 1, the CBE readiness check, the late-credit notice: **not built** |
| WO-06 Tests | `npm run verify`: **999 passed, 2 known skips, 0 failed**; Worker build and dry run OK |

**Deploy the Worker and the processor** (section 14). There is no migration. Deploy in a quiet period (section 4.4).

## 2. Approved founder decisions applied
- Deadline 120 s for CBE and Telebirr (D-121). Messages A and B, exact wording (D-122).
- Message 1 (pre-payment warning) rejected; the CBE pre-payment readiness check rejected; the late-credit notice not requested.
- Everything in section 7 of your prompt unchanged.

## 3. Old and new deadline architecture

**One clock.** `ATTEMPT_DEADLINE_MS` in the Worker. Everything below counts from the *acceptance* of the attempt:

| Part | How it uses the clock | Before → after |
| --- | --- | --- |
| Receipt job | Lives that long from creation, queued or being read; a late result is refused (409) | 60 → 120 s |
| Processor lease | Ends at the deadline (or after 2 minutes if earlier); a job with less than 15 s left is not handed out | follows the constant |
| A claim made from a receipt | **Inherits the job's start**, so reading and the evidence wait share one deadline | follows |
| A claim typed by hand | Starts its own clock | follows |
| Expiry | The claim is rejected `verification_timeout` when evaluated after the deadline | follows |
| Enforcement | Every processor poll (about every 2 s) and the one-minute cron end overdue jobs and claims | unchanged |
| Processor ceiling | `TOTAL_BUDGET_MS`: the most one reading may take, always cut to the lease | 50 → 110 s |

**What does not restart it:** falling back from Mistral to the local OCR, a processor restart, a job retry or re-lease (a re-lease gets only what is left), the result arriving, the claim being created, or the customer pressing Check Status (read-only). Tested.

**Logical deadline versus delivery.** The deadline is exact: a claim evaluated at 120.001 s is expired, and one evaluated at exactly 120 s or earlier is still open. The customer is told when something next looks: normally within 2–5 s while the processor polls, or up to about a minute (plus outbox delivery) from the cron if the processor is down. A late notice never changes a result, and evidence that lands before the notice but after 120 s is still refused. A payment that can be verified is approved the moment its evidence and claim both exist; nothing waits for the deadline.

**No long-lived HTTP request exists:** all of this is stored timestamps and polling, as before.

## 4. Constants changed, and the ones deliberately not

### 4.1 Changed
- `apps/worker/src/core.ts` `ATTEMPT_DEADLINE_MS`: 60_000 → **120_000**.
- `services/receipt-processor/routed.mjs` `TOTAL_BUDGET_MS`: 50_000 → **110_000** (the same 10 s kept for the evidence match as before; it is a ceiling, not a wait).
- Comments in the Worker and processor that quoted 60 seconds; the live runbooks (`automatic-payment-approval.md` and others).

### 4.2 Deliberately unchanged
- **Receipt lease cap 2 minutes** (equal to the new deadline) and **15-second minimum lease**.
- **Mistral request timeout 20 s, 1 retry, retry wait ≤ 5 s** and the `MANAGED_MAX_MS` bound (47 s): per-request limits, not the customer deadline. The extra time is used by a slower fallback, not by longer provider requests.
- **Local read cap `jobMs` 60 s** and the 10 s minimum for a local read.
- **Processor poll, stale (2 minutes), margins**, **outbox and enrichment leases**, **CBE retry schedule**, **SMS retention (7 days)**, **72-hour payment window**, **5 claims per 24 hours**, authentication and rate limits.

### 4.3 Existing tests that assumed 60 s
About 40 tests hard-coded 61-second offsets or "60 s" arithmetic. They now take their offsets from the constant, so they follow the policy. **No financial assertion was removed or weakened.** One backlog test (100 receipts at 800 ms each) now reads all of them inside 120 s, so its timed-out count is 0 for that speed; the 2.5-second speed still times out part of the backlog.

### 4.4 Attempts open at deployment
The deadline is read from the constant, not stored per claim. A claim that is open when the new Worker goes live is judged by the new deadline: it can live up to 60 s longer than it would have. Claims already expired, rejected or approved are unaffected, and no record is rewritten. A claim opened under the old rule that is already past 60 s is rejected by the minute cron before the new Worker is live, so in practice only claims younger than 60 s at that moment are affected. **Deploy during a quiet period** (section 14, step 1 checks that none is open).

## 5. Messages (D-122)

| Key | Where it appears | Wording |
| --- | --- | --- |
| `claim_received` (Message A) | A typed reference accepted for verification: at once. A receipt: as soon as it has been read and the claim made, **after** the short file acknowledgement | "⏳ **Verifying Your Payment** …" / "⏳ **ክፍያዎ በመረጋገጥ ላይ ነው** …" |
| `verification_timeout` (Message B) | An attempt that reached the deadline, as before: the sweep or processor notice, the status after an ended attempt, and a receipt that timed out | "⚠️ **Payment Verification Delayed** …" / "⚠️ **የክፍያ ማረጋገጫ ዘግይቷል** …" |

- **Verbatim:** English and Amharic exactly as supplied, with their emoji, paragraph breaks and the "(Transaction Reference)" in the Amharic. A test compares the full strings.
- **Bold:** `<b>…</b>`, the bot's existing Telegram HTML mechanism. No literal `**` or `#` reaches a customer (tested).
- **Buttons:** timeout keeps **Submit Receipt Again** and **Contact Support** with their approved Amharic labels; Message A keeps **Check Status** and **Contact Support**.
- **Why Message A is not on the file acknowledgement:** "Receipt received. We are checking your payment details." (`receipt_received`) is the answer to a file arriving. Putting Message A on both it and the claim notice would show the same text twice for one screenshot, which you asked me to avoid. So the acknowledgement is unchanged and Message A follows once the claim exists. If you would rather see Message A *instead of* the acknowledgement, that is a one-line swap and would drop the claim notice.
- **Not changed:** `still_reading`, `claim_open` and `status_awaiting_credit`. They are the answers to "again" and "status", not new submissions. Say if you want them to use Message A too.
- **Definite outcomes keep their own messages** (used reference, wrong amount, rejected claim); tests show neither gets Message B.
- **Once only:** the timeout notice is sent once; `/start` and Check Status do not repeat it (016A); nothing is sent after an allocation.
- **Catalogues** regenerated (`docs/localization/telegram-message-catalog-en.md` and `-am.md`).

**Not added:** Message 1, anywhere. A test scans the catalogue for pre-payment wording.

## 6. CBE shared-extraction regression (WO-03)

**Paths examined**

| Path | Uses the shared code? | Result |
| --- | --- | --- |
| Customer CBE screenshot / scanned PDF (Mistral, then local) | Yes: `extraction.mjs`, `routed.mjs` | Principal, charges and total kept apart (below) |
| Customer native-text PDF | Yes (text layer through the same checks) | Same |
| Official CBE receipt HTML / PDF / image (merchant side) | Reader for PDF and image; deterministic text for HTML | Unchanged; the official-receipt tests still pass |
| Structured JSON (`transaction-detail`) | **No**: deterministic mapping only, no OCR | Untouched; a contradiction is never repaired by a page |

**Fictional example, as you gave it:** principal 3,000.00, service charge 1.00, VAT 0.15, other 0.05, total 3,001.20 → `amountMinor` **300000**, `feeMinor` 100, `totalMinor` **300120**. The charges are test values, not CBE's fees; nothing is hard-coded. The debit never becomes revenue or commission: allocation uses the merchant's principal against the price, and commission uses the price.

**Findings: no CBE defect.**
- The label guards added in 019B (a principal labelled total, debit, fee, charge, tax, levy or balance is unknown) do not touch CBE's own labels ("Transferred Amount", "Settled Amount", "Amount").
- A total-only CBE receipt keeps the principal unknown and the total as the total; nothing is subtracted.
- A missing provider alone no longer starts a second reading for CBE either; an uncertain FT reference still does, and a different local reading is still a conflict.

**Tests** (`tests/unit/cbe-amounts-019c.test.ts`, 13; plus existing suites):

| Required check | Where |
| --- | --- |
| 1–3 Principal/total, charges and VAT apart, several amounts | "3,000.00 transferred, 1.00 + 0.15 + 0.05 charges…" |
| 4 Balance excluded | "an account balance is never the principal…" |
| 5 Bracketed currency | "the same in the bracket form…" |
| 6 Total-only; model names the total as principal | two tests |
| 7 Explicit principal mismatch; tolerance 0–100 ETB inclusive | "what the Worker does with a customer receipt reading" |
| 8 Wrong receiver account | Existing: `cbe-enrichment` ("conflicting receiving account") and `payment-audit-013` Test A |
| 9 Foreign currency | "a foreign currency withholds every amount" |
| 10 Conflicting evidence | Existing JSON contradiction tests (016) |
| 11 FT reference extraction | "the CBE FT reference is the reference…" |
| 12–13 Reference uncertainty; managed/local disagreement | "CBE reference confidence and the second reading" |
| 14 Official receipt PDF and image | Existing `cbe-receipt` tests (reader mocked) |
| 15 JSON mapping | "JSON mapping…" and "the JSON is final…" |
| 16 Allocation and duplicate protection | Existing: six journeys, "same FT behind two SMS", "same SMS twice" |

## 7. CBE outage recovery preserved (WO-04)
- **Unchanged:** 8 attempts at 5 min, 30 min, 2 h, 6 h, 12 h, 24 h, 24 h (about 68.6 h), temporary-failure classification, 401/403 final, 7-day SMS retention, durable state, restart recovery, one credit per reference.
- **Independence:** the 019B outage test (the claim expires at the deadline, retries continue at 5 and 35 minutes, the credit is created once, the same reference is resubmitted and approved, no second payment) runs unchanged under 120 s. An expired claim stays expired; nothing is reopened or announced by itself.
- **No genuine CBE request** was made. CBE authorization for automated retrieval is still unconfirmed.

## 8. Financial safeguards preserved
Exact reference and principal matching, merchant account and device association, independent merchant evidence, duplicate and uniqueness protection, conflict protection, manual-reference fallback, 5 claims per 24 hours, unlimited receipt uploads, the 72-hour window, and migration 0014's repricing guard. Expired claims are never reopened or allocated.

## 9. Tests for the deadline (WO-06) — fake clock, no real waiting

| Required | Test |
| --- | --- |
| 1–2 Verified before 60 s; between 60 and 120 s | "verified at once is approved at once…" (evidence at 0 s and at 90 s) |
| 3–4 No evidence at 119 s; expiry at the boundary | Same test: 119 s and 120 s still pending; 121 s rejected |
| 5 Evidence after expiry | Same test: a credit is recorded, nothing allocated to the expired claim |
| 6 Reading and verification share one deadline | "reading and evidence share ONE deadline…" (read at 50 s, evidence at 100 s approved; evidence 125 s after the receipt refused) |
| 7 Mistral and the local fallback share one budget | `release-012-processor`: the 120-second lease case |
| 8 Processor restart | "a processor lease taken late…" and the existing restart tests |
| 9 Background retry | Same: a re-lease at 100 s gets only 20 s, nothing after the deadline |
| 10 Check Status | In the shared-deadline test: `/status` at 100 s moves nothing |
| 11–14 Messages | "Message A … Message B … (EN and AM)" and "the approved wording is exact" |
| 15–16 Once; none after allocation | Same test |
| 17 Specific rejections preserved | "definite rejections keep their own messages…" |
| 18–20 Six journeys | `MC-FINAL-E2E-015` (unchanged, passing) |
| 21 Allocation, invitation, reporting | Existing report and invitation tests (passing) |
| 22 Claim limits, duplicates | `MC-LIVE-TESTING-018B` allowance test and duplicate tests (passing) |
| 23–24 Demo reset, reselection, referrals | `demo-reset`, `referral-019`, 018B tests (passing) |

## 10. Files changed
- **Worker:** `apps/worker/src/core.ts`, `receipts/index.ts`, `payments/index.ts`, `jobs/scheduled.ts` (constant and comments), `telegram/messages.ts`.
- **Processor:** `services/receipt-processor/routed.mjs`, `poller.mjs` (comment).
- **Tests:** `payment-audit-013`, `auto-approval`, `receipt-queue`, `release-012`, `telegram-native`, `telegram-first`, `receipt-processor` (integration), `managed-ocr`, `release-012-processor`; new `tests/unit/cbe-amounts-019c.test.ts`.
- **Docs:** catalogues, `docs/decisions/REGISTER.md` (D-121, D-122), `docs/registers/ISSUES.md` (MC-019C-1/2/3), runbooks, this report.

## 11. Regression and build
`npm run verify`, exit 0: secrets check OK (795 files), 68 messages and 26 buttons, lint, typecheck, **999 passed, 2 skipped (known opt-in), 0 failed**; Worker build and dry run OK (1281.00 KiB, gzip 277.31 KiB). **Processor image not built here:** Docker Desktop is not running and I did not start it. The changed modules load under Node v22.19.0 (the image's version: `TOTAL_BUDGET_MS` 110000, cache policy `route-v4`); the VPS build is the image check.

## 12. Combined release (019 + 019B + 019C)
- **Contents:** processor: `(ETB)` amounts, principal-versus-total, no re-reading for a missing provider, cache policy `route-v4`, 110 s ceiling, read-only `scripts/receipt-cache-probe.mjs`. Worker: 8-attempt CBE retry, 120 s deadline, the two messages.
- **From the live state:** staging `27a7878` fast-forwards (no other commits); **no migrations** since 018B (0014 is applied).
- **Order:** either order is safe. A new Worker with the old processor works (leases up to 120 s; the old processor just finishes within its own 50 s). A new processor under the old Worker works (leases of 60 s; every read is cut to the lease). Deploy the Worker first so the new deadline governs, then the processor.
- **Maintenance break:** a quiet period, with no open claim or job (step 1 checks), is recommended, not required.

## 13. Remaining limits
- Genuine screen layouts and a real outage are untested; every engine and the bank are mocked.
- The 6-ETB-fee assumption is not made anywhere, and a genuine screen labelled "Amount" with no total label would still be refused (019B).
- Customers see the timeout notice up to a minute late if the processor is down.
- CBE authorization for automated retrieval: unconfirmed.

## 14. Deployment procedure (owner)

**1. Check the state: nothing in flight (read-only)**
```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
cd "$Stg\apps\worker"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT (SELECT count(*) FROM payment_claims WHERE status IN ('pending','review')) AS open_claims, (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) AS open_jobs"
#   both 0: proceed.  Otherwise wait a few minutes and repeat.
```

**2. Worker** (the git-ignored `wrangler.staging.jsonc` is not touched by the merge)
```powershell
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
git -C $Repo log --oneline -3                                          # 367b26d (then the report commit)
git -C $Stg status --short                                             # nothing
git -C $Stg log --oneline -1                                           # 27a7878
git -C $Stg merge --ff-only fix/mc-live-corrections-019c
git -C $Stg diff --name-only 27a7878 HEAD -- apps/worker/migrations   # must print nothing
cd "$Stg\apps\worker"
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler deployments list --config wrangler.staging.jsonc          # expect c926806f-c45b-4080-8513-d9403ff0de40: keep it for rollback
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-019c-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

**3. Processor archive** (owner's PC)
```powershell
cd $Repo
$V = "final-019c-" + (git rev-parse --short fix/mc-live-corrections-019c)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" fix/mc-live-corrections-019c
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
$V
```

**4. Processor** (`ssh ms-trading`; `V` is the printed value)
```bash
V=final-019c-xxxxxxx
sha256sum ~/ms-trading-$V.tar.gz                         # equals the PowerShell hash
sudo docker image ls ms-trading/receipt-processor        # final-017-69d0c37 stays for rollback
readlink /opt/ms-trading/current                         # .../releases/final-017-69d0c37
# Optional, on the OLD release, before replacing it (copy the script from this branch first):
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
```
The same project, env file and volume keep every setting, the Mistral ledger and the cache. Nothing is deleted.

**5. Verify the running release**
```bash
C=ms-receipts-staging-receipt-processor-1
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker inspect $C --format '{{.State.Health.Status}}'     # healthy within about 20 s
sudo docker logs --tail 20 $C                                  # polling; no 401; "CBE receipt enrichment ON ... transaction-detail JSON ON"
sudo docker exec $C node --input-type=module -e "const m=await import('/app/services/receipt-processor/mistral.mjs');const r=await import('/app/services/receipt-processor/routed.mjs');console.log(m.POLICY_VERSION, r.TOTAL_BUDGET_MS)"   # route-v4 110000
readlink /opt/ms-trading/current                               # .../releases/final-019c-...
sudo docker volume ls | grep ms-receipts-staging_receipt-state
```
Then send `/diagnose` to the bot: it prints "Deadline per attempt: 120 s", Database and Telegram connected, the processor polling.

**6. Controlled client acceptance** — section 15.

## 15. Genuine acceptance checklist
1. `/diagnose` says 120 s; the processor is polling.
2. **Telebirr typed reference**, merchant SMS already received: Message A, then approval and the invitation within seconds (not after two minutes).
3. **Telebirr screenshot** of a new payment: "Receipt received", then Message A, then approval and the invitation; no typing (019B).
4. **A reference never paid:** Message A, then after about two minutes Message B, once. Check Status and `/start` do not repeat it. Its buttons are Submit Receipt Again and Contact Support. Then pay and resubmit: approved.
5. **Evidence arriving between one and two minutes** (airplane mode on the merchant phone for about a minute): approved without resubmitting.
6. **A genuine CBE payment**, if CBE retrieval is authorized (section 13): the same checks; if CBE is down, Message B appears and, once CBE recovers, the customer resubmits the same reference.
7. A Kmoney payment in English and one in Amharic: commission 500 ETB and one demonstration report after allocation.
8. A wrong amount and a reused reference: their own messages, never Message B.

## 16. Rollback
**Processor:**
```bash
P=final-017-69d0c37
sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
cd /opt/ms-trading/releases/$P
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
```
**Worker:**
```powershell
cd "$Stg\apps\worker"
npx wrangler rollback c926806f-c45b-4080-8513-d9403ff0de40 --config wrangler.staging.jsonc
```
- **A claim open at rollback** is judged by the 60-second rule again: if it is already older than 60 s, the next minute's cron rejects it. Roll back in a quiet period.
- Each component rolls back on its own; the Worker (60 s leases) works with either processor.
- No data or schema changed. The D1 export in step 2 is the restore point.

## 17. Commit
Code `367b26d`; this report is in the commit after it, on `fix/mc-live-corrections-019c`.

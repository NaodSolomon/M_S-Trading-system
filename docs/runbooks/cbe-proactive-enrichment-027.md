# CBE proactive enrichment (027): deployment, probes and founder acceptance

This runbook is for the founder, who operates it.
- **Release:** both the Worker and the processor change. There is **no migration**.
- **Order:** deploy the Worker first. The 027 processor also works with a pre-027 Worker, because it resends without the new field.
- **Stays off:** automatic CBE and browser retrieval stay **off** until §5 has passed and CBE has given written permission.
- **Never:** print a receipt link, token, account, name or SMS body anywhere.

## 1. Before you start (read-only)

```powershell
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Repo = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
$B    = "feature/mc-cbe-proactive-enrichment-027"
$CFG  = "wrangler.staging.round2.jsonc"     # round-2 staging only; never the archived 1a663198-… database
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG | Select-Object -First 3      # WRITE DOWN the current version id ($Prev)
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT (SELECT count(*) FROM receipt_jobs WHERE status IN ('queued','processing')) jobs, (SELECT count(*) FROM merchant_transactions WHERE enrichment_status IN ('pending','processing')) cbe_waiting, (SELECT count(*) FROM payment_claims WHERE status IN ('pending','review')) open_claims"
```

## 2. Worker

```powershell
git -C $Stg status --short                     # nothing
git -C $Stg merge --ff-only $B                 # stop if this is not a fast-forward
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations   # must print nothing (027 has no migration)
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-027-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-027
npx wrangler deploy --config $CFG
```

- **Rollback:** `npx wrangler rollback $Prev --config $CFG`. There is no schema change.
- **What 027 changes for official CBE JSON:** the stricter required fields, and the account becoming supporting only.

## 3. Processor

Build and start it exactly as in `docs/runbooks/receipt-processor-concurrency-026.md` §2–§4, with `$V = "final-027-" + (git rev-parse --short $B)`.
- **Rollback image:** keep whatever `readlink /opt/ms-trading/current` names (021, or 026 if staged), and never delete it.
- **Slots:** if 026 was never staged, start with `RECEIPT_PROCESSOR_CONCURRENCY=2`, and only after the build is healthy.
- **CBE environment:** do **not** set `CBE_RECEIPT_RETRIEVAL=browser_json` or `CBE_AUTOMATED_ACCESS_AUTHORIZED=yes`. Leave `CBE_RECEIPT_JSON` / `CBE_RECEIPT_ENRICHMENT` as they are today.
- **Health check:** `/ready` now also shows `queueWaitMs` and `endToEndMs`, measured from screenshot arrival.
- **Rollback:** 026 runbook §8. The state volume, ledger and secrets are untouched.

## 4. Sanitized checks (counts and status codes only)

```powershell
# CBE official receipts by outcome (no links, no references)
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT enrichment_status, verification_status, last_error, count(*) n FROM merchant_transactions GROUP BY 1,2,3"
# CBE's HTTP status on failures (027 Worker): status codes only
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT json_extract(detail,'$.error') error, json_extract(detail,'$.httpStatus') http_status, count(*) n FROM audit_log WHERE action = 'merchant_receipt_failed' GROUP BY 1,2"
# Screenshot jobs: arrival -> finish, and timeouts (includes jobs never leased)
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT status, coalesce(error,'-') error, count(*) n, round(avg((julianday(finished_at)-julianday(created_at))*86400),1) avg_s, round(max((julianday(finished_at)-julianday(created_at))*86400),1) max_s FROM receipt_jobs WHERE created_at > datetime('now','-1 day') GROUP BY 1,2"
# Outbox backlog (should drain within minutes)
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT kind, status, count(*) n FROM outbox WHERE created_at > datetime('now','-1 day') GROUP BY 1,2"
```

On the VPS, check the effective Mistral limits (from the running config, not from report defaults), the HTTP status of the last attempts, and the processor timings:

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker exec $C node services/receipt-processor/managed-admin.mjs status       # effective day/month limits, usage, circuit
sudo docker logs --since 24h $C | grep -oE "cbe_http_status=[0-9a-z]+ error=[a-z_]+" | sort | uniq -c
sudo docker exec $C node -e "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/ready').then(r=>r.json()).then(h=>console.log(JSON.stringify({concurrency:h.concurrency,peak:h.peakActive,latencyMs:h.latencyMs,queueWaitMs:h.queueWaitMs,endToEndMs:h.endToEndMs,leaseLost:h.leaseLost})))"
```

## 5. Founder checks before turning automatic CBE on

**Stop immediately** if any step shows 401, 403, a challenge page or a login. Keep automatic CBE and browser retrieval off and manual CBE support on, and do not retry or work around it.

1. **Permission:** CBE's written permission for the retrieval mode you intend (`direct_json` or `browser_json`).
2. **Correct phone:** Dashboard › Support shows the merchant phone's CBE SMS arriving as **incoming**, with that phone being the authorized active device.
3. **Receiver check:** open one genuine incoming merchant receipt link manually on the phone. Confirm the receiver shown is M_S Trading's account, and that the merchant statement shows the credit.
4. **Sanitized probe:** run it on the PC, then on the VPS, exactly as in `docs/runbooks/cbe-browser-002.md` §4 (hidden link prompt).
   - Record only: `transactionHttpStatus`, `validJson`, `financialSchemaCompatible`, `errorCategory` and `issues`.
   - **PASS** needs 200 / true / true / null / [], and the five fields (id, amountCredited, creditCurrency, status, dateTimes) present.
   - A `receiving_account_mismatch`: compare that receipt with the merchant statement (§3 of the report). Do **not** treat it as passed.
5. **Account not printed:** only if your genuine CBE SMS does not print the receiving account, complete the one-time association with `/associate <candidate> cbe <note>`, using a genuine SMS you found on the merchant statement.
6. **Turning it on:** use the existing processor settings (`CBE_RECEIPT_ENRICHMENT=on`, `CBE_RECEIPT_JSON=on`, `CBE_RECEIPT_RETRIEVAL=direct_json`), then recreate the container. Switch manual CBE support **off** in Dashboard › Support only after steps 7–14 pass with it on and off.

## 6. Controlled staging acceptance (record each result)

7. **Merchant first:** a legitimate CBE payment. Within about 1 minute of the SMS, the sanitized check shows `enriched/corroborated`. The customer then types the FT and is approved within seconds, with one invitation and, for Kmoney, one staging report.
8. **Screenshot first:** a second legitimate CBE payment, with the screenshot sent before the SMS arrives. Approved once the SMS is enriched, within the 120 s rule; otherwise the existing message appears.
9. **Typed reference:** approved, with no extra bank request (the CBE HTTP status count from §4 does not grow).
10. **Duplicate:** the same FT typed by a second account. No second allocation and no invitation.
11. **Mismatch:** use an already-used FT, or a wrong amount on a fictional test claim. Do not send money to a wrong account to test this. Refused or in review; nothing allocated.
12. **Manual support ON:** every new CBE submission goes to the manual queue, in English and Amharic; Telebirr is unaffected.
13. **Telebirr:** one screenshot and one typed reference, both approved as before.
14. **Timing:** record `endToEndMs.p95`, `queueWaitMs.p95`, CBE enrichment time and outbox drain time.
15. **Stop criteria:** any 401/403 or challenge, any extra allocation or invitation, any credit without an incoming merchant SMS, or any account conflict that approves. Switch automatic CBE off and manual support on, and send me the sanitized output.

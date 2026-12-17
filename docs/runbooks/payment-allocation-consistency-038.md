# MC-038 payment allocation consistency: evidence, deployment and acceptance

Branch `fix/mc-payment-allocation-consistency-038`, based on `6f59c9d`. This is a Worker-only change: no migration, no receipt processor rebuild and no APK. The full report is `docs/reports/MC-PAYMENT-ALLOCATION-CONSISTENCY-038.md`.

## 1. Before you start (read-only)

```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Fix = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-038"
$B   = "fix/mc-payment-allocation-consistency-038"
$CFG = "wrangler.staging.round2.jsonc"
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG | Select-Object -First 3      # WRITE DOWN the current version id ($Prev)
```

## 2. Optional: confirm which operation lost the race (read-only)

These are SELECT queries only. They show actions, times, statuses and reason codes. They do not show message bodies, chat ids, names, accounts, amounts or references. Run them **before** deploying if you want the live answer to report §5 question C (which path produced the 2-second-later rejection).

```powershell
# (a) Timeline of both incident claims: audit actions and reason codes only.
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT at, actor, action, json_extract(detail,'$.reasons') reasons, json_extract(detail,'$.reason') reason FROM audit_log WHERE subject LIKE '%c_zvgfgeszrd75%' OR subject LIKE '%c_adc4tr8qugmk%' ORDER BY at"

# (b) Were the contradictory messages queued, and were they SENT? (kind and status only, no chat ids)
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT CASE WHEN dedupe_key LIKE 'rejected:%' THEN 'customer notice' ELSE 'admin alert' END what, substr(dedupe_key, 1, instr(dedupe_key || ':', ':c_') + 14) claim, json_extract(payload,'$.view') view, status, attempts, created_at FROM outbox WHERE dedupe_key IN ('rejected:c_zvgfgeszrd75','rejected:c_adc4tr8qugmk') OR dedupe_key LIKE 'alert:autoreject:c_zvgfgeszrd75%' OR dedupe_key LIKE 'alert:autoreject:c_adc4tr8qugmk%'"

# (c) Was the receipt job older than the claim (a re-sent identical file reuses the old job, which the processor poll then re-checks every 2 s)?
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT p.id, p.entry_method, p.created_at claim_at, j.created_at job_at, j.finished_at, (SELECT count(*) FROM payment_claims x WHERE x.receipt_job_id = p.receipt_job_id) claims_on_job FROM payment_claims p LEFT JOIN receipt_jobs j ON j.id = p.receipt_job_id WHERE p.id IN ('c_zvgfgeszrd75','c_adc4tr8qugmk','c_b4akpbe4fi4x')"

# (d) Everything the system did in the 10 s around each allocation (action names only).
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT a.claim_id, l.at, l.action FROM allocations a JOIN audit_log l ON l.at BETWEEN strftime('%Y-%m-%dT%H:%M:%fZ', a.created_at, '-10 seconds') AND strftime('%Y-%m-%dT%H:%M:%fZ', a.created_at, '+10 seconds') WHERE a.claim_id IN ('c_zvgfgeszrd75','c_adc4tr8qugmk') ORDER BY a.claim_id, l.at"
```

How to read the results:
- (b) `customer notice` with status `sent` means the customer really received "We could not verify your payment details…" after paying. If there is no row, the rejection came from a path that does not message the customer.
- (c) If `job_at` is clearly earlier than `claim_at`, or `claims_on_job` is above 1, the losing operation was the processor's lease poll (`expireClaimAttempts`, every ~2 s per slot). Otherwise it was another credit path (CBE enrichment completion, an accepted SMS candidate, or a replayed device event).
- Paste the outputs back as they are. They contain no secrets.

Do **not** delete or edit these rows. They are the record of the two live incidents. The fix stops new contradictions and leaves the history as it is.

## 3. Deploy the Worker (staging)

```powershell
git -C $Stg status --short                          # must print nothing
git -C $Stg fetch $Fix "${B}:${B}"
git -C $Stg merge --ff-only $B                      # staging is at 6f59c9d, so this fast-forwards
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations services apps/android-receiver   # must print nothing
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-038-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-038
npx wrangler deploy --config $CFG
```

Leave the receipt processor and the Android app as they are. No configuration value changes. In particular, MANAGED_OCR, timeouts, retries and concurrency all stay the same.

## 4. Rollback

`npx wrangler rollback $Prev --config $CFG`. There is no schema change, so nothing in the database depends on 038. After a rollback, the old behaviour returns: an overlapping stale check can again send a "could not verify" message for an approved claim. Money and access are still safe, because the allocation guard is unchanged.

## 5. Founder acceptance (staging, real phone and real payments)

Test with normal payments. The race cannot be forced on purpose, so acceptance means confirming the normal paths still work, then watching the next real payments.

1. **CBE, receipt first.** Send the receipt, then pay so the merchant SMS arrives after the claim. Expected: one invitation, and no "could not verify" message.
2. **Telebirr, SMS first.** Pay first, wait for the merchant SMS, then send the receipt or type the reference. Expected: one invitation, and no rejection message.
3. **Same receipt sent twice.** After step 2's customer is approved, send the same screenshot again. Expected: no second invitation and no rejection message for the approved claim.
4. **Underpayment.** Pay less than the price. Expected: rejected with the existing "could not verify" message, and no invitation. The merchant SMS amount decides this; the receipt amount does not.
5. **Competing reference.** A second Telegram account submits a reference that is already used. Expected: rejected, and the first customer keeps access.
6. After each payment, run query (b) above with the new claim ids. Expected: no `customer notice` or `admin alert` row for any approved claim.
7. Send `/diagnose` as admin. Expected: no new `allocation_conflict` or `credit_allocated` rejection on an approved claim.

Accepted when steps 1–7 pass and at least a day of normal testing shows no approved claim with a rejection notice. Until then, describe it as "fixed locally, pending staging acceptance".

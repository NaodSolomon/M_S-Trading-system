# MC-PRODUCTION-FINALIZATION-014

Branch `fix/mc-production-finalization-014`, based on `7011d43` (MC-CRITICAL-PAYMENT-AUDIT-013). Local only: nothing was
pushed, deployed or read from the live database. All test evidence is fictional, with mocked external services.
**This does not prove production operation.** That needs the client's genuine acceptance in section 7.

## 1. Confirmed bugs

| # | Bug | Where | Effect on the live system |
| --- | --- | --- | --- |
| B-1 | A CBE SMS whose official receipt link is not recognised gets no merchant transaction. The only reason it shows is `reference_missing_or_ambiguous`. That reason is **normal** for every CBE SMS (CBE prints no FT reference in the SMS), so the real blocker was invisible | `apps/worker/src/merchant/index.ts` `enrichmentStmt` (returns null when `cbeReceiptUrl` finds no link); `apps/worker/src/device/index.ts` `ingestRawSms` | Live candidate `sc_ymh9zc3p6yux` with `merchant_transactions` empty: the receipt was never queued, so CBE could never verify |
| B-2 | The receipt is queued only at the moment the SMS is captured. A CBE SMS captured before receipt enrichment was deployed (or before its link form is recognised) is never queued, although its text is kept for 7 days | `enrichmentStmt` was called from `ingestRawSms` only | The existing CBE payment could not be tested without a new transfer |
| B-3 | The limit of 5 payment claims per enrollment counted every attempt **ever**. Under the automatic policy each timed-out attempt is final, and nobody can approve manually any more, so after 5 timeouts the customer could never pay. "Contact support" had no remedy | `apps/worker/src/enrollment/service.ts` `submitClaim` | A customer who retried while the merchant SMS was late (the 3 historical `verification_timeout` claims) can be locked out for good |

Checked and found correct (left unchanged):

* **CBE without an FT in the SMS.** This is the intended design. The FT is taken from the official receipt (`crossValidate`, `packages/domain/src/merchant-transaction.ts`). URL tokens are never read as references: links are stripped before extraction. Several or conflicting receipt references are refused (`receipt_reference_conflict`).
* **Telebirr with `account_ref` null.** An active `/associate` link establishes the receiving account (`accountEstablished` in `tryMatchClaim`). The reference is normalized strictly (case and spaces only). The price is the frozen enrollment price. A competing open claim rejects both claims. Allocation, entitlement and invitation are automatic.
* **Retry after a rejected claim.** A rejected claim does not block a new claim with the same reference (only open claims are unique), and the credit stays `available`.

## 2. Corrections

1. **B-1:** a CBE candidate without a recognised receipt link now carries `receipt_link_not_recognized` in its review reason. `/sms_candidates` shows it.
2. **B-2:** the one-minute cron re-queues retained, pending CBE SMS that have no merchant transaction. It uses the same statement as at capture, so it is idempotent: one transaction per SMS and one per receipt link. Revoked phones are skipped. This is not a new recovery system: it is the same queueing step, run again.
3. **B-3:** the attempt limit is now 5 per 24 hours, the same rule as receipts (10 per day). This is still a guard against guessing references, but it no longer locks anyone out permanently. **Founder decision D-115** (please approve or change the number).

No change to verification rules, prices, commissions, the Telegram conversation, Android, the receipt processor or the database schema.

## 3. Files changed

* `apps/worker/src/device/index.ts`: B-1 marker
* `apps/worker/src/merchant/index.ts`: `requeueEnrichment`
* `apps/worker/src/jobs/scheduled.ts`: calls it every tick
* `apps/worker/src/enrollment/service.ts`: 24-hour attempt window
* `tests/e2e/payment-audit-013.test.ts`: 4 new deployment-parity tests (staging configuration, real entry points)
* `docs/reports/MC-PRODUCTION-FINALIZATION-014.md`, `docs/registers/ISSUES.md`, `docs/decisions/REGISTER.md`

## 4. Regression results

* `npm run verify` on the committed tree: **exit 0**. secrets:check OK (780 files); l10n 69 messages / 26 buttons; lint; typecheck; **901 passed, 2 skipped (known opt-in), 0 failed**; wrangler dry-run build OK.
* New tests:
  * A CBE SMS with no link, or with two different links, is marked; nothing is queued or credited.
  * A retained CBE SMS is queued by the cron. The FT comes from the official receipt. A typed reference is then approved automatically and the invitation is sent.
  * A revoked phone is never re-queued, and a receipt with two FT references gives no credit.
  * After 5 timed-out Telebirr attempts the customer is limited the same day and approved the next day (this test **fails on `7011d43`** and passes now).
* Existing 013 tests still cover the following: Telebirr with the phone link and `account_ref` null, a retry after rejection, duplicate and concurrent claims, wrong account, wrong principal, the fee boundary, the 60-second deadline and invitation recovery.
* Processor image: not rebuilt (no processor source changed). Android: not built (no source changed).

## 5. Remaining genuine-data uncertainties

1. **Why the live CBE link was not recognised.** The live SMS text was not read, so the cause is unconfirmed. Run query A below:
   * `exact_link = 1` and the SMS was captured before the release-012 Worker went live: deploying 014 fixes it, because the cron queues it within a minute.
   * `exact_link = 0`: CBE's link differs from `https://mbreciept.cbe.com.et/<token>`. **A redacted sample is needed** at the acceptance session: the full SMS with names, account digits and balance replaced. In the link, keep the host, the punctuation and the token length, but replace each letter with `x` and each digit with `9`. The recognizer is then corrected to that form in a one-line change, and B-2 queues the retained SMS.
2. **Whether the official CBE receipt page can be read without a browser** (MC-INC-013-9) is still unknown, and so is whether it prints a status line (D-114). The first genuine CBE payment shows both in `/diagnose` and in the processor log (`enrichment <id>... ->`).
3. **Telebirr historical claim `c_j94ev9i3d8d9`.** The credit is approvable only if the payment arrived within 72 h of that enrollment's registration (`PAYMENT_WINDOW_HOURS`, 1 h clock tolerance) and the phone link is active. Run query B.
4. **The risks accepted by policy remain:** Telebirr SMS authenticity rests on the paired phone and the sender id, and whoever holds a genuine unused reference can redeem it first.

### Read-only queries (founder, from `apps\worker` in the staging worktree)

A. The CBE candidate. This shows the link shape only; no token or text is printed.

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT id, occurred_at, received_at, purge_after, verification_status, instr(body,'https://mbreciept.cbe.com.et/') > 0 AS exact_link, instr(lower(body),'mbreciept') > 0 AS host_mentioned, instr(lower(body),'apps.cbe.com.et') > 0 AS apps_host, instr(lower(body),'http://') > 0 AS plain_http, (SELECT count(*) FROM merchant_transactions m WHERE m.sms_candidate_id = sms_candidates.id) AS queued FROM sms_candidates WHERE id = 'sc_ymh9zc3p6yux'"
npx wrangler deployments list --config wrangler.staging.jsonc   # compare received_at with when release 012/013 went live
```

B. Will a fresh claim for the Telebirr credit pass?

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT e.status AS enrollment, e.price_minor, k.amount_minor, k.status AS credit, round((julianday(k.occurred_at) - julianday(e.created_at)) * 24, 1) AS hours_paid_after_registration, (SELECT count(*) FROM payment_claims p WHERE p.enrollment_id = e.id AND p.created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')) AS attempts_last_24h, (SELECT status FROM merchant_account_associations a WHERE a.device_id = k.device_id AND a.provider = 'telebirr' ORDER BY a.rowid DESC LIMIT 1) AS phone_link FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN incoming_credits k ON k.provider = c.provider AND k.reference_norm = c.reference_norm WHERE c.id = 'c_j94ev9i3d8d9'"
```

The retry is approved automatically when every one of these holds:
* `enrollment = pending_payment`;
* `price_minor = amount_minor`;
* `credit = available`;
* `hours_paid_after_registration` is between -1 and 73;
* `phone_link = active`;
* `attempts_last_24h < 5`.

## 6. Deployment

| Component | Needed? |
| --- | --- |
| Worker | **Yes** (fast-forward from `7011d43`) |
| Receipt processor | No (unchanged since release 013) |
| Android | No (0.4.0 unchanged) |
| D1 migrations | None |

```powershell
$Rel = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-012"
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
git -C $Stg status --short                                          # expect only: ?? apps/worker/wrangler.staging.jsonc
git -C $Stg merge --ff-only fix/mc-production-finalization-014
git -C $Stg diff --name-only 7011d43 HEAD -- apps/worker/migrations  # must print nothing
cd "$Stg\apps\worker"
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-014-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```

Within a minute of deploying, run query A again: `queued = 1` means the CBE receipt is now queued.

## 7. Client acceptance checklist (owner-operated, genuine data)

1. `npx wrangler deployments list`: the live version is the one just deployed. The processor's `/health` reports the 013 release.
2. In Telegram, `/health`: both automatic verifications say `Enabled`, with no `NOT READY` text.
3. Merchant phone: the app is version 0.4.0, SMS permission is on, it is paired as the expected device, and Sync now succeeds. Capture consent is on, and the senders shown are `CBE` and `127`.
4. Telebirr link: `/associate` with no arguments shows the phone as linked (one time per phone; not again after the first link).
5. **Telebirr:** the client uses an existing unused genuine payment, or makes one payment of the exact fee. The SMS arrives and `/diagnose` shows a Telebirr credit. The customer sends the screenshot, then the PDF, and the extracted reference and amount are checked by eye. The payment is approved without an administrator, and the invitation link arrives and admits the customer.
6. **CBE:** the client pays the exact fee. `/sms_candidates` must **not** show `receipt_link_not_recognized`; if it does, take the redacted sample (section 5.1). `/diagnose` shows the receipt read and a CBE credit. The customer sends the receipt or types the FT reference, and is approved and invited.
7. **Duplicate:** a second customer submits the same reference and is refused.
8. **Failed payment retry:** submit a wrong reference. The attempt ends with the retry message, the correct reference is then approved, and no administrator is involved.
9. Check that the dashboard and `/stats` show the allocations, revenue and Kmoney commission.

Launch stays **not ready** until steps 5–8 pass with genuine data.

## 8. Rollback

* Worker: `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc` (list the versions with `npx wrangler deployments list`).
* No schema or data migration is involved. Merchant transactions queued by the cron are ordinary pending rows and stay valid under 013.
* Restore the D1 export only if data was damaged; nothing in 014 deletes or rewrites records.

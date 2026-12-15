# Payment verification: CBE and Telebirr (MC-FINAL-PAYMENT-010)

One runbook for the unified backend: merchant SMS capture, CBE official receipt enrichment, Telebirr reference
matching, the owner-verified receiving-account association, claim matching, approval, deployment and acceptance.

**Superseded in part (MC-FINAL-OCR-011B):** the founder authorized fully automatic approval. The normal journey no longer
has an administrator step: see `automatic-payment-approval.md`. The human steps below (`/approve`, `/approve_statement`,
`/sms_accept`, `/link_credit`, the review queue, P1-P4 alerts) now exist only under the emergency override
`MANUAL_APPROVAL_OVERRIDE=true`. SMS capture, CBE enrichment, the association (section 4) and the deployment and
rollback commands below are unchanged and still apply.

**Status:** built and tested with fictional evidence, mocked HTTP and an isolated database only. Nothing here has been
accepted with a genuine CBE or Telebirr payment. Live automatic approval stays off.

Detail runbooks: `cbe-receipt-enrichment.md` (retrieval security, receipt rules), `sms-matching.md` (amount/date/name
and Telebirr reference matching), `enrollment-journey.md` (the customer conversation, unchanged).

## 1. How a payment is verified

```
customer: receipt screenshot / PDF / typed reference  ->  payment claim (pending)
merchant phone (paired, signed): SMS from CBE or 127   ->  sms_candidates (original text, unchanged)
   CBE SMS with an official receipt link               ->  merchant_transactions (pending)
   receipt processor (CBE_RECEIPT_ENRICHMENT=on)       ->  retrieves + reads the receipt -> Worker cross-validates
   corroborated (receipt agrees with SMS, account = RECEIVING_ACCOUNTS cbe:<suffix>)
                                                       ->  ONE available credit (template cbe-receipt-v1, account set)
   Telebirr SMS                                         ->  stays a candidate; /sms_accept records the credit
existing matcher (both arrival orders)                  ->  claim to review (auto-match off) + P1..P4 alert to admins
administrator                                           ->  /approve  or  /approve_statement   ->  allocation, paid,
                                                            entitlement, invite, commission (one atomic batch)
```

Matching priority shown in alerts, `/claim` and the audit row `sms_match`:

| Priority | Evidence | What the administrator does |
|---|---|---|
| P1 | Reference + provider + exact price + verified receiving account (CBE: official receipt corroborates SMS; Telebirr: SMS from a phone with an **active** association) | CBE: `/approve <claim> <reason>`. Telebirr: `/sms_accept <candidate> <reason>`, then `/approve <claim> <reason>` |
| P2 | Amount, date and payer name agree (no reference) | Check the merchant statement, `/approve_statement <claim> <amount> <reason>` |
| P3 | Partial, ambiguous, competing or conflicting evidence; Telebirr reference match without an association | Check the statement; `/approve_statement` or `/reject` |
| P4 | No merchant evidence | Wait, or check the statement and `/approve_statement` |

Rules that never change: one credit per provider reference; one allocation per credit and claim; the amount must
equal the frozen enrollment price (3,000 Kmoney and Bertemios, 3,150 M_S Trading; reference 3,300); the commission
is 500 ETB per verified Kmoney enrollment, written once in the allocation batch; registration, receipts, SMS
candidates and credits never grant access, revenue or commission by themselves.

## 2. Configuration modes

Worker variables (Cloudflare) and processor variables (`processor.env` on OVHcloud). Names are the existing ones; no
new variable was added. `RECEIVING_ACCOUNTS=cbe:2065,telebirr:8269` and `MERCHANT_SMS_SENDERS=CBE:cbe,127:telebirr`
are assumed in every mode where SMS capture is used.

| Mode | Worker | Processor | Owner steps |
|---|---|---|---|
| 1. Registration only | `PAYMENT_FLOW_ENABLED=false` | any | none |
| 2. Controlled Telebirr | `PAYMENT_FLOW_ENABLED=true`, `AUTO_MATCH_TELEBIRR_ENABLED=false` | unchanged | Pair the merchant phone; optional association (section 4) to use `/approve` |
| 3. Controlled CBE enrichment | `PAYMENT_FLOW_ENABLED=true`, `AUTO_MATCH_CBE_ENABLED=false` | `CBE_RECEIPT_ENRICHMENT=on`, `MANAGED_OCR` off | Allow outbound HTTPS to `mbreciept.cbe.com.et` (and `apps.cbe.com.et:100`); run the genuine-receipt acceptance first |
| 4. Manual verification (statement only) | `PAYMENT_FLOW_ENABLED=true`, auto-match off, `MERCHANT_SMS_SENDERS` empty | `CBE_RECEIPT_ENRICHMENT=off` | Every payment by `/approve_statement` |
| 5. Automatic approval | `AUTO_MATCH_<PROVIDER>_ENABLED=true`, `REFERENCE_REDEMPTION=true`, `ALLOWED_TEMPLATES=cbe-receipt-v1,backend-sms-v1`, `/automatch on` | as 3 | Authorized by the founder (D-106); **not activated**; needs the genuine acceptance in `automatic-payment-approval.md` first |

`ALLOW_SYNTHETIC_EVENTS` stays `false` and `DEMO_RESET_ON_START` stays `false` in every commercial mode.

## 3. Deployment (owner-operated)

Nothing was deployed by the coding agent. Run from the staging Worker folder exactly as in
`cloudflare-staging-deployment.md` (same window, `--config wrangler.staging.jsonc`, never `--env staging`).

```powershell
npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc   # read-only; pending must be a subset of 0011, 0012, 0013
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler d1 migrations apply DB --remote --config wrangler.staging.jsonc  # additive tables only
npx wrangler deploy --config wrangler.staging.jsonc                           # existing secrets are kept
```

Processor (only for mode 3 or 5): the image changed (`reader.mjs`, `routed.mjs`, `cbe-receipt.mjs`). Build on the host
with `docker build -f services/receipt-processor/Dockerfile --target paddle -t ms-trading/receipt-processor:<version> .`,
then restart it with the existing compose file. Leave `CBE_RECEIPT_ENRICHMENT` unset until acceptance. A processor that
only reads customer receipts behaves as before, so redeploying it is not needed for modes 1, 2 and 4.

Android: no change (version 0.4.0). The additive Payment History keys are ignored by the current app.

Rollback:

* Worker: `npx wrangler deployments list --config wrangler.staging.jsonc`, then
  `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc`. The new tables are harmless to the
  previous code.
* Tables, only before they hold data that matters: `DROP TABLE merchant_account_associations;` (0013) and
  `DROP TABLE merchant_transactions;` (0012), then delete their rows from `d1_migrations`. Credits already recorded
  from receipts stay (financial records are never deleted); they are ordinary available credits.
* Processor: run the previous image tag; or set `CBE_RECEIPT_ENRICHMENT` off, which stops retrieval at once.

Retention (WO-23): the existing scheduled job (`* * * * *`, when the owner enables cron triggers) deletes SMS text
after `SMS_CANDIDATE_RETENTION_DAYS` (default 7) unless the payment is allocated, clears payer/recipient names from
unallocated merchant transactions at the same deadline, and keeps references, amounts and associations. No cron was
activated.

## 4. Receiving-account association (Telebirr `/approve`)

A Telebirr SMS prints no receiving account, so a credit recorded from it has an unknown recipient. An **active**
association says "this paired phone receives the payments of `telebirr:8269`". Proof is your own check, never a label,
SIM, sender id or the configured number: one SMS candidate from this phone whose transaction you found on the Telebirr
merchant statement or app.

```powershell
node scripts/merchant-association.mjs request  --device <deviceId from /devices> --provider telebirr --account 8269 --by owner > a1.sql
node scripts/merchant-association.mjs verify   --id <ma_... printed in a1.sql> --candidate <sc_... from /sms_candidates> --evidence "telebirr merchant app, <date>, ref ending <4>, <amount> ETB" --by owner > a2.sql
node scripts/merchant-association.mjs activate --id <ma_...> --by owner > a3.sql
# read each file, then run it:
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --file a1.sql   # then a2.sql, then a3.sql
node scripts/merchant-association.mjs list > list.sql; npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --file list.sql
```

* The database refuses anything else: no direct insert as active, verification needs evidence text (8+ characters) and
  a candidate of the same phone and provider, evidence and identity are written once, one live association per phone
  and provider, revocation is final.
* Revoke when the phone, SIM or account changes: `revoke --id <ma_...> --reason "<why>" --by owner`. Revoking the device
  with `/revoke_device` also stops the association.
* Never verify with fictional evidence in a genuine environment.

## 5. Acceptance checklists (owner-operated, genuine)

Use fresh customer accounts and the smallest possible genuine transfer to the commercial account. Record outcomes in
`docs/evidence/` **without** names, balances, references, links or Telegram ids.

### Telebirr

1. [ ] `/devices`: the merchant phone is active, SMS permission granted, recent heartbeat.
2. [ ] Customer registers (Kmoney link: 3,000 ETB), submits the Telebirr receipt or types the transaction number.
3. [ ] Pay 3,000 ETB by Telebirr to `…8269`. `/sms_candidates` shows the SMS within a minute, `extracted`.
4. [ ] An alert names the claim and the candidate (P3 without association). `/claim <id>` shows the match line.
5. [ ] Without association: `/approve` is refused (unknown recipient); `/approve_statement <claim> 3000 <reason>` works.
6. [ ] With association (section 4) on a second test payment: alert is P1; `/sms_accept`, then `/approve` works.
7. [ ] Customer receives the confirmation and a personal invite link; joining works; a second link is refused.
8. [ ] `/stats` and the dashboard show 3,000 ETB revenue and 500 ETB Kmoney commission once.
9. [ ] Submitting the same reference from another account is refused or sent to review; nothing is allocated twice.

### CBE

1. [ ] Processor: `CBE_RECEIPT_ENRICHMENT=on`, `MANAGED_OCR` off; restart; log shows `CBE receipt enrichment ON`.
2. [ ] Customer registers (M_S Trading: 3,150 ETB), submits the CBE receipt or types the FT reference.
3. [ ] Pay 3,150 ETB by CBE to `…2065`. A `merchant_transactions` row appears `pending`, then `enriched`/`corroborated`
       (`wrangler d1 execute … "SELECT enrichment_status, verification_status, review_reason FROM merchant_transactions ORDER BY created_at DESC LIMIT 1"`).
4. [ ] One credit is recorded (`template_id = cbe-receipt-v1`, account `2065`); the claim goes to review; a P1 alert.
5. [ ] `/approve <claim> <reason>` allocates; Payment History on the phone shows the FT reference and receipt time.
6. [ ] A row whose `review_reason` contains `receipt_status_not_printed` means the genuine receipt prints no status line; since MC-CRITICAL-PAYMENT-AUDIT-013 that alone no longer blocks (D-104). Tell the developer either way: it settles an open assumption.
7. [ ] Record the response format (HTML/PDF), redirects and any access restriction.

### Complete journey

1. [ ] Registration in English and Amharic for each source; prices 3,000 / 3,000 / 3,150 with the reference 3,300.
2. [ ] Receipt submission (screenshot, PDF, manual reference) reaches a claim; OCR failure still allows a manual reference.
3. [ ] Independent merchant evidence (SMS, receipt, or statement) is required before any approval.
4. [ ] One allocation, one entitlement, one invite per payment; Kmoney commission once; others none.
5. [ ] Refund (`/refund <enrollmentId> <reason>`) revokes access and holds the commission; a reversed credit alerts and holds the commission.
6. [ ] Separately: the external OCR privacy authorization (Mistral) and the Telegram payment-platform compliance
       requirement remain release gates and are not covered by this checklist.

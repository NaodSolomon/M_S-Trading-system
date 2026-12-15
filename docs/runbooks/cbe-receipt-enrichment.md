# CBE receipt enrichment (MC-CBE-ENRICHMENT-008)

Enriches genuine CBE merchant SMS with the official digital receipt each SMS links to, and keeps the result as a
searchable **merchant transaction**. It is evidence only. It never creates a credit, changes a claim, allocates, records
revenue or commission, or grants access. `incoming_credits` + `allocations` remain the only financial source of truth.

**Status: built and tested with mocked HTTP and fictional fixtures only. Genuine CBE retrieval has NOT been verified.**
Processor retrieval is **off** until the owner sets `CBE_RECEIPT_ENRICHMENT=on`.

## Flow

```
merchant phone (sms_raw, signed)  ->  Worker /device/events  ->  sms_candidates (original text, unchanged)
                                                              ->  merchant_transactions (pending; receipt link hashed, not stored)
receipt processor (OVHcloud)  --POST /receipts/enrichment/lease (processor token)-->  { id, lease, url }
   retrieve (SSRF-checked) -> HTML: deterministic text extraction | PDF/image: existing reader (Mistral first if enabled)
   --POST /receipts/enrichment/:id/result (lease)-->  Worker cross-validates against the SMS, records fields + provenance
lookupMerchantTransaction(env, provider, reference)  ->  eligible merchant transaction or null
```

* Work is created only from an authorized device's SMS whose sender is in `MERCHANT_SMS_SENDERS` with provider `cbe`, and
  whose body holds exactly one `https://mbreciept.cbe.com.et/<token>` link. A customer's link, screenshot or reference
  never creates or retrieves anything.
* The Android app is unchanged. Production builds send CBE SMS as `sms_raw` with the full body (up to 1000 characters),
  which includes the receipt link. The development template that hashes the link into `receiptKey` is inactive and
  carries no link, so those events are never enriched.
* Telegram webhooks are never blocked. Retrieval runs only in the processor, outside any customer request.

## Retrieval feasibility (WO-03)

| Item | Status |
| --- | --- |
| SMS carries an official receipt link on `mbreciept.cbe.com.et`, separate from a feedback link | **Inferred** from the supplied genuine SMS structure |
| Link token is CBE's *receipt ID*, not the FT reference | **Inferred** from public third-party tools; treated as a retrieval handle only |
| Response: PDF, possibly via redirect to `https://apps.cbe.com.et:100/?id=FT…` | **Inferred** from public third-party tools; allowlisted as a redirect target |
| Response: HTML page, JS-rendered page, image | Unknown. HTML and images are supported; a JS-rendered page fails safely to manual review (no browser) |
| Authentication, CAPTCHA, geo/IP or device restrictions | **Unknown: needs the authorized live test.** HTTP 401/403 → `http_error` → manual review, never bypassed |
| Handling of every format above | **Confirmed by tests** with mocked responses |

## Supported response formats

* `text/html` / `application/xhtml+xml` (no binary magic): scripts, styles and comments are removed, and the text goes
  to `extractCbeReceiptText` (deterministic, no OCR). If neither an amount nor a reference is found, the result is
  `unreadable`.
* `application/pdf`, or `application/octet-stream` with PDF magic bytes: the existing reader (text layer, local OCR, or
  Mistral first when `MANAGED_OCR=mistral`).
* `image/png|jpeg|webp` whose magic bytes match the declared type: the existing reader.
* Anything else, a mismatch between declared type and bytes, or a compressed `content-encoding`: `unsupported`.
* Known limitation: when a PDF or image prints an FT reference **and** a separate receipt number, the unchanged shared
  reader flags a reference conflict. The transaction then stays in review. Only the HTML path keeps the two apart.

## Security controls (WO-04)

* Starting link: exact `https:`, host `mbreciept.cbe.com.et`, default port, one path segment `[A-Za-z0-9_-]{8,128}`, no
  credentials, query or fragment, no `feedback` in the path, and identical to its parsed form. It is re-read from the
  unchanged SMS at lease time and must hash to the queued `receipt_key`.
* Redirects: at most 3. Every hop must be `https:` to `mbreciept.cbe.com.et` or `apps.cbe.com.et` (port 443 or 100,
  path `/`, query `?id=<alnum>`). Anything else is `redirect_not_allowed`.
* DNS: the socket's own `lookup` resolves the name and refuses the connection if **any** answer is private, loopback,
  link-local, CGNAT, multicast, documentation, reserved, NAT64, 6to4, Teredo or IPv4-mapped. Because the check runs at
  connect time, there is no DNS-rebinding window. Literal IP hosts are refused.
* Limits: 15 s per hop, 25 s total, 10 MB response (declared and streamed), identity encoding, `agent: false`, no cookies.
* Bounded retries: the Worker retries `timeout`, `unavailable` and `network` failures 5 min and then 30 min later.
  After 3 attempts, or on any permanent error, the work moves to `failed` and the admins get an alert to verify the
  payment in the merchant statement.
* Privacy: links, documents, names and references are never logged (job id prefix, outcome and counts only). The
  document buffer is zeroed after reading. The ledger stores a SHA-256 of the link, never the link itself. Audit rows
  hold outcomes and reason codes only.

## Extraction fields (WO-05)

FT reference, receipt/invoice number (kept apart; never used as the reference), principal amount (not fee, total or
balance), currency, printed payment date/time and ISO instant (only when the date reads one way within a day of SMS
reception), payer name, payer account suffix, receiving account suffix, recipient name, status, fee, VAT and total.
Missing or ambiguous fields stay `NULL`.

## Cross-validation (WO-06)

`crossValidate()` in `packages/domain/src/merchant-transaction.ts` sorts each result into one of these outcomes:

* **conflict**: provider, amount, payer name, payer suffix, receiving suffix (SMS and receipt), receipt status
  (failed/reversed/…), a transaction date that is neither the SMS reception day nor the day before, or two FT references
  on the receipt.
* **ineligible**: the receiving account is not the configured `RECEIVING_ACCOUNTS` `cbe:<suffix>` (for example the
  founder's personal-account sample), the SMS is not incoming, or the currency is not ETB.
* **incomplete**: the reference, receipt amount, receiving account, status or configured merchant account is missing,
  or the reference is uncertain or not in FT format.
* **corroborated**: none of the above. A missing payer name, payer suffix, timestamp or receipt number is recorded as a
  note but does not block.

Managed OCR (Mistral) output is only one input to these deterministic rules. It never approves anything.

## Schema: `0012_merchant_transactions.sql` (additive)

One row per SMS (`sms_candidate_id` UNIQUE) and per receipt link (`receipt_key` UNIQUE). Reference uniqueness is
`(provider, reference_norm)` where the reference is not null. Columns: device, SMS sender and reception time, enriched
fields, `extraction_source`, `provenance` (JSON: field → `sms` | `receipt` | `sms+receipt`), `enrichment_status`
(`pending|processing|enriched|partial|failed|duplicate`), `verification_status`
(`pending|corroborated|incomplete|conflict|ineligible|rejected`), `review_reason`, and the lease/attempt columns.
**Allocation status, credit and enrollment are derived** from `sms_candidates.credit_id` or `incoming_credits` with the
same reference, plus `allocations`. They are never stored.

* Apply locally: `npm run db:migrate:local`. Remote: `wrangler d1 migrations apply <db> --remote` (owner only; not done
  in this assignment). The Telebirr branch adds no migration, so the numbering does not collide.
* Rollback, before the data matters: `DROP TABLE merchant_transactions;` and delete the `0012_merchant_transactions.sql`
  row from `d1_migrations`. No other table is touched.
* Recovery: rows are rebuilt from `sms_candidates` while their text is retained. Re-running the same events is
  idempotent (`INSERT OR IGNORE`).
* Retention: payer and recipient names are cleared at the SMS retention deadline (`SMS_CANDIDATE_RETENTION_DAYS`,
  default 7) unless the payment is allocated. Reference, amount and suffixes stay for duplicate detection. A rejected
  SMS keeps its transaction `rejected` after the SMS row is purged. The original SMS text follows its existing rules.

## Historical lookup interface (WO-09)

```ts
import { lookupMerchantTransaction, merchantTransactionForSms, paymentHistoryEntry } from 'apps/worker/src/merchant/index.ts';
const m = await lookupMerchantTransaction(env, 'cbe', claim.reference_norm); // normalized, provider + configured merchant suffix
if (m?.eligible) { /* m.amountMinor, m.transactionAt, m.payerName, m.allocation ('unallocated' | 'recorded'), m.creditId ... */ }
```

`eligible` means: corroborated, enriched, SMS not rejected, and the credit is not allocated or reversed. The lookup
finds payments recorded days earlier. With no merchant evidence it returns `null`. Nothing is ever built from customer
evidence.

When a corroborated transaction is recorded and an open claim already has the same reference, the Worker writes an
audit row (`merchant_transaction_claim_reference`) and sends an admin alert. The claim is not touched.

## Integration requirements (for the integration agent)

1. Matching (Telebirr branch `payments/sms-match.ts` / `payments/index.ts`): for CBE claims, call
   `lookupMerchantTransaction(env, 'cbe', claim.reference_norm)`. Use the result only when `eligible`, and still check
   the amount against the frozen price.
2. To turn an eligible transaction into a credit, insert an `incoming_credits` row (`source='device'`,
   `device_id`/`event_id` from the SMS candidate, `reference_norm = m.reference`, `amount_minor`, `account_ref =
   m.receiverSuffix`) and set `sms_candidates.credit_id`, in one batch. The `UNIQUE (provider, reference_norm)` and
   `allocations_guard` safeguards still apply. Auto-allocation stays behind `AUTO_MATCH_CBE_ENABLED` (off).
3. Call `matchOpenClaims`, or the integrated equivalent, after a transaction becomes corroborated
   (`recordResult` in `apps/worker/src/merchant/index.ts`) if automatic matching is wanted. Today it only alerts.
4. Optional Payment History: in `/device/payments`, for an allocated CBE credit, `paymentHistoryEntry()` gives the
   existing shape with `reference` (FT) and `occurredAt` (receipt time), plus the additive keys `payerName`,
   `receiptId`, `timeSource` and `provenance`. The current Android app reads only the existing keys (`optString`) and
   ignores the rest, so **no Android update is needed** to show the FT reference and the transaction time. Showing
   payer name or receipt number would need a later app update that reads those keys.

## Deployment (owner)

* Worker: apply migration 0012. No new Worker variable. It reuses `RECEIPT_PROCESSOR_TOKEN`, `RECEIVING_ACCOUNTS`
  (`cbe:<suffix>`, for example `cbe:2065`), `MERCHANT_SMS_SENDERS` (`CBE:cbe`) and `SMS_CANDIDATE_RETENTION_DAYS`.
* Processor: redeploy the image with `services/receipt-processor/cbe-receipt.mjs`, set `CBE_RECEIPT_ENRICHMENT=on` in
  `processor.env` after acceptance, and allow outbound HTTPS to `mbreciept.cbe.com.et` (and `apps.cbe.com.et:100` if
  CBE redirects there). No new dependency or service. The loop polls every 30 s while idle, inside the existing process.
* No cron change. Retention runs in the existing scheduled job when the owner has it enabled.

## Owner acceptance: one genuine receipt (minimal)

Run by the owner, with their own consent, on a receipt they are entitled to view. Nothing is uploaded to an external
service unless `MANAGED_OCR=mistral` is on, so keep it off for this test.

1. Make a small genuine CBE transfer **to the commercial account ending 2065** from an account you control.
2. Make sure the paired merchant phone captured the SMS: `/sms_candidates` shows it, and `merchant_transactions` has a
   `pending` row (`wrangler d1 execute <db> --remote --command "SELECT id, enrichment_status FROM merchant_transactions
   ORDER BY created_at DESC LIMIT 1"`).
3. On the OVHcloud host, set `CBE_RECEIPT_ENRICHMENT=on` and restart the processor. Watch the log for
   `enrichment mt_xxx... -> html:deterministic fields:N` or `pdf:local ...`, or an error code.
4. Check the row: `enrichment_status`, `verification_status`, `review_reason`, `reference_norm`, `amount_minor`,
   `receiver_suffix`, `transaction_at`. Compare them by hand with the receipt in the CBE app.
5. Record the response format, redirect hosts and any access restriction (`http_error` / `redirect_not_allowed` /
   `unsupported`) in `docs/evidence/`, **without** the link, names, balance or reference.
6. If the receipt prints no status, or the format differs, update the rules and fixtures before relying on enrichment.
   Turn `CBE_RECEIPT_ENRICHMENT` off again if anything looks wrong.

## Remaining blockers for automatic commercial verification

* The genuine receipt format, redirect chain and access restrictions are unverified (acceptance test above).
* The rule that a missing receipt status is "incomplete" may block every genuine receipt if CBE prints no status.
  Decide after acceptance.
* The FT reference rule (D02) is provisional.
* Integration with matching and allocation (above), and the founder's decision on any automatic approval
  (`AUTO_MATCH_CBE_ENABLED` stays off).
* Migration 0012 has not been applied remotely.

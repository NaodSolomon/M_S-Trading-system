# 13. Findings register

26 findings at commit 9bc8c6e. Severity counts: CRITICAL 0, HIGH 7, MEDIUM 11, LOW 6, INFORMATIONAL 2. No finding is CRITICAL today because every payment is approved by a person and automatic matching is off; AUD-03 becomes CRITICAL if automatic matching is switched on for genuine payments. The same data is in [findings.json](findings.json).

| ID | Severity | Finding | Confidence | Categories |
|---|---|---|---|---|
| [AUD-01](#aud-01) | HIGH | A claim records the enrollment fee, not what the receipt or the customer said, and is not linked to the receipt that produced it | CONFIRMED | DATA_SERIALIZATION, CONVERSATION_STATE, DATABASE_SCHEMA |
| [AUD-02](#aud-02) | HIGH | Statement approval records the fee as the money received, whatever the statement showed | CONFIRMED | FINANCIAL_POLICY, PAYMENT_RECONCILIATION |
| [AUD-03](#aud-03) | HIGH | Nothing proves the claimant made the payment: the reference and the payer digits are both printed on the receipt (SEC-07) | CONFIRMED | PAYER_OWNERSHIP, FINANCIAL_POLICY |
| [AUD-04](#aud-04) | HIGH | The server cannot check who sent an SMS: the sender allowlist exists only on the phone, and a device signature proves the phone, not the bank | STRONGLY SUPPORTED | EVENT_AUTHENTICATION, SMS_PARSER, FINANCIAL_POLICY |
| [AUD-05](#aud-05) | HIGH | Every screenshot whose reference is not found is read five times | CONFIRMED | OCR_CONFIGURATION, RESOURCE_LIMIT |
| [AUD-17](#aud-17) | HIGH | CBE credits arrive without a reference, and the reviewer linking them by hand is not shown the payer digits the SMS carried | STRONGLY SUPPORTED | PAYMENT_RECONCILIATION, FINANCIAL_POLICY |
| [AUD-22](#aud-22) | HIGH | Recognition of genuine CBE and telebirr receipts has never been measured | NOT TESTED | PROVIDER_CLASSIFICATION, TEST_FIXTURE_LIMITATION, UNKNOWN |
| [AUD-06](#aud-06) | MEDIUM | The working image is re-encoded to PNG before every OCR pass | CONFIRMED | IMAGE_PREPROCESSING, RESOURCE_LIMIT |
| [AUD-07](#aud-07) | MEDIUM | Amounts written in a sentence are dropped when the text also mentions a fee, VAT or levy | CONFIRMED | AMOUNT_PARSER |
| [AUD-08](#aud-08) | MEDIUM | A reference stated as "... number is X" or "... reference is X" is never read | CONFIRMED | REFERENCE_PARSER |
| [AUD-10](#aud-10) | MEDIUM | A receipt is "read" only if reference and amount are both found; anything less is reported as unreadable and thrown away | CONFIRMED | CONFIDENCE_LOGIC, CONVERSATION_STATE |
| [AUD-11](#aud-11) | MEDIUM | The amount check at Confirm is self-certified: the customer can edit the amount to the fee and proceed | CONFIRMED | CONVERSATION_STATE, FINANCIAL_POLICY |
| [AUD-14](#aud-14) | MEDIUM | Rotated photos never get the row-by-row reading, so two-column rotated receipts stay unread | CONFIRMED | LAYOUT_RECOGNITION, OCR_CONFIGURATION |
| [AUD-16](#aud-16) | MEDIUM | Two of eleven printed references were misread by one character at the production image size, and read correctly at smaller sizes | STRONGLY SUPPORTED | OCR_MODEL_LIMITATION, IMAGE_PREPROCESSING |
| [AUD-18](#aud-18) | MEDIUM | A reviewer can approve a credit that was flagged as paid to an unknown account or read by an unlisted template | CONFIRMED | PAYMENT_RECONCILIATION, FINANCIAL_POLICY |
| [AUD-19](#aud-19) | MEDIUM | Queue limits were set before screenshot latency was known: one slow burst sends most customers to manual entry | STRONGLY SUPPORTED | QUEUE_MANAGEMENT, RESOURCE_LIMIT |
| [AUD-20](#aud-20) | MEDIUM | The 19/19 financial-outcome result is produced by test-harness logic, not by the application | CONFIRMED | TEST_METHODOLOGY, TEST_FIXTURE_LIMITATION |
| [AUD-21](#aud-21) | MEDIUM | The older fixture generator and the parser share one vocabulary | CONFIRMED | TEST_FIXTURE_LIMITATION |
| [AUD-09](#aud-09) | LOW | A status word is lost when it wraps to the next line together with other words | CONFIRMED | STATUS_PARSER |
| [AUD-12](#aud-12) | LOW | A receipt read as failed, pending or reversed is confirmed like a successful one (MC-REC-008) | CONFIRMED | CONVERSATION_STATE |
| [AUD-13](#aud-13) | LOW | A receipt sent outside the payment step gets a generic or circular reply (MC-QA-003) | CONFIRMED | CONVERSATION_STATE |
| [AUD-15](#aud-15) | LOW | No field-level confidence: results are chosen by counting fields, and OCR confidence is never used | CONFIRMED | CONFIDENCE_LOGIC, FIELD_MERGING |
| [AUD-24](#aud-24) | LOW | A forged reversal SMS can make a genuine unallocated credit unusable (SEC-08, corrected description) | STRONGLY SUPPORTED | EVENT_AUTHENTICATION, FINANCIAL_POLICY |
| [AUD-25](#aud-25) | LOW | Refund and access revocation do not remove a member who already joined (MC-ACCESS-001) | CONFIRMED | FINANCIAL_POLICY |
| [AUD-23](#aud-23) | INFORMATIONAL | Only English text is recognised | NOT TESTED | OCR_MODEL_LIMITATION |
| [AUD-26](#aud-26) | INFORMATIONAL | Telegram photo compression did not reduce recognition on the available fixtures | CONFIRMED | TELEGRAM_COMPRESSION, INPUT_QUALITY |

## AUD-01

**A claim records the enrollment fee, not what the receipt or the customer said, and is not linked to the receipt that produced it**

Severity HIGH. Confidence CONFIRMED. Categories: DATA_SERIALIZATION, CONVERSATION_STATE, DATABASE_SCHEMA.

- **Component:** Worker: claim creation, bot conversation, schema
- **Source file:** apps/worker/src/enrollment/service.ts; apps/worker/src/telegram/customer.ts; apps/worker/migrations/0001_init.sql
- **Function:** submitClaim(); confirm(); submit(); flowText(); table payment_claims
- **Lines at 9bc8c6e:** service.ts 42-62 (line 55 binds e.price_minor); customer.ts 383-416, 428-439; 0001_init.sql 59-71
- **Observed:** payment_claims.amount_minor is always the order price. The amount read from the receipt lives only in the temporary bot_flows row and in receipt_jobs.result (deleted after 7 days); the claim has no job id. The receiver suffix and receipt status are stored in the job result and used nowhere. Manual entry sets amount, payer digits and job id to null before the claim is made.
- **Expected:** The claim keeps, side by side: required fee, amount read from the receipt, amount the customer declared, receiver and status read, how each value was obtained, and the receipt job id.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (tests "schema", "underpayment receipt", "partial extraction")
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** By design in WO-056 ("the customer never supplies an amount here") and never revisited when receipts were added: the receipt amount was treated as a gate, not as evidence to keep.
- **Effect on recognition:** None.
- **Effect on financial integrity:** A reviewer cannot tell an underpayment, an overpayment or a wrong beneficiary from the claim; an overpaying customer is told the fee was received. No automatic grant is possible: allocation needs a merchant credit whose amount equals the fee.
- **Effect on performance:** None.
- **Existing safeguards:** Allocation trigger (credit amount = order price); unique allocation; auto-match off; review required.
- **Recommended correction:** Additive migration: nullable columns on payment_claims (receipt_job_id, extracted_amount_minor, declared_amount_minor, extracted_receiver_suffix, extracted_status, amount_source). Fill them in submit(); show them in /claim and /pending. Keep amount_minor as the required fee so the guard trigger is untouched.
- **Effort:** 1.5 to 2 days including tests
- **Regression test:** e2e: underpayment, overpayment and wrong-receiver receipts each leave the read values on the claim and in /claim; allocation guard unchanged.
- **Depends on:** None
- **Owner decision needed:** Approve storing the read amount, receiver digits and status with the claim (retention: same as the claim).

## AUD-02

**Statement approval records the fee as the money received, whatever the statement showed**

Severity HIGH. Confidence CONFIRMED. Categories: FINANCIAL_POLICY, PAYMENT_RECONCILIATION.

- **Component:** Worker: manual review
- **Source file:** apps/worker/src/payments/index.ts
- **Function:** approveFromStatement()
- **Lines at 9bc8c6e:** 157-173 (line 166 binds claim.amount_minor)
- **Observed:** /approve_statement creates an incoming_credits row whose amount is the claim amount, which is always the fee. The reviewer is not asked for the amount, date, receiving account or payer shown on the statement; the credit time is "now".
- **Expected:** The reviewer enters the statement amount and date; a different amount is refused or sent down an explicit exception path; the record shows what was actually seen.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (test "statement approval records the fee")
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** The command was written as an outage fallback and reuses the claim row as the source of the credit.
- **Effect on recognition:** None.
- **Effect on financial integrity:** Revenue records can state amounts that were never received; an underpayment approved from the statement leaves no trace. One command by one admin grants access with an 8-character free-text reason.
- **Effect on performance:** None.
- **Existing safeguards:** Admin-only; reason required; audit log; unique allocation.
- **Recommended correction:** Require amount (and optionally date and account digits) as command arguments; refuse when amount differs from the order price unless an approved exception policy exists; store them on the credit.
- **Effort:** 0.5 day
- **Regression test:** e2e: statement approval with a different amount is refused; with the right amount the credit stores the typed values.
- **Depends on:** Under/overpayment policy
- **Owner decision needed:** Under/overpayment policy; whether a second admin must confirm statement approvals.

## AUD-03

**Nothing proves the claimant made the payment: the reference and the payer digits are both printed on the receipt (SEC-07)**

Severity HIGH. Confidence CONFIRMED. Categories: PAYER_OWNERSHIP, FINANCIAL_POLICY.

- **Component:** Domain matching; Worker reconciliation
- **Source file:** packages/domain/src/index.ts; apps/worker/src/payments/index.ts
- **Function:** evaluateMatch(); tryMatchClaim()
- **Lines at 9bc8c6e:** index.ts 84-104 (line 100); payments/index.ts 92-136
- **Observed:** With automatic matching switched on, whoever first submits a reference with the matching last four payer digits is approved; the real payer who claims later goes to review as "credit_allocated". With it off (current setting) the same claim waits for a reviewer whose screen shows only that the digits match.
- **Expected:** Access is granted only with evidence the claimant controls the paying account, or after a reviewer applies an approved ownership check.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (tests "a copied receipt wins", "with auto-match off")
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** Payer binding is knowledge-based and the knowledge is on the document being copied.
- **Effect on recognition:** None. Better OCR makes copying easier, not harder.
- **Effect on financial integrity:** CRITICAL if automatic matching is ever enabled for genuine payments; today HIGH and mitigated because every claim is reviewed.
- **Effect on performance:** None.
- **Existing safeguards:** AUTO_MATCH_* off by default; runtime /automatch; duplicate open claims for one reference go to review; one credit can be allocated once.
- **Recommended correction:** Keep automatic matching off until an ownership rule is approved. Candidates to decide between: pay-first-then-claim with a bot-issued unique amount or note, claim window tied to the payer phone, or reviewer call-back. Show reviewers every other claim (open or rejected) that used the same reference.
- **Effort:** Decision first; 1 to 3 days after
- **Regression test:** e2e: two claimants, one credit: neither is approved automatically; reviewer view lists both.
- **Depends on:** Owner decision D-16
- **Owner decision needed:** Payer-ownership rule (required before automatic matching).

## AUD-04

**The server cannot check who sent an SMS: the sender allowlist exists only on the phone, and a device signature proves the phone, not the bank**

Severity HIGH. Confidence STRONGLY SUPPORTED. Categories: EVENT_AUTHENTICATION, SMS_PARSER, FINANCIAL_POLICY.

- **Component:** Android receiver; Worker device ingestion
- **Source file:** apps/android-receiver/parser/src/main/kotlin/et/masterclass/receiver/parser/SmsParser.kt; apps/worker/src/device/index.ts
- **Function:** SmsParser.parse(); ingest()
- **Lines at 9bc8c6e:** SmsParser.kt 56-86; device/index.ts 82-140
- **Observed:** A credit is recorded when a message from an allowlisted sender name matches a template on a paired phone. The event carries no sender and no message text, so the server accepts provider, amount, account digits and template id as the phone states them. Sender names on SMS can be forged by third parties.
- **Expected:** A recorded SMS credit is treated as a strong hint, never as proof; approval of genuine payments rests on the merchant statement or a provider channel.
- **Reproduce:** Source reading; server-side rejection of bad signatures, replays, stale and revoked devices is covered by tests/e2e/device-reconciliation.test.ts (run in npm run verify). Forged-SMS delivery was not attempted (not authorized).
- **Evidence:** docs/audits/MC-AUDIT-001/07_SMS_AND_DEVICE_INGESTION.md
- **Root cause:** Inherent to SMS; the design correctly keeps message text on the phone, which also means the server has nothing to validate.
- **Effect on recognition:** None.
- **Effect on financial integrity:** A forged "credit" SMS to the merchant phone plus a matching claim would look like a verified pair to the software. Today a reviewer still has to approve.
- **Effect on performance:** None.
- **Existing safeguards:** Production template list is empty; strict full-message templates; signed, replay-protected requests; auto-match off; /approve help text tells the reviewer to verify.
- **Recommended correction:** Record on the phone and send: the SMS service-centre timestamp and whether the sender was numeric or alphanumeric; document that /approve requires a statement check; keep automatic matching off for SMS-only evidence; ask the providers about a merchant API or statement export.
- **Effort:** 1 day (app + contract), plus runbook
- **Regression test:** Kotlin unit test for the added fields; e2e that a credit lacking them stays in review.
- **Depends on:** Genuine SMS samples
- **Owner decision needed:** Whether SMS evidence alone may ever approve a payment.

## AUD-05

**Every screenshot whose reference is not found is read five times**

Severity HIGH. Confidence CONFIRMED. Categories: OCR_CONFIGURATION, RESOURCE_LIMIT.

- **Component:** Receipt reader
- **Source file:** services/receipt-processor/reader.mjs
- **Function:** readImage(); found()
- **Lines at 9bc8c6e:** 101; 191-203
- **Observed:** When the first pass does not yield both a reference and an amount, the reader runs a second full pass (rows), then three more on rotated copies. On the 12 new screenshots all five passes ran every time, the four extra passes took 74% of the time (median 7.1 s of 8.6 s) and changed the result in 0 of 12. Upright pages scored 80 or more OCR confidence; wrong rotations 47 or less.
- **Expected:** Extra passes run only when they can help: rotation only when the first pass looks unreadable, the row pass only when the layout needs it.
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/stage-profile.mjs --dir <fixtures> --out <restricted.json>
- **Evidence:** docs/evidence/mc-audit-001/v3-case-analysis.md; docs/audits/MC-AUDIT-001/metrics.json
- **Root cause:** The retry condition is "fields incomplete", which is also true for any receipt whose reference format the parser does not accept, not only for rotated or two-column images.
- **Effect on recognition:** None lost; none gained.
- **Effect on financial integrity:** None.
- **Effect on performance:** About 4x longer than needed on such receipts; a 250-receipt burst that would clear in 7 minutes takes 36.
- **Existing safeguards:** Job timeout 60 s; child process isolation.
- **Recommended correction:** Gate rotations on first-pass OCR confidence (measured gap 80 vs 47); replace the second OCR pass by rebuilding rows from the word boxes the first pass already returns (same 15/19 on the older suite, zero extra OCR time).
- **Effort:** 1 day including regression runs
- **Regression test:** Acceptance suite must stay at 0 incorrect unflagged with no EXACT case lost; a timing assertion on pass count per fixture.
- **Depends on:** None
- **Owner decision needed:** None

## AUD-17

**CBE credits arrive without a reference, and the reviewer linking them by hand is not shown the payer digits the SMS carried**

Severity HIGH. Confidence STRONGLY SUPPORTED. Categories: PAYMENT_RECONCILIATION, FINANCIAL_POLICY.

- **Component:** Worker: unresolved credits
- **Source file:** apps/worker/src/payments/index.ts; apps/worker/src/admin/index.ts
- **Function:** unresolvedCandidates(); linkCredit(); commands.claim
- **Lines at 9bc8c6e:** payments/index.ts 180-204; admin/index.ts 150-173
- **Observed:** The development CBE template has no transaction reference, only a receipt-link token, so each such credit must be linked to a claim by hand. Candidates are listed by provider and exact amount, newest first, at most ten. In this campaign every payment is 3,000 or 3,300 ETB, so amount does not distinguish them; the payer account digits stored with the credit are not shown and not compared with the claim.
- **Expected:** Candidates are ranked by payer-digit match and time proximity and show the payer digits; the list is not capped silently.
- **Reproduce:** Source reading; tests/e2e/unresolved-credit.test.ts covers the link mechanics (run in npm run verify).
- **Evidence:** docs/audits/MC-AUDIT-001/08_FINANCIAL_RECONCILIATION_AND_SECURITY.md
- **Root cause:** MC-PAY-001 was mitigated for correctness, not for volume.
- **Effect on recognition:** None.
- **Effect on financial integrity:** At campaign volume a reviewer picks among look-alike credits; a wrong link gives one customer another customer's payment.
- **Effect on performance:** Reviewer workload grows with every CBE payment.
- **Existing safeguards:** One-time link; statement check required by wording; unique allocation.
- **Recommended correction:** Show payer digits and time difference; rank by them; warn when more than one candidate matches; export for statement comparison.
- **Effort:** 1 day
- **Regression test:** e2e: two same-amount unresolved credits, the one with matching payer digits is listed first and marked.
- **Depends on:** Genuine CBE SMS evidence
- **Owner decision needed:** Whether CBE payments are accepted before a reference-resolution method exists.

## AUD-22

**Recognition of genuine CBE and telebirr receipts has never been measured**

Severity HIGH. Confidence NOT TESTED. Categories: PROVIDER_CLASSIFICATION, TEST_FIXTURE_LIMITATION, UNKNOWN.

- **Component:** Whole receipt path
- **Source file:** packages/domain/src/index.ts; apps/android-receiver/app/src/production/kotlin/et/masterclass/receiver/Templates.kt
- **Function:** provider rules; FT_REF; ACTIVE_TEMPLATES
- **Lines at 9bc8c6e:** index.ts 157-158, 272-276; Templates.kt 1-6
- **Observed:** private-evidence/ is empty. Provider detection, the CBE "FT + 10" reference rule, amount labels and status words are provisional guesses; the production SMS template list is empty.
- **Expected:** Rules written from authorized genuine samples, with a measured accuracy.
- **Reproduce:** ls private-evidence/payment-samples (empty)
- **Evidence:** docs/audits/MC-AUDIT-001/16_AUDIT_VERIFICATION_AND_LIMITATIONS.md
- **Root cause:** No authorized samples have been supplied.
- **Effect on recognition:** Unknown.
- **Effect on financial integrity:** Unknown.
- **Effect on performance:** Unknown (real phone screenshots are larger than the fixtures).
- **Existing safeguards:** Everything unvalidated is disabled.
- **Recommended correction:** Collect matched pairs (customer receipt plus merchant SMS and statement line) for each provider and layout; run the diagnostics in this folder on them locally.
- **Effort:** Owner task; 1 to 2 days of engineering per provider after samples
- **Regression test:** Genuine-sample accuracy report.
- **Depends on:** Owner-supplied evidence
- **Owner decision needed:** Authorize and supply samples.

## AUD-06

**The working image is re-encoded to PNG before every OCR pass**

Severity MEDIUM. Confidence CONFIRMED. Categories: IMAGE_PREPROCESSING, RESOURCE_LIMIT.

- **Component:** Receipt reader
- **Source file:** services/receipt-processor/reader.mjs
- **Function:** ocr()
- **Lines at 9bc8c6e:** 130-142 (line 136)
- **Observed:** canvas.toBuffer("image/png") runs once per pass, on the same canvas for the page and row passes. On photo-like screenshots it costs 0.45 to 0.72 s per pass (median 538 ms, about a third of a pass); on flat synthetic screens about 50 ms.
- **Expected:** Encode once per canvas and reuse the buffer; consider a cheaper lossless hand-off.
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/encode-cost.mjs <image>
- **Evidence:** docs/evidence/mc-audit-001/v3-case-analysis.json (encodeMs per pass)
- **Root cause:** Convenience: tesseract.js takes an encoded image.
- **Effect on recognition:** None.
- **Effect on financial integrity:** None.
- **Effect on performance:** Up to 2.5 s per five-pass screenshot.
- **Existing safeguards:** None needed.
- **Recommended correction:** Cache the encoded buffer per canvas. A JPEG hand-off was 10x faster to encode but changed the recognised text on 2 of 4 images, so it is not recommended without an accuracy run.
- **Effort:** 0.25 day
- **Regression test:** Reader integration tests unchanged; timing check.
- **Depends on:** AUD-05 (fewer passes shrink the gain)
- **Owner decision needed:** None

## AUD-07

**Amounts written in a sentence are dropped when the text also mentions a fee, VAT or levy**

Severity MEDIUM. Confidence CONFIRMED. Categories: AMOUNT_PARSER.

- **Component:** Domain parser
- **Source file:** packages/domain/src/index.ts
- **Function:** principalAmount(); PRINCIPAL; NOT_PRINCIPAL
- **Lines at 9bc8c6e:** 150-151; 198-221 (line 218)
- **Observed:** An amount counts only after a principal label (amount, principal, you have paid/sent/transferred). "payment of ETB 3,300.00" has no such label, so it is an unlabeled amount, and unlabeled amounts are discarded whenever any fee word appears anywhere in the text. All six missing screenshot amounts are this case; OCR read every one of them correctly.
- **Expected:** A sentence that states one principal amount next to the currency is read even when fees are listed after it.
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/parser-probe.mjs; ocr-experiments.mjs (tolerant parser: 12/12 from the same OCR text)
- **Evidence:** docs/evidence/mc-audit-001/parser-probe.txt; docs/evidence/mc-audit-001/ocr-experiments-summary.json
- **Root cause:** The rule protects label/value screens where OCR separates a fee label from its value; it was not designed for message-style receipts.
- **Effect on recognition:** 6 of 12 new screenshots lose the amount (safe fallback, never a wrong amount).
- **Effect on financial integrity:** None directly.
- **Effect on performance:** None.
- **Existing safeguards:** Wrong amounts: 0 in both suites.
- **Recommended correction:** Add sentence patterns (verb or "payment of" followed by currency and figure in the same sentence) evaluated before the fee-word switch; keep "disagreeing candidates give none".
- **Effort:** 0.5 to 1 day
- **Regression test:** Unit tests with sentence forms with and without fee clauses; both suites re-run; wrong-amount count must stay 0.
- **Depends on:** Genuine samples to confirm real wording
- **Owner decision needed:** None

## AUD-08

**A reference stated as "... number is X" or "... reference is X" is never read**

Severity MEDIUM. Confidence CONFIRMED. Categories: REFERENCE_PARSER.

- **Component:** Domain parser
- **Source file:** packages/domain/src/index.ts
- **Function:** labeledReference(); REF_LABEL
- **Lines at 9bc8c6e:** 159-160; 223-233
- **Observed:** The value must follow the label directly or sit alone on the next line. With the word "is" in between, nothing is returned, for any provider and any reference format (probe: plain alphanumeric reference, not extracted).
- **Expected:** Sentence forms are supported for the providers that use them.
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/parser-probe.mjs
- **Evidence:** docs/evidence/mc-audit-001/parser-probe.txt
- **Root cause:** The pattern was written for label/value rows.
- **Effect on recognition:** Reference missing on every message-style receipt; this forces manual entry.
- **Effect on financial integrity:** None (manual entry is exact-match).
- **Effect on performance:** Triggers the five-pass path (AUD-05).
- **Existing safeguards:** CBE "FT" references are still found anywhere in the text by their own pattern.
- **Recommended correction:** Allow an optional "is" / ":" connector; decide per provider from genuine samples.
- **Effort:** 0.25 day
- **Regression test:** Unit tests for both forms.
- **Depends on:** Genuine samples
- **Owner decision needed:** None

## AUD-10

**A receipt is "read" only if reference and amount are both found; anything less is reported as unreadable and thrown away**

Severity MEDIUM. Confidence CONFIRMED. Categories: CONFIDENCE_LOGIC, CONVERSATION_STATE.

- **Component:** Worker: receipt outcome and conversation
- **Source file:** apps/worker/src/receipts/index.ts; apps/worker/src/telegram/customer.ts
- **Function:** outcomeOf(); applyOutcome(); flowText()
- **Lines at 9bc8c6e:** receipts/index.ts 128-133; customer.ts 493-512, 428-439
- **Observed:** A result with amount, status and payer digits but no reference produces "we could not read this receipt"; the flow clears every field; manual entry then asks for the reference and the payer digits again and never uses the amount. This is why all 19 new fixtures needed manual entry although 13 amounts and 15 statuses were read.
- **Expected:** Show what was read, ask only for what is missing, and keep the read values with the claim.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (test "partial extraction")
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** The confirm screen was built for complete results only.
- **Effect on recognition:** Usable partial extraction is wasted.
- **Effect on financial integrity:** Feeds AUD-01: the read amount never reaches the claim.
- **Effect on performance:** More customer steps; more resubmissions.
- **Existing safeguards:** Safe: nothing is guessed.
- **Recommended correction:** Pre-fill a correction screen with the fields found and prompts for the missing ones; conflicting values stay blocked.
- **Effort:** 1.5 days plus EN/AM wording approval
- **Regression test:** e2e: amount-only result leads to "enter the reference" with the amount shown; conflict still goes to manual.
- **Depends on:** AUD-01
- **Owner decision needed:** New customer wording (EN/AM).

## AUD-11

**The amount check at Confirm is self-certified: the customer can edit the amount to the fee and proceed**

Severity MEDIUM. Confidence CONFIRMED. Categories: CONVERSATION_STATE, FINANCIAL_POLICY.

- **Component:** Worker: bot conversation
- **Source file:** apps/worker/src/telegram/customer.ts
- **Function:** confirm(); flowText() claim_edit_amount
- **Lines at 9bc8c6e:** 383-399; 440-444
- **Observed:** A 2,900 ETB receipt on a 3,000 ETB order is stopped at Confirm, but "Edit Details", typing 3000 and Confirm creates a normal claim. Nothing records that the amount was edited or what the receipt said.
- **Expected:** An edited value is recorded as customer-declared next to the value read, and the reviewer sees both.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (test "underpayment receipt")
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** Editing exists to correct OCR mistakes; there is no record of the correction.
- **Effect on recognition:** None.
- **Effect on financial integrity:** Low on its own (the merchant credit must still equal the fee) but it removes the one place an underpayment is visible.
- **Effect on performance:** None.
- **Existing safeguards:** Allocation guard.
- **Recommended correction:** Covered by AUD-01 (store read and declared values and flag "edited").
- **Effort:** Included in AUD-01
- **Regression test:** e2e as AUD-01.
- **Depends on:** AUD-01
- **Owner decision needed:** Under/overpayment policy

## AUD-14

**Rotated photos never get the row-by-row reading, so two-column rotated receipts stay unread**

Severity MEDIUM. Confidence CONFIRMED. Categories: LAYOUT_RECOGNITION, OCR_CONFIGURATION.

- **Component:** Receipt reader
- **Source file:** services/receipt-processor/reader.mjs
- **Function:** readImage() rotation loop
- **Lines at 9bc8c6e:** 193-203
- **Observed:** Tesseract page mode already reads a 90-degree image upright (confidence 94 on R12-rot) but in column order; the row pass returns nothing on a rotated image; the three rotation retries use page mode only. R12-rot therefore stays a fallback.
- **Expected:** Find the orientation once (first-pass confidence or orientation detection), rotate, then apply the same reading used for upright images.
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/stage-profile.mjs --dir <fixtures> --out <restricted.json>
- **Evidence:** docs/evidence/mc-audit-001/r32-case-analysis.md (R12-rot)
- **Root cause:** The rotation loop was written before the row pass existed.
- **Effect on recognition:** Rotated two-column receipts fall back to manual entry.
- **Effect on financial integrity:** None.
- **Effect on performance:** Three wasted passes.
- **Existing safeguards:** Safe fallback.
- **Recommended correction:** Choose orientation by confidence, then run the single row-preserving reading on that orientation.
- **Effort:** 0.5 day (with AUD-05)
- **Regression test:** R12-rot becomes EXACT or stays a flagged fallback; no other case changes.
- **Depends on:** AUD-05
- **Owner decision needed:** None

## AUD-16

**Two of eleven printed references were misread by one character at the production image size, and read correctly at smaller sizes**

Severity MEDIUM. Confidence STRONGLY SUPPORTED. Categories: OCR_MODEL_LIMITATION, IMAGE_PREPROCESSING.

- **Component:** Receipt reader
- **Source file:** services/receipt-processor/reader.mjs; services/receipt-processor/limits.mjs
- **Function:** readImage() scaling
- **Lines at 9bc8c6e:** reader.mjs 182-185; limits.mjs 7-8
- **Observed:** At the production working size "C0" was read as "CO0" in 2 of 11 references. At 0.75x, at 0.5x and after binarisation all 11 were correct, and a pass took half the time at 0.5x. Images are scaled by pixel size only, never by text height.
- **Expected:** Text is brought to the height the OCR model reads best before recognition.
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/ocr-experiments.mjs
- **Evidence:** docs/evidence/mc-audit-001/ocr-experiments-summary.json
- **Root cause:** Large on-screen fonts (about 40 px capitals) are above the size the model was trained around; a hypothesis consistent with the measurements, on a small sample.
- **Effect on recognition:** Reference character errors on large-font screenshots.
- **Effect on financial integrity:** A misread reference never matches a credit; with an O in it, it is flagged for the customer.
- **Effect on performance:** Smaller working size would also be faster.
- **Existing safeguards:** checkReference() flags references containing O, I or L.
- **Recommended correction:** Normalise to a target text height estimated from the first pass word boxes; validate on genuine samples before changing limits.
- **Effort:** 1 day plus sample validation
- **Regression test:** Reference exact-match count on both suites and on genuine samples.
- **Depends on:** Genuine samples
- **Owner decision needed:** None

## AUD-18

**A reviewer can approve a credit that was flagged as paid to an unknown account or read by an unlisted template**

Severity MEDIUM. Confidence CONFIRMED. Categories: PAYMENT_RECONCILIATION, FINANCIAL_POLICY.

- **Component:** Worker: manual review
- **Source file:** apps/worker/src/payments/index.ts; apps/worker/migrations/0001_init.sql
- **Function:** approveWithCredit(); trigger allocations_guard
- **Lines at 9bc8c6e:** payments/index.ts 140-154; 0001_init.sql 152-164
- **Observed:** The claim is marked "wrong_or_unknown_account,unverified_template" for review, and /approve with any 8-character reason allocates it. The database guard checks provider, reference, amount, currency and that the credit is unused, not the receiving account.
- **Expected:** Approving against a flagged credit needs an explicit override that is recorded as such.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (test "a credit to an account that is not the merchant's")
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** Manual approval was designed as the escape hatch for every soft reason.
- **Effect on recognition:** None.
- **Effect on financial integrity:** Depends on reviewer care; a payment to someone else's account can grant access.
- **Effect on performance:** None.
- **Existing safeguards:** Review reasons are shown in /pending and /claim; audit log.
- **Recommended correction:** Require a distinct command or keyword for wrong-account approvals; show the configured receiving accounts next to the credit's.
- **Effort:** 0.5 day
- **Regression test:** e2e: plain /approve is refused for a wrong-account credit; the override path is audited.
- **Depends on:** None
- **Owner decision needed:** Whether wrong-account credits may ever be approved.

## AUD-19

**Queue limits were set before screenshot latency was known: one slow burst sends most customers to manual entry**

Severity MEDIUM. Confidence STRONGLY SUPPORTED. Categories: QUEUE_MANAGEMENT, RESOURCE_LIMIT.

- **Component:** Worker queue; processor
- **Source file:** apps/worker/src/receipts/index.ts; services/receipt-processor/limits.mjs
- **Function:** sweepReceiptJobs(); LIMITS
- **Lines at 9bc8c6e:** receipts/index.ts 15-20, 136-160; limits.mjs 3-12
- **Observed:** One reader, one job at a time; a waiting job is dropped after 10 minutes. At the measured 8.6 s per screenshot that is about 70 screenshots per 10 minutes on this laptop; anything beyond that in a burst times out. The job timeout is 60 s; the VPS is expected to be slower by an unmeasured factor.
- **Expected:** Limits are derived from measured VPS latency and an approved waiting policy.
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/capacity.mjs; arithmetic in 09_PERFORMANCE_AND_CAPACITY.md
- **Evidence:** docs/evidence/mc-audit-001/capacity-summary.json
- **Root cause:** MC-REC-004 limits were sized with a simulated 2.5 s job.
- **Effect on recognition:** None.
- **Effect on financial integrity:** None.
- **Effect on performance:** Customer-facing delays and manual entry during promotions.
- **Existing safeguards:** Timed-out customers are told and offered manual entry.
- **Recommended correction:** Fix AUD-05 first (about 4x), then benchmark on the VPS, then decide slots (1 or 2) and the waiting limit.
- **Effort:** 0.5 day benchmark; policy decision
- **Regression test:** Queue test with the measured service time.
- **Depends on:** AUD-05; VPS purchase
- **Owner decision needed:** Waiting limit; one or two OCR slots.

## AUD-20

**The 19/19 financial-outcome result is produced by test-harness logic, not by the application**

Severity MEDIUM. Confidence CONFIRMED. Categories: TEST_METHODOLOGY, TEST_FIXTURE_LIMITATION.

- **Component:** Test infrastructure
- **Source file:** tests/qa/policy.ts; tests/qa/harness.ts
- **Function:** review(); adaptEvent(); runScenario()
- **Lines at 9bc8c6e:** policy.ts whole file; harness.ts customer and reviewer steps
- **Observed:** The simulated reviewer decides accept, reject or pending from the mock ledger and the event list; the simulated customer types the true reference from the manifest; untrusted events are dropped by the adapter before the server sees them; references are stripped of hyphens outside production code; the provider is chosen by the harness. The application contributes claim creation, credit ingestion, the allocation guard and the admin commands.
- **Expected:** Each layer is scored on its own, with expected values used only for scoring.
- **Reproduce:** Source reading of tests/qa; docs/reports/MC-INTEGRATION-006C.md states the same caveat.
- **Evidence:** docs/audits/MC-AUDIT-001/10_TEST_INFRASTRUCTURE_AND_INDEPENDENCE.md
- **Root cause:** The application has no automatic decision policy to test (auto-match is off), so the harness had to supply one.
- **Effect on recognition:** OCR weakness is hidden behind manual entry in the scenario pass rate.
- **Effect on financial integrity:** The pass rate says nothing about how a human reviewer or a future automatic policy would decide.
- **Effect on performance:** None.
- **Existing safeguards:** The limitation is documented; extraction is reported separately.
- **Recommended correction:** Adopt the layered scoring in document 10; keep a held-out fixture set the developers do not see.
- **Effort:** 2 days for the scoring harness
- **Regression test:** N/A (methodology).
- **Depends on:** Owner-held fixtures
- **Owner decision needed:** Who holds the held-out set.

## AUD-21

**The older fixture generator and the parser share one vocabulary**

Severity MEDIUM. Confidence CONFIRMED. Categories: TEST_FIXTURE_LIMITATION.

- **Component:** Test infrastructure
- **Source file:** services/receipt-processor/fixtures.mjs; services/receipt-processor/acceptance.mjs
- **Function:** profileImage(); CASES
- **Lines at 9bc8c6e:** fixtures.mjs whole file; acceptance.mjs 24-77
- **Observed:** The 32 fixtures are drawn by code written alongside the parser, with the labels the parser already knows, clean fonts, flat backgrounds and two layouts. The independently made dataset exposed three parser gaps (AUD-07, 08, 09) and one label gap fixed in 006C within its first run.
- **Expected:** Acceptance fixtures come from a source that does not know the parser rules.
- **Reproduce:** Compare the two suites: 14 of 22 readable older cases exact; 0 of 19 complete on the new set.
- **Evidence:** docs/evidence/mc-audit-001/r32-case-analysis.md; docs/evidence/mc-audit-001/v3-case-analysis.md
- **Root cause:** Fixtures were generated to regression-test known behaviour.
- **Effect on recognition:** Overstates readiness for unseen layouts.
- **Effect on financial integrity:** None.
- **Effect on performance:** None.
- **Existing safeguards:** Reports label the suite synthetic.
- **Recommended correction:** Keep the suite as a regression net; measure accuracy on independent and genuine sets only.
- **Effort:** N/A
- **Regression test:** N/A
- **Depends on:** Genuine samples
- **Owner decision needed:** None

## AUD-09

**A status word is lost when it wraps to the next line together with other words**

Severity LOW. Confidence CONFIRMED. Categories: STATUS_PARSER.

- **Component:** Domain parser
- **Source file:** packages/domain/src/index.ts
- **Function:** receiptStatus()
- **Lines at 9bc8c6e:** 256-263
- **Observed:** "... and the status is" at a line end followed by "COMPLETED. A service fee of ..." yields no status: the text after "status" on the same line is "is", and the next line is not a status word on its own. 4 of 12 new screenshots.
- **Expected:** The status word is found within a short distance after "status".
- **Reproduce:** ocr-experiments.mjs (tolerant parser: 12/12)
- **Evidence:** docs/evidence/mc-audit-001/v3-case-analysis.md
- **Root cause:** Line-based matching on wrapped sentences.
- **Effect on recognition:** Status missing on 4 of 12 (never wrong).
- **Effect on financial integrity:** None today; matters once status is used to warn the customer (AUD-12).
- **Effect on performance:** None.
- **Existing safeguards:** None needed.
- **Recommended correction:** Search a bounded window after "status" across the line break.
- **Effort:** 0.25 day
- **Regression test:** Unit test with a wrapped sentence.
- **Depends on:** None
- **Owner decision needed:** None

## AUD-12

**A receipt read as failed, pending or reversed is confirmed like a successful one (MC-REC-008)**

Severity LOW. Confidence CONFIRMED. Categories: CONVERSATION_STATE.

- **Component:** Worker: bot conversation
- **Source file:** apps/worker/src/telegram/customer.ts
- **Function:** confirmView(); confirm()
- **Lines at 9bc8c6e:** 303-315; 383-399
- **Observed:** The status appears as one line among the details with the same Confirm button; the claim is created as an ordinary pending claim with no review reason.
- **Expected:** The customer is told plainly that the receipt shows an unsuccessful payment and offered another receipt or support; if they continue, the claim carries the status for the reviewer.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (3 tests, one per status)
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** Status is treated as display-only.
- **Effect on recognition:** None.
- **Effect on financial integrity:** No grant without a merchant credit; reviewer time wasted.
- **Effect on performance:** None.
- **Existing safeguards:** Independent credit required.
- **Recommended correction:** Branch in confirmView on non-success statuses; store status on the claim (AUD-01).
- **Effort:** 0.5 day plus wording approval
- **Regression test:** e2e per status.
- **Depends on:** AUD-01; AUD-09
- **Owner decision needed:** New customer wording (EN/AM).

## AUD-13

**A receipt sent outside the payment step gets a generic or circular reply (MC-QA-003)**

Severity LOW. Confidence CONFIRMED. Categories: CONVERSATION_STATE.

- **Component:** Worker: bot conversation
- **Source file:** apps/worker/src/telegram/customer.ts
- **Function:** attachment()
- **Lines at 9bc8c6e:** 465-473
- **Observed:** A paid customer who sends a receipt is told "Sorry, I did not understand that". A customer whose claim is under review is told to tap Submit Receipt, which then answers that a claim is already open.
- **Expected:** A reply that states the current payment status.
- **Reproduce:** npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts (2 tests)
- **Evidence:** docs/evidence/mc-audit-001/claim-integrity-run.txt
- **Root cause:** attachment() only knows "in a flow" or "not in a flow".
- **Effect on recognition:** None.
- **Effect on financial integrity:** None (no second claim or grant).
- **Effect on performance:** None.
- **Existing safeguards:** None needed.
- **Recommended correction:** Route to the status view when an enrollment exists.
- **Effort:** 0.25 day
- **Regression test:** e2e for paid, under review, rejected.
- **Depends on:** None
- **Owner decision needed:** None (existing wording can be reused)

## AUD-15

**No field-level confidence: results are chosen by counting fields, and OCR confidence is never used**

Severity LOW. Confidence CONFIRMED. Categories: CONFIDENCE_LOGIC, FIELD_MERGING.

- **Component:** Receipt reader; result contract
- **Source file:** services/receipt-processor/reader.mjs; apps/worker/src/receipts/index.ts
- **Function:** better(); rotation loop; receiptResult
- **Lines at 9bc8c6e:** reader.mjs 109, 202; receipts/index.ts 97-117
- **Observed:** The better of two readings is the one with more keys. The only uncertainty signal is a single "uncertain" flag on the reference and a "conflict" flag. Tesseract returns a confidence per word; it is discarded.
- **Expected:** Each field carries how it was obtained (QR, text layer, OCR) and, for OCR, the word confidence; low confidence asks the customer to check that field.
- **Reproduce:** Source reading; confidence values are in the restricted trace.
- **Evidence:** docs/evidence/mc-audit-001/v3-case-analysis.json (confidence per pass)
- **Root cause:** Not designed in.
- **Effect on recognition:** Cannot target customer checks at weak fields.
- **Effect on financial integrity:** None today.
- **Effect on performance:** None.
- **Existing safeguards:** Customer confirms every field; exact matching.
- **Recommended correction:** Add per-field source and confidence to the result (additive, optional fields).
- **Effort:** 1 day
- **Regression test:** Contract test; conversation shows a check prompt for low-confidence fields.
- **Depends on:** AUD-10
- **Owner decision needed:** None

## AUD-24

**A forged reversal SMS can make a genuine unallocated credit unusable (SEC-08, corrected description)**

Severity LOW. Confidence STRONGLY SUPPORTED. Categories: EVENT_AUTHENTICATION, FINANCIAL_POLICY.

- **Component:** Worker: reversals
- **Source file:** apps/worker/src/payments/index.ts
- **Function:** reverseCredit()
- **Lines at 9bc8c6e:** 251-275
- **Observed:** A reversal for a known reference marks the credit "reversed". Access already granted is not changed (admins are alerted). An unallocated credit, once reversed, can no longer be approved with /approve; the reviewer must use the statement path.
- **Expected:** Reversals from SMS are held for review before they change a credit.
- **Reproduce:** Source reading; tests/e2e/device-reconciliation.test.ts "reversal of an allocated credit alerts admins".
- **Evidence:** docs/audits/MC-AUDIT-001/08_FINANCIAL_RECONCILIATION_AND_SECURITY.md
- **Root cause:** Reversal trusted like a credit.
- **Effect on recognition:** None.
- **Effect on financial integrity:** Nuisance and delay; no unauthorized access.
- **Effect on performance:** None.
- **Existing safeguards:** Alert to admins; no automatic revocation.
- **Recommended correction:** Record reversals as pending and let a reviewer apply them.
- **Effort:** 0.5 day
- **Regression test:** e2e: reversal leaves the credit available until confirmed.
- **Depends on:** None
- **Owner decision needed:** Reversal policy.

## AUD-25

**Refund and access revocation do not remove a member who already joined (MC-ACCESS-001)**

Severity LOW. Confidence CONFIRMED. Categories: FINANCIAL_POLICY.

- **Component:** Worker: access
- **Source file:** apps/worker/src/payments/index.ts; apps/worker/src/admin/index.ts
- **Function:** recordRefund(); commands.revoke_access
- **Lines at 9bc8c6e:** payments/index.ts 223-241; admin/index.ts 106-120
- **Observed:** Pending join requests are declined and open links revoked; an admitted member stays until the chat owner removes them by hand. The reply text says so.
- **Expected:** Owner policy decision.
- **Reproduce:** Source reading; tests/e2e/enrollment-access.test.ts.
- **Evidence:** docs/registers/ISSUES.md (MC-ACCESS-001)
- **Root cause:** Deferred policy (Q40).
- **Effect on recognition:** None.
- **Effect on financial integrity:** A refunded customer keeps access until removed manually.
- **Effect on performance:** None.
- **Existing safeguards:** Admin is told in the command reply.
- **Recommended correction:** Implement after the policy decision (ban then unban removes a member).
- **Effort:** 0.5 day
- **Regression test:** e2e with the mock transport.
- **Depends on:** Policy
- **Owner decision needed:** Removal policy.

## AUD-23

**Only English text is recognised**

Severity INFORMATIONAL. Confidence NOT TESTED. Categories: OCR_MODEL_LIMITATION.

- **Component:** Receipt reader
- **Source file:** services/receipt-processor/reader.mjs
- **Function:** createReader()
- **Lines at 9bc8c6e:** 20, 119
- **Observed:** One English model is loaded. Amharic labels or values on a receipt are not read; status words and labels in the parser are English. The bot conversation being bilingual does not change this.
- **Expected:** Stated limitation, or an Amharic model if genuine receipts need it.
- **Reproduce:** Source reading; no Amharic-script receipt was available to test.
- **Evidence:** docs/audits/MC-AUDIT-001/03_OCR_AND_IMAGE_PREPROCESSING.md
- **Root cause:** Scope decision in 005B.
- **Effect on recognition:** Unknown on mixed-script receipts.
- **Effect on financial integrity:** None.
- **Effect on performance:** A second model adds memory and time.
- **Existing safeguards:** Manual entry.
- **Recommended correction:** Decide after genuine samples show whether the needed fields are ever in Amharic script.
- **Effort:** N/A
- **Regression test:** N/A
- **Depends on:** Genuine samples
- **Owner decision needed:** None

## AUD-26

**Telegram photo compression did not reduce recognition on the available fixtures**

Severity INFORMATIONAL. Confidence CONFIRMED. Categories: TELEGRAM_COMPRESSION, INPUT_QUALITY.

- **Component:** Attachment handling
- **Source file:** apps/worker/src/receipts/index.ts; services/receipt-processor/reader.mjs
- **Function:** attachmentOf(); readImage()
- **Lines at 9bc8c6e:** receipts/index.ts 42-55; reader.mjs 174-207
- **Observed:** Each screenshot was re-encoded as Telegram delivers photos (longest side 1280 px, JPEG) and at 800 px. Fields extracted were identical to the original file on both suites (new set: 6 amounts, 8 statuses either way; older set: 15 of 19 complete either way).
- **Expected:** N/A
- **Reproduce:** node docs/audits/MC-AUDIT-001/diagnostics/ocr-experiments.mjs (variants D_*)
- **Evidence:** docs/evidence/mc-audit-001/ocr-experiments-summary.json
- **Root cause:** N/A
- **Effect on recognition:** No measurable loss on clean synthetic screens.
- **Effect on financial integrity:** None.
- **Effect on performance:** Compressed photos were faster.
- **Existing safeguards:** Small photos are upscaled to 1200 px.
- **Recommended correction:** Do not ask customers to send files instead of photos on this evidence; re-test with genuine photographed receipts.
- **Effort:** N/A
- **Regression test:** N/A
- **Depends on:** Genuine samples
- **Owner decision needed:** None

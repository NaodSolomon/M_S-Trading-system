# MC-040: CBE V2 receipt compatibility

Branch `fix/mc-cbe-v2-receipt-compatibility-040`. **Release commit: `d2568400d2e2`**, built on `5cea75956d73`. Not deployed, not pushed.
Deployment, live test, acceptance and rollback: [runbook](../runbooks/cbe-v2-receipt-compatibility-040.md). Evidence: [folder](../evidence/mc-cbe-v2-receipt-compatibility-040/).

**Status: ready for an authorized VPS test. Automatic CBE verification is not restored until that test and one real payment pass.**

## 1. Root cause

CBE's receipt page now loads its data from another address, in another structure. The processor knew only the old ones.

| | Before | Now (observed by the founder) |
|---|---|---|
| Page | `mbreciept.cbe.com.et/<token>` | the same, token starts with `v2-` |
| Data address | `mb.cbe.com.et/api/v1/transactions/public/transaction-detail/<token>` | `mbreciept.cbe.com.et/api/receipt/<token>` |
| Reference | `id` | `payment.referenceNo` |
| Amount received | `amountCredited` + `creditCurrency` | `payment.amount`, for example `3150.00 ETB` |
| Total debited | `amountDebited` | `payment.totalDebited` |
| Receiving / paying account | `creditAccountNo` / `debitAccountNo` | `payment.receiverAccount` / `payment.payerAccount` |
| Time | `dateTimes`, with time zone | `payment.dateTime`, `Dec 24, 2026, 7:45 PM`, no zone and no seconds |
| Status | `status` | `payment.status` |
| Another FT number that is not the reference | none | `company.vatReceiptNo` |

In the code of `5cea75956d73`:

1. `cbe-browser.mjs` compared every answer with the one old address (`detailUrl`, `expectedPath`). The page's V2 answer arrived and was ignored.
2. `cbe-receipt.mjs`, `enrichReceipt`: only JSON with `id` or `amountCredited` counted. V2 JSON would have been "unreadable".

**Reproduced before the fix.** The old diagnostic on a fictional V2 page gave the same result as the VPS: page 200, no expected request, `transaction_response_timeout` after 30 s ([before](../evidence/mc-cbe-v2-receipt-compatibility-040/02-baseline-probe.json), [after](../evidence/mc-cbe-v2-receipt-compatibility-040/03-fixed-probe.json)). 17 of the first 24 new tests failed on the old code ([list](../evidence/mc-cbe-v2-receipt-compatibility-040/01-baseline-failing-tests.txt)).

The link recognition in the SMS was not a cause: it already accepted `v2-` links unchanged.

## 2. What changed

| File | Change |
|---|---|
| `services/receipt-processor/cbe-receipt.mjs` | `receiptEndpoints`: the exact addresses allowed for one link. V2 reading with a fixed field map |
| `services/receipt-processor/cbe-browser.mjs` | Accepts the page's own answer at either exact address for the same token |
| `scripts/cbe-browser-probe.mjs` | Reports link version, address asked, structure, missing fields, and where other JSON came from |
| `apps/worker/src/merchant/index.ts`, `payments/cbe-mode.ts` | Recovery (section 5) |
| the two `.d.mts` files, tests, fixture | Types, 52 new tests, a fictional V2 receipt |

**Which version is a link?** Earlier `v2-` links were answered at the old address, so the link alone does not tell. The page decides: the processor still sends no request of its own and never tries a second address. The structure must belong to the address it came from.

One existing test was extended, none weakened: the diagnostic's list of allowed output fields now includes its new fields.

## 3. Money rules

- The reference is read only from `payment.referenceNo`. The VAT number is never read, not even when the reference is missing.
- The amount is `payment.amount` in whole cents. Total and charges are recorded and decide nothing. A total below the amount, or in another currency, is a contradiction: nothing is credited.
- Status must be a success word. A missing one, or anything else, credits nothing.
- The time is read as Addis Ababa time on any server. An impossible or differently written time is not guessed: nothing is credited.
- No digit of an account is invented. The account, amount, payer and date must still agree with the merchant phone's own SMS. A customer's document, link or typed reference still proves nothing.
- The JSON is never sent to Mistral, OCR or a PDF reader.

The Worker's comparison, matching, allocation and Grant / Deny code is unchanged.

## 4. Security

Kept as they were: exact HTTPS host list, public addresses only, pinned DNS, redirect check, 256 KiB and 5 MiB limits, JSON type check, a clean browser context per receipt, deadlines, cleanup, and the immediate stop on 401, 403 or a challenge. New: GET only and the exact token, for both addresses. Other JSON of the same bank host is ignored. Logs gained only the word `api=v2` and the category `schema_not_recognized`.

Each of the 17 new safeguards was removed in turn; a test failed every time ([list](../evidence/mc-cbe-v2-receipt-compatibility-040/05-safeguards-removed-one-by-one.txt)).

## 5. Recovery

> Tightened afterwards by [MC-040-CLOSURE](MC-CBE-RECOVERY-CLOSURE-040.md). The Worker to deploy is `6d3fb6858397`; the processor stays `d2568400d2e2`.

| Unresolved receipt | What happens |
|---|---|
| Still waiting for a retry | Continues by itself once Automatic is on (existing) |
| Given up once as `unsupported` before MC-039 | Gets its remaining tries (existing) |
| Given up after 3 tries without an answer, or after 9 timeouts | **New: exactly one more try** |
| SMS used, rejected, reserved by a reviewer, or its text deleted after 7 days | Not touched: Grant / Deny |

The new try happens only after the owner chooses Automatic again, one receipt at a time, not within an hour of a final failure, and with an audit entry (`merchant_receipt_requeued`). The attempt counter is not reset; it is the limit. The Manual fallback is never left by itself. No approval, claim or settled payment is changed: a recovered receipt records the merchant credit, and the customer sends the same reference again without paying again.

**The live numbers are not known to me.** I did not read the live database. The [read-only queries](../evidence/mc-cbe-v2-receipt-compatibility-040/06-recovery-queries.sql) list the receipts and enrollments concerned; they were tested on a throwaway database with the real schema.

## 6. Tests

`npm run verify` on the release commit: **1,572 passed, 2 skipped (as before), 0 failed**, 103 test files; secrets, translations, lint, types and build passed. `5cea75956d73` had 1,520; the 52 more are the new tests ([output](../evidence/mc-cbe-v2-receipt-compatibility-040/07-full-verification.txt)). A deployment rehearsal with the staging settings passed; nothing was sent.

Browser tests use a real headless Chromium with a stand-in for the bank. Everything is fictional and local.

| Work order tests | Where |
|---|---|
| 1 to 12, 13 to 26, diagnostics | `tests/unit/cbe-v2-receipt-040.test.ts` |
| 27 to 36, 39, 40 | `tests/e2e/cbe-v2-receipt-040.test.ts` |
| 35, 36 in full, 37, 38 | the existing suites, unchanged |

## 7. Performance

[Measured](../evidence/mc-cbe-v2-receipt-compatibility-040/04-performance.json) on this PC with a stand-in site that answers in 65 ms. It says nothing about CBE or the VPS.

| | Old | V2 |
|---|---|---|
| Reading the JSON | 0.015 ms | 0.019 ms |
| Matching three page requests | 0.0004 ms | 0.0006 ms |
| One receipt, one at a time (median / 95 %) | 257 / 284 ms | 231 / 246 ms |
| One receipt, three at a time (median / 95 %) | 257 / 280 ms | 232 / 292 ms |
| Browser memory, one / three at a time | 128 / 132 MB | 129 / 132 MB |

No extra request, no new timeout, no changed setting. A V2 receipt ends as soon as it is answered instead of waiting 30 s.

## 8. What is still open

1. **The live site.** The structure comes from one receipt the founder saw in a normal browser. Whether CBE answers the VPS the same way is what the runbook's step 2 shows.
2. **The time zone.** The V2 time carries none. It is read as Addis Ababa time, as ordered. If the server printed UTC, payments would be refused, not wrongly approved. Runbook step 6 checks it.
3. **Other forms.** Another date or amount format, for example with seconds, credits nothing and goes to manual review.
4. **The container image** was not built here (Docker is not running on this PC). It has no new file or package.
5. A waiting receipt keeps its planned retry time, at most 24 hours ahead. Grant is available meanwhile.

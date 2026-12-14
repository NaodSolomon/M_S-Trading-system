# 6. Payment claim data integrity (MC-QA-002, MC-REC-008, MC-QA-003)

Every statement here was reproduced against the real Worker code with `diagnostics/claim-integrity.audit.ts` (12 tests, all passing; a passing test is a reproduced finding). Output: `docs/evidence/mc-audit-001/claim-integrity-run.txt`.

## Why the fee replaces the amount

Three places, in order:

1. **`submitClaim()` has no amount parameter.** `apps/worker/src/enrollment/service.ts` lines 42-62; line 55 binds `e.price_minor` into `payment_claims.amount_minor`. Its comment: "the customer never supplies an amount here". This predates receipts (WO-056).
2. **`submit()` passes only provider, reference and payer digits.** `apps/worker/src/telegram/customer.ts` lines 402-416. The flow row holding the read amount is deleted on the line before the claim is made (line 405).
3. **The table has one amount column and no link to the receipt.** `payment_claims` (migration 0001, lines 59-71): id, enrollment, provider, reference, amount, payer hint, status, review reason, three timestamps and an actor. Nothing for what was read, what was typed, the receiver, the receipt status or the job id.

The confirm step does compare the read amount with the fee (`confirm()`, lines 383-399), so the design intent was "refuse a mismatch, then the amount is the fee by definition". Two paths defeat that intent:

- **Edit.** "Edit Details" accepts any amount and nothing records the edit (lines 440-444). A 2,900 ETB receipt becomes a 3,000 ETB claim in three taps (reproduced).
- **Manual entry.** Any receipt without a readable reference goes to manual entry, which sets amount, payer digits and job id to null (line 437). No amount is ever compared. This was every one of the 19 new fixtures.

So the mismatch gate applies only to fully read receipts whose owner does not tap Edit.

## What survives, value by value

| Value | In the conversation | On the claim | Seen by the reviewer in `/claim` |
|---|---|---|---|
| Required fee | yes | yes (as `amount_minor` and via the enrollment) | yes, twice: "amount 3,000 ETB (order price 3,000 ETB)" |
| Amount read from the receipt | only on a complete read | **no** | **no** |
| Amount the customer declared | only after Edit | **no** | **no** |
| Merchant credit amount | not applicable | on the credit | yes |
| Recipient digits read | never shown | **no** | **no** |
| Receipt status read | one line on the confirm screen | **no** | **no** |
| Reference | yes | yes | yes |
| Provider | yes | yes | yes |
| Payer digits | yes | yes | yes |
| Uncertain, conflict | affects prompts | **no** | **no** |
| How each value was obtained (QR, text layer, OCR, typed) | `origin`: receipt or manual, for the whole flow | **no** | **no** |

The read values do exist for seven days in `receipt_jobs.result`, but no key connects that row to the claim, and no admin command reads it.

## Can the schema hold these values independently?

No. One amount column, and the allocation trigger requires `payment_claims.amount_minor = enrollments.price_minor`, so that column must stay the fee. **A migration is needed**, and it can be purely additive: new nullable columns on `payment_claims` (receipt job id, read amount, declared amount, read recipient digits, read status, value-source flags). No existing row or trigger changes. Retention of these columns follows the claim, which is a privacy decision for the owner (document 15).

## Reproduced scenarios

| Scenario | What happens today | Assessment |
|---|---|---|
| Correct payment, complete read | Confirm, claim for the fee, pending | Correct |
| Underpayment, complete read | Blocked at Confirm with a clear message; Edit amount to the fee; claim created; reviewer sees nothing of 2,900 | AUD-01, AUD-11 |
| Overpayment, no reference read | "We could not read this receipt"; manual entry; customer who paid 3,500 is told "3,000 ETB" received | AUD-01, AUD-10 |
| Amount read, reference missing | Same: every read field cleared; payer digits asked again | AUD-10 |
| Reference read, amount missing | Same | AUD-10 |
| Correction of one field | Works; the other fields are kept; the edit is not recorded | AUD-11 |
| Customer changes provider | Not possible inside the flow: the edit menu offers reference and amount only. "Send Another Receipt" keeps the provider; the printed provider overrides the tapped one on a complete read. Otherwise the customer must cancel and start again | Low; note for the confirmation redesign |
| Customer changes language mid-flow | Step, pending job and values are kept; the next message is in the new language | Correct (existing test, telegram-native.test.ts line 415) |
| Same receipt sent again | While reading: "still reading". After a read: the stored result is reused, no second job. After a claim: see below | Correct |
| Cancel during reading | Job cancelled; a late result gets 409 and is dropped silently | Correct (existing test, line 366) |
| Late result after lease expiry | 409; cannot overwrite; job re-offered once, then failed and the customer told | Correct (existing test, line 387) |
| Receipt status failed, pending or reversed | Shown as one line; same Confirm button; ordinary pending claim, no review reason | AUD-12 (MC-REC-008) |
| Paid customer sends a receipt | "Sorry, I did not understand that" | AUD-13 (MC-QA-003) |
| Customer with a claim in review sends a receipt | "Tap Submit Receipt first", which then says a claim is already open | AUD-13 |
| Statement approval | Credit created with the fee as its amount and the current time | AUD-02 |

## MC-REC-008: source defects

`confirmView()` (lines 303-315) renders the status through `STATUS_KEYS` as a detail line. `confirm()` (lines 383-399) checks amount and payer digits only. Nothing branches on a non-success status, and the status is not on the claim, so the reviewer starts from zero. There is no financial exposure: without a merchant credit nothing can be allocated.

## MC-QA-003: source defect

`attachment()` (lines 465-473): with no open flow it distinguishes only "enrollment pending payment" (reply: tap Submit Receipt) from everything else (reply: not understood). It does not look at claim or entitlement state.

## Recommended corrections (not implemented)

1. Add the claim columns above and fill them in `submit()` from the flow row and the job result before the flow row is deleted.
2. Keep `amount_minor` as the fee; the allocation guard stays as it is.
3. Show read amount, declared amount, recipient digits, receipt status and "edited by customer" in `/claim` and `/pending`, with a visible flag when read amount differs from the fee or the recipient is not a configured receiving account.
4. Replace the all-or-nothing outcome with a correction screen that shows what was read and asks for what is missing (AUD-10).
5. On a non-success status, say so and offer another receipt or support; if the customer continues, mark the claim for review with the status.
6. Outside a flow, answer a receipt with the current payment status.

## Wording that would be needed

**Proposed, not approved. Requires owner approval in English and Amharic before use; the Amharic must come from the owner's translator, as with the existing catalogue.**

| Purpose | English requirement |
|---|---|
| Partial read | Say which details were found (for example the amount) and ask for the missing one (for example "Please type the transaction reference printed on your receipt") |
| Receipt shows an unsuccessful payment | "This receipt shows the payment as {status}. A payment must be completed before we can check it." with buttons for another receipt and support |
| Amount differs and the customer insists | "Your receipt shows {receipt_amount}; your fee is {fee}. We will pass this to our team to review." |
| Receipt sent after a claim exists | "We already have your payment details and are checking them." plus the status button |
| Receipt sent after access was granted | "Your payment is confirmed. You do not need to send it again." plus the access button |
| Claim received after an overpayment or underpayment | Must not say the fee amount "was received"; say the details were received and are being checked |

The last row is a correction to an existing message: `claim_received` currently inserts the fee as the amount in every case.

# 15. Owner decisions required

Recommendations are the audit's; none is a decision until you make it. Grouped by what they block.

## Blocking the next development package

| # | Decision | Why it is needed | Recommendation | Blocks |
|---|---|---|---|---|
| 1 | May the claim keep the amount, recipient digits and status read from the receipt, and the customer's own edits? For how long? | Today these are lost, so a reviewer cannot see an underpayment or wrong beneficiary (AUD-01). Keeping them is a privacy and retention choice | Yes; keep them as long as the claim itself; no names, balances or raw text | Package A |
| 2 | Underpayment and overpayment policy | The software must do something definite when the receipt or the credit differs from the fee: refuse, hold for top-up, or review with a note | Underpayment: no access, claim held, customer told to contact support. Overpayment: review, with the difference noted for refund | A, F |
| 3 | Statement approvals: must the reviewer enter the amount and date seen? Is a second approver required? | Today the fee is recorded as received (AUD-02) | Amount and date required; second approver optional for now, reconsider at volume | A |
| 4 | New customer wording, English and Amharic | Partial read, failed-status receipt, receipt sent after a claim exists, corrected "details received" message (document 6) | Approve requirements first; supply Amharic through your translator | E |
| 5 | Which strategy: minimal, balanced or comprehensive | Sets scope and time | Balanced (document 14) | All |

## Blocking automatic matching and launch

| # | Decision | Why it is needed | Recommendation |
|---|---|---|---|
| 6 | Payer-ownership rule | A copied receipt lets the first claimant win (AUD-03). Nothing in the system proves who paid | Keep every payment under human review until a rule is chosen. Options to weigh: a unique note or amount issued by the bot before payment; reviewer call-back to the paying number; accept first-claim with documented dispute handling |
| 7 | May an SMS credit alone ever approve a payment? | The server cannot verify who sent an SMS (AUD-04) | No. Treat it as corroboration; the statement is the proof |
| 8 | Accept CBE payments before a reference-resolution method exists? | CBE credit messages appear to carry no reference; every one must be linked by hand among same-amount candidates (AUD-17) | Accept only with the improved candidate view (F1) and a daily statement comparison; or start with telebirr only |
| 9 | May a credit paid to a non-listed account ever be approved? | One command overrides the warning today (AUD-18) | Only through a separate, explicit override |
| 10 | Reversal handling | A reversal message changes a credit immediately (AUD-24) | Hold for review |
| 11 | Removing an admitted member after refund or revocation (MC-ACCESS-001) | Still manual | Decide; implementation is half a day |
| 12 | Genuine evidence | Recognition of real receipts and real SMS has never been measured (AUD-22) | Supply, per provider and layout: the customer-side receipt, the merchant SMS and the statement line for the same test payment, with authorization to use them locally. Nothing leaves the machine |

## Capacity and operations (after the VPS exists)

| # | Decision | Recommendation |
|---|---|---|
| 13 | Waiting limits (10 minutes while busy, 3 minutes while the processor is down) as customer policy | Keep provisionally; confirm after the VPS benchmark |
| 14 | One or two OCR slots | One, after the single-pass change; add a second only if the benchmark shows bursts would time out |
| 15 | Offer "keep waiting" or "type it yourself" when the queue is long | Worth doing once limits are settled; needs wording |
| 16 | Tell customers to send a PDF when they have one | Yes as a hint, never as a requirement; needs wording |

## Testing

| # | Decision | Recommendation |
|---|---|---|
| 17 | Who holds the held-out fixture set | You or the planning assistant; developers receive totals only (document 10) |
| 18 | Approve a written reviewer policy and a decision table for matching | Needed before any reviewer or automatic policy can be tested as correct (AUD-20) |
| 19 | Should the fictional dataset be regenerated at 1080 x 1920 as its own README suggests | Optional; it would not change the findings |

## Not recommended, for the record

- Replacing the OCR engine or adding an external recognition service: no measurement supports it, and an external service needs consent to send receipts to a third party.
- Accepting hyphenated references or fictional provider names in production rules to raise fixture scores.
- Asking customers to send files instead of photos: no measured benefit on the available evidence (AUD-26).

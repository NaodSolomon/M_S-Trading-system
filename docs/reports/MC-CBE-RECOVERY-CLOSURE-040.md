# MC-040-CLOSURE: safe recovery of old CBE receipts

Release commit: **`6d3fb6858397`** (branch `fix/mc-cbe-v2-receipt-compatibility-040`), built on the reviewed `d2568400d2e2`. Worker only. Not deployed, not pushed, the bank not contacted.

"Recovery" is the extra try for a CBE receipt that was given up, after the owner chooses Automatic again.

## 1. Defects, each shown by a failing test first

| # | Defect in `d2568400d2e2` | Now |
|---|---|---|
| 1 | The Worker chose a receipt, then queued it without looking again. If a reviewer reserved the SMS, a payment used it, or the owner chose Manual in between, it was queued anyway. Two runs at once could queue two receipts | Choosing, the audit entry and queuing are one database transaction. Nothing is read beforehand, so nothing can be out of date |
| 2 | The older branch (`unsupported`) ignored a reviewer's reservation and also ran in Manual | Both branches have the same conditions. Only the owner's permission stays specific to exhausted receipts, as in MC-039 |
| 3 | "One more try" held only when the page again showed nothing. After a timeout, network failure or outage, the receipt was tried up to nine times | The extra try is marked. Any failure of it is final |
| 4 | If the processor died during the extra try, the receipt was handed out again, up to nine times | The try is used up: the receipt ends as `lease_expired` |
| 5 | An expired last try was only closed when a processor asked for work and Manual was off. Otherwise it stayed `processing` | The minute job closes it too, also in Manual and without a processor, with an audit entry |

## 2. When a receipt is taken up

All of these, checked in the transaction that queues it:

- its SMS is still unverified, not linked to a credit, its text kept, and not reserved by a reviewer now;
- the merchant record itself was not rejected;
- Automatic is in effect and the processor reports that it reads CBE pages;
- no other receipt is being retried, and none failed for good in the last hour;
- for an exhausted receipt: the owner chose Automatic after it was given up.

The audit entry `merchant_receipt_requeued` exists only if the receipt was queued. It keeps the old error and count. While the extra try runs, the receipt's `last_error` reads `final_retry`; no database migration was needed.

## 3. Unchanged

The receipt processor, browser retrieval, JSON parser, Mistral, Android app, Telebirr, prices, customer messages, migrations and dependencies: no file differs from `d2568400d2e2`. Amount, account, reference and duplicate-payment checks were not touched. Ordinary receipts keep their retry schedule, and an ordinary try whose processor dies is still handed out again. Manual cases stay with their reviewer.

## 4. Tests

| Check | Result |
|---|---|
| New tests on the reviewed Worker | 42 of 79 fail |
| The same tests with the fix | 79 pass |
| Each of 17 safeguards removed on its own | all 17 caught |
| `npm run verify` on `6d3fb6858397` | 1,623 passed, 2 skipped (as before), 0 failed |
| The new SQL on Cloudflare's local D1 | as expected |
| Deployment rehearsal | 1506 KiB / gzip 336 KiB, no error |

Races use a barrier: the recovery is stopped just before its write, the other action runs, then the write goes on. The reviewer's reservation goes through the real dashboard routes. Evidence: [folder](../evidence/mc-cbe-v2-receipt-compatibility-040-closure/), with the [incremental patch](../evidence/mc-cbe-v2-receipt-compatibility-040-closure/MC-040-CLOSURE-incremental.patch).

## 5. Limits

- A processor crash uses up the extra try, even if the bank was never asked. The case then needs Grant / Deny.
- When the extra try fails, no second admin alert is sent; the receipt shows as failed in the diagnostics and the audit.
- A reservation made *after* the receipt was queued does not stop that one reading. As before, a receipt read during a manual case never decides it; Grant checks what it says.
- Only receipts given up after exactly 3 unanswered tries or 9 timeouts qualify. Other mixtures of errors need Grant / Deny.
- The live database was not read, and the V2 processor has not yet read a genuine receipt on the VPS. Automatic CBE verification is not claimed to be restored.

## 6. Deployment and rollback

[Runbook](../runbooks/cbe-v2-receipt-compatibility-040.md): the VPS steps are unchanged; only the Worker commit in step 4 is new.

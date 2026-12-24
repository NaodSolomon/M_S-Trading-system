# MC-039A: Grant / Deny manual payment verification

Branch `feat/mc-manual-grant-deny-039a`. Release commit `f918f9c56f86` (`22b9ca2` feature, `8e10d7b`, `b36fe5d` and `ade99be` guards, `0590769` and `f918f9c` second independent review, `a660b14` layout), built on `6896b90`. Not deployed, not pushed. Deployment, rollback and acceptance: [runbook](../runbooks/manual-grant-deny-039a.md).

## What a grant records

| Merchant evidence for the exact reference | What happens |
|---|---|
| A merchant credit is recorded | That credit is used |
| An SMS tied to the reference, or the one SMS the reviewer reserved | The SMS is used up by this payment |
| None | A credit marked `human_attestation`: no SMS, no account, no bank time. The audit says the amount is the *attested enrollment fee, not observed* |

Approval, access, invitation, report and commission use the one existing path. The audit row `manual_access_granted` holds the reviewer, time, source `human_verification`, evidence ids and warnings.

**Blocked, with the reason on screen:** too little or too much money, wrong receiving account, transaction already used, reversed or failed, disputed evidence, another customer's open case with the same reference, the reviewer's SMS belongs to another payment, a reference that is not an FT reference, a changed fee, another reviewer's active case.
**Warned, not blocked:** no merchant evidence, or the customer's own receipt shows something else, or the payment time is outside the enrollment's window. A customer's screenshot is never evidence, for or against.

An official receipt that the system reads *after* such a grant is tied to it when it agrees. When it does not, the administrators get an alert; access is not removed automatically.

## Guards inside the write (independent review, MC-038 section 16.2)

The reviewer's hold and the disabled buttons are only the early answer. Each deciding batch checks again, in the database, and writes everything or nothing:

| Operation | Checked in the batch |
|---|---|
| Grant: credit, SMS, allocation, access, invitation, audit | case open, still this reviewer's, no rival claim, no SMS tied to the case that contradicts it (also one that arrived since), bank record still the one the check read; plus the existing allocation guard |
| Deny, Escalate: decision, audit, notice, alert | case open, still this reviewer's |
| `/reject` command | claim open |
| Rejection notice already queued | at sending: dropped if the payment has been approved since |

Limit: a message Telegram is already sending in the same moment cannot be recalled.

## Second independent review

Each defect was first reproduced by a failing test, then corrected.

| Finding | Before | Now |
|---|---|---|
| SMS totals in `/devices` | "95 SMS seen = 34 + 9 + 48": 4 messages missing from the sum | "+ 4 not classified (no result recorded on the phone; this does not mean a lost payment)"; old-template messages are counted; when the parts exceed the total, no "=" is shown |
| Grouped audit rows and administrator alerts | When two claims shared a reference and one was approved meanwhile, both were named | The group is decided with its records, all or nothing; if one was decided meanwhile, only the rest is decided and named |
| Found while testing: a reviewer's case on Automatic | Anybody submitting the same reference ended the reviewer's (for example reopened) case automatically | The other claim is refused as before; the case stays with the reviewer, and the grant confirmation and its audit say that another customer claimed the same reference (a warning, not a block: otherwise anybody could freeze a genuine payment) |
| Found while testing: "last payment received" (System Status, dashboard) | A grant without merchant evidence counted as money received | Such grants are left out |

Where a manual grant shows as such: `allocations.method = manual`, audit `manual_access_granted`, credit template `human_attestation` (in `/claim` and `/diagnose`), and `approval` in `/export`. The database needs one credit row per allocation; for a grant without evidence that row holds no SMS, account or bank data.

## Tests

Full suite on `f918f9c56f86`: **1,513 passed, 2 skipped (as before), 0 failed** (MC-039: 1,481). Secrets, localization, lint, types and build pass. The deployment was rehearsed with the staging configuration, without deploying.

29 new tests in `tests/e2e/manual-grant-039a.test.ts` cover every mandatory scenario of the work order. The races use a barrier that stops one operation just before its write: Grant/Grant, Grant/Deny in both orders, Grant and Deny against automatic verification, a lost hold, a rival claim, a bank record that changes, five presses by two reviewers. 34 guards were removed one at a time. One removal was missed at first and got its own test; now every removal fails a test.

Changed existing tests: two desk test files open the Advanced form first; the PDF route test expects the PDF instead of "404"; the denial-message test lists the new reasons; the MC-038 barrier moved to a shared helper.

Screenshots with fictional data and the [message review list](../evidence/manual-grant-deny-039a/denial-messages-review.md): `docs/evidence/manual-grant-deny-039a/`.

## Limits

1. **A grant without merchant evidence rests on the reviewer's word.** Owner and `reviewer` roles can both do it, as ordered. It is fully audited.
2. **After such a grant the matching SMS may stay "available"** until the system reads its receipt, and no receipt is read while CBE is on Manual. Reserve the SMS under Advanced before granting to tie it at once.
3. **`DEMO_RESET_ON_START` can change an unpaid customer's fee** to 3,150 ETB when they register again. A payment made at the former fee then cannot be reopened here. Another reason to switch it off.
4. "Payment not found" keeps the existing 24-hour wait before the customer can resubmit. A reviewer can reopen it at any time.
5. CBE only, as before: there is no manual Telebirr queue.
6. Not checked: the live dashboard, real Telegram delivery, a genuine CBE receipt link.

# MC-039A: Grant / Deny manual payment verification

Branch `feat/mc-manual-grant-deny-039a`. **Release commit: `5cea75956d73`**, built on `6896b90`. It replaces every earlier 039A commit. Not deployed, not pushed. Deployment, rollback and acceptance: [runbook](../runbooks/manual-grant-deny-039a.md).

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

The reviewer's hold and the disabled buttons are only the early answer. Every decision starts with its audit row, the only statement that carries the checks, by the database's own clock. Every other statement depends on that row. So the checks are answered once, before the decision changes anything itself, and the decision is written whole or not at all.

| Decision | Checked as it is written |
|---|---|
| Grant | case open and this reviewer's hold still running; no rival claim; bank record still the one the check read; no SMS tied to **or reserved for** the case that contradicts it, also one that arrived or was reserved since; the SMS it uses is unused, from an active phone, and its reservation still runs; plus the existing allocation guard |
| Advanced form (Verify payment) | the same as Grant, for the SMS the reviewer selected; that SMS is unused, from an active phone, not held for another case; plus the existing allocation guard |
| Deny, Escalate | case open and hold running |
| `/reject` command | claim open |
| Rejection notice already queued | at sending: dropped if the payment has been approved since |

When something changed meanwhile, a grant looks once more. That second look never takes the case again and never falls back from an SMS to the reviewer's word alone.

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

## Final closure review (039A-FINAL)

Findings 1 to 3 were first reproduced by failing tests: on `f918f9c` each of these grants went through.

| Finding | Now |
|---|---|
| 1. A contradicting SMS without a reference, reserved after the check | Refused with its reason; no allocation, credit, access, invitation or grant audit |
| 2. The hold ends between the check and the write | Grant, Deny, Escalate and the Advanced form write nothing ("Take this case first"); pressing again works |
| 3. The SMS in use: phone revoked, reservation released, lapsed or moved to another case | Refused ("This SMS is not available"), never turned into a grant without evidence |
| Found while closing: the Advanced form accepted what Grant refuses. A bank receipt read as 3,000 ETB did not stop a reviewer who typed 3,150 | It uses Grant's own evidence check, before and as it writes: amount, account, status, another payment, disputed evidence, a rival claim |

Not changed: no field to fill in, automatic matching, duplicate protection. The Advanced form now also writes an audit row, `manual_payment_verified`.

Two runs of `npm run verify` on earlier commits of this round ended with an error in browser tests (a locked temporary file, a slow browser start) while other programs kept the PC busy. The release commit passed with six test workers.

## Tests

`npm run verify` on `5cea75956d73`: **1,520 passed, 2 skipped (as before), 0 failed** (MC-039: 1,481). Secrets, localization, lint, types and build pass. The deployment was rehearsed with the staging configuration, without deploying.

36 new tests in `tests/e2e/manual-grant-039a.test.ts` cover every mandatory scenario of the work order. The races use a barrier that stops one operation just before its write: Grant/Grant, Grant/Deny in both orders, Grant and Deny against automatic verification, a lost hold, a rival claim, a bank record that changes, five presses by two reviewers. 50 guards were removed one at a time. Two removals were missed at first and got their own test; now every removal fails a test.

Changed existing tests: two desk test files open the Advanced form first; the PDF route test expects the PDF instead of "404"; the denial-message test lists the new reasons; the MC-038 barrier moved to a shared helper.

Screenshots with fictional data and the [message review list](../evidence/manual-grant-deny-039a/denial-messages-review.md): `docs/evidence/manual-grant-deny-039a/`.

## Limits

1. **A grant without merchant evidence rests on the reviewer's word.** Owner and `reviewer` roles can both do it, as ordered. It is fully audited.
2. **After such a grant the matching SMS may stay "available"** until the system reads its receipt, and no receipt is read while CBE is on Manual. Reserve the SMS under Advanced before granting to tie it at once.
3. **`DEMO_RESET_ON_START` can change an unpaid customer's fee** to 3,150 ETB when they register again. A payment made at the former fee then cannot be reopened here. Another reason to switch it off.
4. "Payment not found" keeps the existing 24-hour wait before the customer can resubmit. A reviewer can reopen it at any time.
5. CBE only, as before: there is no manual Telebirr queue.
6. Not checked: the live dashboard, real Telegram delivery, a genuine CBE receipt link.

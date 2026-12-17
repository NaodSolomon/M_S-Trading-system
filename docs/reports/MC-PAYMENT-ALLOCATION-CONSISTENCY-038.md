# MC-038: payment allocation race, notification consistency and underpayment verification

For: the founder. Status: **fixed and tested locally. Not yet deployed, and not accepted on staging.**

## 1. Summary

- **What went wrong.** Two live claims (A: CBE `c_zvgfgeszrd75`; B: Telebirr `c_adc4tr8qugmk`) were correctly paid, allocated and invited. About 2 seconds later, a second check of the same claim, working from out-of-date information, logged them as "automatically rejected". For A it also queued an admin alert saying the customer was asked to try again.
- **Reproduced locally.** Both shapes were reproduced deterministically on the baseline. In the reproduction, the customer's "We could not verify your payment details…" message was not only queued but actually sent by the outbox.
- **The fix.** Only the operation that really changes a claim may write the rejection audit row, the customer notice and the admin alert. A late, out-of-date check now reports the claim's real state ("approved") and leaves no trace.
- **No regressions found.** Money, allocations and invitations were never at risk; the database guard already prevented double allocation. Underpayment rejection was already correct and is unchanged; 10 new tests confirm it.
- **What to deploy.** The Worker only. No migration, no receipt processor rebuild, no APK, no configuration change.

## 2. Baseline and branch

- Branch `fix/mc-payment-allocation-consistency-038` in its own worktree `Masterclass-enrollment-038`, based on `6f59c9d`. This is the commit staging runs.
- Tag `v0.6.0-working-baseline` is untouched. The staging worktree and the other branches were not modified. Nothing was pushed.
- Commits: `e337995` (fix and tests), then this documentation commit.

## 3. Reproduced, inferred, and still needing live verification

| Claim | Status |
|---|---|
| An out-of-date check of an approved claim writes `claim_auto_rejected`, a customer rejection notice (sent) and, for `allocation_conflict`, an admin alert | **Reproduced** (barrier tests, baseline fails) |
| The same happens for the `credit_allocated` shape | **Reproduced** |
| The approved claim, its allocation and invitation are not affected | **Reproduced** (status stays approved, 1 allocation, 1 invite) |
| Which production path was the late check in each incident | **Inferred**, not proven (see §5 C). Read-only query (c) in the runbook settles it. |
| Whether the two live customers actually received the rejection message | **Not known.** The code says yes, if the late path was a notifying one (every path except the inline submission). Query (b) in the runbook shows `sent` or no row. |
| Remote D1 behaves like the local test under real concurrent requests | **Not verified locally.** This needs the staging acceptance in the runbook §5. |

## 4. Root cause

`tryMatchClaim` (`apps/worker/src/payments/index.ts`) can run on the same claim from several places at once. It reads a snapshot of the claim and the credit, then acts on it. When two runs overlap, one allocates. The other works from its old snapshot:

- In incident A, it had already seen the credit as available, tried to allocate, and was refused (`allocation_conflict`).
- In incident B, it saw the claim as pending, but by the time it read the credit, the credit was allocated (`credit_allocated`).

Either way it called `rejectAttempt`. That function's claim UPDATE was correctly guarded (`WHERE status IN ('pending','review')`), so the approved claim did not change. But the same batch wrote three things **unconditionally**:

- the `claim_auto_rejected` audit row;
- the customer notice;
- the admin alert (for `allocation_conflict`, `conflicting_evidence` and `competing_claim`).

On top of that, `renderNotice` sends a `claim_rejected` notice without re-checking the claim. This is the exact mechanism, and it was demonstrated by test, not only read from the code.

## 5. Answers from the investigation (038A)

- **A. Entry points into `tryMatchClaim`:**
  1. Claim submission (`submitClaim`, inline, no notice).
  2. A recorded credit (`onCreditRecorded`), from four sources:
     - device credit events, including replays of a duplicate event;
     - accepted SMS candidates (Telebirr recognition, admin, cron);
     - CBE official-receipt enrichment completion (`afterCredit`);
     - the minute safety net (`runScheduled`, pending claims whose credit is available).
  3. `expireClaimAttempts`, run by cron **and on every receipt-processor lease poll** (about every 2 s per slot, with 3 slots). It runs the full match for any open claim whose claim or receipt job is older than 120 s. A re-sent identical file reuses the old receipt job, so such a claim is re-checked on every poll.
- **B. What overlapped.** Two runs on the same claim. In A, the winner was the credit path; `merchant_credit_recorded` at 22:05:31 was followed by `payment_allocated` at 22:05:32. In B, the winner was the inline submission (22:09:32). The loser in each case was a path that sends notices, because A produced an admin alert, and the inline submission never does.
- **C. Why about 2 seconds.** The best fit is the processor lease poll (`expireClaimAttempts`, about 2 s), when the receipt job was older than the claim. The two other candidates are a second credit-path call (enrichment completion plus SMS-candidate acceptance, or a replayed device event) and the loser's own roughly 10 sequential D1 round trips. **Not proven**; runbook query (c) answers it in one step. The fix does not depend on the answer: it closes every path.
- **D. Was the customer notice created and sent?** Per the code, yes, when the loser was a notifying path. In the reproduction it was created and sent. The live answer is runbook query (b).
- **E. Admin alert.** Only for `allocation_conflict` (A). Incident B (`credit_allocated`) does not alert admins. This matches what you saw.
- **F. Duplicate side effects?** None, in the live data or in any test. The allocation trigger, the unique keys and `allocate()`'s conditional batch kept it to one allocation, one entitlement, one invitation and one commission row.
- **G. Did the approved state persist?** Yes. A rejection can only change an open claim.
- **H. Manual CBE route.** `tryMatchClaim` returns `manual` for `route = 'manual'` claims, so automatic paths never touch them. Reviewer decisions (`payments/manual.ts`) write their notice unconditionally too, but the reviewer lease prevents two reviewers deciding one case. No race was demonstrated there, so nothing was changed (see §16).
- **I. Two different claims on one credit.** This requires the same reference, so the system treats it as `competing_claim`: both open claims are rejected and nothing is allocated. Once one claim is approved, the next is `credit_allocated`. Both remain genuine rejections, and tests cover both.

## 6. The fix (038B)

The changes are in three files, about 60 changed lines in total.

- `core.ts`: `auditStmt`, `outboxStmt` and `alertAdmins` accept an optional SQL guard. The row is written with `INSERT … SELECT … WHERE <guard>` instead of `VALUES`.
- `payments/index.ts`, `rejectAttempt` and `markReview`. The audit row, the customer notice and the admin alert are guarded by "this claim is still open". These statements run **before** the claim UPDATE in the same `batch()`. A D1 batch is one serialized transaction, so the guard is true exactly when this batch is the one that decides the claim. No timestamp, snapshot or in-process lock is involved. Both functions return the claims they actually changed.
- `payments/index.ts`, `tryMatchClaim`. When its own rejection did not apply, it re-reads the claim and returns the real state, `approved` after another operation allocated. So the inline submission now answers "approved", which means the invitation is the reply, instead of "claim ended".
- `telegram/customer.ts`: `queueRejectionNotice` passes the guard through.

The cases from the work order:

1. An approved claim stays approved.
2. A late retry on a credit already allocated to the same claim is treated as success, with no rejection.
3. A different claim competing for the credit is still rejected.
4. Two or three overlapping runs on one claim produce exactly one allocation.
5. Two claims, one credit: at most one allocation.
6. Genuine failures keep their rejection, audit row, notice and alert.

Things I did **not** do: disable duplicate detection, treat conflicts as success, suppress rejection notices, add delays, serialize payments or change concurrency.

## 7. Notifications and audit agree with the final state (038C)

- A claim that ends approved can no longer get a rejection audit row, customer notice or admin alert from a late check.
- A genuinely rejected claim gets exactly one of each, as before.
- English and Amharic wording is unchanged.
- The two live contradictory records are untouched. The runbook says not to edit them.

## 8. Underpayment (038D)

The merchant credit amount decides. The receipt amount (OCR) is only extra evidence and can never make up for a short merchant amount. `evaluateMatch` was **not changed**. The new tests D1–D10 all passed on the baseline too:

| Test | Scenario | Result |
|---|---|---|
| D1 | Telebirr receipt read gives only the reference; credit 1,000 of 3,150 | `amount_mismatch` |
| D2 | Receipt says the full price; credit says 1,000 | `amount_mismatch` |
| D3 | Typed reference; credit 1 cent short | `amount_mismatch` |
| D4 | PDF receipt reading the full price; credit 1,000 | `amount_mismatch` |
| D5 | CBE total debited equals the price, but the merchant principal is below it | `amount_mismatch` |
| D6 | Full amount paid to another account | rejected, never allocated |
| D7 | No merchant evidence | waits, then `verification_timeout` |
| D8 | 3,000 tier paid 3,150, and 3,150 tier paid 3,000 | both rejected |
| D9 | Exact price at each tier (control) | approved |
| D10 | Two overlapping checks of an underpaid claim | one rejection, **one** audit row (the baseline wrote two), one notice |

The existing suites (`auto-approval`, `financial-integrity`, `payment-audit-013`, `integrated-022`) still cover the fee tolerance and principal rules.

## 9. Exactly-once side effects (038E)

The work is exactly-once at the logical level: one database row per effect, written in the same transaction as the decision. Every invitation, notice and alert row has a unique `dedupe_key`. The three-run test checks for 1 allocation, 1 entitlement, 1 `issue_invite`, at most 1 commission row and at most 1 influencer report, with the enrollment marked paid.

Delivery by Telegram or Gmail is still at-least-once or ambiguous, as before. No automatic resends were added.

## 10. Tests and results (038F)

- **New:** `tests/e2e/allocation-consistency-038.test.ts`, 17 tests:
  - 3 regression tests for the live shapes, including the inline-answer case;
  - 4 for cases 1–6 (three overlapping runs, a stale deadline, competing claims, a genuine credit-used rejection);
  - 10 for underpayment.
- Barriers are deterministic. One operation is held at a chosen query while the other completes, so this is not `Promise.all` luck.
- **Baseline `6f59c9d`:**
  - 7 of the 17 fail (every concurrency test);
  - `npm run verify`: 1,399 passed, 1 failed, 2 skipped. The failure is a browser-scroll test (`support-desk-032` 033G) that passed 12/12 twice when run alone, so it is load-flaky and unrelated.
- **Final `e337995`:** `npm run verify` exits 0. Secrets, l10n, lint and typecheck are clean; **1,417 passed, 2 skipped, 0 failed**; the Worker dry-run build succeeded (1,461.86 KiB).

## 11. One existing assertion changed

In `tests/e2e/financial-integrity.test.ts`, the test "concurrent automatic and manual approvals of one claim: exactly one allocation" used to count `'approved'` return values to mean "who allocated". After 038, the losing automatic run correctly reports the claim's real state (`approved`), so that count became 2.

I replaced it with "exactly one `payment_allocated` audit row" and "at most one `Approved…` reply". The allocation and entitlement counts (the real invariants) are unchanged and still asserted. No test was removed or skipped.

## 12. Migration

None. The fix uses existing tables and the existing batch transaction.

## 13. Deployment, rollback, and whether the Worker alone is enough

- **The Worker alone is enough.** Nothing changed in the receipt processor, the Android app, the schema or any configuration value.
- Exact commands are in `docs/runbooks/payment-allocation-consistency-038.md` §3. They fast-forward the staging worktree, back up D1, run a dry run, then deploy.
- **Rollback:** `npx wrangler rollback $Prev --config $CFG`.

## 14. Read-only live evidence (038G)

Four SELECT-only commands are in the runbook §2:

- (a) the audit timeline of both claims;
- (b) whether the rejection notice and alert were queued or sent, without chat ids;
- (c) the receipt job's age compared with the claim, which settles §5 C;
- (d) every action within 10 s of each allocation.

They show no message bodies, names, accounts, amounts or references. I checked each one for SQL validity against the migrations locally. I did not run them against the live database.

## 15. Founder acceptance checklist

The runbook §5 has seven steps: CBE receipt-first, Telebirr SMS-first, the same receipt sent twice, underpayment, a competing reference, query (b) after each payment, and `/diagnose`. It counts as accepted after those pass and a day of normal testing shows no approved claim with a rejection notice.

## 16. Decisions for the founder, and known limitations

None of these was changed, because none was asked for or demonstrated.

1. **The competing-claim notice gap.** When the inline submission detects a competing claim, it rejects both claims without notifying either. The new customer is answered inline, but the owner of the other claim gets no message. This happened before 038 too. Should the other owner receive the standard "could not verify" message? It is a one-line change if you approve it.
2. **The manual CBE reviewer path.** It has the same unconditional-notice pattern, protected by the reviewer lease. Leave it unless a case is seen.
3. **The processor poll re-checks some claims.** It re-runs full matching every 2 s on claims whose receipt job was reused, until the claim ends. With 038 this is harmless (no wrong notices), but it is extra D1 work. Leave it unless D1 usage matters.
4. **Remote D1 is not tested here.** The fix relies on D1 batch atomicity (documented). Staging acceptance is the real check.

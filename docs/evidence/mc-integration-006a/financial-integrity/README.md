# Financial integrity and duplicate claims (WO-111)

Run 2026-12-14 on the in-memory test database (node:sqlite D1 shim). All data is **synthetic**: structured claims and merchant credits, no receipt images and no genuine payments. Automatic matching was switched on **in the tests only** (`AUTO_MATCH_*_ENABLED=true`) to prove it refuses the bad cases. Every real configuration (`.dev.vars`, `.dev.vars.live`, the production template) keeps it off.

Result: 7 payment-related test files, **98/98 passed** (`test-run.txt`), including 11 new tests in `tests/e2e/financial-integrity.test.ts`.

## Coverage of the 16 WO-111 scenarios

| # | Scenario | What happens | Test |
|---|---|---|---|
| 1 | Two customers submit the same reference | Both claims go to review (`duplicate_claim_for_reference`); never auto-picked | enrollment-access "stolen receipt" |
| 2 | Two customers claim the same merchant credit | Concurrent approvals: exactly 1 allocation, 1 entitlement, 1 invite. Also on real local D1 | enrollment-access "stolen receipt"; `smoke-local.mjs` "concurrent approvals of one credit" |
| 3 | Repeated claims by one customer | Second open claim refused (`claim_already_open`); after a rejection a new one is allowed | enrollment-access "rejects wrong amount…"; telegram-first "an open claim blocks a second one" |
| 4 | Duplicate incoming-credit events | Same device event: deterministic ack, stored once. Same reference from a new event: refused by `UNIQUE(provider, reference_norm)` | device-reconciliation "acks deterministically on retry"; **new** "a second identical credit" |
| 5 | Claim without a merchant credit | Waits (`awaiting_credit`); `/approve` answers "No recorded credit"; no entitlement | **new** "pending/failed payment" |
| 6 | Right amount and reference, wrong payer digits | Review (`payer_not_bound`), never automatic | **new** "WRONG payer digits"; **new** "no payer digits at all" |
| 7 | Wrong recipient (not the merchant account) | Review (`wrong_or_unknown_account`) | **new** "receiving account that is not the merchant's"; device-reconciliation table |
| 8 | Underpayment | Review; the manual `/approve` is also refused by the allocation guard | device-reconciliation "underpaid credit cannot be manually approved either" |
| 9 | Overpayment | Review (`amount_mismatch`); manual `/approve` refused by the guard | **new** "overpayment" |
| 10 | Failed payment | A failed transfer produces no merchant credit, so it behaves like #5. The receipt's own "status" word is shown to the customer only and never counts as evidence | **new** "pending/failed payment" |
| 11 | Pending payment | Same as #5; the cron re-checks and approves only when a matching credit arrives | device-reconciliation "M3: cron re-matches" |
| 12 | Replayed payment confirmation | A second Confirm press finds no open step; one claim | telegram-native "screenshot … Confirm" (line 229) |
| 13 | Duplicate approval requests | Second `/approve` and a later `/approve_statement`: "not open"; 1 allocation, 1 audit row, 1 invite | **new** "duplicate approval requests" |
| 14 | Cancelled claims | Cancel before Confirm: no claim is created and the receipt read is dropped. A submitted claim can only be rejected by an admin, and a rejected claim can never be approved (database state machine) | telegram-native "cancelling during processing"; telegram-first "Cancel stops"; **new** "a rejected claim can never be approved" |
| 15 | Reversed payments | Allocated credit reversed: admins alerted, access unchanged automatically. Reversed credit cannot be allocated | device-reconciliation "reversal of an allocated credit"; **new** "a reversed credit cannot be allocated" |
| 16 | Concurrent admin approvals | Two admins and the automatic matcher at once: exactly 1 allocation | enrollment-access "stolen receipt"; **new** "concurrent automatic and manual approvals" |

The in-memory database runs statements one at a time, so "concurrent" in the unit tests means interleaved at every `await`. The real-D1 check in `smoke-local.mjs` covers the same race on wrangler's local D1.

## The six required guarantees

| Guarantee | Enforced by | Shown by |
|---|---|---|
| One credit → at most one allocation | `allocations.credit_id UNIQUE`; credit `available → allocated` only once (trigger) | #2, #13, #15, #16 |
| One allocation → at most one entitlement | `allocations.enrollment_id UNIQUE`, `entitlements.enrollment_id UNIQUE`, all in one batch | #13, #16 |
| Amount + reference alone ≠ payer ownership | `evaluateMatch` requires the payer digits on both sides, plus a known receiving account and an approved template; anything else goes to review | #6, #7 |
| Unverified payment → no community access | The entitlement row is written only in the same batch as an allocation; the invite job only for an entitlement | #5, #8, #9, #10 |
| Unauthorized users cannot approve | Admin allowlist; denied attempts audited as `admin_denied` | enrollment-access "non-admin…"; test-accounts (secondary account, 17 commands) |
| Admin actions are auditable | `payment_allocated`, `claim_rejected`, `credit_reversed`, `admin_denied` rows; the audit log is append-only (triggers) | #13; existing audit tests |

## Is manual review enough? Findings

1. **The database guards are strong.** No test found a way to get two allocations, two entitlements, or an entitlement without an allocation.
2. **The weak point is human: `/approve_statement`.** It creates a credit from the reviewer's word. It needs a reason of 8+ characters and is audited, but the system cannot check that the reviewer really saw the statement line or checked the payer. This is by design (device outage fallback) and is the main fraud surface.
3. **Payer binding is the last 4 digits of the payer account/phone.** That is evidence, not proof: someone who saw a stranger's receipt also sees those digits. With automatic matching off, the human reviewer is the real control.
4. **CBE incoming SMS often carries no FT reference** (MC-PAY-001). Those credits are stored under a placeholder and can only be linked by a reviewer (`/link_credit`), so they always need a human.

## Recommendations for the production payer check (for owner and client decision, not adopted)

Not decided policy. These are options for the owner and client:

- **R1 (recommended for launch): keep automatic matching off.** Every claim gets a human review against the merchant phone/statement, with a short checklist: amount, reference, time, payer **name** shown in the bank SMS/statement equals the name the customer gave.
- **R2: ask the customer for the payer name at registration** (as shown on their bank/telebirr account) and show it next to the credit in `/claim`. This makes a copied receipt fail at review time. Needs an additive column and two localized messages; not built.
- **R3: limit `/approve_statement` to the owner account** and alert a second admin each time it is used.
- **R4: enable automatic matching per provider only after** genuine matched evidence (AND-17) shows the payer digits in the merchant SMS are present and reliable, and the client accepts the residual risk in writing.
- **R5: refunds and over/underpayments stay manual** (policy decision #18 is still open). The system already refuses to allocate any amount other than the exact fee.

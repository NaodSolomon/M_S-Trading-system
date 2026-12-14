# 8. Financial reconciliation and security

Sources: `packages/domain/src/index.ts` (`evaluateMatch`, lines 84-104), `apps/worker/src/payments/index.ts`, `apps/worker/src/admin/index.ts`, migration `0001_init.sql`. Controlled local tests only.

## How the system decides

| Question | How it is answered | Enforced by |
|---|---|---|
| A payment claim exists | A `payment_claims` row for the enrollment; at most one open claim per enrollment; at most 5 ever | Unique index `claims_one_open`; `submitClaim()` |
| An independent merchant credit exists | An `incoming_credits` row with the same provider and normalized reference | Lookup in `tryMatchClaim()` |
| The amount matches | Credit amount equals the order price. The claim amount is always the order price, so that half of the check is always true | `evaluateMatch` line 89; trigger `allocations_guard` |
| The provider matches | Equality | Same |
| The reference matches | Exact equality after normalization. No fuzzy matching anywhere | Same |
| The recipient matches | Credit account digits are in `RECEIVING_ACCOUNTS` | **Soft: review reason only** |
| The credit is eligible | Currency ETB; template allowlisted; not synthetic unless allowed; time within the payment window (72 h default, counted from enrollment creation, with 1 h skew) | Hard for currency; soft for the rest |
| The credit is unused | Status `available`; `allocations.credit_id` unique | Trigger and unique key |
| The customer owns the payment | The 4 payer digits typed by the customer equal the digits in the SMS | Soft; and the digits are printed on the receipt (AUD-03) |
| The administrator has enough evidence | Not decided by software: any reason of 8 characters or more | Audit log only |

`evaluateMatch` returns **reject** for hard mismatches, **review** with reasons for anything unverified, **auto** only when nothing is unverified and automatic matching is enabled for that provider by environment variable and not switched off at runtime. With the current configuration every claim is `review` with at least `auto_match_disabled`.

A detail worth knowing: a hard "reject" decision does not reject the claim. `tryMatchClaim` puts it in review with the hard reasons, so a human always closes it.

## Database guarantees (verified by reading and by the existing tests in `npm run verify`)

- One allocation per credit, per claim and per enrollment (three unique keys).
- An allocation can only be inserted against an available credit, an open claim and a pending enrollment with equal provider, reference, amount and currency (trigger).
- Claim and credit status can only move forward (triggers).
- One entitlement per enrollment; one open invite per entitlement; one join per entitlement.
- Allocation, credit status, claim status, enrollment status, entitlement, invite job and audit row are one batch; each later statement is conditional on the allocation row existing.
- Concurrent approvals of one claim yield one allocation (financial-integrity.test.ts line 137). Two claimants for one reference: both go to review and only one can ever be paid (enrollment-access.test.ts line 122).
- The audit log is append-only.

## Separation of recognition, authentication and ownership

| Concern | Status |
|---|---|
| **Recognition** (what does the receipt say) | Separate and treated as untrusted. A read receipt never approves anything |
| **Authentication** (did money reach the merchant) | Rests on an SMS-derived credit or an admin's statement check. The SMS is not authenticated (AUD-04); the statement check is not recorded in detail (AUD-02) |
| **Ownership** (is the claimant the payer) | Not established. Four digits that are printed on the receipt (AUD-03) |

Recognition is properly separated. Authentication and ownership both come down to the reviewer, and the reviewer's screen lacks the evidence needed (AUD-01, AUD-17, AUD-18).

## Status of the open register items

| Item | Register says | What the code does now |
|---|---|---|
| **SEC-07** copied receipt | Open, mitigated | Confirmed. With automatic matching on, the first claimant with the right 4 digits is approved and the real payer goes to review (reproduced). With it off, both wait for a human; simultaneous open claims for one reference are flagged `duplicate_claim_for_reference`. A claim made after the first was approved shows `credit_allocated` |
| **SEC-08** forged reversal | Documented: "could revoke a real payment" | The description should be corrected. A reversal never revokes access or changes an enrollment; it alerts admins. It does make an unallocated credit unusable for `/approve` (AUD-24) |
| **MC-PAY-001** CBE credit without a reference | Mitigated (manual) | Implemented as described: placeholder reference, never auto-matched, never claimable, one-time manual link. Not mitigated for volume: candidates are listed by equal amount, capped at ten, without payer digits (AUD-17) |
| **MC-ACCESS-001** joined member not removed | Deferred (policy) | Unchanged: links revoked and pending requests declined; removal is manual (AUD-25) |

The earlier R1 to R5 payer-ownership recommendations remain proposals; none is adopted in code, which matches the instruction not to adopt unapproved policy.

## Manual approval paths

| Command | What it does | Gap |
|---|---|---|
| `/approve <claim> <reason>` | Allocates the recorded credit for that provider and reference | Succeeds against a credit flagged wrong-account or unlisted-template (AUD-18, reproduced) |
| `/approve_statement <claim> <reason>` | Creates a credit from the claim and allocates it | Amount recorded is the fee; date is now; no statement details captured (AUD-02, reproduced) |
| `/link_credit <claim> <credit> <reason>` | Gives a reference-less credit the claim's reference, then allocates; refused unless provider and amount equal the order | Candidate choice (AUD-17) |
| `/reject`, `/refund`, `/revoke_access` | As named; refund revokes the entitlement and open links | Joined members stay (AUD-25) |

Administrator permission is a Telegram id list, checked once at dispatch, private chat only, forwarded messages refused, denials audited (enrollment-access.test.ts lines 154, 165). There is one admin role: whoever can look up a claim can approve it, and there is no second-person check on any approval.

## Failure modes

| # | Failure mode | Severity | Likelihood | Consequence | Existing mitigation | Residual risk | Correction | Owner decision |
|---|---|---|---|---|---|---|---|---|
| 1 | Receipt copied or forwarded; copier claims first | HIGH (CRITICAL with auto-match) | Likely in a public campaign | One payment, wrong person admitted; payer disputes | Auto-match off; duplicate open claims flagged; single allocation | Reviewer has no ownership evidence | AUD-03 | Ownership rule |
| 2 | Forged credit SMS to the merchant phone plus a matching claim | HIGH | Low to medium (needs sender spoofing and the template wording) | Access without payment | Empty production templates; strict templates; review | Reviewer may trust the "recorded credit" | AUD-04 | SMS-only approval policy |
| 3 | Underpayment approved from the statement | HIGH | Medium | Revenue shortfall recorded as full payment | Admin judgement | No record of the true amount | AUD-02 | Under/overpayment policy |
| 4 | Wrong CBE credit linked to a claim | HIGH | Medium at volume | A's payment grants B access; A's claim then has no credit | Statement check required by wording; single allocation | Look-alike candidates | AUD-17 | Accept CBE before reference resolution? |
| 5 | Payment sent to another account, approved anyway | MEDIUM | Low | Access without money received | Review reason shown | One command overrides | AUD-18 | Override policy |
| 6 | Overpayment | MEDIUM | Low | Customer told the fee was received; refund of the difference depends on someone noticing | Credit amount differs from fee, so `/approve` is refused by the guard | Claim sits in review with `amount_mismatch` and no guidance | AUD-01 | Under/overpayment policy |
| 7 | Reversal after admission | MEDIUM | Low | Member stays without payment | Admin alert | Manual follow-up | AUD-25 | Removal policy |
| 8 | Forged reversal | LOW | Low | A genuine pending payment needs the statement path | Alert | Nuisance | AUD-24 | Reversal policy |
| 9 | Admin account compromised | HIGH | Low | Arbitrary approvals | Id allowlist; audit log | Single factor (Telegram account), single approver | Second approver for statement approvals; periodic audit-log export | Yes |
| 10 | Receipt processor compromised | LOW | Low | Wrong suggested fields shown to customers | Token; fixed result shapes; customer confirms; nothing auto-approves | None financial | None | No |
| 11 | Same payment claimed for two enrollments by one person | LOW | Low | None: second allocation impossible | Unique keys | None | None | No |

No procedure for attacking a real payment system was written or run. Items 1 to 6 were exercised only with invented data in the in-memory test database.

## Assessment

The allocation layer is correct and well defended: once a claim and a credit are paired, nothing can be double-spent. The weakness is everything that decides *which* claim and credit should be paired and *whether the credit is real*: the evidence given to the reviewer is thin, the fallback commands record less than they should, and ownership is not addressed. These are data and policy gaps, not defects in the matching code.

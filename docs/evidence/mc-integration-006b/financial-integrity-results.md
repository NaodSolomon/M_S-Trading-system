# Financial integrity regression (WO-126)

Targeted run after the processor and Worker changes: **109/109 PASS** (`processor-recovery-results.json`):
financial-integrity 11/11, device-reconciliation 33/33, enrollment-access 15/15, unresolved-credit 5/5, receipt-queue 5/5, telegram-native 27/27, receipt-processor (real child process) 4/4, receipt-reader 9/9. Full `npm run verify` also passes (see the report).

| Requirement | Covered by |
|---|---|
| One credit -> at most one allocation; one allocation -> one entitlement; two customers cannot share a payment | financial-integrity "reversed credit cannot be allocated ... cannot be reused", "concurrent automatic and manual approvals: exactly one allocation", "duplicate approval requests" |
| Repeated receipt confirmation / late processor result / cancelled job cannot create extra claims | telegram-native "duplicates", "wrong state ... cancelling", receipt-queue expired-lease test, poller 409 tests |
| Manual-entry supersession safe | telegram-native "OCR/QR disagreement ... manual entry works"; Worker cancels the job, its result gets 409 |
| Duplicate incoming SMS events | financial-integrity "a second identical credit ... refused by the database"; device-reconciliation |
| Under/overpayment never auto-approved | financial-integrity "overpayment", "different amount than the fee is refused" |
| Failed/pending payment grants nothing | financial-integrity "pending/failed payment (no merchant credit)" |
| Unauthorized users cannot approve | reports-admin / test-accounts (17 admin commands refused for 1418141322) in verify |
| Unverified payments cannot grant access | enrollment-access; receipt results are suggestions only, never "verified" |

## Payer ownership (R1-R5)
Reviewed; **no option adopted** (D-16, D-44). Automatic genuine matching stays off (`AUTO_MATCH_CBE_ENABLED` / `AUTO_MATCH_TELEBIRR_ENABLED` are `"false"` in the production template), manual review stays. Payer name, account suffix, amount or reference alone does not establish ownership.

Open: SEC-07 (statement approval relies on the reviewer), SEC-08, MC-PAY-001 (CBE opaque receipt id; manual fallback only, no FT derivation).

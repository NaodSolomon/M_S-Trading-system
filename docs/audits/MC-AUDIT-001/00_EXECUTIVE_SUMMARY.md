# MC-AUDIT-001: executive summary

Audit of receipt recognition and payment verification at commit `9bc8c6e` (branch `work/mc-integration-006c`), 14 December 2026. Investigation only: no application file was changed.

## The short answer

The OCR engine is not the weak part. On the 12 new screenshots it read the amount and the status correctly in 12 of 12 and the reference in 9 of 11 (11 of 11 at a smaller image size). The values are lost afterwards, in our own code:

1. **The text parser** only understands label/value rows. Receipts written as a sentence lose their amount, reference and status (AUD-07, AUD-08, AUD-09). A tolerant test parser recovered 12 of 12 amounts and statuses from the same OCR text.
2. **The conversation** treats a receipt as unreadable unless reference and amount are both found, then throws away whatever was read (AUD-10). That is why all 19 new fixtures needed manual entry.
3. **The reader** responds to an incomplete result by reading the image four more times. Those passes took 74% of the time and changed nothing in 12 of 12 (AUD-05). This is the 9 seconds.
4. **The claim** stores the enrollment fee as its amount, not what the receipt or the customer said, and is not linked to the receipt (AUD-01, MC-QA-002).

Provider and reference were 0 of 19 on the new set because the fixtures use fictional provider names and hyphenated references that production rules reject on purpose. That says nothing about CBE or telebirr.

## What is sound

- No wrong value was ever returned unflagged: 0 wrong amounts, 0 wrong statuses on the new set; 0 incorrect unflagged on the older 32 (recomputed: 14 exact, 9 safe fallback, 4 flagged, 5 rejected).
- Access cannot be granted without a merchant credit whose amount equals the fee, an open claim, and a person approving. One credit, one claim, one enrollment, one entitlement, enforced by the database.
- Device requests are signed, fresh and replay-protected. Receipt files are never stored. The reader runs in a killable child process.
- `npm run verify`: 303 passed, 2 skipped, 0 failed.

## What must be fixed before launch

| | Finding | Why it matters |
|---|---|---|
| AUD-01 | Claim loses the receipt's amount, receiver and status | The reviewer cannot see an underpayment, overpayment or wrong beneficiary |
| AUD-02 | Statement approval records the fee as money received | Records can show amounts that never arrived |
| AUD-03 | Nothing proves the claimant paid (copied receipt) | First claimant wins if automatic matching is ever on |
| AUD-04 | SMS sender cannot be verified by the server | An SMS credit is a hint, not proof |
| AUD-17 | CBE credits have no reference; hand-linking by amount when every payment is 3,000 or 3,300 | Wrong links at campaign volume |
| AUD-22 | Genuine CBE and telebirr recognition never measured | Accuracy is unknown |
| AUD-05 | Five OCR passes per unrecognised screenshot | 4x slower than needed; bursts time out |

## Capacity

Measured on this laptop, one OCR slot handles about 8 unrecognised screenshots a minute (8.6 s each), about 70 before the 10-minute waiting limit. Removing the redundant passes brings a screenshot to about 2 s. Two slots doubled throughput in a 2-CPU, 4 GB container at about 340 MB each. The average campaign load (about 15 receipts an hour for 5,000 enrollments) is trivial; promotion bursts are the risk. The VPS has not been bought, so its speed is unknown.

## Recommendation

Keep the current OCR architecture. Do the **balanced** package set in [14_CORRECTIVE_DEVELOPMENT_ROADMAP.md](14_CORRECTIVE_DEVELOPMENT_ROADMAP.md): claim data integrity first, then parser and single-pass reading, then the confirmation experience, with genuine samples collected in parallel. About 15 engineering days, plus 1 to 2 days per provider once genuine samples exist. No new OCR engine is justified by the evidence.

Decisions needed from you are in [15_OWNER_DECISIONS_REQUIRED.md](15_OWNER_DECISIONS_REQUIRED.md). What this audit could not establish is in [16_AUDIT_VERIFICATION_AND_LIMITATIONS.md](16_AUDIT_VERIFICATION_AND_LIMITATIONS.md).

# MC-INTEGRATION-006C — receipt extraction on the 19 eligible fictional fixtures (WO-M136)

Real isolated reader (English OCR model, tesseract.js; pdf.js text layer; jsQR), as run by `npm run qa:interactive -- --all`. Fictional specimens only; this says nothing about genuine CBE/telebirr accuracy.

## Layers (English run; the Amharic run read the same bytes with identical extraction)

| Layer | Result |
|---|---|
| 1. Provider classification | **0/19** — LAB BANK / LAB WALLET are not supported providers (expected; no production bypass added, MC-QA-001) |
| 2. OCR / text extraction | 19/19 readable (7 PDF: 6 text layer + 1 image-only; 12 PNG OCR) |
| 3a. Reference | **0/19** — every fixture reference contains hyphens (`QA-B-C01-A`), which the reference pattern and normalization reject by design (D02/D03) |
| 3b. Principal amount | **13/19 exact, 0 wrong**, 6 not extracted (before 006C fixes: 2/19) |
| 3c. Status | 15/19 extracted (incl. the FAILED receipt as `failed`); none wrong |
| 4. Customer correction | 18/19 typed the reference manually (printed form rejected first, then QA encoding); 1/19 could not (reference omitted on the receipt) |
| 5. Financial reconciliation | simulated reviewer on trusted device events + mock ledger: see `scenario-results-en.md` / `scenario-results-am.md` |
| 6. Test entitlement | 6 simulated entitlements (mock invites) in each language; 0 real invitations |

Incorrect unflagged values: **0** (no extracted amount, status or reference disagreed with the receipt).

Reader time (wall, isolated child, this laptop): median 5823 ms, max 10686 ms (PNG OCR with retries dominates; text PDFs about 0.5 s). Amharic run: median 5866 ms.

## Root causes found (WO-M136)

- **Principal terminology (MC-REC-009, fixed):** fixtures label the amount "Principal" / "Settled principal". The parser only knew "amount"/"you paid", and because fee/VAT/total-debit lines are present it (correctly) refused unlabeled ETB values, so no amount was read. "Principal" is now a principal label.
- **Two-column layout (MC-REC-006, fixed for upright screens):** Tesseract automatic page segmentation (PSM 3) emits all labels, then all values; the parser then cannot pair them. A single-column pass (PSM 4) now runs when the first pass is incomplete.
- **Remaining misses (6 PNGs):** SMS-style and app screens where OCR still splits or garbles the amount line; the customer types nothing for the amount in manual entry (the claim amount is the fee; MC-QA-002).
- **Payer suffix:** fictional payers are names (`QA-PAYER-01`), not masked account digits, so no suffix is read; the customer types the four digits.
- **Conflicting reference/provider (MC-REC-007):** no fixture in this set carries two references or a QR; covered by the 006B synthetic suite (P-tworefs, Q-provider: flagged).

## Per fixture (opaque ids)

| Fixture | Type | Provider | Reference | Amount before 006C | Amount now | Status | Customer path | Reader ms |
|---|---|---|---|---|---|---|---|---|
| 0c19a427 | pdf | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 1231 |
| 139a2376 | png | UNSUPPORTED | not extracted | no | exact | completed | no reference on receipt | 7703 |
| 373ea615 | pdf | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 529 |
| 4878987b | png | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 5225 |
| 584d7bef | png | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 5793 |
| 5b5ed519 | png | UNSUPPORTED | not extracted | no | not extracted | - | manual reference | 10470 |
| 688bd5e2 | pdf | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 506 |
| 7be36965 | pdf | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 505 |
| 864cdb63 | pdf | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 2886 |
| 874bd14e | png | UNSUPPORTED | not extracted | yes | exact | - | manual reference | 10145 |
| 93503218 | png | UNSUPPORTED | not extracted | no | not extracted | failed | manual reference | 9623 |
| a2c1556b | pdf | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 574 |
| ada2f70b | png | UNSUPPORTED | not extracted | no | not extracted | - | manual reference | 10686 |
| ce2382db | pdf | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 511 |
| d9d9bb0a | png | UNSUPPORTED | not extracted | no | not extracted | completed | manual reference | 8459 |
| e3ef244d | png | UNSUPPORTED | not extracted | no | not extracted | completed | manual reference | 9255 |
| e4c49f2e | png | UNSUPPORTED | not extracted | yes | exact | - | manual reference | 9930 |
| ead5cbd9 | png | UNSUPPORTED | not extracted | no | not extracted | completed | manual reference | 8212 |
| f47827b5 | png | UNSUPPORTED | not extracted | no | exact | completed | manual reference | 5823 |

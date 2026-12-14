# 4. Provider and field extraction

Source: `packages/domain/src/index.ts` lines 127-295 (`extractReceiptDetails` and helpers) and `services/receipt-processor/reader.mjs` lines 32-72 (`permittedFields`, `combine`). Every pattern is marked provisional in the code: none was written from a genuine receipt.

## Four separate results (as the work order asks)

| Layer | New fictional set (19) | Meaning |
|---|---|---|
| 1. OCR text on fictional documents | Amount and status correct in the text of all 12 screenshots; reference correct in 9 of 11 printed (11 of 11 at half size). Text PDFs are exact | The engine reads these documents |
| 2. Generic field extraction | Amount 13 of 19; status 15 of 19; reference 0; none wrong | The parser loses values the engine read |
| 3. Production provider classification | 0 of 19 | Correct refusal: "LAB BANK" and "LAB WALLET" are not CBE or telebirr |
| 4. Actual CBE or telebirr recognition | **NOT TESTED** | `private-evidence/payment-samples/` is empty |

## Provider identification

`extractReceiptDetails` lines 272-276.

| Signal | Rule |
|---|---|
| CBE | the word `CBE`, or "commercial bank of ethiopia" |
| telebirr | "telebirr", "tele birr", "ethio telecom" |
| Both present | telebirr, unless a CBE "FT" reference is also present (a CBE transfer to a telebirr wallet) |
| Neither | no provider; the customer's button choice is kept |

In the conversation the printed provider overrides the button the customer tapped (`applyOutcome`, customer.ts line 500). Nothing checks the provider against a logo, a layout or a sender. There is no list of supported document structures: any text containing the keyword qualifies.

## Reference

Lines 157-160, 223-233, and `normalizeReference` lines 12-15.

| Rule | Detail |
|---|---|
| Accepted shape | 6 to 32 letters or digits after removing spaces and upper-casing. Any other character rejects the whole value; nothing is stripped |
| CBE | `FT` followed by 10 letters or digits with at least one digit, found anywhere in the text |
| Labelled | After "transaction id / number / no / ref", "reference (no / number / id)", "ref (no)", "txn id / no / ref", "receipt no / number", optionally followed by `:` `#` `.`; the value must come immediately, or be alone on the next line, and contain a digit |
| Priority | CBE receipt: the FT reference; otherwise the labelled value; otherwise an FT reference |
| Two different FT references | `conflict` (reader.mjs line 69) |
| QR and text disagree | `conflict`, except differences that are only O/0 or I/L/1, where the QR value is taken |
| OCR-only reference | Re-read three times; flagged `uncertain` if the readings differ or it contains O, I or L. Never auto-corrected |

**Intentional restrictions:** the letter-and-digit shape, the refusal to strip characters, the refusal to derive anything from a CBE receipt-link token (`RCPTX` placeholders can never be typed or matched). These protect exact matching and should stay.

**Actual defects:**

- A reference stated in a sentence ("Your transaction number is X", "The transaction reference is X") is not read, whatever its format (AUD-08). Confirmed with an invented alphanumeric reference.
- Wrapping: a reference split across two lines by OCR is not rejoined. Not observed in the fixtures; noted from the code.
- Only FT references are counted for the "two references" conflict; two labelled telebirr-style references would silently give the first.

**Unresolved references, safe handling:** when no reference can be read, do what the code does now: ask the customer to type it, match exactly, never substitute a value because a credit with a similar reference exists, never fetch a link.

## Amount

Lines 149-156, 187-221.

| Rule | Detail |
|---|---|
| Number shape | `3,000.00`, `3000`, `3,000`, `1, 100.00` (OCR space); two decimals optional; not glued to letters or digits |
| OCR repair | Letter O next to a digit becomes zero inside numbers (`3,0O0.00`). Nothing else is repaired |
| Principal label | "amount" (also "arnount", "am0unt"), "principal", "you (have) paid / sent / transferred", on the same line before the number or on the line above |
| Never principal | total, debit, charge, fee, VAT, tax, levy, disaster, risk, recovery, balance, commission, stamp, discount, penalty, cash back |
| Unlabelled amount next to ETB / Birr / Br | Counts only if no fee-type word appears anywhere in the text |
| Several candidates | Must all be equal; otherwise no amount |
| Bounds | Positive, at most 1,000,000 ETB |

It distinguishes principal from charges, total and balance correctly on every fixture: no wrong amount in either suite, including the case with 3,298.80 principal and 3,300.00 total.

**Defect (AUD-07):** a sentence such as "payment of ETB 3,300.00 has been made ... a service fee of ETB 1.00" yields nothing. This is all six missing screenshot amounts.

## Other fields

| Field | Rule | Gap |
|---|---|---|
| Currency | ETB if the amount sat next to a currency word, or the word appears anywhere | Not used downstream |
| Service charge, VAT, other charges, total debit, balance | Recognised only to exclude them | Never returned, by design (privacy) |
| Payer / recipient digits | Last 4 of a masked run (`1000****1234`) or of 8+ plain digits, assigned by the label before it or the section heading | Names are never returned. Fixtures that print names have no digits to read. R01-dense ("Payer suffix ****1234") was not extracted on the older suite |
| Recipient digits | Extracted | **Never used anywhere after storage** (AUD-01) |
| Date and time | First date-like text, as printed, not parsed | Not compared with the payment window |
| Status | completed, successful, success, failed, pending, reversed, cancelled, declined: after the word "status", or alone on a line | Lost when wrapped (AUD-09). English only |

## The six missing screenshot amounts

All six are message-style screenshots whose text includes a fee sentence. Classification per the work order's list:

| Case | Amount | Status | Reference |
|---|---|---|---|
| 5b5ed519 | E: rejected by a parser rule | E | B (one character misread), then J |
| ada2f70b | E | E | C read correctly, then J and E |
| e3ef244d | E | extracted | C, then J and E |
| 93503218 | E | extracted | C, then J and E |
| d9d9bb0a | E | extracted | C, then J and E |
| ead5cbd9 | E | extracted | C, then J and E |

Key: B present but misread by OCR; C correctly recognised in raw OCR text; E rejected by a parser rule; J unsupported by design. No case fell under A (absent from the source, except one fixture that omits the reference on purpose), D, F, G, H, I or K for the amount. For every one of the 19, the payer and recipient digits are A (the fixtures print names) and the provider is J.

The full table for all 19 is in `docs/evidence/mc-audit-001/v3-case-analysis.md`.

## What needs genuine receipts

Provider keywords and layouts; the real reference formats and where they are printed; the amount and fee wording each provider uses; whether receipts are sentences, rows or both; masked account formats; status wording; whether any needed field appears in Amharic script. Until then every rule above is a guess that happens to work on fixtures written by people who knew the rules.

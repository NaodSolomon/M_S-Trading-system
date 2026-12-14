# 5. PDF and QR processing

Source: `services/receipt-processor/reader.mjs`, `readPdf` (lines 209-272), `qrOf` (87-90), `combine` (55-72).

## PDF path

| Step | Behaviour | Measured |
|---|---|---|
| Open | pdf.js with scripts, XFA, system fonts and remote fetches disabled | |
| Page limit | More than 10 pages: refused as unsupported. **Verified** (R13-11pages) | 2 to 3 ms |
| Text layer | First 3 pages only. **Verified:** a receipt on page 2 is read (P-page2); on page 4 it is not (P-page4, safe fallback) | 11 to 136 ms |
| Has text? | 20 or more letters or digits in those pages | |
| With text | Page 1 is rendered once, only to look for a QR code. No OCR | 356 to 495 ms |
| Without text (scanned) | Each of the 3 pages is rendered (up to 3x, longest side 2400 px) and OCR'd; row pass if incomplete; reference re-check | 2.7 s for the one-page scanned fixture |
| Password-protected | `encrypted`, refused. **Verified** (R14-encrypted) | 1 ms |
| Corrupt | `malformed`. **Verified** (R14-corrupt) | 1 ms |
| Mixed text and image | Treated as text if the text layer has 20+ characters; images on the page are then not OCR'd | Not tested: no such fixture |

## Results on the seven supplied PDFs

| Case | Kind | Pages | Time | Amount | Status | Reference in text | Extracted reference |
|---|---|---|---|---|---|---|---|
| 0c19a427 | text | 2 | 473 ms | exact | exact | yes | no (hyphenated, by design) |
| 373ea615 | text | 2 | 366 ms | exact (3,298.80, not the 3,300.00 total) | exact | yes | no |
| 688bd5e2 | text | 1 | 446 ms | exact | exact | yes | no |
| 7be36965 | text | 2 | 447 ms | exact | exact | yes | no |
| a2c1556b | text | 1 | 412 ms | exact | exact | yes | no |
| ce2382db | text | 1 | 409 ms | exact | exact | yes | no |
| 864cdb63 | scanned | 1 | 2,727 ms | exact | exact | yes | no |

There is no case in this set where a PDF held the information and the reader failed to extract it, apart from the reference format that production rejects on purpose.

## Why PDFs beat screenshots

Confirmed by measurement:

- A text layer is exact: no recognition step, so no character errors and no reading-order problem.
- The supplied PDFs are label/value tables ("Principal 3,300.00 ETB"), the form the parser supports. The failing screenshots are sentences.
- Text PDFs skip OCR entirely, so they never enter the five-pass path: 0.45 s against 8.6 s.

Inference, not measured: bank-generated PDFs are likely to be more uniform than app screenshots across phones. No genuine PDF was available.

One observation on cost: for a text PDF about 90% of the time is rendering page 1 to look for a QR code. It is small in absolute terms and not worth changing.

## Are the limits appropriate?

Three pages searched, ten pages accepted. For a single payment receipt this is generous. A bank statement used as "proof" would exceed it and fall back to manual entry, which is the right outcome. Whether genuine CBE or telebirr PDFs ever put the receipt after page 3 is unknown (not tested).

## QR path

| Aspect | Behaviour |
|---|---|
| Decoder | jsQR 1.4.0 on the whole working image, normal and inverted |
| Formats | QR codes only. No Aztec, Data Matrix or barcodes |
| Size | Whatever survives scaling to at most 2400 px. No minimum is enforced; small or dense codes may not decode (not measured) |
| Screenshots | Yes |
| PDFs | Page 1 only for text PDFs; first code found across up to 3 pages for scanned PDFs |
| Several codes | The first one jsQR finds; the rest are ignored |
| Payload | Treated as text, cut to 2,000 characters, run through the same extractor as OCR text. **Never opened, fetched or followed** (verified: R17, a URL QR, yields no fields) |
| Unsupported payload | Ignored (verified: Q-unsupported) |
| Corrupt code | No decode, no error |

## Field merging

`combine(text, qr)`:

| Situation | Result |
|---|---|
| Text has a reference, QR has none | Text reference |
| QR has a reference, text has none | QR reference |
| Both, equal after treating O as 0 and I/L as 1 | **QR reference replaces the text reference** |
| Both, different | Text reference kept, `conflict` set, customer sent to manual entry |
| Provider in QR only | Used |
| Provider differs between QR and text | `conflict` |
| Amount, status, date, payer and recipient digits | Taken from the text only; a QR amount is never compared |
| Two different FT references in the text | `conflict` |

Customer input is not merged at all: a typed reference replaces everything, and manual entry discards the read values (document 6).

### Is the QR code treated as more authentic?

For the reference, yes in one narrow case: when OCR and QR differ only by look-alike characters, the QR value wins. That is a statement about which reading is more precise, and it is reasonable: a QR decode is exact, OCR is not. It is not a statement about truth. Both come from the same untrusted picture, and the code and its comments say so; nothing downstream treats a QR-sourced value differently, and no QR success shortens review.

Two gaps:

- A QR amount that contradicts the printed amount is not noticed (amounts come from the text only). Low risk, since the claim amount is the fee anyway, but it is a conflict that should be flagged once amounts are kept (AUD-01).
- When only the QR carries a reference, the customer is shown a value that is not printed where they can compare it. The confirm screen does not say where a value came from (AUD-15).

Existing conflict safeguards (reference disagreement, provider disagreement, two FT references) are correct and should be preserved.

# 11. Fixture case analysis

Two suites, reported separately. Their percentages must not be combined: the older suite was generated alongside the parser; the newer one uses fictional providers and reference formats that production refuses on purpose.

Per-case machine-readable records: `docs/evidence/mc-audit-001/v3-case-analysis.json` and `r32-case-analysis.json`. Raw OCR text, normalized text, PDF text, QR payloads and candidate values for every case are in the restricted output `private-qa/ms-trading-v3/audit-results/` (git-ignored) and are not reproduced here.

For every case the instrumented trace was checked against the production reader: **the fields matched in 19 of 19 and 29 of 29**, so the traces describe production behaviour.

## A. New audited dataset: 19 eligible files

All fictional. Expected provider: a fictional bank or wallet in every case. The held file was not read.

**Totals.** Provider 0 of 19 (unsupported by design). Reference 0 of 19 (format unsupported by design; in addition the sentence form is unsupported, and two were misread by one character). Amount 13 of 19 exact, 0 wrong. Status 15 of 19 exact, 0 wrong. Payer and recipient digits: not applicable (names are printed, not account digits). QR: none present. Conflicts: none. Overall outcome in the conversation: manual entry, 19 of 19.

| Case | Layout | Size | KB | Passes | Total ms | Amount | Status | Reference correct in OCR text | Earliest loss | Root cause |
|---|---|---|---|---|---|---|---|---|---|---|
| 0c19a427 | PDF, text layer | 2 pages | 27 | 0 | 473 | exact | exact | yes | parser, by design | reference J; provider J |
| 373ea615 | PDF, text layer | 2 pages | 13 | 0 | 366 | exact | exact | yes | parser, by design | reference J; provider J |
| 688bd5e2 | PDF, text layer | 1 page | 13 | 0 | 446 | exact | exact | yes | parser, by design | reference J; provider J |
| 7be36965 | PDF, text layer | 2 pages | 3 | 0 | 447 | exact | exact | yes | parser, by design | reference J; provider J |
| a2c1556b | PDF, text layer | 1 page | 27 | 0 | 412 | exact | exact | yes | parser, by design | reference J; provider J |
| ce2382db | PDF, text layer | 1 page | 13 | 0 | 409 | exact | exact | yes | parser, by design | reference J; provider J |
| 864cdb63 | PDF, scanned | 1 page | 159 | 2 | 2,727 | exact | exact | yes | parser, by design | reference J; provider J |
| 139a2376 | Screenshot, rows | 916 x 1717 | 1,242 | 5 | 6,930 | exact | exact | not printed | none for printed fields | reference A; provider J |
| 4878987b | Screenshot, rows | 916 x 1717 | 963 | 5 | 5,432 | exact | exact | **no, 1 character** | OCR (reference) | reference B then J; provider J |
| 584d7bef | Screenshot, rows | 916 x 1717 | 1,000 | 5 | 6,364 | exact | exact | yes | parser, by design | reference J; provider J |
| f47827b5 | Screenshot, rows | 916 x 1717 | 985 | 5 | 6,292 | exact | exact | yes | parser, by design | reference J; provider J |
| 874bd14e | Screenshot, sentence | 916 x 1717 | 1,435 | 5 | 9,370 | exact | **missing** | yes | parser | status E; reference J and E; provider J |
| e4c49f2e | Screenshot, sentence | 916 x 1717 | 1,408 | 5 | 9,922 | exact | **missing** | yes | parser | status E; reference J and E; provider J |
| 5b5ed519 | Screenshot, sentence | 916 x 1717 | 1,481 | 5 | 11,047 | **missing** | **missing** | **no, 1 character** | OCR (reference); parser (amount, status) | amount E; status E; reference B then J; provider J |
| ada2f70b | Screenshot, sentence | 916 x 1717 | 1,523 | 5 | 9,749 | **missing** | **missing** | yes | parser | amount E; status E; reference J and E; provider J |
| 93503218 | Screenshot, sentence | 916 x 1717 | 1,495 | 5 | 8,595 | **missing** | exact | yes | parser | amount E; reference J and E; provider J |
| d9d9bb0a | Screenshot, sentence | 916 x 1717 | 1,526 | 5 | 7,537 | **missing** | exact | yes | parser | amount E; reference J and E; provider J |
| e3ef244d | Screenshot, sentence | 916 x 1717 | 1,115 | 5 | 10,010 | **missing** | exact | yes | parser | amount E; reference J and E; provider J |
| ead5cbd9 | Screenshot, sentence | 916 x 1717 | 1,461 | 5 | 8,568 | **missing** | exact | yes | parser | amount E; reference J and E; provider J |

Key to root causes (work order list): A not present in the source; B present but misread by OCR; E rejected by a parser rule; J unsupported by design. For all 19, payer and recipient digits are A.

Categories: amount E is AMOUNT_PARSER (AUD-07); status E is STATUS_PARSER (AUD-09); reference E is REFERENCE_PARSER (AUD-08); reference B is OCR_MODEL_LIMITATION (AUD-16); J is PROVIDER_CLASSIFICATION and REFERENCE_PARSER by design, a TEST_FIXTURE_LIMITATION with respect to production providers. Confidence for every row: CONFIRMED (traced and reproduced), except the cause of the two misreads, which is STRONGLY SUPPORTED.

**Deliberately unsupported or degraded inputs versus defects.** Unsupported on purpose: provider names and hyphenated references (all 19); the fixture without a reference (139a2376). Genuine defects exposed: sentence-form amount (6), wrapped status (4), sentence-form reference (8, masked here by the format rule), five passes on every screenshot (12).

**Timings by stage** for each case (decode, QR, each pass split into encode and recognise, PDF text, render) are in the JSON file. Summary: screenshots 5.4 to 11.0 s with five passes each; text PDFs 0.37 to 0.47 s; the scanned PDF 2.7 s.

**Recommended corrections per group.** Sentence screenshots: AUD-07, AUD-08, AUD-09. All screenshots: AUD-05, AUD-06. Reference misreads: AUD-16. All: AUD-10 so that a read amount and status are used even when the reference is typed. Nothing should be changed to make fictional providers or hyphenated references pass.

## B. Older synthetic suite: 32 cases, recomputed

Regenerated into a scratch folder and read with the production isolated reader (the committed evidence was not overwritten).

| Classification | Count | Before 006C (reported) |
|---|---|---|
| Exact extraction | 14 | 9 |
| Flagged for customer correction | 4 | 5 |
| Safe fallback | 9 | 13 |
| Rejected as expected | 5 | 5 |
| Incorrect unflagged extraction | **0** | 0 |
| Unexpected failure | 0 | 0 |

The reported post-006C distribution is confirmed.

| Case | Class | ms | Passes | Missing or wrong against its own expectation | Note |
|---|---|---|---|---|---|
| R01-std, R02-std, R02-dense, R06, R11, R15 | Exact | 1,383 to 2,506 | 2 | none | Two-column: needs the row pass (or rows from boxes) |
| R05, R07, R08, Q-I1L, Q-unsupported | Exact | 655 to 924 | 1 | none | |
| R03, P-page2 | Exact | 340 to 899 | 0 | none | Text PDFs |
| R04 | Exact | 2,640 | 2 | none | Scanned PDF |
| R01-dense | Safe fallback | 1,570 | 2 | payer digits missing | Reference and amount are found, so the customer would still reach the confirm screen and be asked for the digits. Cause not traced to a single rule: label "Payer suffix" with a masked value; PAYER_RECIPIENT_PARSER, STRONGLY SUPPORTED |
| R09 | Safe fallback | 2,657 | 5 | none (reference absent on purpose) | Five passes for a receipt with nothing more to find |
| R12-rot | Safe fallback | 3,311 | 5 | reference, amount, payer digits | AUD-14: page mode reads the rotated page upright but in column order; rows are never tried on it |
| R12-crop | Safe fallback | 2,017 | 5 | none (reference cropped on purpose) | |
| R13-24mp | Safe fallback | 3,592 | not stored | none | 24 MP non-financial panel |
| R13-3pages, P-page4 | Safe fallback | 306 to 636 | 0 | none | Receipt beyond page 3 is not searched |
| P-twoamounts | Safe fallback | 303 | 0 | none | Two labelled amounts: none suggested |
| R17 | Safe fallback | 3,334 | 5 | none | URL QR ignored |
| R10 | Flagged | 783 | 1 | reference wrong by one character (letter O for zero), flagged `uncertain` | OCR_MODEL_LIMITATION; the customer is asked to compare |
| R16, P-tworefs, Q-provider | Flagged | 276 to 921 | 0 to 2 | flagged `conflict` as intended | |
| R13-26mp, R13-11pages, R14-text, R14-corrupt, R14-encrypted | Rejected | 0 to 456 | 0 | none | |

Two observations on the suite itself:

- "Exact" is judged against the fields each case lists. It is a fair regression check and not an accuracy rate.
- Cases R09, R12-crop and R17 show the five-pass cost on receipts where a human can see at a glance there is nothing more to read.

## New defects found by the diagnostics

AUD-05, AUD-06, AUD-07, AUD-08, AUD-09, AUD-14 and AUD-16 were found or first given a root cause here. None was corrected.

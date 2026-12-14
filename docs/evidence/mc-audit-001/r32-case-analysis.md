# MC-AUDIT-001: older 32-fixture synthetic suite, recomputed (sanitized)

Counts: EXACT EXTRACTION 14, SAFE FALLBACK 9, FLAGGED FOR CUSTOMER CORRECTION 4, REJECTED AS EXPECTED 5. Incorrect unflagged: 0. Unexpected failure: 0.

| Case | Classification | Wall (ms) | OCR passes run (ms each) | Expected fields missing | Expected fields wrong |
|---|---|---|---|---|---|
| R01-std | EXACT EXTRACTION | 2506 | page(psm3):717, rows(psm4):795 | - | - |
| R01-dense | SAFE FALLBACK | 1570 | page(psm3):606, rows(psm4):600 | payerSuffix | - |
| R02-std | EXACT EXTRACTION | 1708 | page(psm3):645, rows(psm4):767 | - | - |
| R02-dense | EXACT EXTRACTION | 1383 | page(psm3):536, rows(psm4):558 | - | - |
| R03 | EXACT EXTRACTION | 899 | none (text layer or refused) | - | - |
| R04 | EXACT EXTRACTION | 2640 | page(psm3):806, rows(psm4):803 | - | - |
| R05 | EXACT EXTRACTION | 924 | page(psm3):543 | - | - |
| R06 | EXACT EXTRACTION | 1669 | page(psm3):540, rows(psm4):577 | - | - |
| R07 | EXACT EXTRACTION | 856 | page(psm3):575 | - | - |
| R08 | EXACT EXTRACTION | 823 | page(psm3):508 | - | - |
| R09 | SAFE FALLBACK | 2657 | page(psm3):474, rows(psm4):538, rot90(psm3):577, rot270(psm3):472, rot180(psm3):487 | - | - |
| R10 | FLAGGED FOR CUSTOMER CORRECTION | 783 | page(psm3):546 | - | reference |
| R11 | EXACT EXTRACTION | 1581 | page(psm3):746, rows(psm4):640 | - | - |
| R12-rot | SAFE FALLBACK | 3311 | page(psm3):708, rows(psm4):261, rot90(psm3):879, rot270(psm3):733, rot180(psm3):873 | reference, amountMinor, payerSuffix | - |
| R12-crop | SAFE FALLBACK | 2017 | page(psm3):405, rows(psm4):356, rot90(psm3):344, rot270(psm3):331, rot180(psm3):328 | - | - |
| R13-24mp | SAFE FALLBACK | 3592 | not stored (generated at run time) | - | - |
| R13-26mp | REJECTED AS EXPECTED | 456 | not stored (generated at run time) | - | - |
| R13-3pages | SAFE FALLBACK | 636 | none (text layer or refused) | - | - |
| R13-11pages | REJECTED AS EXPECTED | 3 | none (text layer or refused) | - | - |
| R14-text | REJECTED AS EXPECTED | 0 | not stored (generated at run time) | - | - |
| R14-corrupt | REJECTED AS EXPECTED | 3 | none (text layer or refused) | - | - |
| R14-encrypted | REJECTED AS EXPECTED | 6 | none (text layer or refused) | - | - |
| R15 | EXACT EXTRACTION | 1414 | page(psm3):735, rows(psm4):773 | - | - |
| R16 | FLAGGED FOR CUSTOMER CORRECTION | 921 | page(psm3):752, rows(psm4):816 | - | - |
| R17 | SAFE FALLBACK | 3334 | page(psm3):592, rows(psm4):559, rot90(psm3):617, rot270(psm3):553, rot180(psm3):529 | - | - |
| P-page2 | EXACT EXTRACTION | 340 | none (text layer or refused) | - | - |
| P-page4 | SAFE FALLBACK | 306 | none (text layer or refused) | - | - |
| P-tworefs | FLAGGED FOR CUSTOMER CORRECTION | 276 | none (text layer or refused) | - | - |
| P-twoamounts | SAFE FALLBACK | 303 | none (text layer or refused) | - | - |
| Q-I1L | EXACT EXTRACTION | 655 | page(psm3):695 | - | - |
| Q-provider | FLAGGED FOR CUSTOMER CORRECTION | 569 | page(psm3):575 | - | - |
| Q-unsupported | EXACT EXTRACTION | 725 | page(psm3):609 | - | - |

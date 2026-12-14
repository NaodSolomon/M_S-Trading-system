# 12. Alternative architectures

## Verdict

**Retain the current architecture with targeted corrections (A), extended with spatial layout from the word boxes it already produces (D), and with provider-specific parsers once genuine samples exist (C).** Do not replace the OCR engine.

Reason, from measurement: the engine put the correct amount and status into its text for 12 of 12 new screenshots and 11 of 11 references at a suitable size. A different engine cannot improve on values that are already read correctly and then discarded by our parser and conversation. The measured losses are in code we own and are days of work to correct.

## Options A to G

| Option | Assessment | Evidence |
|---|---|---|
| **A. Retain with targeted corrections** | **Recommended, first** | AUD-05, 07, 08, 09, 10: all in our code |
| B. Retain with improved preprocessing | Not supported as a general measure | Binarisation cut the older suite from 15 to 5 complete reads. Size normalisation is the one lead (AUD-16) and needs genuine samples |
| **C. Provider-specific extraction** | **Recommended, when samples exist** | Every current pattern is provisional; nothing can be tuned without genuine receipts |
| **D. Spatial layout analysis** | **Recommended, small scope** | Rows rebuilt from pass-1 word boxes equal the second OCR pass (15 of 19) at zero extra recognition time |
| E. Multiple OCR strategies | Not recommended | The system already runs up to five; they cost 74% of the time for no gain on the new set |
| F. Partial replacement | Hold in reserve: native Tesseract in place of the WebAssembly build, only if the VPS benchmark shows a need | Not measured |
| G. Substantial redesign | Not justified | No finding points at the architecture |

## Engines and services

**Nothing in this table was installed or run in this audit, by instruction. No accuracy or speed figure is given for anything that was not measured.** Entries marked "external research" are from general knowledge and must be checked against current documentation before any decision.

| Alternative | Accuracy potential | Measured here | CPU and RAM | Latency | Deployment and maintenance | Licence | Privacy and network | Monthly cost | Fit with Node.js | Fit with 2 vCore / 4 GB | Effort | Financial-security effect |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Current: tesseract.js 7, English LSTM** | Sufficient on clean screens; unknown on genuine | Yes: text correct 12 of 12 amounts and statuses | 1 core per reader; 240 to 350 MB | 1.0 to 2.0 s per pass | Pure npm, one container | Apache-2.0 | Fully local | None | Native | Yes | None | None |
| Tesseract configuration changes (pass policy, rows from boxes, size) | Same engine, better use | Partly: see document 3 | Lower than today | About 2 s per screenshot expected after AUD-05 | Code only | Same | Local | None | Native | Yes | 1 to 2 days | None |
| Native Tesseract 5 binary | Same models, same accuracy class | No | Generally faster than WebAssembly (external research for the factor) | Not measured | Adds a system package to the container and a process call | Apache-2.0 | Local | None | Via child process | Likely yes | 2 to 3 days | None |
| OpenCV-assisted preprocessing | Helps skewed or photographed paper; unneeded for clean screenshots | No (a simple threshold was harmful) | Small | Small | Native dependency or WebAssembly build | Apache-2.0 | Local | None | Bindings exist (external research for maintenance status) | Yes | 3 to 5 days | None |
| PaddleOCR | Strong reputation on scene text and layouts (external research) | No | Python runtime; memory and CPU need verification for this VPS | Not measured | Second runtime, model files, separate service | Apache-2.0 (verify models) | Local | None | Separate service over a local socket | Unverified | 1 to 2 weeks | None |
| EasyOCR | Reasonable; includes many scripts (verify Amharic support) | No | PyTorch on CPU is heavy (external research) | Not measured; generally slower on CPU | Second runtime | Apache-2.0 (verify) | Local | None | Separate service | Doubtful without measurement | 1 to 2 weeks | None |
| Provider-specific document parsers | High, for known layouts | No (no samples) | None extra | None extra | Rules to maintain per provider and layout version | Ours | Local | None | Native | Yes | 1 to 2 days per provider after samples | Positive: tighter validation of reference shape per provider |
| Spatial word-box extraction | Fixes label/value order without a second pass | Yes: 15 of 19, equal to the second pass | None extra | Saves one pass | Code only | Ours | Local | None | Native | Yes | 1 day | None |
| PDF-first guidance ("send the PDF if you have one") | Text PDFs were exact and 20x faster | Yes: 6 of 6 text PDFs exact at 0.4 s | Lowest | Lowest | Wording only | n/a | Local | None | n/a | Yes | Wording approval | None; a PDF is still untrusted |
| Hybrid local OCR (two engines voting) | Marginal for clean screens | No | Double | Double | Two engines | Mixed | Local | None | Complex | Tight | Weeks | None |
| External document-intelligence services (cloud OCR or form extraction) | High on general documents | No, and uploading receipts externally is not authorized | None locally | Network round trip | API keys, quotas, vendor dependency | Commercial | **Receipts leave the system; needs explicit consent and a privacy decision** | Per-page pricing (external research); not within a 15 USD budget at burst volumes without checking | HTTP | n/a | 2 to 4 days | Adds a third party to the payment-evidence path |

## Why not a "better AI" engine now

1. The owner's preference is economical and reliable. The present engine costs nothing, runs offline, and is not the measured bottleneck in accuracy.
2. Any engine returns text. The parser and the conversation would discard the same values tomorrow.
3. Heavier engines need a second runtime and more memory on a 4 GB machine shared with nothing else to spare; none has been measured there.
4. An external service breaks the "receipts never leave" property and needs a privacy decision.

## When to revisit

Reopen the engine question only if, **after** the corrections in packages A, B and C and **on genuine receipts**, the raw OCR text itself is wrong often enough to matter: for example more than a few percent of references with a character error that the flagging does not catch, or needed fields printed in Amharic script. The diagnostics in this folder measure exactly that (layer A in document 10), so the decision can be made on evidence.

## Financial security

None of the alternatives changes the security position. Better reading makes entering a claim easier for honest customers and for someone holding a copied receipt alike. Authenticity and ownership are decided elsewhere (document 8).

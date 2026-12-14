# Evidence index

## Audit documents (`docs/audits/MC-AUDIT-001/`)

| File | Contents |
|---|---|
| `00_EXECUTIVE_SUMMARY.md` | Main findings and recommendation |
| `01_SOURCE_CODE_INVENTORY.md`, `source-inventory.json` | 41 files, 6,306 lines, by pipeline step |
| `02_ARCHITECTURE_AND_DATA_FLOW.md` | Flow diagram, boundaries, field lineage |
| `03_OCR_AND_IMAGE_PREPROCESSING.md` | Pipeline, engine facts, experiments |
| `04_PROVIDER_AND_FIELD_EXTRACTION.md` | Parser rules, the six missing amounts |
| `05_PDF_AND_QR_PROCESSING.md` | PDF and QR paths, merging |
| `06_PAYMENT_CLAIM_DATA_INTEGRITY.md` | MC-QA-002, MC-REC-008, MC-QA-003 |
| `07_SMS_AND_DEVICE_INGESTION.md` | Phone and server event path |
| `08_FINANCIAL_RECONCILIATION_AND_SECURITY.md` | Matching, guarantees, failure modes |
| `09_PERFORMANCE_AND_CAPACITY.md` | Stage timings, slots, bursts, VPS plan |
| `10_TEST_INFRASTRUCTURE_AND_INDEPENDENCE.md` | What the tests prove; proposed method |
| `11_FIXTURE_CASE_ANALYSIS.md` | Both suites, case by case |
| `12_ALTERNATIVE_ARCHITECTURES.md` | Options and comparison |
| `13_FINDINGS_REGISTER.md`, `findings.json` | 26 findings |
| `14_CORRECTIVE_DEVELOPMENT_ROADMAP.md` | Packages A to G, three strategies |
| `15_OWNER_DECISIONS_REQUIRED.md` | 19 decisions |
| `16_AUDIT_VERIFICATION_AND_LIMITATIONS.md` | Commands, results, gaps |
| `metrics.json` | All measured numbers |

## Diagnostic scripts (`docs/audits/MC-AUDIT-001/diagnostics/`)

Audit only. They read production code and never change it. None is imported by the application or run by `npm test`.

| Script | Purpose | Output |
|---|---|---|
| `stage-profile.mjs` | Times and records each reader step per file; checks the trace against the production reader | Restricted JSON (contains OCR text) |
| `ocr-experiments.mjs` | Segmentation modes, rows from word boxes, sizes, threshold, simulated Telegram photos, tolerant parser | Restricted JSON |
| `encode-cost.mjs` | Cost of the per-pass PNG re-encode | Console |
| `parser-probe.mjs` | Production parser on invented wordings | Console |
| `capacity.mjs` | Cold start, per-job time, CPU and memory for 1 or 2 reader slots | JSON |
| `claim-integrity.audit.ts`, `vitest.audit.config.ts` | 12 reproductions against the real Worker | Test report |
| `sanitize.mjs` | Builds the committed evidence and `metrics.json` from the restricted output | Files below |
| `build-register.mjs`, `build-inventory.mjs` | Build documents 13 and 1 and their JSON | |

## Sanitized evidence (`docs/evidence/mc-audit-001/`)

Opaque ids, timings, field names, right/wrong flags. No OCR text, references, run ids or expected outcomes.

| File | Supports |
|---|---|
| `verify-full.txt` | `npm run verify` at the end of the audit |
| `fixture-integrity.txt` | `npm run qa:fixtures` |
| `acceptance-32-run.txt` | Older suite recomputed |
| `r32-case-analysis.md`, `.json` | Older suite per case, with passes run |
| `v3-case-analysis.md`, `.json` | New set per case: passes, per-pass encode and recognise time, confidence, fields, root causes |
| `ocr-experiments-summary.json` | Variant totals for both sets |
| `parser-probe.txt` | AUD-07, AUD-08, AUD-09 |
| `claim-integrity-run.txt` | AUD-01, 02, 03, 10, 11, 12, 13, 18 |
| `capacity-summary.json` | Slots, throughput, memory, laptop and container |

## Restricted output (`private-qa/ms-trading-v3/audit-results/`, git-ignored, not committed)

| File | Contents |
|---|---|
| `stage-profile-v3.json`, `stage-profile-r32.json` | Raw OCR text of every pass, PDF text layers, fields per pass |
| `ocr-experiments-v3.json`, `ocr-experiments-r32.json` | OCR text per variant; truth-based scoring for the new set |
| `capacity-*.json` | Per-file timings |

## Finding to evidence

| Findings | Evidence |
|---|---|
| AUD-01, 02, 03, 10, 11, 12, 13, 18 | `claim-integrity-run.txt`; reproduce with the vitest audit config |
| AUD-05, 06, 14 | `v3-case-analysis.json`, `r32-case-analysis.md`, `metrics.json` |
| AUD-07, 08, 09 | `parser-probe.txt`, `ocr-experiments-summary.json`, `v3-case-analysis.md` |
| AUD-15, 16, 26 | `ocr-experiments-summary.json`, `v3-case-analysis.json` |
| AUD-19 | `capacity-summary.json`, document 9 |
| AUD-04, 17, 24, 25 | Source reading with the line ranges in the register; existing tests named there |
| AUD-20, 21 | `tests/qa/policy.ts`, `tests/qa/harness.ts`, `services/receipt-processor/fixtures.mjs`; document 10 |
| AUD-22, 23 | Absence of samples: `private-evidence/payment-samples/` is empty |

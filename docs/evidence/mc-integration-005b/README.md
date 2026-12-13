# MC-INTEGRATION-005B evidence index

Everything here is **synthetic**: mock Telegram, generated receipts marked "SYNTHETIC TEST FIXTURE", local databases. No real customer, payment, receipt, Telegram chat or email is involved. Nothing here is live acceptance evidence.

| Required evidence | File |
|---|---|
| Complete English conversation | `transcript-en.md` |
| Complete Amharic conversation | `transcript-am.md` |
| Bilingual welcome | first step of both transcripts; `affiliate-and-questionnaire.md` step 1 |
| Language switching (mid-flow `/language`, menu button) | `transcript-en.md` from "sends `/language` mid-flow"; `affiliate-and-questionnaire.md` step 4 |
| Affiliate link persistence through language selection | `affiliate-and-questionnaire.md` steps 1–5 (database state after each step) |
| Direct-entry questionnaire (two buttons, no price before the answer) | `affiliate-and-questionnaire.md` steps 6–7; both transcripts |
| Button navigation | both transcripts (every step is a button press except typed values) |
| Screenshot recognition | transcripts ("sends a clear synthetic screenshot"); `workerd-receipt-demo-en-screenshot.txt` (real workerd + real processor) |
| PDF extraction | `workerd-receipt-demo-am-pdf.txt` (Amharic, real workerd + processor) |
| QR recognition and OCR/QR disagreement | transcripts ("screenshot whose QR disagrees") |
| Receipt correction | transcripts ("Edit Details" → Amount 2,500 → Confirm → amount-mismatch message → corrected to 3,000 → claim) |
| Error recovery | transcripts (protected PDF, QR conflict, `hello` typed instead of a button) |
| Performance | `receipt-benchmark.json` (summary below) |
| Temporary file cleanup | section below |
| Automated test results | `verify-run1.txt` (full pipeline), `vitest-run2.txt`, `vitest-run3.txt` |
| Smoke test (isolated Worker on 8796) | `smoke-isolated-8796.txt` |
| Independent analytics check (267 values, fresh isolated DB on 8798, 005B code) | `analytics-check.json` |
| Updated live checklist | `docs/runbooks/telegram-local-testing.md` section 3 (L1–L36, all NOT RUN) |

## Performance (synthetic fixtures, 5 runs each)

Machine: i7-12700H, 16 GB RAM, Node 22.19, Windows 11, other projects open. One reader, jobs in sequence (as the processor runs).

| Fixture | Size | Median | Max | CPU (median) | Outcome |
|---|---|---|---|---|---|
| PNG screenshot (CBE, with QR) | 89 KB | 821 ms | 837 ms | 890 ms | 8 fields |
| JPEG (telebirr) | 43 KB | 642 ms | 655 ms | 687 ms | 5 fields |
| Compressed photo (45 %) | 15 KB | 691 ms | 771 ms | 749 ms | 5 fields |
| Rotated photo (90°) | 98 KB | 2,876 ms | 3,036 ms | 2,923 ms | 8 fields |
| PDF with text layer + QR | 21 KB | 314 ms | 472 ms | 469 ms | 8 fields |
| Scanned PDF (OCR) | 44 KB | 724 ms | 777 ms | 734 ms | 5 fields |
| Password-protected PDF | 21 KB | 1 ms | 2 ms | 0 ms | refused (`encrypted`) |

Reader startup 1,127 ms; restart 1,052 ms; 5 receipts in a row 5,210 ms; timeout path returns in 408 ms and the reader keeps working. Memory: 114 MB before loading, 276 MB peak. Install size about 135 MB.

End to end through the real local Worker (workerd) and the processor: English screenshot, details shown 3.1 s after upload; Amharic PDF, 1.1 s.

Real receipts may be slower or read worse: only synthetic layouts were measured (MC-REC-003).

## Temporary file cleanup

- The processor holds each file in memory only. It writes nothing to disk (no temp files in `reader.mjs` or `server.mjs`).
- The Worker passes the file bytes from Telegram to the processor and stores none. The `receipt_jobs` table has no BLOB column; only the permitted fields are stored (provider, reference, amount, account suffixes, status, date, QR reference, conflict flag).
- Finished, failed and cancelled jobs are deleted after 7 days by the scheduled sweep.
- Test: `tests/e2e/telegram-native.test.ts`, "only permitted fields are stored; no file bytes are kept; old jobs are deleted after 7 days" (passes).
- Not covered: copies Telegram itself keeps. The bot cannot delete those and does not promise to.

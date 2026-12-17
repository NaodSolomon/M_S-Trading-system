# MC-037 evidence (non-sensitive)

| File | What | Real or mocked |
|---|---|---|
| `test-summary.md` | baseline vs final `npm run verify` | local; external services mocked |
| `local-extraction-benchmark.md` | `scripts/receipt-benchmark.mjs` summary for the 4 genuine samples, engines `native` and `tesseract` (counts only, no names or values; documents D01–D04) | **real local** reading; no paid engine |
| `processor-overhead-mocked.json` | page count and router overhead per job on the genuine file sizes | real local CPU; **Mistral mocked (0 ms)** |
| `processor-overhead-mocked.script.mjs` | the script; takes the three private file paths as arguments | – |

Not here, by design: the genuine files, their values, the private ground truth and per-document results (kept in a private scratch folder, outside the repository), and any Mistral result on a genuine file (not authorized; see the report, section 7).

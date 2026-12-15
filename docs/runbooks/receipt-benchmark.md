# Receipt recognition benchmark (MC-INTEGRATION-007D, accounting and diagnostics revised in 007F)

`scripts/receipt-benchmark.mjs` (`npm run receipt:benchmark -- ...`) is standalone:

- It takes a receipt folder and a **separate** ground-truth file.
- It never loads the Worker, D1, Telegram, the Android receiver or reconciliation, so it cannot create a financial or enrollment record (a test walks its import graph).
- Paid engines need `--allow-paid` and print an estimate first. Steps for a paid run, including the privacy checkpoint: `docs/runbooks/mistral-ocr-acceptance.md`.

## Engines

| Engine | What runs | Cost |
|---|---|---|
| `native` | PDF text layer only (images skipped) | free |
| `tesseract`, `paddle`, `hybrid` | The processor's local reader with that engine. `paddle`/`hybrid` need the PaddleOCR environment: set `PADDLE_PYTHON` and `PADDLE_MODELS`, for example to the 007C worktree's `services\receipt-processor\paddle\.venv\Scripts\python.exe` and `...\paddle\models` | free (CPU) |
| `mistral` | Managed OCR for every document | paid |
| `routed` | The production routing since 007E: **Mistral first for every document**. Then quality recovery from the PDF text layer or `--local-engine` (default tesseract) when the reply is incomplete, or a full local fallback when Mistral fails. No cache, so every document is measured on its own | paid (same requests as `mistral`) |

## Ground truth

`--init-truth` writes `ground-truth.template.json` with one entry per file and every value null. Fill it from the documents themselves:

| Field | Form |
|---|---|
| `provider` | `cbe` or `telebirr` |
| `reference` | Exactly as printed (upper case) |
| `amountMinor` | Principal in cents: 3,000.00 ETB = `300000` |
| `currency` | `ETB` (any other currency: its code, scored as "foreign") |
| `receiverSuffix` | Last 4 digits shown |
| `date` | `YYYY-MM-DD` |
| `time` | `HH:MM` (24 h) |
| `status` | Lower case |

- `transaction`: give the **same id** to every document of one payment (screenshot + invoice).
- Leave a value `null` when the document does not show it: it is then scored `not_in_truth`, and it counts neither for nor against an engine.

## Scores (per engine; also per unique transaction)

| Column | Meaning |
|---|---|
| Ref (any) | The reference read equals the truth (flagged or not) |
| Ref (confident) | Equal **and** not flagged uncertain or conflict: what can skip manual entry |
| Principal, Currency, Provider, Receiver, Date, Time, Status | `correct/of`, followed by `(m missing, w wrong)`. **missing** means the document shows the field but the engine returned none; **a failed read misses every visible field** (007F: it is no longer "not in truth"). **wrong** means a different value. Documents whose truth is null are left out of `of`. Currency (007F): every engine reports the processor's currency evidence (`ETB`, `foreign`, `conflict`, `unclear`) |
| Failed reads | Documents the engine could not read at all (for `mistral`: the request failed, for example a 401) |
| Missing crit. | Critical fields (reference, principal, provider, receiver) not returned |
| Flagged | Documents whose reference was flagged (the customer types it) |
| **Confidently wrong** | A critical field returned, **not** flagged, and wrong. Must stay 0 |
| Median / P95 ms (n) | Per-document latency. P95 of fewer than 20 documents is close to the maximum and is labelled so |
| Requests, Retries, Pages | Managed engines only (`-` for local engines). Counted per document from the run budget, so nothing is counted twice. Pages show what Mistral reported; `N (k estimated)` when it reported none (a PDF is then estimated at the page cap, 3). The estimate is this program's, not the bill |
| Routes | `routed` only. Since 007F (D-89) the route names where the final fields came from (managed / managed_cached / quality_recovery / local_native_fallback / local_ocr_fallback), and **manual_review means exactly that the customer will type the reference** (no unflagged, unconflicted reference). The `mistral` row never includes a local result: a failed request is an error there |

Under the table (007F):

- **Managed usage (engine)** and **(whole run)**: `N request(s) sent (a answered, r refused before processing, u unknown outcome)`, measured and estimated pages, estimated $. *Answered* = Mistral replied with JSON; *refused before processing* = 4xx/429, not billed; *unknown outcome* = timeout or dropped connection, counted at its estimate because it may have been billed. Requests stopped by `--max-requests` / `--max-spend` are listed separately and were never sent.
- **Stages (routed)**: Mistral attempted / cached / answered / validated, its failure categories, **which Mistral fields survived into the final result**, recovery and fallback, completeness, missing fields, reasons and currency. A manual-review result no longer hides what Mistral read.
- **What the Worker would do (routed)**: `submit_reference` (the claim is created with that reference; it still waits for independent receiving evidence and review) or `ask_reference` (the customer types it). The benchmark itself never reconciles or approves anything.

## Outputs

| File | Holds |
|---|---|
| `results.private.json` | Every field, note and the validated annotation per document. Private: `--out` must be under `private-qa\` or `private-evidence\` (git-ignored) or outside the repository |
| `summary.json`, `summary.md` | Counts and rates only, documents named `D01`…; safe to share |

## Development set and holdout (WO-007D-18)

**Development set** (`private-qa\genuine\inputs`): 11 documents but **7 transactions** (3 CBE PDFs; 4 telebirr screenshots and their 4 invoices).

- It was used to find and fix the 007D parser defects, so its scores are optimistic. Report them per transaction as well as per document.
- Targets: 11/11 references, 11/11 principals, correct dates where printed, the provider where evidenced, **0 confidently wrong**, and 0 approvals from extraction alone. These are targets, not results; the paid run is the owner's.

**Holdout set** (to collect; never used for tuning):

1. At least 20 **new** transactions, never shown to the developer: CBE PDFs, CBE app screenshots, telebirr screenshots and invoices, from **different** payers and phones, light and dark mode, some photographed or forwarded (compressed).
2. Store them in `private-qa\holdout\inputs` with a truth file written by someone other than the developer **before** any engine runs.
3. Run once, with the engines and settings frozen (record the commit and `summary.json`). No parser change may be justified by a holdout document; a fix needs new development documents.
4. Accept for production only if **confidently wrong = 0**. Report reference and principal rates with the sample size: 20 transactions cannot demonstrate 95%. State the exact counts.
5. After a fix, re-run on a **fresh** holdout. The old one has become development data.

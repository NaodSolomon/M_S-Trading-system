# Receipt acceptance testing (WO-109/110): DEFERRED BY OWNER

**Status: DEFERRED BY OWNER (MC-INTEGRATION-006A, 2026-12-14).** The owner moved the comprehensive receipt screenshot, PDF and QR acceptance to the next batch. Nothing in this runbook has been run. It is not "failed" and not "passed".

The specification for that batch is `MS_Trading_Receipt_Test_Prompts_Revised.pdf`. It will be supplied then and is not in the repository yet. When it arrives, its test list replaces section 3 below wherever they differ.

## 1. What still runs today (unchanged)

The existing receipt tests stay in the normal pipeline (`npm run verify`). Nothing was removed or switched off:

- `tests/unit/receipt-extraction.test.ts`: OCR, PDF text layer, QR, field rules on generated synthetic receipts.
- `tests/e2e/telegram-native.test.ts`: screenshot and PDF through the bot, correction, duplicates, cancellation, processor down, stale leases.
- `tests/e2e/receipt-queue.test.ts` (new in 006A): queue behaviour under a backlog, with a **mocked** reader. This is queue orchestration, not OCR throughput.

Measured so far, on **synthetic** receipts only:
- Owner's runs: 5.7 s for an English screenshot and 2.1 s for an Amharic PDF, from sending to details shown.
- Inside the Linux container (006A): 4.4 s for a screenshot and 3.2 s for a PDF (`docs/evidence/mc-integration-006a/container/README.md`).

Accuracy on genuine receipts is unknown (**MC-REC-003, open, release gate**).

## 2. Before the session (owner)

1. Read the revised specification PDF and put it in `docs/localization/` or `docs/handoff/` (owner-supplied file, unmodified).
2. Collect authorized **genuine** samples, if available, in `private-evidence/payment-samples/cbe/` and `.../telebirr/`. That folder is git-ignored: check with `git check-ignore -v private-evidence/x`. Never commit or paste them into chat. Crop balances and full account numbers where possible.
3. Start the services (one window each):
   ```powershell
   npm run dev                  # normal mock Worker, port 8787 (restart it first: see MC-ENV-003)
   npm run receipt:processor    # local reader, health http://127.0.0.1:8790/health
   ```

## 3. Continuation tasks (from the package; run when the owner authorizes)

**006B status (2026-12-14):** R1, R3, R4, R5 EXECUTED automatically on synthetic fixtures (`node services/receipt-processor/acceptance.mjs`; results `docs/evidence/mc-integration-006b/receipt-acceptance-summary.md`). R2 (owner visual check of `docs/evidence/receipt-qa/synthetic/`), R6 (manual corrections through the bot), R7-R9 (genuine evidence) and R10 (VPS throughput) are still NOT RUN.

| # | Task | How | Evidence |
|---|---|---|---|
| R1 | Generate the new synthetic image fixtures named in the revised spec | Extend `services/receipt-processor/fixtures.mjs` (generator), then `node services/receipt-processor/cli.mjs --write-fixtures <folder>` | fixture list + one image of each kind |
| R2 | Visual check of every new fixture by the owner | Open the folder; confirm each looks like the intended layout and is marked synthetic | owner sign-off |
| R3 | Screenshot OCR acceptance | `npm run receipt:read -- <file>` per fixture, then through the bot with `npm run receipt:demo` | table: file → fields read, correct/incorrect |
| R4 | PDF acceptance (text layer and scanned) | as R3 with PDF fixtures | same table |
| R5 | QR acceptance, including OCR/QR disagreement | as R3; check that the `conflict` flag makes the bot ask for confirmation | same table |
| R6 | Manual corrections | Through the bot: Edit Details → reference / amount, then Confirm | transcript |
| R7 | Genuine CBE samples | `npm run receipt:read -- <private file>` only. Results go to the private folder; only anonymized field accuracy (✔/✘ per field) goes in the report | anonymized table |
| R8 | Genuine Telebirr samples | as R7 | anonymized table |
| R9 | Genuine payer evidence vs merchant credit | Pair each genuine receipt with the merchant phone's SMS for the same transfer; check payer digits and amount | anonymized table; closes part of AND-17 |
| R10 | Throughput on production-equivalent hardware | On the OVHcloud VPS-1 after it is authorized: `npm run receipt:bench` (or `node services/receipt-processor/load.mjs`) | measured jobs per minute and memory |

## 4. Rules for that session

- Receipt recognition is data-entry help only. A perfect read still never approves a payment. Approval needs the merchant credit and the payer check.
- Do not report a test as passed unless it was run. Keep synthetic and genuine results in separate tables.
- If OCR accuracy on genuine receipts is poor, the manual-entry path is the fallback. It already works and is tested.

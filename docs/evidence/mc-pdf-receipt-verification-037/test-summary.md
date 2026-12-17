# MC-037 test summary

All runs on the local Windows development machine, Node 22.19.0, `npm run verify` (secrets check, l10n check, lint, typecheck, vitest, Worker `wrangler deploy --dry-run`). In-memory SQLite stand-in for D1; Mistral, Telegram, CBE, email and the merchant phone mocked. No live service was called.

| Run | Commit | Test files | Tests passed | Failed | Skipped | Worker dry run |
|---|---|---|---|---|---|---|
| Baseline | `b0569fd` | 90 passed, 1 skipped | 1,349 | 0 | 2 (known) | 1,460.40 KiB / gzip 324.09 KiB |
| After the 037 code, before the expectation update | `a201505` | 90 passed, 1 failed, 1 skipped | 1,372 | 1 (`receipt-benchmark.test.ts`: page estimate 4 → 2, intended) | 2 | – |
| Final | this branch | 91 passed, 1 skipped | 1,373 | 0 | 2 (same) | 1,461.00 KiB / gzip 324.32 KiB |

New tests (24): `tests/unit/pdf-receipt-037.test.ts` (17); `tests/e2e/mistral-led-021.test.ts`, block "037 PDF receipts" (6); `tests/e2e/cbe-mode-033.test.ts`, block "037G manual CBE" (1).

Changed expectation (1): `tests/integration/receipt-benchmark.test.ts` › "no page count from Mistral": `estimated: 4` → `estimated: 2`, because a 1-page PDF is now requested as 1 page instead of the 3-page cap.

Baseline-defect confirmation: the same fictional Telebirr-invoice and two-FT inputs were run against the baseline `contract.mjs`. The invoice came back `uncertain` (`reference_label_not_transaction`); the two-FT document came back with the first FT and no conflict.

Not run here: Docker image build and in-container checks (daemon not running), real D1 (`wrangler dev`), any real provider.

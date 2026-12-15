# MC-INTEGRATION-007D: Cloud deployment security and managed document intelligence

**Classification: local synthetic MVP. Not production-ready.**

- No cloud operation, deployment, webhook change, VPS access, paid request or external upload was made.
- Every live and paid check is owner-operated.

## 1. Executive summary

**Phase A: Telegram access gate.** The Worker webhook authenticated Telegram but accepted every user; the test-user allowlist existed only in the local polling bridge. A cloud staging bot on a webhook would therefore have been open to anyone (MC-SEC-002).

- The Worker now enforces `TELEGRAM_TEST_USER_IDS` itself, before dedupe and before any database access.
- A missing, empty or malformed list admits nobody, admins included.
- Only an exact `ENVIRONMENT=production` serves everyone.
- It is delivered as an independent commit on the clean lineage: no migration, nothing from the founder preview, and staging dry run exit 0.

**Phase B: receipts.**

- The genuine development set (11 documents) exposed three parser defects, now fixed: the date was the VAT registration date, telebirr invoice tables were not understood, and `Invoice No.` was not a reference label. On that set, Tesseract now finds 7/11 references (3 unflagged CBE, 4 flagged telebirr invoices), 7/11 principals and 11/11 payment dates, up from 3 references, 3 principals and 0 correct dates.
- telebirr screenshots stay unreadable to Tesseract (their labels are lost) but are read by hybrid OCR.
- A Mistral OCR adapter (`mistral-ocr-4-1`, pinned) with a strict schema, deterministic cross-checks, prompt-injection resistance, bounded retries, budget limits and local fallback is implemented, **off by default**, and tested against mocked replies only.
- A standalone benchmark is ready for the owner's paid run, estimated at about $0.11 for the development set.

## 2–5. Commits and branch

| | |
|---|---|
| Phase A commit | `9471aa1` feat(007d-a), parent `75b7c32` |
| Phase B commit | `8d8a892` feat(007d-b), parent `9471aa1` |
| Final commit | The documentation commit after `8d8a892` (this report, the checklist, the cross-phase evidence): `git log -1` |
| Branch / worktree | `work/mc-integration-007d` / `C:\Users\naods\Documents\Projects\Masterclass-enrollment-007d` |
| Not touched | `deployment/cloudflare-staging` and its worktree, the 007C worktree and its database, the main checkout, remote D1, Telegram, VPS |

## 6. Changed files

| Area | Files |
|---|---|
| Phase A code | `apps/worker/src/core.ts`, `apps/worker/src/telegram/webhook.ts`, `apps/worker/src/access/index.ts` (type) |
| Phase A config | `apps/worker/wrangler.staging.example.jsonc` (new), `.gitignore` |
| Phase A tests | `tests/e2e/telegram-gate.test.ts` (new, 20), `tests/unit/production-config.test.ts` (+3), `tests/integration/telegram-bridge.test.ts`, `tests/e2e/device-reconciliation.test.ts` (justified in the Phase A report) |
| Phase B parser | `packages/domain/src/receipt.ts` |
| Phase B processor | `services/receipt-processor/extraction.mjs`, `mistral.mjs`, `routed.mjs`, `fields.mjs` (new); `reader.mjs`, `isolated.mjs`, `reader-child.mjs`, `server.mjs`, `Dockerfile` |
| Phase B tools | `scripts/receipt-benchmark.mjs`, `scripts/fictional-receipt.mjs` (new), `package.json` (`receipt:benchmark`) |
| Phase B deploy | `deploy/receipt-processor/compose.yaml` (per-environment env file), `processor.env.example` (managed OCR, commented out) |
| Phase B tests | `tests/unit/managed-ocr.test.ts` (34), `tests/integration/receipt-routing.test.ts` (3), `tests/integration/receipt-benchmark.test.ts` (8), `tests/unit/receipt-structured.test.ts` (+7) |
| Docs | `docs/architecture/telegram-staging-security.md`, `docs/architecture/managed-document-intelligence.md`, `docs/runbooks/cloudflare-staging-deployment.md`, `docs/runbooks/mistral-ocr-acceptance.md`, `docs/runbooks/receipt-benchmark.md`, `docs/runbooks/ovhcloud-vps-deployment.md` (§16), `docs/runbooks/telegram-local-testing.md`, `docs/reports/MC-INTEGRATION-007D-PHASE-A.md`, `docs/handoff/MS_Trading_007D_Acceptance_Checklist.docx`, registers |
| Evidence | `docs/evidence/mc-integration-007d/` (`phase-a/`, `phase-b/`, `cross-phase-review.txt`) |

## 7. Work order status

| WO | Status | Note |
|---|---|---|
| 01 Security audit | Done | Finding confirmed against the source (`telegram-staging-security.md` §1) |
| 02 Worker-level authorization | Done | `telegramGate`; fails closed; production open |
| 03 All update types | Done | message, command, text, photo, document, forward, callback, join request; before dedupe and DB |
| 04 Staging configuration | Done | Template with the specified vars; allowlist as a secret; the owner's file not modified |
| 05 Security tests (25 cases) | Done | Through the webhook route |
| 06 Phase A checkpoint | Done | Verify exit 0, dry run exit 0, own commit |
| 07 Receipt architecture audit | Done | `managed-document-intelligence.md` §1, §3 |
| 08 Recognition defects | Done for the parser | Screenshot labels: OCR-engine limit (MC-REC-021, open) |
| 09 Mistral adapter | Done (mocked) | Contract checked against Mistral's docs on 2026-12-15; `schema` vs `schema_definition` unverified (D-84) |
| 10 Structured schema | Done | `receipt-v1`, strict, minor units, suffixes only |
| 11 Prompt / injection | Done (mocked) | Adversarial tests |
| 12 Routing | Done | Native, managed, local fallback; Worker contract unchanged |
| 13 Validation / financial safety | Done | Grounding, parser cross-check, schema; Worker untouched |
| 14 Resilience | Done (mocked) | Timeout, bounded retries, disable on 401/402/model, concurrency, pages, cache |
| 15 Cost management | Done | Application counters, estimate before paid runs; provider-side limit is the owner's |
| 16 Privacy / credentials | Done; checkpoint **blocked** | Findings §6 of the architecture doc; client authorization pending |
| 17 Benchmark | Done | All 20 measures; private and summary output |
| 18 Development dataset | Partial | Local Tesseract and hybrid checks; the **paid benchmark is the owner's**; holdout strategy written; no ground-truth file yet |
| 19 Tests | Done | 52 new in Phase B |
| 20 Docker / OVH | Done locally | Image built (523 MB), in-image checks; VPS not accessed; PaddleOCR target not rebuilt |
| 21 Cross-phase review | Done | `cross-phase-review.txt` |
| 22 Final verification | Done | §8 |
| 23 Staging deployment guide | Done | `cloudflare-staging-deployment.md` |
| 24 Mistral acceptance guide | Done | `mistral-ocr-acceptance.md` |
| 25 Documentation | Done | This report and the Word checklist |

## 8. Test results (actual)

| Check | Result |
|---|---|
| `npm run verify` after Phase A (first run) | exit 1: 3 failed (SEC-05 tests with a misspelled `ENVIRONMENT`: their admin is now gated). Fixed in the tests by listing the admin; assertions unchanged |
| `npm run verify` after Phase A (final) | **exit 0**: 395 passed, 2 skipped (known opt-in), 0 failed |
| `npm run verify` during Phase B | exit 2 (typecheck error in a new test), then exit 1: 2 failed. The QA isolation policy correctly rejected the benchmark inside `services/receipt-processor` because its output path mentions `private-qa`, so it moved to `scripts/`. A new test also over-asserted. Both fixed |
| `npm run verify` after Phase B (final) | **exit 0**: secrets OK (694 files), l10n OK, lint OK, typecheck OK, **447 passed, 2 skipped, 0 failed**, Worker dry-run build OK |
| Staging dry run (template) | **exit 0**: D1 `ms-trading-enrollment-staging`, `ENVIRONMENT "test"`, every gate `"false"`, `EMAIL_MODE "mock"` |
| 32-fixture synthetic acceptance | 15 exact, 8 safe fallbacks, 4 flagged, 5 expected rejections, **0 incorrect unflagged**: identical to 007C |
| Docker (local 29.10.1) | Tesseract image built in 45 s, 523 MB. In the image: modules load; `MANAGED_OCR=mistral` without a key exits 2; an unpinned model exits 2; the reader reads the fictional specimen |
| Mocked managed-OCR tests | Pass. **These are not provider integration tests** |
| **Not executed** | Live staging (deploy, webhook, Telegram accounts); paid Mistral requests; genuine-receipt benchmark against ground truth; VPS; PaddleOCR image rebuild |
| **Blocked** | Privacy checkpoint (client authorization, training opt-out, ZDR or terms review); ground-truth file for the genuine set (owner) |

## 9. Security findings

| ID | Finding | Status |
|---|---|---|
| MC-SEC-002 | Webhook open to every Telegram user outside the bridge | Fixed (Phase A); staging check is the owner's |
| (note) | Outbound messages are not filtered: an admin left off the list still gets alerts | `/health` warns; owner keeps admins on the list |
| (note) | Rolling the Worker back to a pre-Phase-A version removes the gate | Runbook: delete the webhook first |
| (note) | The Mistral key is a new secret | Parent process only; stripped from the reader child; never logged; per environment; tests check this |
| (baseline) | `tests/unit/production-config.test.ts` (from `75b7c32`) lists the real account numbers in order to forbid them in test configs | Unchanged; not added by 007D |

## 10. Architectural decisions

- **D-79, D-80:** the gate's semantics and enforcement point.
- **D-81:** managed OCR is off by default, runs in the parent process, uses the routing above, and keeps the Worker contract unchanged.
- **D-82:** uncertainty and conflict rules for managed references.
- **D-83:** spend control (application counters at $5 per 1,000 pages, provider-side limit, no retry after a timeout).
- **D-84:** the `schema` key.

D-76..D-78 belong to the founder-preview branch and are not used here.

## 11. Decisions requiring owner approval

1. Deploy Phase A to Cloudflare staging (runbook), and set the staging secrets, including the allowlist.
2. Authorize the paid Mistral smoke test (about $0.01) and the development-set benchmark (about $0.11, within the $0.50 cap).
3. Privacy checkpoint P1–P6 (client written authorization, training opt-out, ZDR or acceptance of standard retention) **before** any genuine receipt is sent.
4. Set a provider-side spending limit in the Mistral console.
5. After the benchmark: whether to enable `MANAGED_OCR=mistral` in staging (and later production), and which local engine to keep as fallback (hybrid is recommended for telebirr screenshots).
6. Supply the ground-truth file for the 11 genuine documents (template command in the runbook), and later a holdout set never shown to the developer.

## 12. Known defects

- **MC-REC-021** (open): telebirr screenshots get no reference or amount with the default Tesseract engine. Hybrid reads them locally; managed OCR is unmeasured.
- **D-84:** the annotation schema key is unverified until the smoke test. A wrong key gives a 422 and the local fallback, never a wrong value.
- The managed request and spend counters reset when the processor restarts.
- The PaddleOCR image target was not rebuilt. Its Dockerfile copy line changed together with the default target, which was rebuilt and checked.
- Dates are reported as printed. Day-first order is assumed when the benchmark normalises `d-m-y`.

## 13. Remaining blockers

- **Genuine evidence:** no ground truth for the genuine set, and no holdout. The 95% reference / 99% amount targets cannot be measured yet.
- **Owner and client:** the privacy checkpoint, the Mistral provider limit, the staging deployment and webhook, live Telegram acceptance, and VPS access with its measured resources.
- **Earlier releases:** genuine incoming-SMS templates, payer ownership, the payment-policy decision and production signing remain open.

## 14. Owner-operated commands

- **Phase A integration and staging deployment:** `docs/runbooks/cloudflare-staging-deployment.md`. Every step is marked READ-ONLY, LOCAL or CLOUD; it starts with `git -C <staging worktree> merge --ff-only 9471aa1`.
- **Mistral acceptance:** `docs/runbooks/mistral-ocr-acceptance.md` (free key check, fictional smoke test, privacy checkpoint, benchmark, switching off, clearing the key).
- **Benchmark:** `docs/runbooks/receipt-benchmark.md`.
- **VPS:** `docs/runbooks/ovhcloud-vps-deployment.md` §16.
- **Manual checklist:** `docs/handoff/MS_Trading_007D_Acceptance_Checklist.docx` (A-01..A-09, B-01..B-15).

## 15. Deployment readiness

- **Phase A:** ready for owner-operated deployment to the dedicated staging Worker.
  - It needs the staging secrets, including `TELEGRAM_TEST_USER_IDS`, uploaded with the deploy.
  - It needs no migration (0001–0009 are already applied) and no Phase B.
- **Phase B:** deployable as a **receipt-processor-only** update; the Worker is unchanged and needs no redeploy.
  - With `MANAGED_OCR` unset it behaves as before, plus the parser fixes.
  - Turn managed OCR on only after the smoke test, the benchmark and the privacy checkpoint.

## 16. Commercial production readiness

**Not ready.**

- Genuine automatic payment approval stays disabled, and payment collection is off.
- Recognition (local or managed) never approves anything; independent receiving-side evidence and review remain required.
- Genuine receipt accuracy is unmeasured against ground truth. Live Telegram, staging, physical-device, VPS and privacy acceptance are all outstanding.

# MC-INTEGRATION-007E: Mistral-first document intelligence, fallback reliability and operational controls

**Classification: local synthetic MVP. Not production-ready.**

- Everything Mistral-related was tested with **mocked** replies and fictional or synthetic files.
- No paid request, cloud operation, webhook change, D1 change or VPS access was made.

## 1. Executive summary

The founder's decision (D-85) is implemented. When managed OCR is enabled, **Mistral reads every supported receipt first**, including native-text PDFs. The local engines (PDF text layer, Tesseract, PaddleOCR, hybrid) only:

- **recover quality:** fill fields a validated Mistral reply missed, or confirm an uncertain reference;
- **fall back:** take over when Mistral fails.

They never silently replace a value. A disagreement is a conflict and goes to manual review.

New operational controls:

- **Durable usage limits:** daily and monthly requests, pages and estimated USD, per environment. They survive restarts and are safe across processes.
- **Circuit breaker** for provider outages.
- **Administrative switch** that needs no restart.
- **Durable extraction cache and single-flight,** so one file is never paid for twice.
- **Lease guard,** so a job never runs past the Worker's lease.
- **Privacy-safe metrics.**

Compatibility and testing:

- The Worker is **byte-identical** to the independently deployable Phase A Worker (`9471aa1`), and processor results pass its strict schema on every route. A test proves recognition alone cannot create evidence, approval, allocation, commission, entitlement or access.
- Both images were built: Tesseract and PaddleOCR/hybrid.
- `npm run verify`: exit 0, 470 passed, 2 skipped.

Managed OCR **stays off by default**. Accuracy, real Mistral behaviour and the cost estimates remain to be measured by the owner.

## 2. Git

| | |
|---|---|
| Baseline | `0c0f2e8` (007D final; `work/mc-integration-007d` clean, untouched) |
| Branch / worktree | `work/mc-integration-007e` / `C:\Users\naods\Documents\Projects\Masterclass-enrollment-007e` |
| Commits | `471afd9` implementation; documentation commit after it (`git log --oneline 0c0f2e8..`) |
| Phase A Worker for staging | Still `9471aa1`. 007E changes no Worker file |
| Not touched | Cloudflare staging worktree, founder-preview worktree (007C), main checkout, remote D1, Telegram, VPS |

## 3. Work orders

| WO | Status | Evidence |
|---|---|---|
| 01 Architecture audit | Done | The only Mistral bypass was `routed.mjs`, which accepted a complete PDF text layer without a managed call. The benchmark `routed` engine, the `crossCheck` text-layer preference, the architecture doc and the runbooks followed it. Baseline: 447 passed, 2 skipped (`docs/evidence/mc-integration-007e/baseline-tests.txt`) |
| 02 Mistral-first routing | Done | `routed.mjs`; routes `managed`, `managed_cached`, `quality_recovery`, `local_native_fallback`, `local_ocr_fallback`, `manual_review`; managed-disabled processing unchanged (server uses the plain isolated reader) |
| 03 Quality-aware fallback | Done | Recovery for a missing reference, amount, provider or date, or an uncertain reference. Invalid annotations count as failures and go to fallback. `mergeRecovery` fills gaps only; a disagreement is a conflict; a managed conflict goes straight to manual review |
| 04 Durable budget | Done | `state.mjs` (node:sqlite, one file per environment, `BEGIN IMMEDIATE`). Daily and monthly requests, pages and USD. Unanswered attempts stay counted. Tested across a restart and with 4 concurrent processes |
| 05 Circuit breaker | Done | `createBreaker`: 3 outages, then a 120 s pause and one probe, doubling up to 15 min. Configuration errors disable instead. `managed-admin.mjs disable/enable` |
| 06 Duplicate protection | Done | Single-flight for concurrent identical bytes; durable cache keyed by file hash, model, schema, prompt hash, policy and page limit, per environment. 24 h, purgeable, fields only |
| 07 Observability, lease | Done | `/health` `managedOcr`: routes, outcomes, failures, circuit, usage, cache, latency (no values). Managed time capped at 47 s (refused at start otherwise); local read only if it fits in 110 s |
| 08 Hybrid OCR and Docker | Done (local Docker) | Both targets built; container proxy measurements under 2 vCPU / 4 GB (§6). VPS not accessed |
| 09 Worker compatibility, financial safety | Done | `tests/e2e/processor-worker-contract.test.ts` |
| 10 Benchmark revision | Done | `routed` engine is Mistral-first; scoring separates `missing`, `wrong` and `not_in_truth`; reports routes, Mistral-alone count and conflicts; the `mistral` row never includes local results |
| 11 Regression and adversarial tests | Done | 23 new tests; all earlier tests kept (14 earlier assertions rewritten for the new routing and budget interface, §5) |
| 12 Documentation | Done | §4 |

## 4. Changed files

| Area | Files |
|---|---|
| Processor | `services/receipt-processor/routed.mjs` (rewritten), `mistral.mjs` (breaker, admin switch, reservation interface, settings), `state.mjs` (new), `managed-admin.mjs` (new), `server.mjs`, `isolated.d.mts`, `Dockerfile` (new modules, state folder owned by UID 1000, warning flag) |
| Tools | `scripts/receipt-benchmark.mjs` |
| Deploy | `deploy/receipt-processor/compose.yaml` (named state volume, `MANAGED_OCR_STATE_DIR`), `processor.env.example` (environment, durable limits, cache, circuit) |
| Tests | `tests/unit/managed-ocr.test.ts` (45), `tests/unit/managed-state.test.ts` (new, 8), `tests/integration/receipt-routing.test.ts` (rewritten, 3), `tests/integration/receipt-benchmark.test.ts`, `tests/e2e/processor-worker-contract.test.ts` (new, 4) |
| Docs | `docs/architecture/managed-document-intelligence.md`, `docs/runbooks/mistral-ocr-acceptance.md`, `docs/runbooks/receipt-benchmark.md`, `docs/runbooks/ovhcloud-vps-deployment.md` §17, registers (MC-OCR-001..006, D-85..D-88, 7E-01..05), `docs/handoff/MS_Trading_007E_Acceptance_Checklist.docx` (supersedes 007D's), this report |
| Evidence | `docs/evidence/mc-integration-007e/` (baseline, verify, container) |

## 5. Test results (actual)

| Run | Result |
|---|---|
| Baseline at `0c0f2e8` | exit 0: 447 passed, 2 skipped |
| First run of the existing processor tests on the new code | 14 failed, all written for the old native-first order, `crossCheck`, the per-process budget or `n/a` scoring. Rewritten for D-85, not reverted |
| New-test iterations | Failures fixed during development: an empty reasons list is not sent (test expectation); one outage too many in a breaker test; spend arithmetic in a state test; a missing optional parameter in `isolated.d.mts` (type declaration); unused-variable lint errors in tests |
| **`npm run verify` after the last code edit** | **exit 0**: secrets OK (706 files), l10n OK, lint OK, typecheck OK, **470 passed, 2 skipped (known opt-in), 0 failed**, Worker dry-run build OK (`docs/evidence/mc-integration-007e/verify-full.txt`) |
| Not executed | Real Mistral (paid); genuine-receipt benchmark; VPS; Cloudflare staging |

## 6. Docker and resources (container proxy, NOT the VPS)

Run under `--cpus 2 --memory 4g --read-only --tmpfs /tmp:size=64m --pids-limit 128 --cap-drop ALL`:

- **Startup:** managed OCR on with a placeholder key and an unreachable Worker, so no job and no Mistral request.
- **Workload:** 7 synthetic or fictional receipts read twice each by the local engine, through the isolated child.

| | Default (Tesseract) | PaddleOCR / hybrid |
|---|---|---|
| Build | 45 s (cached layers), exit 0 | 16 min 40 s (Python layers rebuilt), exit 0 |
| Image size | 523 MB | 2.69 GB |
| Startup to `/health` | 1.5 s | 1.4 s |
| Idle memory / processes | 93 MiB / 11 | 90 MiB / 11 |
| 14 reads: median / max | 533 ms / 2.26 s | 894 ms / 7.5 s |
| Reader child peak RSS | 350 MB | 389 MB |
| Peak container memory (sampled) / processes | 274 MiB / 21 | 742 MiB / 45 |
| `/tmp` entries after the run | 0 | 2 empty PaddleX cache folders (0 bytes) |
| State file | Created as UID 1000, mode 600, folder 700, in the named volume | same |

Details: `docs/evidence/mc-integration-007e/container/`. Concurrency is one job per processor (unchanged). Managed requests add only base64 encoding in the parent, about 1.4 times the file size.

## 7. Architecture changes

- **Routing (D-85, D-86):** see `docs/architecture/managed-document-intelligence.md` §3.
- **Limits and cache (D-87):** see §5 of that document.
- **Breaker and admin switch (D-88):** the circuit pauses Mistral after 3 consecutive outages; operators can disable it without a restart.
- **The managed time cap** (timeout × attempts plus Retry-After at most 47 s) is now enforced at start-up, which ties managed OCR to the Worker lease.

## 8. Privacy

- Mistral-first also sends **native CBE PDFs**, which 007D kept local (MC-OCR-006). Managed OCR stays off until the privacy checkpoint P1–P6 is signed for all receipt types.
- The state file holds counters, admin switches and a cache of permitted fields and check names. It holds no images, OCR text, names or annotation. It is owner-only and per environment.
- The key still exists only in the processor's parent environment: never in the reader child, state file, logs or health output (tested).

## 9. Persistent state requirements

| Item | Requirement |
|---|---|
| Location | `MANAGED_OCR_STATE_DIR`, required with managed OCR. Container: named volume `receipt-state` at `/var/lib/receipt-processor` |
| Isolation | `MANAGED_OCR_ENVIRONMENT=local|staging|production` (required): its own file; one volume per compose project |
| Size | Small: one row per request plus cache rows (24 h). Usage rows pruned after 400 days (`managed-admin.mjs prune`) |
| Backup | Stop the processor, then copy the volume (OVH runbook §17). Losing it loses counters and cache, no payment data |
| Reconciliation | Monthly, `managed-admin.mjs status` against the Mistral console; `staleReservations` = unanswered attempts |

## 10. Cost estimates (modelled, not measured; Mistral-first includes native PDFs)

| Volume | Pages | $5 per 1,000 (budget basis) | $4 per 1,000 (published) |
|---|---|---|---|
| Fictional smoke test | 2 | $0.01 | $0.008 |
| Development set, `mistral` + `routed` | 28 | $0.14 | $0.11 |
| 5,000-enrollment campaign | ~7,800 | ~$39 | ~$31 |
| 10,000-enrollment stress | ~15,600 | ~$78 | ~$62 |

Compared with 007D, native CBE PDFs (2 pages each) are no longer free on the routed path. `MANAGED_OCR_MAX_PAGES=1` would halve their cost if the benchmark shows page 2 is never needed (not measured).

## 11. Remaining defects and limits

- **D-84:** the `schema` vs `schema_definition` question is still unverified. The first paid fictional smoke test settles it; a wrong name gives a 422 and local fallback.
- **Circuit state is in memory:** a restart closes the breaker. The durable budget still applies.
- **Cache hit lag:** the cache stores a managed result before quality recovery, so a cache hit re-runs the free local recovery.
- **MC-REC-021** (Tesseract on telebirr screenshots) is still open for local-only operation. With Mistral-first it only matters on fallback, where hybrid is recommended.
- **Unmeasured:** real Mistral accuracy, latency and actual billing.

## 12. Founder decisions

1. **F-1:** authorize the paid fictional smoke test (about $0.01) and set a provider-side spending limit in the Mistral console.
2. **F-2:** sign the privacy checkpoint P1–P6, now covering native CBE PDFs, before the development-set benchmark (about $0.14).
3. **F-3:** before any campaign, set the monthly limits (`MANAGED_OCR_MONTHLY_MAX_*`, default $10 / 2,000 pages ≈ 1,300 enrollments) and the console limit to the campaign estimate.
4. **F-4:** choose the fallback engine for staging and production. Hybrid is recommended for telebirr screenshots; it needs the PaddleOCR image and `mem_limit: 2g`.
5. **F-5:** after the benchmark, decide whether `MANAGED_OCR_MAX_PAGES=1` is enough for CBE PDFs.

## 13. Owner-operated commands

- **Smoke test, privacy checkpoint, benchmark, fallback check, admin switch, switching off:** `docs/runbooks/mistral-ocr-acceptance.md` §1–§13 (fallback check §11a, operator commands §4).
- **Benchmark details:** `docs/runbooks/receipt-benchmark.md`.
- **VPS:** `docs/runbooks/ovhcloud-vps-deployment.md` §16–17.
- **Manual checklist:** `docs/handoff/MS_Trading_007E_Acceptance_Checklist.docx`.

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-007e
node scripts/fictional-receipt.mjs private-qa\fictional
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines mistral,routed --estimate-only
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines native,tesseract,mistral,routed --allow-paid --max-requests 4 --max-spend 0.05 --out private-qa\benchmark-results\smoke
```

## 14. Worker compatibility evidence

- `git diff 9471aa1 HEAD -- apps/worker packages/contracts` is empty (asserted in a test).
- The Worker's `receiptResult` schema file and `FALLBACK_REASONS` are identical to `9471aa1` (asserted from `git show`).
- Serialized results from all six routes pass `receiptResult.safeParse`.
- End to end: a complete, unflagged result matching the fee and a receiving account creates a claim carrying the read reference and amount. It is **not approved**, and there are 0 credits, allocations, entitlements, commissions and invites.

## 15. Deployment and rollback

- **Deploy:** receipt processor only. No Worker redeploy, no migration.
  - Add the state volume (compose change) and set `MANAGED_OCR_ENVIRONMENT` in each environment's env file.
  - Managed OCR stays off until F-1 and F-2.
- **Rollback:**
  - `managed-admin.mjs disable` (immediate) or `MANAGED_OCR=off` (recreate): local OCR takes over.
  - For code, rebuild from `0c0f2e8` (007D, native-first) or earlier. The state volume can stay; older code ignores it.
  - The Phase A Worker is unaffected.

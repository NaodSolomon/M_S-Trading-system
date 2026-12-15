# MC-INTEGRATION-007F: Receipt Acceptance Corrections, Benchmark Accounting and Operational Verification

Prepared by Adulis Studio, 2026-12-15. Local development only: no paid Mistral request, no genuine receipt sent anywhere, no Cloudflare, Telegram webhook, D1 or VPS operation, nothing pushed or merged.

## 1. Executive summary

The founder's 007E acceptance runs found three problems. All three are fixed, and a fourth was found and fixed during the work:

| Defect | What the founder saw | Cause | Fix |
|---|---|---|---|
| MC-OCR-007 | Routed and fallback results: currency 0/2 | Deliberate contract limit: the processor dropped currency before the Worker contract, and the benchmark scored a field those engines could never return | Currency is now kept inside the processor (`ETB`, `foreign`, `conflict`, `unclear`). Any value other than ETB withholds the amount and flags it. The Worker contract is unchanged |
| MC-OCR-008 | `undefined request(s), undefined page(s), estimated $undefined`; 0 pages after paid requests | The summary read a field that does not exist (`budget.requests`; totals live under `.run`); routed rows read `r.pages`, which the router never returns | Usage is counted per document from the run budget: requests sent, answered, refused, unknown outcome; pages measured vs estimated |
| MC-OCR-009 | Both routed results `manual_review`, reason only `provider_unknown` | The processor called a result "complete" only with a provider; the Worker submits a claim on a usable reference alone. `provider_unknown` itself is correct for fictional banks | The route now names where the final fields came from. `manual_review` means only that the customer types the reference. Every result carries stage diagnostics that show what Mistral read |
| MC-OCR-010 (new) | — | A lost or corrupt usage ledger was silently recreated with a fresh budget; at a concurrent start a locked file was misread as corrupt | The processor now fails closed to local OCR (`MANAGED OCR OFF: state_lost / state_corrupt / state_unavailable`). An owner-only `reinit --confirm-state-loss` recovers it |

- Mistral-first (D-85) is kept, and managed OCR stays **off by default**.
- The compiled Worker bundle is byte-identical to the Phase A Worker `9471aa1`, so no Worker redeploy is needed.
- **Verification:** `npm run verify` exit 0 with 498 passed and 2 skipped, against 470 passed and 2 skipped at the 007E base.

**Classification:** ready for owner-operated re-acceptance of B-03a, B-12 and B-13. It is **not production-ready**. Genuine receipts still need the privacy checkpoint (P1–P6), and genuine automatic payment approval stays disabled.

## 2. Git

| | |
|---|---|
| Base | `ded9089` (007E docs) on `work/mc-integration-007e` |
| Branch | `work/mc-integration-007f` |
| Worktree | `C:\Users\naods\Documents\Projects\Masterclass-enrollment-007f` |
| Commits | `6613df7` implementation; `29db8a7` admin CLI errors; documentation commit follows this report (see `git log ded9089..`) |
| Not touched | 007D, 007E, founder-preview (007C) and Cloudflare staging worktrees; main checkout (only read, see §7 genuine check) |
| Phase A Worker | `9471aa1`, unchanged |

## 3. Root causes (detail)

**MC-OCR-007, currency.** I traced it through extraction, validation, routing, cache, recovery, serialization and scoring:

- `annotationToFields` read the annotated currency, but did not keep it.
- `permittedFields` (the Worker contract projection) drops anything not in the strict Worker schema.
- So every routed, local or cached result lacked currency. The standalone `mistral` engine scored it from the raw annotation, which is why only that row showed 2/2.
- This was an intentional contract limit combined with an inconsistent benchmark mapping. It was not data corruption.
- **Real risk found along the way:** a receipt printed in USD kept its amount, and nothing stopped the amount being compared with the ETB fee as if it were ETB. Fixed: the amount is now withheld whenever currency evidence is anything but ETB.

**MC-OCR-008, usage.**

- `memoryBudget()` nests its totals under `.run`, and the summary printed `budget.requests`, which is `undefined`.
- The routed rows took pages from `r.pages`, which the router never sets, which is why 0 pages showed after two paid requests.
- Timeouts and 401s were not distinguished from answered requests.

**MC-OCR-009, routes.**

- `routed.mjs` required reference, amount, provider and date before it called a result `managed`. Anything less went to `manual_review`.
- The Worker (`afterReceipt`) only needs an unflagged, unconflicted reference to submit the claim, which is always for the enrollment fee and still waits for independent evidence and review.
- Fictional receipts never show a recognised bank, so they always showed `manual_review` although the Worker would have submitted them.
- No hidden extraction or routing failure was found. `provider_unknown` was the only reason, and it was correct.

**MC-OCR-010, ledger.**

- `openState` recreated a missing file without complaint, so a lost volume or a deleted file meant a fresh budget.
- A file that failed to open crashed the processor.
- With several processors starting together, `quick_check` ran before `busy_timeout` was set, so a locked database was reported as corrupt. My concurrency test found this.

## 4. Changed files

| File | Change |
|---|---|
| `services/receipt-processor/fields.mjs` | `currencyEvidence`, `mergeCurrency`, `readerFields` (internal shape), `workerResult` (the only posted shape) |
| `services/receipt-processor/extraction.mjs` | Mistral annotation keeps currency evidence; note `currency_<x>` |
| `services/receipt-processor/reader.mjs`, `reader.d.mts` | Local reader reports currency; type `ReaderFields` |
| `services/receipt-processor/routed.mjs` | D-89 routes, `workerAction`, diagnostics, recovery labelled only when it changed something, currency merge, cache errors contained |
| `services/receipt-processor/mistral.mjs` | `route-v3`; attempts and `responded` reported precisely; state read failures disable the client |
| `services/receipt-processor/state.mjs` | `ManagedStateError`, initialisation marker, `busy_timeout` before `quick_check`, `acknowledgeStateLoss`; `memoryBudget` run snapshot (sent / answered / refused / unknown, measured vs estimated pages) |
| `services/receipt-processor/server.mjs` | State error → managed OCR off, local reading, reason on `/health` |
| `services/receipt-processor/poller.mjs` | Posts `workerResult(read)`; log shows route and Worker action |
| `services/receipt-processor/managed-admin.mjs` | `reinit --confirm-state-loss`; readable `managed-admin: <code>` errors, exit 1 |
| `scripts/receipt-benchmark.mjs` | Currency scoring, failed reads count as missing, per-document usage deltas, Failed reads column, Managed usage / Stages / Worker lines |
| `tests/unit/receipt-007f.test.ts` (new, 16) | Currency, diagnostics, accounting |
| `tests/fixtures/mock-mistral-fetch.mjs` (new) | Test-only `--import` preload answering api.mistral.ai (ok / nopages / auth / timeout) |
| `tests/unit/managed-state.test.ts` (+6) | Operational budget path, lost / corrupt / locked ledger, real server spawn |
| `tests/integration/receipt-benchmark.test.ts` (+3) | Mocked end to end: ok, auth, nopages; state folder untouched |
| `tests/e2e/processor-worker-contract.test.ts` (+) | `workerResult`, currency cases, domain blob pin, 3 currency financial-safety tests |
| `tests/unit/managed-ocr.test.ts` | Expectations updated (below) |
| `tests/e2e/telegram-native.test.ts`, `tests/qa/harness.ts` | Post `workerResult(result)`, exactly as the poller does |
| Docs | this report; runbooks `mistral-ocr-acceptance.md` (007F worktree, §5 routed check, §11a, new §14 B-13), `receipt-benchmark.md`, `ovhcloud-vps-deployment.md` §17; `docs/architecture/managed-document-intelligence.md` §3a, §3b, §5; registers ISSUES, ACCEPTANCE, DECISIONS (D-89..D-91); `docs/handoff/MS_Trading_007F_Acceptance_Checklist.docx`; `docs/evidence/mc-integration-007f/` |

**Changed test expectations, with reasons:**

- `managed-ocr.test.ts`: 5 assertions now expect `currency: 'ETB'` inside the processor and `workerResult` at the boundary. 3 run-budget assertions follow the corrected snapshot: pages are an object, plus `unresolved` and `rejected`. No assertion was weakened, and the Worker-side expectations are unchanged.
- `telegram-native` and the QA harness previously posted the raw reader result. The real poller now posts `workerResult`, and the strict Worker schema rightly refuses the extra key.

## 5. Work orders

| WO | Status | Note |
|---|---|---|
| 007F-01 Currency | COMPLETE | Explicit / foreign / absent / unclear / conflicting tested; non-ETB never treated as ETB; Worker contract unchanged |
| 007F-02 Usage accounting | COMPLETE | Mocked runs: 2 requests / 2 pages; 401 = refused, failed reads; nopages = estimated; timeout = unknown outcome |
| 007F-03 Routing diagnostics | COMPLETE | Provider validation unchanged; no exception for fictional providers |
| 007F-04 Operational budget | COMPLETE (developer); B-13 NOT RUN (founder) | Fails closed; first start vs loss distinguished by a marker; whole-volume loss remains a limit |
| 007F-05 Financial safety, Worker compatibility | COMPLETE | Compiled bundle identity; currency financial tests |
| 007F-06 Regression, docs, handoff | COMPLETE | Verify exit 0 after the final code edit |

## 6. Tests

`npm run verify` was run after the final code edit (`29db8a7`). **Exit code 0.** Output: `docs/evidence/mc-integration-007f/verify-full.txt`.

| Step | Result |
|---|---|
| secrets:check | OK, 718 files |
| l10n:check, lint, typecheck | OK |
| Vitest | **498 passed, 2 skipped** (39 files passed, 1 skipped); base 470 / 2 |
| Worker build (wrangler dry-run) | OK, 1151.66 KiB / gzip 243.53 KiB, unchanged |

- **Skipped:** the same 2 known opt-in tests as in 007E. Nothing failed, and no test was removed.
- **Repeated runs:** the state and benchmark test files ran 3 times in a row, 25/25 each time.
- **Not executed by the developer:** any real Mistral request, the founder checks B-03a / B-12 / B-13, the PaddleOCR image rebuild (no Dockerfile or Python change), and any VPS measurement.

## 7. Currency evidence and contract implications

- **Rules (D-90):**
  - ETB is shown by `ETB`, `Birr` or `ብር`.
  - Foreign currency is shown by a 3-letter code (USD, EUR, …) or the words dollar, euro or pound sterling.
  - Both present, or the printed value disagrees with the text: `conflict`. Printed but unrecognisable: `unclear`. No evidence: no value.
  - ETB is never inferred.
  - Text symbols are ignored. In my first version, Tesseract's misreads (`$9`, `9€`) made 7 of the 11 genuine telebirr/CBE documents look like `conflict`.
- **Genuine check:** local reader only, nothing sent, counts only. After the fix, 11/11 are `ETB`, and references and amounts are identical to 007E. Evidence: `docs/evidence/mc-integration-007f/currency-genuine-check.md`.
- **Contract:** none changed. The Worker's strict `receiptResult` has no currency field. Instead, a non-ETB result reaches the Worker as **no amount plus a flag** (`amount_missing` for foreign, `amount_conflict` for conflict or unclear). Through the existing paths:
  - the claim keeps `receipt_amount_minor = null`;
  - the admin sees the flag;
  - nothing is approved or allocated.
  - The contract test checks this with the real Worker code.
- **No Worker correction is needed.** One thing might be worth a later, separate change: showing the currency itself to the admin. That would need a Worker schema change and a redeploy, and is not proposed now.

## 8. Benchmark usage accounting

Mocked provider (test-only preload), fictional 1-page PNG and 1-page PDF, `--engines mistral,routed`. Full tables: `docs/evidence/mc-integration-007f/benchmark-accounting.md`.

| Mode | mistral | routed | Whole run |
|---|---|---|---|
| ok | 2 sent, 2 answered, 2 pages measured, $0.01 | same; route `managed` 2, no local OCR, Worker `submit_reference` 2 | 4 requests, 4 pages, $0.02 |
| nopages | 2 answered, `4 (4 estimated)` pages (the PDF is estimated at the 3-page cap) | same | 0 measured + 8 estimated |
| auth (401) | 1 sent, 1 refused before processing, $0.00; 2 failed reads, every visible field missing | 0 sent (the client disabled itself), local fallback 2, fields 2/2 | 1 request |
| timeout | 2 unknown outcome, counted at the estimate | 1 unknown, then `circuit_open`; local fallback 2 | 3 unknown, 5 pages estimated |

- No `undefined` or `NaN` appears anywhere.
- The benchmark's spending guards (`--max-requests`, `--max-spend`) are per run and in memory. The production state folder held **0 entries** after all runs.

## 9. Durable budget and administrative acceptance

Evidence: `docs/evidence/mc-integration-007f/operational-state.md`.

- **Automated, on temporary state:**
  - daily and monthly request, page and spend limits;
  - concurrent reservations from several processes;
  - restart persistence and stale reservations;
  - admin disable and enable at the next job, cache purge;
  - breaker and auth protection;
  - lost, corrupt and locked ledgers (a real server spawn reports `state_corrupt` on `/health`).
- **Admin CLI:** the exact runbook §14 commands were run in PowerShell on a scratch folder:
  - status → disable (true) → enable (false) → purge (0);
  - ledger deleted → `state_lost`, exit 1;
  - reinit refused without `--confirm-state-loss`, accepted with it;
  - garbage ledger → `state_corrupt`, exit 1.
- **Container** (laptop Docker, not the VPS): image `ms-trading/receipt-processor:007f-check`, 523 MB, under `--cpus 2 --memory 4g --read-only --cap-drop ALL`:
  - managed OCR off → `{enabled:false}`;
  - fresh volume → new ledger, files UID 1000 mode 600;
  - corrupt volume → `MANAGED OCR OFF … state_corrupt`;
  - the dummy key does not appear in the logs.
- **Loss behaviour (D-91):**
  - A missing or corrupt ledger, or one locked for more than 5 s, turns managed OCR off. It never creates a fresh budget.
  - A first start (no marker) creates the ledger and marker.
  - `reinit --confirm-state-loss` is the owner's explicit acknowledgement, after reconciling usage in the Mistral console.

## 10. Worker compatibility (9471aa1)

- **Compiled bundles:**
  - Built from identical folder layouts, `9471aa1` and 007F give the same `index.js` sha256: `a9bc7436…4660`.
  - Built at different paths, they differ only in esbuild path comments. Without those comments the code is identical (`e2ff0568…`).
  - The 007D change to `packages/domain/src/receipt.ts` is tree-shaken out of the Worker bundle.
  - This corrects the 007E claim, which rested on source equality only (7E-03, now annotated).
  - Evidence: `docs/evidence/mc-integration-007f/worker-bundle-identity.md`.
- **Contract:** the poller posts only `workerResult()`. The contract test fails if any shared-package file other than the pinned `receipt.ts` changes.
- **Financial safety:** no extraction result alone can create incoming evidence, approve, allocate, create commission, create entitlement, invite or grant access. All of these still need independent receiving-side evidence and review. This is tested for complete, managed, fallback and currency-mismatch results.
- The Phase A security behaviour is untouched, and no founder-preview code is present.

## 11. Remaining risks and blockers

| Item | Type |
|---|---|
| Privacy checkpoint P1–P6 before any genuine receipt goes to Mistral (client authorization; ZDR or terms review) | BLOCKER (owner / client) |
| Developer made no real Mistral call: the 007F output on the real API is confirmed only when the founder reruns B-03a and B-12 | Open (founder) |
| D-84 annotation field name (`schema`) confirmed only by the founder's fictional smoke test; unchanged | Low |
| Loss of the whole state volume (ledger **and** marker) looks like a first start: limits restart at zero. Keep the Mistral console spending limit as the real cap | Accepted limit |
| Breaker is in memory; a restart closes it | Accepted limit (unchanged) |
| PDF page estimate when Mistral reports no usage uses the 3-page cap: conservative, may over-estimate | By design |
| PaddleOCR/hybrid image not rebuilt in 007F (no Dockerfile or Python change); 007E image measurements stand | Low |
| Admin cannot see the currency value itself (only the flag); would need a Worker change | Not proposed |
| Genuine automatic approval, commercial collection, VPS, staging deployment: separate authorizations | Unchanged gates |

## 12. Owner commands after the fix

Run them in one PowerShell window from the 007F worktree. Full steps are in `docs/runbooks/mistral-ocr-acceptance.md`.

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-007f
function Read-Secret($p) { [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host $p -AsSecureString))) }
$env:MISTRAL_API_KEY = Read-Secret 'Mistral API key'
node scripts/fictional-receipt.mjs private-qa\fictional

# B-03 (about $0.01): currency 2/2; "2 request(s) sent (2 answered ...), 2 page(s) measured"
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines native,tesseract,mistral --allow-paid --max-requests 4 --max-spend 0.05 --out private-qa\benchmark-results\smoke

# B-03a (about $0.01): routes managed 2 (not manual_review); Worker would do submit_reference 2; currency 2/2; 2 pages measured
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines routed --allow-paid --max-requests 4 --max-spend 0.05 --out private-qa\benchmark-results\routed
Get-Content private-qa\benchmark-results\routed\summary.md
Remove-Item Env:MISTRAL_API_KEY
```

```powershell
# B-12 (free, NEW window): one 401, local fallback 2, currency 2/2, "1 request(s) sent (0 answered, 1 refused before processing ...)"
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-007f
$env:MISTRAL_API_KEY = 'wrong-key-for-fallback-test'
npm run receipt:benchmark -- --dir private-qa\fictional --truth private-qa\fictional\truth.json --engines routed --allow-paid --max-requests 4 --max-spend 0.05 --out private-qa\benchmark-results\fallback
Remove-Item Env:MISTRAL_API_KEY
```

```powershell
# B-13 (free, no key, no receipt): see runbook §14 for the expected output of each line
npx vitest run tests/unit/managed-state.test.ts tests/unit/managed-ocr.test.ts
$S = 'private-qa\b13-state'; $A = 'services/receipt-processor/managed-admin.mjs'
node $A status --dir $S --environment local; node $A disable --dir $S --environment local; node $A status --dir $S --environment local; node $A enable --dir $S --environment local
Remove-Item "$S\managed-ocr-local.sqlite*"; node $A status --dir $S --environment local      # state_lost, exit 1
node $A reinit --dir $S --environment local --confirm-state-loss; node $A status --dir $S --environment local
Set-Content "$S\managed-ocr-local.sqlite" 'not a database'; node $A status --dir $S --environment local   # state_corrupt, exit 1
Remove-Item -Recurse -Force $S
```

Then remove the private output: `Remove-Item -Recurse -Force private-qa\benchmark-results`.

## 13. Word acceptance checklist

`docs/handoff/MS_Trading_007F_Acceptance_Checklist.docx` supersedes the 007E checklist. It is 5 pages, landscape, and was render-checked in Word.

- **Phase A:** A-01 to A-09, unchanged.
- **Phase B:**
  - B-01 to B-16 plus the new **B-03a** routed check;
  - B-11 now records routes, stages, Worker action and currency;
  - B-12 has the corrected expected usage line;
  - B-13 is the free durable-limit and ledger-loss procedure;
  - B-16 references the compiled Worker identity.
- It also records the founder's 2026-12-14 results and the provisional B-12 acceptance.

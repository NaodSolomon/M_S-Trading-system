# MC-INTEGRATION-006B — Receipt processor reliability, synthetic receipt acceptance, final local verification

Date: 2026-12-14 · Branch `work/mc-integration-006b` (from `ab07ac0`) · Classification: **LOCAL SYNTHETIC MVP WITH CONTROLLED EMAIL ACCEPTANCE** (unchanged; not production-ready). Nothing pushed, merged or deployed; no email sent; no live Telegram; no real payments.

Budget: about 30 minutes planned; the batch ran longer to finish verification honestly (see W).

## A. Summary
The receipt processor now retries every 4 s on transient failures and never gives up. Before this batch, a download error crashed the whole process, and the processor exited after 20 failed polls. Downloads and result posts now survive outages for as long as the job's lease lasts. `/health` reports liveness and the new `/ready` reports readiness. The revised receipt library (R01-R17 plus 7 PDF/QR cases) ran automatically on 32 synthetic fixtures. The final run had 0 incorrect unflagged extractions; the first run had 2 silent selections, now fixed. Running the rebuilt container also found and fixed one deploy defect: the Dockerfile missed the new module. The owner's 8787 smoke and Gmail results are recorded.

## B. Work orders
| WO | Status | Note |
|---|---|---|
| 117 Owner results in registers | COMPLETE | ISSUES / ACCEPTANCE (6B-OWN-*) / DECISIONS (D-37, D-42) |
| 118 Fixed 4 s reconnection | COMPLETE | `poller.mjs`; 22 fake-clock tests; real container timing |
| 119 Download interruption recovery | COMPLETE | crash path fixed; 6 tests |
| 120 Result submission recovery | COMPLETE | in-memory result, 4 s retries within the lease; Worker refuses expired-lease results |
| 121 Health and readiness | COMPLETE | `/health` (200 liveness) + `/ready` (503 when not ready) |
| 122 Synthetic fixtures | COMPLETE for R01-R17 | 32 fixtures + manifest; R13 large panels generated at run time only |
| 123 Screenshot OCR acceptance | COMPLETE (synthetic) | genuine accuracy NOT RUN |
| 124 PDF and QR acceptance | COMPLETE (synthetic) | 2 silent selections found and fixed (MC-REC-007) |
| 125 Queue backlog | PARTIALLY COMPLETE | 100/250/500 regression 9/9 PASS; no policy change (needs owner); "keep waiting" choice evaluated, not built |
| 126 Financial integrity regression | COMPLETE | 109/109 targeted; R1-R5 not adopted |
| 127 Documentation corrections | PARTIALLY COMPLETE | today's runbooks and registers updated; live-test processor command corrected; older historical docs not swept |
| 128 Final verification | COMPLETE except isolated smoke (NOT RUN) | verify PASS; container rebuilt and run |

## C. Owner acceptance recorded
8787 smoke 31/31 PASS (owner) -> MC-REPORT-001 **CLOSED**. MC-ENV-003 **recovered**, cause unknown. Gmail receipt PASS (owner); email appearance not separately approved. Classic accepted; Midnight not accepted, refinement deferred. Fixed 4 s retry recorded as an owner requirement (D-37).

## D. Retry behaviour, before -> after
| | Before (`ab07ac0`) | After |
|---|---|---|
| Transient poll failure | 4, 8, 16, 30, 30 ... s (exponential, cap 30 s) | 4 s fixed, from the end of the failed attempt |
| Long outage | exited after 20 failed polls (about 9 min) | never exits; `reconnecting` then `disconnected` after 15 failures |
| 429 | treated like any failure | Retry-After, 4 s to 5 min |
| 401 | exit 1 (container would restart-loop) | `configuration_error`, stays up, no polling; `--once` exits 1 |
| Download error | **process crash** (uncaught rejection) | retried every 4 s within the lease |
| Result post | 3 tries (1 s, 2 s) | every 4 s within the lease; same in-memory body |
| Shutdown | waited out the backoff sleep | cancels the wait at once |

## E/F. Recovery results
See `docs/evidence/mc-integration-006b/result-submission-recovery.md` (table of every scenario and its test). All scenarios PASS: mocks on a fake clock, plus the real Worker routes for lost acknowledgements, expired leases and stale holders.

## G. Health
`docs/evidence/mc-integration-006b/processor-health-results.md`. States: starting, operational, busy, reconnecting, disconnected, configuration_error, stopping. No secrets or receipt data in the body. The container HEALTHCHECK still uses `/health`, so a Worker outage never restarts the container.

## H-K. Receipt acceptance (synthetic)
32 cases on the production isolated reader (English OCR model only): **9 exact, 5 flagged, 13 safe fallback, 5 rejected as expected, 0 incorrect unflagged, 0 unexpected failures**. Median 753 ms, max 2.7 s per readable image/PDF on the laptop. Full table: `receipt-acceptance-summary.md`; manifest `receipt-fixture-manifest.json`; fixtures `docs/evidence/receipt-qa/synthetic/`.
- Screenshots: principal is never confused with total debit. O/0 is flagged, never swapped. Rotated, compressed and cropped screens give safe fallbacks.
- PDFs: text layer exact. Page 2 found; page 4 not searched (3-page search, 10-page cap). Encrypted, corrupt and text files refused.
- QR: an agreeing QR is exact; a conflicting QR is flagged; the URL QR is never fetched; unsupported payloads are ignored; an I/1/L reference is exact through the QR.

## L. Incorrect unflagged findings
First run: P-tworefs (two FT references, first silently chosen) and Q-provider (QR provider ignored). Both fixed: they now raise `conflict` (MC-REC-007, tests added). Final run: none. Open accuracy issue: MC-REC-006, where standard telebirr-style screens lose fields in the image path; the outcome is safe, the cause is unknown.

## M. Queue
`queue-regression-results.md`: 100/250/500 staged run 9/9 PASS (mock reader, simulated clock; **not OCR throughput**). Limits unchanged (provisional D-36/D-43). Two readers need a VPS benchmark first.

## N. Financial integrity
`financial-integrity-results.md`: 109/109 targeted PASS. One credit gives at most one allocation; failed/pending payments, under/overpayments and late or cancelled results grant nothing. Payer ownership (R1-R5) is not adopted, automatic matching stays off, and SEC-07, SEC-08 and MC-PAY-001 remain open.

## O. Automated verification
`npm run verify` (secrets, l10n, lint, typecheck, tests, build): see `verify-full.txt` for the final run. Tests: **270 passed, 2 skipped** (opt-in tests, as before), 0 failed. The first verify attempt in this batch failed at lint (6 errors in the new fixture code); fixed, then re-run. New tests this batch: 22 poller, 1 Worker expired-lease, 3 `combine` assertions inside an existing test, 1 Dockerfile import check.

## P. Container
Linux amd64 image `ms-trading/receipt-processor:006b-test` built. The first run **crashed**: `poller.mjs` was not copied (MC-CTR-001). Fixed, plus a test that checks every imported module is copied. Rebuilt and run with the Worker unreachable on purpose: polls exactly 4 s apart, `/health` 200 `reconnecting`, `/ready` 503, 0 restarts (`container/run-unreachable.txt`). No OCR job was run inside the 006B image (the 006A image read both synthetic receipts; reader code paths are unchanged apart from `combine()`).

## Q. Commands (PowerShell, repository root)
```powershell
npm run dev                                   # normal Worker 8787
npm run receipt:processor                     # processor for 8787
npm run dev:live                              # live-test Worker 8788 (separate window)
npm run receipt:processor -- --worker http://127.0.0.1:8788   # processor for 8788 (not both at once)
Invoke-RestMethod http://127.0.0.1:8790/health
node services/receipt-processor/acceptance.mjs                 # synthetic receipt acceptance
npx vitest run tests/unit/receipt-poller.test.ts               # retry/recovery/health tests
$env:QUEUE_SCALE=1; npx vitest run tests/e2e/receipt-queue.test.ts; Remove-Item Env:QUEUE_SCALE
npm run verify
docker build --platform linux/amd64 -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:006b-test .
```

## R. Remaining receipt scenarios
G01-G03 (genuine), owner visual check of fixtures (R2), manual corrections through the bot (R6), VPS throughput (R10), Amharic-script receipts. T01-T06 run inside the existing bot tests but were not mapped string by string.

## S. Remaining defects and blockers
Open: MC-REC-006, MC-REC-008, MC-REC-003, MC-ENV-003 (cause), MC-TEST-001, MC-BRAND-001/002, SEC-07/08, MC-PAY-001, MC-ACCESS-001. Release blockers are unchanged from 006A: payment policy under Telegram rules, live Telegram acceptance, genuine matched payments and payer ownership, physical phones, privacy, licensed logo, production email domain, infrastructure purchase, client acceptance.

## T. Suggested owner order
1. Pull this branch locally; restart the processor (`npm run receipt:processor`); stop the Worker for 20 s and watch it reconnect every 4 s; check `/ready`.
2. Look through `docs/evidence/receipt-qa/synthetic/` (R2).
3. Send R01-std, R03, R10 and R16 to the live-test bot as the second test account (when live tests are authorized).
4. Then genuine receipts privately (G01-G02).

## U. Git
Branch `work/mc-integration-006b`; start `ab07ac0`; commits listed in the final message. Untracked by intent: `.impeccable/`.

## V. Rollback
`git checkout work/mc-integration-006a` (or `git revert <commit>`). The Worker change is a stricter WHERE clause only; no migration. Delete the `006b-test` image with `docker rmi ms-trading/receipt-processor:006b-test`.

## W. Not completed within the budget
Isolated Worker smoke on this batch's code (NOT RUN). Root cause of MC-REC-006. A full sweep of historical docs (WO-127 partial). A customer "keep waiting" choice (needs a policy decision and EN/AM wording).

# Receipt processor: local testing (MC-INTEGRATION-005B)

The receipt processor reads receipt screenshots and PDFs that customers send to the bot. It runs as a separate Node process next to the Worker. It **pulls** jobs from the Worker (`/receipts/jobs/*`), so it needs no inbound port and is never exposed. Design: `docs/architecture/native-telegram-receipt-processing.md`.

Everything here is local and synthetic. Reading a receipt never approves a payment: the claim still needs the merchant phone's incoming credit or an admin's manual review.

All commands are PowerShell, run from the repository root.

## 1. One-time setup

1. Install dependencies (adds about 135 MB: OCR engine, English model, PDF reader, canvas): `npm install`
2. Add a processor token to `apps/worker/.dev.vars` (and to `.dev.vars.live` for the live-test Worker). It must be 32+ characters, and the processor reads the same file. For a local-only token:
   ```powershell
   Add-Content apps/worker/.dev.vars "RECEIPT_PROCESSOR_TOKEN=$(-join ((48..57)+(97..122) | Get-Random -Count 40 | % {[char]$_}))"
   ```
   Restart the Worker after editing the file. Without the token the Worker answers 404 on the job routes and the bot asks customers to type the reference.
3. Apply migration 0004 (saved language, bot flows, receipt jobs) to the database the Worker uses, **before** restarting it:
   `npm run db:migrate:local` (normal Worker on 8787) or `npm run db:migrate:live` (live-test Worker on 8788).

## 2. Start and stop

| Step | Command |
|---|---|
| Worker (mock Telegram, 8787) | `npm run dev` |
| Processor for 8787 | `npm run receipt:processor` |
| Processor for the live-test Worker (8788) | `npm run receipt:processor -- --worker http://127.0.0.1:8788` (006B correction: `dev:live` takes `RECEIPT_PROCESSOR_TOKEN` from `.dev.vars`; `.dev.vars.live` has none, so the old `--vars apps/worker/.dev.vars.live` form fails with "token not set") |
| Health | `Invoke-RestMethod http://127.0.0.1:8790/health` |
| Process the queue once, then exit | `npm run receipt:processor -- --once` |
| Stop | Ctrl+C in the processor window (finishes the current job first) |

Options: `--worker <url>` (default `http://127.0.0.1:8787`, or `RECEIPT_WORKER_URL`), `--vars <file>`, `--health-port <port>` (default 8790; also the single-instance lock), `--once`. Plain `http` is accepted only for a loopback address.

The log shows the first 6 characters of each job id and the number of fields found, never the token, file contents or references.

## 3. Try it

**Read one file (no Worker needed):**
```powershell
node services/receipt-processor/cli.mjs --write-fixtures $env:USERPROFILE\Desktop\ms-synthetic-receipts
npm run receipt:read -- $env:USERPROFILE\Desktop\ms-synthetic-receipts\synthetic-cbe-3000.png
```
The reference is masked unless you add `--show`. The six synthetic files are: CBE PNG with QR, telebirr JPEG, CBE text PDF, telebirr scanned PDF, CBE image whose QR disagrees with the text, and a password-protected PDF. They carry a "SYNTHETIC TEST FIXTURE" banner. Do not commit them.

**Full bot flow through a mock-mode Worker** (Worker and processor both running):
```powershell
npm run receipt:demo
npm run receipt:demo -- --pdf --lang am
npm run receipt:demo -- --base http://127.0.0.1:8796 --vars <isolated vars file>
```
It refuses anything but `http://127.0.0.1:<port>` and a Worker with `TELEGRAM_MODE=mock`. It prints the conversation transcript, including the detected fields and the claim confirmation.

**Benchmark:** `npm run receipt:bench -- --runs 5 --json $env:TEMP\bench.json`. Results from 005B are in `docs/evidence/mc-integration-005b/receipt-benchmark.json`.

**Load test (WO-087):** `node services/receipt-processor/load.mjs --json $env:TEMP\load.json` runs staged synthetic workloads (10 consecutive, 25 simultaneous, 50 queued, large files, refused inputs, malformed files and decompression bombs) through the same isolated reader. It takes about 2 minutes and peaks around 550 MB; close other heavy programs first. Results from MC-OVERNIGHT-002: `docs/evidence/mc-overnight-002/processor-load.md`.

**Settings (environment, all optional):**

| Variable | Default | Meaning |
|---|---|---|
| `RECEIPT_HEAP_MB` | 384 | Heap cap of the isolated reader child (`--max-old-space-size`) |
| `RECEIPT_RECYCLE_MB` | 450 | Replace the reader child after a job if its memory passed this (use 350 on a 1 GB host) |
| `RECEIPT_JOB_MS` | 60000 | Per-receipt time limit; the child is killed past it |
| `RECEIPT_MAX_FAILURES` | 20 | Consecutive failed polls before the processor exits |
| `RECEIPT_HEALTH_PORT` | 8790 | Health endpoint and single-instance lock |
| `RECEIPT_WORKER_URL` | `http://127.0.0.1:8787` | Worker to poll (same as `--worker`) |

Images above 25 megapixels are refused before decoding (was 40 MP before MC-OVERNIGHT-002; 40 MP files reached about 645 MB).

**Automated tests:** `npx vitest run tests/integration/receipt-reader.test.ts tests/integration/receipt-processor.test.ts tests/integration/receipt-isolation.test.ts tests/e2e/telegram-native.test.ts`

## 4. What the customer sees when something fails

| Situation | Behaviour |
|---|---|
| Processor not running (no lease poll for 2 min) | Bot says receipts can't be read right now and offers typed reference entry |
| Job never picked up within 3 min | Same fallback message |
| Processor stopped mid-job | Lease expires after 2 min; job retried once; then fallback |
| File too big (>10 MB), wrong type, protected PDF, unreadable | Message with a retry button ("Send Another Receipt" or "Try Again") and "Enter reference manually" |
| A second receipt while the first is still being read | Told it is still being read (no daily limit since 018) |
| OCR and QR references disagree | Treated as unreadable: nothing is pre-filled; customer sends another receipt or types the reference |
| Reference contains a character OCR often confuses (O/0, I/1, S/5, B/8) | Pre-filled but flagged: the bot asks the customer to check it against the receipt (P29). Matching stays exact, so a misread reference can only send the claim to manual review, never match another payment |
| Worker restarted or unreachable mid-job | The processor keeps the result and retries the post; the job lease (2 min, per-lease token) stops a stale or duplicate result from overwriting a newer one |

## 5. Troubleshooting

| Symptom | Check |
|---|---|
| `RECEIPT_PROCESSOR_TOKEN (32+ characters) is not set` | Token missing or too short in the vars file or environment |
| Processor exits with "token rejected (401)" | Token differs from the one the running Worker loaded; restart the Worker after editing `.dev.vars` |
| `Another receipt processor is running` | One is already listening on 8790. Check with `Invoke-RestMethod http://127.0.0.1:8790/health`; stop it with Ctrl+C in its window |
| `poll failed: receipt routes off (404 ...)` | The Worker has no `RECEIPT_PROCESSOR_TOKEN`; add it and restart the Worker |
| Processor exits after 20 failed polls | Worker not running or wrong `--worker` address |
| Bot always asks for the reference | Processor not running, Worker has no token (job routes 404), or migration 0004 missing |
| `poll failed: HTTP 500` on every poll (Worker log: `no such column: lease_token`) | Migration 0005 not applied to that database: stop the Worker, `npm run db:migrate:local` (or `db:migrate:live`), restart |
| `job <id> no longer leased` | The job's lease expired, was cancelled by the customer or went to another attempt; its result is discarded on purpose. Nothing to fix |
| `Refusing to send the processor token over plain http` | Use `https://` for any non-local Worker |

## 6. Limits

Accuracy on **genuine** CBE and telebirr receipts is unknown: only synthetic layouts were tested (MC-REC-003). OCR can still confuse O and 0 (for example `TBSYNO00042` for `TBSYN00042`); such references are now flagged for the customer to check (MC-REC-003 mitigated, not solved). Amounts were correct in every synthetic load-test read. The owner's laptop must not be the production host (see the hosting section of the architecture document).


## 006B: retry, health and readiness (current behaviour)

Authoritative for the processor as of MC-INTEGRATION-006B; older notes above about exponential backoff or giving up after 20 failed polls are **superseded**.

- Worker down, network error, timeout, HTTP 500/502/503/504: retry after **4 s**, counted from the end of the failed attempt, indefinitely (owner decision D-37). Logged for the first 3 failures, then once a minute; `reconnected after N failed poll(s)` when it is back.
- HTTP 429: waits for `Retry-After` (4 s to 5 min).
- Token rejected (401/403): `configuration error: token rejected ... not retrying`; the processor stays up (no restart loop) until Ctrl+C. With `--once` it exits 1.
- Download and result post retry every 4 s while the job's lease lasts; the result is kept in memory, the receipt is not read twice.
- Ctrl+C during a retry wait stops at once; during a read it finishes the current job first.

```powershell
# Normal (8787) and live-test (8788) processors: one at a time (both use health port 8790)
npm run receipt:processor
npm run receipt:processor -- --worker http://127.0.0.1:8788
# Liveness (always 200) and readiness (200 only when polling works, 503 while reconnecting)
Invoke-RestMethod http://127.0.0.1:8790/health
try { (Invoke-WebRequest http://127.0.0.1:8790/ready).StatusCode } catch { $_.Exception.Response.StatusCode.value__ }
# Synthetic receipt acceptance (writes fixtures + results; no network, no Worker needed)
node services/receipt-processor/acceptance.mjs
```

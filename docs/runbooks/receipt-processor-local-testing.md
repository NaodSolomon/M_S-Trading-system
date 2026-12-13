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
| Processor for the live-test Worker (8788) | `npm run receipt:processor -- --worker http://127.0.0.1:8788 --vars apps/worker/.dev.vars.live` |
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

**Automated tests:** `npx vitest run tests/integration/receipt-reader.test.ts tests/integration/receipt-processor.test.ts tests/e2e/telegram-native.test.ts`

## 4. What the customer sees when something fails

| Situation | Behaviour |
|---|---|
| Processor not running (no lease poll for 2 min) | Bot says receipts can't be read right now and offers typed reference entry |
| Job never picked up within 3 min | Same fallback message |
| Processor stopped mid-job | Lease expires after 2 min; job retried once; then fallback |
| File too big (>10 MB), wrong type, protected PDF, unreadable | Message with a retry button ("Send Another Receipt" or "Try Again") and "Enter reference manually" |
| More than 10 receipts per customer per day | Asked to type the reference |
| OCR and QR references disagree | Treated as unreadable: nothing is pre-filled; customer sends another receipt or types the reference |

## 5. Troubleshooting

| Symptom | Check |
|---|---|
| `RECEIPT_PROCESSOR_TOKEN (32+ characters) is not set` | Token missing or too short in the vars file or environment |
| Processor exits with "token rejected (401)" | Token differs from the one the running Worker loaded; restart the Worker after editing `.dev.vars` |
| `Another receipt processor is running` | One is already listening on 8790. Check with `Invoke-RestMethod http://127.0.0.1:8790/health`; stop it with Ctrl+C in its window |
| `poll failed: receipt routes off (404 ...)` | The Worker has no `RECEIPT_PROCESSOR_TOKEN`; add it and restart the Worker |
| Processor exits after 20 failed polls | Worker not running or wrong `--worker` address |
| Bot always asks for the reference | Processor not running, Worker has no token (job routes 404), or migration 0004 missing |
| `Refusing to send the processor token over plain http` | Use `https://` for any non-local Worker |

## 6. Limits

Accuracy on **genuine** CBE and telebirr receipts is unknown: only synthetic layouts were tested (MC-REC-003). The scanned synthetic telebirr PDF still reads `TBSYNO00042` instead of `TBSYN00042`, which the customer must correct. The owner's laptop must not be the production host (see the hosting section of the architecture document).

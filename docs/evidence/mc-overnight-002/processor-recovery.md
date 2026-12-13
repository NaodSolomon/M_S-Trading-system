# Receipt processor reliability and outage recovery (WO-088)

Date: 2026-12-13. All runs are local and automated, with synthetic receipts and mock Telegram. The Worker runs
in-process; in the processor tests the real `server.mjs` runs as a separate process, reaching the Worker through a
loopback link that can inject faults.

## How a job moves

`queued` → (lease, with a fresh random lease token) `processing` → `done` / `failed` / `cancelled`.

- A lease lasts 2 minutes. An expired lease can be taken once more (2 attempts in all).
- `/file` and `/result` need the current lease token, so an old holder cannot read the file or post a result (SEC-06a).
- A job nobody leased within 3 minutes fails as `timeout`. So does a job whose lease expired and was not renewed
  within another lease period (SEC-06b). Either way the customer is told to try again or type the details.
- A result only fills in the fields the customer is asked to confirm. A claim is created only when the customer
  confirms, and allocation of a payment stays under the unique constraint. One job cannot create two claims.
- Cancelled or replaced jobs: the result is refused with 409 and nothing is sent to the customer.

## Scenarios

| Scenario | What happens | Evidence (automated) |
|---|---|---|
| Processor restart / killed mid-job | The lease expires; the restarted processor re-leases the job (attempt 2), reads it and posts once. One notice. | `receipt-processor.test.ts` "a processor killed mid-job" |
| Worker restart / outage | Polls fail; the processor backs off 4 s, 8 s, … up to 30 s and gives up after `RECEIPT_MAX_FAILURES` (default 20) failures in a row. Then it exits with code 1 and the process manager restarts it. | "Worker outage and a lost acknowledgement" (two 503 polls, then success) |
| Network interruption on the result | The result POST is retried up to 3 times. | same test |
| Lost acknowledgement | The Worker stored the result but the answer was lost; the retry gets 409 and the processor moves on. Read once, one notice. | same test |
| Processing timeout | The reader child is killed at the job limit plus 5 s and the job is reported as `timeout`. | `receipt-isolation.test.ts` |
| Child crash (heap cap, PDF bomb) | Reported as `malformed`; the next file gets a fresh child. | `receipt-isolation.test.ts`, load test stage 6 |
| Late exit of a killed child | **Bug found and fixed here.** A job sent right after a kill could be failed by the old child's late exit event. Jobs are now tied to their child. | `receipt-isolation.test.ts` "a job sent right after a kill…" (fails without the fix) |
| Memory growth | A long-lived child grew to about 490–570 MB. It is now replaced once its memory passes `RECEIPT_RECYCLE_MB` (default 450). | same test; load test events |
| Expired lease, stale holder | Refused (409) on `/file` and `/result`. | `telegram-native.test.ts` "SEC-06" |
| Duplicate job delivery | Two pollers: the conditional UPDATE lets only one win; the other gets 204. | Worker lease route (`changes !== 1` → 204) |
| Duplicate result | Second post: 409 (status no longer `processing`, token cleared). | "lost acknowledgement" test |
| Customer cancels during processing | Job `cancelled`, result refused, no message. | `telegram-native.test.ts` "wrong state…" |
| Language change during processing | Job and step kept; the notice uses the new language. | `telegram-native.test.ts` "a language change mid-flow…" |
| Processor authentication failure | 401: the processor gives up at once and never logs the token. | `receipt-processor.test.ts` "gives up at once on a rejected token" |
| Queue backlog | 50 receipts at once cleared in about 36–41 s (one at a time), well inside the 3-minute queue timeout. | `processor-load.json` |
| Temporary data | The processor keeps the file only in memory and zeroes its copy after reading. Finished job rows are deleted after 7 days. Claims and audit rows are never deleted. | `server.mjs`, `receipts/index.ts` |

## Not covered

- No test on a real Linux host, a container, or a real network.
- The Worker restart was simulated with 503 answers, not by restarting `wrangler dev`.
- Process-manager restart behaviour (Docker `restart: unless-stopped`, systemd) is configured in the deployment
  files but was not run, because Docker's engine is not running on this machine.

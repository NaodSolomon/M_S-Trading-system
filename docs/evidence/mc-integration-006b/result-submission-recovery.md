# Result submission recovery (WO-120) and download recovery (WO-119)

Mock Worker + mock reader on a fake clock (`tests/unit/receipt-poller.test.ts`), plus the real Worker routes (`tests/e2e/receipt-queue.test.ts`, `tests/integration/receipt-processor.test.ts`). Results: `processor-recovery-results.json`, `retry-timing-results.json`.

## Before (ab07ac0)
- `download()` called `fetch` without a catch; a connection error or a stream break rejected `processJob`, which the top-level loop did not catch: **the processor process crashed** (found by reading the code path; now covered by tests).
- Result post: 3 attempts, 1 s and 2 s apart, then gave up.

## After (006B)
| Situation | Behaviour | Test |
|---|---|---|
| Network down before the download | retried every 4 s; file read once; one result | WO-119 "network down before the download" |
| Connection lost mid-download | retried, recovered | "connection lost during the download" |
| Worker cannot fetch from Telegram (502), then customer cancelled (409) | retried, then stops; nothing read or posted | "Worker cannot fetch ... 409" |
| Outage longer than the lease | stops retrying 5 s before the lease ends; posts nothing; back to polling | "outage longer than the lease" |
| 413 / unsupported file | one failure result; never downloaded again | "too large (413) and unsupported" |
| Reader crash | caught; next job processed; processor stays up | "a reader crash does not stop the processor" |
| Worker down right after OCR, back before lease end | the in-memory result is re-posted every 4 s with the identical body; OCR not repeated | WO-120 "Worker down right after OCR" |
| Lost acknowledgement | the retry gets 409 (already stored); stops; one claim path | "lost acknowledgement then 409" + real-route test "Worker outage and a lost acknowledgement" |
| Cancelled / superseded by manual entry / rejected body | 409 or 400: one post, no retry | "cancelled or superseded ... (409) and rejected body (400)" |
| Worker down until lease end | stops before expiry (`post 0`); never re-reads; the Worker re-offers the job once | "Worker down until the lease ends" |
| Expired lease, nobody re-leased | **Worker** now refuses the result (409) | `receipt-queue` "WO-120: a result from an expired lease is refused" |
| Stale holder after re-lease, duplicate ack | 409; the new holder's result stored once | same test |

The result is held only in the processor's memory for the one job in progress; nothing is persisted. If the process restarts, the existing lease expiry re-offers the job once (test "a processor killed mid-job").

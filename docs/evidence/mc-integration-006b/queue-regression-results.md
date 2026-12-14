# Queue regression (WO-125)

**Mock reader and simulated clock** (`tests/e2e/receipt-queue.test.ts`): queue behaviour only, not OCR throughput.

- Staged run `QUEUE_SCALE=1`: 100, 250 and 500 waiting jobs at 0.8 s and 2.5 s simulated per receipt, plus processor-down (3 min), busy-but-healthy (job kept at 5 min) and the new expired-lease test: **9/9 PASS** (`queue-staged-run.txt`). Assertions per stage: nothing read twice, every customer told the truth, the cancelled customer gets no claim.
- Late result after cancellation / manual entry: refused (409) — `telegram-native` "wrong state ... cancelling during processing drops the result silently" and the new Worker expiry check.
- The 006A numbers (500 jobs at 2.5 s: 246 read, 253 timed out with a notice, 1 cancelled) still describe the policy; nothing in 006B changed the queue limits.

## Not changed (needs owner policy)
- Wait limits stay 10 min while the processor polls / 3 min while it is down (D-36, D-43, provisional). Busy-vs-abandoned is already distinguished by processor liveness (`PROCESSOR_STALE_MS` = 2 min since the last lease poll).
- A customer choice "keep waiting / type it instead" was evaluated, not built: the existing "still reading" reply already offers Cancel, and manual entry stays available. Adding a "keep waiting" button would extend retention beyond the approved limit; proposed wording would need EN/AM approval.
- Two reader instances: not implemented. With the 006A container measurements (about 360 MB peak per 25 MP read, 1 GB limit), two readers on VPS-1 need a benchmark on the real VPS before any change; the single-instance health-port lock would also need a second port.

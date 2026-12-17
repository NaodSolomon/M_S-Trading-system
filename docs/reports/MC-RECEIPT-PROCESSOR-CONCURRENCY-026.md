# MC-RECEIPT-PROCESSOR-CONCURRENCY-026: bounded parallel receipt processing

Written for: the founder.

- **Branch:** `feature/mc-receipt-processor-concurrency-026`, from `2380da6` (024 + version label). The commits are listed in the closing message.
- **Scope:** processor only. No Worker change, no migration, no Android change, no change to the Mistral budget.
- **Default:** unchanged (1 slot).
- **Not done:** nothing was deployed, built as a Docker image or pushed, and no live Mistral, Telegram or bank call was made.
- **Test numbers:** every number below comes from a **synthetic model on a fake clock**. None is a VPS or Mistral measurement.

## 1. How it worked before 026 (WO-026A)

| Question | Answer (source) |
|---|---|
| Leasing | `POST /receipts/jobs/lease` (`apps/worker/src/receipts/index.ts:186`).<br>Picks the oldest queued job, or one whose lease expired with fewer than 2 attempts, among jobs at least 15 s before their deadline.<br>The lease is a conditional `UPDATE … WHERE status = 'queued' OR (processing AND lease expired)`, with a fresh random **per-lease token**. `/file` and `/result` require that token. **Verified:** two processors can never hold the same job, and a stale holder cannot store a result. |
| Deadlines | The 120 s deadline starts at **job creation**, when the screenshot arrives (`ATTEMPT_DEADLINE_MS`).<br>A lease ends at that deadline, never later: `leaseMs = min(120 s, created + 120 s − now)`. The processor derives its whole reading budget from `leaseMs`.<br>A result posted after the deadline is refused (409).<br>Waiting in the queue therefore uses up the customer's 120 s; concurrency cannot restart it. |
| Download and read | `poller.mjs`: download (lease-bounded), read in memory, post. The bytes are zeroed after reading, and no temporary file is written in the Mistral mode. |
| Mistral state | `mistral.mjs`, `state.mjs`, `routed.mjs`:<br>• **Budget:** `reserve()` is one synchronous SQLite `BEGIN IMMEDIATE` transaction, so it is atomic in this single-threaded process. Settle uses the reported pages; a refused request (400/401/402/403/422/429) is released.<br>• **Cache:** the persistent SQLite cache holds fields only.<br>• **Single-flight:** identical bytes share one request (in-memory map).<br>• **Retries:** bounded to 0–3 (default 1); Retry-After is capped at 5 s, and nothing starts within 2 s of the deadline.<br>• **Circuit breaker:** 3 outages, then a 120 s pause. |
| State that assumed one job | 1. `poller.mjs` `run()` awaited every job before polling again: **the bottleneck**.<br>2. `s.busy` / `status` was a single flag.<br>3. The Mistral client's in-flight limit (`MANAGED_OCR_MAX_CONCURRENCY`) defaults to **1**: a second simultaneous read would be refused locally (`concurrency_limit`) and that customer asked to type the reference.<br>4. The legacy local reader (`isolated.mjs`) is **one child process**: a job that times out kills it for every job inside it. |
| Recovery (**corrected in 027:** a screenshot lease always ends at the job's 120 s deadline, so an abandoned job is not re-offered in practice; it times out and the customer gets the typed-reference message. See MC-CBE-PROACTIVE-ENRICHMENT-027 §5) | A crashed or lost job keeps its lease until it ends; the Worker re-offers it once, then times it out.<br>A lost acknowledgement is retried; the Worker answers 409 ("already stored"), so the result is stored once.<br>On restart, the processor finishes the jobs it holds, within the 75 s stop grace. |

## 2. What changed (WO-026B, C, E)

- **`RECEIPT_PROCESSOR_CONCURRENCY`** (`poller.mjs` `concurrencyFromEnv`): a whole number from 1 to **8**. Unset or empty means 1. Anything else (0, 9, 2.5, `abc`, `1e1`) and the processor refuses to start.
- **One dispatcher with bounded slots** (`poller.mjs` `run()`):
  - A job is leased only when a slot is free, so a backlog never sits leased and idle.
  - A freed slot polls again immediately.
  - Each job keeps its own lease, deadline, bytes and result.
  - A failing job counts only itself.
  - With 1 slot, the code awaits each job exactly as before.
  - Stop and `--once` finish the jobs already leased.
- **Mistral in-flight limit:** `MANAGED_OCR_MAX_CONCURRENCY` now defaults to the processor's slot count. Set explicitly lower than it, the processor refuses to start. It is validated as 1–8. The 429 handling, bounded retries, circuit breaker, cache, single-flight and the budget amounts are unchanged.
- **Legacy (route-v6) mode:** stays serialized with more than one slot (`serialReader`), because its single child cannot isolate jobs. Only the Mistral-led mode reads in parallel. No local OCR is enabled in Mistral mode.
- **Health:** `/health` and `/ready` keep every existing field and add these, all counts or milliseconds:
  - `concurrency`, `active`, `peakActive`, `slotsFree`;
  - `leaseLost` (results the Worker did not take as current: expired, superseded or lost);
  - `latencyMs {jobs, avg, p50, p95, max}` (lease to result, last 200 jobs).

  Rate-limit counts, retries and budget usage were already in `managedOcr` (failures, circuit, budget snapshot). Queue wait and true end-to-end time are only known to the Worker (`receipt_jobs.created_at` to `finished_at`); see the query in §5.
- **Files:** `services/receipt-processor/poller.mjs`, `poller.d.mts`, `mistral.mjs`, `server.mjs`, `deploy/receipt-processor/processor.env.example`, and one line in `docs/architecture/managed-document-intelligence.md`.

## 3. Deadlines under concurrency (WO-026D)

Concurrency adds no new path that can:
- restart a deadline (it is anchored to the job's creation in D1);
- process an expired job (the Worker never leases one with less than 15 s left);
- store a stale result (409 after the deadline or for a replaced lease, counted as `leaseLost`);
- approve outside the existing claim checks.

The order is still oldest first. When arrivals exceed capacity, the backlog shows as rising `latencyMs` and `leaseLost` in health, and as timed-out jobs in D1. Those customers get the existing typed-reference message. No payment is approved or rejected because of it.

## 4. Tests (WO-026F)

### New tests

**`tests/unit/receipt-concurrency-026.test.ts`, 24 tests.** The Worker is an in-memory model of the lease, file and result rules; Mistral is a mocked fetch with **modelled** latency. They cover:
- configuration;
- bursts of 10, 20 and 50 at 1, 2, 4 and 8 slots;
- a sustained 50 per minute for 10 minutes;
- one slow job;
- one crashing job;
- a restart while leased;
- a lost acknowledgement;
- the health metrics;
- mixed Telebirr and CBE with no cross-customer results;
- a duplicate screenshot sharing one request;
- budget exhaustion under 8 simultaneous jobs (exactly the budget spent, the rest get the typed-reference fallback);
- 429 recovery (not billed).

**`tests/e2e/mistral-led-021.test.ts`, +1 test, against the real Worker code (in-memory D1).**
- **Setup:** 6 customers and 5 genuine-shaped Telebirr merchant SMS. 6 screenshots are read with 4 slots, and customer 6 shows customer 1's transaction.
- **Result:**
  - `peakActive` was 4.
  - 5 approvals by the system, with 5 allocations, 5 entitlements and 5 commissions.
  - At most one allocation per credit, and 5 unique invitations.
  - The reused reference got no second allocation.
  - A second processor run read nothing.

### Covered by the existing suites (unchanged)

- typed-reference fallback;
- PDF disabled;
- conflicting claims and allocation guards;
- manual CBE;
- expired claims;
- commissions and invitations.

The e2e above runs them together with parallel reads.

### Not tested here

- A real Mistral account's rate limit.
- Docker image memory.
- Several containers.

### Modelled results (6 s per screenshot, fake clock, local)

| Slots | Burst 10 (all done / worst total) | Burst 20 | Burst 50 | Sustained 50/min for 10 min |
|---|---|---|---|---|
| 1 | 10 / 60 s | **18 of 20**, 2 timed out | **18 of 50**, 32 timed out | not run (10/min capacity) |
| 2 | 10 / 30 s | 20 / 60 s | **36 of 50**, 14 timed out | not run (20/min) |
| 4 | 10 / 18 s | 20 / 30 s | 50 / 78 s | **469 of 500**, 31 timed out (40/min < 50/min) |
| 8 | 10 / 12 s | 20 / 18 s | 50 / 42 s | **500 of 500**, worst 7.6 s, peak 5 slots in use |

Throughput is **slots × 60 / seconds per screenshot**: 10, 20, 40 and 80 per minute at 6 s.

## 5. Capacity for 3,000 registrations in one hour

**Assumptions:**
- 50 screenshots per minute is the worst case (every registration sends one).
- 6 s per Mistral read is assumed, **not measured on the VPS**. The live `latencyMs` will tell you the real value.

**At 6 s:**
- 1 slot handles 10 per minute and 2 slots 20; at a 50-per-minute peak both fail most customers' 120 s deadline.
- 4 slots handle about 40 per minute, falling slowly behind at a sustained 50 per minute.
- 8 slots handle about 80 per minute and keep up with headroom.
- If Mistral is slower, for example 12 s, 8 slots give about 40 per minute.

**The VPS (2 vCPU, 4 GB) is not the bottleneck in Mistral mode.** The processor mostly waits on the network. Each slot holds one screenshot plus its base64 copy, a few MB each. 8 slots should stay well inside the 1 GB container limit, but this was **not measured**.

**The binding limits are elsewhere:**
1. **Mistral budget (configured, not changed):**
   - Daily 400 requests, 400 pages, $2. Monthly 2,000 requests, 2,000 pages, $10. Priced at $5 per 1,000 pages (published price $4).
   - 3,000 screenshots need about 3,000 requests: about $15 budgeted, about $12 at the published price.
   - With today's limits, **only the first 400 of the day are read by Mistral**. Everyone after that is asked to type the reference, which still verifies against the merchant SMS.
   - Raising the limits is your decision, for example daily 3,500 requests and pages at $20, and monthly to match.
2. **Mistral account rate limit:** unknown and not tested. 8 slots at 6 s is about 1.3 requests per second. A 429 waits Retry-After (at most 5 s) and is not billed; repeated 429s open the circuit breaker, and customers then type the reference.
3. **The merchant SMS must arrive first** (Telebirr): the phone and Worker path from 024.
4. **The Worker and D1 side was not load-tested here**: claim writes, allocations, Telegram sends and the outbox. Telegram's own sending limits apply to the invitations.

**Recommendation:** start staging at **2 slots** (runbook §3). Measure `latencyMs.p95` and Mistral rate-limit counts, then raise to 4. Use 8 only after a campaign rehearsal **and** a budget decision. Do not promise 50 screenshots per minute until the real per-read time is measured.

To measure real queue wait and end-to-end time in D1 (read-only):

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.round2.jsonc --command "SELECT count(*) n, round(avg((julianday(finished_at)-julianday(created_at))*86400),1) avg_s, max((julianday(finished_at)-julianday(created_at))*86400) max_s, sum(error='timeout') timeouts FROM receipt_jobs WHERE created_at > datetime('now','-1 day')"
```

## 6. Remaining bottlenecks and risks

- **The Mistral daily budget (400) caps a 3,000-receipt hour.** This is a founder decision.
- **Real Mistral latency and rate limit are unmeasured.** Every throughput figure here is modelled.
- **Legacy mode stays one at a time.** It is the rollback path only.
- **Single-flight shares a result between identical screenshot bytes**, which is pre-026 behaviour. The Worker's claim checks still decide each customer.
- **The circuit breaker is shared:** 3 consecutive outages across all slots pause Mistral for everyone. This is intended.
- **Not built:** the Docker image, so its memory with 8 slots was not measured. No VPS run.

## 7. Verification

`npm run verify` exited 0 on the 026 code:
- Typecheck and lint pass.
- Tests: **1,247 passed, 2 skipped (the known opt-in ones), 0 failed**, in 79 test files plus 1 skipped. That is 1,222 at 024 plus 25 new: 24 unit and 1 end-to-end.
- No existing test was changed or disabled.
- Worker dry run: bundles at 1,381.92 KiB (gzip 301.66), the same as 024, because the Worker is unchanged.
- The receipt processor, managed OCR, budget, Worker contract, allocation and invitation suites are part of that run.

## 8. Deployment and rollback

See `docs/runbooks/receipt-processor-concurrency-026.md`. It covers:
- building and tagging `final-026-<commit>`;
- keeping the current 021 image;
- setting `RECEIPT_PROCESSOR_CONCURRENCY=2`;
- the readiness and slot-metric check;
- the acceptance checklist;
- increasing the slots;
- returning to 1 slot without losing queued payments;
- rolling back to the image.

This is a processor-only deployment: no Worker, migration or APK change.

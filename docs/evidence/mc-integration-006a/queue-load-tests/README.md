# Campaign-scale backend and receipt queue (WO-112, MC-REC-004)

Run 2026-12-14 on the owner's laptop (i7-12700H, Node 22.19), with other projects open. All data is **synthetic planning data**, not client records. Two kinds of numbers appear below; they are labelled every time:

- **Measured (in-process):** real Worker code timed on node:sqlite (the test D1 shim). This shows the CPU cost of our queries and aggregation. It does **not** include Cloudflare D1 network latency.
- **Simulated:** reading time per receipt is a fixed number; the reader is mocked. This is **not OCR throughput**. Real reading speed on the OVHcloud VPS-1 still has to be measured there.

## 1. Receipt queue: MC-REC-004 found and fixed

**Defect.** `sweepReceiptJobs` failed every job that had been queued for more than 3 minutes, even while the processor was healthy and working through a backlog. One processor reads one receipt at a time, so about 3 minutes' worth of reading was the most the queue could hold; the rest were rejected.

**Second defect, found by the same test.** A job failed by the sweep queued its customer notice, but the lease route did not send it. When the queue emptied, those notices went out only through the 5-minute cron at 25 per run, so about 50 minutes for 250 customers.

**Fix** (`apps/worker/src/receipts/index.ts`):
- A queued job now times out after **3 minutes only if the processor is down** (no lease poll for 2 minutes, the existing `PROCESSOR_STALE_MS`).
- While the processor is polling, a job may wait **up to 10 minutes** (`QUEUE_MAX_WAIT_MS`). That cap bounds customer waiting; after it the customer gets the existing "enter it manually" message.
- When the sweep fails any job, the lease route sends one outbox batch, as the result route already did.

**Test:** `tests/e2e/receipt-queue.test.ts`, through the real bot flow (each customer starts, picks a language, answers, registers, opens Submit Receipt, sends a photo) and the real `/receipts/*` routes. Customer #2 cancels while waiting. Default run is 100 jobs; the staged run is `QUEUE_SCALE=1 npx vitest run tests/e2e/receipt-queue.test.ts` (output: `queue-run.txt`, 8/8 passed).

| Queued | Simulated time per receipt | Read | Timed out (told to enter manually) | Cancelled | Old 3-min rule would have read | Simulated time until every customer was told | Measured Worker time per job |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 0.8 s | 99 | 0 | 1 | 99 | 79 s | 2.2 ms |
| 100 | 2.5 s | 99 | 0 | 1 | 73 | 248 s | 2.4 ms |
| 250 | 0.8 s | 249 | 0 | 1 | 226 | 199 s | 2.1 ms |
| 250 | 2.5 s | 241 | 8 | 1 | 73 | 603 s | 2.3 ms |
| 500 | 0.8 s | 499 | 0 | 1 | 226 | 399 s | 2.6 ms |
| 500 | 2.5 s | 246 | 253 | 1 | 73 | 625 s | 2.7 ms |

The simulated speeds: 0.8 s is the laptop average from MC-OVERNIGHT-002 (`docs/evidence/mc-overnight-002/processor-load.md`, synthetic receipts). 2.5 s is one screenshot read inside the Linux container in this batch (`../container/README.md`).

Checked in every stage:
- Each job leased once. No double reading.
- A repeated result for a finished job gets 409: no duplicate result and no second notice.
- Every customer's last message matches the job's real state: read → "Are these details correct?"; timed out → the manual-entry message; cancelled → nothing more.
- Exactly one notice per job that was not cancelled.

Two more cases:
- Processor down: 19 of 20 waiting jobs fail after 3 minutes with a notice (#2 had cancelled), and new receipts are not queued (existing behaviour).
- Processor healthy but busy: a job that has waited 5 minutes is kept. The old rule failed it.

**Remaining limits:**
- The sweep fails at most 50 jobs per poll. While it catches up, a few jobs just past the 10-minute cap are still read (246 instead of 241 in the last row): those customers get their details late rather than an error.
- With one processor at 2.5 s per receipt, a burst of 500 receipts at once leaves about half the customers on manual entry. For scale: 5,000 enrollments over 14 days is about 360 a day. A burst of 500 receipts in the same minute is unlikely, but a peak hour after an influencer post could reach 100+. Options if real VPS timing is slow: a second reader process on the same 4 GB VPS (the measured peak is about 0.6 GB per reader), or a longer cap. Neither has been built or decided.
- Lease expiry, late results from a stale processor, cancellation during reading and manual-entry fallback are covered by the existing tests in `telegram-native.test.ts` (SEC-06, "cancelling during processing", "processor down").

## 2. Database and dashboard at campaign scale

**Test:** `tests/e2e/campaign-scale.test.ts`, opt-in with `CAMPAIGN_SCALE=1` (output: `campaign-scale-run.txt`, 2/2 passed).
- **Seeding:** SQL bulk insert into the real schema with all triggers active. Allocations pass the real guard trigger.
- **Source mix:** 40% Influencer 1 link, 30% Influencer 2, 20% M_S Trading, 10% not yet attributed.
- **Rows included:** paid and pending enrollments, review and rejected claims, unmatched credits, finished receipt jobs and audit history.
- **Timings:** the real `loadDataset`, `computeAnalytics`, the HTTP endpoint with a real session, `generateDailyReports`, and 200 new registrations and claims.

| Measured (in-process, node:sqlite) | Plan: 25,000 prospects / 5,000 paid | Stress: 50,000 / 10,000 paid |
|---|---:|---|
| Pending enrollments, audit rows | 1,200 / 11,602 | 2,200 / 22,602 |
| Analytics correct (verified payments, revenue, users = independent SQL count) | yes | yes |
| Rows read per dashboard load | 49,500 | 99,000 |
| `loadDataset` median | 169 ms | 470 ms |
| `computeAnalytics` median | 298 ms | 654 ms |
| `/dashboard/api/analytics` end to end, median | 492 ms | 1,119 ms |
| Response size | 6.1 KB | 6.1 KB |
| Daily report generation (once per day; skipped when the day already exists) | 1.07 s | 2.25 s |
| One registration + claim (service code) | 3.7 ms | 3.0 ms |
| Duplicate allocations / entitlements on the full table | 0 / 0 | 0 / 0 |

**Indexes.** The hot single-row lookups use indexes: claim and credit by reference, participant by Telegram id, the receipt daily limit (covering index), and the receipt lease (status index). The dashboard and report read whole tables by design: they aggregate everything.

**What this means for Cloudflare (estimates, not measured on Cloudflare):**
- Dashboard CPU grows linearly with the number of participants: about 0.5 s per load at plan scale and 1.1 s at stress scale on this laptop. Workers Paid allows 30 s of CPU per request by default, and 30M CPU-ms a month are included, which is roughly 30,000–60,000 dashboard loads. A client refreshing the dashboard all day stays well inside that.
- D1 rows read: about 50k per dashboard load. The included 25 billion rows a month is not a constraint.
- No change made. If the dashboard gets slow at stress scale on Cloudflare, the first fix is to cache the analytics result for a minute. Not built.

**Not tested here:** real D1 latency, concurrent dashboard users, Cloudflare CPU limits, Telegram API rate limits for broadcast-style notice bursts. Those need the staging environment (`docs/runbooks/production-deployment.md`).

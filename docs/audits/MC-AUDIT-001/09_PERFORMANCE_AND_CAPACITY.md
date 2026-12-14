# 9. Performance and capacity

Measured on a Windows 11 laptop (Intel i7-12700H, 16 GB, Node 22.19.0) and in the linux/amd64 processor container limited to 2 CPUs and 4 GB on the same machine. **Neither is the target VPS.** A VPS vCore is usually slower than a laptop performance core; by how much is unknown until it is measured.

Scripts: `diagnostics/stage-profile.mjs`, `diagnostics/capacity.mjs`, `diagnostics/encode-cost.mjs`. Data: `metrics.json`, `docs/evidence/mc-audit-001/capacity-summary.json`.

## Where a screenshot's time goes

Twelve new screenshots, 916 x 1717, production reader, warm:

| Stage | Median | Share of 8.6 s |
|---|---|---|
| Job acquisition, download, result post | not measured against a real network; local only | |
| Decode and scale | 22 ms | under 1% |
| QR scan | 223 ms | 3% |
| OCR pass 1 (page) | 1,660 ms | 19% |
| OCR passes 2 to 5 (rows, three rotations) | 7,081 ms | **74%** |
| of which PNG re-encoding, per pass | 538 ms | about a third of each pass |
| of which recognition, per pass | 1,136 ms | |
| Parsing and merging | under 5 ms | negligible |
| Serialization, child-process messaging | not separately visible; total minus the above is about 0.1 to 0.3 s | about 2% |
| **Total** | **8,595 ms** (min 5,432, max 11,047) | |

The four extra passes changed the extracted fields in 0 of 12.

Other inputs:

| Input | Time | Passes |
|---|---|---|
| Text PDF (6) | 366 to 473 ms; about 90% is rendering page 1 for the QR scan | 0 |
| Scanned PDF, 1 page | 2,727 ms | 2 |
| Older-suite screenshot, complete after pass 1 | 0.6 to 1.0 s | 1 |
| Older-suite screenshot, two-column | 1.3 to 1.9 s | 2 |
| Older-suite screenshot, reference never found | 1.9 to 3.4 s | 5 |

## Why 9 seconds (the work order's candidate causes)

| Candidate | Verdict | Evidence |
|---|---|---|
| Additional OCR passes | **Main cause** | 74% of time; AUD-05 |
| Row-by-row processing | Part of the above: one of the four extra passes, no benefit on this set | |
| Repeated image encoding | **Contributing**, about 2.5 s of the 8.6 s across five passes | AUD-06 |
| High image resolution | Contributing: half size halves a pass with no loss here | Document 3; AUD-16 |
| Model initialization | Not a cause when warm: 0.3 to 0.5 s once per reader process | |
| Child-process startup | Not a cause when warm: about 2 s on the first screenshot only | cold 8.5 s against 6.4 s warm for the same file |
| Repeated image decoding | No: decoded once | |
| Inefficient preprocessing | No: 22 ms | |
| OCR configuration | Only in the sense of the pass policy | |
| Unnecessary QR scanning | Minor: 0.2 s, once | |
| Parsing | No | |
| Interprocess communication | No | |

## Process lifecycle and reuse

One processor process, one reader child, one Tesseract worker, all long-lived. The child is replaced after a timeout, a crash, or when its memory passes 450 MB. The model is loaded once per child. This is sound; nothing is reloaded per receipt.

## One slot and two slots

Twelve screenshots, all jobs available at once:

| Environment | Slots | Wall time | Per minute | Median per job | CPU cores busy | Peak memory per reader |
|---|---|---|---|---|---|---|
| Laptop, Windows | 1 | 91.0 s | 7.9 | 8.2 s | 1.01 | 242 MB |
| Laptop, Windows | 2 | 49.3 s | 14.6 | 8.6 s | 2.02 | 237 MB each |
| Container, 2 CPU / 4 GB | 1 | 79.4 s | 9.1 | 7.2 s | 1.02 | 336 MB |
| Container, 2 CPU / 4 GB | 2 | 46.8 s | 15.4 | 8.3 s | 1.96 | 319 and 347 MB |

Text PDFs: 7 in 6.1 s on one slot.

Reading these:

- One reader uses exactly one core. Recognition is single-threaded.
- Two readers nearly double throughput and fit easily in 4 GB (about 0.7 GB together, plus the parent).
- On a 2-vCore machine two readers use both cores completely, leaving nothing for the operating system, the poller, or a spike. Per-job time rose about 15% in the container with two slots.
- **The processor does not support two slots today.** `server.mjs` is a single instance by design (the health port is its lock) and `poller.mjs` handles one job at a time. The measurement above drove two readers from a test script. The Worker side already tolerates competing pollers (lease update is conditional). Adding a second slot is a small change but it is a change, and it should follow the VPS benchmark, not precede it.

## Campaign load

Average load is not a concern. 5,000 enrollments in 14 days is about 15 receipts an hour; 10,000 is about 30. One slot at today's worst case handles about 470 an hour on this laptop.

Bursts are the concern. **The table below is arithmetic on measured service times, not a load test.** It assumes N receipts arrive at once, one job per customer, and the current rule that a job still waiting after 10 minutes is failed and the customer is offered manual entry.

| Receipts at once | Today: 8.6 s each, 1 slot | Today, 2 slots (not yet supported) | After removing redundant passes: about 1.9 s, 1 slot | Text PDFs: 0.45 s |
|---|---|---|---|---|
| 10 | all read; last waits 1.3 min | all; 0.6 min | all; 0.3 min | all; 5 s |
| 50 | all; last waits 7.0 min | all; 3.4 min | all; 1.6 min | all; 22 s |
| 100 | 70 read, 30 time out | all; 7.0 min | all; 3.1 min | all; 45 s |
| 250 | 70 read, 180 time out | 140 read, 110 time out | all; 7.9 min | all; 1.9 min |
| 500 | 70 read, 430 time out | 140 read, 360 time out | 316 read, 184 time out | all; 3.7 min |

On a VPS that is k times slower, divide the "read" counts by k. The earlier simulated test (500 jobs at an assumed 2.5 s: 246 read, 253 timed out) agrees with this arithmetic.

Backend reconciliation time is not a factor: claim and credit matching are a few indexed queries per event. The campaign-scale database test (`tests/e2e/campaign-scale.test.ts`) is opt-in and was not run in this audit.

## Is the 2-vCore, 4 GB VPS suitable?

- **Memory: yes.** About 340 MB per reader measured; the 25 MP worst case was measured earlier at about 390 MB, with recycling at 450 MB. Two readers and the parent stay under 1.2 GB.
- **CPU: probably, after AUD-05, and unproven until benchmarked.** With single-pass reading, one slot has roughly four times today's capacity. If the VPS is 2x slower than this laptop, that is still about 15 screenshots a minute.
- **Timeouts: a risk today.** A 5-pass read of a larger real screenshot (1080 x 2400 has 1.65x the pixels of the fixtures) on a slower core could approach the 60-second job limit. After AUD-05 this margin is comfortable.

## Queue limits

| Limit | Value | Comment |
|---|---|---|
| Wait while the processor is healthy | 10 min | Reasonable as a customer promise only if a burst can clear in that time: see the table |
| Wait while the processor is down | 3 min | Reasonable |
| Processor considered down | no poll for 2 min | Reasonable (it polls every 2 s) |
| Lease | 2 min, re-offered once | Fine for a 60 s job limit |
| Job time limit | 60 s, hard kill at 65 s | See timeout risk above |
| Retry interval | 4 s fixed | Owner decision, implemented |
| Per customer | 1 active job; 10 receipts a day | Reasonable |
| Cancellation | Immediate; late results refused | Correct |

No limit should change before the VPS is measured, and the waiting limits are a business policy that has not been formally approved (document 15).

## VPS benchmark plan

Run once the VPS exists, before any tuning. About half a day.

1. Build the container from the release commit; run it with `--network none` and the fixtures mounted read-only.
2. `capacity.mjs` on the older synthetic screenshots and on the new fictional set: 1 slot, then 2 slots. Record median, 95th percentile, maximum, cores busy and peak memory.
3. A 30-minute soak: 500 mixed jobs on one slot; watch memory growth and child recycling.
4. Three real-size phone screenshots (1080 x 2400), synthetic content, to check the 60-second margin.
5. Repeat step 2 after the single-pass change lands.
6. From the measured service time s: capacity per 10 minutes is 600 / s per slot. Choose slots and waiting limit so that the largest expected burst clears.

Success criteria to agree in advance: 95th percentile under 10 s for a screenshot; no job over 30 s; peak memory under 500 MB per reader; no growth over the soak.

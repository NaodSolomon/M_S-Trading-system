# Receipt processor load and resource test (WO-087)

Date: 2026-12-13. Command: `node services/receipt-processor/load.mjs --json docs/evidence/mc-overnight-002/processor-load.json`.
Raw results: `processor-load.json` (final run) and `processor-load-1core.json` (the same load pinned to one CPU
core; it ran before child recycling was added).

**Synthetic receipts only.** These are generated layouts, not real bank receipts. Real receipts may be slower or read
less accurately. The numbers describe this laptop and do not guarantee production capacity.

## Set-up

- Machine: Intel i7-12700H laptop (20 logical CPUs), 16 GB RAM, Windows 11, Node 22.19. Free RAM was only about
  1–2 GB during the runs, because other projects were open.
- The test uses the same isolated reader as `server.mjs`: one reader child process, heap cap 384 MB, and from this
  batch on, recycling above 450 MB.
- Jobs are read **one at a time**, like the server, which leases one job, reads it and posts before taking the next.
  For the "simultaneous" and "queued" stages, latency runs from the moment all jobs were submitted to each result, so
  it includes waiting in the queue.
- Load was raised in stages; malformed and oversized files ran last.

## Results (final run)

| Stage | Jobs | Wall time | Median latency | P95 | Max | Time per job (median / max) | As expected | Reader peak RSS | CPU (% of one core) |
|---|---|---|---|---|---|---|---|---|---|
| 10 consecutive | 10 | 7.8 s | 835 ms | n/a (n < 20) | 933 ms | 835 / 933 ms | 8/10 ¹ | 258 MB | 114 % |
| 25 submitted at once | 25 | 18.5 s | 9.6 s | 17.6 s | 18.5 s | 826 / 982 ms | 20/25 ¹ | 261 MB | 111 % |
| 50 queued (including rotated photos) | 50 | 39.1 s | 18.5 s | 37.6 s | 39.1 s | 830 / 1,144 ms | 42/50 ¹ | 270 MB | 107 % |
| Large files ² | 6 | 18.5 s | 1.8 s | n/a | 9.9 s | 1.8 / 9.9 s | 3/6 ¹ | 535 MB | 110 % |
| Refused inputs ³ | 4 | 0 s | 1 ms | n/a | 4 ms | | 4/4 | | |
| 20 malformed + 3 PDF bombs, then a valid file | 24 | 78.2 s | 8 ms | 22.2 s | 26.0 s | | 24/24 | 349 MB | 14 % |

- Completion: 100 % of jobs returned a result. No crash reached the processor itself.
- Startup (first job, OCR model load): 1.8 s. Restart (new child plus model reload, then one job): 2.0–4.1 s.
- Every queued job finished well inside the Worker's 3-minute queue timeout. The slowest of 50 took 39 s.

¹ **Every wrong result was flagged.** Each one was the known O/0 confusion (MC-REC-003): the scanned telebirr PDF read
`TBSYNO00042` and the noisy PNG read `FT26SYNOOO1A`. All of these carried the "please compare the reference with your
receipt" flag, and the amounts were always right. Because matching is exact, a misread reference cannot match someone
else's payment; at worst the claim goes to manual review.

² Large files: a high-resolution PNG (508 KB), a 24.8 MP JPEG at the new pixel limit, a noisy 3 MB PNG, and scanned
PDFs of 3 and 10 pages (3 read). The last file was a 39.6 MP JPEG over the new limit, refused before decoding (`too_large`).

³ Refused inputs: an 11-page PDF, a file over 10 MB, a PNG whose header claims 20,000 × 20,000 px, and an encrypted PDF.
All were refused in milliseconds, with no decoding.

## Memory: what changed

| Measurement | Result |
|---|---|
| One file in a fresh reader child | 3 MP 223 MB, 12 MP 283 MB, 20 MP 332 MB, 25 MP 356–388 MB, 30 MP 380 MB |
| A 39.6 MP image (the old limit) after other jobs | **645 MB** peak |
| A long-lived child after a mixed run | grew to about 490–570 MB |
| Processor parent process (no OCR loaded) | about 70 MB |

Changes made in this batch:

1. **Pixel limit lowered from 40 MP to 25 MP** (`limits.mjs`). Phone screenshots are about 2–3 MP and Telegram photos at
   most about 5 MP, so only very large camera originals sent as files are refused. Those customers can type the
   reference instead.
2. **The reader child is replaced** once its memory passes `RECEIPT_RECYCLE_MB` (default 450 MB). That happened once in
   the final run (489 MB). The transient peak before replacement was 535 MB.
3. PDF bombs still take 20–26 s each to reach the heap cap and be killed. A customer can have only one receipt in
   progress and 10 per day, so this cannot block other customers for long.

## Is 1 vCPU and 1 GB RAM enough?

- **CPU:** the reader uses about one core while working (107–114 %). Pinned to one core of this laptop, times were
  nearly the same (median 790 ms per receipt). A cloud vCPU is usually slower than a laptop performance core, so expect
  roughly 1–3 s per normal receipt. At the expected volume (hundreds of receipts a day, not per minute) one vCPU is enough.
- **Memory:** about 70 MB for the parent, up to about 540 MB for the reader child at worst, plus the operating system
  and Docker (about 150–250 MB). That fits 1 GB, **but with little headroom**.
- **Recommendation:** a 1 GB machine is workable only with `RECEIPT_RECYCLE_MB=350`, a container memory limit of
  768 MB and 1 GB of swap. **2 GB is the recommended size**, keeping the defaults. Not measured on a real 1 GB Linux machine.

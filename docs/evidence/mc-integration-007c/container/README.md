# Receipt processor in a 2 vCPU / 4 GB container (WO-199, WO-201)

**What this is:** the production reader (`services/receipt-processor/reader.mjs`) run inside the receipt-processor images under the resource limits of the planned VPS-1 (2 vCPU, 4 GB RAM), on the laptop, on 2026-12-15.

**What this is not:** a measurement on the OVHcloud VPS. Nobody has accessed the VPS. Its specification (2 vCPU, 4 GB, 40 GB, Ubuntu, x86-64) is still unverified. The laptop CPU is not the VPS CPU, so the times are an estimate. The memory and process counts transfer better than the times.

Raw numbers: [results.json](results.json).

## Images

| Image | Build | Size | Runs as | OCR engines |
|---|---|---|---|---|
| `ms-trading/receipt-processor:007c-test` | `docker build -f services/receipt-processor/Dockerfile .` (default last stage) | 523 MB | `node` (uid 1000) | Tesseract only |
| `ms-trading/receipt-processor:007c-paddle-test` | `docker build -f services/receipt-processor/Dockerfile --target paddle .` | 2.69 GB (Python venv 1.4 GB, models 13 MB, node_modules 136 MB) | `app` (uid 1000) | Tesseract and PaddleOCR (tesseract, paddle, hybrid) |

During the build, `fetch_models.py --check` checked the PaddleOCR model files against `paddle/models.lock.json` (SHA-256). A changed model fails the build. Page mode 6 (MC-REC-018) was confirmed inside both images.

## Defect found by this run: MC-OCR-001 (fixed)

In the first container run, every PaddleOCR request failed with `NotImplementedError: ConvertPirAttribute2RuntimeAttribute not support [pir::ArrayAttribute<pir::DoubleAttribute>]` (`onednn_instruction.cc`). The result was paddle 0/20 and hybrid 11/20, because hybrid fell back to Tesseract alone. The sidecar had oneDNN switched on by default on Linux. The same error had already been seen on Windows. With `PADDLE_MKLDNN=0`, PaddleOCR read the receipt correctly in the same container. The default is now off on every platform (`paddle/ocr_sidecar.py`). Every number below was measured after the fix, on the rebuilt image.

## Results: 20 synthetic stress receipts (set S), hardened container

Limits: `--cpus 2 --memory 4g --pids-limit 64 --read-only --tmpfs /tmp:size=64m --cap-drop ALL --security-opt no-new-privileges:true --network none`.

| Engine | Readers in parallel | Automatic references | Median | p95 | Receipts per minute | Peak memory | Peak / mean CPU | Peak processes |
|---|---|---|---|---|---|---|---|---|
| tesseract | 1 | 12/20 | 934 ms | 3,283 ms | 55 | 266 MiB | 142% / 101% | 14 |
| tesseract | 2 | 12/20 | 1,228 ms | 4,384 ms | 80 | 380 MiB | 202% / 171% | 15 |
| hybrid | 1 | **19/20** | 1,295 ms | 9,707 ms | 22.9 | 726 MiB | 215% / 146% | 38 |
| hybrid | 2 | 18/20 | 1,972 ms | 23,386 ms | 22.7 | 1,363 MiB | 215% / 169% | **64 (limit reached)** |
| paddle | 1 | 19/20 | 3,460 ms | 9,210 ms | 14.1 | 795 MiB | 201% / 187% | 38 |

Reading the table:

- **Hybrid reads as many references as PaddleOCR alone (19/20), in about 60% of the time.** PaddleOCR reads the whole page only when Tesseract's result is not safe: 6 of 20 receipts on set S and 7 of 27 on set A (host benchmark). Otherwise it re-reads only the crop of a reference that contains O, I or L.
- **The stress set is deliberately hard.** It contains small fonts, rotation, compression, dark mode and look-alike characters such as O/0 and I/1. On ordinary clear screenshots, hybrid behaves almost like Tesseract, because PaddleOCR is rarely needed.
- **A second hybrid reader gains nothing.** Two PaddleOCR processes compete for the same 2 vCPUs. Throughput stayed at 22.7 per minute, p95 rose to 23 s, the run hit the 64-process limit, and one receipt lost its automatic reference. It became a reference-only fallback, not a wrong result. The processor already handles one job at a time (`poller.mjs`), so **run one processor per VPS**.
- **The first receipt includes model loading.** Readers start lazily, so `coldMs` is about 0 here. Loading shows up in the first file's time instead. Host measurement: Tesseract worker about 150 ms; PaddleOCR sidecar load in [../ocr-benchmark/](../ocr-benchmark/).
- **Memory is well inside 4 GB.** The peak was 795 MiB with one reader. No run was killed for running out of memory (`oom=false` on all runs).

## Health and readiness in the hardened container

`server.mjs` ran in the paddle image with `OCR_ENGINE=hybrid`, under the same limits, but with `--pids-limit 128` and network access. It polled the isolated 007C Worker on port 8799, never the founder's Workers.

- `/health` returned 200 with `alive: true, status: operational, ocrEngine: hybrid`.
- `/ready` returned 200 with `ready: true` and `consecutiveFailures: 0`.
- Docker's container health check reported `healthy`, running as user `app`.

The processor refuses to send its token over plain http except to a loopback address, and that rule was not changed. As in 006A, a relay container forwarded `127.0.0.1:8799` to `host.docker.internal:8799`, and the processor shared the relay's network namespace. In production the processor uses `https://` and needs no relay. The token was passed through an env file that was deleted afterwards. It never appeared in a command line or a log. The readiness behaviour during an outage (fixed 4-second retry, `/ready` returns 503 while reconnecting) was verified in 006B on the same `server.mjs` and was not repeated here.

## Recommended deployment limits (VPS-1)

| Setting | Value | Why |
|---|---|---|
| Image | paddle target, `OCR_ENGINE=hybrid` | 19/20 versus 12/20 for Tesseract on the stress set, for about 450 MiB more memory |
| Processors per VPS | 1 | A second reader gave no throughput and hit the process limit |
| `mem_limit` | 2g | Measured peak 795 MiB; leaves room for larger photos |
| `cpus` | 2 | All of VPS-1 |
| `pids_limit` | 128 | Measured 38 with one reader; 64 was reached with two |
| `/tmp` tmpfs | 64m | Enough in every run; the reader works in memory |
| `PADDLE_THREADS` | 2 | One per vCPU |
| `PADDLE_MKLDNN` | 0 (default) | MC-OCR-001 |
| Rollback | `OCR_ENGINE=tesseract`, or the Tesseract-only image | No code change needed |

Capacity estimate, not measured on the VPS: at about 23 hard receipts per minute, a burst of 500 receipts in 10 minutes after a promotion would clear in about 22 minutes. Customers wait in the queue; nothing is lost. The campaign target of 5,000 enrollments in 14 days, and the stress target of 10,000, average 15 to 30 receipts per hour.

## Reproduce

```bash
node tests/bench/container/dump-stress.mjs <dir>/fx       # the 20 synthetic receipts (byte-identical to the measured set)
cp tests/bench/container/run.mjs <dir>/
docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:007c-test .
docker build -f services/receipt-processor/Dockerfile --target paddle -t ms-trading/receipt-processor:007c-paddle-test .
BENCH_DIR=<dir> bash tests/bench/container/measure.sh ms-trading/receipt-processor:007c-paddle-test hybrid 1
```

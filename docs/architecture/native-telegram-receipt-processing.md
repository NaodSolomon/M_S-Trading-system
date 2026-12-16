# Native Telegram receipt processing (WO-071..078)

Status: implemented and tested locally. It was tested with generated **synthetic** receipts, the mock Telegram transport and one run on real `wrangler dev`. It has **not** been tested with genuine CBE or telebirr receipts, so accuracy on real layouts is unknown. It has not been tested against the live Telegram file API, and no production host exists.

## What it does

A customer in the receipt step sends a photo, an image file (JPEG/PNG/WebP) or a PDF. The bot answers "Receipt received. We are reading the payment details." A separate **receipt processor** reads the file in memory and returns only permitted fields. The bot then shows the details, and the customer confirms or corrects them. Manual reference entry is always offered as a fallback.

**Recognition never authorizes a payment.** The confirmed details go through the existing `submitClaim()`. Approval still needs an independent merchant credit (Android receiver or merchant statement) and an admin's review. OCR confidence and QR content are not evidence.

## Architecture (pull model)

```
Customer ──photo/PDF──► Telegram ──update──► Worker (D1)
                                              │ receipt_jobs row: user, enrollment, provider, file_id, kind, size
                                              │ (no bytes stored; Telegram metadata checked first)
Receipt processor ──POST /receipts/jobs/lease (Bearer token)──► Worker   → {id, kind, provider, maxBytes} or 204
                  ──GET  /receipts/jobs/:id/file──────────────► Worker → getFile + download from Telegram, streamed through
                  ──(reads in memory: sniff, OCR / PDF text / render / QR)
                  ──POST /receipts/jobs/:id/result {ok, fields}─► Worker → strict schema, job done
                                                                  → outbox 'flow_notice' → message rendered at delivery
```

Why a pull model:
- The processor needs no public address. It makes outbound HTTPS calls only, so it can run on any small machine without opening a port.
- The Worker never calls it.
- The bot token stays in the Worker. The processor never sees it or the authenticated Telegram file URL; the Worker fetches the file and passes the bytes through.

Why not inside the Worker: OCR needs about 0.3–3 s of CPU per receipt and about 280 MB of memory (measured below). That exceeds a Cloudflare Worker's 128 MB memory and its CPU-time budget. Running OCR there would not be reliable.

## Components

| Piece | File | Notes |
|---|---|---|
| Attachment intake, job queue, processor routes, sweep | `apps/worker/src/receipts/index.ts` | Routes exist only when `RECEIPT_PROCESSOR_TOKEN` (32+ chars) is set; constant-time token check |
| Conversation (steps, outcomes, notices) | `apps/worker/src/telegram/customer.ts` | `attachment()`, `applyOutcome()`, `renderNotice()` |
| Telegram file download | `apps/worker/src/telegram/client.ts` `downloadFile()` | 20 s timeout, streamed size cap; URL never logged or returned |
| Reader | `services/receipt-processor/reader.mjs` | tesseract.js 7 (English, LSTM, local model), pdf.js 6 legacy build, jsQR, @napi-rs/canvas |
| Service | `services/receipt-processor/server.mjs` | Poll loop, health port 127.0.0.1:8790 (also the single-instance lock), bounded retries, graceful Ctrl+C |
| Tools | `cli.mjs` (read one file, masked; write synthetic fixtures), `bench.mjs` | |
| Field extraction | `packages/domain` `extractReceiptDetails()` | Same extractor as the retired website reader |

## Limits and safeguards

| Concern | Control |
|---|---|
| Wrong state | Files are accepted only after Submit Receipt and a provider choice. Otherwise "To send a receipt, tap Submit Receipt first." Nothing is queued and nothing is downloaded |
| File type | Telegram metadata first: photo, or document MIME `image/jpeg|png|webp` or `application/pdf`. Then the processor checks magic bytes (the declared type is not trusted) |
| Size | 10 MB (declared size, streamed download cap in the Worker and again in the processor) |
| Dimensions | Photo sizes over 10,000 px are skipped. The processor reads image headers and refuses over 10,000 px a side or 25 MP before decoding (lowered from 40 MP in MC-OVERNIGHT-002 after load testing) (decompression bombs) |
| PDF | More than 10 pages refused; first 3 pages read. Encrypted PDFs give `encrypted`, malformed ones `malformed`. `isEvalSupported:false`, no XFA, no font loading, no auto-fetch: embedded content is never executed |
| Time | Job limit 60 s in the processor (a local read only; the customer's whole attempt is 120 s since 019C). On timeout the OCR worker is replaced, and the abandoned job is stopped before its next step. Lease 2 min, 2 attempts. A job not picked up within 3 min fails as `timeout` and the customer is told |
| Duplicates | Unique (enrollment, Telegram `file_unique_id`). The same file while reading gets "still reading". After reading, the stored result is reused. One open job per user |
| Rate limit | None per customer since MC-LIVE-TESTING-018 (D-118): one active job per customer, the same file once per enrollment |
| Concurrency | One job at a time per processor. The lease update is atomic, so several processors could share the queue (not needed at this volume) |
| Processor down | If the processor has not polled for 2 min, nothing is queued: "temporarily unavailable" with [Try Again] [Enter Reference Manually] |
| Cancel / stale results | Cancel marks the job cancelled. A later result gets 409 and no message is sent. A notice is rendered only if the customer is still waiting on that exact job |
| Language | Notices are queued without text and rendered at delivery in the customer's current language |
| Result schema | Strict: provider, reference, amountMinor, payerSuffix, receiverSuffix, status, occurredAt, qrReference, conflict. Anything else gives 400. Names, balances and raw text never leave the processor |
| OCR vs QR | A QR reference that differs from the OCR reference (beyond 0/O and 1/I/L misreads) sets `conflict`. The customer is asked for another receipt or manual entry |
| Opaque CBE receipt tokens | Never turned into an FT reference. A QR that is a URL is untrusted text: never opened or fetched |
| Logs | Processor: job id prefix, kind, field count, timings. Worker: error class names only. No token, URL, reference or amount |
| Secrets in transit | The processor refuses plain http to a non-loopback address, so the token travels only over https or on this machine |

## Privacy and retention

What the customer is told (N02): "Your receipt will be processed to extract payment information. Please do not send unrelated documents or secret codes." The bot does **not** say the file stays on their device. It does not promise deletion from Telegram, because Telegram keeps the files customers send to bots under its own policy.

What we keep:
- **The receipt file: nothing.** It passes through the Worker in memory and is processed in memory: tesseract `cacheMethod:'none'`, no temporary files. The processor zeroes its buffer after use.
- **The permitted fields:** stored in `receipt_jobs.result` (in the list above; no names, balances or full account numbers).
- **Retention:** finished jobs are deleted after **7 days** by the scheduled sweep. That period is proposed and needs owner approval (D-005B-4).

This is a new processing activity compared with the earlier browser-only reader, so it needs owner and client privacy approval before release (privacy release gate).

## Measured performance (synthetic fixtures, this laptop)

From `docs/evidence/mc-integration-005b/receipt-benchmark.json`: i7-12700H, 16 GB RAM, Node 22.19, 5 runs each, sequential, one reader.

| Workload | Median | Max | CPU (median) |
|---|---|---|---|
| Image PNG with QR (CBE layout) | 821 ms | 837 ms | 890 ms |
| Image JPEG (telebirr layout) | 642 ms | 655 ms | 687 ms |
| Compressed photo (45 % scale, upscaled for OCR) | 691 ms | 771 ms | 749 ms |
| Rotated photo (90°; up to 3 extra OCR passes) | 2,876 ms | 3,036 ms | 2,923 ms |
| PDF with text layer + QR render | 314 ms | 472 ms | 469 ms |
| Scanned PDF (render + OCR) | 724 ms | 777 ms | 734 ms |
| Encrypted PDF (refused) | 1 ms | 2 ms | 0 ms |

- **Startup:** first job, including loading the model, about 1.1 s. Restart (fresh reader) about 1.1 s.
- **Five receipts arriving together:** about 5.2 s total (queued, one at a time).
- **Memory:** about 115 MB idle, **peak about 280 MB**.
- **Timeout path:** a forced 1 ms limit returns `timeout` in about 0.4 s, and the reader keeps working.
- **End to end on real `wrangler dev`:** sending to details shown took **3.1 s** for a screenshot and **1.1 s** for a PDF. That includes the processor's 2 s idle poll interval (`docs/evidence/mc-integration-005b/workerd-receipt-demo-*.txt`).
- **Storage:** no persistent data. Install footprint about 135 MB (tesseract core 44 MB, English model 14 MB, pdf.js 38 MB, canvas binary 37 MB).

These are synthetic, clean layouts. Real phone photos (glare, skew, small text) will be slower and less accurate. Accuracy on genuine receipts is **unverified** (release gate).

## Production hosting recommendation

The owner's laptop must not be the production processor. The processor needs a small always-on Linux machine or container with outbound HTTPS to the Worker and no inbound port.

| Requirement | Recommendation (based on the measurements) |
|---|---|
| CPU | 1 vCPU is enough. Work is single-threaded at about 1 s per receipt, so one core handles thousands of receipts per hour, far above this campaign's volume |
| RAM | 1 GB (peak process about 280 MB, plus OS headroom) |
| Disk | About 1 GB for Node and dependencies. No data volume |
| Network | Outbound HTTPS to the Worker's domain only. The processor sends the token only over https |
| Runtime | Node 22 LTS. `npm ci --workspace services/receipt-processor`. Run `node services/receipt-processor/server.mjs --worker https://<worker-domain>` under a service manager (systemd or a container restart policy) |
| Secret | `RECEIPT_PROCESSOR_TOKEN` as an environment variable on the host and as a Worker secret (`wrangler secret put`). Rotate by changing both |
| Monitoring | The last poll is recorded in the `receipt_processor_seen_at` setting (not yet shown on the dashboard). Customers automatically get the manual-entry path when the processor is down |
| Maintenance | Monthly dependency and OS updates; review tesseract/pdf.js security advisories |

**Cost.** Nothing was purchased or priced in this batch. The candidate is the cheapest always-on tier of any reputable cloud or VPS provider meeting 1 vCPU / 1 GB, typically a low single-digit to low double-digit USD monthly cost. **Check current prices before deciding.** A container platform that bills per request could cost less at this volume, but it adds about 1 s of model load on each cold start. Owner decision D-005B-5.

## Alternatives considered

- **OCR inside the Worker:** rejected (memory and CPU limits; see above).
- **Telegram Mini App reusing the browser reader:** keeps files on the device, but needs a public https page. It was retired together with the website by the owner's decision that everything happens in the chat.
- **Third-party OCR or AI API:** not allowed (no receipt data to third parties).
- **Python (PyMuPDF/Tesseract binary/ZXing):** comparable quality but a second language stack. The Node stack reuses the existing extractor and tests.

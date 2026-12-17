# MC-037: Unified screenshot and PDF payment verification

Branch `feature/mc-pdf-extraction-037`, from `b0569fd` (`v0.6.0-working-baseline`, unchanged). Local commits only. Nothing deployed, pushed, uploaded or sent.
Runbook: `docs/runbooks/pdf-receipt-verification-037.md`. Evidence: `docs/evidence/mc-pdf-receipt-verification-037/`.

## 1. Outcome

PDF verification is implemented locally and ready for founder acceptance. The baseline already had almost everything: Telegram PDF intake behind `PDF_RECEIPT_ENABLED`, magic-byte validation, the receipt-job lease pipeline, the original PDF sent to Mistral as a `document_url`, the receipt-v2 structured annotation with deterministic checks, and one verification path for every format. A receipt only proposes a reference; the claim still needs the exact independent merchant credit. MC-037 fixed the defects that stopped real PDFs from working well:

| # | Defect (root cause) | Effect before | Fix |
|---|---|---|---|
| 1 | 027 added `invoice` to the "other identifier" label guard in `contract.mjs`. A Telebirr receipt prints its transaction number only under **Invoice No.** | **Every Telebirr PDF** was flagged `reference_uncertain`, so the customer always had to type the reference (confirmed against the baseline contract) | On a document whose printed text names telebirr, `Invoice No.` / `የክፍያ ቁጥር` is accepted as the reference label. All other checks remain (printed in the OCR text, confusable twins, model uncertainty, injected instructions). Prompt scoped the same way |
| 2 | The contract never compared FT references across the document | A PDF holding two different transactions yielded the first FT, with no conflict (confirmed against the baseline) | A second, different FT gives a conflict (`multiple_ft_references`), matching D-112. A repeated copy of the same FT, and link tokens, are fine |
| 3 | The adapter always asked Mistral for pages `[0,1,2]`; Mistral's documentation does not say what happens past the last page | Untested on 1- and 2-page receipts, which are exactly the real ones | A byte-level page count (only when the page tree is uncompressed; otherwise the previous behavior) asks for existing pages only: `[0]` Telebirr, `[0,1]` CBE. Budget reservation follows |
| 4 | The reviewer case offered "Show receipt image" for any receipt; the route serves images only | Manual-mode PDF: a broken image | The case shows `Entry: receipt (pdf)` and hides the image button for PDFs. The fields read from the PDF were already shown |
| 5 | Diagnostics grouped receipt jobs by status only | A failed PDF was indistinguishable from a failed screenshot | Section 6: `<kind> <status> <error|stage>`, e.g. `pdf done reference_read`, `pdf done uncertain`, `photo failed download` |
| 6 | Mistral-led mode (D-126) runs no local engine | A Mistral outage asks every customer to type the reference | **Opt-in** `MISTRAL_FAILURE_FALLBACK=local`: local reading only when Mistral itself failed. Default unchanged |

## 2. Work-order status

| WO | Status | Notes |
|---|---|---|
| 037A audit | COMPLETE | Section 3 |
| 037B Telegram PDF | COMPLETE (existing) | Intake, `.pdf`/MIME detection, 10 MB limit, magic bytes, one job per file per enrollment, ownership and the 120 s deadline all existed. Config change only: `PDF_RECEIPT_ENABLED=true` |
| 037C direct Mistral PDF | COMPLETE + fix 3 | Original bytes, one request, no rendering. Real provider behavior on the genuine PDFs: **not run** (no authorization) |
| 037D structured extraction | COMPLETE + fixes 1, 2 | The structured annotation already is the default (receipt-v2) with deterministic checks; nothing was replaced. Comparative real-provider benchmark: founder-run (section 7) |
| 037E unified pipeline | COMPLETE (existing) | Screenshot, PDF and typed reference all reach `submitFromFlow` with one reference; matching, redemption, allocation, commission, reports and invitations are shared |
| 037F local fallback | COMPLETE (opt-in) + fix 6 | Routing and every failure kind tested (mocked engines); genuine files read locally |
| 037G CBE PDF | COMPLETE (tests) | Automatic and manual, integration tests. Real CBE enrollment: founder acceptance |
| 037H Telebirr PDF | COMPLETE (tests) | One credit, allocation, commission, report and invitation; no second allocation across formats or retries. Invoice-to-SMS relationship: section 5 |
| 037I performance | COMPLETE (mocked + local) | Section 8. Real Mistral latency: founder acceptance |
| 037J errors and customer experience | COMPLETE (existing) | No wording changed; section 6 |
| 037K diagnostics | COMPLETE + fix 5 | Logs carry routes, codes and timings only (asserted) |
| 037L testing | COMPLETE | Section 9 |
| 037M deployment and rollback | COMPLETE | Runbook |

## 3. Audit (037A)

| Component | File / function | Behavior at baseline | Gap | Action |
|---|---|---|---|---|
| Telegram intake | `receipts/index.ts` `attachmentOf`, `telegram/customer.ts` `attachment` | PDF by MIME or `.pdf` name, declared size ≤ 10 MB; refused before download when the flag is off | none | reuse |
| Feature control | `core.ts` `pdfReceipts` (`PDF_RECEIPT_ENABLED === 'true'`) | off in staging; approved PDF texts return when on | none | config |
| Download and validation | `/receipts/jobs/:id/file`, `sniff.mjs` | streamed from Telegram under a lease, never stored; type from magic bytes | none | reuse |
| Mistral request | `mistral.mjs` `createMistralOcr` | `mistral-ocr-4-1`; PDF as `document_url` data URL, image as `image_url`; strict JSON-schema annotation; budget, circuit breaker, deadline clamp | pages always 0–2 | fix 3 |
| Extraction contract | `contract.mjs` `contractFields` | receipt-v2: printed-text, label, uncertainty, contradiction and arithmetic checks | fixes 1, 2 | fix |
| Router | `routed.mjs` | mistral mode: no local engine; legacy mode: layered recovery, serialized | no failure-only fallback | fix 6 (opt-in) |
| Local reader | `reader.mjs` in `isolated.mjs` child | pdf.js text layer, Tesseract, QR, page limit 10, encrypted → `encrypted` | none (inactive in mistral mode) | reuse |
| Job lifecycle | `receipt_jobs`, lease and result routes | lease ≤ deadline, single result per lease, sweep at 120 s | none | reuse |
| Matching and duplicates | `payments/*`, `sms-match.ts` | exact reference + principal + account vs merchant credit; reference redeemed once | none | reuse |
| Concurrency | `poller.mjs`, `RECEIPT_PROCESSOR_CONCURRENCY` | parallel in mistral mode only | none | reuse |
| Reviewer | `dashboard/cbe.ts`, `page.ts` | receipt fields shown; image route images only | fix 4 | fix |

## 4. Genuine samples (inspected locally; never uploaded, never committed)

Folder `MC-037-private-samples` (outside the repository). The names differ from the work order: the CBE PDF has no "(1)", and the photos are `.jpg`, not `.webp`. Values below are redacted.

| Sample | Inspected | Local fallback result (real, this machine) | Mistral |
|---|---|---|---|
| S1 CBE PDF | 2 pages, native text; page 2 footer only; FT printed twice (VAT Receipt No and Reference No.); 100.00 principal, charges 0.50 + 0.08 + 0.03, total 100.61; payer and receiver suffixes distinct; COMPLETED; receiver is not the merchant | **complete and correct** in 0.4 s: FT, principal 100.00 (not 100.61), payer/receiver kept apart, status, date | not run |
| S2 Telebirr PDF | 1 page, no text layer (0 text items); Invoice No. = a 10-character number with letters O and I beside digits; Settled 3,000; fee 5.22 + VAT 0.78; Total Paid 3,006; credited-party suffix (redacted); Completed; payment QR | amount, total, status, date correct; **no reference** (Tesseract misses the table cell); 4.8 s | not run |
| S3 CBE app screenshot | prose layout; 3,000.00 debited, total 3,001.20, charges 1.00 + 0.15 + 0.05; receiver suffix (redacted); "Success" | reference correct but flagged uncertain; amount withheld (unlabelled prose, rule 020); **fee misread as 15.00** (evidence field only); 2.3 s | not run |
| S4 CBE browser receipt | same transaction as S3 (same FT, same receipt link in both QR codes); labelled table; a stamp overlaps the reference row | amount and total correct; reference conflict (stamp), so the customer types it; 3.3 s | not run |

S3 and S4 are one transaction: the same FT, verified independently by their QR codes. Duplicate allocation is impossible, because the first claim redeems the reference.
Local benchmark (counts only): `evidence/…/local-extraction-benchmark.md`. Native: 1/1 PDF exact. Tesseract: 0 confidently wrong; every miss or doubt goes to the customer's typed reference.

## 5. Telebirr Invoice No. and the merchant SMS reference (D-037-1)

- The receipt's own QR ("Scan the QR using telebirr SuperApp to verify the payment") is an EMV-style payload (CRC tag `6304`). Its hex field decodes to **exactly** the printed Invoice No., with `0x4F` (letter O) and `0x49` (letter I). Telebirr itself keys payment verification on that number, and its exact characters are confirmed independently of OCR.
- The project's 007D/012 findings on genuine Telebirr invoices, and the domain rule in `merchant-transaction.ts`, already state that the invoice number is the transaction reference.
- Same shape as the SMS transaction number (10 letters and digits).
- **Not yet seen:** this payment's merchant SMS beside its PDF. Acceptance test 3 closes this.
- **Safe in either case:** redemption is exact-match only (no fuzzy or confusable matching was added). A wrong number matches no credit and simply times out. It can never approve the wrong payment.

## 6. Errors and customer experience (037J), with existing messages unchanged

| Case | Behavior |
|---|---|
| Valid PDF | claim from the read reference; approved only against the merchant credit |
| Corrupted / unknown bytes | not sent to Mistral; `unsupported` → existing "file unsupported" message |
| Password-protected | mistral mode: Mistral rejects it → the customer types the reference. With the fallback on: the local reader returns `encrypted` → "file unsupported". Never approved |
| Missing, ambiguous or conflicting reference; two transactions in one file | customer asked for the reference (EN-20); nothing claimed |
| Wrong receiving account | automatic: no merchant credit exists, so the deadline ends the attempt (Message B). Manual: reviewer verify refuses `wrong_receiving_account` |
| Insufficient principal | `receipt_principal_mismatch`; the credit stays available |
| Failed/reversed transfer | no credit recorded from the official JSON, so no approval |
| Previously used transaction | never approved again, in any format |
| Mistral failure | mistral mode: the customer types the reference; with the fallback: a local read first |
| Missing or late merchant evidence | Message B at 120 s; a resubmission after the evidence arrives is approved |

An extraction failure never says the payment did not happen, and never asks for a new payment.

## 7. Structured annotation evaluation (037D)

The structured annotation is already the default, validated deterministically. It was not replaced and needs no comparative change. MC-037 adds no new extraction engine. The comparison the work order asks for (annotation as read vs. annotation plus checks vs. the local engines) is built into `scripts/receipt-benchmark.mjs`: rows `mistral-raw`, `mistral-led`, `native`, `tesseract`. It needs a paid run on the four genuine files. **Founder authorization required** (about 6 pages, under $0.05 at the configured price):

```powershell
$env:MISTRAL_API_KEY = "<staging key>"
node scripts/receipt-benchmark.mjs --dir C:\Users\naods\Documents\Projects\MC-037-private-samples --init-truth --out C:\Users\naods\ms-private\bench037
# fill ground-truth.template.json from the documents (save as truth.json), then:
node scripts/receipt-benchmark.mjs --dir C:\Users\naods\Documents\Projects\MC-037-private-samples --truth C:\Users\naods\ms-private\bench037\truth.json --engines native,tesseract,mistral-led --allow-paid --max-requests 8 --max-spend 0.10 --max-pages 3 --out C:\Users\naods\ms-private\bench037
Remove-Item Env:MISTRAL_API_KEY
```

Pass: `mistral-led` has 0 confidently wrong references, S2's reference is read unflagged with O and I intact, and S1's principal is 100.00. Values stay in the private output folder.

### 7A. Real runs (037N, 037O); redacted, values only in the private folder

- **037N** (4 requests): S3 fully correct. S1 and S4 replies were rejected by the local validator (`$.field_evidence: too many items`): `MAX_ITEMS = 12` applied to every list, while a complete receipt-v2 reply carries one evidence entry per filled field (15 fields). S2 timed out at the 20 s adapter default (`MISTRAL.timeoutMs`), one attempt, not retried.
- **037O fix**: lists keyed by a contract field enum (`field_evidence`, `uncertain_fields`, `contradictions`) are bounded at two entries per field (30); every other list keeps 12. Nothing sent to Mistral changed (schema, prompt and cache tag identical). Tests: `tests/unit/evidence-limit-037o.test.ts` (3 of its 9 cases fail on the old validator).
- **037O re-run** (3 requests, no retries): S1 and S4 every scored field correct, principal separate from total, receiver not payer, unflagged. S2 answered in 6.7 s under a 45 s benchmark-only timeout (the longer limit was not needed); amounts, accounts, status and time correct, **but the Invoice No. was read with two capital I's as one "H"** (9 characters instead of 10), identically in the OCR text, the annotation and the evidence, so no check flagged it. It would be submitted unflagged; it cannot be approved automatically (approval matches the merchant credit's reference exactly), but the customer waits for review instead of being asked to type it.
- **Fallback (local, Mistral outage simulated, no request)**: S1 is recovered completely from the PDF text layer (route `local_native_fallback`, 0.4 s); S2, S3, S4 ask for the reference; nothing wrong.

### 7B. Telebirr PDF profile (037P, founder decision on D-037-4); redacted

- **Scope**: only a telebirr PDF read by Mistral in the Mistral-led mode. Typed references, screenshots, merchant SMS, credit records, CBE receipts and the Worker are unchanged (no diff outside `services/receipt-processor` and tests).
- **Prompt**: PDFs get one extra instruction (Invoice No., O/0, I/1, "two I are never H", no expected length); screenshot requests are byte-identical. Untested against Mistral (no paid request authorized): its effect is unknown.
- **Rule**: a Mistral-read telebirr PDF reference must have exactly 10 letters/digits. The isolated reader decodes the receipt QR (base64 of hex of a binary record; the transaction number is its length-prefixed field: format inferred from one genuine receipt). QR = Mistral: confirmed (about 0.35 s). Otherwise the QR value is used only when the local reading of the printed page has a token equal to it with O/0 and I/1 as the only differences (the reader's existing QR rule); else the customer types it. No QR or no local check: the 10-character rule alone. Nothing is padded, cut or repaired.
- **Genuine S2 replay** (stored 037O Mistral result + original PDF, real reader child, no request): the 9-character misreading is replaced by the exact QR value, corroborated by the printed reading; submitted, correct. Without the local check it is withheld (customer types it). S1, S3, S4 never enter the check and are unchanged. Overhead on S2: 0.35 s when the QR confirms Mistral, 4.6–5.9 s when the printed page must be read (Tesseract), plus a one-time child start.
- **Process**: in the Mistral-led mode the isolated reader child now starts on the first telebirr PDF even with `MISTRAL_FAILURE_FALLBACK` unset (about 400 MB peak, serialized); with the fallback on, it is the same child.

### 7C. Final real acceptance (037Q); redacted

Final pipeline at `3bebf9d`, wired as `server.mjs` does (Mistral-led mode, isolated reader as the telebirr check), unmodified modules; 2 requests, 3 pages, estimated $0.015, no retries (one 45 s attempt each).

| | Telebirr PDF (S2) | CBE PDF (S1) |
|---|---|---|
| PDF instruction sent | yes | yes |
| Mistral reference as read | wrong (two I read as one H, 9 characters) | exact |
| Final reference | **exact** (QR value, printed reading agrees) | **exact** |
| QR comparison / local printed reading | needed / needed | not applicable (CBE) |
| Principal, currency, receiving account, status | correct (principal, not total) | correct (100.00, not the 100.61 total) |
| Customer types the reference | no | no |
| Mistral request / telebirr check / total | 28.9 s / 5.4 s / 34.3 s | 11.2 s / none / 11.2 s |

Open: Mistral's time on the telebirr PDF exceeds the 20 s default timeout 2 times in 3 (decision D-037-5 in the runbook). Extraction is evidence only: approval still needs the exact merchant credit.

## 8. Performance (037I)

| Measure | Environment | n | p50 | p95 | max |
|---|---|---|---|---|---|
| PDF page count, S1 / S2 (incl. file read) | local, real files | 50 | 0.7 / 0.95 ms | 1.7 ms | 2.7 ms |
| PDF page count, 10 MB worst case | local, synthetic | 20 | 3.6 ms | 7.3 ms | 9.0 ms |
| Router overhead per job (hash, base64, JSON, checks), S1 / S2 / S4 | local, **Mistral mocked at 0 ms** | 40 | 3.0 / 4.1 / 1.0 ms | 4.3 / 5.1 / 1.4 ms | 23 / 5.4 / 2.6 ms |
| Local fallback read: S1 native / S2 scanned / S3, S4 screenshots | local, real files, real Tesseract | 1 each | 0.4 s / 4.8 s / 2.3, 3.3 s | – | – |

- A PDF sends one Mistral request: no rendering, no second OCR call, no repeated download (the poller downloads once per lease; identical bytes share one request through the existing single-flight and cache).
- The Worker's lightweight routes are unchanged: the matching code is untouched. The two new queries run only on `/diagnose` and on opening a review case (keyed by primary key).
- Concurrency, the 120 s window, retries and indexes are unchanged; there is no migration.
- **Not measured:** real Mistral latency for PDFs vs screenshots (provider time dominates), Telegram download time, and VPS behavior under mixed load. These belong to acceptance test 12. The real end-to-end path shows `(… ms)` per job in `docker logs`.

## 9. Tests (037L)

| Run | Passed | Failed | Skipped |
|---|---|---|---|
| Baseline `npm run verify` at `b0569fd` | 1,349 | 0 | 2 (known) |
| Final `npm run verify` (incl. lint, typecheck, secrets, l10n, Worker dry run) | 1,373 | 0 | 2 (same) |

New: `tests/unit/pdf-receipt-037.test.ts` (17), 6 end-to-end cases in `tests/e2e/mistral-led-021.test.ts`, and 1 in `tests/e2e/cbe-mode-033.test.ts`. Fictional fixtures in the genuine layouts: `tests/fixtures/pdf-037.ts`. They run the real Worker app, poller, router and contract against in-memory SQLite, with Mistral, Telegram, CBE and the phone mocked. Coverage: native CBE PDF, image-only Telebirr PDF, scanned fallback, multi-page and footer page, principal vs total, currency, payer vs receiver, missing fields, confusable characters, conflicting pages, two transactions in one file, valid Telebirr/automatic CBE/manual CBE PDF, wrong account, insufficient amount, reversed transfer, missing evidence and the deadline, duplicates across formats in every order, the same file twice, concurrent claims, Mistral failure with fallback, and log privacy.

**Changed existing expectation (one):** `tests/integration/receipt-benchmark.test.ts` › "no page count from Mistral". Before: `estimated: 4` (1 PNG + 3, the PDF page cap). After: `estimated: 2` (1 PNG + 1, the PDF's own page count). Reason: fix 3. No test was skipped, weakened or removed.

**Not run:** a real D1 runtime (the suites use the in-memory SQLite stand-in; no 037 change touches the schema, and `json_extract` is standard in D1). The container build and the in-container dependency check (Docker Desktop was not running; the runbook has the check). Any real Mistral, Telegram, CBE or email call.

**Observation:** `npm run verify` rewrites the tracked `docs/evidence/mc-payment-performance-finalization-033/06-measurements/cbe-browser-cold-warm.json` on every run (a 033 evidence test). It was restored each time, not committed. This predates 037.

## 10. Risks and decisions for the founder

- **D-037-1** Accept Telebirr Invoice No. as the reference (implemented; acceptance test 3 confirms it). If you reject it, revert the `telebirrInvoice` line in `contract.mjs`; Telebirr PDFs then ask for the typed reference.
- **D-037-2** Turn on `MISTRAL_FAILURE_FALLBACK=local` (off by default, keeping D-126). The work order asks for local fallback, but D-126 removed it from the live mode, so this is your choice. Trade-off: the reader child (up to about 400 MB) starts on the first Mistral failure; fallback reads are serialized; the S2-type Telebirr PDF still needs the typed reference locally.
- **D-037-3** Reviewer download of the original PDF (not built; security choice).
- **D-037-4** (037O) Telebirr Invoice No. misread "II" -> "H" on the image PDF (section 7A). Smallest guard, if telebirr transaction numbers are always 10 characters: flag a telebirr reference of any other length (the customer types it). Needs your confirmation of the format; a same-length misread would still pass. **Decided (037P)**: 10-character rule for Mistral-read telebirr PDF references only, plus QR comparison (section 7B).
- Local reader quirk: S3's fee was read as 15.00 (from "VAT (15%)"). It is never used for a decision; not changed.
- Mistral behavior with page indexes past the end is undocumented. Fix 3 avoids it whenever the page count is readable. A PDF with compressed object streams still asks for pages 0–2, as before.
- The receipt's *status* is evidence only. A "Completed" PDF of a reversed transfer cannot approve, because no credit exists.

## 11. Deployment summary

Processor (browser image rebuild) **and** Worker (deploy plus `PDF_RECEIPT_ENABLED=true`). No migration, no Android, no secrets change. Exact commands, smoke tests, the acceptance checklist and per-component rollback: `docs/runbooks/pdf-receipt-verification-037.md`.

# Managed document intelligence and receipt routing (MC-INTEGRATION-007D Phase B, revised in 007E: Mistral-first)

Status: implemented and tested with **mocked** provider replies only.

**007E founder decision (D-85):** when managed OCR is enabled, Mistral reads **every** supported receipt first, including native-text PDFs. Local native text, Tesseract, PaddleOCR and hybrid are the fallback and quality-recovery engines. Deterministic validation and the Worker's reconciliation are unchanged.

- Managed OCR is **off by default**.
- No paid request was made, and no genuine receipt left this machine.
- Provider accuracy is unknown until the owner runs the benchmark (`docs/runbooks/receipt-benchmark.md`).

## 1. What already existed and was reused (WO-007D-07)

| Piece | Kept as is | Role in 007D |
|---|---|---|
| `isolated.mjs` + `reader-child.mjs` | yes | Local OCR in a killable child that holds **no secret** and never calls the network. It gained one option, `nativeOnly`: return a PDF's text layer or `no_text_layer` without starting OCR |
| `reader.mjs` (Tesseract / PaddleOCR / hybrid, PDF text, QR, rotation, reference re-reads) | yes | The local fallback; unchanged engines |
| `packages/domain` `extractReceipt` | extended | The deterministic parser. It now also cross-checks the provider's OCR text |
| `fields.mjs` (moved out of `reader.mjs`) | same rules | The permitted result fields; the Worker's strict result schema is unchanged |
| `poller.mjs` (lease, fixed 4 s retries) | yes | Unchanged; the router sits behind it |
| Worker `POST /receipts/jobs/:id/result` | yes | **Same result shape, so no Worker redeploy is needed** |

## 2. Recognition defects found on the genuine development set (WO-007D-08)

The 11 genuine documents (`private-qa/genuine/`, git-ignored) were inspected **locally** only:

- Only a masked structure view was looked at: label words kept, other letters turned into `a`, digits into `9`.
- No document or raw text was sent anywhere.
- No ground-truth manifest exists yet, so the results below are field presence plus internal consistency, not accuracy.

| Defect | Root cause (code) | Layer | Fix |
|---|---|---|---|
| CBE PDFs: the date was the VAT registration date | `occurredAt: DATE.exec(text)` took the **first** date; CBE prints "VAT Registration Date" above "Payment Date & Time" | Our parser | `paymentDate()`: a payment/transaction-labelled date wins; registration, VAT, TIN, issue, print and expiry dates are never used; two different payment dates give none |
| telebirr invoice PDFs: no reference, no principal | These PDFs are **image-only** (no text layer), so OCR is used. The values sit in a table: a header row `Invoice No. / Payment date / Settled Amount` over a value row. The parser only joined a label to a value on the same line, and `Invoice No.` was not a reference label | Our parser (the OCR read the text) | `Invoice No.` added as a reference label, and `Reference No. (VAT Invoice No):` now parses. `headerRows()` gives each header label the one value of its own shape in the row below (reference token, date, currency amount); an ambiguous column gives nothing |
| telebirr invoice PDFs: date was the VAT registration date | Same as CBE | Our parser | Same fix |
| telebirr screenshots: no reference, provider or amount | Tesseract does not read the screen's light grey labels at all ("Transaction No.", "Amount"). Only the values survive, so the reference is an unlabelled token, which is correctly never taken, and the principal and fee collide (`amount_conflict`). No "telebirr" text is readable | OCR engine (Tesseract) | Nothing to fix in the parser: guessing would be unsafe. PaddleOCR/hybrid reads the labels; managed OCR is the proposed main path. The provider stays unknown without visible naming text, as required |
| Screenshot date not recognised | `yyyy/mm/dd` was not a known date form | Our parser | Added |
| O/0, I/1, L/1 | Existing rule: an OCR-only reference containing O, I or L needs a second engine to agree, otherwise it is flagged `reference_uncertain` | Policy (kept) | Kept. Managed OCR adds its own checks (§4) |

Measured locally after the fix (Tesseract, the current default engine; counts only):

| Documents | Reference found | Principal found | Payment date | Provider |
|---|---|---|---|---|
| 3 CBE native PDFs | 3/3 (unflagged; matches the file name) | 3/3 | 3/3 now from the payment label (was 0/3) | 3/3 |
| 4 telebirr invoice PDFs | 4/4, all flagged (O/I/L, Tesseract only) (was 0/4) | 4/4 (was 0/4) | 4/4 from the payment label (was 0/4) | 4/4 |
| 4 telebirr screenshots | 0/4 with Tesseract; 4/4 with hybrid (unflagged) | 0/4 Tesseract (safe conflict); 4/4 hybrid | 4/4 (was 0/4) | 0/4 (no visible evidence) |

Other measurements:

- Reading time for the telebirr invoice PDFs fell from about 20 s to about 4 s with Tesseract, because the rotation retries stop once reference and amount are found.
- Consistency check without ground truth: 3 of the 4 invoice references (Tesseract) appear verbatim in the paired screenshot's OCR text, and all 4 amounts match. The fourth pair disagrees, and that reference is flagged in both the Tesseract and hybrid modes, so it goes to manual entry.

## 3. Routing (007E: Mistral-first)

`routed.mjs` runs in the processor's **parent** process, so the API key never reaches the reader child. It is used only when `MANAGED_OCR=mistral`; otherwise the processor runs the local reader exactly as before.

```
file (≤10 MB, magic bytes: PDF / PNG / JPEG / WebP)          never sent if too large or unknown
 └─ cache (file hash + model + schema + prompt + policy + pages) ── hit ──► managed_cached
 └─ same file already in flight? share that one request (no second payment)
 └─ admin switch, circuit breaker, durable budget ── any refuses ──► local fallback
 └─ Mistral ── validated reply
      ├─ complete: unflagged reference, amount, provider, date ───────────► managed
      ├─ conflict inside the reply ──────────────────────────────────────► manual_review (no engine overrides it)
      └─ incomplete or flagged ── quality recovery (only if a full local read still fits the lease):
             PDF: the text layer (exact); scanned PDF or image: local OCR
             local values FILL GAPS only; identical values may clear an uncertain reference; any different
             critical value is a conflict ─► quality_recovery (now complete) or manual_review
    Mistral failed (outage, timeout, budget, circuit open, invalid reply, admin off):
             PDF with text ─► local_native_fallback;  otherwise ─► local_ocr_fallback;  MANAGED_OCR_FALLBACK=none ─► manual_review
```

- **What changed from 007D:** a complete PDF text layer no longer skips Mistral. That was the only bypass, in `routed.mjs`. The benchmark's `routed` engine follows the new order.
- **No silent combination:** the local result can only fill a missing field. Two different references, amounts or providers are a conflict. A non-critical disagreement (date, status, account suffix) drops that field.
- **Lease:** the Worker leases a job for 120 s, the poller stops 5 s early, and about 5 s are kept for posting. Managed time is capped at 47 s (timeout × attempts plus Retry-After waits; the processor refuses to start otherwise). A full local read (65 s) starts only if it still fits in 110 s. If it doesn't, the job goes to manual review, never past the lease. A re-leased job reuses the cached Mistral result instead of paying again.
- **Route names in logs and metrics:** `managed`, `managed_cached`, `quality_recovery`, `local_native_fallback`, `local_ocr_fallback`, `manual_review`.

### 3a. Route meaning and diagnostics (007F, D-89)

Before 007F a result was `manual_review` unless reference, amount, provider **and** date were all present. The Worker, however, submits a claim on a usable reference alone (unflagged, no conflict); the claim is always for the enrollment fee and still needs independent receiving evidence and review. So fictional receipts with a correct reference and amount showed `manual_review` (only `provider_unknown`) while the Worker would in fact have submitted them (MC-OCR-009).

- **Route now = where the final fields came from.** `manual_review` means exactly: no usable reference, the customer types it.
- `quality_recovery` is used only when local recovery changed something (filled a field, cleared an uncertain reference, found a conflict, changed currency). Otherwise the route stays `managed`.
- Every result carries `diagnostics` (processor-internal, never posted to the Worker): Mistral `{attempted, cached, responded, validated, error, fields, kept}`, recovery `{attempted, source, filled, skipped}`, fallback `{attempted, source, skipped}`, `complete`, `missing`, `flagged`, `reasons`, `currency` and `workerAction` (`submit_reference` / `ask_reference`, mirroring the Worker rule). A manual-review result still shows which fields Mistral read.
- Provider evidence validation is unchanged: fictional banks stay `provider_unknown`. This is not a payment decision.
- `POLICY_VERSION` is `route-v3`, so 007E cache entries are not reused.

### 3b. Currency (007F, D-90)

The Worker contract (`receiptResult`, strict `fields`) has no currency field and was **not** changed. Currency is internal to the processor:

| Evidence | `currency` | Amounts |
|---|---|---|
| ETB / Birr / ብር printed or in the text | `ETB` | kept |
| A foreign code (USD, EUR, …) or dollar/euro words | `foreign` | withheld, reason `amount_missing` |
| ETB and a foreign currency both present, or printed value disagrees with the text | `conflict` | withheld, reason `amount_conflict` |
| Printed but unrecognisable | `unclear` | withheld, reason `amount_conflict` |
| No evidence | absent | kept (ETB is **not** inferred; the Worker compares the amount with the ETB fee as before) |

- Text symbols (`$`, `€`, `£`) are deliberately not used: Tesseract misreads digits as them on genuine telebirr screenshots (7 of 11 false conflicts in the first version).
- `workerResult()` in `fields.mjs` is the only shape the poller posts: `permittedFields` without currency or diagnostics. A non-ETB amount therefore reaches the Worker as no amount plus a flag, never as an ETB figure.

## 4. Structured schema and validation (WO-007D-10/11/13)

The schema is `receipt-v1` in `extraction.mjs`: one flat, strict object where every key is required (null when not visible) and no other key is allowed.

| Group | Fields |
|---|---|
| Document | `provider` (cbe, telebirr, other, unknown), `provider_evidence`, `document_type`, `stated_status`, `source_page_count` |
| Transaction | `reference`, `reference_label`, `reference_visible_text`, `transaction_date`, `transaction_time`, `date_label` |
| Money | `currency`, `principal_amount`, `principal_label`, `service_fee`, `vat`, `levy`, `total_debit`, `other_charges[]`. All copied **as printed** and converted locally to integer minor units |
| Payer / receiver | `payer_name`, `payer_account_suffix`, `receiver_name`, `receiver_account_suffix`. Suffixes only (last 4 digits); names never leave the processor |
| Evidence | `source_page`, `supporting_text[]`, `missing_fields[]`, `contradictory_fields[]`, `ambiguous_characters[]`, `warnings[]`, `embedded_instructions_detected` |

Checks applied in order, all deterministic and at no extra cost:

1. **Shape.** The reply must match the schema exactly: types, enums, no extra or missing key, strings of 240 characters or fewer, arrays of 12 items or fewer, integers from 0 to 1000. Anything else gives `invalid_response`, and the local fallback runs.
2. **Grounding.** The reference must appear verbatim in Mistral's own OCR markdown; an invented reference is flagged. The principal must be printed in that text, otherwise it is dropped.
3. **Independent parser.** `extractReceipt` runs on the same markdown. A different reference, or two references in the text (for example an injected one), gives `reference_conflict`. A different principal gives `amount_conflict`. A principal above the total gives `amount_inconsistent`.
4. **Ambiguity.** A confusable sibling token in the text (same length, equal after O→0, I/L→1, S→5, B→8, Z→2), a model-reported ambiguity for the reference, or `embedded_instructions_detected` sets `reference_uncertain`, and the customer types the reference.
5. **Provider.** cbe or telebirr is kept only if visible text names it ("Commercial Bank of Ethiopia" or "CBE"; "telebirr" or "Ethio telecom"). It is never inferred from the reference's shape.
6. **Date and status.** A date whose label is a registration, VAT or issue date is dropped. A printed status is kept as a word only.
7. **Output.** The permitted fields only (`fields.mjs`), the same as local OCR.

**Prompt injection.** The prompt states that the document is untrusted data and asks the model to report embedded instructions. Even a model that obeyed an injected instruction can only fill these fields:

- extra keys fail the schema;
- an injected reference collides with the real one in the parser check;
- nothing in the result can approve, fund, credit, grant access or send a message.

The Worker's reconciliation still needs independent receiving-side evidence, the amount check, the receiver check, the duplicate guards and review. **Nothing in Phase B touches the Worker.**

## 5. Resilience, durable limits and cost (007D WO-14/15, 007E WO-04/05/06/07)

| Situation | Behaviour |
|---|---|
| 401 or 403 (key), 402 (billing or credit), 404 or 400/422 naming the model | One attempt, then managed OCR is disabled for the rest of the process (no repeated paid attempts); local fallback |
| 400 or 422 (other), too many pages | Not retried; local fallback |
| 429 | Retried after Retry-After, capped at 5 s, within `MANAGED_OCR_MAX_RETRIES` (default 1) |
| 5xx, refused connection | Retried with backoff (1 s, 2 s, 4 s), at most 3 retries |
| Timeout (20 s) | **Not retried**: it may already have been billed. Local fallback |
| Repeated outages (timeout, refused connection, 5xx, 429) | **Circuit breaker:** after 3 in a row, no request for 120 s; then exactly one probe. A failed probe doubles the pause, up to 15 min; a success closes it. Configuration errors (key, billing, model) are not outages and disable the client instead. The breaker is in memory, so a restart closes it |
| Administrative stop | `managed-admin.mjs disable` sets a switch in the state file. The next job reads locally, no restart needed; `enable` clears it. Budget and privacy settings still apply |
| Invalid JSON, missing annotation, schema failure, no page text | `invalid_response`; local fallback |
| Concurrency above `MANAGED_OCR_MAX_CONCURRENCY` (026: defaults to `RECEIPT_PROCESSOR_CONCURRENCY`, 1; never set below it) | Refused; local fallback |

**Durable usage limits** (`state.mjs`; failure handling revised in 007F, D-91):

- One SQLite file per environment (`managed-ocr-<local|staging|production>.sqlite`) in `MANAGED_OCR_STATE_DIR`. In the container that is a named volume per compose project, created owner-only (700 / 600).
- Each attempt is reserved inside a `BEGIN IMMEDIATE` transaction before the request. The limits are per UTC day and calendar month, for requests, pages and estimated USD (defaults 400 / 400 / $2 a day and 2,000 / 2,000 / $10 a month, matching the funded $10 credit).
- The estimate is corrected to `usage_info.pages_processed` when Mistral answers. It is released to $0 only when Mistral refused the request before processing (4xx, 429).
- A reservation left by a crash or timeout stays counted at its full estimate. Reservations older than 10 minutes appear as `staleReservations` for reconciliation.
- Restarts do not reset anything. Several processor processes on one file cannot overshoot a limit (tested with 4 processes).
- These are **application estimates**: they are not a provider spending cap, and billing is not exactly-once. Reconcile monthly against the Mistral console. Keep a provider-side limit as the real cap.
- Back up the volume with the processor stopped, or copy the `.sqlite`, `-wal` and `-shm` files and the `managed-ocr-<env>.initialized` marker together. `managed-admin.mjs prune` deletes usage rows older than 400 days.
- **State failures fail closed to local (007F).** The first start writes a marker next to the ledger. If the marker exists but the ledger is gone (`state_lost`), the file fails `quick_check` (`state_corrupt`) or it cannot be opened or stays locked past 5 s (`state_unavailable`), the processor logs `MANAGED OCR OFF: <code>`, reports `managedOcr: {enabled:false, reason}` on `/health` and reads every receipt locally. It does **not** silently create a fresh budget. A read failure of the admin switch or budget while running also disables managed OCR for the process.
- **Recovery:** restore the backup, or, after reconciling usage in the Mistral console, run `managed-admin.mjs reinit --confirm-state-loss` (works only when the ledger file is really gone), then restart.
- **Limit:** if the whole volume (ledger **and** marker) is lost, the next start looks like a first start and limits begin at zero. Keep the provider-side cap.

**Extraction cache:**

- **Key:** file SHA-256 plus model, schema version, prompt and schema hash, routing policy version and page limit. A different model or prompt never reuses an old result.
- **Retention:** 24 h by default (`MANAGED_OCR_CACHE_HOURS`, 0 = off). `managed-admin.mjs purge-cache` deletes it all.
- **Contents:** permitted fields and check names only. No file bytes, OCR text, names or annotation.
- **Scope:** kept per environment, so it never crosses from staging to production.
- **Not a payment guard:** it deduplicates extraction work, not payments. Duplicate payment protection stays in the Worker (UNIQUE references, allocations).

**Observability:** `/health` → `managedOcr` reports routes and outcome counts:

- managed complete, incomplete, conflict and failed;
- recovery attempted, and recovery skipped for lack of time;
- joined duplicates;
- failure categories, circuit state, attempts, provider responses and validated replies;
- daily and monthly usage against the limits;
- cache hits, misses, stores and entries;
- managed, fallback and total latency (p50, p95, max of the last 200).

No reference, amount, name, text or key appears in logs or health; a test checks this.

**Price and estimates (modelled, not measured).**

- `mistral-ocr-4-1` costs $4 per 1,000 pages (Mistral docs, 2026-12-15). The counters use **$5** to be conservative.
- Mistral-first now also sends native PDFs: CBE PDFs are 2 pages each, and `MANAGED_OCR_MAX_PAGES=3` sends both.
- Quality recovery and fallback are local and cost nothing.

| Volume | Pages (all documents now go to Mistral) | At $5 per 1,000 | At $4 per 1,000 |
|---|---|---|---|
| Fictional smoke test (2 documents, 1 engine) | 2 | $0.01 | $0.008 |
| 11-document development set, `mistral` + `routed` engines | 14 + 14 = 28 | $0.14 | $0.11 |
| Campaign: 5,000 enrollments, ~1.2 receipts each, ~1.3 pages | ~7,800 | ~$39 | ~$31 |
| Stress: 10,000 enrollments | ~15,600 | ~$78 | ~$62 |

The default monthly cap ($10, 2,000 pages) covers roughly 1,300 enrollments' receipts. **A campaign needs the owner to raise the monthly limits and the Mistral console limit**: decision F-3 in the 007E report.

## 6. Privacy (WO-007D-16)

| Topic | Finding (Mistral docs, 2026-12-15; legal terms and DPA **not** read) |
|---|---|
| Transport | One stateless HTTPS request with base64 content; no public URL; the Files API is not used, so nothing is stored there |
| Zero Data Retention | Covers `/v1/ocr` when approved. It is requested through Mistral support and can be refused. Not covered: Files API, batch, agents |
| Training | A separate opt-out exists (Mistral help article). Whether API data is used by default was **not confirmed**; the owner must check the console and terms |
| Files API (unused) | Kept until deleted unless an expiry of 1–336 h is set |
| Key | `MISTRAL_API_KEY` exists only in the processor parent's environment. It is never in the Worker, bot, Android app, browser, reader child, logs, health output or errors (tests check this) |
| Mistral-first (007E) | **Every** receipt goes to Mistral when enabled, including the native CBE PDFs that 007D kept local. These carry payer and receiver names and masked accounts. The privacy checkpoint (P1–P6) therefore covers all receipt types |
| Local state | Usage counters and the cache stay on the processor host: no file bytes, OCR text, names or annotation; owner-only file; per environment; 24 h cache retention by default |
| Client authorization | Required before any genuine receipt is sent. Checkpoint in `docs/runbooks/mistral-ocr-acceptance.md` §7 |

## 7. VPS impact (007D WO-20, 007E WO-08)

- **Managed path:** base64 encoding in the parent, about 1.4 times the file size (a 10 MB file needs roughly 30 MB transient), one HTTPS request and a few SQLite writes. No CPU-heavy work.
- **Local fallback and recovery:** unchanged engines. The 007E container measurements under `--cpus 2 --memory 4g` are in `docs/evidence/mc-integration-007e/container/README.md`.
- **Not measured:** the real VPS (not authorized). Container numbers are a proxy, not VPS measurements.
- **State:** persistent usage and cache need one small named volume (`receipt-state`). The container root stays read-only.

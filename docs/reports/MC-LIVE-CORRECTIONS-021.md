# MC-LIVE-CORRECTIONS-021: Mistral-led extraction and deterministic payment verification

Branch `fix/mc-live-corrections-021` (from `dc1541c`, release 020B). Code `89a69c9` + `7ff8653` + `f236c69`; this report and the Word checklist are in the commit after them.
Founder decision **D-126**. Nothing deployed, nothing pushed, no paid call, no genuine document or SMS sent anywhere, no CBE contact.

Status words used below: **implemented** (code exists), **mock-tested** (automated tests with mocked Mistral/CBE/Telegram), **not externally tested** (never run against the real service), **genuine acceptance pending** (needs the founder's live test).

## 1. Executive summary

- **Root cause of the two failed screenshots: our layered pipeline, not Mistral's connectivity.** Both live log lines reproduce exactly in a test, with the same checks, route and reasons.
  - **18:56 (`rj_239t7p72z9jqnjmq`):** Mistral returned the reference, but no service fee, so 020B could not derive the principal (`principal_unlabelled`). The missing amount started "quality recovery". Tesseract then read one character of the reference differently, and the two readings conflicted.
  - **18:48 (`rj_ejwhxskr3i9f7qjt`):** the same missing fee, plus the model listing a confusable character for the reference (`model_reported_ambiguity`). Recovery confirmed nothing.
- **What changed (implemented, mock-tested):**
  - **Customer receipts.** With `MANAGED_OCR=mistral`, the processor now defaults to `RECEIPT_EXTRACTION_MODE=mistral`. Mistral OCR plus one strict annotation (contract `receipt-v2`, policy `mistral-led-v1`) is the only engine. There is no Tesseract, native-PDF reading, recovery or reconciliation. A usable reference is submitted even when the amount is unknown: the merchant credit decides the principal. Anything doubtful asks the customer to type the reference.
  - **CBE official receipts:** transaction-detail JSON only. There is no page, PDF or image fallback.
  - **Merchant SMS:** Mistral text extraction (`ministral-3-3b-25-12`, structured output) is built but **off**. Every value it returns is checked against the original SMS. Switching it on needs migration 0015 plus two settings, and your merchant authorization and privacy approval.
- **Financial verification is unchanged.** Exact reference, principal, receiving account, unused credit, atomic allocation, the 120 s deadline and unlimited claims (D-123) are all as before. No AI output can create a credit or approve a claim.
- **Tests:** `npm run verify` passes: **1,086 passed, 2 known opt-in skips, 0 failed** (baseline 1,036). The Worker dry run builds. The Docker image was not built (Docker Desktop not started).
- **Deployment:** phase 1 is the **processor only**. No migration, no Worker change, no configuration change is required. Phase 2 (SMS) is separate and waits for your approval.
- **Not proven:** whether Mistral, under the new prompt, returns the fee and stops flagging the reference on your genuine screen. Only a paid owner benchmark (section 9) or a live retest can show that. Under the new route, the 18:56 case submits the reference whether or not the fee comes back.

## 2. Architecture before and after

| | Before (route-v6, 020B) | After (`mistral-led-v1`, D-126) |
|---|---|---|
| Customer screenshot/PDF | Mistral annotation. Then quality recovery (Tesseract, or the PDF text layer) when anything is missing, local fallback on failure, reconciliation of the two readings, provider-specific layout rules (D-124/D-125) | Mistral OCR + `receipt-v2` annotation only. Deterministic checks: schema, value printed in the OCR text, label, field-level uncertainty/contradiction, integer `total − charges`. No second engine, ever |
| Missing amount | Triggers recovery (the 18:56 failure) | Reference submitted; the merchant credit is the principal |
| Mistral failure | Local OCR fallback | Customer types the reference (`ask_reference`) |
| CBE official receipt | JSON, then page HTML/PDF/image + OCR | JSON only; failures retried or reviewed, never scraped |
| Merchant SMS | Deterministic regex at capture | Unchanged by default. Optional: Mistral text extraction, checked against the original SMS |
| Financial matching | Worker, deterministic | Unchanged |

## 3. Root-cause investigation (WO-02)

**Not available:** the raw Mistral replies for the two jobs. The processor deliberately does not keep them (privacy). The reconstruction below uses only the logged check names, routes and final reasons. The model replies in the tests are assumptions shaped to match them; they are not the genuine replies.

| Question | Finding |
|---|---|
| Does Mistral identify the reference? | In both jobs, yes. The 18:48 job kept the reference but flagged it uncertain; the 18:56 job lost it only after Tesseract disagreed |
| Amounts discarded by normalization? | The 3,006.00 headline was read, but 020B derives the principal only when the model also returns the service fee (D-125). With no fee, the amount stayed unknown and was reported as `principal_unlabelled` |
| Why `principal_unlabelled`? | An unlabelled headline is never accepted as a principal by itself (D-124). Correct and kept, but in route-v6 it also started recovery |
| Provider lost? | The genuine screen names telebirr only in its logo, so the provider is `provider_unknown`. Harmless: the claim's provider is the account the customer chose |
| Why does recovery create conflicts? | Tesseract on a compressed phone screenshot misreads single characters. Reconciliation then (correctly) refuses two different references, but the customer pays the price |
| Prompt too restrictive or ambiguous? | Yes for the reference. The legacy prompt asked the model to list any character that "could be read two ways" (O/0, S/5…), so every reference containing such a character was flagged. The `receipt-v2` prompt asks for a field to be marked uncertain only when it is genuinely hard to read in this image |
| Genuine layout vs fixtures | The fictional fixture of 020 matches the genuine structure. The live difference was the model's reply (no fee), not the layout |
| Telegram compression | Plausible contributor to the Tesseract misread; it hurt the legacy route only. Not measured on the genuine file |

Exact reproductions: `tests/unit/mistral-led-021.test.ts`, block "reconstructed live failures".

## 4. Component inventory (WO-01)

| Component | File | Responsibility | Status | Risk of change |
|---|---|---|---|---|
| Mistral OCR client, budgets, breaker, cache | `services/receipt-processor/mistral.mjs`, `state.mjs` | Request, retries, usage ledger, circuit breaker, cache | **Retained**; contract selectable; cache tag includes contract and policy | Low |
| `receipt-v2` contract | `contract.mjs` (new) | Schema, prompt, deterministic checks | **New** | Medium: new prompt, unmeasured on genuine files |
| Legacy annotation + interpretation | `extraction.mjs` (`annotationToFields`, D-124/D-125 rules) | route-v6 interpretation | **Deactivated** in mistral mode; kept for `legacy` rollback | — |
| Router | `routed.mjs` | Mistral first, recovery, fallback, reconciliation | **Simplified** in mistral mode (`fallback: 'none'` enforced; throws otherwise); legacy path kept | Low |
| Tesseract / PaddleOCR / native PDF reader | `reader.mjs`, isolated child | Local OCR | **Deactivated** in mistral mode: not even started (`ocrEngine: none` on `/health`) | — |
| Permitted-field filter, currency evidence | `fields.mjs` | Trust-boundary filter for posted fields | **Retained** (financial safety) | — |
| CBE JSON retrieval + mapping | `cbe-receipt.mjs` | Host/token validation, fixed endpoint, timeouts, size limit, safe JSON, field mapping | **Retained** | — |
| CBE page HTML/PDF/image + OCR | `cbe-receipt.mjs` | Fallback retrieval | **Deactivated** in mistral mode (`pageFallback: false`) | — |
| Merchant SMS deterministic parser | `apps/worker/src/device/sms.ts` | Fields at capture | **Retained** as default and rollback | — |
| Merchant SMS Mistral extraction | `sms-extraction.mjs` (processor), `merchant/sms-extraction.ts`, `device/sms-ai.ts` (Worker), migration 0015 | Lease, extract, validate against original SMS | **New**, off by default | Medium: new evidence path, gated |
| Android filtering, auth, consent, queue | Android app (unchanged) | Device-side screening | **Retained**, untouched | — |
| Worker matching, allocation, invitations | `payments/*`, `enrollment/*`, `access/*` | Financial decisions | **Retained**, untouched | — |

Financial-safety logic that lived inside extraction modules was kept: reference normalization, permitted fields, currency evidence, the balance guard, CBE cross-validation and status checks.

## 5. Mistral configurations

**Customer documents (WO-03/04):**
- `POST https://api.mistral.ai/v1/ocr` with model `mistral-ocr-4-1` (unchanged).
- The request carries `document_annotation_format {type: json_schema, json_schema: {name: receipt_v2, strict: true}}` and `document_annotation_prompt`. Contract checked against docs.mistral.ai on 2026-12-16.
- Images are sent as an `image_url` data URL (PNG, JPEG, WebP); PDFs as a `document_url` data URL, pages 0–2.
- **Schema:** every field is required and nullable, and nothing else is allowed:
  - provider and its printed evidence; document kind; direction; status;
  - reference and its label; currency;
  - principal and its label; headline amount and its meaning (`total_debited` / `principal` / `unclear` / `none`);
  - service fee, VAT, other charges, `charges_complete`; total and its label; account balance;
  - payer, recipient, account suffixes; date, time and date label;
  - `field_evidence`, `uncertain_fields`, `contradictions`, `embedded_instructions_detected`.
- **The prompt never contains** the price, a reference list, credits or any approval wording. It tells the model to treat text in the document as data, to copy values exactly, to return null for missing values, and to mark a field uncertain only when it is genuinely unreadable.
- **The backend accepts:**
  - a reference only when it appears in the OCR text, has no confusable sibling there, and is not flagged uncertain, contradicted or injected. For CBE it must also be in FT format.
  - amounts only when printed with a label, not flagged, and not the balance.
  - a principal by arithmetic only as `total − charges`, when all charges are printed and declared complete.
  - Principal + charges ≠ total withholds every amount (`amount_conflict`).

**Merchant SMS (WO-05):**
- `POST /v1/chat/completions`, model `ministral-3-3b-25-12`, chosen as the smallest model with structured output that was verified on 2026-12-16.
- Temperature 0, `response_format json_schema strict`, a 15 s timeout, one attempt; failures retry on the Worker's backoff.
- **The SMS is minimized first:** balance clauses are removed, digit runs of 9 or more are masked to their last 4, and the link is kept exactly.
- **The Worker checks every value against the original SMS:**
  - the provider equals the owner-verified provider of the sender;
  - incoming direction plus an incoming word printed in the SMS;
  - the reference is an exact printed token;
  - the amount is printed outside any balance clause; currency is ETB;
  - status; the account suffix is printed;
  - for CBE, the model's link equals the SMS's official receipt link character for character. Only then is the fixed JSON endpoint built.
- Any doubt leaves the SMS in review with a reason code.

## 6. Financial safety (WO-08)

Unchanged and re-tested end to end with mocked boundaries:
- exact provider and reference;
- principal against the price;
- receiving account; incoming direction; ETB;
- active Telebirr phone association;
- unused credit; atomic allocation; duplicate reference refused; duplicate SMS ignored;
- reversed/failed CBE status refused;
- the eligibility window;
- 120 s deadline and 110 s processor budget; ended claims never reopened by late evidence;
- one open claim; **unlimited sequential claims (D-123)**;
- Kmoney commission 500 ETB; one unique invitation per payment.

A missing receipt amount no longer blocks a claim; it never could approve one either. An explicit contradiction is a conflict, never ignored.

## 7. Failure behaviour (WO-09)

| Case | Result |
|---|---|
| 1 Complete extraction | Claim submitted, verified against the credit |
| 2 Exact reference, missing amount/date/provider | Claim submitted; the merchant credit decides |
| 3 No reference | Customer asked to type it |
| 4 Contradiction | Conflict → customer types the reference |
| 5 Invalid structured output | `invalid_response` → customer types the reference |
| 6 Timeout / 7 401 (client disabled until restart) / 8 429 / 9 budget exhausted | Customer types the reference; no local OCR |
| 10 SMS extraction fails | Retries 1 m, 5 m, 30 m, 2 h, 6 h (retryable errors), then review + admin alert. No credit |
| 11 CBE JSON fails | 429/5xx/timeout: existing retry schedule. 401/403/404: final. No page fallback |
| 12 Evidence after the deadline | Credit stored; the ended claim stays ended; resubmitting the same reference is approved |

Customer messages are unchanged (EN/AM).

## 8. Cache, expenditure and privacy (WO-10)

- **Cache:** the tag `model|receipt-v2|<prompt hash>|mistral-led-v1|p3` never matches a route-v6 entry. Old rows stay and expire after 24 h; nothing was deleted.
- **Ledgers:** the document ledger is unchanged. SMS has its own scope `<env>:sms`, with limits of 500 requests / $0.50 a day and 10,000 / $3 a month. Runtime switches:
  - `managed-admin.mjs sms-disable` / `sms-enable` for SMS. While disabled, an SMS waits on the retry schedule; it is never dropped;
  - `disable` for documents; in mistral mode that means customers type the reference.
- **Logs:** outcome, reason codes and timings only. No text, reference, name or amount; a test checks this.
- **Not verified:** Mistral's data-retention terms (the documentation page returned 404). This is part of the privacy approval you need to give before phase 2.

**Prices (docs.mistral.ai, 2026-12-16):**
- OCR 4.1: $4 per 1,000 pages, or **$5 per 1,000 annotated pages** (budgeted at $5).
- `ministral-3-3b`: $0.10 per million tokens in and out. About 600 + 150 tokens per SMS ≈ $0.000075; budgeted at $0.0002.

**Modeled, not measured** (1.3 receipt attempts per enrollment, 1 merchant SMS per payment):

| Enrollments | Screenshots (1 page) | Worst case (3-page PDFs) |
|---|---|---|
| 100 | $0.66 | $1.97 |
| 1,000 | $6.6 | $19.5 |
| 3,000 | $19.8 | $58.5 |
| 5,000 | $33 | $97.5 |
| 10,000 | $66 | $195 |

**Measured:** only the two live requests of 16 Dec. Their cost is in the processor ledger, not here.

**Capacity warning:** the current monthly document limit (2,000 pages / $10) covers about 1,500 enrollments. Raise `MANAGED_OCR_MONTHLY_MAX_PAGES` and `MANAGED_OCR_MONTHLY_MAX_USD` before a campaign; when the limit is reached, customers type references.

## 9. Benchmark (WO-12)

**Mocked (in the test suite; route logic, not accuracy):**

| Case | A route-v6 | B annotation as read (no checks) | C Mistral-led |
|---|---|---|---|
| 18:56 shape (reference clean, no fee) | ask_reference (Tesseract conflict) | reference kept | **submit** → approved against the credit (e2e) |
| 18:48 shape (model flags the reference) | ask_reference | reference kept | ask_reference if the model still flags it; submit if it does not |
| Reference not printed on the page | — | **accepted** | uncertain → typed |
| Balance offered as principal | — | **accepted** (12,345.67) | withheld |
| Mistral 401/429/5xx/timeout/invalid | local OCR | — | typed, 0 local reads |
| False approvals | 0 | not routed | 0 (approval needs the merchant credit in every row) |

B shows why the checks stay: without them, an invented reference or the balance would pass as read values (still not approved, because the credit decides).

**Owner-operated paid benchmark for the two genuine screenshots** (needs your explicit authorization: about 4 requests, under $0.05):
1. Copy the two screenshots into `private-qa\benchmark-021\` (git-ignored). Read the privacy checkpoint in `docs/runbooks/mistral-ocr-acceptance.md`.
2. `node scripts/receipt-benchmark.mjs --dir private-qa\benchmark-021 --init-truth`, then fill `ground-truth.template.json` from the screens (reference, amountMinor 300000, currency ETB, date, time, status).
3. `$env:MISTRAL_API_KEY = "<from your password manager>"`, then `node scripts/receipt-benchmark.mjs --dir private-qa\benchmark-021 --truth private-qa\benchmark-021\ground-truth.template.json --engines routed,mistral-led --allow-paid --max-requests 6 --max-spend 0.05`.
4. `summary.md` compares A (`routed`), B (`mistral-raw`) and C (`mistral-led`): reference, principal, provider, currency, flagged, confidently incorrect, latency and cost. Values stay in the private folder.

## 10. Tests

`npm run verify` (secrets, l10n, lint, typecheck, vitest, Worker dry run): **1,086 passed, 2 skipped, 0 failed**.

**New tests:**
- `tests/unit/mistral-led-021.test.ts` (27 tests):
  - contract checks for CBE and Telebirr, the genuine headline layout, missing or wrong principal, total ≠ principal + charges, VAT and other charges;
  - reference safeguards, provider contradiction, foreign currency, balance, injection;
  - the Mistral-only router: request shape for PNG/JPEG/PDF, every failure kind, the cache split;
  - CBE JSON-only: 401/403/404/429/5xx/timeout/malformed/oversized/non-JSON/wrong account, currency or status; page never fetched;
  - the SMS text client; the two reconstructions; SMS minimization.
- `tests/e2e/mistral-led-021.test.ts` (21 tests), signed phone → SMS worker → credit → bot → processor → allocation → invitation:
  - Telebirr screenshot and typed reference;
  - CBE screenshot and typed reference via JSON-only;
  - an amount unknown on the screenshot still verifies; a wrong principal is rejected; an uncertain reference is typed;
  - duplicate reference and duplicate SMS; late evidence after the deadline;
  - nine invalid model answers on the SMS; no association; unknown sender, OTP and unsigned device (model never called);
  - retries and alert, route guards, rollback switch;
  - fabricated or missing CBE link; JSON 403 and bad fields.

**Changed existing tests, with the reason for each:**
- `migrations-0012-0013.test.ts`: lists 0015 and strips its six new columns (asserted NULL/0) from the row snapshot. Required by the additive migration; the other assertions are unchanged.
- `managed-ocr.test.ts`: the default with `MANAGED_OCR=mistral` is now mistral mode (fallback `none`, contract `receipt-v2/mistral-led-v1`), by founder decision D-126. A new assertion checks that an invalid mode throws. The legacy expectations are kept under `RECEIPT_EXTRACTION_MODE=legacy`.
- `managed-state.test.ts`:
  - the budget test is pinned to legacy mode, because it tests the legacy local fallback;
  - a new test shows that an exhausted budget in mistral mode asks for the reference with 0 local reads;
  - the corrupt-ledger start test now runs for both modes.
- No test was removed, skipped or weakened.

## 11. Deployment (WO-13)

| Component | Change | Needed now? |
|---|---|---|
| Processor | Mistral-led receipts, CBE JSON-only, SMS client (off), admin switch | **Yes (phase 1)** |
| Worker | SMS lease/result routes, capture branch, `/diagnose` line 3b; all inert while `MERCHANT_SMS_EXTRACTION` is unset | Phase 2 only (safe any time) |
| D1 migration 0015 | Six nullable/default columns on `sms_candidates` | Phase 2 only |
| Android, webhook, secrets, prices | none | — |

**Phase 1: processor only.**
- Same procedure as 020B §12 steps 3–5, with `$B = "fix/mc-live-corrections-021"` and `$V = "final-021-" + (git rev-parse --short $B)`. The rollback image is `final-020b-…`.
- **No environment change is required:** `MANAGED_OCR=mistral` now implies `RECEIPT_EXTRACTION_MODE=mistral`. You may add `RECEIPT_EXTRACTION_MODE=mistral` to `processor.staging.env` to make it explicit.
- An existing `MANAGED_OCR_FALLBACK=local` is overridden; the startup log says so.
- CBE enrichment in this mode needs `CBE_RECEIPT_JSON=on`. Without it, CBE receipts wait (logged).

Replace the 020B step-5 checks with:
```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker logs --tail 30 $C | grep -E "polling|enrichment|MANAGED|SMS"   # "transaction-detail JSON ON; page fallback off"; "MERCHANT SMS" absent or OFF
sudo docker exec $C node -e "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/health').then(r=>r.json()).then(h=>console.log(JSON.stringify({mode:h.extractionMode,engine:h.ocrEngine,contract:h.managedOcr?.contract,sms:h.merchantSms?.enabled??false})))"
#   {"mode":"mistral","engine":"none","contract":"receipt-v2/mistral-led-v1","sms":false}
sudo docker exec $C node services/receipt-processor/managed-admin.mjs status   # usage, cache, both switches
```
Downtime: one container restart (about 20 s). A receipt sent during it is read after the restart, inside its deadline.

**Phase 2: Mistral SMS extraction** (only after you confirm merchant authorization and privacy approval for sending merchant SMS text to Mistral):
```powershell
cd "$Stg\apps\worker"
npx wrangler d1 export ms-trading-enrollment-staging --remote --config wrangler.staging.jsonc --output "$env:USERPROFILE\ms-backups\staging-before-021-sms-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc     # only 0015 pending
npx wrangler d1 migrations apply DB --remote --config wrangler.staging.jsonc
# wrangler.staging.jsonc vars: "MERCHANT_SMS_EXTRACTION": "mistral"   (only this line)
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
```
Then add `MANAGED_SMS=mistral` to `processor.staging.env` and recreate the container (020B step 4, last command). The log shows `merchant SMS extraction ON (ministral-3-3b-25-12)`, and `/diagnose` line 3b shows `mistral, done N`.

## 12. Read-only diagnostics (WO-11)

- **Processor:**
  - image check: 020B §12 step 5;
  - mode, model, contract, SMS: the `/health` command above;
  - usage, cache and switches: `managed-admin.mjs status`;
  - routes: `docker logs … | grep -E "receipt route|managed OCR checks|merchant SMS|CBE enrichment"`.
- **Bot:** `/diagnose`. Line 3b is new (SMS extraction mode and states); the others are unchanged.
- **D1:** `docs/runbooks/payment-system-diagnostics.md` §4 queries A–J (CBE JSON outcomes: E; receipts: G and the 016A per-customer query; matching: H, J; allocation: I). New:
  ```powershell
  & $q "SELECT extraction_status, extraction_error, parse_status, review_reason, count(*) n FROM sms_candidates WHERE received_at >= datetime('now','-1 day') GROUP BY 1,2,3,4"
  & $q "SELECT at, subject, json_extract(detail,'$.parse_status') st, json_extract(detail,'$.reasons') reasons, json_extract(detail,'$.model') model FROM audit_log WHERE action IN ('sms_candidate_extracted','sms_extraction_failed') ORDER BY id DESC LIMIT 10"
  ```

## 13. Rollback

- **Customer receipts back to route-v6, without redeploying:** set `RECEIPT_EXTRACTION_MODE=legacy` in `processor.staging.env` and recreate the container. Or switch back to the `final-020b-…` image (020B §13).
- **SMS:**
  1. Run `& $q "SELECT count(*) FROM sms_candidates WHERE extraction_status IN ('pending','processing')"` and wait until it is 0.
  2. Remove `MERCHANT_SMS_EXTRACTION` (or `npx wrangler rollback <previous version>`), then set `MANAGED_SMS=off`.
  - An SMS still pending when you switch is not re-read by the deterministic parser. It stays in review (`extraction_pending`), visible in `/sms_candidates`.
  - Migration 0015 can stay: it is additive and unused when off.
- The D1 export is the restore point. No financial record is changed by any step.

## 14. Known limitations

- Mistral's accuracy on the genuine screens under the `receipt-v2` prompt is **not externally tested**. If it still flags the reference, the customer types it (safe, but not automatic).
- CBE retrieval from the VPS still fails for an unidentified reason (020/020B). JSON-only does not fix it; CBE automatic verification stays blocked until the authorized probe succeeds. It is no worse than before, because the page fallback also failed.
- SMS text extraction is untested against genuine SMS and Mistral's retention terms are unverified; phase 2 is gated on both.
- The extra SMS step adds roughly 1–3 s before a Telebirr credit exists (modeled), inside the 120 s deadline.
- The Docker image was not built locally.

## 15. Genuine acceptance checklist

The Word version is `docs/handoff/MC-LIVE-CORRECTIONS-021-Founder-Acceptance.docx`.

1. Phase 1 deployed. `/health` shows `mistral` / `none` / `receipt-v2/mistral-led-v1`, and `/diagnose` shows 120 s with the processor polling.
2. A new Telebirr payment, then its screenshot: approved with no typing (or, if the model flags the reference, typing it approves it).
3. The same screen as a File (uncompressed).
4. A Telebirr PDF receipt.
5. A typed Telebirr reference.
6. A wrong amount, and a reused reference: each keeps its own rejection.
7. A never-paid reference: Message B after about 2 minutes. Resubmitting works.
8. Kmoney EN and AM: 500 ETB commission, one report email.
9. CBE only after the authorized JSON probe succeeds: SMS → `CBE enrichment … json` → credit → screenshot.
10. Optional: the paid benchmark of section 9.
11. Phase 2 only after your SMS approval: a Telebirr and a CBE SMS show `extracted` / `done` in the query of section 12.

**Classification:** implemented and mock-tested; not externally tested; genuine acceptance pending; **not production-ready**.

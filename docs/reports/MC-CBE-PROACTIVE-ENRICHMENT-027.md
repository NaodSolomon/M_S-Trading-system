# MC-CBE-PROACTIVE-ENRICHMENT-027: proactive CBE enrichment, five required JSON fields, reference labels, pipeline load

Written for: the founder.

- **Branch:** `feature/mc-cbe-proactive-enrichment-027`, from `0adb625` (026). The working tree was clean at the start. The commits are listed in the closing message.
- **Time:** started 08:44 EAT (machine clock), inside the 75-minute timebox.
- **Not done by the agent:** no live CBE, Mistral, Telegram or Gmail call; no deployment, push, Docker build or APK build.
- **Defaults are unchanged.** Automatic CBE and browser retrieval stay off until you authorize them.
- **Test results:** everything below is mock-verified. Nothing here is real acceptance.

## 1. Status

| Task | Status | Evidence |
|---|---|---|
| A. Pipeline concurrency | **Done (local).** One bottleneck found and documented (outbox, below). One defect fixed (Retry-After). 026 report corrected. | A 100-claim mixed test on the real Worker code; 026 lease claim checked against the code |
| B. Proactive CBE enrichment | **Already implemented** (verified, not rebuilt). Diagnostics added. | 6 new e2e tests |
| C. Five required JSON fields | **Done** | 7 unit + 3 e2e tests |
| D. Reference labels | **Done** (prompt and deterministic label check) | 2 unit tests |
| Real CBE / VPS / association acceptance | **Blocked on you** | §8 and runbook §5 |

## 2. B: the CBE path as it is (traced in the code)

1. **SMS arrives.** The paired phone sends a signed SMS (`device/index.ts`). It becomes an `sms_candidates` row, and in the Mistral-led mode it is extracted (`merchant/sms-extraction.ts`).
2. **Link check.** The Worker verifies the official link; a model-proposed link that is not in the SMS is refused.
3. **Queued immediately.** `enrichmentStmt` creates a `merchant_transactions` row **on SMS arrival**, before any claim exists. It stores `receipt_key = sha256(link)`, and both `sms_candidate_id` and `receipt_key` are UNIQUE.
4. **Retrieval.** `POST /receipts/enrichment/lease` hands out a lease with a token. The processor (`cbe-receipt.mjs`) fetches the transaction-detail JSON (`direct_json`), or uses `browser_json` only when you authorized it, maps it with `fromTransactionDetail`, and posts the result.
5. **Credit.** The Worker cross-validates the result (`crossValidate`). A corroborated transaction becomes one `incoming_credits` row (unique per provider + reference), and `afterCredit` matches any waiting claim by the **exact** FT.

What this means:
- **Proactive enrichment already existed.** I added no new queue or service.
- **Separate lane:** retrieval runs in its own loop (`server.mjs` `enrichLoop`), separate from the 026 screenshot slots, one at a time. In Mistral mode it uses no reader.
- **Fast pickup:** the Worker sets `x-enrichment-due` on the processor's 2-second screenshot poll, so a new CBE SMS is picked up within about 2 s. Otherwise the loop sleeps 30 s.
- **Link recognition already worked** in the deployed path: `mt_a6piqtjr5q83` exists. Its failure was `http_error`, which by the code means CBE answered with a non-200, non-429, non-5xx, non-redirect status (401, 403, 404…). The exact code was only in the processor log (`cbe_http_status=`).
- **Never retried:** `http_error` and access refusals (401/403) are final. Only `timeout`, `unavailable` (429/5xx) and `network` retry, on the persisted schedule (5 min, 30 min, 2 h, 6 h, 12 h, 24 h, 24 h).
- **Requests per unique SMS:** one per attempt. Measured: 50 unique CBE SMS led to **50** requests across 100 claims, plus replays and repeated polls. An already-enriched or duplicate SMS causes **0**.

**Change (B1, sanitized diagnostics):**
- A failed result now carries CBE's HTTP status code, a number only (`httpStatus`). The Worker writes it to the `merchant_receipt_failed` audit and the admin alert. For 401/403 the alert says it is not retried or worked around, and to keep manual CBE on.
- `last_error` stays `http_error`, so existing reports are unchanged.
- No link, token, body or header is stored or logged.
- A pre-027 Worker refuses the new field (400), so the processor posts the same result again without it.

## 3. C: field policy as implemented (official JSON only)

| Field | Rule (`crossValidate(..., { json: true })`) |
|---|---|
| `id` | An FT reference (`CBE_FT_REFERENCE`). A link token is never accepted. It is the credit's reference, and a claim must match it exactly. |
| `amountCredited` | The principal in minor units. It must equal the SMS amount; `amountDebited`, the fee and the balance are never used. The allocation still checks the frozen price. |
| `creditCurrency` | **Required** (new) and ETB. Otherwise ineligible. |
| `status` | **Required** (new). Its word must be a success word; failed or reversed is a conflict. |
| `dateTimes` | **Required** (new). Exactly one zoned instant, on the SMS day or the day before. A missing, unparseable or ambiguous time leaves the transaction incomplete. |
| `creditAccountNo` | **Supporting.**<br>• Missing from the JSON: the SMS's account is used.<br>• Missing from both: the credit is recorded **without** an account, and allocation then requires the phone's **owner-verified association** (the existing `payments/index.ts` gate, as for Telebirr; otherwise `UNKNOWN_RECIPIENT`, review).<br>• Printed and different from the SMS or the merchant account: **conflict (review)**, never approval and never silent rejection. |
| `creditAccountHolder`, payer, fees | Supporting only. A different display name is not a mismatch. |

- Incomplete, conflicting or ineligible transactions record **no credit**. Claims wait under the existing rules (120 s automatic, then the typed-reference or manual path).
- **What changed for JSON:** before 027, a missing status or time was only noted, a missing currency was assumed to be ETB, and the printed account was mandatory. Page, PDF and image sources keep the pre-027 rules (rollback path).
- **Independent receiving assurance is unchanged:** an eligible **incoming** SMS from an authorized, active merchant phone, plus the account check described above.
- **The PC probe's `receiving_account_mismatch`:** the JSON named a different receiving account than the configured one. Under this policy that is still a **conflict**. I could not tell from here whether the bank masks or formats the account differently, or whether that transaction really went elsewhere. You need to compare that receipt with the merchant statement (runbook §5).

## 4. D: reference labels

- **Prompt:** `CONTRACT_PROMPT` now names the provider-specific labels as examples:
  - English: Transaction ID / Number / No / Reference / Reference Number, Reference Number, Ref No, FT Number / FT Reference;
  - Amharic: የግብይት መለያ ቁጥር / የግብይት ቁጥር.

  It still forbids account, phone, VAT/TIN, template number and merchant code.
- **Cache:** the prompt change invalidates the Mistral-led cache entries, because the prompt hash is part of the cache key. That is expected.
- **New deterministic check:** a printed label that names another identifier (account, phone, merchant, order, receipt/invoice/serial number, balance, till; ስልክ / ሂሳብ / ደረሰኝ / ነጋዴ) **without** also naming the transaction or reference marks the value **uncertain**. The customer is asked for the exact reference. Nothing is repaired.
- **Unchanged:**
  - CBE FT-only;
  - no O/0, I/1 or S/5 substitution;
  - the confusable-sibling flag;
  - an unread amount does not block an exact reference;
  - the PDF gate and the typed path;
  - one Mistral call per screenshot.
- **Customer messages:** no new customer text, so no Amharic wording needs review.

## 5. A: pipeline concurrency

### Measured locally

`tests/e2e/mistral-led-021.test.ts`, "100 independent claims": in-memory SQLite, mocked Mistral, CBE and Telegram, this PC, 4 requests in flight.

| Stage | n | Total | p50 | p95 | Max |
|---|---|---|---|---|---|
| Registration (webhook) | 100 | 335 ms | 13 ms | 19 ms | 29 ms |
| Merchant SMS ingest + extraction | 75 | – | 2 ms | 4 ms | 5 ms |
| CBE enrichment (mocked bank, 0 delay) | 25 | 37 ms | – | – | – |
| Typed reference to decision (match + atomic allocation) | 100 | 195 ms | 7 ms | 11 ms | 11 ms |
| Outbox (mock Telegram) | 202 items | 36 ms | – | – | 10 runs |

**Results:**
- 100 allocations, entitlements, commissions and paid enrollments; 100 unique invitations; at most one allocation per credit.
- Two simultaneous claims on a used reference added nothing.
- A Telebirr reference typed as CBE, and an unpaid FT, added nothing.
- A leased, stuck screenshot job blocked none of it.
- Two concurrent outbox runs sent nothing twice.

These are in-process timings. **They are not D1 or Telegram latency** and promise no live capacity.

### Findings

- **Outbox:** a run sends at most **25** items, one after another (`processOutbox(env, 25)`). One paid customer queues about 2 items. The cron alone drains 25 a minute; every Worker request that queues work also starts a run (waitUntil), so a burst drains as requests arrive. Measured: 100 payments needed 10 runs. With real Telegram calls (about 0.1–0.3 s each), a run takes a few seconds. **Not changed:** no failure was demonstrated. Watch the outbox backlog in a rehearsal.
- **D1:** one writer per database. Exact lookups use existing unique indexes:
  - `incoming_credits` (provider, reference);
  - `merchant_transactions_reference` (provider, reference_norm);
  - `claims_reference`, `merchant_transactions_work`, `receipt_jobs_status`.

  No query scans all CBE links per claim, so **no migration or index was added**.
- **026 lease claim (corrected):** `leaseMs = min(120 s, created + 120 s − now)`, so a screenshot lease **always ends at the job's deadline**, and a job with less than 15 s left is never leased. An abandoned job is therefore **not re-offered in practice**: it times out, and the customer gets the existing typed-reference message. The 026 report said "re-offered once"; that is wrong for screenshot jobs. CBE enrichment leases (3 min, separate deadline-free schedule) *are* re-offered. The processor's log line is corrected.
- **Created-to-result time (new):** the Worker's lease reply now includes `ageMs`, the time since the screenshot arrived. Processor health adds `queueWaitMs` and `endToEndMs` alongside the lease-only `latencyMs`. Jobs that time out before any lease never reach the processor; count them in D1 (runbook §4).
- **Retry-After (fixed):** before 027, the Mistral client capped a 429's Retry-After at 5 s and retried early. Now a wait at or under the 5 s limit is honoured exactly, and a longer one is **not retried**: the read ends as `rate_limited`, and the customer types the reference. The one existing assertion that encoded the old behaviour was updated (`managed-ocr.test.ts`).
- **Budget counting:** billed usage is what the ledger settles, `budget.run.pages.total` / `accepted`. It is not one per screenshot: the cache and single-flight cost 0, a 429 is released (not billed), and a timeout counts at its reservation. Read the effective limits from the deployed processor (`managed-admin.mjs status`), not from report defaults. The 026 report's 400 a day / 2,000 a month are code defaults; your VPS env file may differ.
- **Remaining real bottlenecks, unmeasured:**
  - Mistral latency and account rate limit;
  - CBE response time and access;
  - Telegram send rate;
  - D1 write latency under a real burst.

## 6. Files

**Worker:**
- `apps/worker/src/merchant/index.ts`: the `httpStatus` result field, the JSON credit without a printed account, the core-field call;
- `apps/worker/src/receipts/index.ts`: `ageMs`;
- `packages/domain/src/merchant-transaction.ts`: the field policy.

**Processor:**
- `services/receipt-processor/cbe-receipt.mjs`: the status and pre-027 fallback;
- `mistral.mjs`: Retry-After;
- `contract.mjs`: labels;
- `poller.mjs` / `.d.mts`: wait and end-to-end metrics, log text.

**Tests:**
- `tests/unit/cbe-proactive-027.test.ts`: new;
- `tests/e2e/mistral-led-021.test.ts`: +7;
- `tests/unit/managed-ocr.test.ts`: one assertion, the approved Retry-After policy.

**Docs:** this report and `docs/runbooks/cbe-proactive-enrichment-027.md`.

**No migration.** The Worker changes are additive and compatible both ways with the 026 or 021 processor.

## 7. Verification

`npm run verify` was run on `b671380` and exited 0:
- Secrets, l10n, lint and typecheck pass.
- Tests: **1,262 passed, 2 skipped (the known opt-in ones), 0 failed**, in 80 files plus 1 skipped. That is the 026 count of 1,247 plus 15 new: 8 unit and 7 end-to-end.
- One assertion changed: the Retry-After policy, §5.
- The Worker build dry run bundles at 1,382.77 KiB (gzip 301.91).
- The pinned processor contract test still holds: the lease reply keeps its exact key order, with `ageMs` appended at the end.
- Docker image: not built.

## 8. Blockers (founder action)

1. **Written CBE permission** for the intended mode (`direct_json` or `browser_json`).
2. **A sanitized probe from the VPS** with a genuine **incoming** merchant receipt. PC only is not enough.
3. **The `receiving_account_mismatch` receipt:** compare it with the merchant statement.
4. **The CBE phone association:** needed only if your genuine CBE SMS does not print the receiving account.
5. **Effective Mistral limits** read from the VPS, and your budget decision.
6. **A campaign rehearsal on staging** for outbox and D1 timing.

Until these are done, keep automatic CBE and browser retrieval **off** and manual CBE support **on**.

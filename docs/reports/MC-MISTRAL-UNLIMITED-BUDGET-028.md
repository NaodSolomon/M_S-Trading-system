# MC-MISTRAL-UNLIMITED-BUDGET-028: unlimited application budget for Mistral OCR

**Status:** implemented and verified locally. Not deployed.

| Item | Value |
|---|---|
| Branch | `feature/mc-mistral-unlimited-budget-028`, from 027 docs commit `e8d585d` (code `b671380`) |
| Code commit | `fac088c` |
| Timebox | started 09:07:58, code verified 09:12:47 (machine clock) |
| Verification | `npm run verify`: **1,273 passed, 2 known skips, 0 failed** (82 files; baseline 1,262 + 11 new). Worker `wrangler deploy --dry-run` passed. |
| Changed | `services/receipt-processor/state.mjs`, `services/receipt-processor/mistral.mjs`, `deploy/receipt-processor/processor.env.example`, new `tests/unit/mistral-unlimited-028.test.ts` |
| Not changed | Worker, D1 schema and data, payment rules, CBE extraction, Telebirr matching, commissions, Gmail, Telegram, Android |
| Deployment | processor only; no Worker deploy, no migration |

## 1. What changed

A new setting, `MANAGED_OCR_BUDGET_MODE`:

| Value | Behaviour |
|---|---|
| unset, empty or `capped` | Exactly as before. Daily 400 requests, 400 pages and $2; monthly 2,000, 2,000 and $10, or the values of the `MANAGED_OCR_*_MAX_*` variables. |
| `unlimited` | No daily or monthly request, page or USD ceiling, and no other application ceiling. There are no large hidden numbers: the limit check is simply skipped. |
| anything else | The processor refuses to start, the same as any other invalid setting (exit 2). |
| `unlimited` combined with any `MANAGED_OCR_{DAILY,MONTHLY}_MAX_{REQUESTS,PAGES,USD}` | The processor refuses to start and names the conflicting variable. Remove the MAX lines, or use `capped`. |

**Usage tracking is unchanged in unlimited mode.** Each request is still:
- reserved in the durable SQLite ledger, in the same transaction as before;
- settled with the page count Mistral reports;
- or released as unbilled when Mistral refuses it.

Daily and monthly requests, pages and estimated USD keep counting, and existing ledger rows are kept. Switching back to `capped` enforces the old limits against the same history straight away (tested: after 401 requests, a capped restart refuses the 402nd).

**Unchanged safeguards:**
- 1–8 receipt slots and the Mistral in-flight limit.
- Duplicate-screenshot single-flight and the extraction cache.
- Per-job file and page limits.
- Retry-After handling: waits of 5 s or less are honoured; anything longer is not retried.
- Bounded retries and the job deadline.
- Circuit breaker.
- `managed-admin.mjs disable`.
- Typed-reference fallback.

**Provider refusals:**
- **402 (no funds):** Mistral reading stops for the rest of the processor's run. The request is recorded as unbilled, and every customer gets the typed-reference request, which still verifies against the merchant SMS.
- **401/403 (key) and model errors:** handled the same way.
- **429:** not retried when the requested wait is long.

**Merchant SMS text extraction keeps its own capped ledger** (scope `sms`). The work order covers OCR only. Its status now shows `"mode": "capped"`.

## 2. Tests (all mocked, no Mistral call)

New file `tests/unit/mistral-unlimited-028.test.ts`, 11 tests:

| Test | Result |
|---|---|
| Unset, empty or `capped` keep the 400/2,000 limits. `unlimited` gives `limits: null`, not large numbers. | pass |
| Malformed values (`none`, `infinite`, `off`, `0`, `true`, `unlimited;capped`) throw in `budgetSettings` and in `managedFromEnv`, so the processor doesn't start. Unlimited plus a MAX variable is refused. A bad price is refused. | pass |
| 3,001 requests in one day, unlimited: all accepted. The day and month show 3,001 requests, 3,001 pages and $15.005. | pass |
| Rollback: 401 requests under unlimited, then restart in capped mode, and the next request is refused (`daily_requests`). | pass |
| Two processes on one ledger file, 1,000 interleaved reservations (half of one side released as unbilled): ids unique, totals exact. | pass |
| Through the real processor path with 3,000 prior requests on the ledger: the next read is sent and succeeds. Health shows `mode: unlimited` and 3,001 requests, and doesn't contain the key. | pass |
| 8 slots, 8 parallel reads: all sent, each counted once. | pass |
| Duplicate screenshot, two at once plus one later: one Mistral request. | pass |
| Admin disable in unlimited mode: no request is sent. | pass |
| 402 insufficient balance: one request, no retry, unbilled ($0, 0 pages), customer asked for the reference. Later screenshots send nothing. | pass |
| 429 with `Retry-After: 30`: one attempt, `rate_limited`, $0, reference fallback. | pass |

The existing budget suites (`managed-state`, `managed-ocr`, `receipt-concurrency-026`) pass unchanged. No assertion was weakened.

## 3. VPS configuration (founder-operated)

Build and start the 028 image exactly as in `docs/runbooks/receipt-processor-concurrency-026.md` §2–§4, with these changes:
- `$B = "feature/mc-mistral-unlimited-budget-028"`;
- `$V = "final-028-" + (git rev-parse --short $B)`;
- keep the current image as the rollback.

Change the configuration **after** the build and **before** the `up -d --force-recreate` line in §3:

```bash
F=/opt/ms-trading/shared/processor.staging.env
sudo cp -p $F $F.before-028
# Unlimited refuses to start next to any MAX line: comment them out (kept in the file for rollback).
sudo sed -i -E 's/^(MANAGED_OCR_(DAILY|MONTHLY)_MAX_(REQUESTS|PAGES|USD)=)/# 028 #\1/' $F
grep -q '^MANAGED_OCR_BUDGET_MODE=' $F && sudo sed -i 's/^MANAGED_OCR_BUDGET_MODE=.*/MANAGED_OCR_BUDGET_MODE=unlimited/' $F || echo 'MANAGED_OCR_BUDGET_MODE=unlimited' | sudo tee -a $F >/dev/null
grep -E '^(MANAGED_OCR_BUDGET_MODE|MANAGED_OCR_(DAILY|MONTHLY)_MAX_[A-Z]+|RECEIPT_PROCESSOR_CONCURRENCY|RECEIPT_EXTRACTION_MODE)=' $F
#   expect: MANAGED_OCR_BUDGET_MODE=unlimited, no MAX lines, your concurrency, mode mistral
```

Then run the recreate and the §4 checks, plus:

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker logs --tail 30 $C | grep -iE "BUDGET_MODE|conflicts|polling"   # no "conflicts" / "must be" line; polling started
sudo docker exec $C node services/receipt-processor/managed-admin.mjs status
#   usage.mode = "unlimited", usage.day.limits = null, usage.month.limits = null; counts continue from before
```

If the container restarts in a loop, the log line names the problem (a remaining MAX line or a typo in the mode). Fix the file and recreate, or roll back as in §5.

### Updated health/status example

Illustrative numbers. `/ready` → `managedOcr.budget`, which is the same block as `managed-admin.mjs status` → `usage`:

```json
{
  "mode": "unlimited",
  "day":   { "period": "2026-12-17", "requests": 412, "pages": 409, "estimatedUsd": 2.045, "limits": null },
  "month": { "period": "2026-12",    "requests": 2140, "pages": 2131, "estimatedUsd": 10.655, "limits": null },
  "staleReservations": 0,
  "pricePer1000Pages": 5
}
```

In capped mode, the same block shows `"mode": "capped"` and the numeric `limits`. `estimatedUsd` is the application's estimate at `pricePer1000Pages`, not Mistral's invoice. Check actual spend and balance in the Mistral console.

## 4. Rollback

**Configuration only (same 028 image):** this goes back to the former limits immediately, counted against the history already recorded.
```bash
F=/opt/ms-trading/shared/processor.staging.env
sudo cp -p $F.before-028 $F        # or: set MANAGED_OCR_BUDGET_MODE=capped and uncomment the "# 028 #" lines
cd /opt/ms-trading/current && sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo docker exec ms-receipts-staging-receipt-processor-1 node services/receipt-processor/managed-admin.mjs status   # mode "capped"
```

**Image:**
1. Restore `$F.before-028` first. An older image ignores `MANAGED_OCR_BUDGET_MODE` and would apply its 400/2,000 defaults if the MAX lines stayed commented out.
2. Follow `docs/runbooks/receipt-processor-concurrency-026.md` §8 with the previous release tag.

Queued receipts live in D1 and survive either rollback.

## 5. Remaining issues

1. **After a 402, a restart is needed.** Once Mistral returns 402 for an empty balance, the processor stops calling Mistral until it restarts, and every customer types their reference meanwhile. After topping up, recreate the container with the `up -d --force-recreate` line. This is existing behaviour, deliberately not changed.
2. **The only spending ceiling is now Mistral's.** The application no longer stops spending. Set a spending or usage limit and a low-balance alert in the Mistral console if you want any ceiling at all.
3. **Rate limits are unknown.** Your Mistral account's real requests-per-minute limit and the real reading time on the VPS haven't been measured. At 4–8 slots a campaign burst can draw 429s; those fall back to the typed reference instead of being retried.
4. **Merchant SMS extraction stays capped** (scope `sms`). Tell me if it should become unlimited too.
5. **The estimate may not match the invoice.** `estimatedUsd` uses $5 per 1,000 pages; Mistral publishes $4 for OCR 4.1, and annotations may bill differently.
6. **Not checked:** the Docker build, the VPS run, and real Mistral billing behaviour (402 body, balance timing). All tests use mocks.

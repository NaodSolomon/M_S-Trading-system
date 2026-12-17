# MC-FINAL-CAMPAIGN-LOAD-TEST-029: campaign load harness, results and combined deployment

- **Branch:** `feature/mc-final-campaign-load-test-029`, on top of 029A (`ec19b2c`).
- **Contains:** 027, 028, 028B and 029A, plus the harness.
- **Product code changed:** none. The harness, its config, one npm script and this report.
- **Raw results:** `docs/reports/load-029/results.json` and `results.csv` (one row per scenario; `kind` is `measured-local` or `modeled`).

## 0. What these numbers are, and are not

| Label | Meaning |
|---|---|
| **measured-local** | The real Worker code (webhook, phone events, receipt jobs, payments, outbox, cron) and the receipt processor's own modules, run on this PC against an in-memory SQLite database. Counts (allocations, invitations, D1 queries) are exact for this code. Local milliseconds are this PC's. |
| **virtual time** | Telegram is a mock that takes a **modeled** 150 ms (or 1 s) per message. A virtual clock moves by that amount for each outbox send, and by one minute per cron tick. Latencies "payment → invitation" are in this virtual time. |
| **modeled** | Receipt-processor slots 1/2/4/8: a queue simulation with an **assumed** Mistral read time of 3, 6 or 10 s. Not a measurement of Mistral or the VPS. |

Telegram, Mistral, CBE and Gmail were never contacted. No staging data was touched. None of this is Cloudflare, Telegram, Mistral or CBE performance.

Limits of the model:
- Telegram's real rate limits aren't modeled; only an injected 429 (Retry-After 7 s) is.
- Two parallel outbox runs both move the one virtual clock, so delivery latencies are **pessimistic** (real runs overlap).
- D1 queries are counted the way Cloudflare's per-invocation limit counts them: each statement is one, a `batch()` is one. Real D1 latency isn't modeled.
- CPU and memory are this PC's Node process (harness included): only an indication.

## 1. How to repeat it (founder)

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
git switch feature/mc-final-campaign-load-test-029
npm ci                                          # only if node_modules is missing
npm run load:campaign                           # full run, about 95 s here; writes docs\reports\load-029\results.json and .csv
$env:LOAD_SCALE = "quick"; npm run load:campaign; Remove-Item Env:LOAD_SCALE   # about 15 s; writes results-quick.*
```

Optional settings:
- `$env:LOAD_OUT = "C:\some\folder"` writes the results elsewhere.
- `$env:LOAD_DEBUG = "1"` prints unallocated claims, if any.

The harness is `tests/load/campaign-029.load.ts`. It is not part of `npm run verify`, so the regular suite stays fast.

## 2. Results

### 2.1 Simultaneous customers (outbox 50/100, Telegram 150 ms modeled)

The mix per run:
- **CBE:** half the customers. A quarter of the CBE customers type the reference **before** the merchant SMS (customer-first).
- **Telebirr:** the other half. Every fifth Telebirr customer sends a screenshot, read by the processor's Mistral router with Mistral mocked.
- **Stuck read:** one screenshot stays leased and never finishes for the whole run.

| Customers | Allocations / invitations / commissions / report mails | Payment → invitation (virtual): p50 / p95 / max | D1 queries: registration (3 requests) / typed claim / request outbox run (max) | Local CPU / peak RSS |
|---|---|---|---|---|
| 10 | 10 / 10 / 10 / 10 | 0.15 s / 1.2 s / 1.2 s | 44 / ≤39 / 24 | 0.2 s / 107 MB |
| 25 | 25 / 25 / 25 / 25 | 0.15 s / 2.7 s / 2.9 s | 44 / ≤39 / 24 | 0.3 s / 115 MB |
| 50 | 50 / 50 / 50 / 51\* | 0.15 s / 5.6 s / 6.0 s | 44 / ≤39 / 26 | 0.6 s / 123 MB |
| 100 | 100 / 100 / 100 / 101\* | 0.15 s / 10.8 s / 11.6 s | 44 / ≤39 / 26 | 1.1 s / 129 MB |

\* One extra report mail is the deliberate "email during a Telegram pause" check.

Outcomes:
- The stuck screenshot blocked nothing.
- No claim expired, and no outbox row failed beyond the injected cases.
- The p95 tail is the customer-first CBE payments. They finish when the merchant SMS arrives, and the outbox then delivers them behind the other customers' messages.

**Injected faults** (50 and 100 customers), all as expected:

| Check | Result |
|---|---|
| Two invitations whose Telegram answer was lost (timeout) | `ambiguous`, not resent; `/access` returns the **same** link |
| Telegram 429 (Retry-After 7 s) mid-run | One customer's reply was stored and delivered after the pause; 0 Telegram sends during the pause |
| Gmail report during a Telegram pause | Sent (1) |
| The same merchant SMS twice (same event) plus the same text as a new event | 0 extra credits |
| Another customer typing an already used reference | 0 allocations (claim rejected) |
| Paid customers pressing their old "Submit Receipt" button | 0 new claims |
| "Verifying" notice after an invitation | 0 |
| Two messages in flight to one chat at once | 0 |
| Allocations per merchant credit, invites per entitlement | 1 at most |

### 2.2 Bursts: everyone pays at once, the outbox runs afterwards

| Burst | Outbox | Payment → invitation (virtual): p50 / p95 / max | Max D1 queries in one request run |
|---|---|---|---|
| 100 | 25/25 | 19 s / 29 s / 30 s | 159 |
| 100 | 50/50 and 50/100 | 19 s / 29 s / 30 s | 316 |
| 200 | 25/25 | 38 s / 57 s / 60 s | 160 |
| 200 | 50/50 and 50/100 | 38 s / 57 s / 60 s | 316 |
| 100, Telegram 1 s per message | 50/100 | 127 s / 193 s / 202 s | 209 |

Findings:
- All 100 or 200 were allocated and invited exactly once.
- Batch size barely changes delivery time while request runs keep up. It decides how much one run does: 25 items costs about 160 queries, 50 items about 316.
- With slow Telegram (1 s per message, modeled), a burst of 100 takes over 3 minutes to deliver every invitation. Payments are still verified at once; only the messages queue. The model serializes runs, so the real time should be lower.

### 2.3 Every request-triggered run lost: the cron alone catches up (burst of 100)

This happens if waitUntil runs die, or a long Telegram pause outlasts them.

| Outbox | Cron runs to drain | Max D1 queries in one cron invocation | Payment → invitation p95 (virtual) |
|---|---|---|---|
| 50/100 | 4 | **1,172: over Cloudflare's 1,000** | 209 s |
| 50/50 | 7 | 589 | 389 s |

**Finding:** a cron run of 100 real payment messages exceeds the 1,000-queries-per-invocation limit on Workers Paid. It includes invitations, notices, and per-payment report mails (staging's `per_payment` mode).
- In plain-message tests (028B, §2.4) the cost was 2 queries per item. A real payment message costs about 10–11.
- Over the limit, Cloudflare fails the rest of the run. Leased items wait 5 minutes and are retried. An invitation already sent is protected, so it stays uncertain rather than sent twice, but messages are delayed.
- **So: use `OUTBOX_SCHEDULED_BATCH=50`, not 100** (§3). I changed no code: 50 is within the existing 1–100 range.

### 2.4 500 queued plain messages, cron only

| Outbox | Telegram 150 ms | Telegram 1 s |
|---|---|---|
| 25/25 | 20 runs (20 min), 55 queries per run | 20 runs, 76 per run |
| 50/50 | 10 runs (10 min), 109 per run | 13 runs (38 per run, 20 s budget), 124 per run |
| 50/100 | 5 runs (5 min), 216 per run | 13 runs (38 per run), 124 per run |

All 500 were delivered once. With slow Telegram, the run's time budget, not the batch, sets the pace; 100 brings nothing then.

### 2.5 3,000 registrations over a modeled hour (outbox 50/100)

Setup: 50 registrations per virtual minute for 60 minutes. 60% pay, in the §2.1 mix; screenshots are read as they arrive. A cron tick runs every virtual minute.

| Measure | Result |
|---|---|
| Registrations / payments | 3,000 / 1,800 |
| Allocations / invitations / commissions / report mails | 1,800 / 1,800 / 1,800 / 1,800 |
| Duplicate allocations or invitations | 0 |
| Expired claims / failed or ambiguous outbox rows | 0 / 0 |
| Backlog left at the end | 0 (request runs kept up; every cron tick only did its own work) |
| D1 queries per cron tick (re-matching, expiry and other scheduled tasks included) | 10 |
| Local: registration (3 requests) p50 / p95 / max | 3 / 5 / 10 ms |
| Local: whole run / CPU / peak RSS | 77 s / 77 s / 326 MB (harness included) |

This shows the Worker's logic and data stay consistent at that volume. It says nothing about D1, Telegram or Cloudflare speed at 50 per minute.

### 2.6 Receipt processor slots (MODELED; Mistral read time assumed)

At 6 s per read, the modeled capacity is 10, 20, 40 and 80 screenshots a minute at 1, 2, 4 and 8 slots. "Late" means past the 120 s verification deadline.

| Load (6 s read) | 1 slot | 2 slots | 4 slots | 8 slots |
|---|---|---|---|---|
| 10 per min, 1 h | 0 late, p95 87 s | 0 late, p95 13 s | 0 late, p95 10 s | 0 late, p95 10 s |
| 30 per min, 1 h | 1,709 / 1,745 late | 1,635 / 1,745 late | 0 late, p95 16 s | 0 late, p95 10 s |
| 50 per min, 1 h | all late | all late | 2,573 / 2,951 late | 0 late, p95 10 s |
| Burst of 100 | 82 late | 64 late | 26 late | 0 late |
| Burst of 200 | 182 late | 164 late | 126 late | 54 late |

The JSON also has 3 s and 10 s reads; at 10 s, 4 slots already fall behind at 30 per minute. A late screenshot isn't lost: the customer is asked to type the reference, and that still verifies against the merchant SMS.

**Reading this for the campaign:** 3,000 registrations an hour with 60% paying is about 30 payments a minute. If most pay by screenshot, that needs **4 slots at a 6 s read**. 2 slots only works if most customers type the reference or reads are about 3 s.

## 3. Recommended starting configuration

| Setting | Start with | Why |
|---|---|---|
| `OUTBOX_REQUEST_BATCH` (Worker) | `50` | Request runs kept up in every scenario; at most about 316 queries |
| `OUTBOX_SCHEDULED_BATCH` (Worker) | **`50`** (was 100 in 028B and 029A) | 100 measured 1,172 queries in a catch-up cron (§2.3) |
| `TELEGRAM_TIMEOUT_MS` (Worker) | unset (8 s) | — |
| `RECEIPT_PROCESSOR_CONCURRENCY` (VPS) | `2` for the first staging test, `4` before the campaign | See §2.6 and the 026 runbook §6 |
| `MANAGED_OCR_BUDGET_MODE` (VPS) | `unlimited` (028) | Set a spending limit in the Mistral console |
| Automatic CBE and browser retrieval | leave off | 027 runbook §5 conditions still apply |
| Workers plan | **Paid** (please confirm) | Free allows 50 queries per invocation; a typed claim with its outbox run already needs about 39 + 24 |

Sustainable workload, as far as this harness can say:
- **Worker logic:** 3,000 registrations and 1,800 payments an hour stayed consistent, with nothing left over (measured locally).
- **Screenshots:** 4 slots at a 6 s read gives about 40 a minute (modeled).
- **Telegram delivery:** under Telegram's published guidance (about 30 messages a second overall) about 4 messages per payment is far from the limit at 30 payments a minute. That limit wasn't tested.
- **Real numbers:** Mistral's read time and D1's latency decide them; they need the staging rehearsal (§6).

## 4. Combined deployment: 027 + 028 + 028B + 029A (+ 029 harness)

No new migration since 022's 0016/0017, which staging already has. Order: Worker first, then the processor.

**Worker** (PowerShell, from the staging worktree, as in the 027 runbook §1–§2):

```powershell
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$B    = "feature/mc-final-campaign-load-test-029"
$CFG  = "wrangler.staging.round2.jsonc"
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG     # write down the current version id as $Prev
$Prev = "<version id>"
git -C $Stg status --short                      # must print nothing
git -C $Stg merge --ff-only $B                  # stop if this is not a fast-forward
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations   # must print nothing
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-029-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
```

Edit the `vars` of `wrangler.staging.round2.jsonc`. Leave the others as they are, and don't add `TELEGRAM_TIMEOUT_MS`:

```jsonc
"OUTBOX_REQUEST_BATCH": "50",
"OUTBOX_SCHEDULED_BATCH": "50",
```

Then dry-run, deploy and watch:

```powershell
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-029
npx wrangler deploy --config $CFG
npx wrangler tail --config $CFG                 # 5 minutes: no errors, cron ticks complete
```

**Processor** (VPS): follow the 026 runbook §2–§4 with these values:
- `$B = "feature/mc-final-campaign-load-test-029"` and `$V = "final-029-" + (git rev-parse --short $B)`;
- before the recreate line in §3, apply the 028 report §3 env change (`MANAGED_OCR_BUDGET_MODE=unlimited`, MAX lines commented out);
- set `RECEIPT_PROCESSOR_CONCURRENCY=2`;
- keep the current image (`readlink /opt/ms-trading/current`) as the rollback;
- don't set any CBE browser or authorization variables (027 runbook §3).

Then check:

```bash
C=ms-receipts-staging-receipt-processor-1
sudo docker exec $C node services/receipt-processor/managed-admin.mjs status   # usage.mode "unlimited"
# then the 026 runbook §4 readiness checks: 2 slots, polling
```

## 5. Rollback

| What | How |
|---|---|
| Worker | `npx wrangler rollback $Prev --config $CFG` (no schema change). First check `SELECT count(*) FROM outbox WHERE kind = 'reply' AND status = 'pending'` (029A report §7: older code marks those failed after about 30 minutes; nothing wrong is sent). |
| Outbox batches only | Set both vars to `25` and deploy. |
| Processor slots | `RECEIPT_PROCESSOR_CONCURRENCY=1` and recreate (026 runbook §7); queued payments stay in D1. |
| Mistral budget | Restore `processor.staging.env.before-028` and recreate (028 report §4). |
| Processor image | 026 runbook §8, back to the image `current` names. |
| D1 data | The export taken above. Don't restore it over newer genuine payments without a decision. |

## 6. Founder acceptance checklist (staging; real phone, small genuine payments, a few controlled accounts)

Do not load-test the live bot.

1. **Worker deployed** with 50/50: `wrangler tail` shows clean cron ticks for 5 minutes.
2. **Processor** `/ready`: 2 slots, `managed-admin status` shows `unlimited`.
3. **Telebirr, typed reference, merchant SMS first:** "Verifying", then the invitation, once, in that order.
4. **Telebirr, screenshot:** same result. Note `queueWaitMs` and `endToEndMs` on `/ready`.
5. **CBE customer-first** (reference typed, then pay): verified when the SMS arrives, inside 120 s. Only once the 027 §5 CBE conditions are met.
6. **Two quick messages:** replies arrive in order.
7. **`/access` after the invitation:** the same link.
8. **Kmoney link payment:** the commission and the report mail appear once.
9. **Afterwards:** no `failed` or `ambiguous` outbox rows, `telegram_pause_until` in the past, no new `allocations` without a matching credit.
10. **Real speed:** from `/ready`, write down the real Mistral read time (p50 and p95). If p95 is over 6 s, plan 4+ slots for the campaign (§2.6).
11. **Before the campaign:** a rehearsal with 10–20 controlled accounts in 5 minutes, watching the 027 runbook §4 queries and `wrangler tail` for "Too many API requests".

## 7. Remaining limitations

- The 1,000-query finding (§2.3) is handled by configuration only. A catch-up of 50 measured 589 queries; heavier days (more report mails or re-matching) narrow that margin.
- Payment → invitation latency is virtual and serialized: indicative, not a promise.
- Telegram's real global and per-chat limits, D1 latency and Cloudflare CPU were not measured. Neither were Mistral's real read time, rate limit and billing behaviour.
- CBE automatic verification still depends on the 027 conditions (written permission, the VPS probe). Nothing here shows CBE works live.
- The per-payment report mail is a staging demonstration mode. Production is daily and lighter.
- 029A's delivery guarantees stand (029A report §8): at-least-once, `/access` for uncertain invitations.

## 8. Regression

`npm run verify` on this branch: **1,297 passed, 2 known skips, 0 failed** (same as 029A; the harness isn't in the default suite).
- Secrets, localization, lint, typecheck and the Worker dry run passed.
- `npm run load:campaign`: **16 passed**, about 95 s on this PC.

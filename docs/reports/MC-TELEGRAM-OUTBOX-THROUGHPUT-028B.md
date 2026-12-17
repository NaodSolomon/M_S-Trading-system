# MC-TELEGRAM-OUTBOX-THROUGHPUT-028B: Telegram outbox batch sizes, time budget and 429 pause

**Status:** implemented and verified locally with mock Telegram. Not deployed.

| Item | Value |
|---|---|
| Branch | `feature/mc-telegram-outbox-throughput-028b`, from 028 (`66b0a6f`) |
| Code commit | `fe84d68` |
| Verification | `npm run verify`: **1,282 passed, 2 known skips, 0 failed** (83 files; 028 baseline 1,273 + 9 new). Worker `wrangler deploy --dry-run` passed. |
| Deployment | Worker only. No migration (it reuses the existing `settings` table), no processor change, no APK. |
| Not changed | Payment verification, pricing, commissions, invitation creation, conversation text, Gmail reporting logic |

## 1. What was there

`processOutbox(env, limit = 25)` had 9 callers, all with the default 25:
- **8 request-triggered**, through `waitUntil`:
  - Telegram webhook (`telegram/webhook.ts:157`);
  - device events (`device/index.ts:278`);
  - merchant receipt result (`merchant/index.ts:277`);
  - SMS extraction (`merchant/sms-extraction.ts:121`);
  - receipt processor results (`receipts/index.ts:196, 258, 273`).
- **1 cron**, every minute (`jobs/scheduled.ts:49`).

Protections that already existed and are untouched:
- **Item leasing:** a conditional `UPDATE … WHERE status='pending' AND next_attempt_at <= now` hands each row to one run only, held for 5 minutes.
- **Processing order:** items go out oldest first.
- **023 race fixes:** an invitation waits while another message to the same chat is in flight.
- **No stale notices:** a "verifying" notice re-checks its claim at send time.
- **One link per customer:** `ensureInvite` creates the link once, and the announcement is claimed before sending and released only on failure.
- **Duplicates:** at most 5 attempts, and a support answer or report whose delivery is uncertain is never sent again automatically.

Gaps found:
1. A Telegram **429 was treated like any error.** The item spent one of its 5 attempts and waited 2, 4, 8… minutes, ignoring `retry_after`. The same run, and every other run, kept sending to Telegram.
2. **There was no time limit per run.** A request-triggered run lives inside `waitUntil`, which Cloudflare ends 30 s after the response.
3. **Live Telegram calls have no timeout.** That's unchanged: see §6.

## 2. What changed

| Setting (Worker var) | Default | Range | Staging target |
|---|---|---|---|
| `OUTBOX_REQUEST_BATCH` | 25 | 1–100. Anything that isn't a plain whole number falls back to 25 | **50** |
| `OUTBOX_SCHEDULED_BATCH` | 25 | 1–100. Same rule | **100** |

- **Time budget** (constants in `jobs/outbox.ts`):
  - a request-triggered run starts no new item after 15 s, keeping 5 s in reserve inside a 20 s budget;
  - a cron run starts no new item after 40 s, inside a 45 s budget;
  - items not started are left exactly as they were (pending, not leased), so the next run picks them up at once.
- **Telegram 429:**
  - the item waits until Telegram's `retry_after` (1 s if missing, at most 1 hour) and **doesn't spend an attempt**, because a 429 means nothing was delivered;
  - the pause is written to D1 (`settings.telegram_pause_until`), and every run checks it before each Telegram item, so concurrent request and cron runs all stop sending until it ends;
  - a later, shorter 429 never shortens a running pause;
  - Gmail report items (`influencer_report`) aren't Telegram calls and still go out.
- **Unchanged handling for other errors:** network errors stay at-least-once for customer messages and are never re-sent for support answers or reports. Definite errors still retry up to 5 times.

## 3. Cloudflare limits checked (developers.cloudflare.com, 2026-12-17)

| Limit | Value | Effect here |
|---|---|---|
| `waitUntil` after the response | 30 s | Request runs stop starting items at 15 s, so a slow last item still has about 15 s |
| D1 queries per invocation | **1,000 on Workers Paid, 50 on Free**. A `db.batch()` counts as one | Caps the batch size, see below |
| Cron CPU time (Paid) | 30 s. Waiting on Telegram or D1 doesn't count | Not the bottleneck: one item uses milliseconds of CPU |
| Cron wall time | up to 15 min | Not reached: 45 s budget |

**Measured D1 statements per item:**
- plain message: 3;
- real customer notices and invitations (the 100-customer payment test): **8 or fewer**. This is an upper bound, because statements inside a batch are counted one by one while Cloudflare counts a batch as one.

**What that means per run:**
- A request run of 50 items is about 400 queries, plus the request's own work.
- A cron run of 100 items is about 800, plus about 15 for the rest of an idle tick.
- 100 is the hard maximum the code accepts.

**Margin under load:** the cron's catch-up re-match of up to 50 claims runs in the same invocation. If it does a lot of work in the same tick as a full 100-item batch, the 1,000 total could be reached.
- If that happens, that one cron run fails and its leased item is retried after 5 minutes. An invitation is still announced once; a plain customer notice could repeat once.
- Watch the Worker logs for `Too many API requests by single worker invocation`, and if it appears set `OUTBOX_SCHEDULED_BATCH=50`.

**Plan:** on Workers **Free**, even the old 25 would exceed 50 queries. Confirm that staging is on Workers Paid; earlier reports mention both plans.

## 4. Tests (mock Telegram, local D1)

New file `tests/e2e/outbox-028b.test.ts` (9 tests), plus the extended 027 100-customer test in `tests/e2e/mistral-led-021.test.ts`:

| Required test | Result |
|---|---|
| 50 simultaneous customers | 50 chats × 3 messages, with a request run, a cron run and another request run at once: 150 delivered, each exactly once |
| 100 simultaneous customers (full payment journey) | 100 registrations, merchant SMS, claims, 100 allocations, 100 commissions and 100 invitations. A backlog of 202 outbox items was drained with one request run plus one cron run at once, then cron runs (4 runs, 37 ms). One allocation per credit, 100 unique invitation links, no "Verifying Your Payment" after any invitation. |
| 500 queued items | 7 runs (50/100/50/100/100/50/50), 500 delivered, each once, 22 ms in total. **Mock throughput only.** |
| Concurrent request and cron runs | as above, no duplicates |
| 429 with Retry-After 7 s | The run stops after 10 sends. The refused item keeps `attempts = 0` and waits exactly 7 s. Two runs during the pause send nothing. Afterwards all 100 are delivered once each. |
| 429 edge cases | A shorter 429 doesn't shorten a 30 s pause; no Retry-After means 1 s; 999,999 s is capped at 1 h. No attempts spent. |
| Slow Telegram (3 s per call) | A request run sends 6 and stops with `budget`; the 44 left are untouched; the next cron run sends 14 and stops |
| Interrupted delivery | A run that died after leasing: the item stays held for 5 minutes, then is sent once |
| Gmail during a Telegram pause | Report items still run; a non-429 error (403) keeps the old retry handling (attempt counted) |
| Cron entry point | `runScheduled` sends exactly 100 of 150 |
| No duplicate invitations or commissions | Covered by the 100-customer test, along with the existing 023 race tests, which pass unchanged |
| PDF, pricing, payments | Unchanged; all existing suites pass |

The timings are in-process mock numbers. They say nothing about Telegram's or Cloudflare's real latency.

**Telegram's own limits** (public Bot API guidance, not tested here): about 30 messages per second overall and about 1 per second per chat. Each run sends one item at a time, but several concurrent request runs can together go over 30/s during a burst. Telegram then answers 429, and the shared pause takes over.

## 5. Deployment (founder-operated)

This branch includes the 027 and 028 commits. If 027 isn't deployed on staging yet, its Worker changes ship with this deploy, and its processor deployment steps still apply.

```powershell
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$B    = "feature/mc-telegram-outbox-throughput-028b"
$CFG  = "wrangler.staging.round2.jsonc"
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG | Select-Object -First 3      # WRITE DOWN the current version id ($Prev)
git -C $Stg status --short                                              # nothing (apart from your own config edits)
git -C $Stg merge --ff-only $B
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations     # must print nothing
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-028b-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
```

In `wrangler.staging.round2.jsonc`, add these two lines inside `"vars"`, next to `"TELEGRAM_MODE"`:

```jsonc
"OUTBOX_REQUEST_BATCH": "50",
"OUTBOX_SCHEDULED_BATCH": "100",
```

Then:

```powershell
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-028b
npx wrangler deploy --config $CFG
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT status, count(*) n FROM outbox WHERE created_at > datetime('now','-1 day') GROUP BY status"
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT value FROM settings WHERE key = 'telegram_pause_until'"   # empty until Telegram first answers 429
```

## 6. Rollback

- **Settings only:** remove the two vars, or set both to `"25"`, and redeploy. The behaviour is then identical to before, apart from the time budget and the 429 pause, which are safer and not configurable.
- **Code:** `npx wrangler rollback $Prev --config $CFG`. There is no schema change.
  - A `telegram_pause_until` row left in `settings` is ignored by the older code.
  - Pending outbox rows stay in D1 and are sent by whichever version runs.

## 7. Founder acceptance checklist (staging)

| # | Check | Pass when |
|---|---|---|
| 1 | Deploy; `wrangler tail --config $CFG` for 5 minutes | No errors; cron ticks complete |
| 2 | One real registration and Telebirr payment on staging | "Verifying" notice, then the invitation, in that order; one invitation; one commission row |
| 3 | 5–10 test accounts register and pay within one minute (small amounts, controlled) | Every account gets exactly one invitation; nobody gets a "verifying" notice after their invitation |
| 4 | Outbox status query (§5) after the test | No `pending` older than 2 minutes; no `failed` / `ambiguous` |
| 5 | Logs during the test | No `Too many API requests by single worker invocation`; no `429` (or, if there is one, `telegram_pause_until` is set and messages arrive after the pause) |
| 6 | The next daily Gmail report | Sent as before |
| 7 | Rollback rehearsal (optional): set both vars to 25 and redeploy | Still works; restore 50/100 |

Don't load-test the live bot with fake accounts beyond a handful. The burst behaviour under real Telegram limits remains unmeasured.

## 8. Remaining issues

1. **Live Telegram calls have no timeout** (`telegram/client.ts`). This is unchanged because the client is shared with webhook replies.
   - A hung call is cut off by Cloudflare when `waitUntil` ends after 30 s.
   - The item then waits out its 5-minute lease and is retried. That is at-least-once: a customer notice could repeat; an invitation is announced once.
2. **Webhook replies sent directly**, not through the outbox, don't consult the 429 pause.
3. **Ordering across concurrent runs:** two runs can send consecutive non-invitation messages to one chat out of order. This existed before (only invitations wait for in-flight messages to the same chat). More concurrent runs come from request volume, not from the batch size.
4. **D1 headroom at 100:** see §3. 50/100 was verified against counted queries in tests, not on Cloudflare.
5. **Workers plan:** must be Workers Paid (see §3).

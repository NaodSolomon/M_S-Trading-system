# MC-TELEGRAM-DELIVERY-RELIABILITY-029A: Telegram timeouts, shared rate-limit pause, per-chat ordering, Retry-After

**Status:** implemented and verified locally with mock Telegram and a stubbed `fetch`. Not deployed.

| Item | Value |
|---|---|
| Branch | `feature/mc-telegram-delivery-reliability-029a`, from 028B (`09ad9b8`) |
| Code commits | `9dd5c2d`; `487add4` (security review fix, §2) |
| Verification | `npm run verify`: **1,297 passed, 2 known skips, 0 failed** (84 files; 028B baseline 1,282 + 15). Worker `wrangler deploy --dry-run` passed. |
| Changed | `telegram/client.ts`, `telegram/webhook.ts`, `telegram/customer.ts` (`sendReply` can resume), `jobs/outbox.ts`, `access/index.ts` (invitation announcement), `core.ts` (one optional var) |
| Tests | new `tests/e2e/telegram-delivery-029a.test.ts` (14 tests); `tests/e2e/outbox-028b.test.ts` updated, see §5 |
| Deployment | Worker only. **No migration**: it uses the existing `outbox.chat_id` / `sending_until` columns, the `outbox_chat` index and the `settings` table. |
| Not changed | Payment verification, pricing, commissions, enrollment, attribution, invitation security (join requests are still approved only for recorded links), Gmail reporting |

The work order's Task 1–4 order is kept below.

## 1. Task 1: Telegram HTTP timeouts

**Before:** live Telegram calls had no timeout. A hung request held its outbox item until Cloudflare ended the invocation, which was up to 30 s for a request-triggered run.

**Now** (`telegram/client.ts`):
- **Limit:** each live request is aborted after `TELEGRAM_TIMEOUT_MS` (default **8,000**, accepted 1,000–30,000; empty or malformed means 8,000). `sendDocument`, the admin CSV upload, gets 20 s.
- **Run deadline:** inside an outbox run, a request never outlives the run's own deadline (request run 20 s, cron 45 s). If less than 1 s is left, nothing is sent (`TelegramDeadlineError`): the item is released untouched, with no attempt spent, and the run stops with `stopped: 'budget'`.
- **Outcomes are now distinguished:**

| Outcome | Error | Outbox handling |
|---|---|---|
| Confirmed success (`ok: true`) | none | `sent` |
| Definite rejection (`ok: false`, e.g. 400/403/5xx JSON) | `TelegramApiError` | retried up to 5 attempts, as before |
| 429 | `TelegramApiError` code 429, `retryAfter` | waits the full Retry-After, no attempt spent (Task 4) |
| Connection failure | `TelegramUncertainError('network')` | see the next table |
| Timeout or abort | `TelegramUncertainError('timeout')` | see the next table |
| Unreadable answer (e.g. an HTML 502) | `TelegramUncertainError('unreadable')` | see the next table |

**Uncertain outcomes by message type:**

| Message type | Uncertain outcome |
|---|---|
| Invitation message (`issue_invite`, the `sendMessage` step) | **Not re-sent.** Marked `ambiguous`; admins get the existing outbox alert. The invitation stays announced, and the customer gets **the same link** with `/access` (tested: no new `createChatInviteLink`, no second entitlement or allocation). |
| Invitation link creation (`createChatInviteLink`) | Retried. No link was recorded, so nobody has one. A possible orphan link can't admit anyone, because join requests are approved only for links stored in `invites`. |
| Support answer, report | `ambiguous`, never re-sent (unchanged). |
| Ordinary customer notices, admin alerts | Retried (at-least-once, unchanged). A notice whose answer was lost may arrive twice. Notices re-check at send time whether they still apply. |
| Inline webhook reply | Not re-sent (it may have arrived). |

**Worker interruption** (tested both ways): the run leased the invitation row, claimed the announcement, then died before or after Telegram delivered it.
- After the 5-minute lease, the retry sees the announcement claimed and sends nothing. Delivered once, or zero times.
- In the zero case the customer recovers the same link with `/access`.
- **Exactly-once delivery is not claimed.** If Telegram accepted a message but the answer was lost, we can't know it arrived.

## 2. Task 2: one shared rate-limit pause for every Telegram call

**Before (028B):** only the outbox read and wrote the pause. Direct webhook replies, invitation creation, join-request answers, video and admin-menu calls ignored it.

**Now**, every call made through `telegram(env)` goes through one guard, mock and live alike:
- **While paused** (`settings.telegram_pause_until` in the future), the call is refused locally with a definite 429 and nothing is sent.
- **A real 429 with a usable `retry_after`** extends the pause in D1. It is never shortened, because the SQL keeps the larger value.
- **Polling:** each isolate reads the pause from D1 at most once a second, and knows a pause it recorded itself at once. The outbox reads it once per run; 028B read it once per item.

**Call sites:**

| Call site | During a pause or on a 429 |
|---|---|
| Inline webhook replies (`webhook.ts reply`) | The webhook still answers 200 at once. A refused **customer** reply is **kept in the outbox** (`kind 'reply'`, the parts not yet sent) and delivered once the pause ends, in chat order. **Admin command answers and the `/dashboard` login link are never stored** (they can hold one-time codes such as `/paircode`); the admin repeats the command after the pause. This was found by the automated security review and is tested. A stored customer reply can contain the customer's own invitation link, which is already stored in `invites` and only admits that account. |
| Callback answers (`answerCallbackQuery`) | Skipped (best effort, as before). They are **never queued**, because Telegram accepts them only briefly after the button press. |
| Outbox: customer notices, admin alerts, support answers, invitations, link revocations, CSV documents | Held until Retry-After without spending an attempt |
| Join-request approve/decline (`access/index.ts`) | The update fails, so the webhook answers 500 and Telegram redelivers it later (Telegram's own retry; approve and decline are idempotent). This is unchanged and listed in §7. |
| Introduction video | Treated as "video unavailable" (best effort, unchanged); the conversation continues |
| Admin menu sync (`setMyCommands`) | Its own 10-minute retry, unchanged |
| Gmail reports (`influencer_report`) | Not Telegram: **never paused** (tested) |

No paid broadcasts and no bypass: while paused, nothing goes to Telegram.

## 3. Task 3: durable per-customer message ordering

**Before:** two concurrent runs could take two consecutive messages for the same chat and send them out of order. Only invitations waited for messages already in flight.

**Now**, the outbox claim itself (one conditional `UPDATE`) takes a row only when both hold:
- no **earlier, due, pending** row of the same chat exists; earlier means `created_at`, then insertion `rowid`;
- **nothing of that chat is in flight**: another run's item, or an inline reply's hold (`sending_until`).

How this behaves:
- **Chats in parallel:** rows for other chats are unaffected. Tested: three concurrent runs over two customers send both customers' messages in parallel, each customer's three in order, never two at once to one chat.
- **Release 023 protections are kept.** An invitation still waits behind an in-flight "being verified", and a stale "being verified" is still dropped at send time. All 022/023 race tests pass unchanged.
- **No permanent block:**
  - Rows that ended (`sent`, `skipped`, `failed`, `ambiguous`) never block.
  - A crashed run's lease lapses after 5 minutes (tested).
  - A row **waiting for a retry** after a failure doesn't hold the chat.
- **The trade-off behind that last point:** a message that failed and waits for a retry can be overtaken by a later one. Strictly blocking was tried first, and a 023 test showed the harm: a failed "being verified" notice waiting 10 minutes for its retry held back the "verification timed out" message, leaving the customer with no buttons. When the retried notice finally goes, it re-checks whether it still applies and is dropped if not.
- **Same-chat order holds across a 429 pause:** all rows are held, then go in order.
- **No new structures:** atomic claiming, dedupe keys and leases are unchanged, and the existing `outbox_chat (chat_id, status, created_at)` index serves the check. There is no global serialization.

## 4. Task 4: correct Retry-After handling

| Retry-After | Effect |
|---|---|
| Valid positive number (7 s, 30 s, 3 h 5 s tested) | Honoured **in full**: no 1-hour cap. The item waits exactly that long; the shared pause is set to that time. |
| Missing, 0, negative, NaN, Infinity, a string, or so large that the end date can't be represented (e.g. 1e300 s) | That item waits **5 s**; **no shared pause** (its length is unknown) |
| A shorter 429 during a longer pause | Never shortens it (tested with a second invocation's shorter 429) |
| Attempts | 429 never spends one (tested for every value above) |

**No tight loops:**
- while paused, runs skip Telegram items without claiming them;
- the pause is read at most once a second per isolate;
- a refused item is rescheduled no sooner than Retry-After, or 5 s.

## 5. Tests

New, `tests/e2e/telegram-delivery-029a.test.ts` (14), mapped to the mandatory list:

| # | Required | Covered by |
|---|---|---|
| 1 | Response slower than the timeout | aborted at 1 s, `TelegramUncertainError('timeout')`; the run deadline cuts a 30 s timeout to about 1.2 s; under 1 s left, nothing sent |
| 2 | Accepted, response lost | invitation: `ambiguous`, sent once, admins alerted, same link via `/access`, no new link; inline reply: not re-sent |
| 3 | Interruption before / after delivery | both cases: at most one invitation message, one link, recoverable |
| 4 | Concurrent messages, same customer | in order, never two at once to one chat; a later message waits for an in-flight earlier one |
| 5 | Concurrent messages, different customers | sent in parallel (peak 2 or more in flight) |
| 6 | Invitation ordering during a slow verifying notice | existing 023 tests (`integrated-022.test.ts`), unchanged and passing |
| 7 | Obsolete verification notice | existing 023 tests, passing |
| 8 | 429 on a direct webhook reply | webhook 200; reply kept; a second webhook and two outbox runs during the pause send nothing; afterwards both replies are delivered once each |
| 9 | Shared pause across invocations | webhook, request run and cron run all held; 028B concurrent-run test |
| 10 | Retry-After 7 s, 30 s, over 1 hour | §4, tested |
| 11 | Invalid Retry-After | §4, 7 values tested |
| 12 | Gmail during a pause | 028B test, passing |
| 13 | 50 / 100 concurrent customers | 028B 50-customer concurrency test; 027 100-customer payment journey with 50/100 batches |
| 14 | 500 queued items | 028B test: 7 runs, each delivered once |
| 15 | No duplicate allocations or commissions | 100-customer test: 100 allocations, 100 commissions, one allocation per credit |
| 16 | No duplicate invitation creation | 100 unique links; the uncertain and crash tests: one `invites` row and no new link |
| 17 | No permanent blocked conversation | a retrying row doesn't block; a crashed lease lapses after 5 minutes |
| 18 | Cloudflare constraints | see below |

**Changed existing assertions** (028B tests only, with the founder's Task 4 policy as the reason):
- The 1-hour cap test is replaced by the full-Retry-After test and the invalid-value test.
- The "no Retry-After = 1 s shared pause" expectation is now "5 s for that item, no shared pause".
- The Gmail-during-pause test advances the clock 1 s after clearing the pause, because of the per-second pause cache.

No financial or security assertion was changed.

**D1 statements, measured in tests, with batch statements counted one by one (an upper bound):**
- Plain message: **2** per item (028B: 3; the per-item pause read is gone).
- Real customer notices and invitations: **7** per item (028B: 8).
- A 100-item cron run: about 700, plus about 16 for the rest of an idle tick.
- Both stay under Workers Paid's 1,000 per invocation. The 028B caution about a heavy re-match tick still applies.

Timings are in-process mock numbers, not Telegram or Cloudflare measurements.

## 6. Configuration and deployment (founder-operated)

| Variable | Value | Note |
|---|---|---|
| `OUTBOX_REQUEST_BATCH` | `50` | from 028B, unchanged |
| `OUTBOX_SCHEDULED_BATCH` | `100` | from 028B, unchanged |
| `TELEGRAM_TIMEOUT_MS` | leave unset (8,000) | optional; 1,000–30,000 |

This branch contains 027, 028 and 028B. Deploy the Worker exactly as in the 028B report §5 with `$B = "feature/mc-telegram-delivery-reliability-029a"`:
1. Write down `$Prev`.
2. Run `merge --ff-only`.
3. Check that no migration file changed.
4. Back up D1.
5. Add the two outbox vars if they aren't there yet.
6. Run the dry run, then deploy.

After deploying:

```powershell
npx wrangler tail --config $CFG                       # 5 minutes: no errors, cron ticks complete
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT kind, status, count(*) n FROM outbox WHERE created_at > datetime('now','-1 day') GROUP BY kind, status"
npx wrangler d1 execute DB --remote --config $CFG --command "SELECT value FROM settings WHERE key = 'telegram_pause_until'"
```

**Acceptance on staging** (a handful of controlled accounts, no load test of the live bot):
1. One registration and payment: "Verifying", then the invitation, in that order, once.
2. Two quick messages to the bot: the replies arrive in order.
3. `/access` after receiving the invitation shows the same link.
4. No `ambiguous` or `failed` outbox rows afterwards.
5. A `reply` row appears only if Telegram answered 429, and it ends as `sent`.

## 7. Rollback

- `npx wrangler rollback $Prev --config $CFG`. There is no schema change.
- Pending `reply` rows left in the outbox are unknown to older code. It retries them as "unknown outbox kind", marks them failed after 5 attempts (about 30 minutes) and alerts admins. Nothing is sent; the customer just repeats their message. Check before rolling back: `SELECT count(*) FROM outbox WHERE kind = 'reply' AND status = 'pending'`.
- A leftover `telegram_pause_until` row is harmless to the older code (028B reads the same key).
- Configuration-only rollback isn't possible for 029A's behaviour; only `TELEGRAM_TIMEOUT_MS` is tunable.

## 8. Remaining delivery guarantees and limitations

1. **At-least-once, not exactly-once.**
   - Ordinary notices and admin alerts may arrive twice after a lost answer.
   - Invitations, support answers and reports are never re-sent automatically after an unknown outcome. They may therefore be missing; recovery is `/access` for invitations and admins for the rest.
2. **An ambiguous invitation needs the customer or an admin.** An admin `/retry` won't re-announce it, because the announcement is already claimed. Tell the customer to use `/access` (or Check Status), which shows the same link.
3. **Join-request answers during a pause** fail the update. Telegram redelivers the webhook later (approve and decline are idempotent); the join is delayed, not lost.
4. **Pause propagation:** another isolate may make at most about 1 s of calls after a pause starts, because of the per-second cache. Telegram answers those with 429, which only extends the pause.
5. **Pause scope:** a per-chat 429 pauses the whole bot. This is deliberately conservative: Telegram doesn't tell us the scope.
6. **Ordering exception:** a message waiting for a retry after a failure may be overtaken by a later message to the same chat (§3).
7. **Not checked:** live Telegram timing and limits, Cloudflare's real D1 query count, and behaviour in a real Cloudflare isolate. Everything here is local, with mocks.

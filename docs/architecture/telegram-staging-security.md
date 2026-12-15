# Telegram access gate for non-production bots (MC-INTEGRATION-007D Phase A)

> **Superseded 2026-12-15 (D-81, founder decision).** The Worker-level tester allowlist was removed: every legitimate Telegram user reaches the bot, in staging too. What remains: webhook secret, actor validation (exactly one payload, a human sender, a positive safe-integer id), update dedupe, private-chat-only replies, callbacks only in the presser's own chat, identity-bound group admission, and every admin and dashboard check. The local polling bridge still filters by `TELEGRAM_TEST_USER_IDS`. The text below is the historical Phase A record.

## 1. Finding (WO-007D-01)

Verified against `75b7c32`:

| Layer | Before 007D |
|---|---|
| `scripts/telegram-bridge.mjs` (local polling) | Forwards only updates from `TELEGRAM_TEST_USER_IDS` (`isAllowed`); refuses to start without the list. |
| `apps/worker/src/telegram/webhook.ts` (`POST /telegram/webhook`) | Checks the webhook secret (constant time) and dedupes on `update_id`. **No user check.** |
| `apps/worker/src/core.ts` | No notion of test users. `liveTest` only adds the TEST BOT notice. |

**Impact.** The allowlist existed only in the bridge. A cloud staging Worker receives updates straight from Telegram through a webhook, with no bridge in between. So anyone who found `@mstrading1bot` could:

- create participants and record first-touch attribution (including an affiliate code);
- open bot flows and support tickets (if enabled) and request dashboard sign-in codes (if listed as staff);
- send receipt files, which create processor jobs when a processor token is set;
- receive the bot's replies, including payment wording.

Their name and Telegram id would also be stored in staging D1. Payment collection, automatic matching and invitations were off in the staging configuration, so nothing financial was reachable. The exposure was personal data, staging data quality and disclosure of a pre-release product.

Severity: **High for cloud staging** (it would have been open the moment the webhook was set), none for the local bridge.

## 2. Control (WO-007D-02/03)

`telegramGate(env)` in `core.ts`, enforced in the webhook route:

| Environment | List | Result |
|---|---|---|
| `ENVIRONMENT=production` (exact) | ignored (and `/health` says so) | everyone; production customer behaviour unchanged |
| `local` or `test`, `TELEGRAM_MODE=mock`, variable **unset** | — | everyone (automated suites and local demos; the mock transport reaches no real user) |
| anything else: `live`, `disabled`, an unknown mode, a misspelled or missing `ENVIRONMENT` | required | only listed users |

- **Missing, empty or malformed list: nobody gets through, admins included.** One bad entry voids the whole list rather than being dropped silently. Valid entries are positive integers that survive a round trip through a JavaScript number: no sign, no leading zero, no decimal or exponent, at most 2^53−1. Spaces around entries are allowed.
- The acting user comes from `message.from`, `callback_query.from` or `chat_join_request.from` (`actorOf`). An update is refused if it has no user, a bot user, a malformed id, or anything other than exactly one of those three payloads. A forwarded message's actor is the forwarder; the forwarded content is still refused later, as before.
- Admin rights (`ADMIN_TELEGRAM_IDS`) and dashboard roles do not bypass the gate. `/health` reports how many admins are outside the list.

### Enforcement boundary

The gate runs in `POST /telegram/webhook` **after** the secret check and JSON validation, and **before** the `update_id` dedupe and any other database access:

1. A refused update does no database read or write: no `telegram_updates` row, no participant, no audit row carrying the stranger's id, and no personal data stored.
2. Running before dedupe means a refused update is never marked processed. If the list is fixed later, the next update from that user is handled normally. Telegram does not redeliver refused updates, because the reply is HTTP 200.
3. Refused updates get `200 {"ok":true,"refused":true}` and **no bot reply**, so the bot does not reveal itself to strangers, and Telegram does not retry. An unauthorized join request is left pending rather than declined, because declining would be an outbound call made on a stranger's behalf.
4. The only log line is `telegram update refused: <reason>`, with no user id.

Checking inside `handleUpdate` instead would have been too late. By then the route has done the dedupe read, and some handlers write before they decide. The bridge keeps its own filter, so the two layers are independent. The Worker is the stricter one: it also refuses bot senders.

## 3. Configuration contract

| Name | Kind | Staging | Production |
|---|---|---|---|
| `TELEGRAM_TEST_USER_IDS` | **Worker secret** (local: `.dev.vars.live`) | required: admin and customer test ids | not used |
| `ADMIN_TELEGRAM_IDS` | secret | admin test id (must also be in the list) | admins |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | secrets | staging bot only; secret 32+ characters | production bot |
| `ENVIRONMENT` | var | `test` (TEST BOT notice on) | `production` |

A var and a secret with the same name conflict on deploy, so the list is never put in `vars`. The template is `apps/worker/wrangler.staging.example.jsonc`, and the filled copy (`wrangler.staging.jsonc`) is git-ignored.

## 4. Not covered

- **Outbound messages are not filtered.** Admin alerts and invitations are addressed to configured ids or to participants. In staging, participants can only be created by listed users, but an admin id left off the list would still receive alerts. `/health` warns about that case.
- **Dashboard web routes do not check the list.** A sign-in code is only issued through the gated bot command, or by the local `dashboard:login` script against local D1.
- **Group events (`my_chat_member` and others) are refused when gated**, because they carry no supported payload. The Worker never used them.

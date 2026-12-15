# MC-INTEGRATION-007D Phase A: Worker-level Telegram test-user gate

Independent delivery checkpoint (WO-007D-06). This commit is the first one on `work/mc-integration-007d`, with parent `75b7c32`, the clean deployment baseline.

- It contains nothing from `7d711ec` or the founder preview: no preview config, no demo reference or commands, no migration 0010, no real merchant details in test configs.
- It needs **no migration**: it works with D1 migrations 0001–0009 as applied to staging.
- It can be deployed without Phase B.

The commit hash is recorded in `docs/reports/MC-INTEGRATION-007D.md`; a commit cannot contain its own hash. Find it with `git log --grep '^feat(007d-a)'`.

## What changed

| File | Change |
|---|---|
| `apps/worker/src/core.ts` | `TELEGRAM_TEST_USER_IDS` env var. `isTelegramUserId`. `telegramGate()`, which fails closed. `/health` reports a missing or malformed list, admins left off the list, and a list set in production (where it is ignored) |
| `apps/worker/src/telegram/webhook.ts` | `actorOf()`. The gate runs after the secret check and before dedupe and any database access |
| `apps/worker/src/access/index.ts` | `JoinRequest.from.is_bot` typed |
| `apps/worker/wrangler.staging.example.jsonc` | New staging template: the owner-specified vars, no crons, no secrets or account ids |
| `.gitignore` | Ignores the filled `apps/worker/wrangler.staging.jsonc` |
| `tests/e2e/telegram-gate.test.ts` | 20 tests covering all 25 WO-007D-05 cases through `POST /telegram/webhook` |
| `tests/unit/production-config.test.ts` | 3 staging-template tests. The template is added to the no-real-account file list |
| `tests/integration/telegram-bridge.test.ts` | The in-process Worker gets the same list as the bridge, as `dev:live` does |
| `tests/e2e/device-reconciliation.test.ts` | SEC-05 cases with a misspelled `ENVIRONMENT` list the pairing admin (that bot is now gated). Assertions unchanged |
| Docs | `docs/architecture/telegram-staging-security.md` (assessment, boundary, contract), `docs/runbooks/cloudflare-staging-deployment.md` (owner guide), registers (MC-SEC-002, D-79, D-80, 7D-A1/A2), `telegram-local-testing.md` |

## Results

| Check | Result |
|---|---|
| `npm run verify` after the last Phase A change | **exit 0**: secrets OK (676 files), l10n OK, lint OK, typecheck OK, **395 passed / 2 skipped** (the two known opt-in tests) / 0 failed, Worker dry-run build OK. `docs/evidence/mc-integration-007d/phase-a/verify-full.txt` |
| First verify run | 3 failures in `device-reconciliation.test.ts`, SEC-05 cases with `ENVIRONMENT` set to `""`, `prod` or `staging`. Their admin `/paircode` was refused by the new gate, which is intended. Fixed by listing the admin in those tests |
| Staging dry run (`wrangler deploy --config wrangler.staging.example.jsonc --dry-run`) | **exit 0**. Binding `DB (ms-trading-enrollment-staging)`, `ENVIRONMENT "test"`, `TELEGRAM_MODE "live"`, all gates `"false"`, `EMAIL_MODE "mock"`. `docs/evidence/mc-integration-007d/phase-a/staging-dry-run.txt` |
| Live staging | **NOT RUN**. Deploying is the owner's step (runbook §8–14) |

## Secrets for staging

These are Worker secrets, never vars.

| Name | Required | Rule |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | yes | `@mstrading1bot` only |
| `TELEGRAM_WEBHOOK_SECRET` | yes | 32+ random characters, the same value in `setWebhook` |
| `TELEGRAM_TEST_USER_IDS` | yes | `<admin id>,<customer id>`, digits and commas only. One bad entry refuses everyone |
| `ADMIN_TELEGRAM_IDS` | yes | Admin id; it must also be in the list |
| `DASHBOARD_VIEWER_IDS`, `DASHBOARD_ROLES`, `RECEIPT_PROCESSOR_TOKEN` | optional | Staging values only |

## Limits

- Outbound messages are not filtered: an admin id missing from the list still receives alerts, and `/health` warns about it.
- Unauthorized users get no reply, by design.
- Rolling the Worker back to a pre-Phase-A version removes the gate: delete the webhook first (runbook §15).

# Masterclass enrollment automation

One campaign, one affiliate, CBE and Telebirr only. Status: **local synthetic MVP**. Nothing is deployed, no real payments, and no real Telegram chats. See [docs/reports/MC-OVERNIGHT-001.md](docs/reports/MC-OVERNIGHT-001.md).

Do not collect payments or deploy until the policy, provider, device, security and client approval gates pass ([decision register](docs/decisions/REGISTER.md), [Monday runbook](docs/runbooks/monday-acceptance.md)). No secrets or live financial evidence in this repository.

## Layout
- `apps/worker`: Cloudflare Worker (Hono, D1). Enrollment page/API, payment claims and reconciliation, signed device API, Telegram webhook (admin commands, join requests), affiliate reports, outbox.
- `apps/android-receiver`: Kotlin SMS receiver (`parser` is testable on the JVM; `app` needs the Android SDK).
- `packages/domain`: pricing, matching rules, report windows. `packages/contracts`: Zod wire schemas.
- `tests/`: unit, integration (schema) and end-to-end (synthetic, mock Telegram).

## Local commands (Node 22, npm 10+)
```
npm ci
npm run verify              # secrets check, lint, typecheck, tests, worker bundle (dry-run, never deploys)
npm run db:migrate:local && npm run db:seed:local
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # fake values, mock Telegram
(cd apps/worker && npx wrangler dev --local --ip 127.0.0.1 --port 8787 --test-scheduled)
npm run smoke:local         # in another terminal: end-to-end against real workerd + local D1
cd apps/android-receiver && ./gradlew :parser:test --configure-on-demand
```
Feature flags fail closed: `PAYMENT_FLOW_ENABLED`, `AUTO_MATCH_CBE_ENABLED`, `AUTO_MATCH_TELEBIRR_ENABLED` default to false, and `TELEGRAM_MODE` defaults to `disabled`.

Telegram: `npm run telegram:check` verifies the bot (read-only). Controlled live tests use a separate Worker (`npm run dev:live`, port 8788, own database) and the local polling bridge (`npm run telegram:bridge`); see the [Telegram local testing runbook](docs/runbooks/telegram-local-testing.md). Brand: M_S Trading ([assets/branding](assets/branding/brand-info.md)). Issues: [issue register](docs/registers/ISSUES.md); acceptance: [acceptance register](docs/registers/ACCEPTANCE.md).

Planning documents: [SETUP.md](SETUP.md), [questionnaire](docs/requirements/client-questionnaire.md), [work orders](docs/work-orders/PLAYBOOK.md).

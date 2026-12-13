# Production deployment architecture

Status: **prepared, not deployed** (MC-OVERNIGHT-002, WO-092). Nothing in this document has been run against a real
account. Each deployment step needs separate owner authorization and the release gates in `docs/registers/ACCEPTANCE.md`.

## Components

```
Customer (Telegram app)
      │  messages, receipt files
      ▼
Telegram Bot API ──webhook (HTTPS, secret header)──► Cloudflare Worker  ◄── dashboard (browser, signed-in viewers)
                                                    │  D1 database
                                                    │  cron: */5 min, 21:05 UTC (00:05 Addis)
           ┌──────────── lease / file / result ─────┤  (HTTPS, bearer token, lease token)
           │                                        │
Receipt processor VM (Docker)                       ├──► Resend HTTPS API (daily Influencer 1 email, when enabled)
  pulls jobs, reads OCR/PDF/QR in a child process   │
  no inbound port                                   ◄── Android receiver on the merchant phone
                                                         (signed device events, HTTPS)
```

| Part | Runs on | Cost basis (see `docs/research/production-hosting-cost-analysis.md`) |
|---|---|---|
| Worker + D1 | Cloudflare Workers (Paid plan recommended, $5/month) | Free plan possible only if CPU time per request stays under 10 ms |
| Receipt processor | One Linux VM with Docker: 2 GB recommended, 1 GB with tuning | about €10/month (2 GB) or €5.49 (1 GB) at Hetzner, or $12 / $6 at DigitalOcean |
| Email | Resend free plan | $0 at about 30 emails/month |
| Monitoring | UptimeRobot free + healthchecks.io free + Workers Logs | $0 |
| Android receiver | Client's Samsung M13 | none |

## Why these choices

- **Pull-based processor.** The VM opens no port to the internet; it calls the Worker. A compromised Worker URL
  cannot reach the processor, and the processor needs no TLS certificate of its own.
- **One reader child per processor, recycled.** Measured peaks (`docs/evidence/mc-overnight-002/processor-load.md`) set
  the container memory limit and the 25 MP pixel limit. A hostile file can only crash the child.
- **Everything risky off by default.** In the template (`apps/worker/wrangler.production.example.jsonc`):
  - payment collection, automatic matching and email delivery are off;
  - synthetic templates and events are refused because `ENVIRONMENT=production`.
  - A unit test (`tests/unit/production-config.test.ts`) keeps it that way.
- **Secrets only as Worker secrets or a VM env file** with mode 600, never in the repository.

## Secrets and where they live

| Secret | Worker (`wrangler secret put`) | Processor VM (`processor.env`) |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | yes | no |
| `TELEGRAM_WEBHOOK_SECRET` (32+ random characters) | yes | no |
| `RECEIPT_PROCESSOR_TOKEN` (32+) | yes | yes (same value) |
| `ADMIN_TELEGRAM_IDS`, `DASHBOARD_VIEWER_IDS` | yes | no |
| `INFLUENCER_1_EMAIL`, `RESEND_API_KEY` | yes, when email is approved | no |

The Android receiver holds no shared secret: it signs events with a key created in the phone's Android Keystore at
pairing.

## Release gates that keep features off

Payment flow, automatic matching and genuine provider templates stay off until all of these are recorded as approved:
- the payment-architecture decision under Telegram's rules;
- genuine matched CBE and telebirr evidence;
- payer-ownership verification;
- client Samsung M13 acceptance;
- live Telegram acceptance;
- privacy and retention approval.

Email delivery stays off until the provider, sender and recipient are approved and the first-delivery test passes.

## Not verified

- The container image was not built: Docker's engine was not running on the development laptop, and starting it was
  not justified with about 1–2 GB of RAM free. The dependency step was checked outside Docker (same `npm ci` command,
  20 packages, 138 MB, and the reader worked from that tree on Windows).
- No Cloudflare, VM or email account exists for this project, and nothing was deployed.

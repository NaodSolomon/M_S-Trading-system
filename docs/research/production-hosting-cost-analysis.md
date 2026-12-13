# Production hosting cost analysis (M_S Trading enrollment system)

Status: desk research, verified 2026-12-13. Processor sizing updated the same evening from measured load tests. No accounts were created, nothing was bought, no provider was contacted.
Every figure below comes from an official provider page fetched on 2026-12-13; the source is given next to it. Anything that could not be fetched or was not stated on the page is marked **UNVERIFIED**. Prices are as listed (USD or EUR). No currency conversion was done.

Source key (all fetched 2026-12-13):

| Key | URL |
|---|---|
| CF-LIM | https://developers.cloudflare.com/workers/platform/limits/ |
| CF-PRICE | https://developers.cloudflare.com/workers/platform/pricing/ |
| D1-LIM | https://developers.cloudflare.com/d1/platform/limits/ |
| D1-PRICE | https://developers.cloudflare.com/d1/platform/pricing/ |
| D1-TT | https://developers.cloudflare.com/d1/reference/time-travel/ |
| D1-EXP | https://developers.cloudflare.com/d1/best-practices/import-export-data/ |
| CF-LOGS | https://developers.cloudflare.com/workers/observability/logs/workers-logs/ |
| CF-OBS | https://blog.cloudflare.com/one-observability-platform (Cloudflare's own blog; the docs pricing page `/workers/observability/pricing/` returned 404) |
| CF-TAX | https://developers.cloudflare.com/billing/understand/sales-tax/ |
| CF-REG | https://www.cloudflare.com/products/registrar/ and https://www.cloudflare.com/application-services/products/registrar/buy-com-domains |
| HZ-REG | https://www.hetzner.com/cloud/regular-performance/ |
| HZ-CO | https://www.hetzner.com/cloud/cost-optimized/ |
| HZ-FRAUD | https://docs.hetzner.com/general/security-and-identify/fraud-prevention-faq/ |
| DO-PRICE | https://www.digitalocean.com/pricing/droplets |
| DO-BILL | https://docs.digitalocean.com/platform/billing/ |
| DO-TAX | https://docs.digitalocean.com/platform/billing/taxes/ |
| LS-PRICE | https://aws.amazon.com/lightsail/pricing/ |
| LS-FAQ | https://aws.amazon.com/lightsail/faq/ |
| OCI-FREE | https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm |
| OCI-SIGNUP | https://docs.oracle.com/en-us/iaas/Content/GSG/Tasks/signingup_topic-Sign_Up_for_Free_Oracle_Cloud_Promotion.htm |
| GCP-FREE | https://docs.cloud.google.com/free/docs/free-cloud-features |
| FLY | https://docs.fly.io/about/pricing |
| RENDER | https://render.com/pricing and https://render.com/docs/free |
| RAIL | https://railway.com/pricing |
| NPM-CANVAS | https://registry.npmjs.org/@napi-rs/canvas/latest (and https://github.com/Brooooooklyn/canvas) |
| RESEND-P | https://resend.com/pricing |
| RESEND-API | https://resend.com/docs/api-reference/emails/send-email |
| RESEND-DOM | https://resend.com/docs/dashboard/domains/introduction and https://resend.com/docs/add-a-domain.md |
| BREVO-API | https://developers.brevo.com/docs/send-a-transactional-email |
| MG-P / MG-API | https://www.mailgun.com/pricing/ and https://documentation.mailgun.com/docs/mailgun/user-manual/sending-messages/send-http |
| PM-P / PM-API | https://postmarkapp.com/pricing and https://postmarkapp.com/developer/user-guide/send-email-with-api |
| SES-P / SES-SBX | https://aws.amazon.com/ses/pricing/ and https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html |
| MS-P | https://www.mailersend.com/pricing |
| S2G-P | https://www.smtp2go.com/pricing/ |
| UR | https://uptimerobot.com/pricing/ |
| BS | https://betterstack.com/pricing |
| HC | https://healthchecks.io/pricing/ |

**Could not fetch:** Vultr (`vultr.com/pricing/` and `vultr.com/products/cloud-compute/` refused the connection twice). Brevo pricing page (`brevo.com/pricing/`) and Brevo transactional product page returned no pricing text (rendered in the browser only). Vultr and Brevo plan figures are therefore **UNVERIFIED**.

---

## 1. Cloudflare Workers Free vs Workers Paid

| Limit | Workers Free | Workers Paid | Source |
|---|---|---|---|
| Price | $0 | $5/month minimum per account | CF-PRICE |
| Requests | 100,000/day | 10 million/month included, then $0.30 per million | CF-LIM, CF-PRICE |
| CPU time per HTTP request | 10 ms | 30 s default, up to 5 min | CF-LIM |
| CPU time per cron invocation | 10 ms | 30 s default, up to 5 min (15 min for intervals of 1 hour or more) | CF-LIM |
| CPU included | n/a | 30 million CPU ms/month, then $0.02 per million CPU ms | CF-PRICE |
| Cron triggers | 5 per account | 1,000 per account | CF-LIM |
| Subrequests per invocation | 50 | 10,000 | CF-LIM |
| Memory per isolate | 128 MB | 128 MB | CF-LIM |
| D1 rows read | 5 million/day | 25 billion/month included, then $0.001 per million | D1-PRICE |
| D1 rows written | 100,000/day | 50 million/month included, then $1.00 per million | D1-PRICE |
| D1 storage | 5 GB total; 500 MB max per database | 5 GB included, then $0.75/GB-month; 10 GB max per database | D1-PRICE, D1-LIM |
| D1 databases | 10 | 100,000 included | D1-LIM |
| D1 queries per Worker invocation | 50 | 1,000 | D1-LIM |
| D1 Time Travel (point-in-time restore) | 7 days | 30 days | D1-TT, D1-LIM |
| Workers Logs (from 2026-12-01) | 0.5 GB ingested/day, 7-day retention, no overage | 50 GB ingested + 10 GB-month stored per cycle, then $0.25/GB ingested, $0.10/GB-month | CF-OBS, CF-LOGS |
| Taxes | Cloudflare's sales-tax page lists US, Russia, Singapore, Taiwan, Japan, Canada, Malaysia, South Africa, India, Kenya. Ethiopia is not listed. | | CF-TAX |

What happens at a free limit: D1 returns errors once a daily limit is hit; daily limits reset at 00:00 UTC (D1-PRICE). A Worker over its CPU limit fails that invocation.

**Backups.** Time Travel is always on and costs nothing extra (D1-TT). Off-platform copies: `npx wrangler d1 export <db> --remote --output=./database.sql` (D1-EXP). An export **blocks other requests to the database while it runs**, and is not supported for databases with virtual tables (D1-EXP). Run it at a quiet hour.

### Does this project fit the free plan?

Mostly yes, with three real risks:

| Item | Usage | Free limit | Verdict |
|---|---|---|---|
| Cron triggers | 2 (`*/5 * * * *`, `5 21 * * *` in `apps/worker/wrangler.jsonc`) | 5 per **account** | Fits, unless the same Cloudflare account runs other Workers with crons. |
| Processor polling | Polls every 2 s = up to 43,200 requests/day (calculated: 86,400 / 2) | 100,000/day | Fits, but polling alone uses ~43% of the daily quota before any Telegram traffic. |
| Cron runs | 288 + 1 per day (calculated) | in the 100,000 | Fits. |
| D1 rows read | Each lease poll reads rows. 43,200 polls x rows scanned per poll | 5 million/day | Fits only if the lease query is indexed. A poll that reads about 116 rows or more would pass 5 M/day (calculated: 5,000,000 / 43,200). Check with `EXPLAIN QUERY PLAN`. |
| CPU per invocation | Telegram webhook handling, HTML page rendering, daily HTML report | **10 ms** | **Main risk.** 10 ms CPU is small for HTML rendering and report building. Measure with Workers Logs (CPU time is logged per invocation) before relying on Free. |
| Time Travel | 7 days on Free | | Acceptable only with a regular `wrangler d1 export` copy kept elsewhere. |

Recommendation: start on Free if measured CPU stays well under 10 ms; move to Workers Paid ($5) for production. Paid removes the CPU and daily-quota risks and gives 30-day Time Travel. 43,200 polls/day is ~1.3 M requests/month (calculated), well inside Paid's 10 M.

---

## 2. Always-on receipt processor hosting

### Sizing

**Updated after the MC-OVERNIGHT-002 load test** (`docs/evidence/mc-overnight-002/processor-load.md`). The figure
first used here, a peak of about 280 MB, came from small receipts only.

Measured on synthetic receipts:
- About 0.8 s per normal receipt; one receipt is read at a time, using about one core.
- Processor parent process: about 70 MB.
- Reader child: 220–390 MB for one file in a fresh child; up to about 540 MB transiently in a long-lived child, which
  is now replaced past 450 MB.
- The pixel limit is now 25 MP; a 40 MP image had reached 645 MB.
- Outbound HTTPS only.

Sizing:
- **2 GB: recommended.** It runs with the default limits and leaves headroom for the OS and Docker.
- **1 GB: workable but tight.** Use `RECEIPT_RECYCLE_MB=350`, a 768 MB container memory limit and 1 GB swap. Not measured on a real 1 GB Linux host.
- **512 MB: not suitable.**
- **Architecture.** The image is linux/amd64. arm64 looks possible: `@napi-rs/canvas` 1.2.1 (the pinned version) publishes `linux-arm64-gnu` and `linux-arm64-musl` prebuilds (NPM-CANVAS); the README requires a Cortex-A57-or-newer CPU and glibc >= 2.18. tesseract.js and pdf.js are JavaScript/WASM and should be architecture-neutral, but this was **not tested**. Before choosing an Ampere/ARM host, build `linux/arm64` and run `services/receipt-processor/bench.mjs` on it.

### Options compared

| Provider / plan | vCPU | RAM | Disk | Transfer | Monthly price | Free or paid | Source |
|---|---|---|---|---|---|---|---|
| **Hetzner CPX02** (AMD, x86) | 1 | 1 GB | 20 GB NVMe | 20 TB (EU) | €5.49 HEL1 / €6.49 FSN1, NBG1, excl. VAT, IPv4 included ("Price incl. IPv4") | Paid, not promotional | HZ-REG |
| Hetzner CPX12 (AMD, x86) | 1 | 2 GB | 40 GB | 20 TB (EU) | €9.99 HEL1 / €11.99 FSN1, NBG1, excl. VAT | Paid | HZ-REG |
| Hetzner CX23 / CAX11 (ARM) | 2 | 4 GB | 40 GB | 20 TB | €5.99 / €6.49 excl. VAT, **listed "currently not available"** | Paid | HZ-CO |
| **DigitalOcean Basic 1 GiB** | 1 | 1 GiB | 25 GiB SSD | 1,000 GiB | $6.00 ($0.00893/h) | Paid, not labelled promotional | DO-PRICE |
| DigitalOcean Basic 512 MiB | 1 | 512 MiB | 10 GiB | 500 GiB | $4.00 | Paid (too tight, see sizing) | DO-PRICE |
| DigitalOcean Basic 2 GiB | 1 | 2 GiB | 50 GiB | 2,000 GiB | $12.00 | Paid | DO-PRICE |
| **AWS Lightsail 1 GB** (Linux, public IPv4) | 2 | 1 GB | 40 GB SSD | 2 TB (in + out count) | $7 ($5 IPv6-only) | Paid; "get started for free" via AWS Free Tier, terms **UNVERIFIED** | LS-PRICE, LS-FAQ |
| AWS Lightsail 2 GB | 2 | 2 GB | 60 GB | 3 TB | $12 ($10 IPv6-only) | Paid | LS-PRICE |
| **Oracle Cloud Always Free, Ampere A1** (ARM) | up to 2 OCPU total | up to 12 GB total | 200 GB block total | 10 TB/month out | $0 | **Always free** | OCI-FREE |
| Oracle Always Free, VM.Standard.E2.1.Micro (x86) | 1/8 OCPU (burst) | 1 GB | from the 200 GB pool | 10 TB/month, 50 Mbps | $0 | **Always free** | OCI-FREE |
| Google Cloud e2-micro free tier | not on page | not on page | 30 GB-month standard disk | 1 GB/month out (North America) | $0 in us-west1, us-central1, us-east1 | **Always free** (separate $300 / 90-day trial) | GCP-FREE |
| Fly.io shared-cpu-1x 1 GB | shared 1 | 1 GB | rootfs | out $0.02/GB NA/EU, $0.12/GB Africa | $6.70 per 30 days | Paid (Free plan: $1 starting credit) | FLY |
| Render "less than 1 CPU" | <1 | 512 MB | n/a | n/a | $7 | Paid; background workers **not** free-eligible | RENDER |
| Render 1 CPU | 1 | 2 GB | n/a | n/a | $25 | Paid | RENDER |
| Railway Hobby | usage-based | usage-based | volumes ~$0.15/GB-month | $0.05/GB | $5 plan fee, includes $5 usage; CPU ~$20/vCPU-month, RAM ~$10/GB-month | Paid | RAIL |
| Vultr Cloud Compute | **UNVERIFIED** | | | | **UNVERIFIED** (page refused connection) | | n/a |

Hetzner availability note: the fetched pages showed "This product is currently unavailable" on create buttons for all cloud plans. That may be a rendering artifact or real stock limits. **Check in the Hetzner Console before planning on it.**

### Payment, signup and Ethiopia notes

| Provider | Payment | Signup / verification | Ethiopia-specific | Source |
|---|---|---|---|---|
| Hetzner | Card prepayment or ID check (see right); payment methods vary by product | May require "a valid government-issued ID (e.g., ID card or passport)" or "an advance payment with your own credit card" before processing an order. Failed verification is not explained, and incomplete registrations are deleted. | No country restriction found on the pages read. **UNVERIFIED** | HZ-FRAUD |
| DigitalOcean | Credit/debit card, PayPal (prepayment required), Google Pay, Apple Pay, crypto, bank | Accounts with OFAC-sanctioned addresses are prohibited | Ethiopia is not in DO's tax table (no tax rate listed). Not named in the sanctions text found. | DO-BILL, DO-TAX |
| AWS Lightsail | "AWS accepts most major credit cards" | Standard AWS account | **UNVERIFIED** | LS-FAQ |
| Oracle Always Free | Credit card, or debit card with a major brand logo that needs no PIN; small temporary verification hold | Home region is permanent and Always Free compute must be in it. "Out of host capacity" errors happen for free shapes. "For some countries, you might not be able to request a free promotion from the Oracle Cloud website." | Whether Ethiopia is one of those countries: **UNVERIFIED** | OCI-SIGNUP, OCI-FREE |
| Google Cloud | Billing account required even for Free Tier; trial needs card or other payment method; "depending on your country, you might also need to verify your bank account" | | **UNVERIFIED** | GCP-FREE |
| Fly.io | "All organizations ... require a credit card on file" | | **UNVERIFIED** | FLY |
| Render | Major credit/debit cards; $1 security-check charge | | **UNVERIFIED** | RENDER |
| Railway | Trial and Free plan need no card; card needed for Hobby | | **UNVERIFIED** | RAIL |

Practical note (not from a provider page): every paid option needs an internationally usable card or PayPal. Confirm the owner has one before choosing a provider.

### Operational limits and effort

| Option | Limits that matter here | Maintenance |
|---|---|---|
| Hetzner / DigitalOcean / Lightsail VPS | None beyond the plan. Monthly price is a cap; billed hourly (Hetzner, DO). | You patch the OS, install Docker, set `restart: unless-stopped`. ~1 h setup, small monthly upkeep. |
| Oracle Always Free | **Idle reclaim:** an instance is idle if, over 7 days, 95th-percentile CPU < 20%, network < 20% and (A1 only) memory < 20% (OCI-FREE). This processor idles near 0% CPU, so it is likely to be classed idle and reclaimed. E2.1.Micro has only 1/8 OCPU, so OCR will be far slower than 1 s. A1 is ARM, see arch note. | VPS upkeep plus reclaim and capacity risk. |
| Google e2-micro | US regions only. 1 GB/month egress: polling every 2 s is likely to exceed this (rough estimate, not measured), so expect small egress charges. | VPS upkeep. |
| Fly.io | Per-second billing; card on file | Low (deploy the container). |
| Render | No free background workers; free web services sleep after 15 min without inbound traffic (RENDER) | Low. 512 MB plan is tight. |
| Railway | Free plan: 0.5 GB per service and services sleep when idle. Not suitable. Hobby is usage-based. | Low. |

---

## 3. Transactional email (one daily report, ~30-40 emails/month)

| Provider | Free allowance | Paid entry | API style | Domain / sender verification | Card for free plan | Message id returned | Source |
|---|---|---|---|---|---|---|---|
| **Resend** | 3,000/month, 100/day, 3 domains, 30-day data retention | Pro $20/month (50,000) | JSON `POST`, `Authorization: Bearer` | Must add and verify at least one domain (SPF + DKIM records generated in the dashboard; return path defaults to `send.<domain>`). Subdomain recommended. DMARC recommended after verification. | Not stated (**UNVERIFIED**) | `id` | RESEND-P, RESEND-API, RESEND-DOM |
| Brevo | 300/day per Brevo marketing pages (pricing page did not render: **UNVERIFIED**) | $9/month for 5,000 per search snippets (**UNVERIFIED**) | JSON `POST https://api.brevo.com/v3/smtp/email`, header `api-key` | Sender must be registered and verified | **UNVERIFIED** | `messageId` (HTTP 201) | BREVO-API |
| Mailgun | 3,000/month, 100/day | Basic $15/month (10,000) | `POST https://api.mailgun.net/v3/<domain>/messages`, HTTP Basic `api:<key>`, multipart form, not JSON | Domain required in URL | Not stated | Response not documented on the page read | MG-P, MG-API |
| Postmark | 100/month, does not expire | Basic $15/month (10,000) | JSON `POST https://api.postmarkapp.com/email`, header `X-Postmark-Server-Token` | Confirmed sender signature required (else HTTP 422) | "No Credit Card Required" | `MessageID` | PM-P, PM-API |
| Amazon SES | Up to $200 AWS credits for new customers; free plan 6 months | $0.10 per 1,000 (a la carte) | AWS API with request signing (signing scheme not re-checked in this pass) | New accounts are in the sandbox: verified recipients only, 200/24 h, 1/s; production access reviewed within ~96 h; From identities must be verified | AWS account | not checked | SES-P, SES-SBX |
| MailerSend | 500/month, 100 API requests/day, 1 domain | Hobby $7/month (5,000) | not checked | 1 sending domain | **Card required** | not checked | MS-P |
| SMTP2GO | 1,000/month | Starter $10/month (10,000) | not checked | Signup refuses public addresses (Gmail, Yahoo) | No card required | not checked | S2G-P |

None of the email pages read mention Ethiopia or a country restriction. None state whether prices include tax, except MailerSend ("taxes may apply").

### Recommendation: Resend

It has the simplest fetch integration (JSON plus a bearer key), a free plan far above 40 emails/month, returns an `id`, and supports an `Idempotency-Key` header so a retried daily cron does not send twice. Postmark is the fallback: also JSON, also free at this volume (100/month), but it uses a custom header. All details below are from RESEND-API.

```
POST https://api.resend.com/emails
Authorization: Bearer re_xxxxxxxxx
Content-Type: application/json
Idempotency-Key: daily-report-2026-12-13      (optional; unique per request, kept 24 h, up to 256 chars)

{
  "from": "M_S Trading <reports@updates.example.com>",
  "to": ["owner@example.com"],
  "subject": "Daily enrollment report",
  "html": "<p>...</p>"
}

200 response: { "id": "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" }
```

`from`, `to` (string or array, max 50) and `subject` are required. `text` is generated from `html` if omitted. The `from` domain must be verified first (RESEND-DOM), which needs a domain you control (see the domain cost in section 5).

---

## 4. Monitoring at zero or low cost

| Tool | Free allowance | Use here | Source |
|---|---|---|---|
| Cloudflare Workers Logs | Free: 0.5 GB ingested/day, 7-day retention (pricing in effect from 2026-12-01) | Errors, CPU time per invocation, cron results | CF-OBS, CF-LOGS |
| UptimeRobot Free | 50 monitors, 5-min interval, HTTP/keyword/API checks, commercial use allowed, 5 integrations. Heartbeat on Free not confirmed. Paid Solo $10/month monthly ($9 annually). | Poll the Worker's `/health` URL | UR |
| Better Stack Free | 10 monitors and heartbeats combined, 1 status page, Slack and email alerts | `/health` check plus processor heartbeat in one tool | BS |
| healthchecks.io Hobbyist | 20 checks, 100 log entries per check, free. Supporter $5/month (same limits). | Processor pings a check URL every few minutes; alert if the pings stop | HC |

Suggested free setup: UptimeRobot (or Better Stack) on `/health`, a healthchecks.io heartbeat from the processor loop, and Workers Logs for errors.

---

## 5. Scenarios (monthly recurring)

Prices as listed. Hetzner prices exclude VAT (HZ-REG). The Cloudflare, DigitalOcean, Lightsail, Resend and monitoring pages do not say whether tax is included; DigitalOcean and Cloudflare say tax is applied per country, and neither lists Ethiopia (DO-TAX, CF-TAX).

### Scenario 1: lowest recurring cost

| Item | Choice | Monthly | Source |
|---|---|---|---|
| Worker + D1 | Workers Free | $0 | CF-PRICE |
| Processor | Oracle Always Free (A1 ARM, 1 OCPU / 6 GB, or E2.1.Micro) | $0 | OCI-FREE |
| Email | Resend Free | $0 | RESEND-P |
| Monitoring | UptimeRobot Free + healthchecks.io Hobbyist + Workers Logs | $0 | UR, HC, CF-OBS |
| **Total** | | **$0/month** + domain | |

Caveats: Oracle idle reclaim is likely for this workload, needs a card, home region capacity can run out, A1 is ARM (untested), and Ethiopia eligibility is unknown. Workers Free carries the 10 ms CPU risk and 7-day Time Travel. Treat as a pilot, not production.

### Scenario 2: recommended reliable production

| Item | Choice | Monthly | Source |
|---|---|---|---|
| Worker + D1 | Workers Paid | $5 | CF-PRICE |
| Processor | Hetzner CPX12, 1 vCPU AMD / 2 GB / 40 GB, HEL1 (x86, runs the existing amd64 image) | €9.99 excl. VAT (€11.99 in FSN1/NBG1) | HZ-REG |
| Processor alternative | DigitalOcean Basic 2 GiB (if Hetzner verification or stock fails; accepts PayPal with prepayment) | $12.00 | DO-PRICE, DO-BILL |
| Budget variant | Hetzner CPX02 1 GB (€5.49) or DigitalOcean 1 GiB ($6), with the 1 GB settings above | | HZ-REG, DO-PRICE |
| Email | Resend Free | $0 | RESEND-P |
| Monitoring | UptimeRobot Free + healthchecks.io Hobbyist + Workers Logs | $0 | UR, HC, CF-OBS |
| Backups | D1 Time Travel 30 days (included) + weekly `wrangler d1 export` to the VPS disk | $0 | D1-TT, D1-EXP |
| **Total** | | **$5 + €9.99 excl. VAT** (or **$17.00** with DigitalOcean); budget variant $5 + €5.49 (or $11.00); plus domain | |

### Scenario 3: higher reliability

| Item | Choice | Monthly | Source |
|---|---|---|---|
| Worker + D1 | Workers Paid | $5 | CF-PRICE |
| Processor primary | DigitalOcean Basic 2 GiB | $12.00 | DO-PRICE |
| Processor standby | Hetzner CPX02 HEL1, second provider, running at the same time. Two pollers are safe: a lease is a conditional update that only one poller can win, and each lease has its own token (SEC-06a, tested in MC-OVERNIGHT-002). Use the 1 GB settings on the standby. | €5.49 excl. VAT | HZ-REG |
| Email | Resend Free (Postmark Free as a documented fallback adapter) | $0 | RESEND-P, PM-P |
| Monitoring | UptimeRobot Solo (monthly billing) + healthchecks.io Hobbyist | $10 | UR, HC |
| **Total** | | **$27 + €5.49 excl. VAT** + domain | |

Note: two pollers double the poll traffic (~2.6 M requests/month, calculated). That is still inside Workers Paid's 10 M.

### One-off / yearly: domain for the email sender

| Item | Cost | Source |
|---|---|---|
| .com via Cloudflare Registrar | At cost, no markup: "Cloudflare passes the registry's exact price to you". **No USD figure is shown on the official pages fetched: UNVERIFIED.** Check the live price in the dashboard domain search. Renews yearly at the registry price. | CF-REG |

Skip this if M_S Trading already owns a domain: Resend only needs DNS records on a domain (or subdomain) you control.

---

## 6. What to verify before buying

1. **Worker CPU time.** Deploy to Free and read the CPU time per invocation in Workers Logs for the webhook, page render and daily report. Stay on Free only if it stays well under 10 ms.
2. **Lease query cost.** Checked locally on 2026-12-13: `EXPLAIN QUERY PLAN` shows the lease query searching `receipt_jobs_status (status=?)`, so a poll reads only queued/processing rows, not finished ones. Confirm the rows-read figure in the D1 dashboard after deployment.
3. **Hetzner.** Confirm CPX02 can actually be ordered in HEL1 (the pages said "currently unavailable"), the VAT shown for the owner's billing country, and whether the owner can pass ID or card-prepayment verification.
4. **Payment method.** Confirm the owner has a card or PayPal that works for foreign USD/EUR charges (Hetzner, DigitalOcean, Cloudflare Paid, Oracle signup all need one).
5. **Oracle (only for Scenario 1).** Whether sign-up works from Ethiopia, free-shape capacity in the chosen home region (permanent choice), and idle-reclaim risk.
6. **ARM.** If you pick any ARM host, build `linux/arm64` and run `bench.mjs` there first.
7. **Resend.** Whether the free plan asks for a card, and that the domain's SPF/DKIM records verify (CNAME records must not be proxied in Cloudflare DNS).
8. **Domain price.** The live .com price in Cloudflare Registrar.
9. **Vultr and Brevo.** Not verified (pages could not be fetched). Recheck in a browser if they are of interest.
10. **Taxes.** None of the USD pages state whether prices include tax. Check the checkout total for an Ethiopian billing address.

# Production hosting cost analysis (M_S Trading enrollment system)

Status: desk research, verified 2026-12-13. Processor sizing updated the same evening from measured load tests. No accounts were created, nothing was bought, no provider was contacted.
**Update 2026-12-14:** the owner has selected Cloudflare Workers Paid + D1, OVHcloud VPS-1 and Resend Free. The prices and the budget check for that choice are in **§7** (verified 2026-12-14). Sections 1–6 are the earlier comparison and are kept for reference.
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

---

## 7. Selected architecture: budget check (verified 2026-12-14)

Owner's choice: Cloudflare **Workers Paid** + **D1**, **OVHcloud VPS-1** (Ubuntu, x86-64) for the receipt processor,
**Resend Free** for email. It is dedicated to this project. Budget: **15 USD/month**, and **45 USD** for the first
three months. Nothing was bought and no account was created. Runbooks: `docs/runbooks/production-deployment.md` and
`docs/runbooks/ovhcloud-vps-deployment.md`.

Sources, all fetched 2026-12-14:

| Key | URL |
|---|---|
| OVH-CAT | https://ca.api.ovh.com/v1/order/catalog/public/vps?ovhSubsidiary=WE (OVHcloud's public order catalogue, World site, USD; read by script) |
| OVH-VPS | https://www.ovhcloud.com/en/vps/ and https://www.ovhcloud.com/en/vps/cheap-vps/ |
| OVH-IE | https://www.ovhcloud.com/en-ie/vps/ and the same catalogue with `ovhSubsidiary=IE` |
| OVH-BLOG | https://blog.ovhcloud.com/vps-2027/ (17 June 2026, VPS 2027 range launch) |
| OVH-RES | https://www.ovhcloud.com/residential-countries/residential-countries.json |
| OVH-PAY | https://www.ovhcloud.com/en/terms-and-conditions/payment/ |
| OVH-PM | https://docs.ovhcloud.com/en/guides/account-and-service-management/managing-billing-payments-and-services/manage-payment-methods |
| OVH-ORD | https://docs.ovhcloud.com/en/guides/account-and-service-management/managing-billing-payments-and-services/ovh-orders |
| OVH-VAL | https://support.us.ovhcloud.com/hc/en-us/articles/29332308749587-OVHcloud-order-validation-FAQ (OVHcloud **US**: a different company, given for reference only) |
| OVH-START | https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/starting-with-a-vps |
| CF-PRICE, CF-LIM, D1-PRICE, D1-TT, D1-EXP, CF-TAX | As in the source key at the top, fetched again 2026-12-14 |
| CF-SPEND | https://developers.cloudflare.com/billing/manage/spend-management/ and https://developers.cloudflare.com/billing/manage/budget-alerts/ |
| CF-PAY | https://developers.cloudflare.com/billing/understand/billing-policy/ (the older `/billing/pay-invoices-overdue-balances/payment-methods/` URL returned 404) |
| D1-LOC | https://developers.cloudflare.com/d1/configuration/data-location/ |
| RESEND-P | https://resend.com/pricing |
| RESEND-KEY | https://resend.com/docs/api-reference/api-keys/create-api-key and https://resend.com/docs/dashboard/api-keys/introduction |
| RESEND-403 | https://resend.com/docs/knowledge-base/403-error-resend-dev-domain |
| DOM-COM | https://www.openprovider.com/blog/com-price-increase-domain-resellers (secondary source for Verisign's .com fee). Cloudflare's own pages state no USD figure, and Verisign's investor PDF returned 403. |
| DOCKER | https://docs.docker.com/engine/install/ubuntu/ |

**Could not fetch:** the OVHcloud VPS configurator page (it showed "An error occured, please retry later"; the public
catalogue API gave the same data). Cloudflare Registrar's live .com price (the dashboard needs a login).

### OVHcloud VPS-1 (VPS 2027 range, plan code `vps-2027-model1`)

| Item | Value | Source |
|---|---|---|
| vCPU / RAM / disk | 2 vCores / 4 GB / 40 GB NVMe | OVH-VPS |
| Network | 500 Mbit/s public bandwidth, unlimited traffic ("Excluding our datacentres in Asia-Pacific"), anti-DDoS | OVH-VPS |
| IP | 1 IPv4, IPv6 /128 included | OVH-CAT (plan features), OVH-BLOG |
| Price, no commitment (monthly) | **$5.35/month** | OVH-CAT |
| 6 months, paid upfront | $5.08/month ($30.48 at once) | OVH-CAT |
| 12 months, paid upfront | $4.54/month ($54.48 at once). This is the "From $4.54/month" shown on the website: the advertised price **requires** a 12-month upfront commitment. | OVH-CAT, OVH-VPS |
| Same plan on the Ireland site | €4.49/month no commitment, €3.81 on 12 months, ex. VAT (23% VAT in that catalogue) | OVH-IE |
| Installation fee | $0 | OVH-CAT; "Installation fees: Free" on OVH-VPS |
| Taxes, World site | Catalogue `taxRate: 0`, USD. Not stated on the web page. | OVH-CAT |
| Automated backup | The catalogue lists the backup family as **mandatory**. Standard: $0.50/month. Premium (7-day restore, external storage): $1.40/month. The website says a daily backup is "included in every plan". **Assume $0.50 until the checkout shows otherwise.** | OVH-CAT, OVH-VPS |
| Snapshot | Optional, $0.40/month (not needed) | OVH-CAT |
| Local Zone variant | VPS-1 LZ $6.54/month (avoid) | OVH-CAT |
| Datacentres (World site) | BHS, DE, EU-SOUTH-MIL, EU-WEST-RBX, GRA, SBG, SGP, SYD, UK, WAW, YNM | OVH-CAT |
| Operating systems | Includes Ubuntu 22.04, 24.04 and 26.04, Debian 12/13 | OVH-CAT |
| Payment (World site) | Visa, Mastercard, Maestro, PayPal, prepaid OVHcloud account. Adding a card takes a small check amount. | OVH-PAY, OVH-PM |
| Order checks | Orders are checked by hand on working days. They can stop at "Awaiting documents" until supporting documents are sent (OVH-ORD). OVHcloud US asks for a photo ID, a card photo and a selfie, within about 48 h (OVH-VAL). Whether the World site asks the same is **unverified**. | OVH-ORD, OVH-VAL |
| Ethiopia | **Listed** as a residential country. Billing options: `WE` (World, English, USD), `WS` (World, Spanish, USD), `FR`, `IE` (EUR), `US`. | OVH-RES |
| First login | User `ubuntu`, temporary password through a secure link in the delivery email, root disabled | OVH-START |

**Does the RAM fit the processor?** Yes, with room to spare. Measured (`docs/evidence/mc-overnight-002/processor-load.md`):
the parent uses about 70 MB, and the reader child peaks at 260–390 MB, briefly up to about 535 MB. The worst case is
about 0.6 GB against 4 GB. Run `deploy/receipt-processor/compose.yaml` **unchanged** (`mem_limit: 1g`, `cpus: 1.0`,
image default `RECEIPT_RECYCLE_MB=450`). The 1 GB settings (768m limit, `RECEIPT_RECYCLE_MB=350`, swap) are **not**
needed. VPS-1 is x86-64, the same architecture the image was built and smoke-tested on in MC-INTEGRATION-006A.

### Cloudflare Workers Paid and D1 (re-checked 2026-12-14; unchanged from §1)

| Item | Value | Source |
|---|---|---|
| Subscription | $5/month minimum per account | CF-PRICE |
| Requests | 10 million/month included, then $0.30 per million | CF-PRICE |
| CPU time | 30 million CPU ms/month included, then $0.02 per million CPU ms. Up to 5 min per request (default 30 s). Crons at intervals of 1 hour or more: up to 15 min. | CF-PRICE, CF-LIM |
| Cron Triggers | 1,000 per account; billed as ordinary requests and CPU, with no separate fee | CF-LIM, CF-PRICE |
| D1 | 25 billion rows read and 50 million rows written per month included, then $0.001 and $1.00 per million. 5 GB storage included, then $0.75/GB-month. No egress charge. A second database (staging) is free: 100,000 are included. | D1-PRICE |
| Time Travel | 30 days on Paid, no extra cost. A restore overwrites the database in place. | D1-TT |
| Export | `wrangler d1 export … --remote` blocks other requests while it runs | D1-EXP |
| Billing alerts | Budget alerts (account-wide, daily, email only). Workers spend email alerts, or limits that block new invocations; a limit "does not guarantee a maximum invoice amount". | CF-SPEND |
| Payment | Visa, Mastercard, American Express, Discover, UnionPay, PayPal, Apple Pay, Google Pay, Link. Prepaid and gift cards may be refused. | CF-PAY |
| Tax | Cloudflare charges tax in US, Russia, Singapore, Taiwan, Japan, Canada, Malaysia, South Africa, India, Kenya. **Ethiopia is not listed.** | CF-TAX |

Expected use, calculated rather than measured: idle polling by the processor every 2 s is about 1.3 M requests/month.
Crons add about 8,700, and a staging processor, if one runs, adds another 1.3 M. That is well inside the 10 M. CPU at
1–2 ms per poll would be about 1.3–2.6 M CPU ms, inside the 30 M (an estimate; read the real figure in Workers Logs).
**Expected overage: $0.**

### Resend Free

| Item | Value | Source |
|---|---|---|
| Price | $0 | RESEND-P |
| Limits | 3,000 emails/month, 100/day, 3 custom domains | RESEND-P |
| Data retention | 30 days | RESEND-P |
| Card required for Free | Not stated | RESEND-P |
| Sender | `onboarding@resend.dev` sends only to the account owner's own address (403 otherwise). Any other recipient needs a verified domain you control. A verified subdomain must be the sender's domain. | RESEND-403 |
| API keys | `full_access` ("Can create, delete, get, and update any resource") or `sending_access` ("Can only send emails"), which can be restricted to one domain. A key value cannot be viewed again after creation. A sending-only key cannot read delivery status (this matches the 401 seen in MC-INTEGRATION-006A). | RESEND-KEY |
| Next plan | Pro $20/month (50,000 emails) | RESEND-P |

### Domain for the email sender

A .com through Cloudflare Registrar is sold at cost. Since 1 November 2026 that cost is **about $11.17/year**: the
Verisign wholesale fee of $10.97 plus the $0.20 ICANN fee (DOM-COM). Cloudflare's live price was **not** visible
without logging in. It renews yearly at the registry price; Verisign may raise it by up to 7% a year in 2027–2029
(DOM-COM). If M_S Trading already owns a domain, this cost is $0: Resend only needs DNS records on a subdomain of it.

### Totals against the budget

| Item | Monthly | Notes |
|---|---|---|
| Cloudflare Workers Paid (incl. D1, crons, staging) | $5.00 | No overage expected |
| OVHcloud VPS-1, no commitment | $5.35 | |
| OVHcloud Standard automated backup | $0.50 | Mandatory per the catalogue; may turn out to be $0 |
| Resend Free | $0.00 | |
| UptimeRobot Free, healthchecks.io Hobbyist | $0.00 | |
| **Recurring total** | **$10.85/month** | **Fits 15 USD**, $4.15 margin |
| .com domain (yearly, paid in month 1) | about $11.17 | One-off for the first year |

| Period | Total | Budget | Result |
|---|---|---|---|
| Month 1 (with the domain) | $22.02 | 15 USD | **Over by $7.02** if the domain is bought in month 1. Without a new domain: $10.85. |
| Months 2 and 3 | $10.85 each | 15 USD | Fits |
| **First three months** | **$43.72** (3 × $10.85 + $11.17) | 45 USD | **Fits, $1.28 margin.** Without a new domain: $32.55. If the backup option is in fact free: $42.22. |
| Alternative: OVH 6 months upfront | $5.08 × 6 + $0.50 × 6 = $33.48 in month 1 (both upfront, assuming the option is billed alongside) | | Cheaper over 6 months, but puts month 1 at about $49.65 with the domain. Not recommended for the first quarter. |
| Alternative: OVH 12 months upfront | $54.48 + $6.00 | | Exceeds the three-month budget on its own |

The three-month margin is thin. A 3% foreign-transaction fee from the owner's bank on all three months would add about
$1.31, which takes the total to about $45.03. Ways to keep margin: use a domain the client already owns, or buy the
domain only when email is approved (email stays off until then, so it is not needed on day one).

### Uncertainties to settle at checkout

1. **OVHcloud backup option:** the catalogue lists it as mandatory at $0.50/month, but the website says the backup is
   included. The checkout total decides.
2. **Tax:** the OVHcloud World catalogue shows a 0% tax rate, and Cloudflare does not list Ethiopia for tax. Neither
   page states the checkout total for an Ethiopian billing address.
3. **Currency and card:** both bill in USD. The owner's card must allow foreign online USD payments. Cards must be in
   the account holder's own name, and prepaid cards may be refused (Cloudflare). Bank or foreign-exchange fees are not
   included above.
4. **OVHcloud order checks:** a new account may be asked for identity and card documents before the VPS is delivered.
   The timing is on working days.
5. **Ethiopia eligibility:** OVHcloud lists Ethiopia as a residential country. Cloudflare and Resend pages name no
   country restriction for it (not otherwise confirmed).
6. **Domain price:** about $11.17 is derived from the registry fee. Confirm the live price in Cloudflare Registrar.
7. **Prices change:** the VPS 2027 range launched in June 2026. Re-check all figures on the day of purchase.

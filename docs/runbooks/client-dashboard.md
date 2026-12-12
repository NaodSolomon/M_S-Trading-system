# Client analytics dashboard (WO-045, WO-050)

A read-only, mobile-friendly dashboard served by the same Worker at `/dashboard`. No separate hosting and no paid analytics service. Metric definitions: `docs/architecture/analytics-metric-definitions.md`.

## Who can see it

- Telegram user IDs in `ADMIN_TELEGRAM_IDS` (admins) or `DASHBOARD_VIEWER_IDS` (read-only viewers, e.g. the client).
- Nobody else, including the influencers: there is no influencer login. Influencer 1 only receives their own daily email.
- Authorization is checked on **every** page and API request. Removing an ID from the configuration ends access at the next request, even within an open session.

## Signing in

1. From an authorized account, send `/dashboard` to the bot in a **private** chat. Anyone else gets "Unknown command."; the attempt is audited and nothing is revealed.
2. The bot replies with a sign-in link: single use, valid 10 minutes, do not forward.
3. Open it and press **Sign in**. Only the button press (a POST) uses the code, so link previews in chat apps cannot spend it.
4. The session cookie is HttpOnly, Secure, SameSite=Strict and limited to `/dashboard`. It lasts 8 hours and is stored only as a hash. **Sign out** ends it on the server.
5. After 20 failed sign-ins within 15 minutes (counted across all sources), sign-in answers "Too many attempts" for 15 minutes. The codes are 128-bit, so this limit only stops noisy probing.

There is no password and no secret in the page's JavaScript. An obscure URL is not used as protection.

## Pages

| Tab | Shows |
|---|---|
| Overview | unique and new users, registrations, claims, verified/pending/rejected payments, admissions, verified revenue, cohort conversion, discounts |
| Marketing | the three active sources (Influencer 1 affiliate link; Influencer 2 and M_S Trading from the bot question): users, registrations started and completed, payment claims, verified paying, revenue, discount value, admissions, conversion. A "Not yet attributed" note for users who have not answered (never counted as M_S Trading), and a separate "Legacy records" table for answers recorded under the earlier rules. Bar charts with a table view |
| Funnel | cohort stages with stage-to-stage and from-start rates; "not confirmed abandonment" note |
| Financial | verified revenue by provider, regular vs discounted, revenue by source (three active sources plus legacy), pending value (not revenue), refunds, net revenue, reversals flagged; daily charts |
| Operations | receiver contact ("recent contact" only if seen in the last 30 min), last credit, credits without reference, manual reviews, invitation and access failures, email report status, safety flags, missing configuration |
| Influencer reports | each daily report's period, status (SIMULATED for mock), attempts, delivery time, redacted error, preview |

Filters: period (today, yesterday, 7/30 days, campaign, custom dates), marketing source, payment provider. **Export CSV** gives aggregate rows only, never names, IDs or references. Each export is audited.

## Local demonstration (synthetic data; Windows PowerShell, from the repository root)

```powershell
# Since MC-INTEGRATION-005A the demo uses apps/worker/.wrangler/state-demo2 (the old state-demo is left untouched).
# It was already built and loaded on 2026-12-12. Only on a machine without it:
#   npm run db:migrate:demo; npm run db:seed:demo
npm run dev:demo            # terminal 1: Worker on http://127.0.0.1:8789 (fake example config, mock Telegram/email, website demo mode)
npm run demo:data           # terminal 2: loads the synthetic campaign once, then checks 267 values
node scripts/dashboard-login.mjs --user 9000001 --persist .wrangler/state-demo2 --base http://127.0.0.1:8789
```
Open the printed link and press **Sign in**. The demo admin `9000001` comes from `apps/worker/.dev.vars.example`. Run the scheduled jobs (daily report generation and mock delivery) with:
```powershell
Invoke-WebRequest "http://127.0.0.1:8789/__scheduled?cron=5+21+*+*+*"
```
For your normal Worker on 8787, use `npm run dashboard:login -- --user <an ADMIN_TELEGRAM_IDS id>`.

The 267-value check is exact only while the demo database contains just the generated campaign. Signing in on the optional website demo (`docs/runbooks/optional-website-demo.md`) adds synthetic customers to the same database, after which `npm run demo:data` reports differences. That is expected; run the check before the website walk-through.

The demo data is SYNTHETIC. The dashboard shows a banner whenever synthetic payments exist.

## Production notes (not deployed; release gates D07, D10)

- Set `DASHBOARD_VIEWER_IDS` to the client's Telegram ID(s) and `PUBLIC_BASE_URL` to the HTTPS address. Sign-in links use it. Without it, `/dashboard` answers "Dashboard address is not configured" and issues no link.
- The logo shown is the watermarked development asset (MC-BRAND-001). Replace it before the client uses the dashboard outside local testing.
- Write actions do not exist on the dashboard. Corrections, resends, refunds and revocations stay audited admin bot commands.

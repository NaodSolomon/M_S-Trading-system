# Influencer 1 daily email: operations (WO-047, WO-048, WO-049)

Design: `docs/architecture/daily-influencer-reporting.md`.

**Current state: mock delivery only; a Resend transport exists but is switched off (MC-OVERNIGHT-002, WO-090).** Design approved by the owner on 2026-12-12; since MC-INTEGRATION-005A the email contains only validated affiliate-link performance (no self-reported section).
- No email has ever been sent.
- No provider account exists, no sender is verified and no recipient is approved. Live delivery fails closed: see `docs/runbooks/email-production-configuration.md`.
- Influencer 2 never receives a report.

## Settings (apps/worker `.dev.vars` locally; `wrangler secret`/vars in a deployment)

| Variable | Default | Meaning |
|---|---|---|
| `INFLUENCER_PROGRAM_ENABLED` | off | must be `true`, or no report is generated or sent (MC-039D) |
| `INFLUENCER_REPORT_ENABLED` | on | `false` stops generating new reports |
| `EMAIL_MODE` | unset (disabled) | `mock`: simulated delivery, recorded as SIMULATED. `resend`: real delivery, but only when `EMAIL_LIVE_ENABLED=true`, `RESEND_API_KEY`, a real `EMAIL_FROM` and a non-placeholder `INFLUENCER_1_EMAIL` are all set; otherwise nothing is sent. Unset or anything else: nothing is delivered (fail closed) |
| `INFLUENCER_1_EMAIL` | unset | the recipient. Unset: reports are generated and then marked skipped (`no_recipient_configured`) |
| `INFLUENCER_1_NAME` | "Influencer 1" | name in the email and on the dashboard |
| `REPORT_DELAY_MINUTES` | 5 | minutes after Addis midnight before a day is reportable (00:05 EAT) |

Schedule: cron `5 21 * * *` (21:05 UTC = 00:05 EAT) plus the 5-minute cron as a safety net. Both run the same idempotent steps, so a repeated run never sends a report twice.

## Daily checks (admin)

- Dashboard → Influencer reports: yesterday's row exists and is `simulated` (mock) or `sent` (future provider).
- Dashboard → Operations → "Reports needing attention" shows 0.
- Admins receive a bot alert for any `failed` or `ambiguous` report.

## Handling problems

| Status | Meaning | Action |
|---|---|---|
| `pending` with attempts > 0 | temporary failure; retrying (2, 4, 8, 16 min) | wait; after 5 attempts it becomes `failed` |
| `failed` | permanent rejection, or 5 temporary failures | fix the cause (address, provider), then `/resend_report <id> <reason>` |
| `ambiguous` | the provider may have accepted it, but no acknowledgement came back | check the provider's log or ask the recipient; resend only if not received: `/resend_report <id> <reason>` (may duplicate) |
| `skipped` `no_recipient_configured` | no `INFLUENCER_1_EMAIL` | set it, then `/resend_report <id> <reason>` for the days wanted |
| `skipped` `too_old_to_send` | never delivered and more than 7 days old | resend manually only if still useful |

A resend uses the same stored snapshot (figures as at generation). It is audited with your reason. A later-confirmed payment shows up in the next report's campaign-to-date figures; old reports are never rewritten.

## Local test (synthetic; PowerShell, repository root)

```powershell
npm run dev:demo                                                  # terminal 1 (demo instance, EMAIL_MODE=mock)
npm run demo:data                                                 # terminal 2: synthetic campaign
Invoke-WebRequest "http://127.0.0.1:8789/__scheduled?cron=5+21+*+*+*"   # generate + deliver (mock)
Invoke-WebRequest "http://127.0.0.1:8789/__scheduled?cron=5+21+*+*+*"   # again: no new rows, no second delivery
```
Then open the dashboard (see `client-dashboard.md`) → Influencer reports → Preview. The current sample is `docs/evidence/mc-integration-005a/sample-daily-email.html` (screenshots `sample-daily-email-mobile.png` and `-desktop.png`); the approved MC-INTEGRATION-004 sample is kept for comparison.

On your normal Worker (8787) the same trigger works only if it was started with `npm run dev` after 2026-12-12 (that script now includes `--test-scheduled`):
```powershell
Invoke-WebRequest "http://127.0.0.1:8787/__scheduled?cron=5+21+*+*+*"
```
A 404 means it was started without `--test-scheduled`; restart it with `npm run dev` (MC-REPORT-001). Automated tests: `npx vitest run tests/e2e/dashboard-reports.test.ts`.

## Going live (not authorized yet)

All of the following must be done and approved first:
- Written approval of the recipient address by Influencer 1 and the client.
- A provider account (Resend is implemented; another provider needs a new transport) and a sender domain verified (SPF/DKIM/DMARC).
- The API key stored with `wrangler secret put`.
- A test send to an owner-controlled address.

The exact switch-on and first-delivery acceptance steps are in `docs/runbooks/email-production-configuration.md`. The transport keeps the idempotency key `report:<id>:<resendCount>` across retries and maps errors to temporary, permanent or unknown (ambiguous).

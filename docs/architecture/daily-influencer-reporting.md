# Daily Influencer 1 email report (WO-047..049; revised in WO-055, WO-061)

Implementation: `apps/worker/src/reports/daily.ts`, run by `apps/worker/src/jobs/scheduled.ts`. Status: implemented with a **mock email transport** in use and a **Resend transport that is switched off** (WO-090, fails closed unless every live setting is present). No email has ever been sent. A real provider, sender and recipient are pending (owner checklist items 2, 18 and 19).

## Who gets what

- **Influencer 1 only.** The table `influencer_reports` has `CHECK (influencer = 'influencer1')`, so a report for anyone else cannot be stored.
- **Influencer 2 never receives a report.** Their results are visible only to the client on the dashboard.
- **Recipient.** `INFLUENCER_1_EMAIL`. Unset means every report is generated and then `skipped` with `no_recipient_configured`. Local examples use `influencer1@example.invalid`, a reserved domain that can never receive mail.

## Content (snapshot)

Each report covers one completed Addis Ababa calendar day (00:00 to 24:00 EAT). Since MC-INTEGRATION-005A it has **one block: "Your affiliate link (validated)"**, category `influencer1_link` only (owner decision D21). The former "Self-reported" block was removed from the snapshot, the HTML and the plain text. Users who answered "Influencer 1" under the earlier rules (`legacy_influencer1_self`) are never counted in this email. Snapshots generated before the change keep their stored `selfReported` field (snapshots are immutable), but the renderer no longer shows it.

The block shows:
- **That day:** new users, registrations started and completed, verified paying customers, payments awaiting confirmation at report time, admissions, verified enrollment revenue, and registration and payment rates (users first seen that day).
- **Campaign to date (to the end of that day):** users, verified enrollments, verified revenue, and conversion.

**Never included:**
- names, phone numbers, Telegram IDs, account numbers, transaction references, receipts or balances;
- other influencers' figures;
- client-wide revenue;
- commission (no agreement is configured).

`tests/e2e/dashboard-reports.test.ts` and `tests/e2e/journey.test.ts` assert this. The HTML is a single-column, table-based layout with inline styles and the Arial/Helvetica system-font stack, readable at 390 px. There is a plain-text alternative and an automatic-report disclaimer.

**Design approved by the owner (2026-12-12); content-only change in 005A.** Compare `docs/evidence/mc-integration-004/sample-daily-email-mobile.png` (approved) with `docs/evidence/mc-integration-005a/sample-daily-email-mobile.png` (revised): header, typography, spacing, colours, the affiliate-link block, the campaign-to-date block and the disclaimer are identical; only the two self-reported sections are gone.

## Schedule

| Item | Value |
|---|---|
| Timezone | Africa/Addis_Ababa (UTC+3, no daylight saving) |
| Reporting day | completed calendar day, 00:00 inclusive to next 00:00 exclusive |
| Delivery | 00:05 EAT = **21:05 UTC** the previous UTC day: cron `5 21 * * *` |
| Safety net | the existing `*/5 * * * *` cron also runs generation and delivery, which are idempotent, so a missed 21:05 tick is recovered within 5 minutes |
| Configurable | `REPORT_DELAY_MINUTES` (default 5; a day is reportable only that long after midnight), `INFLUENCER_REPORT_ENABLED=false` disables generation, `EMAIL_MODE` |

**Former 6-hour reports.**
- The 6-hourly Telegram affiliate reports (cron `0 */6`, `enqueueReports`) are **removed**: nothing external is sent every 6 hours any more.
- **Retained:** the admin's `/report` preview (current partial window, admin-only) and `/export`.
- **Leftover `report` outbox rows (WO-061):** the outbox handler for kind `report` now returns `skipped`, so any row queued before the change is closed without sending. Rows are kept as history (the owner's database holds 4, all `sent` on 2026-12-11, before the change).

**Local scheduled testing (MC-REPORT-001).** `wrangler dev` exposes `/__scheduled` only with `--test-scheduled`. The normal `npm run dev` script now includes it; a Worker started before this change (or with plain `wrangler dev --local`) answers 404 there, so `npm run smoke:local` reports "scheduled handler runs" and the report check as failures. Restart it with `npm run dev`.

## Pipeline (separate steps)

1. **Calculation.** `buildSnapshot()` runs from the same canonical dataset as the dashboard (`loadDataset`).
2. **Snapshot creation.** `generateDailyReports()` inserts one row per (campaign, influencer, period start), enforced by a UNIQUE key and `INSERT OR IGNORE`. It catches up to 7 missed days. The snapshot JSON is **immutable** (trigger `influencer_reports_snapshot_immutable`). A payment confirmed after generation appears in the next day's campaign-to-date figures and never rewrites a sent report.
3. **Delivery queue.** Rows with `status='pending'` and `next_attempt_at <= now`. Each row is leased for 5 minutes, so overlapping cron runs cannot both send it.
4. **Transport.** `emailTransport(env)`:
   - `EMAIL_MODE=mock` records the message in memory and marks the row **`simulated`** (transport `mock`). This is **never** `sent`.
   - `EMAIL_MODE=resend` sends through the Resend HTTPS API only when `EMAIL_LIVE_ENABLED=true`, `RESEND_API_KEY`, a real `EMAIL_FROM` and a non-placeholder `INFLUENCER_1_EMAIL` are set (`liveEmailProblems`); otherwise nothing is sent. A delivered row is `sent`, transport `resend`.
   - Any other mode delivers nothing (fail closed).
5. **Acknowledgement.** On success, `delivered_at` and `attempts` are stored.
6. **Retry management.**

| Outcome | Status | Next step |
|---|---|---|
| Temporary failure (`EmailError`, not permanent) | `pending` | retry after 2, 4, 8, 16 min; after 5 attempts `failed` and an admin alert |
| Permanent failure (`EmailError` permanent, e.g. rejected address) | `failed` | admin alert; no retry |
| Unknown outcome (any other error: the provider may have accepted it) | `ambiguous` | admin alert; **no automatic retry**, to avoid duplicate sends |
| No recipient configured | `skipped` (`no_recipient_configured`) | — |
| Never delivered and more than 7 days past its period | `skipped` (`too_old_to_send`) | only a manual resend |

Failure text is reduced to a class (`temporary_failure`, `permanent_failure`, `unknown_outcome`). It never contains the address or a provider response.

**Idempotency key for a future provider:** `report:<reportId>:<resendCount>`. A retry of the same attempt reuses the key; a manual resend gets a new one.

**Manual resend:**
- `/resend_report <reportId> <reason>` is admin only and needs a reason of at least 8 characters. It writes an audit entry (`report_resend`).
- It re-queues the **same snapshot**. It refuses while the report is still queued.
- It warns that a resend after `sent` or `ambiguous` may reach the recipient twice.

## Visibility

- Dashboard → Influencer reports lists each report's date, period, generation and delivery status, attempts, last attempt, delivered time and redacted error. Mock deliveries are labelled "SIMULATED (mock)". A preview renders the stored snapshot in a sandboxed page.
- Dashboard → Operations shows the delivery mode, whether a recipient is configured, the last completed period, the last simulated delivery, "Last real delivery: never", reports needing attention and queued reports.

## Production provider (Resend transport implemented; nothing configured)

The Resend transport is implemented and tested against mocked HTTP responses; provider research is in `docs/research/production-hosting-cost-analysis.md` and the switch-on procedure in `docs/runbooks/email-production-configuration.md`. **Nothing has been purchased or configured.** Going live needs:
- a verified sender domain (SPF, DKIM, DMARC) owned by the client;
- an API key stored with `wrangler secret put`, never in files;
- an idempotency-key header (or a provider message ID stored before the send);
- a mapping of errors to temporary, permanent and unknown;
- a recipient address approved in writing by Influencer 1;
- an authorized test send to an owner-controlled address before the first real delivery.

Until then `EMAIL_MODE` must stay `mock` or unset (or `resend` with `EMAIL_LIVE_ENABLED` unset, which sends nothing).

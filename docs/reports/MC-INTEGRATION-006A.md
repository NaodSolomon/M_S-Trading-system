# MC-INTEGRATION-006A: Founder feedback, dashboard themes, controlled email, financial integrity, deployment preparation

Date: 2026-12-14 (overnight, ended about 03:00 EAT). Branch `work/mc-integration-006a`, started from `215b72b`
(end of MC-OVERNIGHT-002). Not pushed, not merged, not deployed.

**Final classification: LOCAL SYNTHETIC MVP WITH CONTROLLED EMAIL ACCEPTANCE.** The one authorized real email was
accepted by Resend (HTTP 200). Gmail receipt is **not yet confirmed by the owner**. Commercial launch still needs the
live Telegram, genuine payment, physical-phone, privacy and payment-policy gates (§W).

Evidence for everything below is in `docs/evidence/mc-integration-006a/`. Every number in this report was measured in
this batch unless it says otherwise.

---

## A. Executive summary

- **The customer website is gone** from every environment. `/` now redirects to the dashboard sign-in, and no flag can
  turn the website back on. The code survives only in Git history.
- **Demo sign-in fixed, with the cause found.** The demo database had never received migrations 0004/0005. The
  failed-sign-in limit reads a table from 0005, so the query threw. Fix:
  - demo and live-test databases backed up, then migrated;
  - login scripts now refuse to issue a link when migrations are missing;
  - the sign-in page shows a branded error page instead of raw JSON;
  - `npm run dashboard:login:demo` added.
  Verified on the owner's own 8789 Worker.
- **Dashboard: Classic kept, Midnight added.** The owner-approved design remains the default (Classic). A new dark
  theme, Midnight, sits beside it with a switch at the top right; the choice is saved per browser. Both themes use
  the same code, numbers and API. Both were checked at 8 widths (360–1920 px) with no sideways scrolling and no
  console errors. The sign-in pages were redesigned.
- **One real email sent.** The synthetic Influencer 1 report went to the owner's address through Resend. It was sent
  once, with no retry, and real sending is off again in every environment.
- **Second Telegram account configured.** `1418141322` is allowed in the live-test config as an ordinary customer.
  An automated test proves it gets no admin or dashboard rights (17 commands refused, nothing changed).
- **Financial integrity.** 16 duplicate-claim and payment scenarios are mapped to tests (11 new); the payment test
  suites pass 98/98. No way was found to get two allocations or access without a verified payment. The weak point is
  human (`/approve_statement`). Options R1–R5 are recommendations, not adopted.
- **Campaign scale and receipt queue.** At 5,000 enrollments the dashboard and report stay fast in-process. The
  queue test found and fixed a real defect (MC-REC-004): a busy but healthy processor caused customers to be timed
  out after 3 minutes, and their notices trickled out 25 per 5 minutes.
- **Receipt processor container.** Built and run for linux/amd64: non-root, read-only filesystem, memory and process
  limits. It reads the English screenshot and the Amharic PDF correctly.
- **Deployment preparation.** Runbooks written for Cloudflare Workers Paid + D1, OVHcloud VPS-1 and Resend Free. The
  estimate is about $10.85/month, within the $15 budget; checkout totals are still unverified. Nothing was purchased.
- **Regression.** `npm run verify` passed on the first run: 246 tests passed, 2 opt-in tests skipped. The isolated
  smoke test passed 31/31.
- **Not done.** The owner's 8787 Worker stopped answering during the night (MC-ENV-003), so **MC-REPORT-001 stays
  open**. WO-109/110 are **deferred by the owner**.

## B. Work-order register (WO-098 … WO-116)

| WO | Title | Status | Note |
|---|---|---|---|
| WO-098 | Permanent customer website retirement | **COMPLETE** | §C |
| WO-099 | Demo dashboard authentication correction | **COMPLETE** | §D |
| WO-100 | Demo database configuration | **COMPLETE** | demo (`state-demo2`) and live (`state-live`) backed up and migrated; counts unchanged |
| WO-101 | Simplified dashboard startup and login | **COMPLETE** | `npm run dashboard:login:demo`; actionable errors tested |
| WO-102 | Professional dashboard authentication design | **COMPLETE** | owner visual approval pending |
| WO-103 | Regression baseline | **COMPLETE** | 229/229 before; MC-TEST-001 symptom (2) still open |
| WO-104 | Premium dark dashboard (Midnight) | **PARTIALLY COMPLETE** | Built and verified. Uses a temporary "M_S" text mark because no dark-mode logo was supplied (MC-BRAND-002). Owner approval pending |
| WO-105 | Responsive verification | **COMPLETE** | browser emulation only; real phones not tested |
| WO-106 | Isolated Resend configuration | **COMPLETE** | key only in git-ignored `.dev.vars.email-test`, loaded by no npm script |
| WO-107 | One actual synthetic report email | **COMPLETE** (send) / Gmail receipt **pending owner** | §I–J |
| WO-108 | Two Telegram test accounts | **COMPLETE** (configuration + mock tests) | live two-account tests need the owner |
| WO-109 | New receipt fixtures | **DEFERRED BY OWNER** | `docs/runbooks/receipt-acceptance-testing.md` |
| WO-110 | Expanded OCR/PDF/QR acceptance | **DEFERRED BY OWNER** | same; existing receipt tests still run in `npm run verify` |
| WO-111 | Financial integrity and duplicate claims | **COMPLETE** | §L–M |
| WO-112 | Campaign-scale capacity and mock queue | **COMPLETE** | §N–O; mock queue ≠ OCR throughput |
| WO-113 | Integrated regression | **PARTIALLY COMPLETE** | everything passed on isolated instances; the owner's 8787 smoke test could not run (MC-ENV-003) |
| WO-114 | Linux container | **COMPLETE** | §P |
| WO-115 | Dedicated deployment preparation | **COMPLETE** (documents) | no command was run on a real server or account |
| WO-116 | Client acceptance and morning handoff | **COMPLETE** | `docs/runbooks/morning-acceptance-006a.md`; Founder, Client Operations and Technical Administrator manuals updated. Localization Approval unchanged: no customer-facing text changed in 006A (`messages.ts` identical to `215b72b`) |

## C. Customer website retirement

**Removed:**
- `apps/worker/src/enrollment/index.ts` and `page.ts`;
- `public/receipt.js` and `public/_headers`;
- the `ENROLLMENT_WEBSITE_ENABLED` and `WEBSITE_DEMO` flags.

**Kept:** the brand assets, moved to `apps/worker/src/dashboard/`.

**Routes now:**

| Request | Answer |
|---|---|
| `GET /` | 302 → `/dashboard` |
| `/dashboard` without a session | 401 sign-in page |
| Old `/api/*` and website routes | 404 |

**Preserved:** the shared enrollment logic (pricing, attribution, claims). It is covered by a test-only harness
(`tests/helpers/enrollment-harness.ts`), so no shared test was lost.

**Tests:** 229 → 228; only website-specific tests were retired. The smoke test check "customer website removed" passes.

The owner's demo Worker still starts with `--var WEBSITE_DEMO:true` from the old command line; the variable no longer
exists in the code and has no effect. Commit `f1f0ae5`.

## D. Demo authentication root cause

Reproduced on a copy of the demo database: `POST /dashboard/login` → 500, and the Worker log showed
`D1_ERROR: no such table: rate_events`.

**Cause.** The sign-in limit added in MC-OVERNIGHT-002 (SEC-03) needs migration 0005. The 0004/0005 instructions only
named the normal database, so `state-demo2` stayed at migration 0003. Nothing in the sign-in code was wrong, and
authentication was not weakened.

**Fix:**
1. Backed up and migrated the demo database.
2. The login scripts check for applied migrations and print the exact migrate command.
3. A branded 503 page replaces the JSON on the sign-in page; the API contract is unchanged.
4. Regression tests in `tests/e2e/dashboard-auth.test.ts`.

**Check on the owner's running 8789:** sign-in 303 → dashboard 200 → analytics API returns data.

Details: `authentication/demo-signin-root-cause.md`, `demo-database.md`, `login-script-checks.txt`.

## E. Normal dashboard: start and sign in (PowerShell)

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment
npm run db:migrate:local          # applies 0005 if missing (backup: copy apps\worker\.wrangler\state first)
npm run dev                       # window 1, port 8787 (includes --test-scheduled)
npm run dashboard:login -- --user 9000001   # window 2; opens nothing, prints a one-time link (10 min)
```

Open the link and press **Sign in**. The session lasts 8 hours.

## F. Demo dashboard: start and sign in

```powershell
npm run db:migrate:demo           # already applied tonight; safe to re-run
npm run dev:demo                  # window 1, port 8789, database .wrangler/state-demo2
npm run dashboard:login:demo      # window 2; picks 8789, state-demo2, admin 9000001 automatically
```

If the Worker is down, migrations are missing or the admin is unknown, the script says so and prints the fix.

## G. Classic dashboard screenshots

`docs/evidence/mc-integration-006a/dashboard-classic/`:
- `<width>-overview-viewport.png` for 360, 375, 390, 412, 768, 1024, 1440 and 1920 px;
- full pages of all six sections at 1440 and 390 px;
- `overflow-report.json`: 48 checks, 0 px overflow, 0 console errors.

Classic is unchanged apart from the new theme switch.

## H. Midnight dashboard screenshots

`docs/evidence/mc-integration-006a/dashboard-midnight/` holds the same set of files, with the same result.

Design notes are in `docs/design/analytics-midnight-theme.md`. The reference image was used only for composition;
its cyan/teal/violet palette, name and metrics were not copied.

**Palette:**

| Element | Colour |
|---|---|
| Surfaces | `#0b0d10` / `#14171c` / `#1b1f26` |
| Text | `#e9ebee` |
| Accent | warm gold `#d6ac55` |
| Chart series | `#c0923a` (passes the palette validator's dark-mode band) |

Every token meets WCAG AA contrast (lowest 5.29:1). Only real data is charted: no fabricated sparklines or growth
figures.

Sign-in pages: `authentication/signin-*.png` (ready, invalid, required, already used; 1366 and 390 px).

## I. Actual email delivery result

**Sent:** 2026-12-14 01:48 EAT, once, through `scripts/email-live-test.mjs`.

| Field | Value |
|---|---|
| Recipient | the owner-authorized address only (masked `naod.s…@gmail.com`) |
| Sender | `M_S Trading test <onboarding@resend.dev>`, Resend's shared test sender; no domain or DNS change |
| Subject | `[TEST] M_S Trading — Daily Influencer Performance Report` |
| Content | approved design plus a SYNTHETIC banner |
| Report | `r_nc6htts43wks`, Addis day 2026-12-13, Influencer 1 affiliate link only |
| Figures | 15/15 matched an independent calculation |

**Single send enforced.** A marker file was written before the request, and a second `--send` was refused.

**Known cosmetic flaw.** The campaign line reads "(SYNTHETIC) (SYNTHETIC TEST DATA)". The script is fixed; the email
was not resent (MC-EML-001).

**Real sending is off again** in every environment: `EMAIL_MODE` is unset, mock or disabled; the production template
has `EMAIL_LIVE_ENABLED=false`.

## J. Resend provider response and delivery status

| Step | Result |
|---|---|
| Send request | **HTTP 200**, message id `01a27197-9c4b-7c78-bef0-77d2fc0a5e19`, 0.8 s |
| Idempotency key | `email-acceptance:r_nc6htts43wks:1` |
| Delivery status by API | **Not available.** The key is sending-only (`GET /emails/:id` → 401 `restricted_api_key`). Check Resend dashboard → Emails |
| Gmail inbox / spam / appearance | **Pending owner confirmation.** Not claimed |

Evidence: `email-delivery/README.md`, `send-result.json`, `provider-status.json`, `test-email-*.png`.

## K. Telegram test-account configuration

| Account | Role | Where configured |
|---|---|---|
| `477462298` | admin + test user (unchanged) | `.dev.vars.live` (git-ignored) |
| `1418141322` | **ordinary customer**: test-user allowlist only; not in `ADMIN_TELEGRAM_IDS`; no dashboard right | `.dev.vars.live`, line `TELEGRAM_TEST_USER_IDS=477462298,1418141322`; backup `apps/worker/.wrangler/backups/dev.vars.live-20261214-pre006a` |

- `node scripts/telegram-check.mjs --config` → every item OK, including "second test participant configured"
  (`telegram/config-check.txt`).
- `tests/e2e/test-accounts.test.ts` (mock Telegram):
  - the secondary account sends 17 admin and dashboard commands; each is refused and audited, and no login, pairing
    code, approval or entitlement is created;
  - the primary account can approve a claim and get a dashboard link.
- The two-account test matrix is in `docs/runbooks/telegram-local-testing.md`.
- No Telegram message was sent, no polling was started, and no group membership was changed.

## L. Financial integrity results (synthetic)

- 16 WO-111 scenarios, each mapped to a test: `financial-integrity/README.md`.
- 11 new tests in `tests/e2e/financial-integrity.test.ts`. The 7 payment test files pass 98/98 (`test-run.txt`).

Six guarantees were tested, and no test broke any of them:
1. One credit gives at most one allocation.
2. One allocation gives at most one entitlement.
3. Amount plus reference alone is not proof that the customer owns the payment.
4. No verified payment means no community access.
5. Unauthorized users cannot approve.
6. Every admin action is audited.

**Findings:**
- **The weak point is human.** `/approve_statement` creates a credit on the reviewer's word. It needs a reason and is
  audited, but the system cannot check what the reviewer saw.
- **Payer binding is weak evidence.** It uses the last 4 digits of the payer's account or phone, which anyone who has
  seen the receipt also knows.
- **R1–R5 are recommendations, not adopted.** For launch, R1: keep automatic matching off and have the reviewer check
  the payer name.

All credits were synthetic; this is not genuine financial verification.

## M. Duplicate claim results

| Scenario | Result |
|---|---|
| Same reference from two customers | both claims go to review, never automatic |
| Two customers, same credit, concurrent approvals (including automatic and manual at once) | exactly 1 allocation, 1 entitlement, 1 invite; also on real local D1 in the smoke test |
| Second open claim by the same customer | refused |
| Duplicate device event | stored once |
| Same reference from a new event | refused by `UNIQUE(provider, reference_norm)` |
| Repeated Confirm | one claim |
| Second `/approve` or `/approve_statement` | "not open"; 1 allocation, 1 audit row |
| Rejected claim | can never be approved |
| Reversed credit | cannot be allocated |

## N. Campaign-scale backend performance

Method: `CAMPAIGN_SCALE=1 npx vitest run tests/e2e/campaign-scale.test.ts`. The measurements are in-process on
node:sqlite on this laptop. They are **not** Cloudflare D1 latency.

| Metric | 25k participants / 5k paid | 50k / 10k paid (stress) |
|---|---|---|
| Analytics totals | exact | exact |
| Rows loaded per dashboard request | 49.5k | 99k |
| `loadDataset` | 169 ms | 470 ms |
| `computeAnalytics` | 298 ms | 654 ms |
| `GET /dashboard/api/analytics` | 492 ms | 1,119 ms |
| Response size | 6.1 KB | 6.1 KB |
| Daily report generation | 1.07 s | 2.25 s |
| Registration + claim path | 3.7 ms | 3.0 ms |

- Hot lookups use indexes (EXPLAIN plans checked).
- The dashboard loads whole tables, so its cost grows linearly. That is acceptable for this campaign. At about 50k
  participants it would be the first place to optimise (SQL aggregation); not done, because nobody needs it yet.
- On D1 the dashboard request would also pay D1 row-read billing: about 50k rows read per dashboard load at 5k
  enrollments. That is well inside the Workers Paid allowance at a few loads a day.

Evidence: `queue-load-tests/campaign-scale-run.txt`.

## O. Mock receipt queue results (simulated; not OCR throughput)

- Real bot flow and real `/receipts` routes, with a **mocked reader** and a **simulated clock**:
  `tests/e2e/receipt-queue.test.ts`, run with `QUEUE_SCALE=1` for 250 and 500 jobs.
- The simulated reading times, 0.8 s and 2.5 s per job, bracket the owner's measured 2.1 s PDF and 5.7 s screenshot
  end-to-end times. They are assumptions, not measurements.

| Jobs | Read time per job (sim) | Read | Timed out | Old 3-min rule would read |
|---|---|---|---|---|
| 100 | 0.8 s | 99 | 0 | 99 |
| 100 | 2.5 s | 99 | 0 | 73 |
| 250 | 0.8 s | 249 | 0 | 226 |
| 250 | 2.5 s | 241 | 8 | 73 |
| 500 | 0.8 s | 499 | 0 | 226 |
| 500 | 2.5 s | 246 | 253 | 73 |

- **Defect MC-REC-004, found and fixed** (`9572ff2`):
  - The old rule failed waiting jobs after 3 min even while the processor was busy.
  - Timeout notices went out at most 25 per 5-minute cron run.
  - Now: 10 min while the processor is polling, 3 min while it is down, and the outbox is drained at once when jobs
    fail.
  - In the 500 × 2.5 s run, every customer was told by 625 s.
- Worker time per job is about 2–2.7 ms. Tests passed 8/8.
- Production meaning: one processor at about 2.5 s per receipt handles about 240 receipts in a 10-minute burst.
  Larger bursts get a timeout notice and the manual-entry path.

Evidence: `queue-load-tests/README.md`, `queue-run.txt`.

## P. Linux container build result

Image `ms-trading/receipt-processor:006a-test`: linux/amd64, 523 MB, kept locally only.

| Check | Result |
|---|---|
| Build | exit 0, no cache (`npm ci` 38.5 s) |
| Runtime limits | user `node` (uid 1000), read-only root filesystem (`/tmp` writable), 1 GiB memory, 64 pids, all capabilities dropped, health check healthy |
| English screenshot | 8 fields, reader time 2.5 s, 4.4 s to details shown |
| Amharic PDF | reader time 0.68 s, 3.2 s to details shown |
| Memory in use | about 191 MiB |
| `docker stop` | 1 s, exit 0 |
| Wrong token | 401 → "giving up", exit 1; `unless-stopped` restarts it (8 restarts in 20 s) |

- **Networking.** In the local test, the container reached the host Worker through a relay sidecar, because the
  processor (correctly) refuses plain-http tokens to non-loopback hosts. Production uses HTTPS, so no relay is needed.
- **Restart policy.** A wrong token causes a restart loop. The OVH runbook (§11) keeps `unless-stopped` and tells the
  operator to look for `Restarting` in `docker ps`.

Evidence: `container/README.md`, `build-log-summary.txt`, `image-inspect.txt`, `restart-and-auth.txt`.

## Q. OVHcloud and Cloudflare deployment preparation

| Document | Content |
|---|---|
| `docs/runbooks/production-deployment.md` | Cloudflare Workers Paid + D1: staging/production environments, D1 creation, migrations, secrets, Cron Trigger, webhook, monitoring and billing alerts, Resend sender/domain, Android production endpoint and release signing |
| `docs/runbooks/ovhcloud-vps-deployment.md` | VPS-1 (Ubuntu x86-64): SSH keys, non-root admin, firewall (no inbound app port), unattended upgrades, Docker, processor install, restart policy, health, log rotation, secrets, rollback, server replacement |
| `docs/runbooks/backup-and-recovery.md` | D1 Time Travel and export, restore drill |
| `docs/research/production-hosting-cost-analysis.md` §7 | prices checked 2026-12-14 |

**Costs (estimated, not checkout totals):**

| Item | Price |
|---|---|
| OVH VPS-1 | $5.35/month, no commitment |
| OVH backup option | $0.50/month, possibly mandatory |
| Workers Paid | $5/month |
| Resend Free | $0 (3,000 emails/month, 100/day) |
| **Recurring total** | **≈ $10.85/month** |
| First 3 months | ≈ $32.55, or $43.72 with a .com domain (needed for a verified sender) |

Within the $15/month and $45 budgets.

**Unverified:** taxes and checkout total for an Ethiopian billing address, card acceptance, OVH identity checks,
whether the backup option is mandatory.

None of the runbook commands has been run on a real server or account.

## R. Automated regression results

| Run | Result |
|---|---|
| Baseline at start (`215b72b`) | 229/229 |
| `npm run verify`, final | **PASS, first run**, no reruns. Secrets scan 481 files OK, l10n catalogue OK, lint OK, typecheck OK; **246 passed, 2 skipped** (opt-in campaign-scale) in 24 files; Worker dry-run build 1,100.14 KiB / gzip 230.14 KiB (`regression/verify-full.txt`) |
| Smoke, isolated copy of the demo database on 8798 | **31/31 PASS** (`regression/smoke-isolated-8798.txt`) |
| Smoke on the owner's 8787 | **NOT RUN**: 8787 not answering (MC-ENV-003) |
| Kotlin / Android builds | not rerun: no Android source changed (15/15 and both APKs from MC-OVERNIGHT-002 stand) |
| Opt-in runs | queue at scale 8/8; campaign scale passed |
| Failures during development | all fixed before commit; listed in §S and the evidence READMEs. No test was weakened; the one range assertion (500 × 2.5 s) is explained in `queue-load-tests/README.md` |
| MC-TEST-001 | symptom (2), the Vitest runner error, did not recur; cause not established; still OPEN |

## S. Remaining defects

| ID | Status |
|---|---|
| MC-ENV-003 | Owner's 8787 accepts connections but does not answer (8789 recovered by itself). Cause not established; owner restart needed |
| MC-REPORT-001 | Open until the owner's 8787 passes `npm run smoke:local` |
| MC-TEST-001 (2) | Open; not reproduced |
| MC-REC-003 | Genuine receipt accuracy unknown (deferred with WO-109/110) |
| MC-BRAND-001 / MC-BRAND-002 | Watermarked logo; no dark-mode logo |
| SEC-07 / SEC-08 | Duplicate genuine receipt; spoofed reversal. Mitigated by manual review |
| MC-ACCESS-001 | Removing already-admitted members after revocation: policy open |
| MC-EML-001 | Fixed in the script; the sent email keeps the double label |

## T. Deferred receipt testing (DEFERRED BY OWNER)

`docs/runbooks/receipt-acceptance-testing.md`, tasks R1–R10:
- the revised specification `MS_Trading_Receipt_Test_Prompts_Revised.pdf` (not yet supplied);
- synthetic image and PDF fixture generation;
- genuine CBE and telebirr samples;
- OCR, PDF and QR acceptance;
- manual corrections;
- genuine payer evidence and merchant-credit reconciliation;
- processor throughput on production-equivalent hardware.

The existing OCR, PDF and QR regression tests still run in `npm run verify`.

## U. Morning founder acceptance checklist

`docs/runbooks/morning-acceptance-006a.md`, parts A–F:

| Part | Content |
|---|---|
| A | Local product: restart 8787, smoke, processor, Android, Classic, Midnight, demo sign-in, mobile, localization |
| B | Email: Resend dashboard, Gmail inbox and spam, desktop and phone look, figures |
| C | Controlled Telegram, two accounts; needs the owner present |
| D | Deferred receipt acceptance |
| E | Client requirements |
| F | Physical phones |

The Word versions are in `docs/handoff/`: Founder Acceptance Manual, Localization Approval, Client Operations
Manual, Technical Administrator Manual.

## V. Missing client information

Full list: `docs/decisions/REGISTER.md`, consolidated outstanding decisions.
- Official course name and description.
- Support contact.
- Approved payment wording.
- Influencer 1 name and email (with consent).
- Influencer 2 name.
- Licensed logo, including a dark-mode version.
- Client dashboard administrator's Telegram ID.
- Merchant receiving-account suffixes.
- Privacy wording and the 7-day receipt-retention approval.
- Under/overpayment policy.
- Removal policy after revocation.
- Payment architecture under Telegram's rules.
- Infrastructure payment.
- Client acceptance and release authorization.

## W. Remaining release blockers

1. Payment architecture under Telegram's rules (D-24).
2. Controlled live Telegram acceptance, 0/36 run.
3. Genuine matched CBE and telebirr evidence; telebirr sender confirmation; CBE reference fallback approval.
4. Payer ownership check (D-16).
5. Physical-phone acceptance: owner phone and Samsung M13.
6. Genuine receipt OCR accuracy (MC-REC-003).
7. Privacy and retention approval.
8. Licensed logo.
9. Production email: domain, verified sender and influencer recipient consent.
10. Production configuration and infrastructure purchase.
11. Client acceptance; production release authorization.

## X. Final branch and commit

Branch `work/mc-integration-006a`. Commits after `215b72b`:

| Commit | Content |
|---|---|
| `f1f0ae5` | website retirement; demo sign-in root cause and branded sign-in pages (WO-098..103) |
| `3c233a5` | one owner-authorized synthetic report email (WO-106/107) |
| `617961c` | two-account configuration test; container run evidence (WO-108, WO-114) |
| `ab82425` | container restart and token evidence (WO-114) |
| `9b6b138` | financial integrity and duplicate-claim tests (WO-111) |
| `9572ff2` | MC-REC-004 fix; queue and campaign-scale tests (WO-112) |
| `860097b` | Cloudflare / OVHcloud / Resend runbooks (WO-115) |
| `0be001c` | Midnight theme and responsive evidence (WO-104/105) |
| `ca196c1` | deferred receipt runbook and morning checklist (WO-116) |
| final commit | registers, regression evidence, this report and the Word manuals; id given in the chat handoff |

Push: none. Merge: none. Deployment: none.

**Left untracked on purpose:**
- `.impeccable/`: unapproved design-hook configuration;
- `docs/evidence/mc-integration-005a.zip` and `docs/evidence/mc-integration-005b.zip`: the owner's archives.

**Local, git-ignored changes:**
- `apps/worker/.dev.vars.live`: second test account added;
- `apps/worker/.dev.vars.email-test`: the Resend key only;
- the email single-send marker;
- database backups under `apps/worker/.wrangler/backups/`.

## Y. Rollback

| To undo | Do |
|---|---|
| The whole batch (code) | `git checkout work/mc-overnight-002` (`215b72b`). Nothing was pushed or merged. Branch `work/mc-integration-006a` can be kept or deleted with `git branch -D` |
| One change | `git revert <commit>` from the table in §X. Example: `git revert 0be001c` removes Midnight and leaves Classic as it was |
| Demo or live-test database | Stop the Worker, then replace `apps/worker/.wrangler/state-demo2` with `apps/worker/.wrangler/backups/state-demo2-20261214-pre0004` (same for `state-live`). Migrations 0004/0005 were additive, so rollback is rarely needed; older code ignores the new tables |
| Second test account | Copy `apps/worker/.wrangler/backups/dev.vars.live-20261214-pre006a` back to `apps/worker/.dev.vars.live` |
| Resend key | Delete `apps/worker/.dev.vars.email-test` and revoke the key in the Resend dashboard |
| Container image | `docker image rm ms-trading/receipt-processor:006a-test` |

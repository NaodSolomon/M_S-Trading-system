# Work order playbook
## Scope
- One trading masterclass, one affiliate creator, one private Telegram group or channel (type to confirm).
- Regular enrollment: 3,300 ETB. Creator-referral enrollment: 3,000 ETB (300 ETB discount).
- Only Commercial Bank of Ethiopia (CBE) and Telebirr. CBE transfer channels and actual SMS formats are still to be confirmed.
- Desired flow: receipt screenshot -> reference and amount extraction -> merchant incoming SMS reconciliation -> identity-bound Telegram access.
- Affiliate report about every six hours; exact start, end, metrics and recipient to confirm.
- Target: development complete Sunday, 13 Dec 2026; client acceptance testing Monday, 14 Dec; launch Tuesday, 15 Dec. Quotation target: 30,000 ETB; commercial agreement not yet confirmed.

## Master prompt
- You are the senior coding agent for a one-campaign masterclass enrollment system. Execute only the assigned work order and its explicitly permitted dependencies. Read README, docs/requirements, docs/decisions, existing code, git status and previous reports before changes. Do not invent answered requirements or silently widen scope.
- Use only CBE and Telebirr approved channels. ETB prices are 3300 direct and 3000 creator referral; store minor units. Merchant SMS is evidence of a credit, not proof of final settlement or payer identity. Never approve on a screenshot alone or on an ambiguous claim. Keep automation disabled for any unresolved provider.
- Policy gate: do not implement non-Stars digital-goods checkout inside Telegram bots or Mini Apps. External bank-transfer enrollment is permitted only if a documented compliant design is approved; do not route around platform restrictions. No permission bypass, broad SMS scraping, banking credentials or OTP collection.
- Use private local branch work/wo-XX-short-name, no force push, merge, deployment, paid resource, production secret access, webhook change, live payment or chat mutation without explicit authorization. No real financial records or secrets in GitHub. Use synthetic fixtures; store private evidence outside repo.
- Work in small scoped commits; run applicable checks and inspect diffs. If blocked, stop affected flow, record precise blocker, owner, evidence and safe fallback; continue independent local tasks only. Never fabricate test output. Do not claim physical-device or live-provider tests from mocks.
- At completion write docs/reports/WO-XX.md with objective, changed paths, acceptance criteria PASS/FAIL/BLOCKED/NOT RUN, exact commands and results, commit SHA, security/privacy considerations, blockers, remaining work and rollback. Return concise status to project owner. Do not start the next order until authorized.

## WO-00 — Decision register and safety gates
Window: Thu 10 Dec / P0
Dependencies: None
Expected paths: docs/requirements/, docs/decisions/, docs/evidence/
### Execution prompt
- Import the questionnaire; record confirmed, proposed and unknown values separately. Record the one campaign, two providers, one affiliate and ETB prices in the scope baseline.
- Read current official Telegram digital-goods payment terms. Do not implement bank-transfer checkout in a bot or Mini App. Obtain documented confirmation of a permitted architecture; if unresolved, keep payment collection disabled and only use synthetic tests. Stars is a separate change request because ETB amounts and settlement differ.
- Define merchant consent, approved data handling/retention, supported CBE channels, actual device, reviewer, and refund rules. Record every unresolved P0 item with owner and deadline.
### Acceptance criteria
- Decision record contains sources, status, owner, timestamp and explicit go/no-go.
- No secrets or actual bank records committed. No production resources or payment flow enabled.
### Handoff
Write docs/reports/WO-00.md; stop and await approval.

## WO-01 — Repository bootstrap and development baseline
Window: Fri 11 Dec / P0
Dependencies: WO-00; local work allowed before payment approval
Expected paths: apps/, packages/, .github/, docs/
### Execution prompt
- Initialize private-project monorepo using npm workspaces; pin supported Node and npm versions; use TypeScript, Hono/grammY, Wrangler, D1 migrations, React/Vite, Vitest and Playwright. Keep Android Gradle project separate from npm workspace. Commit lockfiles after verified install.
- Add environment example with placeholder names only, strict TypeScript, lint/format, gitignore, secret-scanning checks and CI. Set up local fixtures and environment separation (local/test/prod), not production credentials.
- Create documented scripts for install, lint, typecheck, test, local D1 migrations, local dev and build; define a local-only verification command.
### Acceptance criteria
- Clean checkout can install, lint, typecheck, test and build with no real credentials.
- CI fails on secret or test failures; no deploy step enabled by default.
### Handoff
Write docs/reports/WO-01.md; stop and await approval.

## WO-02 — Android and provider feasibility spike
Window: Fri 11 Dec / P0 / critical path
Dependencies: WO-00, WO-01; client hardware and paired samples
Expected paths: apps/android-receiver/, docs/evidence/
### Execution prompt
- On actual authorized Android, test signed APK installation and permitted RECEIVE_SMS acquisition. Use legitimate OS permissions and installer support; no accessibility abuse, notification scraping, permission bypass or broad inbox harvesting. Do not request READ_SMS unless separately justified and approved.
- With merchant consent, conduct controlled real CBE and Telebirr test transfers. Compare exact provider, transaction identifiers, credited amount, currency, sender, receiving account context, direction and timing; verify whether payer binding is available.
- Test duplicate SMS, dual-SIM behavior if applicable, app background/process restart, device reboot and offline recovery. Document any unsupported provider or channel; do not infer templates from invented SMS.
### Acceptance criteria
- Evidence matrix for each provider: permission, real incoming SMS, matching reference, amount, recipient context and payer-binding status.
- If permission/reference/payer binding fails, mark automatic approval blocked; use authorized manual statement review or approved API fallback. Do not claim live verification from emulator tests.
### Handoff
Write docs/reports/WO-02.md; stop and await approval.

## WO-03 — Data model and shared contracts
Window: Fri 11 Dec / P0
Dependencies: WO-01; decisions from WO-00/02
Expected paths: packages/domain/, packages/contracts/, apps/worker/migrations/
### Execution prompt
- Create campaign, affiliate, participant (Telegram ID stored losslessly), enrollment, payment claim, incoming credit, device, entitlement, invite, join event, report run, review, audit and outbox tables. Use integer cents and UTC timestamps; render UTC+3 for client.
- Enforce one enrollment per participant/campaign, unique provider + normalized reference in the verified namespace, unique payment allocation and unique entitlement. Document reference namespace and normalization from real evidence; preserve leading zeros.
- Use explicit state transitions and atomic conditional writes/constraints for match+claim+entitlement+outbox. Reject invalid transitions; migrations must be repeatable from clean and prior schema.
### Acceptance criteria
- Concurrent claims cannot allocate one credit twice; price immutable once order is created.
- Migration tests, schema/index tests, state-machine tests; no raw SMS/receipt blobs stored by default.
### Handoff
Write docs/reports/WO-03.md; stop and await approval.

## WO-04 — Attribution, enrollment and pricing
Window: Fri 11 Dec / P0
Dependencies: WO-03; policy approval for customer-facing flow
Expected paths: apps/worker/src/enrollment/, apps/enrollment-web/
### Execution prompt
- Implement campaign-configured referral codes; default 330000 cents and affiliate 300000 cents. Bind source server-side to the authenticated participant and freeze it at order creation. Confirm first-touch policy before enabling.
- For a permitted external enrollment model, authenticate/bind Telegram identity using a server-validated short-lived single-use challenge; do not trust browser-supplied IDs. Telegram bot may manage access to independently enrolled customers only where permitted.
- Implement clear registration status, expiry and duplicate handling. No bank payment solicitation inside bot/Mini App; feature flag remains off until approved. Stars alternative needs scope approval and separate design.
### Acceptance criteria
- Valid referral gets 3000 ETB, direct gets 3300; unknown code, replay, source tampering and repeated orders tested.
- Identity binding cannot assign another user’s entitlement; unapproved customer payment flow remains disabled.
### Handoff
Write docs/reports/WO-04.md; stop and await approval.

## WO-05 — Receipt intake and local extraction
Window: Sat 12 Dec / P0
Dependencies: WO-03, WO-04; approved enrollment design
Expected paths: apps/enrollment-web/src/receipts/, packages/domain/
### Execution prompt
- For the approved external web flow, accept bounded JPEG/PNG inputs; decode QR if present and perform browser-side OCR (lazy-load Tesseract.js). Do not fetch arbitrary scanned URLs on server. Extract provider/reference/amount from real-derived synthetic fixtures.
- Allow manual reference and amount confirmation; treat OCR as untrusted hints. Validate file size/type, reference length, integer ETB amount, and malformed text; discard image after processing unless explicit evidence retention approved.
- Keep manual entry and reviewer fallback functional even if OCR fails; no expensive OCR in free Worker. Bot-only screenshot OCR requires a separately approved service/runtime and policy-compatible architecture.
### Acceptance criteria
- Android Chrome and iPhone Safari intake tested; poor-quality and manipulated images never confer payment approval.
- Reference/amount extraction fixtures cover CBE and Telebirr; manual correction and invalid file tests pass.
### Handoff
Write docs/reports/WO-05.md; stop and await approval.

## WO-06 — Lightweight Android SMS receiver
Window: Sat 12 Dec / P0
Dependencies: WO-02 pass for supported providers; WO-03
Expected paths: apps/android-receiver/
### Execution prompt
- Implement minimal Kotlin app with receiver for new authorized SMS, multipart assembly, provider allowlist, strict credit parser and sender/account context. Ignore OTPs, debits, unrelated messages and unsupported templates; never upload raw inbox.
- Use secure device pairing, Android Keystore-backed secret, private encrypted/minimized queue, bounded retries and WorkManager/network recovery. Show permission, pairing, last sync and pending queue status. No silent permission bypass.
- Create versioned parser fixtures derived from approved samples; unknown templates become review events without collecting unrelated messages. Sign test APK; record build hash, install steps, device versions and limitations.
### Acceptance criteria
- Real CBE and Telebirr test credits detected if each passed spike; unrelated/OTP/debit fixtures ignored.
- Offline queue, duplicate delivery, restart and revoked permission tested; no raw sensitive data in logs.
### Handoff
Write docs/reports/WO-06.md; stop and await approval.

## WO-07 — Authenticated device sync and health
Window: Sat 12 Dec / P0
Dependencies: WO-03, WO-06 contract
Expected paths: apps/worker/src/device/, packages/contracts/
### Execution prompt
- Implement HTTPS device enrollment with one-time pairing, credential rotation/revocation, per-device identity and authenticated events (e.g. HMAC over canonical body, nonce and timestamp). Store replay identifiers; handle offline event age independently of request freshness.
- Validate strict schema, merchant/provider allowlist, credit direction, timestamp, rate and size. Deduplicate by stable event ID and credit reference; return deterministic acknowledgement to allow safe retry.
- Expose admin-only last heartbeat, last valid credit and queue/permission status; treat silence as unknown, not evidence of nonpayment. Separate device secrets from bot and admin secrets.
### Acceptance criteria
- Tampered, expired, revoked, replayed and duplicate requests tested; identical retries do not create new credits.
- Heartbeat/health visible without exposing transaction details; device credential never logged.
### Handoff
Write docs/reports/WO-07.md; stop and await approval.

## WO-08 — Payment reconciliation and exception review
Window: Sat 12 Dec / P0
Dependencies: WO-03, WO-05, WO-07; provider evidence
Expected paths: apps/worker/src/payments/, packages/domain/
### Execution prompt
- Match exact approved provider, reference, expected amount, currency, credit status, authorized receiving account context and permitted time window; require verified payer ownership evidence or authorized reviewer confirmation. An SMS match alone is not final bank settlement evidence.
- Handle receipt-first and SMS-first flows idempotently. Reserve credit, approve entitlement and enqueue access notification atomically; reject duplicate allocation. No fuzzy reference match or automatic over/underpayment acceptance.
- Provide review queues for wrong account, insufficient data, ambiguous ownership, duplicates, stale credits, reversals, device outage and refunds. Require reviewer reason and authoritative merchant evidence before manual approval.
### Acceptance criteria
- Positive and negative cases for both providers; concurrent claim race, forged receipt, stolen genuine reference, reversals, offline and delayed SMS covered.
- Unconfirmed or ambiguous cases never create entitlement; all overrides audited.
### Handoff
Write docs/reports/WO-08.md; stop and await approval.

## WO-09 — Identity-bound Telegram admission
Window: Sun 13 Dec / P0
Dependencies: WO-03, WO-08; test bot/chat available
Expected paths: apps/worker/src/telegram/, apps/worker/src/access/
### Execution prompt
- Use bot-created expiring join-request links with creates_join_request=true; do not combine with member_limit. Store intended Telegram user ID, chat ID, entitlement and link identifier. Verify all fields on join request before approval; decline mismatches.
- Use authenticated webhook secret and deduplicate update IDs. Revoke link after successful admission, handle retries and ambiguous external API outcomes without granting extra entitlements. Reissue only for the rightful eligible account per policy.
- Check bot admin permissions and chat configuration. Document revocation of uncontrolled invite links by owner; track actual joins separately from payment/access issued and handle refund/removal rules.
### Acceptance criteria
- Forwarded link cannot admit another identity in real test chat; approved user joins, link revoked, expired/refunded cases denied.
- Test retry, duplicate webhook, wrong chat, bot permission loss and already-joined user. No production chat changes without approval.
### Handoff
Write docs/reports/WO-09.md; stop and await approval.

## WO-10 — Affiliate reports and scheduled jobs
Window: Sun 13 Dec / P0
Dependencies: WO-03, WO-09 contracts; recipient confirmed
Expected paths: apps/worker/src/reports/, apps/worker/src/jobs/
### Execution prompt
- Generate referral-only aggregate counts for distinct registrations, confirmed payments, actual joins, pending and approved optional revenue/discounts; define period [start,end) and cumulative metrics. Separate refunds and manual adjustments.
- Use configurable six-hour intervals; provisional 00/06/12/18 Addis Ababa equals 21/03/09/15 UTC. Use durable report-run key per campaign/affiliate/window, indexed queries and outbox retry. Detect ambiguous Telegram send outcomes; avoid claiming exactly-once external delivery.
- Restrict recipient to confirmed creator chat ID who has started bot. Provide admin report preview, catch-up and failure alert; no payer data or bank reference included.
### Acceptance criteria
- Timezone boundaries, retries, empty windows, late payments, refunds and campaign stop tested.
- Unauthorized recipients get no report; live test delivery with synthetic aggregates; manual retry documented.
### Handoff
Write docs/reports/WO-10.md; stop and await approval.

## WO-11 — Admin controls and privacy
Window: Sun 13 Dec / P0
Dependencies: WO-08 to WO-10 contracts
Expected paths: apps/worker/src/admin/, docs/runbooks/
### Execution prompt
- Implement admin-only stats, pending/review/search, approve/reject with reason, pause/resume, device health, export and report controls. Numeric allowlist and role checks on every action, including callbacks; default deny.
- Expose only minimized data; mask sensitive identifiers where feasible. Export only to approved admins, prevent CSV formula injection, and define retention/deletion jobs and backups per approved policy.
- Add support instructions, operational alerts, audit records, rate limiting, secret management, consent/privacy notice and explicit disabled states for blocked providers. No separate dashboard, automated refunds or additional campaigns.
### Acceptance criteria
- Non-admin cannot invoke controls; override reason and actor required; audit and retention tested.
- Secrets absent from source/logs; data export and pause behavior verified.
### Handoff
Write docs/reports/WO-11.md; stop and await approval.

## WO-12 — Integrated QA and release candidate
Window: Sun 13 Dec / P0
Dependencies: WO-01 to WO-11
Expected paths: tests/, docs/evidence/, docs/releases/
### Execution prompt
- Run clean install, lint, typecheck, migrations, unit/integration/browser tests and Android build/test. Run synthetic end-to-end direct and affiliate flows, failure cases, duplicate races, replay, forged screenshot, device outage and identity-bound access.
- Budget Worker/D1 request, CPU, rows and scheduling usage using realistic campaign traffic. Check free-tier limits and no auto-paid upgrade. Test offline/retry, backup/restore and webhook failure recovery.
- Produce release candidate commit/tag locally, dependency audit and severity-ranked defect register. Identify real tests still outstanding. Freeze scope; do not label mocked tests live or production-ready.
### Acceptance criteria
- No open critical/high security or payment correctness defects for enabled flows.
- All evidence linked by commit, fixture and test command; report actual counts and skipped tests; candidate rollback path documented.
### Handoff
Write docs/reports/WO-12.md; stop and await approval.

## WO-13 — Monday client acceptance and controlled deployment
Window: Mon 14 Dec / P0
Dependencies: WO-12; all P0 approvals and client access
Expected paths: docs/evidence/, docs/runbooks/, docs/releases/
### Execution prompt
- Use client-owned approved Cloudflare resources and private test bot/chat first. Configure secrets via platform secret stores; verify D1 migrations, HTTPS webhook secret, bot permissions, Android signing and enrollment. No real credentials in source.
- Conduct real controlled payments with CBE and Telebirr at available representative amounts, both direct/affiliate pricing, screenshot/manual entry, SMS-first/receipt-first, wrong/duplicate claims, live Android and iPhone intake, forwarded link denial, correct join, scheduled report and manual review.
- Obtain written client acceptance or explicitly disable failed functions/providers. Deploy production only after owner authorizes; backup, record release SHA/config version, test smoke, pause and rollback. Never reset live DB or remove unrelated webhooks/chats.
### Acceptance criteria
- Signed acceptance matrix distinguishes LIVE PASS, FAIL, NOT RUN and BLOCKED; every enabled provider validated on actual device.
- Launch readiness requires policy, privacy, device, payer binding/review, access security and operational gates; production approval recorded.
### Handoff
Write docs/reports/WO-13.md; stop and await approval.

## WO-14 — Tuesday launch support and handover
Window: Tue 15 Dec / P0
Dependencies: WO-13 go decision
Expected paths: docs/runbooks/, docs/releases/
### Execution prompt
- Provide client handover: install/activate receiver, health checks, manual verification, support contacts, report interpretation, incident response and safe pause/recovery. Explain SMS reconciliation versus bank settlement.
- Confirm signing key ownership, admin access, credentials rotation, production account ownership and agreed retention/export. Deliver release hash, known limitations, test evidence and change-request process.
- Observe authorized launch smoke checks and queue/health metrics; stop automatic approvals if source integrity or matching fails. Use manual merchant confirmation where policy permits. Do not promise uptime or unapproved extended support.
### Acceptance criteria
- Client can operate, pause, review and restore without developer secrets; launch status documented.
- Final report distinguishes delivered, deferred and blocked; maintenance and warranty responsibilities recorded.
### Handoff
Write docs/reports/WO-14.md; stop and await approval.

## Official sources (checked 2026-12-10)
- Telegram digital goods and Stars: https://core.telegram.org/bots/payments-stars
- Telegram Bot API (join requests, webhook, invite management): https://core.telegram.org/bots/api
- Android restricted SMS permission: https://developer.android.com/reference/android/Manifest.permission#RECEIVE_SMS
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare D1 limits: https://developers.cloudflare.com/d1/platform/limits/
- Cloudflare Cron Triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/

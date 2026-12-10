# Launch-first execution addendum — Masterclass enrollment

**Target:** release candidate Sunday 13 December 2026; live acceptance Monday 14 December; launch Tuesday 15 December. This addendum revises execution order, batching and launch scope of the existing work orders; it does not authorize production deployment or remove their payment, privacy, platform or device safety gates.

## Agent instruction
Read the existing MASTER-PROMPT.md, WO-00 through WO-14, repository README, decisions and current git status. Use this addendum to prioritize one working vertical slice over completeness or polish. Do not reinitialize the existing repository, overwrite user work or build speculative infrastructure. Execute only the batch the owner authorizes. Make small local commits at logical checkpoints; return one concise batch report with actual commands, results, commit SHA(s), live-vs-synthetic evidence, blockers and remaining tasks. No push, merge, live payment, production secret access, deployment or chat mutation without explicit permission. Continue independent local tasks when an external dependency is blocked. Keep non-approved payment flows disabled; client acceptance of platform risk is not evidence of platform permission.

## Batch A — Foundation and feasibility (WO-00, WO-01, WO-02; begin WO-03)
- Inspect the existing project and establish only the minimal Worker, D1 migration, bot adapter, Android build skeleton and repeatable local test command. Reuse verified existing code where appropriate and authorized.
- In parallel, prepare a minimal signed Android test APK and instructions to test permitted incoming SMS reception on the actual merchant phone. Obtain authorized paired CBE and Telebirr receipt/SMS samples; establish supported credit templates, reference namespace, amount, recipient context and payer ownership evidence. Never invent a live result or bypass permissions. Keep real data outside Git.
- Record only launch-blocking decisions and defaults, including campaign times, receiving accounts, authorized admin/creator identities, approved payment architecture, privacy and refund handling. List unanswered items and owners; do not wait on unrelated questions.
- Build a minimal schema for enrollment, claims, incoming credits, entitlements, invites, joins and audit/report bookkeeping. Use integer ETB minor units, immutable prices, uniqueness and atomic allocation. Additional tables only if needed for the launch invariants.
- Exit: local skeleton runs; documented per-provider live PASS/FAIL/BLOCKED; actual device test separated from simulated results. If SMS access or binding is unavailable, continue the manual review path and disable auto-approval for affected providers.

## Batch B — End-to-end enrollment and access (WO-03, WO-04, minimal WO-05, WO-08, WO-09, minimum WO-11)
- Implement one campaign, one affiliate, one private chat, CBE and Telebirr only. Direct price 330000 minor units; affiliate price 300000. Lock attribution at order creation. Validate identity server-side.
- In the approved enrollment architecture, accept reference and amount by manual entry/confirmation and provide receipt submission if authorized. No OCR dependency for the first working slice. Keep screenshots untrusted; store only minimum data required for approved review.
- Create a pending claim and admin-only review/approve/reject action. Require actual bank/merchant evidence and payer ownership confirmation, not an unchecked screenshot. Audit all decisions. Ensure concurrent/repeated submissions cannot allocate the same payment twice.
- After approval issue an expiring identity-bound join-request link; approve only the correct Telegram user/chat/entitlement, reject other accounts and revoke the link after success. Separate paid, invitation issued and joined states. Support safe retries.
- Prove a synthetic vertical slice for both referral and direct enrollment and a negative duplicate/wrong-account/forwarded-link case. Use a real test chat only when authorized. Keep live payment collection disabled unless approved.
- Exit: working enrollment-to-admission path with manual verification; no production claims based on mocked tests.

## Batch C — Automation and reporting (WO-05, WO-06, WO-07, WO-08, WO-10, remaining essential WO-11)
- Add Android receiver only for proven SMS providers: legitimate permissions, minimal allowed credit parsing, durable bounded offline queue, HTTPS authenticated device events, deduplication, last-sync status. Protect credentials with Android Keystore; filter unrelated messages, OTPs and debits. Use an authenticated provisioned device credential and documented revocation; no elaborate pairing UI required.
- Integrate exact payment matching for receipt-first and SMS-first paths. Do not auto-approve ambiguous payer ownership, incorrect amounts, unsupported templates, stale/reversed credits or unconfirmed recipients. Keep manual review available.
- Add QR/OCR on device/browser in the approved flow with manual correction. If OCR reliability or runtime is a blocker, ship manual reference entry and defer OCR rather than weaken verification. Do not run heavy OCR in the free Worker.
- Add affiliate-only distinct registration, paid and joined counts, six-hour schedule (Africa/Addis_Ababa), cumulative totals, manual report trigger, durable period key and retry handling. No personal payment data in affiliate reports.
- Keep admin controls limited to pending/review, approve/reject, stats/report, pause/resume, device status and a safe export or equivalent recovery procedure. Test authorization on every command/callback.
- Exit: each available automation works independently; manual fallback survives outages; disabled functions clearly indicated.

## Batch D — Release freeze and acceptance (WO-12, WO-13, WO-14)
- Freeze features Sunday. Run clean build, migrations, focused regression and Android APK build; record release SHA, configuration, backup and rollback. No critical payment/access/security correctness defects in enabled flows.
- Monday: authorized real CBE and Telebirr paired tests; direct/referral prices; duplicate/underpaid/wrong-recipient/stolen receipt rejection; offline/delayed SMS; real Android receiver and iPhone/Android customer intake; wrong-account forwarded invite refusal; successful join; affiliate report; admin fallback and pause. Use representative payment amounts as approved by client.
- Record pass/fail/not run per provider and feature. Failed automation is disabled, not silently accepted. Deploy only after documented platform and client authorization; if no safe and permitted launch route exists, report no-go. Provide APK, installation and recovery steps, operator handover and defect list.

## Non-negotiable launch invariants
Authentication and admin authorization; HTTPS and secret handling; narrowly scoped SMS consent; exact amounts and approved account/provider context; payer binding or manual evidence; atomic duplicate prevention; identity-bound access; audit of overrides; safe retries; explicit pending/error states; privacy and a recoverable payment record. These are minimum functionality, not future optimization.

## Defer until after launch
Advanced OCR and automated template detection; polished admin UI; multi-campaign/multi-merchant architecture; general-purpose role management; native customer apps; extensive analytics; comprehensive load benchmarking; elaborate CI/CD, broad browser/device matrices, advanced observability and database performance tuning beyond necessary constraints/indexes. Keep a backlog with IDs and known limitations. Do not defer tests of core money and access invariants, a usable recovery/export path, or actual device feasibility.

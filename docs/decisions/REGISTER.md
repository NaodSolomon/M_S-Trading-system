# Decision register

Updated 2026-12-15 (MC-INTEGRATION-007C; earlier 2026-12-14 MC-INTEGRATION-006B, first updated 2026-12-10). Status values: CONFIRMED · PROPOSED (provisional default in code, needs client sign-off) · OPEN · BLOCKED.
Overall go/no-go for collecting real payments: **NO-GO** (D01, D04, D05 blocked). Local synthetic development: GO (owner authorization MC-OVERNIGHT-001).

## Consolidated outstanding decisions (MC-OVERNIGHT-002, 2026-12-13)

One list of everything still waiting on the owner or client. **Recommendations are the developer's, not decisions**: nothing below is approved until the owner says so. Status: OPEN (waiting), BLOCKED (waiting on evidence or access), PROVISIONAL (a default is in code but not approved).

| ID | Decision | Status | Current default in code | Recommendation |
|---|---|---|---|---|
| D-01 | Influencer 1 name | OPEN | Placeholder "Influencer 1" | Supply the public name to use on the dashboard and in the email header. |
| D-02 | Influencer 1 email address | OPEN | Unset; real delivery fails closed | Supply it with the influencer's written consent to receive daily figures. |
| D-03 | Influencer 2 name | OPEN | Placeholder button label | Supply the exact label customers should see (both languages if it differs). |
| D-04 | Official masterclass name | OPEN | "Trading Masterclass" placeholder | — |
| D-05 | Course description | OPEN | Generic text, no curriculum/dates/instructor claims | Client-written, no return or profit promises. |
| D-06 | Support contact | OPEN | Placeholder in the bot's Support message | A Telegram username monitored daily. |
| D-07 | Approved payment wording | OPEN | Payment flow off (`PAYMENT_FLOW_ENABLED=false`) | Decide together with D-24. |
| D-08 | Licensed logo | BLOCKED (MC-BRAND-001) | Watermarked preview, local use only | Buy the licence or supply the original artwork. |
| D-09 | Production email provider | **CONFIRMED (owner, 006A): Resend Free** | Resend adapter built; real sending off in every environment; one authorized test email sent 2026-12-14 | Production sending still needs D-10 and owner authorization. |
| D-10 | Email sender identity | OPEN (test used Resend's shared `onboarding@resend.dev`, which can only reach the account owner) | `EMAIL_FROM` unset | A subdomain such as `mail.<client domain>` verified with SPF and DKIM; needs a domain. |
| D-11 | Production receipt-processor hosting | **CONFIRMED (owner, 006A): OVHcloud VPS-1, Ubuntu x86-64**; nothing purchased | Container built and tested locally | Procedure: `docs/runbooks/ovhcloud-vps-deployment.md`. Checkout total, backup fee and account checks still unverified (§7 of the cost analysis). |
| D-12 | Genuine matched CBE evidence | BLOCKED | CBE auto-match off; no real template active | At least 3 matched pairs (customer receipt + merchant SMS) into `private-evidence/`. |
| D-13 | Genuine matched telebirr evidence | BLOCKED | telebirr auto-match off | Same as D-12. |
| D-14 | telebirr incoming sender verification | BLOCKED | Candidate `127` not active | Confirm from a real incoming-credit SMS on the merchant phone. |
| D-15 | Merchant receiving-account configuration | OPEN | No account suffix configured | Supply the last digits of the receiving CBE account and telebirr number. |
| D-16 | Payer ownership verification | BLOCKED | Every match goes to manual review | Keep manual review until a payer check exists (SEC-07). 006A options R1–R5 in `docs/evidence/mc-integration-006a/financial-integrity/README.md` (R1 recommended for launch: automatic matching off, reviewer checks payer name). Not adopted. |
| D-17 | CBE reference resolution or manual fallback | OPEN | Opaque CBE SMS credits stored unresolved and reviewed manually (MC-PAY-001) | Approve manual fallback for launch. |
| D-18 | Underpayment and overpayment handling | PROVISIONAL | Receipt amount must equal the fee before a claim is sent | Keep exact match; handle differences by support. |
| D-19 | Receipt-result retention | PROVISIONAL | 7 days, then deleted; claims and audit kept | Approve 7 days. |
| D-20 | Privacy disclosure | PROVISIONAL | Bot says receipts are read by the system to extract payment details | Client to approve wording (MC-PRIV-002). |
| D-21 | Second Telegram test participant | **CONFIRMED (owner, 006A): 1418141322, ordinary customer** | Allowlisted in the git-ignored `.dev.vars.live` only; no admin or dashboard rights | Live two-account tests still need a session with the owner. |
| D-22 | Client dashboard administrator | OPEN | Only the owner's admin ID | Supply the client's Telegram user ID. |
| D-23 | Removing already-admitted members after revocation | OPEN (MC-ACCESS-001) | Manual removal by chat owner | Decide policy; automatic removal is optional. |
| D-24 | Payment architecture under Telegram's rules | BLOCKED (D01) | Payment flow off | Get advice before any live payment. |
| D-25 | Applying the ten-command BotFather menu | OPEN | Menu unchanged | Approve the menu in the localization document, Part B. |
| D-26 | Production release authorization | BLOCKED (D10) | Nothing deployed | After live, phone and genuine-payment acceptance. |
| D-27 | Approval of the redesigned Android receiver screen (WO-081) | OPEN | New design installed on the emulator | Review with founder manual C-03. |
| D-28 | Approval of the redesigned dashboard (WO-082) | OPEN | New design | Review with founder manual sections D and E. |
| D-29 | Proposed EN/AM texts P01–P29 (35 entries) | OPEN (MC-L10N-001) | Shown to customers in local tests | Review `docs/handoff/MS_Trading_Localization_Approval.docx`. |

## MC-INTEGRATION-006A decisions (2026-12-14)

| ID | Decision | Status | Evidence |
|---|---|---|---|
| D-30 | Customer enrollment website permanently retired from every environment (supersedes D28's "kept inactive"): code removed from the active Worker, kept only in Git history | CONFIRMED (owner) | `f1f0ae5`; ISSUES MC-WEB-001 |
| D-31 | Production infrastructure: Cloudflare Workers Paid + D1, OVHcloud VPS-1 (receipt processor), Resend Free; budget $15/month, $45 for the first 3 months; nothing purchased or deployed | CONFIRMED (owner); prices PROVISIONAL until checkout | `docs/runbooks/production-deployment.md`, `ovhcloud-vps-deployment.md`; cost analysis §7 (≈ $10.85/month estimated) |
| D-32 | WO-109 (new receipt screenshot/PDF fixtures) and WO-110 (expanded OCR/PDF/QR acceptance) | **DEFERRED BY OWNER** (not failed, not completed) | `docs/runbooks/receipt-acceptance-testing.md` |
| D-33 | Classic stays the default dashboard theme; Midnight is an alternative saved per browser | CONFIRMED (owner asked to keep Classic) / Midnight look PROVISIONAL (owner review) | `docs/design/analytics-midnight-theme.md` |
| D-34 | Midnight palette (near-black surfaces, warm gold accent #d6ac55, chart series #c0923a) is developer-chosen (the supplied logo is monochrome and brand-info names no colours); deliberately unlike the reference image's cyan/violet | PROVISIONAL (not the client's final brand colours) | same |
| D-35 | Midnight uses a temporary "M_S" text mark until a licensed dark-mode logo is supplied | PROVISIONAL (MC-BRAND-002) | same |
| D-36 | Receipt queue: jobs wait up to 10 min while the processor is polling; 3 min while it is down | PROVISIONAL (developer; confirm the customer wait) | MC-REC-004 |

## MC-INTEGRATION-006B decisions (2026-12-14)

| ID | Decision | Status | Evidence |
|---|---|---|---|
| D-37 | Receipt processor retries transient Worker/network failures after a fixed 4 s (from the end of the failed attempt); no exponential backoff, no give-up count | **CONFIRMED (owner)** | `poller.mjs`, MC-REC-005 |
| D-38 | Rejected processor token (401/403): stop polling, stay up reporting `configuration_error` on `/health` (no container restart loop); `--once` exits 1 | PROVISIONAL (developer) | `poller.mjs` |
| D-39 | 429 waits for Retry-After, clamped to 4 s .. 5 min | PROVISIONAL (developer) | `poller.mjs` |
| D-40 | The Worker refuses a receipt result whose lease has expired, even if nobody re-leased the job yet | CONFIRMED (developer; safety, follows WO-120) | `apps/worker/src/receipts/index.ts` |
| D-41 | Two different FT references in one receipt, or a QR naming another provider, are a conflict the customer must correct | CONFIRMED (developer; follows WO-124 "no silent selection") | MC-REC-007 |
| D-42 | Midnight dashboard refinement deferred; Classic stays default (D-33) | **CONFIRMED (owner)** | — |
| D-43 | Queue wait limits (D-36: 10 min busy / 3 min down) unchanged in 006B; no new customer "keep waiting" choice added | PROVISIONAL (owner to approve limits) | `queue-regression-results.md` |
| D-44 | R1-R5 payer-ownership options reviewed again; none adopted; automatic genuine matching stays off; manual review stays | BLOCKED on owner (D-16) | `financial-integrity-results.md` |

## MC-INTEGRATION-006C decisions (2026-12-14)

| ID | Decision | Status | Evidence |
|---|---|---|---|
| D-45 | The interactive QA harness's reviewer is a deterministic stand-in for the authorized human, used only in the isolated harness; it is not a production policy and does not enable automatic matching | CONFIRMED (developer; contract §2) | `tests/qa/policy.ts`, `docs/runbooks/interactive-receipt-qa.md` |
| D-46 | Fictional references are typed without hyphens on both the claim and the device-event side, in the harness only; production reference normalization (D02/D03) is unchanged | CONFIRMED (developer; test boundary) | MC-QA-001 |
| D-47 | Reader: when the first OCR pass misses the reference or amount, one extra single-column pass (PSM 4) runs; the reading with more fields wins | CONFIRMED (developer; regression 0 incorrect unflagged) | MC-REC-006 |
| D-48 | "Principal" counts as a principal-amount label | CONFIRMED (developer) | MC-REC-009 |
| D-49 | A claim with no trusted evidence stays pending until the configured expiry (harness: the manifest's eligibility end); a missing ledger record is never treated as proof of non-payment | CONFIRMED (contract §2); production expiry policy still **PROVISIONAL (owner)** | `review()` |

## Implementation decisions (developer, MC-OVERNIGHT-002)
| ID | Decision | Rationale |
|---|---|---|
| I-ON2-01 | Receiver overall status is computed by a pure rule (`ReceiverStatus.kt`) with fixed precedence; "stale" after 30 minutes without a server reply | Testable without a phone; same 30-minute threshold as the dashboard. |
| I-ON2-02 | Sync state on the phone changes only after a real server reply (MC-AND-004) | A historical timestamp must never read as "connected". |
| I-ON2-03 | OCR references with look-alike characters are flagged, never auto-corrected | Changing characters could make a wrong reference match someone else's payment. |
| I-ON2-04 | Processor pixel limit 25 MP, reader heap 384 MB, child recycled above 450 MB | Measured: a 39.6 MP image peaked at 645 MB; 2 GB host recommended, 1 GB workable with these limits. |
| I-ON2-05 | Email adapter for Resend, off unless `EMAIL_MODE=resend` and a valid sender and key are set; unknown outcomes are not resent automatically | Fail closed; avoid duplicate emails. |
| I-ON2-06 | Localization catalogues are generated from code and checked in `npm run verify` | They had drifted (MC-L10N-002). |

## Confirmed scope (from scope.md / questionnaire header)
One campaign, one affiliate creator, one private Telegram chat, CBE + Telebirr only, ETB 3,300 direct / 3,000 referral (330000 / 300000 minor units), ~6-hourly affiliate report, target RC Sun 13 Dec, acceptance Mon 14 Dec, launch Tue 15 Dec.

## Launch-blocking decisions
| ID | Decision | Status | Default in code | Owner | Needed by | Evidence / source |
|---|---|---|---|---|---|---|
| D01 | Permitted payment architecture (Telegram digital-goods rules; Q47/Q48/Q64) | BLOCKED | `PAYMENT_FLOW_ENABLED=false`: web enrollment + claim endpoints refuse requests. Bot never solicits payment or shows bank details; it only binds identity, admits to chat and reports. | Client + developer | Fri 11 Dec | https://core.telegram.org/bots/payments-stars (checked 2026-12-10 per PLAYBOOK). Owner's acceptance of platform risk is not platform permission. |
| D02 | CBE channels, receiving account, SMS template, reference namespace (Q09–Q16) | OPEN | CBE auto-match off (`AUTO_MATCH_CBE_ENABLED=false`); no CBE template allowlisted; reference normalization provisional (trim, remove spaces, uppercase, keep leading zeros, reject other chars). | Client | Fri 11 Dec | No paired samples yet. |
| D03 | Telebirr wallet type, SMS template, ID format (Q17–Q24) | OPEN | Telebirr auto-match off; no template allowlisted. | Client | Fri 11 Dec | No paired samples yet. |
| D04 | Merchant device + RECEIVE_SMS feasibility (Q25–Q32) | BLOCKED | Receiver app built with empty production parser allowlist. | Client (device) / developer | Fri 11 Dec | No physical device; agent machine has no Android SDK (G: drive missing). See docs/evidence/device-feasibility-checklist.md. |
| D05 | Payer binding / who confirms ownership (Q34, Q38) | BLOCKED | Every match goes to manual review unless claim and credit carry the same payer hint AND template is verified AND auto-match enabled. Receipt-visible data alone is weak binding; recommend manual review for launch. | Client | Sat 12 Dec | — |
| D06 | Retention, consent, privacy notice (Q57–Q59) | OPEN | Screenshots never leave the browser; no raw SMS stored; nonces/auth replays purged after 1 day; financial records retained until policy set. | Client | Sat 12 Dec | — |
| D07 | Chat type/ownership, bot admin, admin IDs (Q03, Q41–Q46) | OPEN | Admins from `ADMIN_TELEGRAM_IDS` only (empty = nobody). Join-request links expire 24 h, single identity, revoked after admission. | Client | Sat 12 Dec | — |
| D08 | Attribution and report window (Q05, Q49–Q54) | SUPERSEDED by D11–D16 (2026-12-12) | First-touch, frozen at enrollment creation; unknown code rejected (user may retry without code). Reports at 00/06/12/18 Addis (21/03/09/15 UTC), counts only, no revenue. Recipient = `affiliates.report_chat_id`. | Client | Sat 12 Dec | — |
| D09 | Commercial and handover terms (Q61, Q63) | PROPOSED | — | Client | Fri 11 Dec | — |
| D10 | Production release | BLOCKED | No deploy script; `wrangler.jsonc` has no account/routes; `TELEGRAM_MODE=disabled`. | Client | Mon 14 Dec | — |

## Implementation decisions (developer, MC-OVERNIGHT-001)
| ID | Decision | Rationale |
|---|---|---|
| I01 | Web identity via Telegram Login Widget, verified server-side (HMAC with bot token), `auth_date` ≤ 10 min, each hash single-use. Browser receives an HttpOnly SameSite=Strict key cookie. | Server-validated, short-lived, single-use; browser-supplied IDs never trusted. Needs domain set in BotFather (WO-13). |
| I02 | Device auth: ECDSA P-256 key generated in Android Keystore (non-exportable); server stores only the public key. Requests signed over method, path, timestamp, nonce, body hash; ±5 min freshness, nonce replay table. One-time 8-char pairing code (15 min) from admin `/paircode`. | Device secret never leaves hardware; DB leak cannot forge events. |
| I03 | Plain `fetch` Telegram client (modes disabled/mock/live) instead of grammY. | ~7 Bot API methods used; fewer deps. |
| I04 | Admin UI = bot commands with numeric allowlist; no web dashboard. | Scope exclusion "full admin dashboard". |
| I05 | Enrollment page = single static HTML served by the Worker, not React/Vite. | Minimal first slice; React adds a build for one form. |
| I06 | Receipt extraction = on-device QR (BarcodeDetector) + manual entry; Tesseract OCR deferred. | Addendum: no OCR dependency for first slice; avoids third-party script on payment page. |
| I07 | Atomicity via D1 `batch()` (transaction) + DB triggers guarding allocation and state transitions. | D1 has no interactive transactions; constraints hold even if app logic races. |

## Implementation decisions (developer, MC-INTEGRATION-003)
| ID | Decision | Rationale |
|---|---|---|
| I08 | Receiver sync retries are scheduled by the worker: 10 s, 20 s, 40 s, then every 60 s for 60 failures (~1 h), then only the 15-min periodic sync. One lock serialises periodic and one-time syncs. No foreground service. | WorkManager backoff cannot be capped (measured 300 s recovery). Bounded battery/network cost; respects background limits. |
| I09 | Local live Telegram tests use long polling through `scripts/telegram-bridge.mjs`, which POSTs each update to the Worker's normal `/telegram/webhook` with the secret header. | No tunnel or public exposure; reuses the Worker's authentication, update_id dedupe and logic. |
| I10 | Live tests run on a second Worker (`npm run dev:live`, :8788) with its own database (`.wrangler/state-live`) and git-ignored `.dev.vars.live` overrides layered on `.dev.vars`. | Keeps the mock demo database and the token file untouched; synthetic test entitlements isolated. |
| I11 | The bot issues no inline buttons; callback queries are answered but never acted on. Forwarded messages, bot senders and group/channel messages are never executed. | Removes callback-data and forwarding escalation paths at the source. |
| I12 | Bot deep link `?start=ref_CODE` only forwards a recognised active code into the enrollment page URL; price and attribution are still fixed server-side at web enrollment. | Customers cannot change price or attribution through the bot. |
| I13 | Brand derivatives are crops of the supplied logo centred on white, generated by a PowerShell script with no extra tools; web images embedded in the Worker. | No redesign, no new dependency; works in workerd and Node tests. |

## Marketing, analytics and reporting decisions (MC-INTEGRATION-004, 2026-12-12)
D08 is **superseded** by D11–D16. The 6-hourly Telegram affiliate report has been removed and replaced by one daily email for Influencer 1.

| ID | Decision | Status | Default in code | Owner | Evidence |
|---|---|---|---|---|---|
| D11 | First-touch attribution; categories: influencer1 link, influencer1 self-reported, influencer2, client ads, organic, other, unclassified, legacy | First touch kept; **category list superseded by D21** | `recordFirstTouch` + trigger `participants_first_touch`; only an audited admin correction changes it | Client | `docs/architecture/marketing-attribution.md` |
| D12 | Discount eligibility: Influencer 1 link, Influencer 1 self-reported and Influencer 2 get 300 ETB off (3,000 ETB); all others 3,300 ETB | **Superseded by D21/D22** | `DISCOUNT_CATEGORIES` default; two prices only, so no stacking | Client | same |
| D13 | Self-reported acquisition is never commission evidence; no commission is calculated | PROPOSED | only `influencer1_link` carries an affiliate id | Client | same; no agreement supplied |
| D14 | An attribution correction never changes the price of an existing enrollment (`price_effect` recorded) | PROPOSED | `/correct_source` | Client | same |
| D15 | Daily Influencer 1 report covers the previous completed Addis day, sent at 00:05 EAT (21:05 UTC); immutable snapshots; Influencer 2 gets no email | PROPOSED | cron `5 21 * * *`; `REPORT_DELAY_MINUTES=5` | Client | `docs/architecture/daily-influencer-reporting.md` |
| D16 | Email delivery stays mock until a provider, a verified sender and the recipient are approved | CONFIRMED (owner instruction) | `EMAIL_MODE` unset/`mock`; other values deliver nothing | Owner | same |
| D17 | Client dashboard is read-only, served by the Worker, signed in by a single-use bot link; viewers are `ADMIN_TELEGRAM_IDS` + `DASHBOARD_VIEWER_IDS`; influencers have no dashboard access | PROPOSED | `/dashboard` | Client | `docs/runbooks/client-dashboard.md` |
| D18 | CBE credits without an FT reference are stored under a placeholder and only linked by an admin with a reason; never auto-matched; no reference is derived from the receipt token; no receipt URL is fetched | CONFIRMED (owner instruction) | `RCPTX…` placeholder; `/link_credit` | Owner | `docs/research/cbe-receipt-resolution.md` |
| D19 | Removing an already-joined member after a refund or revocation | OPEN (Q40) | manual chat-owner action | Client | MC-ACCESS-001 |
| D20 | Allow a **test-only** receiver build with the development templates on the owner's phone for AND-16A credit capture | OPEN | not built; development templates unreferenced by the app | Owner | `docs/runbooks/physical-device-testing.md` |

## Implementation decisions (developer, MC-INTEGRATION-004)
| ID | Decision | Rationale |
|---|---|---|
| I14 | Analytics are computed from canonical records with one row per entity, then aggregated in a pure function; no separate event table | No double counting from replays or retries; easy to verify against hand calculations. Shortcut: whole campaign loaded per request (fine to about 50k rows) |
| I15 | Period activity and acquisition cohort are separate views; every conversion rate uses the cohort | Avoids rates with numerator and denominator from different periods |
| I16 | Questionnaire buttons are the only callbacks acted on: single-use 12-character nonce bound to user and campaign, 2 h TTL, private chat only | Narrow replacement for I11's "no callbacks", without enabling arbitrary callback actions |
| I17 | Receipt OCR (tesseract.js), PDF text (pdf.js) and QR (jsQR) run in the browser from self-hosted files; nothing is uploaded; results are suggestions the customer edits | No third-party OCR; no automatic approval; small Worker bundle (libraries not in it). Supersedes I06's deferral |
| I18 | Report delivery records `simulated` for the mock transport, never `sent`; unknown outcomes become `ambiguous` and are never retried automatically | Mock results can't be mistaken for real deliveries; avoids duplicate emails |
| I19 | Demo and analytics checks run on a separate local Worker (`npm run dev:demo`, port 8789, fake example config; database `.wrangler/state-demo2` since MC-INTEGRATION-005A, the old `state-demo` left untouched) | Never touches the owner's 8787 Worker or its database |
| I20 | The dashboard sign-in code is consumed only by POST | Chat-app link previews (GET) cannot spend it |

## Final owner decisions (MC-INTEGRATION-005A, 2026-12-12)
D11's category list and D12 are superseded. Owner decisions in the 005A package are binding; items marked PROVISIONAL are developer choices awaiting confirmation.

| ID | Decision | Status | Default in code | Owner | Evidence |
|---|---|---|---|---|---|
| D21 | Exactly three active sources: Influencer 1 by validated affiliate link only; Influencer 2 and M_S Trading by the bot question, which has exactly two buttons. Influencer 1 is not selectable; friend, organic, other, unknown and not sure are removed. Influencer 1 and Influencer 2 pay 3,000 ETB, M_S Trading 3,300 ETB | CONFIRMED (owner) | `CHOICE_CODES` `i2`/`ad`; contract enum; migration 0003 triggers | Owner | `docs/architecture/marketing-attribution.md` |
| D22 | Records answered under the earlier rules are kept unchanged and reported as `legacy_influencer1_self`, `legacy_organic`, `legacy_other`; a `legacy_influencer1_self` participant who registers later keeps the 3,000 ETB they were quoted; legacy rows are never counted as M_S Trading or as Influencer 1 link traffic | PROVISIONAL (developer; confirm) | `DEFAULT_DISCOUNT_CATEGORIES` includes `legacy_influencer1_self` | Owner | same |
| D23 | An unanswered question stays pending: no price, no enrollment, never assigned to M_S Trading | CONFIRMED (owner) | `createEnrollment` refuses `pending` | Owner | same |
| D24 | Telegram bot is the primary customer product; the website is an optional future upsell, preserved and improved but not required. The bot accepts typed payment references; it does not download or read receipt files (MC-TG-003) | CONFIRMED (owner) for the product split; file handling PROVISIONAL | `bot_conversations`; attachment refusal | Owner | `docs/architecture/telegram-first-enrollment.md` |
| D25 | The influencer email contains validated affiliate-link performance only; design unchanged (owner-approved) | CONFIRMED (owner) | `reports/daily.ts` | Owner | `docs/architecture/daily-influencer-reporting.md` |
| D26 | Android receiver visuals approved on the emulator; no redesign | CONFIRMED (owner, appearance only) | — | Owner | MC-BUG-002 |
| D27 | Enabling `PAYMENT_FLOW_ENABLED=true` on the isolated live-test Worker for the bot registration scenarios (synthetic references only) | OPEN | `false` in `.dev.vars.live.example` | Owner | `docs/runbooks/telegram-local-testing.md` setup step 6 |

## Implementation decisions (developer, MC-INTEGRATION-005A)
| ID | Decision | Rationale |
|---|---|---|
| I21 | One enrollment and claim service (`enrollment/service.ts`) used by both the bot and the website | No second registration system; same limits and audits |
| I22 | Bot claim conversation in `bot_conversations` (30-min TTL, no raw text, no receipt); amount always the enrollment price | Customers cannot choose an amount; state cannot leak between users |
| I23 | Website demo mode needs `WEBSITE_DEMO=true`, `ENVIRONMENT=local` **and** a loopback request host; the synthetic login is signed with the bot token and goes through the real `/api/enroll` check | No production bypass; a tunnel or spoofed host gets 404 |
| I24 | Leftover 6-hour `report` outbox rows are closed as `skipped` without sending | History kept; no unintended delivery from upgraded databases |
| I25 | `npm run dev` includes `--test-scheduled` | The documented local procedure can trigger the scheduled handler (MC-REPORT-001) |


## Owner decisions (MC-INTEGRATION-005B, 2026-12-13)
The 005B package supersedes D24's website role and file handling.

| ID | Decision | Status | Default in code | Owner | Evidence |
|---|---|---|---|---|---|
| D28 | The whole customer enrollment happens in Telegram. The customer website is not part of the product; its code is kept inactive (`ENROLLMENT_WEBSITE_ENABLED`, off by default). The client dashboard stays | CONFIRMED (owner) | `config.websiteEnabled` | Owner | `docs/architecture/telegram-first-enrollment.md` §Retired website |
| D29 | English and Amharic; first-time customers pick a language on the bilingual welcome (exact copy W00); it is saved and changeable via `/language` and the menu; admin messages stay English | CONFIRMED (owner) | `participants.language`; `messages.ts` | Owner | `docs/architecture/telegram-language-management.md` |
| D30 | No price or discount before the source is known; no persuasion to pick an influencer; internal attribution rules not explained to customers | CONFIRMED (owner) | `askSource()`, `feeView()` | Owner | `telegram-native.test.ts` |
| D31 | Screenshot OCR, PDF extraction and QR recognition work on native Telegram attachments; manual reference entry stays as fallback; recognition never authorizes payment | CONFIRMED (owner) | `receipts/index.ts`; `services/receipt-processor/` | Owner | `docs/architecture/native-telegram-receipt-processing.md` |
| D-005B-1 | 26 proposed messages (P01–P26) and 1 proposed button (P27) for states the specifications do not cover | OPEN (owner review) | `approved:false` | Owner | `docs/localization/localization-coverage-report.md` |
| D-005B-2 | Proposed Amharic BotFather command descriptions; applying the ten-command menu | OPEN (owner authorization) | not applied | Owner | `telegram-first-enrollment.md` §Final command list |
| D-005B-3 | The receipt's own amount must equal the fee to submit (otherwise the mismatch message); the claim amount is always the fee | PROVISIONAL (developer; confirm) | `confirm()` | Owner | `transcript-en.md` |
| D-005B-4 | Receipt job results (permitted fields only) deleted after 7 days; no file bytes stored | PROVISIONAL (privacy approval) | `RETENTION_MS` | Owner + client | native receipt doc §Privacy |
| D-005B-5 | Production host for the receipt processor (small always-on Linux VM or container, 1 vCPU / 1 GB) | OPEN (owner; nothing purchased) | local only | Owner | native receipt doc §Production hosting |

## Implementation decisions (developer, MC-INTEGRATION-005B)
| ID | Decision | Rationale |
|---|---|---|
| I26 | Receipt processing runs in a separate Node service that **pulls** jobs from the Worker (lease / file / result, Bearer token, strict result schema) | OCR exceeds Worker memory/CPU; no inbound port; the bot token and Telegram file URLs never leave the Worker |
| I27 | Reader stack: tesseract.js 7 (English LSTM model from a local npm package, no cache on disk), pdf.js 6 legacy build (no eval, no XFA, no fonts), jsQR, @napi-rs/canvas; all in memory | Open-source, no paid or third-party service; reuses the existing extractor and tests |
| I28 | Customer notices from asynchronous events are queued without text and rendered at delivery (`flow_notice`, `customer` outbox kinds) | Always the current language; silently skipped if the customer moved on (cancel, new receipt) |
| I29 | Flow buttons carry a nonce that rotates on every step (`bot_flows.nonce`); menu/language buttons expire after 7 days | Stale or replayed buttons cannot act on a later step |
| I30 | A valid affiliate link is recorded before the language picker | Language choice or abandonment can never lose first-touch attribution |
| I31 | OCR/QR reference disagreement is a conflict unless it is only 0/O or 1/I/L | Customer must correct real disagreements; common OCR misreads do not block |

## Owner direction (MC-INTEGRATION-007A, 2026-12-14)

| ID | Decision | Status |
|---|---|---|
| D-50 | The Android SMS receiver is the primary receiving-side evidence channel. OCR, PDF and QR reading are supporting evidence and a customer convenience | CONFIRMED (owner) |
| D-51 | Manual entry must work whether or not OCR succeeds | CONFIRMED (owner) |
| D-52 | Genuine automatic payment matching stays disabled; existing review safeguards stay required | CONFIRMED (owner) |
| D-53 | Physical Android acceptance is the immediate testing priority | CONFIRMED (owner) |
| D-54 | Private analytics stay on the existing Cloudflare Worker; the public landing page is an optional upsell | CONFIRMED (owner) |
| D-55 | Statement approvals require the amount seen in the statement; a different amount is refused until an under/overpayment policy exists | DEVELOPER (safe default; owner decision 2 in MC-AUDIT-001 doc 15 still open) |
| D-56 | The QA app build accepts SYNTHETIC-prefixed texts from any sender and carries the provisional genuine templates; every QA event is flagged synthetic, and the production build keeps an empty template list | DEVELOPER |
| D-57 | Claims store receipt evidence (read amount, recipient digits, status, read reference, edits) alongside the order price, as long as the claim exists | DEVELOPER, retention **PROVISIONAL (owner, MC-AUDIT-001 decision 1)** |

## Decisions (MC-INTEGRATION-007B, 2026-12-14)

| ID | Decision | Status |
|---|---|---|
| D-58 | Customer conversation = founder final EN-01..EN-55 (EN master, AM wording). Only the reference is ever entered manually; no confirm or edit screens, no amount or payer questions | CONFIRMED (owner, 007B package) |
| D-59 | The TEST BOT notice (EN-55) shows once at /start, in the live-test environment only; production shows no test wording | CONFIRMED (owner, 007B package) |
| D-60 | Affiliate commission: 500 ETB fixed per verified Influencer 1 payment, earned at allocation, put on hold (never deleted) by refund or reversal; no automatic payout; Influencer 2 has no rule | CONFIRMED (owner, 007B package); payout and refund policy **OPEN (owner)** |
| D-61 | A reference the reader is not certain of (re-reads disagree, letters O/I/L, conflicting sources) is asked for, never used silently | DEVELOPER (safe default from the package rule) |
| D-62 | No allocation path may use a credit recorded on a non-configured receiving account | DEVELOPER (from WO-163) |
| D-63 | The same reference with identical facts from another event or channel corroborates the first credit; any difference keeps the first and alerts | DEVELOPER |
| D-64 | The notification listener exists in the QA build only; production gets one only after genuine notification formats are approved | DEVELOPER (from the package rule) |
| D-65 | Unified integration = a new isolated Worker and database (8798, `state-unified`); existing databases are never merged | DEVELOPER (from the package rule) |


## Decisions (MC-INTEGRATION-007C, 2026-12-15)

| ID | Decision | Status |
|---|---|---|
| D-66 | Three prices: M_S Trading 3,300 ETB; Kmoney (validated link) 3,000 ETB with 500 ETB commission; Bertemios (questionnaire) 3,150 ETB, shown as 3,300 minus a 150 discount, no commission and no report. Minor units 330000 / 300000 / 315000; commission 50000. Existing enrollments keep their frozen price | CONFIRMED (founder, 007C package) |
| D-67 | Customer, dashboard and email names are Kmoney and Bertemios; internal ids (`influencer1`, `influencer2`, `client_ads`) stay so historical rows and reports keep working | CONFIRMED (names, founder); ids DEVELOPER |
| D-68 | Masterclass title "2027 The Elite Circle Masterclass", defined once (`CAMPAIGN_TITLE`); company name stays M_S Trading | CONFIRMED (founder) |
| D-69 | The official merchant details (founder-supplied; held privately, see docs/runbooks/final-configuration.md) appear only in the production configuration template; local and test bots never show them | CONFIRMED (details, founder); placement DEVELOPER (package rule: no tester may pay a real account) |
| D-70 | A device credit with no recorded receiving account counts as unknown, not merchant: only an audited statement approval whose amount equals the credit may use it | DEVELOPER (from WO-215) |
| D-71 | OCR engine selected by trusted configuration (`OCR_ENGINE` / `--ocr-engine`), never by customers. Code default stays `tesseract` (rollback). Recommended production setting: **hybrid** (Tesseract first, PaddleOCR only when Tesseract's reference is missing, uncertain or in conflict), one processor per VPS, `compose.hybrid.yaml` limits (2g, 2 CPUs, 128 processes); measured basis in the 007C report §E and `docs/evidence/mc-integration-007c/` | PROPOSED (developer recommendation; needs genuine receipts to confirm) |
| D-72 | PaddleOCR models PP-OCRv5_mobile_det + en_PP-OCRv5_mobile_rec (CPU, smallest available), pinned by SHA-256; EasyOCR not evaluated (deferred by the package) | DEVELOPER |
| D-73 | Customer support is off unless `SUPPORT_TICKETS_ENABLED=true`; roles owner / finance / support / viewer enforced on every API route; support agents cannot approve payments, see analytics or export | DEVELOPER; staff ids and support wording **OPEN (owner)** |
| D-74 | The founder About text is used exactly as supplied, the same for both languages; doubtful commercial wording is flagged for the client, not changed; the Grade 12 discount is a support referral, not an automatic discount | CONFIRMED (founder, 007C package) |
| D-75 | No production template, signing key or Kmoney code is invented: production templates stay empty, the APK stays unsigned and the seed keeps `REPLACE_…` placeholders until the founder supplies genuine evidence, a key authorization and the real values | DEVELOPER (package rules) |
| D-79 | Non-production bots answer only `TELEGRAM_TEST_USER_IDS`, enforced in the Worker as well as the bridge. Only exact `ENVIRONMENT=production` is open; only the local/test mock transport may run without a list; a missing, empty or malformed list admits nobody, admins included. (D-76..D-78 are used by the separate founder-preview branch `work/mc-integration-007c`.) | DEVELOPER (007D WO-007D-02, owner requirement) |
| D-80 | Refused Telegram updates are dropped before dedupe and every database access, answered 200 with no bot reply, and logged without the user id; unauthorized join requests are left pending, not declined | DEVELOPER (007D WO-007D-03) |

## Decisions (urgent founder change, 2026-12-15)

| ID | Decision | Status |
|---|---|---|
| D-81 | The Telegram bot is public to every legitimate Telegram user, in cloud staging too. The Worker no longer reads `TELEGRAM_TEST_USER_IDS` and `/health` no longer reports it. Supersedes D-79 and the user part of D-80 (updates with no valid acting user are still refused before dedupe and any database access). No other access flag was added; admin, dashboard, financial and environment gates are unchanged. The local polling bridge keeps its own list | CONFIRMED (founder) |

## Decisions (MC-FINAL-CONFIG-001, 2026-12-15)

| ID | Decision | Status |
|---|---|---|
| D-82 | Final pricing: standard 3,300 ETB; Kmoney (valid link only) 3,000 ETB with 500 ETB commission, company keeps 2,500 ETB; Bertemios (questionnaire) 3,150 ETB, no commission; M_S Trading organic 3,300 ETB. Already implemented (migrations 0007/0008); first-touch attribution and frozen enrollment prices unchanged | CONFIRMED (founder) |
| D-83 | Customer support is direct contact with `@M_STrading_MASTERCLASS` and `@M_STrading2` through two URL buttons; `SUPPORT_TICKETS_ENABLED` stays false, nothing is forwarded, the support accounts get no privileges. Button and message wording is developer-proposed (P-FC-01, P-FC-03) | Accounts CONFIRMED (founder); wording AWAITING APPROVAL |
| D-84 | Official merchant details and receiving-account identifiers are private configuration, removed from every tracked file. While `PAYMENT_FLOW_ENABLED=false` the bot shows no details and asks for no transfer (P-FC-02). Supersedes D-69 | CONFIRMED (founder) |
| D-85 | The Kmoney report recipient is the existing `INFLUENCER_1_EMAIL` secret; outside production real delivery is limited to `EMAIL_TEST_RECIPIENT` | CONFIRMED (founder); guard DEVELOPER |
| D-86 | The acquisition question stays neutral: two plain buttons (Bertemios, M_S Trading), no prices, discounts or emoji; the Bertemios discount is shown only after the answer | CONFIRMED (founder, reconfirmed) |
| D-87 | The Grade 12 notice (clickable `@M_STrading_MASTERCLASS`) is in the first welcome in both languages; no automated discount or document workflow. English wording founder-supplied; Amharic wording founder-supplied | CONFIRMED (founder) |
| D-88 | Founder emoji palette in message text only; buttons carry no Unicode emoji (existing labels and tests are unchanged) and get a custom icon only once a verified id exists. Custom emoji ids are imported from a real message with `scripts/custom-emoji-ids.mjs`, never invented; refused custom emoji fall back to Unicode | Palette CONFIRMED (founder); placement DEVELOPER |

## Decisions (MC-HOTFIX-002, 2026-12-16)

| ID | Decision | Status |
|---|---|---|
| D-89 | Final pricing, superseding D-82: reference 3,300 ETB (never charged); Kmoney 3,000 (300 off, 500 ETB commission, company 2,500); Bertemios 3,000 (300 off, no commission); M_S Trading 3,150 (150 off). `campaigns.reference_price_minor` (migration 0010) holds the reference; `direct_price_minor` is now the M_S Trading fee. Existing enrollment prices are not changed | CONFIRMED (founder) |
| D-90 | The acquisition question stays neutral (two plain buttons); the fee, original price and discount appear only after the source is known, for all three categories (D-86 retained) | CONFIRMED (founder) |
| D-91 | Grade 12: only students who did not pass the National Examination and prove it qualify for an additional discount of an amount not yet specified; handled directly by `@M_STrading_MASTERCLASS`; the bot applies no discount, creates no category and collects no documents. Replaces D-87's wording and the About paragraph | CONFIRMED (founder) |
| D-92 | `DEMO_RESET_ON_START` (staging only, default false, ignored in production) restarts onboarding for unregistered accounts so demonstrations can be repeated; it never touches financial or audit records. Passes the first-touch trigger only through its audited `admin_correction` path | CONFIRMED (founder); mechanism DEVELOPER |

## Decisions (MC-HOTFIX-003, 2026-12-16)

| ID | Decision | Status |
|---|---|---|
| D-93 | Administrators get a menu of every implemented administrator command in their own private chat (setMyCommands, BotCommandScopeChat), synced automatically once per menu version at their first message; customers keep the global three. The menu is only a list: authorization stays the numeric id in `ADMIN_TELEGRAM_IDS` and is checked on every command | CONFIRMED (founder); mechanism DEVELOPER |
| D-94 | `/stats`, `/health` and `/affiliate_links` are concise administrator summaries; operational diagnostics only in `/health`; a service is called connected or enabled only on evidence | CONFIRMED (founder) |
| D-95 | Compact price `<s>3,300 birr</s> ➔ fee` replaces the three-line presentation, English "birr" and Amharic "ብር" | CONFIRMED (founder) |
| D-96 | The masterclass video is a Telegram file id (`MASTERCLASS_VIDEO_FILE_ID`, found with `/videoid`); hidden until configured; visible to everyone only with `MASTERCLASS_VIDEO_PUBLIC=true`, otherwise to paid customers with active access | Founder request; public approval PENDING |
| D-97 | Display names (campaign, affiliate) come from the database and are corrected there with owner-operated updates; no migration; the affiliate code `CREATOR` is unchanged | CONFIRMED (founder) |

## Decisions (MC-FINAL-PRICING-003, 2026-12-16)

| ID | Decision | Status |
|---|---|---|
| D-98 | Discount disclosure timing: the welcome shows no price or discount for anyone; a Kmoney link is recorded internally and its discount is shown when Register Now is pressed; other customers answer the neutral question first (inside registration) and then see their discount message | CONFIRMED (founder) |
| D-99 | Founder-approved discount messages for Kmoney, Bertemios and M_S Trading in English and Amharic (WO-08/09), amounts taken from the campaign; compact price uses "Birr" | CONFIRMED (founder) |
| D-100 | Registration is open independently of `PAYMENT_FLOW_ENABLED` (campaign active and in dates); payment steps and claims stay behind the payment gate. A separate "Complete Registration" button creates the enrollment (wording P-REG-01 developer-proposed) | Registration CONFIRMED (founder); button wording AWAITING APPROVAL |
| D-101 | A CBE transaction whose official receipt corroborates the merchant SMS (reference, amount, receiving account `cbe:<suffix>`, status) records one available credit (template `cbe-receipt-v1`) and runs the existing matching; approval stays a human action while auto-match is off (MC-FINAL-PAYMENT-010 WO-11) | IMPLEMENTED (package requirement); awaiting genuine acceptance |
| D-102 | Telebirr receiving account is established only by an owner-verified device association (evidence: an SMS candidate of the phone found on the merchant statement; states unverified -> verified -> active, revoked final; utility prints SQL the owner runs). A label, SIM, sender id or configured number is never proof | Procedure developer-proposed; AWAITING FOUNDER APPROVAL before the first activation |
| D-103 | A credit whose merchant transaction is disputed after recording (second receipt with the same reference) is never auto-allocated; a reviewer may still `/approve` after checking the statement | Developer decision; AWAITING APPROVAL |
| D-113 | The merchant phone link can be made by an administrator with one bot command (`/associate <candidate> <note>`), not only by owner-run SQL; evidence, state machine and triggers unchanged; every admin is alerted when a link is activated (MC-CRITICAL-PAYMENT-AUDIT-013, founder asked for a simple one-time setup). Supersedes the "Worker never writes associations" part of D-102 | Developer decision under the incident mandate; AWAITING APPROVAL |
| D-114 | D-104 implemented: a CBE receipt without a printed status is accepted when the bank's "received" SMS corroborates amount and receiving account and one FT reference is present; a printed non-success status stays a conflict | Developer decision under the incident mandate; AWAITING CONFIRMATION on a genuine receipt |
| D-115 | ~~Payment claim attempts are limited to 5 per enrollment per rolling 24 hours (was 5 for ever), matching the receipt limit of 10 per day~~ **PERMANENTLY SUPERSEDED by D-123 (MC-LIVE-CORRECTIONS-020): claims are unlimited in every environment; no production transition restores a count.** | Developer decision (MC-PRODUCTION-FINALIZATION-014); superseded by founder decision D-123 |
| D-116 | **Final (MC-FINAL-INTEGRATION-017, founder; the 016A Bertemios report is rejected).** TEMPORARY demonstration mode `INFLUENCER_REPORT_MODE=per_payment`: one Kmoney report email per confirmed, allocated Kmoney (validated affiliate link) payment, only to `EMAIL_TEST_RECIPIENT` (demonstration: Milkyassisay01@gmail.com). Bertemios and direct M_S Trading payments never send a report, in either mode; eligibility is checked when the job is queued and again when it is sent, so a Bertemios job queued by the 016A build is never delivered. The daily report pauses meanwhile. `daily` (default) restores the commercial policy: one Kmoney report a day at 00:05 Addis Ababa time to `INFLUENCER_1_EMAIL` | Founder decision (017) | `apps/worker/src/reports/daily.ts` `sendPaymentReport` | Switch back to `daily` after the demonstration |
| D-117 | CBE receipts: the official transaction-detail JSON (`mb.cbe.com.et/api/v1/transactions/public/transaction-detail/<token from the SMS link>`) is read first when `CBE_RECEIPT_JSON=on`; OFF until the owner probe shows server access is granted. No browser headers or cookies; no redirects; `encodedReceipt` ignored; the existing cross-validation decides | Founder evidence (browser developer tools), MC-CBE-JSON-INTEGRATION-016 | `services/receipt-processor/cbe-receipt.mjs` | Authorization by CBE for direct server access unconfirmed |
| D-118 | **Live testing (MC-LIVE-TESTING-018, founder).** (1) No fixed number of receipts per customer: the 10-a-day limit and its "too many receipts" message are removed and nothing replaces them; one active job per customer, same file once per enrollment, size/format limits and the processor's spend limits remain. (2) `DEMO_RESET_ON_START=true` (staging only, ignored in production) applies to every customer, with no allowlist: `/start` restarts at the language picker. An unenrolled customer's registration state is cleared; an enrolled customer (paid or not) keeps the enrollment, frozen price and attribution and replays the conversation. A customer with a claim waiting for verification or a receipt being read is not reset. `false`, missing or malformed restores normal recovery with no other change | Founder decision (018) | `apps/worker/src/receipts/index.ts` `queueReceipt`; `apps/worker/src/telegram/customer.ts` `demoReset` | Set `DEMO_RESET_ON_START` to `false` and redeploy the Worker |
| D-119 | **Founder correction to D-118 (MC-LIVE-TESTING-018B).** Demonstration reset (`DEMO_RESET_ON_START=true`, non-production) lets an UNPAID enrolled customer choose a different category: Complete Registration re-prices the same enrollment (migration 0014 opens one narrow door in the price/pricing-basis/referral immutability triggers: status pending_payment, no pending/review/approved claim, and a per-enrollment authorization row in `settings` that only the demo path writes). A PAID customer replays the whole journey, but the choice is only displayed (kept in settings): participant, enrollment, commission, entitlement and access are never written. A customer with a claim being verified or a receipt being read is not reset. Kmoney stays reachable only through a validated link; the questionnaire still offers Bertemios and M_S Trading only. The D-115 claim allowance is unchanged | Founder decision (018B) | `apps/worker/migrations/0014_enrollment_reselect_guard.sql`; `enrollment/service.ts` `reselectEnrollment`; `telegram/customer.ts` `demoReset` | Set `DEMO_RESET_ON_START` to `false` and redeploy; to remove the door, restore the 0001/0002 trigger bodies (report section 9) |
| D-120 | CBE receipt enrichment retries TRANSIENT failures (timeout, unavailable incl. 429/5xx, network incl. DNS) 8 times in all, waiting 5 m, 30 m, 2 h, 6 h, 12 h, 24 h, 24 h (about 68.6 hours, inside the 7-day SMS retention); was 3 attempts in 35 minutes. Access refusals (401/403), unreadable or contradictory receipts are never retried. A customer claim that timed out is never reopened; once the credit exists the customer resubmits the same reference (no second payment) | Developer, from the founder's report that CBE outages are common (MC-LIVE-CORRECTIONS-019B); founder may shorten or lengthen | `apps/worker/src/merchant/index.ts` `ENRICHMENT_RETRY_MS` | Restore `[5 m, 30 m]` |
| D-121 | **The customer verification deadline is 120 seconds** (was 60; MC-LIVE-CORRECTIONS-019C, founder). `ATTEMPT_DEADLINE_MS` is the one clock for an attempt: the receipt job lives that long from creation, its lease ends at it, a claim made from a receipt inherits the job's start, a typed claim starts its own, and nothing restarts it (fallback to another OCR engine, processor restart, retry, result, status check). The processor's own ceiling is 110 s (was 50 of 60), always cut to the lease. A payment that can be verified is approved at once. An expired claim is never reopened or allocated; the customer resubmits the same reference. The 72-hour window, the 5 claims per 24 hours and the 8-attempt CBE retry schedule are unchanged | Founder decision (019C) | `apps/worker/src/core.ts` `ATTEMPT_DEADLINE_MS`; `services/receipt-processor/routed.mjs` `TOTAL_BUDGET_MS` | Restore 60_000 and 50_000 and redeploy both |
| D-122 | **Two customer messages, founder wording** (019C): `claim_received` is "Verifying Your Payment" (a submission that enters verification: a typed reference at once; a receipt as soon as it has been read, after the short file acknowledgement `receipt_received`, which is unchanged) and `verification_timeout` is "Payment Verification Delayed" (an attempt that reached the deadline; never for a definite rejection). English and Amharic verbatim; bold through Telegram HTML. The proposed pre-payment warning (Message 1), a CBE readiness check and a late-credit notification were rejected/not requested and are not built | Founder decision (019C) | `apps/worker/src/telegram/messages.ts` | Restore the previous wording from git (`27a7878`) |
| D-123 | **Payment claims are unlimited, permanently, in testing AND commercial production** (MC-LIVE-CORRECTIONS-020, founder; supersedes D-115). `submitClaim` counts nothing; the `too_many_claims` result and its message (EN-51) are removed. No configurable count, no test-only bypass, nothing restored when production mode is enabled. Attempts stay bounded by: one open claim per enrollment (`claim_already_open`), one active receipt job per customer, the 120-second deadline (D-121), and approval only against an unused merchant credit with the exact reference, principal and receiving account. Historical claims are kept as they are | Founder decision (MC-LIVE-CORRECTIONS-020) |
| D-124 | **A receipt principal needs a principal label of its own** (020): a principal is kept only when its printed label is a principal label ("Amount", "Transferred/Settled/Transaction Amount", "Principal", "Paid") found on the page, or when the deterministic parser read the same number under such a label. An unlabelled amount printed as a debit (leading minus) on a page that itemises a fee and prints no total is the TOTAL (the genuine telebirr screen: headline -3,006.00, Service Fee -6.00 -> totalMinor 300600, feeMinor 600, principal unknown); any other unlabelled amount stays unknown. Nothing is subtracted, no fee assumed; the merchant credit stays the authoritative principal. Processor policy `route-v5`. **020B narrows the headline-as-total part to the telebirr transfer-success layout (D-125)**; elsewhere an unlabelled amount stays unknown | Developer decision implementing the founder's WO-02 (MC-LIVE-CORRECTIONS-020); to be confirmed on a genuine screenshot |
| D-125 | **Telebirr transfer-success screen: principal = total - service fee** (MC-LIVE-CORRECTIONS-020B, founder clarification). The layout is recognised only by its own printed words: "Transfer Money", a transaction-number label and a "Service Fee" line, with no CBE naming and no FT reference (never by graphical branding, the customer's chosen provider or a minus sign alone). On it, a debit-signed unlabelled headline is the total debit; when the page's one service-fee line and the model's fee reading agree (0 allowed), no other charge is printed (a VAT line only when the fee label says it includes VAT), the currency is ETB and the fee is below the total, the principal is derived as total - fee in integer minor units. Any doubt leaves the principal unknown and the claim goes ahead on the merchant credit. Never from the price or the merchant credit; never over a printed principal; never on another layout. Evidence: the genuine screen of 020 (3,006.00 headline, 6.00 fee) and the two genuine 019B screens (3,006 read, each against a verified 3,000 merchant credit); not provider documentation. Processor policy `route-v6` | Founder clarification, implemented by the developer (020B); to be confirmed on a genuine screenshot |
| D-126 | **Mistral-led extraction** (MC-LIVE-CORRECTIONS-021, founder): Mistral handles all unstructured reading; the backend keeps intake, CBE structured JSON, deterministic validation, exact matching and allocation. Customer receipts: with `MANAGED_OCR=mistral` the default `RECEIPT_EXTRACTION_MODE=mistral` uses Mistral OCR + the strict `receipt-v2` annotation only (policy `mistral-led-v1`): no Tesseract, native-PDF reading, quality recovery, local fallback or reconciliation; the backend checks values against the OCR text, labels, field-level uncertainty/contradictions and integer total - charges, and a usable reference is submitted even with the amount unknown (the merchant credit is the principal). Any Mistral failure asks the customer for the reference. CBE official receipts: transaction-detail JSON only, no page/PDF/image fallback. Merchant SMS: optional Mistral text extraction (`ministral-3-3b-25-12`), every value checked against the original SMS, behind `MERCHANT_SMS_EXTRACTION=mistral` (Worker) + `MANAGED_SMS=mistral` (processor) + migration 0015, OFF until the founder confirms merchant authorization and privacy approval. D-124/D-125 stay for `RECEIPT_EXTRACTION_MODE=legacy` (route-v6) only. Financial matching, D-121 deadline and D-123 unlimited claims unchanged | Founder decision (MC-LIVE-CORRECTIONS-021) | `services/receipt-processor/contract.mjs`, `sms-extraction.mjs`, `apps/worker/src/merchant/sms-extraction.ts`, `device/sms-ai.ts` | `RECEIPT_EXTRACTION_MODE=legacy` (no redeploy) or the `final-020b` image; unset `MERCHANT_SMS_EXTRACTION` |
| D-127 | **Influencer programme off for now** (MC-039D, founder, 2026-12-24): Kmoney and Bertemios disabled, no questionnaire, no new referral, commission or influencer report; one price for new enrollments, 3,150 ETB shown against 3,300 ETB. Reversible with `INFLUENCER_PROGRAM_ENABLED=true`; existing enrollments, prices, commissions and records are not changed | Founder decision, built; not deployed yet |

| D-104 | CBE receipt without a printed status stays `incomplete` (fail-closed). Proposed narrow policy, NOT implemented: accept a missing status only for a receipt retrieved from `mbreciept.cbe.com.et` whose reference, amount and receiving account all corroborate the SMS, after one genuine receipt shows CBE prints no status | AWAITING FOUNDER DECISION (after genuine acceptance) |
| D-105 | Automatic approval needs a payer binding that claims never carry (receipt possession is not ownership), so `payer_not_bound` keeps every genuine claim in review even with auto-match on. A payer-binding policy is a founder decision | SUPERSEDED by D-106 (2026-12-16) |
| D-106 | Fully automatic CBE and Telebirr approval. Payer binding is not required: an independently verified, unused merchant reference is redeemed by the customer who submits it (`REFERENCE_REDEMPTION`); the stronger payer binding stays in the code for later. Residual risk (someone with another customer's unused genuine reference submits it first) is accepted by the founder (MC-FINAL-OCR-011B WO-11) | FOUNDER DECISION; built, switched off |
| D-107 | Manual approval leaves the normal journey. `/approve`, `/approve_statement`, `/sms_accept`, `/link_credit` and the review queue work only under `MANUAL_APPROVAL_OVERRIDE=true` (default off, emergency, needs the owner). Reading, `/reject`, `/refund`, revocation and monitoring are unchanged (WO-12) | FOUNDER DECISION; built |
| D-108 | Receipt fee tolerance: the customer's receipt total may exceed the frozen price by 0-100 ETB inclusive; the merchant principal must equal the price; fees are neither revenue nor commission; an explicit wrong principal is never read as a total (WO-15) | FOUNDER DECISION; built |
| D-109 | Timeout wording. Founder text (MC-FINAL-RELEASE-012 WO-08): EN "Payment verification is taking longer than expected. Please try again later." / AM "የክፍያ ማረጋገጫው ከተጠበቀው በላይ ጊዜ እየወሰደ ነው። እባክዎ ቆይተው እንደገና ይሞክሩ።", for receipt and claim timeouts, with the retry buttons; invalid payments keep EN-28/29/30 | FOUNDER DECISION; built |
| D-111 | Coordinated deadline numbers: absolute 60 s from acceptance of the attempt; a job is leased only with 15 s left and its lease ends at the deadline; the processor keeps 5 s lease margin + 2 s for posting; reading at most 50 s; Mistral keeps 10 s for a local fallback when at least 15 s remain, otherwise all of it; no request or retry with under 2 s; a local read needs 10 s and is stopped at the deadline (child grace 1.5 s). Notices: processor polls (about 2 s), the minute cron otherwise | Developer decision implementing WO-06/07; AWAITING APPROVAL |
| D-112 | CBE reference rule: on a document that names CBE and not telebirr, with exactly one FT reference in its text (links removed), that FT is the transaction reference; receipt numbers, invoice ids, additional references and link tokens never compete; a Mistral reference equal to one of those identifiers is replaced by the FT (noted); anything else, or two FTs, stays a conflict | Developer decision implementing WO-03; AWAITING APPROVAL; to be confirmed on genuine CBE receipts |
| D-110 | 60-second deadline for the active attempt (receipt reading and waiting for merchant evidence); the cron runs every minute; the claim limit stays 5 per enrollment (claim-limit part superseded by D-123: no limit) | Developer decision implementing WO-18; AWAITING APPROVAL of the 1-minute cron cost |

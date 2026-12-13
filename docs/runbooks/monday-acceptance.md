# Monday 14 Dec: client acceptance checklist and runbook (WO-13)

Nothing in this file has been run. Every row starts as **NOT RUN**. Record each result as LIVE PASS / FAIL / NOT RUN / BLOCKED, with date, tester and evidence location (private store, not Git).
Mocked, emulator and local results from MC-OVERNIGHT-001, MC-INTEGRATION-003 and MC-INTEGRATION-004 are **not** acceptance evidence.

Updated in MC-INTEGRATION-004 (WO-039) MC-INTEGRATION-005A (WO-063: final attribution rules, Telegram-first enrollment) MC-INTEGRATION-005B (WO-080: English/Amharic bot, button navigation, native Telegram receipts read by the receipt processor, customer website retired) and MC-OVERNIGHT-002 (redesigned receiver screen and dashboard, Resend email transport switched off, processor container and production templates, security hardening with migration 0005). Related procedures: `samsung-m13-client-acceptance.md` (merchant phone), `physical-device-testing.md`, `telegram-local-testing.md` (live bot scenarios L1–L36), `receipt-processor-local-testing.md`, `client-dashboard.md`, `influencer-email-reporting.md`. `optional-website-demo.md` is kept only for the archived website (off by default since 005B).

**Already approved by the owner (2026-12-12, on the emulator / local preview, appearance only):** the influencer email design (unchanged since). The Android receiver was **redesigned in MC-OVERNIGHT-002** (authorized by WO-081), so the 2026-12-12 approval covers the old screen only: the new screen needs the owner's approval (founder manual test C-03) and the client-phone check M3a. The client dashboard was also restyled (WO-082) and needs the owner's look.

## 0. Go/no-go gates (must be decided before any live payment)
| Gate | Decision ref | Required evidence | Status |
|---|---|---|---|
| Permitted payment/enrollment architecture under Telegram rules | D01 | Written decision + source; owner's risk acceptance is not enough | BLOCKED |
| Merchant consent + privacy notice + retention | D06 | Signed/acknowledged notice text | OPEN |
| Real device receives SMS with RECEIVE_SMS | D04 | Section 2 below | NOT RUN |
| Reference/amount/account match on real pairs, per provider | D02/D03 | Section 2 matrix | NOT RUN |
| Payer binding OR named manual reviewer with statement access | D05 | Name + process | BLOCKED |
| Bot admin in test chat; admin IDs; creator report chat ID | D07/D08 | IDs recorded privately | OPEN |
| Production deploy authorization | D10 | Written owner approval | BLOCKED |
| Licensed, watermark-free logo (MC-BRAND-001) | — | Licence or original file | OPEN |
| Influencer 1 email recipient approved; production email sender verified (SPF/DKIM) | D16 | Written approval; provider test send | OPEN |
| Client dashboard viewers named (`DASHBOARD_VIEWER_IDS`) and admin IDs | D07 | IDs recorded privately | OPEN |
| Controlled live Telegram acceptance (L1–L36) | D07 | Results recorded | NOT RUN |
| Receipt processor host chosen and running next to the production Worker (not the owner's laptop) | D-005B-5 | Host, token set as secret on both sides, `/health` of the processor | OPEN |
| Amharic wording of the 27 developer-proposed texts (P01–P27) and the Amharic command descriptions approved | MC-L10N-001 | Owner sign-off on `docs/localization/localization-coverage-report.md` | OPEN |
| Receipt retention and privacy wording for Telegram uploads approved | MC-PRIV-002 | Owner decision | OPEN |
| `PAYMENT_FLOW_ENABLED=true` on the isolated live-test Worker for the register/pay/receipt scenarios (synthetic references and synthetic receipt files only) | D27 | Owner decision | OPEN |
| Influencer names, official masterclass name, course description, support contact | — | Owner text | OPEN |

**No-go:** if D01 is unresolved, do not enable `PAYMENT_FLOW_ENABLED` in any environment that real customers can reach. If D04/D02/D03 fail for a provider, keep its `AUTO_MATCH_*` off and use manual statement review (`/approve_statement`). If no reviewer exists (D05), do not launch payments.

## 1. Prepare the test environment (client-owned accounts, test bot and test chat first)
1. Client creates the Cloudflare account (free plan; confirm no paid auto-upgrade), a **test** bot in BotFather, and a private **test** chat with the bot as admin (invite users + approve join requests).
2. `wrangler login` (client account), `wrangler d1 create masterclass-test`, then put the id in a `wrangler.test.jsonc` copy. Do not commit account ids or tokens.
3. Secrets: `wrangler secret put TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (random 32+ chars), plus `RECEIPT_PROCESSOR_TOKEN` (random 32+ chars, the same value on the processor host) and vars `ENVIRONMENT=test`, `TELEGRAM_MODE=live`, `MASTERCLASS_CHAT_ID`, `ADMIN_TELEGRAM_IDS`, `RECEIVING_ACCOUNTS` (suffixes only), `TELEGRAM_BOT_USERNAME`. Keep `ALLOW_SYNTHETIC_EVENTS=false`, `AUTO_MATCH_*=false` at first.
4. `wrangler d1 migrations apply DB --remote` (includes 0004: saved language, bot flows, receipt jobs; and 0005: receipt lease tokens, rate limits); insert the real campaign and affiliate rows (Q01/Q02/Q49/Q53) with a reviewed SQL file.
5. Deploy to the test worker **only with owner approval**; set the webhook: `setWebhook` with `secret_token` and `allowed_updates=["message","callback_query","chat_join_request"]` (callback_query is required for the source questionnaire buttons).
6. BotFather: set the command menu to the ten customer commands, English list plus the Amharic list for language code `am` (`docs/architecture/telegram-first-enrollment.md`, owner-approved wording only). No `/setdomain`: the customer website is retired.
6a. Start the receipt processor on its host: the container in `deploy/receipt-processor/` (see `docs/runbooks/production-deployment.md`), or `npm run receipt:processor -- --worker https://<test-worker-host>`, with `RECEIPT_PROCESSOR_TOKEN` in its environment. Check that the bot reads a synthetic receipt before any real one.
7. Build `:app:assembleProductionDebug` (after real templates exist) and record the APK SHA-256.

## 2. Real device and paired evidence (per provider)
Use `docs/evidence/device-feasibility-checklist.md`. Then write real templates in `parser/`, add fixtures derived from redacted real samples, add template ids to `ALLOWED_TEMPLATES`, and rebuild.

## 3. Acceptance matrix
| # | Scenario | CBE | Telebirr |
|---|---|---|---|
| 1 | Bot only: `/start`, answer M_S Trading, `/register`, pay 3,300, `/pay` with typed reference, SMS-first | NOT RUN | NOT RUN |
| 2 | Bot only: Influencer 1 link, `/register`, pay 3,000, `/pay`, receipt-first | NOT RUN | NOT RUN |
| 2b | Bot only: answer Influencer 2, pay 3,000 | NOT RUN | NOT RUN |
| 3 | Underpaid / wrong amount → review, no access | NOT RUN | NOT RUN |
| 4 | Wrong receiving account → review | NOT RUN | NOT RUN |
| 5 | Same reference claimed by second account (stolen receipt) → review, one allocation max | NOT RUN | NOT RUN |
| 6 | Duplicate SMS / app restart / phone offline 10 min → one credit, delivered later | NOT RUN | NOT RUN |
| 7 | Device revoked → events refused; `/devices` shows status | NOT RUN | NOT RUN |
| 8 | Customer website stays off: the website page `/` and its enrollment API return 404 on the test Worker; the dashboard still works | NOT RUN | |
| 9 | Forwarded join link from another account → declined | NOT RUN | |
| 10 | Rightful account joins; link revoked; `/link` reissue after expiry | NOT RUN | |
| 11 | Daily Influencer 1 email for the previous Addis day: generated at 00:05 EAT, delivered by the approved provider to the approved address; affiliate-link performance only (no self-reported section, no Influencer 2, no M_S Trading); no personal data, no other influencer, no client-wide revenue | NOT RUN | |
| 12 | `/pause` blocks enrollment; `/resume`; `/automatch off` | NOT RUN | |
| 13 | `/export` to admin; backup (`wrangler d1 export --remote`) and restore into a scratch DB | NOT RUN | |
| 14 | Rollback: redeploy previous version (`wrangler rollback`) | NOT RUN | |
| 15 | Direct-entry question has exactly two buttons (Influencer 2 name, M_S Trading); Influencer 2 gives 3,000, M_S Trading 3,300; unanswered users cannot register and are not counted as M_S Trading; repeat /start keeps the first answer | NOT RUN | |
| 16 | Invalid affiliate link gives no discount and asks the question | NOT RUN | |
| 17 | CBE incoming SMS without FT reference: stored under a placeholder, never auto-approved; reviewer links it with `/link_credit` and a reason | NOT RUN | |
| 18 | Bot: real receipt screenshot (photo and file) and PDF are read; shown fields are editable; principal amount, not total debited; a wrong or unreadable file falls back to typed reference; reading alone never approves | NOT RUN | NOT RUN |
| 22 | First `/start` shows only the bilingual language picker (no prices); Amharic and English both complete registration; `/language` switch keeps fee, attribution and claim; returning user is not asked again | NOT RUN | |
| 23 | Notifications (approval, rejection, invitation) arrive in the language saved at the time of sending; invitation expiry shown in Addis time | NOT RUN | |
| 24 | Receipt processor stopped: customer is told to type the reference within about 3 minutes; restart resumes | NOT RUN | |
| 25 | Receiver phone: Sync now with the server unreachable shows **Disconnected** and does not advance "Last successful sync"; recovers to **Operational** (MC-AND-004) | NOT RUN | |
| 26 | Dashboard Operations shows the receipt reader's last poll and "Recent contact" only while it polls | NOT RUN | |
| 19 | Client dashboard: `/dashboard` link, sign-in on the client's phone, figures match a hand count of the test enrollments, CSV export, sign-out, unauthorized account refused | NOT RUN | |
| 20 | Attribution correction by admin with reason (Influencer 2 / M_S Trading only; Influencer 1 refused); price of an existing enrollment unchanged | NOT RUN | |
| 21 | Refund vs access revocation: revenue changes only for a recorded refund | NOT RUN | |

## 4. Production (only after written approval)
Separate production D1, bot, chat and secrets. Record release SHA and config. Back up before migrations. Smoke: `/health`, `/stats`, one real low-value enrollment with manual approval. Never reset the live DB or remove unrelated webhooks or chats.

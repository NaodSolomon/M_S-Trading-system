# Monday 14 Dec: client acceptance checklist and runbook (WO-13)

Nothing in this file has been run. Every row starts as **NOT RUN**. Record each result as LIVE PASS / FAIL / NOT RUN / BLOCKED, with date, tester and evidence location (private store, not Git).
Mocked, emulator and local results from MC-OVERNIGHT-001, MC-INTEGRATION-003 and MC-INTEGRATION-004 are **not** acceptance evidence.

Updated in MC-INTEGRATION-004 (WO-039) and MC-INTEGRATION-005A (WO-063: final attribution rules, Telegram-first enrollment, optional website). Related procedures: `samsung-m13-client-acceptance.md` (merchant phone), `physical-device-testing.md`, `telegram-local-testing.md` (live bot scenarios L1–L32), `client-dashboard.md`, `influencer-email-reporting.md`, `optional-website-demo.md`.

**Already approved by the owner (2026-12-12, on the emulator / local preview, appearance only):** the Android receiver visuals and the influencer email design. They need no repeated visual approval; physical-device appearance and runtime behaviour are still to be checked in section 2.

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
| Controlled live Telegram acceptance (L1–L32) | D07 | Results recorded | NOT RUN |
| `PAYMENT_FLOW_ENABLED=true` on the isolated live-test Worker for L23–L30 (synthetic references only) | D27 | Owner decision | OPEN |
| Influencer names, official masterclass name, course description, support contact | — | Owner text | OPEN |

**No-go:** if D01 is unresolved, do not enable `PAYMENT_FLOW_ENABLED` in any environment that real customers can reach. If D04/D02/D03 fail for a provider, keep its `AUTO_MATCH_*` off and use manual statement review (`/approve_statement`). If no reviewer exists (D05), do not launch payments.

## 1. Prepare the test environment (client-owned accounts, test bot and test chat first)
1. Client creates the Cloudflare account (free plan; confirm no paid auto-upgrade), a **test** bot in BotFather, and a private **test** chat with the bot as admin (invite users + approve join requests).
2. `wrangler login` (client account), `wrangler d1 create masterclass-test`, then put the id in a `wrangler.test.jsonc` copy. Do not commit account ids or tokens.
3. Secrets: `wrangler secret put TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (random 32+ chars), plus vars `ENVIRONMENT=test`, `TELEGRAM_MODE=live`, `MASTERCLASS_CHAT_ID`, `ADMIN_TELEGRAM_IDS`, `RECEIVING_ACCOUNTS` (suffixes only), `TELEGRAM_BOT_USERNAME`. Keep `ALLOW_SYNTHETIC_EVENTS=false`, `AUTO_MATCH_*=false` at first.
4. `wrangler d1 migrations apply DB --remote`; insert the real campaign and affiliate rows (Q01/Q02/Q49/Q53) with a reviewed SQL file.
5. Deploy to the test worker **only with owner approval**; set the webhook: `setWebhook` with `secret_token` and `allowed_updates=["message","callback_query","chat_join_request"]` (callback_query is required for the source questionnaire buttons).
6. BotFather: set the command menu to the nine customer commands (`docs/architecture/telegram-first-enrollment.md`). `/setdomain` only if the optional website is offered.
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
| 8 | Optional website only if offered: intake on real Android Chrome and real iPhone Safari | NOT RUN | NOT RUN |
| 9 | Forwarded join link from another account → declined | NOT RUN | |
| 10 | Rightful account joins; link revoked; `/link` reissue after expiry | NOT RUN | |
| 11 | Daily Influencer 1 email for the previous Addis day: generated at 00:05 EAT, delivered by the approved provider to the approved address; affiliate-link performance only (no self-reported section, no Influencer 2, no M_S Trading); no personal data, no other influencer, no client-wide revenue | NOT RUN | |
| 12 | `/pause` blocks enrollment; `/resume`; `/automatch off` | NOT RUN | |
| 13 | `/export` to admin; backup (`wrangler d1 export --remote`) and restore into a scratch DB | NOT RUN | |
| 14 | Rollback: redeploy previous version (`wrangler rollback`) | NOT RUN | |
| 15 | Direct-entry question has exactly two buttons (Influencer 2 name, M_S Trading); Influencer 2 gives 3,000, M_S Trading 3,300; unanswered users cannot register and are not counted as M_S Trading; repeat /start keeps the first answer | NOT RUN | |
| 16 | Invalid affiliate link gives no discount and asks the question | NOT RUN | |
| 17 | CBE incoming SMS without FT reference: stored under a placeholder, never auto-approved; reviewer links it with `/link_credit` and a reason | NOT RUN | |
| 18 | Bot: a receipt photo or PDF is refused politely and never downloaded; typed reference works. Optional website only: screenshot/PDF on a real phone suggests editable fields, principal amount (not total debited) | NOT RUN | NOT RUN |
| 19 | Client dashboard: `/dashboard` link, sign-in on the client's phone, figures match a hand count of the test enrollments, CSV export, sign-out, unauthorized account refused | NOT RUN | |
| 20 | Attribution correction by admin with reason (Influencer 2 / M_S Trading only; Influencer 1 refused); price of an existing enrollment unchanged | NOT RUN | |
| 21 | Refund vs access revocation: revenue changes only for a recorded refund | NOT RUN | |

## 4. Production (only after written approval)
Separate production D1, bot, chat and secrets. Record release SHA and config. Back up before migrations. Smoke: `/health`, `/stats`, one real low-value enrollment with manual approval. Never reset the live DB or remove unrelated webhooks or chats.

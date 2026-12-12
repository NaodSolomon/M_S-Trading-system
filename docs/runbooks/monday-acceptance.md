# Monday 14 Dec: client acceptance checklist and runbook (WO-13)

Nothing in this file has been run. Every row starts as **NOT RUN**. Record each result as LIVE PASS / FAIL / NOT RUN / BLOCKED, with date, tester and evidence location (private store, not Git).
Mocked, emulator and local results from MC-OVERNIGHT-001, MC-INTEGRATION-003 and MC-INTEGRATION-004 are **not** acceptance evidence.

Updated in MC-INTEGRATION-004 (WO-039). Related procedures: `samsung-m13-client-acceptance.md` (merchant phone), `physical-device-testing.md`, `telegram-local-testing.md` (live bot scenarios L1–L22), `client-dashboard.md`, `influencer-email-reporting.md`.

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
| Controlled live Telegram acceptance (L1–L22) | D07 | Results recorded | NOT RUN |
| Influencer names, official masterclass name, course description, support contact | — | Owner text | OPEN |

**No-go:** if D01 is unresolved, do not enable `PAYMENT_FLOW_ENABLED` in any environment that real customers can reach. If D04/D02/D03 fail for a provider, keep its `AUTO_MATCH_*` off and use manual statement review (`/approve_statement`). If no reviewer exists (D05), do not launch payments.

## 1. Prepare the test environment (client-owned accounts, test bot and test chat first)
1. Client creates the Cloudflare account (free plan; confirm no paid auto-upgrade), a **test** bot in BotFather, and a private **test** chat with the bot as admin (invite users + approve join requests).
2. `wrangler login` (client account), `wrangler d1 create masterclass-test`, then put the id in a `wrangler.test.jsonc` copy. Do not commit account ids or tokens.
3. Secrets: `wrangler secret put TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (random 32+ chars), plus vars `ENVIRONMENT=test`, `TELEGRAM_MODE=live`, `MASTERCLASS_CHAT_ID`, `ADMIN_TELEGRAM_IDS`, `RECEIVING_ACCOUNTS` (suffixes only), `TELEGRAM_BOT_USERNAME`. Keep `ALLOW_SYNTHETIC_EVENTS=false`, `AUTO_MATCH_*=false` at first.
4. `wrangler d1 migrations apply DB --remote`; insert the real campaign and affiliate rows (Q01/Q02/Q49/Q53) with a reviewed SQL file.
5. Deploy to the test worker **only with owner approval**; set the webhook: `setWebhook` with `secret_token` and `allowed_updates=["message","callback_query","chat_join_request"]` (callback_query is required for the source questionnaire buttons).
6. BotFather `/setdomain` for the Login Widget domain.
7. Build `:app:assembleProductionDebug` (after real templates exist) and record the APK SHA-256.

## 2. Real device and paired evidence (per provider)
Use `docs/evidence/device-feasibility-checklist.md`. Then write real templates in `parser/`, add fixtures derived from redacted real samples, add template ids to `ALLOWED_TEMPLATES`, and rebuild.

## 3. Acceptance matrix
| # | Scenario | CBE | Telebirr |
|---|---|---|---|
| 1 | Direct enrollment, pay 3,300, manual entry, SMS-first | NOT RUN | NOT RUN |
| 2 | Referral link, pay 3,000, receipt QR (if any) / manual, receipt-first | NOT RUN | NOT RUN |
| 3 | Underpaid / wrong amount → review, no access | NOT RUN | NOT RUN |
| 4 | Wrong receiving account → review | NOT RUN | NOT RUN |
| 5 | Same reference claimed by second account (stolen receipt) → review, one allocation max | NOT RUN | NOT RUN |
| 6 | Duplicate SMS / app restart / phone offline 10 min → one credit, delivered later | NOT RUN | NOT RUN |
| 7 | Device revoked → events refused; `/devices` shows status | NOT RUN | NOT RUN |
| 8 | Customer intake on real Android Chrome and real iPhone Safari | NOT RUN | NOT RUN |
| 9 | Forwarded join link from another account → declined | NOT RUN | |
| 10 | Rightful account joins; link revoked; `/link` reissue after expiry | NOT RUN | |
| 11 | Daily Influencer 1 email for the previous Addis day: generated at 00:05 EAT, delivered by the approved provider to the approved address; affiliate-link and self-reported shown separately; no personal data, no other influencer, no client-wide revenue | NOT RUN | |
| 12 | `/pause` blocks enrollment; `/resume`; `/automatch off` | NOT RUN | |
| 13 | `/export` to admin; backup (`wrangler d1 export --remote`) and restore into a scratch DB | NOT RUN | |
| 14 | Rollback: redeploy previous version (`wrangler rollback`) | NOT RUN | |
| 15 | Direct-entry questionnaire: each answer gives the right fee (Influencer 1/2 3,000; ads, friend, other 3,300); repeat /start keeps first answer | NOT RUN | |
| 16 | Invalid affiliate link gives no discount and asks the question | NOT RUN | |
| 17 | CBE incoming SMS without FT reference: stored under a placeholder, never auto-approved; reviewer links it with `/link_credit` and a reason | NOT RUN | |
| 18 | Receipt screenshot/PDF on a real phone: fields suggested, editable, principal amount (not total debited); manual entry works when recognition fails | NOT RUN | NOT RUN |
| 19 | Client dashboard: `/dashboard` link, sign-in on the client's phone, figures match a hand count of the test enrollments, CSV export, sign-out, unauthorized account refused | NOT RUN | |
| 20 | Attribution correction by admin with reason; price of an existing enrollment unchanged | NOT RUN | |
| 21 | Refund vs access revocation: revenue changes only for a recorded refund | NOT RUN | |

## 4. Production (only after written approval)
Separate production D1, bot, chat and secrets. Record release SHA and config. Back up before migrations. Smoke: `/health`, `/stats`, one real low-value enrollment with manual approval. Never reset the live DB or remove unrelated webhooks or chats.

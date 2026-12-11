# Decision register

Updated 2026-12-10 (MC-OVERNIGHT-001). Status values: CONFIRMED · PROPOSED (provisional default in code, needs client sign-off) · OPEN · BLOCKED.
Overall go/no-go for collecting real payments: **NO-GO** (D01, D04, D05 blocked). Local synthetic development: GO (owner authorization MC-OVERNIGHT-001).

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
| D08 | Attribution and report window (Q05, Q49–Q54) | PROPOSED | First-touch, frozen at enrollment creation; unknown code rejected (user may retry without code). Reports at 00/06/12/18 Addis (21/03/09/15 UTC), counts only, no revenue. Recipient = `affiliates.report_chat_id`. | Client | Sat 12 Dec | — |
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

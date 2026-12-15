# Telegram conversation — final flow (MC-TELEGRAM-FINAL-001)

This supersedes the MC-INTEGRATION-005B flow documents where they differ. Customer wording is in `apps/worker/src/telegram/messages.ts` (EN-01..EN-55, the 007C additions, and P-TG-01..04). The handlers are in `apps/worker/src/telegram/customer.ts` and the routing in `webhook.ts`.

Not restored from 005B: confirming or editing receipt fields, typing an amount, entering payer digits, or approving on a receipt alone. The receipt flow stays as follows. The customer chooses the receiving account, then sends a screenshot, a PDF or a reference. The processor reads only the reference. A reliable reference creates the claim; an unreadable one asks for the reference to be typed. The receipt is read-only evidence. Independent merchant verification is always required.

## 1. Commands

Telegram's menu shows only the three public commands to customers, plus two admin commands in each admin's own chat (`scripts/telegram-commands.mjs`). The menu is not authorization: every command is checked by the Worker.

| Command | In menu | Handler | Who | Notes |
|---|---|---|---|---|
| `/start [ref_CODE]` | Customer | `start` → `home` | Everyone (staging: listed testers only, Phase A gate) | A valid affiliate link is recorded on first touch, before the language step. The test or demo notice appears here only. |
| `/status` | Customer | `status` | Everyone | Read-only; see §3 |
| `/help` | Customer | `menu` (admins: admin help plus the customer command list) | Everyone | Buttons depend on state; see §4 |
| `/dashboard` | Admin | `dashboardLoginCommand` | Dashboard roles (owner/viewer) | Anyone else gets EN-54 (the not-understood reply), audited as `dashboard_denied` |
| `/health` | Admin | `commands.health` | `ADMIN_TELEGRAM_IDS` | Anyone else gets EN-54, audited as `admin_denied`. Now also reports the presentation mode. |
| `/about`, `/masterclass` | — | `about` | Everyone | Same handler as the About button. Without a saved language the picker comes first. |
| `/register` | — | `register` | Everyone | Never creates a second enrollment |
| `/pay` | — | `pay` | Registered | Starts the payment step (= Submit Receipt) |
| `/payment` | — | `status` | Everyone | Alias |
| `/access`, `/link` | — | `access` | Paid | New personal invitation if the old one expired |
| `/cancel` | — | `cancel` | Everyone | Ends the current step only |
| `/support` | — | `support` | Everyone | Ticket compose if enabled, otherwise the contact or EN-42 |
| `/language` | — | `languagePicker('m')` | Everyone | Keeps any open payment step |
| Admin operations (`/stats`, `/pending`, `/claim`, `/approve`, `/approve_statement`, `/reject`, `/refund`, `/pause`, `/resume`, `/automatch`, `/devices`, `/paircode`, `/revoke_device`, `/participant`, `/enrollment`, `/revoke_access`, `/correct_source`, `/resend_report`, `/affiliate_links`, `/credits`, `/link_credit`, `/report`, `/retry`, `/export`) | — | `admin/index.ts` | `ADMIN_TELEGRAM_IDS` | Unchanged; denied ones are audited and answered like an unknown command |

## 2. Journey

**New customer**
1. `/start` (optionally `ref_CODE`): the bilingual language picker.
2. The language is saved.
3. Affiliate link: the fee is shown at once (Kmoney, 3,000 ETB). No link, or an unknown one: the neutral two-option question (Bertemios / M_S Trading).
4. The server-calculated fee is shown, with the discount lines for Bertemios. Buttons: Register Now, About the Masterclass.
5. Register: the enrollment is created with the fee fixed. Buttons: Payment Information, Submit Receipt.
6. Submit Receipt: receiving account → receipt or reference → claim (EN-16..EN-25). Only when the payment flow is enabled.

**Returning customer** (`/start` again)
- Language and first-touch attribution are kept. A later link or answer never changes them.
- Before enrolling: the question again (if unanswered) or the fee.
- Enrolled: the `/status` view (§3). If a payment step is still open, the view offers Continue and Cancel.
- Expired (30 minutes), cancelled, completed or superseded steps are never revived. A cancelled receipt job never reports back.

## 3. `/status`

Read-only. No claim, enrollment or step is created or changed. The one exception is the established access recovery: a verified customer with no invitation yet gets one created on first view, as before.

| State | Message | Buttons |
|---|---|---|
| Not registered | EN-13 | Register Now · Main Menu |
| Registered, nothing submitted | EN-12 | Payment Information · Submit Receipt · Contact Support |
| Choosing the receiving account | P-TG-01 | Continue · Cancel · Main Menu |
| Waiting for receipt or reference | P-TG-02 | Continue · Cancel · Main Menu |
| Reference must be typed | P-TG-03 | Continue · Cancel · Main Menu |
| Receipt being read | EN-19 | Check Status · Cancel |
| Claim submitted / waiting for independent merchant credit | EN-26 | Check Status · Contact Support |
| Manual review | EN-27 | Check Status · Contact Support |
| Amount does not match (from merchant evidence) | EN-28 | Contact Support · Check Status |
| Transaction already allocated (from merchant evidence) | EN-30 | Contact Support |
| Rejected | EN-29 | Submit Receipt Again · Contact Support |
| Verified, invitation created now | EN-31 | Join Masterclass (link) · Contact Support |
| Verified, invitation still valid | EN-32 | Join Masterclass (link) · Contact Support |
| Verified, invitation expired | EN-33 | Get New Invitation · Contact Support |
| Verified, invitation could not be created | EN-35 | Get New Invitation · Contact Support |
| Already admitted | EN-36 | My Enrollment · Help · Contact Support |
| Refunded, cancelled or entitlement revoked | EN-37 | Contact Support |

An open claim (pending or review) takes precedence over an open step. A receipt that was sent or read is never described as verified.

## 4. Buttons by state

| Where | Buttons |
|---|---|
| Language picker | አማርኛ · English (`l:am|en:s|b|m|a`; s = start, b = unknown link, m = change, a = About) |
| Question | Bertemios · M_S Trading (single-use nonce) |
| Fee | Register Now · About the Masterclass (affiliate: + Contact Support) |
| `/help`, new customer | Register Now · About the Masterclass / Contact Support · Change Language |
| `/help`, registered, no open step | Submit Receipt · Check Status / Payment Information / Contact Support · Change Language |
| `/help`, registered, open step | Continue · Cancel / Check Status · Payment Information / Contact Support · Change Language |
| `/help`, verified or other | Check Status · Community Access / Contact Support · Change Language |
| About (last message) | Register Now (or My Enrollment if enrolled) · Main Menu |
| Payment information | Submit Receipt · Contact Support (no account details configured: Contact Support · Main Menu) |
| Receiving account | CBE · telebirr · Cancel |
| Receipt step | Enter Reference Manually · Cancel |
| Reading / reference step | Cancel |
| Unreadable reference | Send Another Receipt · Cancel |
| Unsupported file / reader unavailable | Send Another Receipt or Try Again · Enter Reference Manually |
| Invalid reference | Try Again · Contact Support · Cancel |
| After Cancel | Check Status · Main Menu |
| Support compose | Cancel |

Menu, language and status buttons expire 7 days after their message was sent. Payment-step buttons work only with the current step's nonce. Callback data is accepted only from the chat owner in a private chat.

**Continue** reopens the open step with fresh buttons. With no open step it goes to the customer's current place (question, fee or status). **Cancel** deletes only the step (`bot_flows`) and cancels its unfinished receipt job. Enrollments, claims, merchant credits, receipt evidence and the audit log stay.

**Change Language** during a payment step saves the new language and shows the same step again in it. The receiving account and any receipt read so far are kept.

## 5. About and long messages

- The text comes from `docs/content/masterclass/about.{en,am}.txt`, bundled by `scripts/about-content.mjs`, in the saved language. English falls back to the Amharic master copy until the English one is supplied.
- `sendReply` splits any reply over 4,000 visible characters. It cuts at blank lines first, then line breaks, then spaces. It never cuts inside `<b>…</b>`, an HTML entity, an emoji or an Amharic grapheme. The size is measured the way Telegram measures it: text after HTML parsing, in UTF-16 units.
- The parts go in order, with the buttons under the last one. If a part fails, the rest are not sent (no gaps, no reordering). Every long reply is read-only, so sending `/about` or `/help` again recovers.
- Outbox notices (claims, rejections, invitations) are short single messages.

## 6. Presentation

| Environment | `TELEGRAM_MODE` | `PRESENTATION_MODE` | Shown once at `/start` |
|---|---|---|---|
| Automated QA / local mock | `mock` | any | nothing |
| Internal QA (staging today) | `live`, `ENVIRONMENT=test` | unset, `qa` or anything unknown | EN-55 "TEST BOT: synthetic testing only. Do not send real money." (EN and AM) |
| Restricted client demonstration | `live`, `ENVIRONMENT=test` | `demo` | P-TG-04 "RESTRICTED DEMONSTRATION: real enrollment and payments are not available in this bot. Do not send any money." (EN and AM) |
| Commercial production | `live`, `ENVIRONMENT=production` | ignored (reported by `/health`) | nothing |

Presentation changes wording only. The Phase A tester gate, the payment flow, auto-matching, synthetic events, email and group access are configured separately and are identical in `qa` and `demo` (unit-tested). With the payment flow off, the fee view and Register reply EN-09 "Registration is not open at the moment", which is accurate.

# Telegram-first enrollment (WO-056, WO-057)

Status: implemented in MC-INTEGRATION-005A and tested with the **mock** Telegram transport only. No live Telegram message has been sent; the 22+ live scenarios in `docs/runbooks/telegram-local-testing.md` are pending.

The Telegram bot is the primary customer product. A customer can go from first contact to admission without opening the website. The website (`docs/runbooks/optional-website-demo.md`) is an optional extra and uses the same services.

## Customer journey

```
/start [ref_<CODE>]
  ├─ valid Influencer 1 code ───────────────► source = influencer1 (link), fee 3,000 ETB, no question
  └─ no code / invalid code ─► "How did you hear about our Trading Masterclass?"
                                [<Influencer 2 name>] [M_S Trading]
                                  ├─ Influencer 2 ─► fee 3,000 ETB
                                  └─ M_S Trading ─► fee 3,300 ETB
        (unanswered: stays pending; /register asks the question first; never defaults to M_S Trading)
/register ─► enrollment created at the server's price (immutable), shows payment instructions
/pay ─► [CBE] [telebirr] [/cancel] ─► reference ─► last 4 payer digits ─► claim submitted
/status ─► registered / being verified / with a reviewer / not accepted (send /pay again) / confirmed
(admin approves after checking merchant evidence) ─► personal invite link ─► join request ─► admitted
/access ─► new personal link if the old one expired
```

Every reply ends with the next action ("Next: send /register…", "Then send /pay…"). A repeated `/start` resumes: before registration it shows the fee and next step (or the question again if unanswered); after registration it says "Welcome back to M_S Trading." with the current status. A finalized answer is never asked again.

Transcripts of all three flows plus edge cases: `docs/evidence/mc-integration-005a/telegram-transcripts.md`.

## Final command list (MC-TG-002)

| Command | Purpose |
|---|---|
| `/start` | Welcome, fee, next step; `ref_<CODE>` deep link for Influencer 1 |
| `/masterclass` | About the masterclass (configured `COURSE_DESCRIPTION`; nothing invented when unset) |
| `/register` | Register (asks the source question first if unanswered) |
| `/pay` | Submit a payment reference after paying |
| `/status` | Enrollment and payment status |
| `/access` | New personal join link if the old one expired |
| `/cancel` | Stop the current step |
| `/support` | How to get help (`SUPPORT_CONTACT`, or generic guidance when unset) |
| `/help` | This list |

Kept as silent aliases for older links and menus: `/payment` → `/status`, `/link` → `/access`. Admin commands are unchanged and only work for `ADMIN_TELEGRAM_IDS` in a private chat. **The BotFather menu was not changed**; when live testing is authorized, set it to the nine commands above (`setMyCommands`), then MC-TG-002 can close.

## Implementation

| Piece | File |
|---|---|
| Customer commands, question, claim conversation | `apps/worker/src/telegram/customer.ts` |
| Update routing, attachment refusal, callback checks | `apps/worker/src/telegram/webhook.ts` |
| Source question and first touch | `apps/worker/src/attribution/index.ts` |
| Shared enrollment and claim services (bot and website) | `apps/worker/src/enrollment/service.ts` (`createEnrollment`, `submitClaim`, `enrollmentOpen`) |
| Conversation state | table `bot_conversations` (migration 0003) |

**One registration system.** `createEnrollment()` and `submitClaim()` are the only writers of enrollments and claims; the bot and the website both call them. The website adds only its browser key and its amount check.

**Claim conversation.** One `bot_conversations` row per user: `claim_provider` → `claim_reference` → `claim_payer`, expiring after 30 minutes. It holds the enrollment id, provider and normalized reference, no raw message text and no receipt; it is deleted when the claim is created, cancelled or expired. The amount is always the enrollment's own price; the customer never types an amount. Payer digits must be exactly 4 digits. The reference is checked by the same normalization as the website (`invalid_reference`). Existing limits apply: one open claim at a time, at most 5 claims per enrollment, and a rejected claim can be resubmitted.

**Isolation.** Plain text is treated as a conversation answer only in a private chat, from the same user, while their row is unexpired. Group messages, other users and forwarded admin commands are unaffected (`tests/e2e/telegram-first.test.ts`).

**Security kept.** Telegram identity binding (`from.id` in a private chat), callback nonce, expiry and replay protection, admin authorization, first-touch attribution, immutable prices and unique payment allocation are unchanged. Approval still requires an admin who has checked merchant evidence; automatic matching stays off.

## Receipt files in Telegram (WO-057)

**Decision for the MVP: the bot does not read receipt files.** A photo or document is answered with "I cannot read screenshots or PDFs sent here, and I do not download them. Please type the reference instead (send /pay to start)." `getFile` is never called. Typed reference entry is the supported path.

Why native attachment recognition is not in the MVP:

| Concern | Finding |
|---|---|
| Browser code does not transfer | The website's OCR, PDF and QR reading runs in the customer's browser (tesseract.js, pdf.js, jsQR; ~8 MB of assets). In Telegram there is no customer browser; the file would have to be downloaded and processed on our side. |
| Cloudflare Worker limits | Workers have tight CPU-time and memory limits (128 MB). Wasm Tesseract on a full-size screenshot needs seconds of CPU and large memory; it is not a reliable fit, and PDF rendering adds more. |
| Privacy | Downloading the file means receipt contents (names, account fragments, balances) reach our infrastructure. Today they never do. It would need a consent text, a retention rule (process in memory, store nothing) and an update to the privacy notice. |
| Third parties | Sending receipts to an external OCR or AI service is not allowed. |
| Proof value | Even perfect recognition would not prove payment: approval still needs merchant evidence. Recognition only saves typing. |

Compliant options if the owner wants it later:
1. **Telegram Mini App** (a web page opened inside Telegram) reusing the website's browser-local reader. Keeps files on the device. Needs a public https host for the page, which is a release decision.
2. **Server-side OCR** on separate compute that allows longer CPU (for example a container or a small VM running Tesseract), with in-memory processing and no storage. Adds hosting cost and a privacy review.
3. **QR-only reading** (smaller, cheaper) on the server for CBE receipts whose QR carries the FT reference. Still requires downloading the file.

Until one is approved, manual entry stays the MVP path (MC-TG-003).

## Payment-policy gate

The bot collects only a reference to a payment the customer made outside Telegram, for a payment architecture that is still an open release gate (payment architecture under Telegram's rules). No payment is collected in Telegram, `PAYMENT_FLOW_ENABLED` stays off in production configuration, and nothing here is a workaround for Telegram's payment requirements.

## Tests

- `tests/e2e/telegram-first.test.ts`: three bot-only journeys to admission and analytics; attachments never downloaded; bad input, `/cancel`, open claim, rejected-claim resubmission; 30-minute expiry and isolation from other users and groups; enrollment closed.
- `tests/e2e/attribution.test.ts`: the two-button question and callback security.
- `tests/e2e/telegram-bot.test.ts`: command wording and admin authorization.
- `scripts/smoke-local.mjs`: a Telegram-first block against real `wrangler dev` + local D1 (Influencer 2 answer → `/register` → `/pay` → telebirr → reference → 4821; checks price, basis and amount 300000).

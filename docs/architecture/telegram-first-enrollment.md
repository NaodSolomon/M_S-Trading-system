# Telegram-first enrollment (WO-056/057, updated for WO-064..080)

Status: implemented and tested with the **mock** Telegram transport and generated synthetic receipts (MC-INTEGRATION-005B, 2026-12-13). No live Telegram message has been sent; scenarios L1–L36 in `docs/runbooks/telegram-local-testing.md` are pending.

The whole customer enrollment happens in the Telegram bot, in English or Amharic. The customer website is **retired** (off by default; see "Retired website" below). The private client dashboard is unchanged.

## Customer journey

```
/start [ref_<CODE>]
  ├─ valid Influencer 1 code: recorded now (first touch), before the language step
  ▼
First contact only: bilingual welcome  [🇪🇹 አማርኛ] [English]   (no price, no question)
  ▼  (saved; returning users skip this)
  ├─ valid link ───────────► "Your enrollment fee is 3,000 ETB."         [Register Now] [About] [Support]
  └─ no / invalid link ───► "How did you hear about our masterclass?"   [<Influencer 2 name>] [M_S Trading]
                               ├─ Influencer 2 ─► "Your enrollment fee is 3,000 ETB."
                               └─ M_S Trading ─► "Your enrollment fee is 3,300 ETB."
        (unanswered: stays pending; Register Now asks the question first; never defaults to M_S Trading)
[Register Now] ─► enrollment at the server's price (immutable) ─► [Payment Information] [Submit Receipt] [Support]
[Submit Receipt] ─► [CBE] [telebirr] [Cancel]
   ─► "Please send a screenshot or PDF…" (privacy line)   [Enter Reference Manually] [Cancel]
       ├─ photo / image / PDF ─► "Receipt received…" ─► processor reads it ─► details [Confirm] [Edit Details] [Send Another Receipt]
       │      ├─ unreadable / OCR≠QR ─► [Send Another Receipt] [Enter Reference Manually]
       │      ├─ unsupported / protected ─► same, with "We could not open this file…"
       │      └─ processor down ─► [Try Again] [Enter Reference Manually]
       └─ manual ─► reference ─► (4 payer digits) ─► claim
   [Confirm] ─► amount must equal the fee (otherwise: mismatch message, nothing submitted)
             ─► 4 payer digits if the receipt had none ─► canonical claim ─► "We have received your payment details."
[Check Status] ─► waiting to confirm / under review / not accepted [Submit Receipt Again] / verified [Join Masterclass]
(admin approves after checking merchant evidence) ─► M30 personal invitation (Addis time expiry) ─► join request ─► admitted
```

Received or recognised never means verified. Verification is the existing backend rule: an independent merchant credit plus review (automatic matching stays off).

Details:
- Language: `docs/architecture/telegram-language-management.md`.
- Receipts: `docs/architecture/native-telegram-receipt-processing.md`.
- Wording: `docs/localization/telegram-message-catalog-en.md` and `-am.md`.
- Transcripts: `docs/evidence/mc-integration-005b/transcript-en.md` and `transcript-am.md`.

## Final command list (MC-TG-002)

Buttons drive the journey; commands are shortcuts. Menu for BotFather (`setMyCommands`), wording from the founder's final 007B conversation documents (EN PDF and AM DOCX "Command menu" tables). **Not applied**; applying it needs the owner's authorization:

| Command | English description | Amharic description (founder final) |
|---|---|---|
| `/start` | Start or continue | ይጀምሩ ወይም ይቀጥሉ |
| `/masterclass` | About the masterclass | ስለ ማስተርክላሱ |
| `/register` | Register now | አሁን ይመዝገቡ |
| `/pay` | Submit a receipt or transaction reference | ደረሰኝ ወይም የግብይት ማጣቀሻ ቁጥር ያስገቡ |
| `/status` | Check your enrollment | ምዝገባዎን ያረጋግጡ |
| `/access` | Get your community invitation | የማህበረሰብ መጋበዣዎን ያግኙ |
| `/cancel` | Cancel the current step | የአሁኑን ደረጃ ይሰርዙ |
| `/support` | Contact support | ድጋፍ ያግኙ |
| `/help` | Main menu | ዋና ማውጫ |
| `/language` | Change language | ቋንቋ ይቀይሩ |

BotFather supports per-language menus (`language_code: "am"`). Kept as silent aliases: `/payment` → `/status`, `/link` → `/access`. Admin commands are unchanged, English only, and only work for `ADMIN_TELEGRAM_IDS` in a private chat.

## Implementation

| Piece | File |
|---|---|
| Customer conversation, buttons, claim flow, receipt outcomes | `apps/worker/src/telegram/customer.ts` |
| Message catalogue (EN/AM), `t()`, `birr()`, `addisDateTime()` | `apps/worker/src/telegram/messages.ts` |
| Update routing, attachments, callback checks, mock-only file routes | `apps/worker/src/telegram/webhook.ts` |
| Receipt jobs: queue, processor routes, sweep | `apps/worker/src/receipts/index.ts` |
| Receipt processor service (runs outside the Worker) | `services/receipt-processor/` |
| Source question and first touch | `apps/worker/src/attribution/index.ts` |
| Shared enrollment and claim services | `apps/worker/src/enrollment/service.ts` (`createEnrollment`, `submitClaim`) |
| State | `participants.language`, `bot_flows`, `receipt_jobs` (migration 0004) |

**One registration system.** `createEnrollment()` and `submitClaim()` remain the only writers of enrollments and claims.

**Claim flow state.** One `bot_flows` row per user:
- Steps: `claim_provider`, `claim_receipt`, `claim_processing`, `claim_confirm`, `claim_reference`, `claim_payer`, `claim_edit_reference`, `claim_edit_amount`. The row expires 30 minutes after the last step.
- Contents: provider, normalized reference, amount, 4-digit payer hint, the receipt job id and a nonce. No raw text or file is stored.
- Lifecycle: deleted before the claim is created (so a second Confirm finds nothing), and on cancel or expiry. The 0003 `bot_conversations` table is no longer used and is kept for history.

**Buttons and callbacks.** Callback data is untrusted. Only these shapes are accepted, and only from the chat owner in a private chat:
- `src:<nonce>:(i2|ad)`: the questionnaire answer, single-use and bound to the user.
- `l:(en|am):(s|b|m)`: the language picker.
- `n:<action>`: an allowlisted menu action.
- `f:<nonce>:<action>`: a flow step. Valid only with the current step's nonce, which rotates on every step, and only for an action that step allows.

Menu and language buttons on messages older than 7 days are refused. Nothing in callback data is executed.

**Security kept.** Telegram identity binding, first-touch attribution, immutable prices, unique payment allocation, admin review and the payment-policy gate are unchanged. A language change touches only `participants.language`.

## Retired website (WO-070)

`/api/*` and `/` return 404 unless `ENROLLMENT_WEBSITE_ENABLED=true`, or the local demo flag `WEBSITE_DEMO` is set.
- The code stays in `apps/worker/src/enrollment/` and `apps/worker/public/` for possible later reuse.
- `npm run dev:demo` still shows it locally.
- `/brand/*` and `/favicon.png` stay served (the dashboard uses them).
- The dashboard, its auth, the reporting routes, the device API and the shared enrollment/claim services are untouched.
- The bot never links to the website.
- The browser-side receipt reader (`apps/worker/public/receipt.js`) is kept. The server-side reader reuses the same extractor (`extractReceiptDetails` in `packages/domain`).

## Payment-policy gate

The bot records a reference to a payment made outside Telegram. The payment architecture under Telegram's rules is still an open release gate:
- No payment is collected in Telegram.
- `PAYMENT_FLOW_ENABLED` stays off in production configuration.
- Nothing here works around Telegram's payment requirements.

## Tests

- `tests/e2e/telegram-native.test.ts` (25): bilingual welcome, saved language across restarts, `/language` and menu change, invalid/expired/foreign/group language presses, affiliate persistence across language changes, no early price, catalogue coverage (placeholders, Amharic, buttons), native receipts end to end (screenshot, PDF, telebirr, correction, conflict, manual, unsupported, processor down, timeout, duplicates, rate limit, wrong state, cancel during processing, language change mid-flow, notice language at delivery), processor route auth and strict schema, stored-field minimisation and retention, token/URL non-disclosure, mock-route gating, website off by default.
- `tests/e2e/telegram-first.test.ts` (5): three bot-only journeys to admission and analytics, conversation safety.
- `tests/integration/receipt-reader.test.ts` (8) and `receipt-processor.test.ts` (2): reader and processor service.
- `scripts/smoke-local.mjs`: language picker, saved language, bot-only enrollment, receipt routes, on real `wrangler dev` + local D1.

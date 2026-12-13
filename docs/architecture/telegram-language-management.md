# Telegram language management (WO-064..068)

Status: implemented and mock-tested (MC-INTEGRATION-005B). No live Telegram test yet.

## Behaviour

| Situation | What happens |
|---|---|
| First contact (`participants.language` is NULL) | Bilingual welcome (W00) with **[🇪🇹 አማርኛ] [English]** in one row, equal style. No price, question or discount. Telegram's own `language_code` is **not** used to pre-select, so the customer always chooses |
| First contact through a valid Influencer 1 link | The link is recorded as first-touch attribution **before** the picker, so picking a language (or abandoning) cannot lose it. After the pick: M01 with 3,000 ETB, no question |
| First contact through an invalid link | Picker, then "We could not recognize that link…" with the two-option question |
| Language chosen | Saved in `participants.language` (`'en'` or `'am'`, CHECK constraint, migration 0004). The next step appears in that language |
| Returning user | No picker. `/start` resumes where they are (question, fee, flow step or status) in the saved language |
| Existing participants from before 0004 | NULL language, so they get the picker at their next `/start` |
| Change later | `/language`, or **Change Language** in the main menu. Picker, then "Your language has been updated to English." / "የቋንቋ ምርጫዎ ወደ አማርኛ ተቀይሯል።" followed by the **same step** with fresh buttons |
| Language change during a receipt read | The job continues. The customer sees "still reading" in the new language, and the result notice is rendered in the new language |
| Asynchronous messages | Receipt results and claim rejections are queued in the outbox **without text** and rendered at delivery in the language saved at that moment. The M30 invitation is rendered when the invite is issued, in the current language, with the expiry in Addis Ababa time (UTC+3, `dd/mm/yyyy HH:MM`) |
| Admin messages | English only (M24–M29 and all admin commands) |

A language change writes only `participants.language`. It never changes acquisition source, affiliate attribution, discount, price, enrollment, claims, receipt jobs, entitlements, invitations or membership. Tests check this field by field.

## Callback security

Language buttons carry `l:<en|am>:<origin>`. The origin is `s` (start), `b` (bad link) or `m` (menu/settings).
- Accepted only in the presser's own private chat (`from.id` = chat id, not a bot).
- Accepted only on messages younger than 7 days. Inaccessible old messages count as expired.
- Other values are refused with M37.
- A replay just sets the same language again, which is harmless and idempotent.
- Another user cannot change someone else's language: a press is always applied to the presser's own record.

## Catalogue

All customer strings live in `apps/worker/src/telegram/messages.ts`:
- `MESSAGES` (63 entries) and `BUTTONS` (25), each in `en` and `am`. Each carries its specification ID and an `approved` flag.
- `t(lang, key, vars)` fills `{placeholders}`. It HTML-escapes variables (Telegram HTML mode, only `<b>` and `<code>`) and throws on a missing variable, so a customer can never see `{fee}`.
- Wording sources: the owner's revised English document (English) and revised Amharic document (authoritative Amharic). P-numbered entries are developer proposals awaiting owner review.
- Generated catalogues: `docs/localization/telegram-message-catalog-en.md` / `-am.md`. Coverage: `docs/localization/localization-coverage-report.md`.

Not translated: provider names (CBE, telebirr), transaction references, account suffixes, the configured Influencer 2 name, the campaign title, slash commands and URLs. The receipt's own status word (for example "completed") is shown as printed on the receipt.

## Adding a language later

1. Add the code to `LANGS` in `messages.ts` and to the CHECK constraint (new migration).
2. Add the text to every entry. Type-checking and the catalogue coverage test fail until all entries have it.
3. Add a picker button.

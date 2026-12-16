# Localization coverage report (MC-INTEGRATION-005B, WO-064 / WO-068; counts refreshed in MC-OVERNIGHT-002)

Source of truth at runtime: `apps/worker/src/telegram/messages.ts`. The two catalogues (`telegram-message-catalog-en.md`, `telegram-message-catalog-am.md`) are generated from it. The owner's documents in this folder are unchanged copies (commit `47c217a`):

- English: `MS_Trading_Telegram_Conversation_Flow_EN_Revised.docx`
- Amharic (authoritative wording): `m_s_trading_telegram_conversation_flow_amharic_revised_005b.md`

Where the documents conflicted with the 005B package, the package won (no prices before attribution, exactly two questionnaire buttons, no persuasion, no internal details).

## 1. Specification IDs

| Range | In both specs | Mapped to a runtime key | Notes |
|---|---|---|---|
| M01–M23 | 23 | 23 | Customer messages |
| M24, M29 | 2 | English admin text | Admin-only by design (package: M24–M29 stay English). M25–M28 are not in either document. |
| M30–M48 | 19 | 19 | Customer messages |
| N01–N14 | 14 | 14 | New in the revised specs (receipt flow, recovery) |
| **Total** | **58** | **56 customer + 2 admin** | No spec ID is unmapped. |

Several spec IDs share one runtime key where the text is identical (for example M02/M10/M18/M44 → `registered`). The mapping per key is in the catalogues' "Spec ID" column.

The 005B package added W00 (bilingual welcome, exact package copy) and W01 (language-changed confirmation, exact package copy for both languages).

## 2. Runtime catalogue

| | Total | Owner-approved wording (spec or package) | Developer-proposed (P-series) |
|---|---|---|---|
| Messages | 72 | 38 | 34 (P01–P26, P28 ×7 receipt-status words, P29) |
| Buttons | 25 | 24 | 1 (P27) |

Every message and button exists in both English and Amharic. The automated test `tests/e2e/telegram-native.test.ts` checks, for every key in both languages:

- the same set of `{variables}` in English and Amharic;
- no `{` `}` left in rendered text;
- every Amharic message (other than variable-only ones) contains Ethiopic script;
- variables are HTML-escaped, Unicode passes through;
- Amharic button labels contain no English text in parentheses;
- a missing variable at runtime throws instead of sending a broken message.

Not translated by design: provider names (CBE, telebirr), transaction references, account suffixes, the configured Influencer 2 name, the campaign title, slash commands, URLs. Admin messages and admin commands are English only.

**Kept from the Amharic document as written:** message bodies such as N01/N02 keep the English terms in parentheses (for example "ሚስጥር ቁጥርዎን (PIN)"), because the owner's Amharic text has them there. Only button labels are kept free of parenthesised English.

**Engineering notes not shown to customers:** the documents' annotations ("note to developer", state descriptions, English explanations next to Amharic buttons) are not in any runtime string.

## 3. Proposed wording — OWNER REVIEW REQUIRED (not approved)

These states exist in the code but are not covered by either document. The wording below was written by the developer. It is used at runtime so the bot never shows an empty or English-only message, but **it is not owner-approved** and is marked `approved: false` in the source. Tracked as MC-L10N-001.

| ID | Key | English | Amharic (proposed) |
|---|---|---|---|
| P01 | `support_fallback` | For assistance, please contact M_S Trading through the official channel where you found this masterclass.<br><br>Never share passwords, PINs or one-time codes. | እገዛ ለማግኘት እባክዎ ስለዚህ ማስተርክላስ ባወቁበት ይፋዊ የM_S Trading መገናኛ በኩል ያግኙን።<br><br>የይለፍ ቃሎችን (Passwords)፣ ሚስጥር ቁጥሮችን (PINs) ወይም የአንድ ጊዜ ኮዶችን (OTPs) ለማንም አያጋሩ። |
| P02 | `payment_info_fallback` | Payment details will be provided by M_S Trading. | የክፍያ ዝርዝሮች በM_S Trading ይሰጣሉ። |
| P03 | `course_fallback` | Course details will be shared by M_S Trading. | የትምህርቱ ዝርዝሮች በM_S Trading ይገለጻሉ። |
| P04 | `no_campaign` | No masterclass is open for registration right now. | በአሁኑ ጊዜ ለምዝገባ ክፍት የሆነ ማስተርክላስ የለም። |
| P05 | `registration_closed` | Registration is not open at the moment. Please check again later. | ምዝገባ በአሁኑ ጊዜ ክፍት አይደለም። እባክዎ ቆይተው እንደገና ይሞክሩ። |
| P06 | `not_registered` | You have not registered yet. | እስካሁን አልተመዘገቡም። |
| P07 | `claim_open` | Your payment details are already being checked. | የክፍያ ዝርዝርዎ አስቀድሞ እየተረጋገጠ ነው። |
| P08 | ~~`too_many_claims`~~ (removed in MC-LIVE-CORRECTIONS-020, D-123) | Too many payment submissions were made for this enrollment. Please contact support. | ለዚህ ምዝገባ በጣም ብዙ የክፍያ መረጃዎች ተልከዋል። እባክዎ የድጋፍ ክፍላችንን ያግኙ። |
| P09 | `claim_failed` | Your payment details could not be submitted. Please try again or contact support. | የክፍያ ዝርዝርዎን መላክ አልተቻለም። እባክዎ እንደገና ይሞክሩ ወይም የድጋፍ ክፍላችንን ያግኙ። |
| P10 | `access_inactive` | Your masterclass access is not active. Please contact support. | የማስተርክላስ መግቢያ ፍቃድዎ ንቁ አይደለም። እባክዎ የድጋፍ ክፍላችንን ያግኙ። |
| P11 | `invite_sent` | Your payment has been verified. Open the invitation we sent you in this chat and select <b>Request to join</b>. | ክፍያዎ ተረጋግጧል። በዚህ ውይይት የላክንልዎን መጋበዣ ይክፈቱና <b>Request to join</b> የሚለውን ይምረጡ። |
| P12 | `invite_preparing` | Your payment has been verified. Your personal invitation is being prepared and will arrive in this chat. | ክፍያዎ ተረጋግጧል። የግል መጋበዣዎ እየተዘጋጀ ነው፤ በዚህ ውይይት ይደርስዎታል። |
| P13 | `invite_on_way` | A new personal invitation is on its way. | አዲስ የግል መጋበዣ በመላክ ላይ ነው። |
| P14 | `invite_recent` | An invitation was sent recently. Please use it, or try again in 10 minutes. | መጋበዣ በቅርቡ ተልኮልዎታል። እባክዎ እሱን ይጠቀሙ፣ ወይም ከ10 ደቂቃ በኋላ እንደገና ይሞክሩ። |
| P15 | `forwarded` | Forwarded messages are not processed. Please type your message or use the buttons. | የተላለፉ (Forwarded) መልዕክቶች አይስተናገዱም። እባክዎ መልዕክትዎን ይጻፉ ወይም አዝራሮቹን ይጠቀሙ። |
| P16 | `not_understood` | Sorry, I did not understand that. Please use the buttons below. | ይቅርታ፣ መልዕክትዎን አልተረዳሁም። እባክዎ ከታች ያሉትን አዝራሮች ይጠቀሙ። |
| P17 | `amount_mismatch` | The amount on this receipt ({principal_amount} ETB) is different from your enrollment fee ({fee} ETB). Please check that you sent the correct receipt, or contact support. | በዚህ ደረሰኝ ላይ ያለው የገንዘብ መጠን ({principal_amount} ETB) ከመመዝገቢያ ክፍያዎ ({fee} ETB) የተለየ ነው። እባክዎ ትክክለኛውን ደረሰኝ መላክዎን ያረጋግጡ፣ ወይም የድጋፍ ክፍላችንን ያግኙ። |
| P18 | `enter_amount` | Enter the amount shown on your receipt, in ETB (for example {fee}). | በደረሰኝዎ ላይ ያለውን የገንዘብ መጠን በብር (ETB) ያስገቡ (ለምሳሌ {fee})። |
| P19 | `invalid_amount` | Please enter the amount as a number, for example {fee}. | እባክዎ መጠኑን በቁጥር ያስገቡ፤ ለምሳሌ {fee}። |
| P20 | `receipt_not_expected` | To send a receipt, tap Submit Receipt first. | ደረሰኝ ለመላክ መጀመሪያ «ደረሰኝ ያስገቡ» የሚለውን ይንኩ። |
| P21 | `still_reading` | We are still reading your previous receipt. Please wait a moment. | የቀድሞ ደረሰኝዎን አሁንም እያነበብን ነው። እባክዎ ጥቂት ይጠብቁ። |
| P22 | `too_many_receipts` | Too many receipts were sent. Please enter the transaction reference manually. | በጣም ብዙ ደረሰኞች ተልከዋል። እባክዎ የግብይት መለያ ቁጥሩን በጽሁፍ ያስገቡ። |
| P23 | `field_paid_from` | Paid from: <code>****{suffix}</code> | የተከፈለበት ሂሳብ፦ <code>****{suffix}</code> |
| P24 | `field_date` | Date on receipt: {date} | በደረሰኙ ላይ ያለው ቀን፦ {date} |
| P25 | `field_status` | Receipt status: {status} | የደረሰኙ ሁኔታ፦ {status} |
| P28 | `status_completed` | Completed | ተጠናቋል |
| P28 | `status_successful` | Successful | ተሳክቷል |
| P28 | `status_pending` | Pending | በሂደት ላይ |
| P28 | `status_failed` | Failed | አልተሳካም |
| P28 | `status_reversed` | Reversed | ተመልሷል |
| P28 | `status_cancelled` | Cancelled | ተሰርዟል |
| P28 | `status_declined` | Declined | ውድቅ ተደርጓል |
| P29 | `reference_check` | ⚠️ Please compare the transaction reference with your receipt. If it is different, tap Edit Details. | ⚠️ እባክዎ የግብይት መለያ ቁጥሩን ከደረሰኝዎ ጋር ያመሳክሩ። የተለየ ከሆነ «መረጃ አስተካክል» የሚለውን ይንኩ። |
| P26 | `test_notice` | 🧪 TEST BOT: synthetic testing only. Do not send real money. | 🧪 የሙከራ ቦት፦ ለሙከራ ብቻ። እውነተኛ ገንዘብ አይላኩ። |
| P27 | `language` | Change Language | ቋንቋ ቀይር |

Also proposed and awaiting approval: the Amharic descriptions for the ten-command BotFather menu (`docs/architecture/telegram-first-enrollment.md`, section "Final command list"). The BotFather menu has not been changed.

To approve: edit the text in `messages.ts` if needed, change `approved: false` to `approved: true` (or remove the flag), then regenerate the catalogues with `node scripts/l10n-catalog.mjs` (`--check` fails if they are out of date). The founder review copy of all 35 entries is `docs/handoff/MS_Trading_Localization_Approval.docx`.

## 4. Known gaps

- The Amharic wording has been checked by the developer for consistency with the owner's terminology, not by a native-speaker reviewer. A native review of P01–P29 is part of MC-L10N-001.
- Telegram renders Ethiopic script with the phone's system font. Rendering on the client's Samsung and on iPhone has not been checked (live scenario L4).
- Numbers are shown as `3,000 ETB` in both languages (owner documents use that form).

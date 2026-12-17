// Customer message catalog, English and Amharic. One place for every customer-facing string.
// Sources (MC-INTEGRATION-007B, founder-approved, 14 December 2026):
//   docs/localization/telegram/MS_Trading_Telegram_English_Conversation_Final_EN.pdf (English master, EN-01..EN-55)
//   docs/localization/telegram/MS_Trading_Telegram_Amharic_Conversation_Final_AM.docx (Amharic wording)
// `ids` keeps the specification's EN- identifiers. Every entry is in the specifications (approved: true); the flag stays
// so a future developer-proposed string is visibly marked until the owner approves it. Admin messages stay English and
// live with the admin commands. Templates use Telegram HTML: only <b> and <code>; every variable is HTML-escaped.

import { CAMPAIGN_TITLE } from '@mc/domain';

export const LANGS = ['en', 'am'] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang => v === 'en' || v === 'am';

interface Entry {
  ids: string;
  approved: boolean;
  en: string;
  am: string;
}

// 007C WO-217: the canonical title replaces the generic "Trading Masterclass" (and its Amharic gloss) everywhere.
const G12_LINK = '<a href="https://t.me/M_STrading_MASTERCLASS">@M_STrading_MASTERCLASS</a>';
// Founder-approved wording (MC-HOTFIX-002). Only students who did not pass the Grade 12 National Examination and can prove it
// qualify; the bot never asks for documents or changes a fee: the official support account handles it.
const GRADE12_EN = `🎁 <b>Special Discount for Grade 12 Students</b>\n\nStudents who did not pass the Grade 12 National Examination are eligible for an additional enrollment discount upon providing valid proof of their examination results.\n\nTo claim this discount and complete your registration, please contact:\n\n➡️ ${G12_LINK}`;
const GRADE12_AM = `🎁 <b>ለ12ኛ ክፍል ተማሪዎች የተዘጋጀ ልዩ ቅናሽ</b>\n\nየ12ኛ ክፍል ብሔራዊ ፈተናን ያላለፉ ተማሪዎች የፈተና ውጤታቸውን ትክክለኛ ማስረጃ ሲያቀርቡ ተጨማሪ የምዝገባ ቅናሽ ያገኛሉ።\n\nይህንን ቅናሽ ለማግኘት እና ምዝገባዎን ለማጠናቀቅ እባክዎ የሚከተለውን አድራሻ ያናግሩ፦\n\n➡️ ${G12_LINK}`;
const HEADER_EN = `✨ Welcome to <b>M_S Trading</b>!\n\n<b>${CAMPAIGN_TITLE}</b>\n\n`;
const HEADER_AM = `✨ እንኳን ወደ <b>M_S Trading</b> በደህና መጡ!\n\n<b>${CAMPAIGN_TITLE}</b>\n\n`;
const ENTER_REF_AM = 'የግብይት ማጣቀሻ ቁጥር (Transaction reference / Transaction number / Transaction ID)';

export const MESSAGES = {
  // ---- 01 Language and welcome ----
  welcome_language: {
    ids: 'EN-01',
    approved: true,
    en: 'Welcome to M_S Trading!\nእንኳን ወደ M_S Trading በደህና መጡ!\n\nPlease select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።',
    am: 'Welcome to M_S Trading!\nእንኳን ወደ M_S Trading በደህና መጡ!\n\nPlease select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።',
  },
  language_choose: { ids: 'EN-02', approved: true, en: 'Please select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።', am: 'Please select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።' },
  language_updated: { ids: 'EN-03', approved: true, en: '✔️ Your language has been updated to English.', am: '✔️ ቋንቋዎ ወደ አማርኛ ተቀይሯል።' },
  affiliate_welcome: { ids: 'EN-04', approved: true, en: `${HEADER_EN}${GRADE12_EN}`, am: `${HEADER_AM}${GRADE12_AM}` },
  direct_welcome: { ids: 'EN-05', approved: true, en: `${HEADER_EN}${GRADE12_EN}`, am: `${HEADER_AM}${GRADE12_AM}` },
  invalid_link: {
    ids: 'EN-06',
    approved: true,
    en: `${HEADER_EN}${GRADE12_EN}\n\n⚠️ We could not recognize that link.`,
    am: `${HEADER_AM}${GRADE12_AM}\n\n⚠️ ያንን ማስፈንጠሪያ (Link) ማወቅ አልቻልንም።`,
  },

  // ---- 02 Acquisition and registration ----
  source_thanks: { ids: 'EN-07', approved: true, en: '✔️ Thank you!', am: '✔️ እናመሰግናለን!' },
  fee: { ids: 'EN-08', approved: true, en: '🎟 Your enrollment fee is <b>{fee} ETB</b>.', am: '🎟 የምዝገባ ክፍያዎ <b>{fee} ብር (ETB)</b> ነው።' },
  // Compact price (MC-HOTFIX-003): the original price struck through, then the customer's fee. Shown only after the source is known.
  fee_discount: {
    ids: 'WO-210',
    approved: true,
    en: '<b><s>{standard_fee} Birr</s> ➔ {fee} Birr</b>',
    am: '<b><s>{standard_fee} ብር</s> ➔ {fee} ብር</b>',
  },
  // Founder-approved discount messages (MC-FINAL-PRICING-003), shown only when registration starts / the source is answered.
  // Amounts are the campaign's: {standard_fee} reference, {discount}, {fee} payable.
  discount_kmoney: {
    ids: 'WO-08',
    approved: true,
    en: "🎉 Congratulations!\n\nSince you joined us through Kmoney's exclusive invitation, you are eligible for a special discount of {discount} Birr on your Masterclass enrollment fee.\n\n💰 Enrollment Fee: <b><s>{standard_fee} Birr</s> ➔ {fee} Birr</b>",
    am: '🎉 እንኳን ደስ አላችሁ!\n\nበ Kmoney ልዩ ግብዣ ስለተቀላቀሉን፣ ለማስተርክላስ (Masterclass) የምዝገባ ክፍያዎ የ{discount} ብር ልዩ ቅናሽ አግኝተዋል።\n\n💰 የምዝገባ ክፍያ፦ <b><s>{standard_fee} ብር</s> ➔ {fee} ብር</b>',
  },
  discount_bertemios: {
    ids: 'WO-08',
    approved: true,
    en: '🎉 Congratulations!\n\nSince you heard about our Masterclass through Bertemios, you are eligible for a special discount of {discount} Birr on your Masterclass enrollment fee.\n\n💰 Enrollment Fee: <b><s>{standard_fee} Birr</s> ➔ {fee} Birr</b>',
    am: '🎉 እንኳን ደስ አላችሁ!\n\nስለ ማስተርክላሳችን (Masterclass) በ Bertemios በኩል ስለሰሙ፣ ለማስተርክላስ የምዝገባ ክፍያዎ የ{discount} ብር ልዩ ቅናሽ አግኝተዋል።\n\n💰 የምዝገባ ክፍያ፦ <b><s>{standard_fee} ብር</s> ➔ {fee} ብር</b>',
  },
  discount_ms: {
    ids: 'WO-08',
    approved: true,
    en: '🎉 Congratulations!\n\nSince you joined us directly through M_S Trading, you are eligible for a special discount of {discount} Birr on your Masterclass enrollment fee.\n\n💰 Enrollment Fee: <b><s>{standard_fee} Birr</s> ➔ {fee} Birr</b>',
    am: '🎉 እንኳን ደስ አላችሁ!\n\nበቀጥታ በ M_S Trading በኩል ስለተቀላቀሉን፣ ለማስተርክላስ (Masterclass) የምዝገባ ክፍያዎ የ{discount} ብር ልዩ ቅናሽ አግኝተዋል።\n\n💰 የምዝገባ ክፍያ፦ <b><s>{standard_fee} ብር</s> ➔ {fee} ብር</b>',
  },
  registration_closed: { ids: 'EN-09', approved: true, en: '⌛ Registration is not open at the moment. Please check again later.', am: '⌛ ምዝገባ በአሁኑ ጊዜ ክፍት አይደለም። እባክዎ ቆይተው እንደገና ይሞክሩ።' },
  no_campaign: { ids: 'EN-10', approved: true, en: '⌛ No masterclass is open for registration right now.', am: '⌛ በአሁኑ ጊዜ ለምዝገባ ክፍት የሆነ ማስተርክላስ የለም።' },
  register_needs_source: { ids: 'EN-11', approved: true, en: '📍 Before you register, how did you hear about our masterclass?', am: '📍 ከመመዝገብዎ በፊት፣ ስለ ማስተርክላሳችን ከየት ሰሙ?' },
  // MC-CUSTOMER-FLOW-AND-REPORTING-016A (founder decision): nothing says "registration completed" before the payment is verified;
  // the pending statement, once, comes first (founder wording, both languages).
  registered: {
    ids: 'EN-12',
    approved: true,
    en: '⏳ Your enrollment is pending payment verification.\n\nEnrollment ID: <code>{masked_enrollment_id}</code>\n\nEnrollment fee: {fee_line}',
    am: '⏳ ምዝገባዎ የክፍያ ማረጋገጫን በመጠባበቅ ላይ ነው።\n\nየምዝገባ መለያ (Enrollment ID)፦ <code>{masked_enrollment_id}</code>\n\nየምዝገባ ክፍያ፦ {fee_line}',
  },
  not_registered: { ids: 'EN-13', approved: true, en: '📍 You have not registered yet.', am: '📍 እስካሁን አልተመዘገቡም።' },

  // ---- 03 Payment and receipt submission ----
  // The security reminder appears here only (EN-14), not in support, receipt or other messages.
  payment_info: {
    ids: 'EN-14',
    approved: true,
    en: '💸 {payment_information}\n\n💵 Amount to pay: <b>{fee} Birr</b>\n\n⚠️ Never share your PIN, password or one-time verification code.',
    am: '💸 {payment_information}\n\n💵 የሚከፍሉት መጠን፦ <b>{fee} ብር</b>\n\n⚠️ የይለፍ ቃልዎን (Password)፣ ፒን (PIN) ወይም የአንድ ጊዜ የማረጋገጫ ኮድዎን (OTP) ለማንም አያጋሩ።',
  },
  payment_info_fallback: { ids: 'EN-15', approved: true, en: '⌛ Payment details will be provided by M_S Trading.', am: '⌛ የክፍያ ዝርዝር መረጃዎች በ M_S Trading በኩል ይቀርባሉ።' },
  choose_provider: { ids: 'EN-16', approved: true, en: '💵 Which M_S Trading account did you send your payment to?', am: '💵 ክፍያዎን የላኩት ወደ የትኛው የ M_S Trading ሂሳብ ነው?' },
  send_receipt: {
    ids: 'EN-17',
    approved: true,
    en: '✉️ Please send a screenshot or PDF of your payment receipt, or enter your transaction reference, transaction number or transaction ID.',
    am: `✉️ እባክዎ የክፍያ ደረሰኝዎን ቅጽበታዊ ገጽ እይታ (Screenshot) ወይም PDF ይላኩ፣ ወይም የግብይት ማጣቀሻ ቁጥርዎን (Transaction reference / Transaction number / Transaction ID) ያስገቡ።`,
  },
  receipt_received: { ids: 'EN-18', approved: true, en: '✔️ Receipt received. We are checking your payment details.', am: '✔️ ደረሰኝዎ ደርሶናል። የክፍያ ዝርዝርዎን እያረጋገጥን ነው።' },
  still_reading: { ids: 'EN-19', approved: true, en: '⌛ We are still checking your previous receipt.', am: '⌛ ቀደም ብለው የላኩትን ደረሰኝ አሁንም እያረጋገጥን ነው።' },

  // ---- 04 Reference-only fallback (no amount, payer, date or status is ever asked for) ----
  reference_unreadable: {
    ids: 'EN-20',
    approved: true,
    en: '⚠️ We could not read the transaction reference from your receipt. Please enter the transaction reference, transaction number or transaction ID.',
    am: `⚠️ ከደረሰኝዎ ላይ የግብይት ማጣቀሻ ቁጥሩን (Transaction reference) ማንበብ አልቻልንም። እባክዎ የግብይት ማጣቀሻ ቁጥርዎን (Transaction reference / Transaction number / Transaction ID) በጽሑፍ ያስገቡ።`,
  },
  enter_reference: {
    ids: 'EN-21/EN-22',
    approved: true,
    en: '✏️ Enter the transaction reference, transaction number or transaction ID from your payment receipt or payment notification.',
    am: `✏️ ከክፍያ ደረሰኝዎ ወይም ከክፍያ ማሳወቂያ መልዕክትዎ ላይ ያለውን ${ENTER_REF_AM} ያስገቡ።`,
  },
  invalid_reference: {
    ids: 'EN-23',
    approved: true,
    en: '⚠️ Please enter a valid transaction reference, transaction number or transaction ID and try again.',
    am: `⚠️ እባክዎ ትክክለኛ ${ENTER_REF_AM} ያስገቡና እንደገና ይሞክሩ።`,
  },

  // ---- 05 Payment verification ----
  // MC-LIVE-CORRECTIONS-019C (D-121): Message A, founder-approved wording, both languages, verbatim (bold = Telegram HTML like every message). It is the
  // answer when a submission ENTERS verification: at once for a typed reference, and for a receipt as soon as it has been read and the claim made
  // (after the short file acknowledgement above, which is a different message: no duplicate).
  claim_received: { ids: 'EN-24', approved: true, en: '⏳ <b>Verifying Your Payment</b>\n\nWe are currently verifying your transaction. This may take up to 2 minutes.\n\nPlease wait while we complete the verification. You do not need to submit another receipt or make another payment.', am: '⏳ <b>ክፍያዎ በመረጋገጥ ላይ ነው</b>\n\nግብይትዎን በአሁኑ ጊዜ እያረጋገጥን ነው። ይህ እስከ 2 ደቂቃ ድረስ ሊወስድ ይችላል።\n\nማረጋገጫውን እስክንጨርስ እባክዎ ይጠብቁ። ሌላ ደረሰኝ ማስገባት ወይም ሌላ ክፍያ መፈጸም አያስፈልግዎትም።' },
  claim_open: { ids: 'EN-25', approved: true, en: '⌛ Your payment details are already being checked.', am: '⌛ የክፍያ ዝርዝርዎ ቀድሞውኑ እየተረጋገጠ ነው።' },
  status_awaiting_credit: { ids: 'EN-26', approved: true, en: '⌛ We have received your payment details and are waiting to confirm the transaction.', am: '⌛ የክፍያ ዝርዝርዎ ደርሶናል፤ ግብይቱን ለማረጋገጥ እየጠበቅን ነው።' },
  status_review: { ids: 'EN-27', approved: true, en: '⌛ Your payment is under review. We will notify you when the review is complete.', am: '⌛ ክፍያዎ በመገምገም ላይ ነው። ግምገማው ሲጠናቀቅ እናሳውቅዎታለን።' },
  amount_discrepancy: {
    ids: 'EN-28',
    approved: true,
    en: '⚠️ The payment amount does not match your enrollment fee. Please contact support so we can review your payment.',
    am: '⚠️ የተከፈለው የገንዘብ መጠን ከምዝገባ ክፍያዎ ጋር አይመሳሰልም። ክፍያዎን እንድንገመግም እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  claim_rejected: {
    ids: 'EN-29',
    approved: true,
    en: '⚠️ We could not verify your payment details. Please submit the correct receipt or transaction reference, or contact support.',
    am: '⚠️ የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ትክክለኛውን ደረሰኝ ወይም የግብይት ማጣቀሻ ቁጥር እንደገና ያስገቡ፣ ወይም የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  // MC-FINAL-RELEASE-012 (WO-08, decision D-109): founder-supplied wording, both languages, for an attempt that ran out of time.
  verification_timeout: {
    ids: 'D-109',
    approved: true,
    // 019C (D-121): founder-approved wording for an attempt that reached the 2-minute deadline. Never for a definite rejection (EN-28/29/30).
    en: '⚠️ <b>Payment Verification Delayed</b>\n\nWe could not complete your payment verification within 2 minutes.\n\nIf you have already transferred the money, please do not make another payment.\n\nTry submitting your existing transaction reference again later or contact our support team for assistance.',
    am: '⚠️ <b>የክፍያ ማረጋገጫ ዘግይቷል</b>\n\nየክፍያዎን ማረጋገጫ በ2 ደቂቃ ውስጥ ማጠናቀቅ አልቻልንም።\n\nገንዘቡን አስቀድመው አስተላልፈው ከሆነ፣ እባክዎ ሌላ ክፍያ አይፈጽሙ።\n\nያለዎትን የግብይት ማጣቀሻ (Transaction Reference) በኋላ ላይ እንደገና ለማስገባት ይሞክሩ ወይም ለእርዳታ የድጋፍ ቡድናችንን ያነጋግሩ።',
  },
  payment_used: {
    ids: 'EN-30',
    approved: true,
    en: '⚠️ This payment cannot be used for another enrollment. Please contact support if you believe this is a mistake.',
    am: '⚠️ ይህ ክፍያ ለሌላ ምዝገባ ጥቅም ላይ ሊውል አይችልም። ይህ ስህተት ነው ብለው ካመኑ እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  // ---- MC-INTEGRATED-RELEASE-022: manual CBE verification and PDF intake (English wording from the work order; Amharic proposed) ----
  claim_manual: {
    ids: 'P-022-01',
    approved: false,
    en: '⏳ Your payment is awaiting manual verification. You do not need to send it again. We will notify you when it is reviewed.',
    am: '⏳ ክፍያዎ በእጅ ማረጋገጫ በመጠባበቅ ላይ ነው። እንደገና መላክ አያስፈልግዎትም። ሲገመገም እናሳውቅዎታለን።',
  },
  transaction_used: {
    ids: 'P-022-02',
    approved: false,
    en: '⚠️ This transaction has already been used. If you believe this is an error, contact support.',
    am: '⚠️ ይህ ግብይት ቀድሞውኑ ጥቅም ላይ ውሏል። ይህ ስህተት ነው ብለው ካመኑ የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  manual_resubmit: {
    ids: 'P-022-03',
    approved: false,
    en: '📷 We need clearer payment details. Please send a clear screenshot of your payment receipt or enter your transaction reference number. You do not need to pay again.',
    am: '📷 ይበልጥ ግልጽ የሆነ የክፍያ ዝርዝር እንፈልጋለን። እባክዎ ግልጽ የሆነ የክፍያ ደረሰኝ ቅጽበታዊ ገጽ እይታ (Screenshot) ይላኩ ወይም የግብይት ማጣቀሻ ቁጥርዎን ያስገቡ። እንደገና መክፈል አያስፈልግዎትም።',
  },
  manual_not_found: {
    ids: 'P-022-04',
    approved: false,
    en: '⚠️ We checked the merchant account and could not find this payment. If you have already paid, please do not pay again. You can submit it again after 24 hours, or contact support.',
    am: '⚠️ የነጋዴውን ሂሳብ አጣርተን ይህን ክፍያ ማግኘት አልቻልንም። አስቀድመው ከከፈሉ እባክዎ እንደገና አይክፈሉ። ከ24 ሰዓት በኋላ እንደገና ማስገባት ይችላሉ፣ ወይም የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  // 032 (D7): specific wording for two reviewer decisions that used the generic EN-29. English from the work order. Amharic
  // founder-approved in MC-PAYMENT-PERFORMANCE-FINALIZATION-033 (not certified by a professional translator); keep it verbatim.
  // Same buttons as EN-29: send again, support.
  manual_wrong_account: {
    ids: 'P-032-01',
    approved: true,
    en: '⚠️ We could not verify that this payment was received through our designated receiving account. Please check your receipt or contact customer support.',
    am: '⚠️ ይህ ክፍያ በተመደበው የመቀበያ ሂሳባችን በኩል መድረሱን ማረጋገጥ አልቻልንም። እባክዎ ደረሰኝዎን ያረጋግጡ ወይም የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  manual_failed: {
    ids: 'P-032-02',
    approved: true,
    en: '⚠️ We could not confirm that this transaction was successfully completed. Please check its status with your payment provider or contact customer support.',
    am: '⚠️ ይህ ግብይት በተሳካ ሁኔታ መጠናቀቁን ማረጋገጥ አልቻልንም። እባክዎ የግብይቱን ሁኔታ ከክፍያ አገልግሎት ሰጪዎ ጋር ያረጋግጡ ወይም የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  manual_reopen_wait: {
    ids: 'P-022-05',
    approved: false,
    en: '⚠️ This payment was checked and could not be found. You can submit it again after {retry_at_EAT}. If you have already paid, please do not pay again; contact support for help.',
    am: '⚠️ ይህ ክፍያ ተጣርቶ ሊገኝ አልቻለም። ከ{retry_at_EAT} በኋላ እንደገና ማስገባት ይችላሉ። አስቀድመው ከከፈሉ እባክዎ እንደገና አይክፈሉ፤ ለእርዳታ የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  pdf_not_supported: {
    ids: 'P-022-06',
    approved: false,
    en: 'PDF receipts are currently not supported. Please send a screenshot of your payment receipt or enter your transaction reference number manually.',
    am: 'የPDF ደረሰኞች በአሁኑ ጊዜ አይደገፉም። እባክዎ የክፍያ ደረሰኝዎን ቅጽበታዊ ገጽ እይታ (Screenshot) ይላኩ ወይም የግብይት ማጣቀሻ ቁጥርዎን በእጅ ያስገቡ።',
  },
  // EN-17, EN-47 and P-TG-02 without "PDF", used while PDF_RECEIPT_ENABLED is off (the approved texts return when it is on).
  send_receipt_image: {
    ids: 'P-022-07',
    approved: false,
    en: '✉️ Please send a screenshot of your payment receipt, or enter your transaction reference, transaction number or transaction ID.',
    am: `✉️ እባክዎ የክፍያ ደረሰኝዎን ቅጽበታዊ ገጽ እይታ (Screenshot) ይላኩ፣ ወይም የግብይት ማጣቀሻ ቁጥርዎን (Transaction reference / Transaction number / Transaction ID) ያስገቡ።`,
  },
  file_unsupported_image: {
    ids: 'P-022-08',
    approved: false,
    en: '⚠️ We could not open this file. Please send a screenshot (image) within the file size limit, or enter the transaction reference manually.',
    am: '⚠️ ይህንን ፋይል መክፈት አልቻልንም። እባክዎ ከተፈቀደው የፋይል መጠን ያልበለጠ ቅጽበታዊ ገጽ እይታ (Screenshot) ይላኩ፣ ወይም የግብይት ማጣቀሻ ቁጥሩን በእጅ ያስገቡ።',
  },
  status_step_receipt_image: {
    ids: 'P-022-09',
    approved: false,
    en: '⌛ Your enrollment is pending payment verification.\n\nYou have not finished submitting your payment details. Tap Continue to send a screenshot of your receipt, or to enter your transaction reference.',
    am: '⌛ ምዝገባዎ የክፍያ ማረጋገጫ በመጠባበቅ ላይ ነው።\n\nየክፍያ ዝርዝርዎን አስገብተው አልጨረሱም። የደረሰኝዎን ቅጽበታዊ ገጽ እይታ (Screenshot) ለመላክ፣ ወይም የግብይት ማጣቀሻ ቁጥርዎን ለማስገባት «ቀጥል» የሚለውን ይንኩ።',
  },

  // ---- 06 Private channel invitation (sent only with the actual link; no "preparing" or "on its way" messages) ----
  access_granted: {
    ids: 'EN-31',
    approved: true,
    en: `🎉 Your payment has been verified. Welcome to <b>${CAMPAIGN_TITLE}</b>!\n\nOpen your personal invitation and select <b>Request to join</b>.\n\nYour invitation expires on <b>{expiry_date_time_EAT}</b> (Addis Ababa time).`,
    am: `🎉 ክፍያዎ ተረጋግጧል። እንኳን ወደ <b>${CAMPAIGN_TITLE}</b> በደህና መጡ!\n\nየግል መጋበዣዎን ይክፈቱና «Request to join» የሚለውን ይምረጡ።\n\nመጋበዣዎ በ <b>{expiry_date_time_EAT}</b> (በአዲስ አበባ ሰዓት አቆጣጠር) ያበቃል።`,
  },
  invite_existing: {
    ids: 'EN-32',
    approved: true,
    en: '🎟 Your payment has been verified. Open your personal invitation and select <b>Request to join</b>.',
    am: '🎟 ክፍያዎ ተረጋግጧል። የግል መጋበዣዎን ይክፈቱና «Request to join» የሚለውን ይምረጡ።',
  },
  invite_expired: { ids: 'EN-33', approved: true, en: '⌛ Your previous invitation has expired. You can request a new one.', am: '⌛ የቀድሞ መጋበዣዎ ጊዜው አልፎበታል። አዲስ መጋበዣ መጠየቅ ይችላሉ።' },
  invite_renewed: {
    ids: 'EN-34',
    approved: true,
    en: '🎟 Your new personal invitation is ready. Open it and select <b>Request to join</b>.\n\nYour invitation expires on <b>{expiry_date_time_EAT}</b> (Addis Ababa time).',
    am: '🎟 አዲሱ የግል መጋበዣዎ ዝግጁ ነው። ይክፈቱትና «Request to join» የሚለውን ይምረጡ።\n\nመጋበዣዎ በ <b>{expiry_date_time_EAT}</b> (በአዲስ አበባ ሰዓት አቆጣጠር) ያበቃል።',
  },
  invite_unavailable: {
    ids: 'EN-35',
    approved: true,
    en: '⚠️ Your payment has been verified, but we could not create your invitation at the moment. Please try again or contact support.',
    am: '⚠️ ክፍያዎ ተረጋግጧል፣ ነገር ግን በአሁኑ ጊዜ መጋበዣዎን መፍጠር አልቻልንም። እባክዎ እንደገና ይሞክሩ ወይም የደንበኞች ድጋፍን ያነጋግሩ።',
  },
  admitted: {
    ids: 'EN-36',
    approved: true,
    en: '🎉 Welcome back! Your enrollment is confirmed, and you have joined the private masterclass channel.',
    am: '🎉 እንኳን በደህና ተመለሱ! ምዝገባዎ ተረጋግጧል፣ የማስተርክላሱን የግል ቻናልም ተቀላቅለዋል።',
  },
  access_inactive: { ids: 'EN-37', approved: true, en: '⚠️ Your masterclass access is not active. Please contact support.', am: '⚠️ የማስተርክላስ መዳረሻዎ (Access) አሁን ንቁ አይደለም። እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።' },

  // ---- 07 Help and course information ----
  help: {
    ids: 'EN-38',
    approved: true,
    en: '📍 How can we help?\n\nRegister for the masterclass, submit your receipt, check your enrollment or request assistance using the options below.',
    am: '📍 እንዴት ልንረዳዎ እንችላለን?\n\nከታች ያሉትን አማራጮች በመጠቀም ለማስተርክላሱ ይመዝገቡ፣ ደረሰኝዎን ያስገቡ፣ ምዝገባዎን ያረጋግጡ ወይም እገዛ ይጠይቁ።',
  },
  about: { ids: 'EN-39', approved: true, en: '<b>{masterclass_title}</b>\n\n{course_description}', am: '<b>{masterclass_title}</b>\n\n{course_description}' },
  course_fallback: { ids: 'EN-40', approved: true, en: 'Course details will be shared by M_S Trading.', am: 'የኮርሱ ዝርዝር መረጃዎች በ M_S Trading በኩል ይጋራሉ።' },
  support: { ids: 'EN-41', approved: true, en: 'For assistance, please contact M_S Trading through <b>{support_contact}</b>.', am: 'እገዛ ለማግኘት፣ እባክዎ M_S Tradingን በ <b>{support_contact}</b> በኩል ያነጋግሩ።' },
  // MC-FINAL-CONFIG-001: official support accounts (founder-approved usernames; wording developer-proposed, awaiting approval).
  support_official: {
    ids: 'P-FC-01',
    approved: false,
    en: '✉️ For assistance with registration, payments or masterclass access, please contact our official customer support team through one of the following Telegram accounts.\n\n@M_STrading_MASTERCLASS\n@M_STrading2',
    am: '✉️ ስለ ምዝገባ፣ ክፍያ ወይም ማስተርክላሱን ስለመቀላቀል እገዛ ከፈለጉ፣ ከሚከተሉት ይፋዊ የቴሌግራም አካውንቶች በአንዱ የደንበኞች አገልግሎት ቡድናችንን ያነጋግሩ።\n\n@M_STrading_MASTERCLASS\n@M_STrading2',
  },
  // Shown instead of payment details while PAYMENT_FLOW_ENABLED is false: never solicits a transfer.
  payment_unavailable: {
    ids: 'P-FC-02',
    approved: false,
    en: '⌛ Payment is not open yet. Please do not send any money. We will let you know here as soon as payments open.',
    am: '⌛ ክፍያ ገና አልተከፈተም። እባክዎ ምንም ገንዘብ አይላኩ። ክፍያ እንደተከፈተ በዚሁ ቦት እናሳውቅዎታለን።',
  },
  // The masterclass video (sendVideo with the configured file id). Wording developer-proposed.
  video_unavailable: { ids: 'P-VID-01', approved: false, en: '⌛ The video is not available yet.', am: '⌛ ቪዲዮው እስካሁን አልተዘጋጀም።' },
  support_fallback: {
    ids: 'EN-42',
    approved: true,
    en: 'For assistance, please contact M_S Trading through the official channel where you found this masterclass.',
    am: 'እገዛ ለማግኘት፣ እባክዎ ይህንን ማስተርክላስ ባገኙበት ይፋዊ ቻናል በኩል M_S Tradingን ያነጋግሩ።',
  },

  // ---- 08 Errors and recovery ----
  inactive_button: { ids: 'EN-43', approved: true, en: '⚠️ This option is no longer available. Please return to the main menu.', am: '⚠️ ይህ አማራጭ ከአሁን በኋላ አይሰራም። እባክዎ ወደ ዋናው ማውጫ ይመለሱ።' },
  question_inactive: { ids: 'EN-44', approved: true, en: '⚠️ This question is no longer active. Please return to the main menu to continue.', am: '⚠️ ይህ ጥያቄ ከአሁን በኋላ አይሰራም። ለመቀጠል እባክዎ ወደ ዋናው ማውጫ ይመለሱ።' },
  answer_recorded: { ids: 'EN-45', approved: true, en: 'We have already received your answer. If you need help, please contact support.', am: 'መልስዎን ቀድሞውኑ ተቀብለናል። እገዛ ከፈለጉ እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።' },
  cancelled: { ids: 'EN-46', approved: true, en: 'The current step has been cancelled. You can continue whenever you are ready.', am: 'የአሁኑ ደረጃ ተሰርዟል። ዝግጁ ሲሆኑ መቀጠል ይችላሉ።' },
  file_unsupported: {
    ids: 'EN-47',
    approved: true,
    en: '⚠️ We could not open this file. Please send a supported image or an unprotected PDF within the file size limit, or enter the transaction reference manually.',
    am: '⚠️ ይህንን ፋይል መክፈት አልቻልንም። እባክዎ የሚደገፍ ምስል ወይም በይለፍ ቃል ያልተቆለፈ እና ከተፈቀደው የፋይል መጠን ያልበለጠ PDF ይላኩ፣ ወይም የግብይት ማጣቀሻ ቁጥሩን በእጅ ያስገቡ።',
  },
  processing_unavailable: {
    ids: 'EN-48',
    approved: true,
    en: '⚠️ Receipt processing is temporarily unavailable. Please try again or enter your transaction reference manually.',
    am: '⚠️ ደረሰኝ የማንበብ አገልግሎት ለጊዜው አይሰራም። እባክዎ እንደገና ይሞክሩ ወይም የግብይት ማጣቀሻ ቁጥርዎን በእጅ ያስገቡ።',
  },
  receipt_not_expected: { ids: 'EN-49', approved: true, en: 'To send a receipt, tap Submit Receipt first.', am: 'ደረሰኝ ለመላክ፣ መጀመሪያ «ደረሰኝ ያስገቡ» የሚለውን ይንኩ።' },

  // ---- 09 Other recovery messages ----
  claim_failed: { ids: 'EN-52', approved: true, en: '⚠️ Your payment details could not be submitted. Please try again or contact support.', am: '⚠️ የክፍያ ዝርዝርዎን ማስገባት አልተቻለም። እባክዎ እንደገና ይሞክሩ ወይም የደንበኞች ድጋፍን ያነጋግሩ።' },
  forwarded: {
    ids: 'EN-53',
    approved: true,
    en: 'Forwarded messages are not processed. Please type your transaction reference when requested, or use the buttons.',
    am: 'ወደ ፊት የተላለፉ (Forwarded) መልዕክቶች አይስተናገዱም። ሲጠየቁ እባክዎ የግብይት ማጣቀሻ ቁጥርዎን ይጻፉ ወይም አዝራሮቹን ይጠቀሙ።',
  },
  not_understood: { ids: 'EN-54', approved: true, en: 'Sorry, I did not understand that. Please use the buttons below.', am: 'ይቅርታ፣ ያንን መረዳት አልቻልኩም። እባክዎ ከታች ያሉትን አዝራሮች ይጠቀሙ።' },

  // ---- 007C WO-221 customer support conversation (only with SUPPORT_TICKETS_ENABLED=true). Developer-proposed. ----
  support_prompt: {
    ids: 'P-SUP-01',
    approved: false,
    en: 'Please describe your question or problem in one message. Our support team will reply to you here.',
    am: 'እባክዎ ጥያቄዎን ወይም ችግርዎን በአንድ መልዕክት ይግለጹ። የድጋፍ ቡድናችን እዚሁ ምላሽ ይሰጥዎታል።',
  },
  support_prompt_contact: { ids: 'P-SUP-02', approved: false, en: 'You can also contact {support_contact}.', am: 'እንዲሁም {support_contact}ን ማነጋገር ይችላሉ።' },
  support_sent: {
    ids: 'P-SUP-03',
    approved: false,
    en: 'Thank you. Your message has been sent to our support team. We will reply to you here.',
    am: 'እናመሰግናለን። መልዕክትዎ ወደ ድጋፍ ቡድናችን ተልኳል። እዚሁ ምላሽ እንሰጥዎታለን።',
  },
  support_reply: { ids: 'P-SUP-04', approved: false, en: '<b>M_S Trading support</b>\n\n{reply}', am: '<b>የ M_S Trading ድጋፍ</b>\n\n{reply}' },
  support_limit: { ids: 'P-SUP-05', approved: false, en: 'You have sent several messages to support. Please wait for our reply.', am: 'ወደ ድጋፍ ብዙ መልዕክቶችን ልከዋል። እባክዎ ምላሻችንን ይጠብቁ።' },

  // ---- MC-TELEGRAM-FINAL-001. Developer-proposed: not shown as approved until the founder signs them off. ----
  // /status while a payment step is unfinished (read-only; Continue shows the step again). EN-19 covers "still reading".
  status_step_account: {
    ids: 'P-TG-01',
    approved: false,
    en: '⌛ Your enrollment is pending payment verification.\n\nYou have not finished submitting your payment details. Tap Continue to choose the M_S Trading account you sent your payment to.',
    am: '⌛ ምዝገባዎ የክፍያ ማረጋገጫ በመጠባበቅ ላይ ነው።\n\nየክፍያ ዝርዝርዎን አስገብተው አልጨረሱም። ክፍያዎን የላኩበትን የ M_S Trading ሂሳብ ለመምረጥ «ቀጥል» የሚለውን ይንኩ።',
  },
  status_step_receipt: {
    ids: 'P-TG-02',
    approved: false,
    en: '⌛ Your enrollment is pending payment verification.\n\nYou have not finished submitting your payment details. Tap Continue to send a screenshot or PDF of your receipt, or to enter your transaction reference.',
    am: '⌛ ምዝገባዎ የክፍያ ማረጋገጫ በመጠባበቅ ላይ ነው።\n\nየክፍያ ዝርዝርዎን አስገብተው አልጨረሱም። የደረሰኝዎን ቅጽበታዊ ገጽ እይታ (Screenshot) ወይም PDF ለመላክ፣ ወይም የግብይት ማጣቀሻ ቁጥርዎን ለማስገባት «ቀጥል» የሚለውን ይንኩ።',
  },
  status_step_reference: {
    ids: 'P-TG-03',
    approved: false,
    en: '⌛ Your enrollment is pending payment verification.\n\nYou have not finished submitting your payment details. Tap Continue to enter your transaction reference.',
    am: '⌛ ምዝገባዎ የክፍያ ማረጋገጫ በመጠባበቅ ላይ ነው።\n\nየክፍያ ዝርዝርዎን አስገብተው አልጨረሱም። የግብይት ማጣቀሻ ቁጥርዎን (Transaction reference) ለማስገባት «ቀጥል» የሚለውን ይንኩ።',
  },
} as const satisfies Record<string, Entry>;
export type MessageKey = keyof typeof MESSAGES;

export const BUTTONS = {
  lang_am: { ids: 'EN-01', approved: true, en: 'አማርኛ', am: 'አማርኛ' },
  lang_en: { ids: 'EN-01', approved: true, en: 'English', am: 'English' },
  register: { ids: 'EN-04', approved: true, en: 'Register Now', am: 'አሁን ይመዝገቡ' },
  about: { ids: 'EN-04', approved: true, en: 'About the Masterclass', am: 'ስለ ማስተርክላሱ' },
  support: { ids: 'EN-04', approved: true, en: 'Contact Support', am: 'ድጋፍ ያግኙ' },
  complete: { ids: 'P-REG-01', approved: false, en: 'Complete Registration', am: 'ምዝገባን ያጠናቅቁ' },
  video: { ids: 'P-VID-02', approved: false, en: 'Watch Video', am: 'ቪዲዮውን ይመልከቱ' },
  support_masterclass: { ids: 'P-FC-03', approved: false, en: 'Contact Masterclass Support', am: 'የማስተርክላስ ድጋፍ ያግኙ' },
  support_ms: { ids: 'P-FC-03', approved: false, en: 'Contact M_S Trading', am: 'M_S Tradingን ያግኙ' },
  payinfo: { ids: 'EN-12', approved: true, en: 'Payment Information', am: 'የክፍያ መረጃ' },
  receipt: { ids: 'EN-12', approved: true, en: 'Submit Receipt', am: 'ደረሰኝ ያስገቡ' },
  receipt_again: { ids: 'EN-29', approved: true, en: 'Submit Receipt Again', am: 'ደረሰኝ እንደገና ያስገቡ' },
  cancel: { ids: 'EN-16', approved: true, en: 'Cancel', am: 'ሰርዝ' },
  manual: { ids: 'EN-17', approved: true, en: 'Enter Reference Manually', am: 'ቁጥሩን በእጅ ያስገቡ' },
  another: { ids: 'EN-20', approved: true, en: 'Send Another Receipt', am: 'ሌላ ደረሰኝ ይላኩ' },
  status: { ids: 'EN-24', approved: true, en: 'Check Status', am: 'ሁኔታውን ያረጋግጡ' },
  join: { ids: 'EN-31', approved: true, en: 'Join Masterclass', am: 'ማስተርክላሱን ይቀላቀሉ' },
  my_enrollment: { ids: 'EN-36', approved: true, en: 'My Enrollment', am: 'የእኔ ምዝገባ' },
  help: { ids: 'EN-36', approved: true, en: 'Help', am: 'እገዛ' },
  new_invite: { ids: 'EN-33', approved: true, en: 'Get New Invitation', am: 'አዲስ መጋበዣ ያግኙ' },
  menu: { ids: 'EN-43', approved: true, en: 'Main Menu', am: 'ዋና ማውጫ' },
  continue: { ids: 'EN-45', approved: true, en: 'Continue', am: 'ቀጥል' },
  try_again: { ids: 'EN-23', approved: true, en: 'Try Again', am: 'እንደገና ይሞክሩ' },
  community: { ids: 'EN-38', approved: false, en: 'Channel Access', am: 'የቻናል መዳረሻ' },
  language: { ids: 'EN-38', approved: true, en: 'Change Language', am: 'ቋንቋ ይቀይሩ' },
  support_reply: { ids: 'P-SUP-04', approved: false, en: 'Reply', am: 'ምላሽ ይስጡ' },
} as const satisfies Record<string, Entry>;
export type ButtonKey = keyof typeof BUTTONS;

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const PLACEHOLDER = /\{([a-zA-Z_]+)\}/g;

/** Values passed as `raw` are already rendered catalog HTML (e.g. field lines); everything else is escaped. */
export type Vars = Record<string, string | number | { raw: string }>;

/**
 * Renders one message. A missing variable is a programming error: it throws rather than show `{name}` to a
 * customer (tests render every key). Empty optional parts collapse instead of leaving blank gaps.
 */
export function t(lang: Lang, key: MessageKey, vars: Vars = {}): string {
  const out = MESSAGES[key][lang].replace(PLACEHOLDER, (_, name: string) => {
    const v = vars[name];
    if (v === undefined) throw new Error(`message ${key}: missing {${name}}`);
    return typeof v === 'object' ? v.raw : escapeHtml(String(v));
  });
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

export const label = (lang: Lang, key: ButtonKey) => BUTTONS[key][lang];

/** Whole-birr amounts as the specifications print them: 3,000 / 3,300 (cents only when present). */
export function birr(minor: number): string {
  const whole = Math.trunc(minor / 100).toLocaleString('en-US');
  const cents = minor % 100;
  return cents ? `${whole}.${String(cents).padStart(2, '0')}` : whole;
}

/** Invitation expiry in Addis Ababa time (UTC+3, no daylight saving), e.g. "13/12/2026 14:05". */
export function addisDateTime(iso: string): string {
  const d = new Date(Date.parse(iso) + 3 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

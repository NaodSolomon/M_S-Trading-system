// Customer message catalog, English and Amharic (WO-064..068). One place for every customer-facing string.
// Sources: docs/localization/MS_Trading_Telegram_Conversation_Flow_EN_Revised.docx (English) and
// m_s_trading_telegram_conversation_flow_amharic_revised_005b.md (Amharic, authoritative wording). `ids` keeps the
// specification's M-/N- identifiers; P- ids are wording proposed by the developer for states the specifications do
// not cover (approved: false) and need owner review before release. Admin messages (M24-M29) stay English and live
// with the admin commands. Templates use Telegram HTML: only <b> and <code>; every variable is HTML-escaped.

export const LANGS = ['en', 'am'] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang => v === 'en' || v === 'am';

interface Entry {
  ids: string;
  approved: boolean;
  en: string;
  am: string;
}

const HEADER_EN = 'Welcome to <b>M_S Trading</b>!\n\n<b>Trading Masterclass</b>\n\n';
const HEADER_AM = 'እንኳን ወደ <b>M_S Trading</b> በደህና መጡ!\n\n<b>Trading Masterclass</b>\n\n';
const NEVER_SHARE_EN = 'Never share passwords, PINs or one-time codes.';
const NEVER_SHARE_AM = 'የይለፍ ቃሎችን (Passwords)፣ ሚስጥር ቁጥሮችን (PINs) ወይም የአንድ ጊዜ ኮዶችን (OTPs) ለማንም አያጋሩ።';

export const MESSAGES = {
  // ---- Language (owner-supplied copy in the MC-INTEGRATION-005B package) ----
  welcome_language: {
    ids: 'W00',
    approved: true,
    en: 'Welcome to M_S Trading!\nእንኳን ወደ M_S Trading በደህና መጡ!\n\nPlease select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።',
    am: 'Welcome to M_S Trading!\nእንኳን ወደ M_S Trading በደህና መጡ!\n\nPlease select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።',
  },
  // The second half of W00, unchanged, for /language and the menu button (the full welcome is for first contact only).
  language_choose: { ids: 'W00 (excerpt)', approved: true, en: 'Please select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።', am: 'Please select your preferred language.\nእባክዎ የሚመርጡትን ቋንቋ ይምረጡ።' },
  language_updated: { ids: 'W01', approved: true, en: 'Your language has been updated to English.', am: 'የቋንቋ ምርጫዎ ወደ አማርኛ ተቀይሯል።' },

  // ---- 01-03 Entry, attribution, registration ----
  affiliate_welcome: { ids: 'M01', approved: true, en: `${HEADER_EN}Your enrollment fee is <b>{fee} ETB</b>.`, am: `${HEADER_AM}የመመዝገቢያ ክፍያዎ <b>{fee} ETB</b> ነው።` },
  direct_welcome: { ids: 'M07/M15/M36', approved: true, en: `${HEADER_EN}How did you hear about our masterclass?`, am: `${HEADER_AM}ስለ ማስተርክላሳችን እንዴት ሰሙ?` },
  invalid_link: {
    ids: 'M34',
    approved: true,
    en: `${HEADER_EN}We could not recognize that link. How did you hear about our masterclass?`,
    am: `${HEADER_AM}ያንን ሊንክ መለየት አልቻልንም። ስለ ማስተርክላሳችን እንዴት ሰሙ?`,
  },
  source_thanks: { ids: 'M08/M16/M40', approved: true, en: 'Thank you!', am: 'እናመሰግናለን!' },
  fee: { ids: 'M09/M17/M41', approved: true, en: 'Your enrollment fee is <b>{fee} ETB</b>.', am: 'የመመዝገቢያ ክፍያዎ <b>{fee} ETB</b> ነው።' },
  register_needs_source: { ids: 'M35', approved: true, en: 'Before you register, how did you hear about our masterclass?', am: 'ከመመዝገብዎ በፊት፣ ስለ ማስተርክላሳችን እንዴት ሰሙ?' },
  registered: {
    ids: 'M02/M10/M18/M44',
    approved: true,
    en: 'Your registration has been completed.\n\nEnrollment ID: <code>{masked_enrollment_id}</code>\n\nEnrollment fee: <b>{fee} ETB</b>.\n\nYour enrollment is pending payment verification.',
    am: 'ምዝገባዎ ተጠናቋል።\n\nየምዝገባ መለያ ቁጥር (Enrollment ID)፦ <code>{masked_enrollment_id}</code>\n\nየመመዝገቢያ ክፍያ፦ <b>{fee} ETB</b>\n\nምዝገባዎ የክፍያ ማረጋገጫ እየጠበቀ ነው።',
  },
  payment_info: {
    ids: 'N01',
    approved: true,
    en: '{payment_information}\n\nNever share your PIN, password or one-time verification code.',
    am: '{payment_information}\n\nሚስጥር ቁጥርዎን (PIN)፣ የይለፍ ቃልዎን (Password) ወይም የአንድ ጊዜ የማረጋገጫ ኮድዎን (OTP) ለማንም አያጋሩ።',
  },

  // ---- 04 Receipt submission ----
  choose_provider: { ids: 'M03/M11/M19/M45', approved: true, en: 'Which payment service did you use?', am: 'ክፍያ የፈጸሙት በየትኛው አገልግሎት ነው?' },
  send_receipt: {
    ids: 'N02',
    approved: true,
    en: 'Please send a screenshot or PDF of your payment receipt. If you prefer, you can enter your transaction reference manually.\n\nYour receipt will be processed to extract payment information. Please do not send unrelated documents or secret codes.',
    am: 'እባክዎ የክፍያ ደረሰኝዎን ስክሪንሾት (Screenshot) ወይም PDF ይላኩ። ከፈለጉም የግብይት መለያ ቁጥሩን (Transaction Reference) በጽሁፍ ማስገባት ይችላሉ።\n\nየክፍያ መረጃውን ለማውጣት ደረሰኝዎ በሲስተም ይነበባል። እባክዎ ተዛማጅነት የሌላቸውን ሰነዶች ወይም ሚስጥራዊ ኮዶችን አይላኩ።',
  },
  receipt_received: { ids: 'M46', approved: true, en: 'Receipt received. We are reading the payment details.', am: 'ደረሰኝዎ ደርሶናል። የክፍያ ዝርዝሮቹን እያነበብን ነው።' },
  receipt_found: {
    ids: 'N03',
    approved: true,
    en: 'Please check the details we found:\n\nPayment service: <b>{provider}</b>\n\nTransaction reference: <code>{reference}</code>\n\nAmount: <b>{principal_amount} ETB</b>\n\n{other_fields}\n\nAre these details correct?',
    am: 'እባክዎ ያገኘናቸውን ዝርዝሮች ያረጋግጡ፦\n\nየክፍያ አገልግሎት፦ <b>{provider}</b>\n\nየግብይት መለያ ቁጥር፦ <code>{reference}</code>\n\nየገንዘብ መጠን፦ <b>{principal_amount} ETB</b>\n\n{other_fields}\n\nእነዚህ መረጃዎች ትክክል ናቸው?',
  },
  edit_which: { ids: 'N04', approved: true, en: 'Which detail would you like to correct?', am: 'የትኛውን መረጃ ማስተካከል ይፈልጋሉ?' },
  enter_reference_cbe: {
    ids: 'M04/M20',
    approved: true,
    en: 'Enter the transaction reference from your CBE receipt. It begins with <b>FT</b>.',
    am: 'በ CBE ደረሰኝዎ ላይ ያለውን የግብይት መለያ ቁጥር (Transaction Reference) ያስገቡ። በ <b>FT</b> የሚጀምር ነው።',
  },
  enter_reference_telebirr: {
    ids: 'M12',
    approved: true,
    en: 'Enter the transaction number from your telebirr receipt or payment SMS.',
    am: 'በ telebirr ደረሰኝዎ ወይም በክፍያ SMS መልዕክትዎ ላይ ያለውን የግብይት ቁጥር (Transaction Number) ያስገቡ።',
  },
  enter_payer: {
    ids: 'M05/M13/M21',
    approved: true,
    en: 'Enter the last four digits of the account or phone number you paid from.',
    am: 'ክፍያ የፈጸሙበትን የባንክ ሂሳብ ወይም የስልክ ቁጥር <b>የመጨረሻ አራት አሃዞች</b> ያስገቡ።',
  },

  // ---- 05 Verification and access ----
  claim_received: {
    ids: 'M06/M14/M22',
    approved: true,
    en: 'We have received your payment details.\n\nAmount submitted: <b>{claim_amount} ETB</b>\n\nTransaction reference: <code>{masked_reference}</code>\n\nYour payment is being checked. We will notify you when the review is complete.',
    am: 'የክፍያ ዝርዝርዎ ደርሶናል።\n\nየተላከ የገንዘብ መጠን፦ <b>{claim_amount} ETB</b>\n\nየግብይት መለያ ቁጥር፦ <code>{masked_reference}</code>\n\nክፍያዎ እየተረጋገጠ ነው። ማረጋገጫው እንደተጠናቀቀ እናሳውቅዎታለን።',
  },
  status_review: { ids: 'M23', approved: true, en: 'Your payment is under review. We will notify you when the review is complete.', am: 'ክፍያዎ በመረጋገጥ ላይ ነው። ማረጋገጫው እንደተጠናቀቀ እናሳውቅዎታለን።' },
  status_awaiting_credit: { ids: 'N05', approved: true, en: 'We have received your payment details and are waiting to confirm the transaction.', am: 'የክፍያ ዝርዝርዎ ደርሶናል፤ ግብይቱን ለማረጋገጥ እየጠበቅን ነው።' },
  access_granted: {
    ids: 'M30/M31/M32',
    approved: true,
    en: 'Your payment has been verified. Welcome to the <b>M_S Trading Masterclass</b>!\n\nOpen your personal invitation and select <b>Request to join</b>.\n\nYour invitation expires on <b>{expiry_date_time_EAT}</b> (Addis Ababa time).',
    am: 'ክፍያዎ ተረጋግጧል። እንኳን ወደ <b>M_S Trading Masterclass</b> በደህና መጡ!\n\nየግል መጋበዣ ሊንክዎን ይክፈቱና <b>Request to join</b> የሚለውን ይምረጡ።\n\nመጋበዣዎ <b>{expiry_date_time_EAT}</b> (በአዲስ አበባ ሰዓት አቆጣጠር) ላይ ጊዜው ያበቃል።',
  },
  admitted: {
    ids: 'M33',
    approved: true,
    en: 'Welcome back! Your enrollment is confirmed, and you have joined the masterclass community.',
    am: 'እንኳን በድጋሚ በደህና መጡ! ምዝገባዎ ተረጋግጧል፤ የማስተርክላሱ ማህበረሰብ አባልም ሆነዋል።',
  },
  invite_expired: { ids: 'N06', approved: true, en: 'Your previous invitation has expired. You can request a new one.', am: 'የቀድሞ መጋበዣዎ ጊዜው አልፎበታል። አዲስ መጋበዣ መጠየቅ ይችላሉ።' },
  claim_rejected: {
    ids: 'N07',
    approved: true,
    en: 'We could not verify your payment details. Please check your receipt and submit the correct information, or contact support.',
    am: 'የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ደረሰኝዎን በድጋሚ በመፈተሽ ትክክለኛውን መረጃ ያስገቡ ወይም የድጋፍ ክፍላችንን ያግኙ።',
  },

  // ---- 06 Exceptions and recovery ----
  inactive_button: { ids: 'M37', approved: true, en: 'This option is no longer available. Please return to the main menu.', am: 'ይህ አማራጭ ከአሁን በኋላ አይገኝም። እባክዎ ወደ ዋናው ማውጫ ይመለሱ።' },
  question_inactive: { ids: 'M38/M39', approved: true, en: 'This question is no longer active. Please return to the main menu to continue.', am: 'ይህ ጥያቄ ከአሁን በኋላ አይሰራም። ለመቀጠል እባክዎ ወደ ዋናው ማውጫ ይመለሱ።' },
  answer_recorded: { ids: 'M42/M43', approved: true, en: 'We have already received your answer. If you need help, please contact support.', am: 'መልስዎን አስቀድመን ተቀብለናል። እገዛ ከፈለጉ እባክዎ የድጋፍ ክፍላችንን ያግኙ።' },
  cancelled: { ids: 'M47', approved: true, en: 'The current step has been cancelled. You can continue whenever you are ready.', am: 'የአሁኑ ሂደት ተሰርዟል። ዝግጁ ሲሆኑ መቀጠል ይችላሉ።' },
  receipt_unreadable: {
    ids: 'N08',
    approved: true,
    en: 'We could not read all the payment details. Please send a clearer receipt or enter the details manually.',
    am: 'ሁሉንም የክፍያ ዝርዝሮች ማንበብ አልቻልንም። እባክዎ ይበልጥ ግልጽ የሆነ ደረሰኝ ይላኩ ወይም ዝርዝሮቹን በጽሁፍ ያስገቡ።',
  },
  invalid_reference: { ids: 'N09', approved: true, en: 'Please check the transaction reference on your receipt and try again.', am: 'እባክዎ በደረሰኝዎ ላይ ያለውን የግብይት መለያ ቁጥር በድጋሚ ያረጋግጡና እንደገና ይሞክሩ።' },
  invalid_payer: { ids: 'N10', approved: true, en: 'Please enter exactly four digits.', am: 'እባክዎ በትክክል አራት አሃዞችን ብቻ ያስገቡ።' },
  file_unsupported: {
    ids: 'N11',
    approved: true,
    en: 'We could not open this file. Please send a supported image or an unprotected PDF within the file size limit, or enter the reference manually.',
    am: 'ይህን ፋይል መክፈት አልቻልንም። እባክዎ የሚደገፍ ምስል (Image) ወይም ያልተቆለፈ PDF በተፈቀደው የፋይል መጠን ውስጥ ይላኩ፣ አለበለዚያ መለያ ቁጥሩን በጽሁፍ ያስገቡ።',
  },
  processing_unavailable: {
    ids: 'N12',
    approved: true,
    en: 'Receipt processing is temporarily unavailable. Please try again or enter the details manually.',
    am: 'ደረሰኝ የማንበብ አገልግሎት ለጊዜው አይሰራም። እባክዎ እንደገና ይሞክሩ ወይም ዝርዝሮቹን በጽሁፍ ያስገቡ።',
  },

  // ---- 07 Help and information ----
  help: {
    ids: 'M48',
    approved: true,
    en: 'How can we help?\n\nRegister for the masterclass, submit your receipt, check your enrollment or request assistance using the options below.',
    am: 'እንዴት ልንረዳዎ እንችላለን?\n\nከታች ያሉትን አማራጮች በመጠቀም ለማስተርክላሱ ይመዝገቡ፣ ደረሰኝዎን ያስገቡ፣ የምዝገባዎን ሁኔታ ይመልከቱ ወይም እገዛ ይጠይቁ።',
  },
  about: { ids: 'N13', approved: true, en: '<b>{masterclass_title}</b>\n\n{course_description}', am: '<b>{masterclass_title}</b>\n\n{course_description}' },
  support: {
    ids: 'N14',
    approved: true,
    en: `For assistance, please contact M_S Trading through <b>{support_contact}</b>.\n\n${NEVER_SHARE_EN}`,
    am: `እገዛ ለማግኘት እባክዎ M_S Tradingን በ <b>{support_contact}</b> በኩል ያግኙ።\n\n${NEVER_SHARE_AM}`,
  },

  // ---- Proposed wording (not in either specification): owner review required ----
  support_fallback: {
    ids: 'P01',
    approved: false,
    en: `For assistance, please contact M_S Trading through the official channel where you found this masterclass.\n\n${NEVER_SHARE_EN}`,
    am: `እገዛ ለማግኘት እባክዎ ስለዚህ ማስተርክላስ ባወቁበት ይፋዊ የM_S Trading መገናኛ በኩል ያግኙን።\n\n${NEVER_SHARE_AM}`,
  },
  payment_info_fallback: { ids: 'P02', approved: false, en: 'Payment details will be provided by M_S Trading.', am: 'የክፍያ ዝርዝሮች በM_S Trading ይሰጣሉ።' },
  course_fallback: { ids: 'P03', approved: false, en: 'Course details will be shared by M_S Trading.', am: 'የትምህርቱ ዝርዝሮች በM_S Trading ይገለጻሉ።' },
  no_campaign: { ids: 'P04', approved: false, en: 'No masterclass is open for registration right now.', am: 'በአሁኑ ጊዜ ለምዝገባ ክፍት የሆነ ማስተርክላስ የለም።' },
  registration_closed: { ids: 'P05', approved: false, en: 'Registration is not open at the moment. Please check again later.', am: 'ምዝገባ በአሁኑ ጊዜ ክፍት አይደለም። እባክዎ ቆይተው እንደገና ይሞክሩ።' },
  not_registered: { ids: 'P06', approved: false, en: 'You have not registered yet.', am: 'እስካሁን አልተመዘገቡም።' },
  claim_open: { ids: 'P07', approved: false, en: 'Your payment details are already being checked.', am: 'የክፍያ ዝርዝርዎ አስቀድሞ እየተረጋገጠ ነው።' },
  too_many_claims: {
    ids: 'P08',
    approved: false,
    en: 'Too many payment submissions were made for this enrollment. Please contact support.',
    am: 'ለዚህ ምዝገባ በጣም ብዙ የክፍያ መረጃዎች ተልከዋል። እባክዎ የድጋፍ ክፍላችንን ያግኙ።',
  },
  claim_failed: { ids: 'P09', approved: false, en: 'Your payment details could not be submitted. Please try again or contact support.', am: 'የክፍያ ዝርዝርዎን መላክ አልተቻለም። እባክዎ እንደገና ይሞክሩ ወይም የድጋፍ ክፍላችንን ያግኙ።' },
  access_inactive: { ids: 'P10', approved: false, en: 'Your masterclass access is not active. Please contact support.', am: 'የማስተርክላስ መግቢያ ፍቃድዎ ንቁ አይደለም። እባክዎ የድጋፍ ክፍላችንን ያግኙ።' },
  invite_sent: {
    ids: 'P11',
    approved: false,
    en: 'Your payment has been verified. Open the invitation we sent you in this chat and select <b>Request to join</b>.',
    am: 'ክፍያዎ ተረጋግጧል። በዚህ ውይይት የላክንልዎን መጋበዣ ይክፈቱና <b>Request to join</b> የሚለውን ይምረጡ።',
  },
  invite_preparing: {
    ids: 'P12',
    approved: false,
    en: 'Your payment has been verified. Your personal invitation is being prepared and will arrive in this chat.',
    am: 'ክፍያዎ ተረጋግጧል። የግል መጋበዣዎ እየተዘጋጀ ነው፤ በዚህ ውይይት ይደርስዎታል።',
  },
  invite_on_way: { ids: 'P13', approved: false, en: 'A new personal invitation is on its way.', am: 'አዲስ የግል መጋበዣ በመላክ ላይ ነው።' },
  invite_recent: { ids: 'P14', approved: false, en: 'An invitation was sent recently. Please use it, or try again in 10 minutes.', am: 'መጋበዣ በቅርቡ ተልኮልዎታል። እባክዎ እሱን ይጠቀሙ፣ ወይም ከ10 ደቂቃ በኋላ እንደገና ይሞክሩ።' },
  forwarded: {
    ids: 'P15',
    approved: false,
    en: 'Forwarded messages are not processed. Please type your message or use the buttons.',
    am: 'የተላለፉ (Forwarded) መልዕክቶች አይስተናገዱም። እባክዎ መልዕክትዎን ይጻፉ ወይም አዝራሮቹን ይጠቀሙ።',
  },
  not_understood: { ids: 'P16', approved: false, en: 'Sorry, I did not understand that. Please use the buttons below.', am: 'ይቅርታ፣ መልዕክትዎን አልተረዳሁም። እባክዎ ከታች ያሉትን አዝራሮች ይጠቀሙ።' },
  amount_mismatch: {
    ids: 'P17',
    approved: false,
    en: 'The amount on this receipt ({principal_amount} ETB) is different from your enrollment fee ({fee} ETB). Please check that you sent the correct receipt, or contact support.',
    am: 'በዚህ ደረሰኝ ላይ ያለው የገንዘብ መጠን ({principal_amount} ETB) ከመመዝገቢያ ክፍያዎ ({fee} ETB) የተለየ ነው። እባክዎ ትክክለኛውን ደረሰኝ መላክዎን ያረጋግጡ፣ ወይም የድጋፍ ክፍላችንን ያግኙ።',
  },
  // The example is the customer's own fee, never the other price (WO-084).
  enter_amount: { ids: 'P18', approved: false, en: 'Enter the amount shown on your receipt, in ETB (for example {fee}).', am: 'በደረሰኝዎ ላይ ያለውን የገንዘብ መጠን በብር (ETB) ያስገቡ (ለምሳሌ {fee})።' },
  invalid_amount: { ids: 'P19', approved: false, en: 'Please enter the amount as a number, for example {fee}.', am: 'እባክዎ መጠኑን በቁጥር ያስገቡ፤ ለምሳሌ {fee}።' },
  receipt_not_expected: { ids: 'P20', approved: false, en: 'To send a receipt, tap Submit Receipt first.', am: 'ደረሰኝ ለመላክ መጀመሪያ «ደረሰኝ ያስገቡ» የሚለውን ይንኩ።' },
  still_reading: { ids: 'P21', approved: false, en: 'We are still reading your previous receipt. Please wait a moment.', am: 'የቀድሞ ደረሰኝዎን አሁንም እያነበብን ነው። እባክዎ ጥቂት ይጠብቁ።' },
  too_many_receipts: { ids: 'P22', approved: false, en: 'Too many receipts were sent. Please enter the transaction reference manually.', am: 'በጣም ብዙ ደረሰኞች ተልከዋል። እባክዎ የግብይት መለያ ቁጥሩን በጽሁፍ ያስገቡ።' },
  field_paid_from: { ids: 'P23', approved: false, en: 'Paid from: <code>****{suffix}</code>', am: 'የተከፈለበት ሂሳብ፦ <code>****{suffix}</code>' },
  field_date: { ids: 'P24', approved: false, en: 'Date on receipt: {date}', am: 'በደረሰኙ ላይ ያለው ቀን፦ {date}' },
  field_status: { ids: 'P25', approved: false, en: 'Receipt status: {status}', am: 'የደረሰኙ ሁኔታ፦ {status}' },
  // Receipt status values as shown on the confirm screen (the reader returns English words).
  status_completed: { ids: 'P28', approved: false, en: 'Completed', am: 'ተጠናቋል' },
  status_successful: { ids: 'P28', approved: false, en: 'Successful', am: 'ተሳክቷል' },
  status_pending: { ids: 'P28', approved: false, en: 'Pending', am: 'በሂደት ላይ' },
  status_failed: { ids: 'P28', approved: false, en: 'Failed', am: 'አልተሳካም' },
  status_reversed: { ids: 'P28', approved: false, en: 'Reversed', am: 'ተመልሷል' },
  status_cancelled: { ids: 'P28', approved: false, en: 'Cancelled', am: 'ተሰርዟል' },
  status_declined: { ids: 'P28', approved: false, en: 'Declined', am: 'ውድቅ ተደርጓል' },
  reference_check: {
    ids: 'P29',
    approved: false,
    en: '⚠️ Please compare the transaction reference with your receipt. If it is different, tap Edit Details.',
    am: '⚠️ እባክዎ የግብይት መለያ ቁጥሩን ከደረሰኝዎ ጋር ያመሳክሩ። የተለየ ከሆነ «መረጃ አስተካክል» የሚለውን ይንኩ።',
  },
  test_notice: { ids: 'P26', approved: false, en: '🧪 TEST BOT: synthetic testing only. Do not send real money.', am: '🧪 የሙከራ ቦት፦ ለሙከራ ብቻ። እውነተኛ ገንዘብ አይላኩ።' },
} as const satisfies Record<string, Entry>;
export type MessageKey = keyof typeof MESSAGES;

export const BUTTONS = {
  lang_am: { ids: 'W00', approved: true, en: '🇪🇹 አማርኛ', am: '🇪🇹 አማርኛ' },
  lang_en: { ids: 'W00', approved: true, en: 'English', am: 'English' },
  register: { ids: 'M01', approved: true, en: 'Register Now', am: 'አሁን ይመዝገቡ' },
  about: { ids: 'M01', approved: true, en: 'About the Masterclass', am: 'ስለ ማስተርክላሱ' },
  support: { ids: 'M01', approved: true, en: 'Contact Support', am: 'ድጋፍ ያግኙ' },
  payinfo: { ids: 'M02', approved: true, en: 'Payment Information', am: 'የክፍያ መረጃ' },
  receipt: { ids: 'M02', approved: true, en: 'Submit Receipt', am: 'ደረሰኝ ያስገቡ' },
  receipt_again: { ids: 'N07', approved: true, en: 'Submit Receipt Again', am: 'ደረሰኝ በድጋሚ ያስገቡ' },
  cancel: { ids: 'M03', approved: true, en: 'Cancel', am: 'ሰርዝ' },
  manual: { ids: 'N02', approved: true, en: 'Enter Reference Manually', am: 'መለያ ቁጥር በጽሁፍ አስገባ' },
  confirm: { ids: 'N03', approved: true, en: 'Confirm', am: 'አረጋግጥ' },
  edit: { ids: 'N03', approved: true, en: 'Edit Details', am: 'መረጃ አስተካክል' },
  another: { ids: 'N03', approved: true, en: 'Send Another Receipt', am: 'ሌላ ደረሰኝ ላክ' },
  field_reference: { ids: 'N04', approved: true, en: 'Transaction Reference', am: 'የግብይት መለያ ቁጥር' },
  field_amount: { ids: 'N04', approved: true, en: 'Amount', am: 'የገንዘብ መጠን' },
  status: { ids: 'M06', approved: true, en: 'Check Status', am: 'ሁኔታውን ይመልከቱ' },
  join: { ids: 'M30', approved: true, en: 'Join Masterclass', am: 'ማስተርክላሱን ይቀላቀሉ' },
  my_enrollment: { ids: 'M33', approved: true, en: 'My Enrollment', am: 'የእኔ ምዝገባ' },
  help: { ids: 'M33', approved: true, en: 'Help', am: 'እገዛ' },
  new_invite: { ids: 'N06', approved: true, en: 'Get New Invitation', am: 'አዲስ መጋበዣ ያግኙ' },
  menu: { ids: 'M37', approved: true, en: 'Main Menu', am: 'ዋና ማውጫ' },
  continue: { ids: 'M42', approved: true, en: 'Continue', am: 'ቀጥል' },
  try_again: { ids: 'N09', approved: true, en: 'Try Again', am: 'እንደገና ሞክር' },
  community: { ids: 'M48', approved: true, en: 'Community Access', am: 'የማህበረሰብ መግቢያ' },
  language: { ids: 'P27', approved: false, en: 'Change Language', am: 'ቋንቋ ቀይር' },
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

# Telegram message catalogue — Amharic

Generated from `apps/worker/src/telegram/messages.ts` (the runtime source). Keys are runtime keys; IDs are the specification IDs (M-/N- from the owner documents, W- from the 005B package, **P- = developer-proposed wording, not owner-approved**). `{name}` = variable filled at runtime (HTML-escaped). Formatting tags (<b>, <code>) are shown as-is.

## Messages

| Key | Spec ID | Status | Variables | Text |
|---|---|---|---|---|
| `welcome_language` | W00 | approved (spec) | — | Welcome to M_S Trading!<br>እንኳን ወደ M_S Trading በደህና መጡ!<br><br>Please select your preferred language.<br>እባክዎ የሚመርጡትን ቋንቋ ይምረጡ። |
| `language_updated` | W01 | approved (spec) | — | የቋንቋ ምርጫዎ ወደ አማርኛ ተቀይሯል። |
| `affiliate_welcome` | M01 | approved (spec) | fee | እንኳን ወደ <b>M_S Trading</b> በደህና መጡ!<br><br><b>Trading Masterclass</b><br><br>የመመዝገቢያ ክፍያዎ <b>{fee} ETB</b> ነው። |
| `direct_welcome` | M07/M15/M36 | approved (spec) | — | እንኳን ወደ <b>M_S Trading</b> በደህና መጡ!<br><br><b>Trading Masterclass</b><br><br>ስለ ማስተርክላሳችን እንዴት ሰሙ? |
| `invalid_link` | M34 | approved (spec) | — | እንኳን ወደ <b>M_S Trading</b> በደህና መጡ!<br><br><b>Trading Masterclass</b><br><br>ያንን ሊንክ መለየት አልቻልንም። ስለ ማስተርክላሳችን እንዴት ሰሙ? |
| `source_thanks` | M08/M16/M40 | approved (spec) | — | እናመሰግናለን! |
| `fee` | M09/M17/M41 | approved (spec) | fee | የመመዝገቢያ ክፍያዎ <b>{fee} ETB</b> ነው። |
| `register_needs_source` | M35 | approved (spec) | — | ከመመዝገብዎ በፊት፣ ስለ ማስተርክላሳችን እንዴት ሰሙ? |
| `registered` | M02/M10/M18/M44 | approved (spec) | masked_enrollment_id, fee | ምዝገባዎ ተጠናቋል።<br><br>የምዝገባ መለያ ቁጥር (Enrollment ID)፦ <code>{masked_enrollment_id}</code><br><br>የመመዝገቢያ ክፍያ፦ <b>{fee} ETB</b><br><br>ምዝገባዎ የክፍያ ማረጋገጫ እየጠበቀ ነው። |
| `payment_info` | N01 | approved (spec) | payment_information | {payment_information}<br><br>ሚስጥር ቁጥርዎን (PIN)፣ የይለፍ ቃልዎን (Password) ወይም የአንድ ጊዜ የማረጋገጫ ኮድዎን (OTP) ለማንም አያጋሩ። |
| `choose_provider` | M03/M11/M19/M45 | approved (spec) | — | ክፍያ የፈጸሙት በየትኛው አገልግሎት ነው? |
| `send_receipt` | N02 | approved (spec) | — | እባክዎ የክፍያ ደረሰኝዎን ስክሪንሾት (Screenshot) ወይም PDF ይላኩ። ከፈለጉም የግብይት መለያ ቁጥሩን (Transaction Reference) በጽሁፍ ማስገባት ይችላሉ።<br><br>የክፍያ መረጃውን ለማውጣት ደረሰኝዎ በሲስተም ይነበባል። እባክዎ ተዛማጅነት የሌላቸውን ሰነዶች ወይም ሚስጥራዊ ኮዶችን አይላኩ። |
| `receipt_received` | M46 | approved (spec) | — | ደረሰኝዎ ደርሶናል። የክፍያ ዝርዝሮቹን እያነበብን ነው። |
| `receipt_found` | N03 | approved (spec) | provider, reference, principal_amount, other_fields | እባክዎ ያገኘናቸውን ዝርዝሮች ያረጋግጡ፦<br><br>የክፍያ አገልግሎት፦ <b>{provider}</b><br><br>የግብይት መለያ ቁጥር፦ <code>{reference}</code><br><br>የገንዘብ መጠን፦ <b>{principal_amount} ETB</b><br><br>{other_fields}<br><br>እነዚህ መረጃዎች ትክክል ናቸው? |
| `edit_which` | N04 | approved (spec) | — | የትኛውን መረጃ ማስተካከል ይፈልጋሉ? |
| `enter_reference_cbe` | M04/M20 | approved (spec) | — | በ CBE ደረሰኝዎ ላይ ያለውን የግብይት መለያ ቁጥር (Transaction Reference) ያስገቡ። በ <b>FT</b> የሚጀምር ነው። |
| `enter_reference_telebirr` | M12 | approved (spec) | — | በ telebirr ደረሰኝዎ ወይም በክፍያ SMS መልዕክትዎ ላይ ያለውን የግብይት ቁጥር (Transaction Number) ያስገቡ። |
| `enter_payer` | M05/M13/M21 | approved (spec) | — | ክፍያ የፈጸሙበትን የባንክ ሂሳብ ወይም የስልክ ቁጥር <b>የመጨረሻ አራት አሃዞች</b> ያስገቡ። |
| `claim_received` | M06/M14/M22 | approved (spec) | claim_amount, masked_reference | የክፍያ ዝርዝርዎ ደርሶናል።<br><br>የተላከ የገንዘብ መጠን፦ <b>{claim_amount} ETB</b><br><br>የግብይት መለያ ቁጥር፦ <code>{masked_reference}</code><br><br>ክፍያዎ እየተረጋገጠ ነው። ማረጋገጫው እንደተጠናቀቀ እናሳውቅዎታለን። |
| `status_review` | M23 | approved (spec) | — | ክፍያዎ በመረጋገጥ ላይ ነው። ማረጋገጫው እንደተጠናቀቀ እናሳውቅዎታለን። |
| `status_awaiting_credit` | N05 | approved (spec) | — | የክፍያ ዝርዝርዎ ደርሶናል፤ ግብይቱን ለማረጋገጥ እየጠበቅን ነው። |
| `access_granted` | M30/M31/M32 | approved (spec) | expiry_date_time_EAT | ክፍያዎ ተረጋግጧል። እንኳን ወደ <b>M_S Trading Masterclass</b> በደህና መጡ!<br><br>የግል መጋበዣ ሊንክዎን ይክፈቱና <b>Request to join</b> የሚለውን ይምረጡ።<br><br>መጋበዣዎ <b>{expiry_date_time_EAT}</b> (በአዲስ አበባ ሰዓት አቆጣጠር) ላይ ጊዜው ያበቃል። |
| `admitted` | M33 | approved (spec) | — | እንኳን በድጋሚ በደህና መጡ! ምዝገባዎ ተረጋግጧል፤ የማስተርክላሱ ማህበረሰብ አባልም ሆነዋል። |
| `invite_expired` | N06 | approved (spec) | — | የቀድሞ መጋበዣዎ ጊዜው አልፎበታል። አዲስ መጋበዣ መጠየቅ ይችላሉ። |
| `claim_rejected` | N07 | approved (spec) | — | የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ደረሰኝዎን በድጋሚ በመፈተሽ ትክክለኛውን መረጃ ያስገቡ ወይም የድጋፍ ክፍላችንን ያግኙ። |
| `inactive_button` | M37 | approved (spec) | — | ይህ አማራጭ ከአሁን በኋላ አይገኝም። እባክዎ ወደ ዋናው ማውጫ ይመለሱ። |
| `question_inactive` | M38/M39 | approved (spec) | — | ይህ ጥያቄ ከአሁን በኋላ አይሰራም። ለመቀጠል እባክዎ ወደ ዋናው ማውጫ ይመለሱ። |
| `answer_recorded` | M42/M43 | approved (spec) | — | መልስዎን አስቀድመን ተቀብለናል። እገዛ ከፈለጉ እባክዎ የድጋፍ ክፍላችንን ያግኙ። |
| `cancelled` | M47 | approved (spec) | — | የአሁኑ ሂደት ተሰርዟል። ዝግጁ ሲሆኑ መቀጠል ይችላሉ። |
| `receipt_unreadable` | N08 | approved (spec) | — | ሁሉንም የክፍያ ዝርዝሮች ማንበብ አልቻልንም። እባክዎ ይበልጥ ግልጽ የሆነ ደረሰኝ ይላኩ ወይም ዝርዝሮቹን በጽሁፍ ያስገቡ። |
| `invalid_reference` | N09 | approved (spec) | — | እባክዎ በደረሰኝዎ ላይ ያለውን የግብይት መለያ ቁጥር በድጋሚ ያረጋግጡና እንደገና ይሞክሩ። |
| `invalid_payer` | N10 | approved (spec) | — | እባክዎ በትክክል አራት አሃዞችን ብቻ ያስገቡ። |
| `file_unsupported` | N11 | approved (spec) | — | ይህን ፋይል መክፈት አልቻልንም። እባክዎ የሚደገፍ ምስል (Image) ወይም ያልተቆለፈ PDF በተፈቀደው የፋይል መጠን ውስጥ ይላኩ፣ አለበለዚያ መለያ ቁጥሩን በጽሁፍ ያስገቡ። |
| `processing_unavailable` | N12 | approved (spec) | — | ደረሰኝ የማንበብ አገልግሎት ለጊዜው አይሰራም። እባክዎ እንደገና ይሞክሩ ወይም ዝርዝሮቹን በጽሁፍ ያስገቡ። |
| `help` | M48 | approved (spec) | — | እንዴት ልንረዳዎ እንችላለን?<br><br>ከታች ያሉትን አማራጮች በመጠቀም ለማስተርክላሱ ይመዝገቡ፣ ደረሰኝዎን ያስገቡ፣ የምዝገባዎን ሁኔታ ይመልከቱ ወይም እገዛ ይጠይቁ። |
| `about` | N13 | approved (spec) | masterclass_title, course_description | <b>{masterclass_title}</b><br><br>{course_description} |
| `support` | N14 | approved (spec) | support_contact | እገዛ ለማግኘት እባክዎ M_S Tradingን በ <b>{support_contact}</b> በኩል ያግኙ።<br><br>የይለፍ ቃሎችን (Passwords)፣ ሚስጥር ቁጥሮችን (PINs) ወይም የአንድ ጊዜ ኮዶችን (OTPs) ለማንም አያጋሩ። |
| `support_fallback` | P01 | **PROPOSED — owner review** | — | እገዛ ለማግኘት እባክዎ ስለዚህ ማስተርክላስ ባወቁበት ይፋዊ የM_S Trading መገናኛ በኩል ያግኙን።<br><br>የይለፍ ቃሎችን (Passwords)፣ ሚስጥር ቁጥሮችን (PINs) ወይም የአንድ ጊዜ ኮዶችን (OTPs) ለማንም አያጋሩ። |
| `payment_info_fallback` | P02 | **PROPOSED — owner review** | — | የክፍያ ዝርዝሮች በM_S Trading ይሰጣሉ። |
| `course_fallback` | P03 | **PROPOSED — owner review** | — | የትምህርቱ ዝርዝሮች በM_S Trading ይገለጻሉ። |
| `no_campaign` | P04 | **PROPOSED — owner review** | — | በአሁኑ ጊዜ ለምዝገባ ክፍት የሆነ ማስተርክላስ የለም። |
| `registration_closed` | P05 | **PROPOSED — owner review** | — | ምዝገባ በአሁኑ ጊዜ ክፍት አይደለም። እባክዎ ቆይተው እንደገና ይሞክሩ። |
| `not_registered` | P06 | **PROPOSED — owner review** | — | እስካሁን አልተመዘገቡም። |
| `claim_open` | P07 | **PROPOSED — owner review** | — | የክፍያ ዝርዝርዎ አስቀድሞ እየተረጋገጠ ነው። |
| `too_many_claims` | P08 | **PROPOSED — owner review** | — | ለዚህ ምዝገባ በጣም ብዙ የክፍያ መረጃዎች ተልከዋል። እባክዎ የድጋፍ ክፍላችንን ያግኙ። |
| `claim_failed` | P09 | **PROPOSED — owner review** | — | የክፍያ ዝርዝርዎን መላክ አልተቻለም። እባክዎ እንደገና ይሞክሩ ወይም የድጋፍ ክፍላችንን ያግኙ። |
| `access_inactive` | P10 | **PROPOSED — owner review** | — | የማስተርክላስ መግቢያ ፍቃድዎ ንቁ አይደለም። እባክዎ የድጋፍ ክፍላችንን ያግኙ። |
| `invite_sent` | P11 | **PROPOSED — owner review** | — | ክፍያዎ ተረጋግጧል። በዚህ ውይይት የላክንልዎን መጋበዣ ይክፈቱና <b>Request to join</b> የሚለውን ይምረጡ። |
| `invite_preparing` | P12 | **PROPOSED — owner review** | — | ክፍያዎ ተረጋግጧል። የግል መጋበዣዎ እየተዘጋጀ ነው፤ በዚህ ውይይት ይደርስዎታል። |
| `invite_on_way` | P13 | **PROPOSED — owner review** | — | አዲስ የግል መጋበዣ በመላክ ላይ ነው። |
| `invite_recent` | P14 | **PROPOSED — owner review** | — | መጋበዣ በቅርቡ ተልኮልዎታል። እባክዎ እሱን ይጠቀሙ፣ ወይም ከ10 ደቂቃ በኋላ እንደገና ይሞክሩ። |
| `forwarded` | P15 | **PROPOSED — owner review** | — | የተላለፉ (Forwarded) መልዕክቶች አይስተናገዱም። እባክዎ መልዕክትዎን ይጻፉ ወይም አዝራሮቹን ይጠቀሙ። |
| `not_understood` | P16 | **PROPOSED — owner review** | — | ይቅርታ፣ መልዕክትዎን አልተረዳሁም። እባክዎ ከታች ያሉትን አዝራሮች ይጠቀሙ። |
| `amount_mismatch` | P17 | **PROPOSED — owner review** | principal_amount, fee | በዚህ ደረሰኝ ላይ ያለው የገንዘብ መጠን ({principal_amount} ETB) ከመመዝገቢያ ክፍያዎ ({fee} ETB) የተለየ ነው። እባክዎ ትክክለኛውን ደረሰኝ መላክዎን ያረጋግጡ፣ ወይም የድጋፍ ክፍላችንን ያግኙ። |
| `enter_amount` | P18 | **PROPOSED — owner review** | — | በደረሰኝዎ ላይ ያለውን የገንዘብ መጠን በብር (ETB) ያስገቡ (ለምሳሌ 3,000)። |
| `invalid_amount` | P19 | **PROPOSED — owner review** | — | እባክዎ መጠኑን በቁጥር ያስገቡ፤ ለምሳሌ 3,000። |
| `receipt_not_expected` | P20 | **PROPOSED — owner review** | — | ደረሰኝ ለመላክ መጀመሪያ «ደረሰኝ ያስገቡ» የሚለውን ይንኩ። |
| `still_reading` | P21 | **PROPOSED — owner review** | — | የቀድሞ ደረሰኝዎን አሁንም እያነበብን ነው። እባክዎ ጥቂት ይጠብቁ። |
| `too_many_receipts` | P22 | **PROPOSED — owner review** | — | በጣም ብዙ ደረሰኞች ተልከዋል። እባክዎ የግብይት መለያ ቁጥሩን በጽሁፍ ያስገቡ። |
| `field_paid_from` | P23 | **PROPOSED — owner review** | suffix | የተከፈለበት ሂሳብ፦ <code>****{suffix}</code> |
| `field_date` | P24 | **PROPOSED — owner review** | date | በደረሰኙ ላይ ያለው ቀን፦ {date} |
| `field_status` | P25 | **PROPOSED — owner review** | status | የደረሰኙ ሁኔታ፦ {status} |
| `test_notice` | P26 | **PROPOSED — owner review** | — | 🧪 የሙከራ ቦት፦ ለሙከራ ብቻ። እውነተኛ ገንዘብ አይላኩ። |

## Buttons

| Key | Spec ID | Status | Label |
|---|---|---|---|
| `lang_am` | W00 | approved (spec) | 🇪🇹 አማርኛ |
| `lang_en` | W00 | approved (spec) | English |
| `register` | M01 | approved (spec) | አሁን ይመዝገቡ |
| `about` | M01 | approved (spec) | ስለ ማስተርክላሱ |
| `support` | M01 | approved (spec) | ድጋፍ ያግኙ |
| `payinfo` | M02 | approved (spec) | የክፍያ መረጃ |
| `receipt` | M02 | approved (spec) | ደረሰኝ ያስገቡ |
| `receipt_again` | N07 | approved (spec) | ደረሰኝ በድጋሚ ያስገቡ |
| `cancel` | M03 | approved (spec) | ሰርዝ |
| `manual` | N02 | approved (spec) | መለያ ቁጥር በጽሁፍ አስገባ |
| `confirm` | N03 | approved (spec) | አረጋግጥ |
| `edit` | N03 | approved (spec) | መረጃ አስተካክል |
| `another` | N03 | approved (spec) | ሌላ ደረሰኝ ላክ |
| `field_reference` | N04 | approved (spec) | የግብይት መለያ ቁጥር |
| `field_amount` | N04 | approved (spec) | የገንዘብ መጠን |
| `status` | M06 | approved (spec) | ሁኔታውን ይመልከቱ |
| `join` | M30 | approved (spec) | ማስተርክላሱን ይቀላቀሉ |
| `my_enrollment` | M33 | approved (spec) | የእኔ ምዝገባ |
| `help` | M33 | approved (spec) | እገዛ |
| `new_invite` | N06 | approved (spec) | አዲስ መጋበዣ ያግኙ |
| `menu` | M37 | approved (spec) | ዋና ማውጫ |
| `continue` | M42 | approved (spec) | ቀጥል |
| `try_again` | N09 | approved (spec) | እንደገና ሞክር |
| `community` | M48 | approved (spec) | የማህበረሰብ መግቢያ |
| `language` | P27 | **PROPOSED — owner review** | ቋንቋ ቀይር |

Not translated by design: provider names (CBE, telebirr), transaction references, account suffixes, the configured Influencer 2 name, the campaign title, slash commands, URLs. Admin messages (M24–M29) and admin commands are English only.

# Telegram message catalogue — English

Generated from `apps/worker/src/telegram/messages.ts` (the runtime source). Keys are runtime keys; IDs are the specification IDs (M-/N- from the owner documents, W- from the 005B package, **P- = developer-proposed wording, not owner-approved**). `{name}` = variable filled at runtime (HTML-escaped). Formatting tags (<b>, <code>) are shown as-is.

## Messages

| Key | Spec ID | Status | Variables | Text |
|---|---|---|---|---|
| `welcome_language` | W00 | approved (spec) | — | Welcome to M_S Trading!<br>እንኳን ወደ M_S Trading በደህና መጡ!<br><br>Please select your preferred language.<br>እባክዎ የሚመርጡትን ቋንቋ ይምረጡ። |
| `language_updated` | W01 | approved (spec) | — | Your language has been updated to English. |
| `affiliate_welcome` | M01 | approved (spec) | fee | Welcome to <b>M_S Trading</b>!<br><br><b>Trading Masterclass</b><br><br>Your enrollment fee is <b>{fee} ETB</b>. |
| `direct_welcome` | M07/M15/M36 | approved (spec) | — | Welcome to <b>M_S Trading</b>!<br><br><b>Trading Masterclass</b><br><br>How did you hear about our masterclass? |
| `invalid_link` | M34 | approved (spec) | — | Welcome to <b>M_S Trading</b>!<br><br><b>Trading Masterclass</b><br><br>We could not recognize that link. How did you hear about our masterclass? |
| `source_thanks` | M08/M16/M40 | approved (spec) | — | Thank you! |
| `fee` | M09/M17/M41 | approved (spec) | fee | Your enrollment fee is <b>{fee} ETB</b>. |
| `register_needs_source` | M35 | approved (spec) | — | Before you register, how did you hear about our masterclass? |
| `registered` | M02/M10/M18/M44 | approved (spec) | masked_enrollment_id, fee | Your registration has been completed.<br><br>Enrollment ID: <code>{masked_enrollment_id}</code><br><br>Enrollment fee: <b>{fee} ETB</b>.<br><br>Your enrollment is pending payment verification. |
| `payment_info` | N01 | approved (spec) | payment_information | {payment_information}<br><br>Never share your PIN, password or one-time verification code. |
| `choose_provider` | M03/M11/M19/M45 | approved (spec) | — | Which payment service did you use? |
| `send_receipt` | N02 | approved (spec) | — | Please send a screenshot or PDF of your payment receipt. If you prefer, you can enter your transaction reference manually.<br><br>Your receipt will be processed to extract payment information. Please do not send unrelated documents or secret codes. |
| `receipt_received` | M46 | approved (spec) | — | Receipt received. We are reading the payment details. |
| `receipt_found` | N03 | approved (spec) | provider, reference, principal_amount, other_fields | Please check the details we found:<br><br>Payment service: <b>{provider}</b><br><br>Transaction reference: <code>{reference}</code><br><br>Amount: <b>{principal_amount} ETB</b><br><br>{other_fields}<br><br>Are these details correct? |
| `edit_which` | N04 | approved (spec) | — | Which detail would you like to correct? |
| `enter_reference_cbe` | M04/M20 | approved (spec) | — | Enter the transaction reference from your CBE receipt. It begins with <b>FT</b>. |
| `enter_reference_telebirr` | M12 | approved (spec) | — | Enter the transaction number from your telebirr receipt or payment SMS. |
| `enter_payer` | M05/M13/M21 | approved (spec) | — | Enter the last four digits of the account or phone number you paid from. |
| `claim_received` | M06/M14/M22 | approved (spec) | claim_amount, masked_reference | We have received your payment details.<br><br>Amount submitted: <b>{claim_amount} ETB</b><br><br>Transaction reference: <code>{masked_reference}</code><br><br>Your payment is being checked. We will notify you when the review is complete. |
| `status_review` | M23 | approved (spec) | — | Your payment is under review. We will notify you when the review is complete. |
| `status_awaiting_credit` | N05 | approved (spec) | — | We have received your payment details and are waiting to confirm the transaction. |
| `access_granted` | M30/M31/M32 | approved (spec) | expiry_date_time_EAT | Your payment has been verified. Welcome to the <b>M_S Trading Masterclass</b>!<br><br>Open your personal invitation and select <b>Request to join</b>.<br><br>Your invitation expires on <b>{expiry_date_time_EAT}</b> (Addis Ababa time). |
| `admitted` | M33 | approved (spec) | — | Welcome back! Your enrollment is confirmed, and you have joined the masterclass community. |
| `invite_expired` | N06 | approved (spec) | — | Your previous invitation has expired. You can request a new one. |
| `claim_rejected` | N07 | approved (spec) | — | We could not verify your payment details. Please check your receipt and submit the correct information, or contact support. |
| `inactive_button` | M37 | approved (spec) | — | This option is no longer available. Please return to the main menu. |
| `question_inactive` | M38/M39 | approved (spec) | — | This question is no longer active. Please return to the main menu to continue. |
| `answer_recorded` | M42/M43 | approved (spec) | — | We have already received your answer. If you need help, please contact support. |
| `cancelled` | M47 | approved (spec) | — | The current step has been cancelled. You can continue whenever you are ready. |
| `receipt_unreadable` | N08 | approved (spec) | — | We could not read all the payment details. Please send a clearer receipt or enter the details manually. |
| `invalid_reference` | N09 | approved (spec) | — | Please check the transaction reference on your receipt and try again. |
| `invalid_payer` | N10 | approved (spec) | — | Please enter exactly four digits. |
| `file_unsupported` | N11 | approved (spec) | — | We could not open this file. Please send a supported image or an unprotected PDF within the file size limit, or enter the reference manually. |
| `processing_unavailable` | N12 | approved (spec) | — | Receipt processing is temporarily unavailable. Please try again or enter the details manually. |
| `help` | M48 | approved (spec) | — | How can we help?<br><br>Register for the masterclass, submit your receipt, check your enrollment or request assistance using the options below. |
| `about` | N13 | approved (spec) | masterclass_title, course_description | <b>{masterclass_title}</b><br><br>{course_description} |
| `support` | N14 | approved (spec) | support_contact | For assistance, please contact M_S Trading through <b>{support_contact}</b>.<br><br>Never share passwords, PINs or one-time codes. |
| `support_fallback` | P01 | **PROPOSED — owner review** | — | For assistance, please contact M_S Trading through the official channel where you found this masterclass.<br><br>Never share passwords, PINs or one-time codes. |
| `payment_info_fallback` | P02 | **PROPOSED — owner review** | — | Payment details will be provided by M_S Trading. |
| `course_fallback` | P03 | **PROPOSED — owner review** | — | Course details will be shared by M_S Trading. |
| `no_campaign` | P04 | **PROPOSED — owner review** | — | No masterclass is open for registration right now. |
| `registration_closed` | P05 | **PROPOSED — owner review** | — | Registration is not open at the moment. Please check again later. |
| `not_registered` | P06 | **PROPOSED — owner review** | — | You have not registered yet. |
| `claim_open` | P07 | **PROPOSED — owner review** | — | Your payment details are already being checked. |
| `too_many_claims` | P08 | **PROPOSED — owner review** | — | Too many payment submissions were made for this enrollment. Please contact support. |
| `claim_failed` | P09 | **PROPOSED — owner review** | — | Your payment details could not be submitted. Please try again or contact support. |
| `access_inactive` | P10 | **PROPOSED — owner review** | — | Your masterclass access is not active. Please contact support. |
| `invite_sent` | P11 | **PROPOSED — owner review** | — | Your payment has been verified. Open the invitation we sent you in this chat and select <b>Request to join</b>. |
| `invite_preparing` | P12 | **PROPOSED — owner review** | — | Your payment has been verified. Your personal invitation is being prepared and will arrive in this chat. |
| `invite_on_way` | P13 | **PROPOSED — owner review** | — | A new personal invitation is on its way. |
| `invite_recent` | P14 | **PROPOSED — owner review** | — | An invitation was sent recently. Please use it, or try again in 10 minutes. |
| `forwarded` | P15 | **PROPOSED — owner review** | — | Forwarded messages are not processed. Please type your message or use the buttons. |
| `not_understood` | P16 | **PROPOSED — owner review** | — | Sorry, I did not understand that. Please use the buttons below. |
| `amount_mismatch` | P17 | **PROPOSED — owner review** | principal_amount, fee | The amount on this receipt ({principal_amount} ETB) is different from your enrollment fee ({fee} ETB). Please check that you sent the correct receipt, or contact support. |
| `enter_amount` | P18 | **PROPOSED — owner review** | — | Enter the amount shown on your receipt, in ETB (for example 3,000). |
| `invalid_amount` | P19 | **PROPOSED — owner review** | — | Please enter the amount as a number, for example 3,000. |
| `receipt_not_expected` | P20 | **PROPOSED — owner review** | — | To send a receipt, tap Submit Receipt first. |
| `still_reading` | P21 | **PROPOSED — owner review** | — | We are still reading your previous receipt. Please wait a moment. |
| `too_many_receipts` | P22 | **PROPOSED — owner review** | — | Too many receipts were sent. Please enter the transaction reference manually. |
| `field_paid_from` | P23 | **PROPOSED — owner review** | suffix | Paid from: <code>****{suffix}</code> |
| `field_date` | P24 | **PROPOSED — owner review** | date | Date on receipt: {date} |
| `field_status` | P25 | **PROPOSED — owner review** | status | Receipt status: {status} |
| `test_notice` | P26 | **PROPOSED — owner review** | — | 🧪 TEST BOT: synthetic testing only. Do not send real money. |

## Buttons

| Key | Spec ID | Status | Label |
|---|---|---|---|
| `lang_am` | W00 | approved (spec) | 🇪🇹 አማርኛ |
| `lang_en` | W00 | approved (spec) | English |
| `register` | M01 | approved (spec) | Register Now |
| `about` | M01 | approved (spec) | About the Masterclass |
| `support` | M01 | approved (spec) | Contact Support |
| `payinfo` | M02 | approved (spec) | Payment Information |
| `receipt` | M02 | approved (spec) | Submit Receipt |
| `receipt_again` | N07 | approved (spec) | Submit Receipt Again |
| `cancel` | M03 | approved (spec) | Cancel |
| `manual` | N02 | approved (spec) | Enter Reference Manually |
| `confirm` | N03 | approved (spec) | Confirm |
| `edit` | N03 | approved (spec) | Edit Details |
| `another` | N03 | approved (spec) | Send Another Receipt |
| `field_reference` | N04 | approved (spec) | Transaction Reference |
| `field_amount` | N04 | approved (spec) | Amount |
| `status` | M06 | approved (spec) | Check Status |
| `join` | M30 | approved (spec) | Join Masterclass |
| `my_enrollment` | M33 | approved (spec) | My Enrollment |
| `help` | M33 | approved (spec) | Help |
| `new_invite` | N06 | approved (spec) | Get New Invitation |
| `menu` | M37 | approved (spec) | Main Menu |
| `continue` | M42 | approved (spec) | Continue |
| `try_again` | N09 | approved (spec) | Try Again |
| `community` | M48 | approved (spec) | Community Access |
| `language` | P27 | **PROPOSED — owner review** | Change Language |

Not translated by design: provider names (CBE, telebirr), transaction references, account suffixes, the configured Influencer 2 name, the campaign title, slash commands, URLs. Admin messages (M24–M29) and admin commands are English only.

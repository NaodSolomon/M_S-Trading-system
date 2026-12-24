# Denial messages: review list

Edit the "Your wording" lines and send this file back. "In use" is what the bot sends today; no message text was changed or added in MC-039A. Proposed Amharic was written by Claude and needs a native reader.

## 1. Incorrect payment amount

Message `amount_discrepancy` (EN-28): approved.

In use:

> ⚠️ The payment amount does not match your enrollment fee. Please contact support so we can review your payment.
>
> ⚠️ የተከፈለው የገንዘብ መጠን ከምዝገባ ክፍያዎ ጋር አይመሳሰልም። ክፍያዎን እንድንገመግም እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።

Your wording (empty = keep):

- English:
- Amharic:

## 2. Merchant SMS not received

Message `verification_timeout` (D-109): approved. The approved text says "within 2 minutes", which fits an automatic check better than a reviewer's decision.

In use:

> ⚠️ <b>Payment Verification Delayed</b>
> 
> We could not complete your payment verification within 2 minutes.
> 
> If you have already transferred the money, please do not make another payment.
> 
> Try submitting your existing transaction reference again later or contact our support team for assistance.
>
> ⚠️ <b>የክፍያ ማረጋገጫ ዘግይቷል</b>
> 
> የክፍያዎን ማረጋገጫ በ2 ደቂቃ ውስጥ ማጠናቀቅ አልቻልንም።
> 
> ገንዘቡን አስቀድመው አስተላልፈው ከሆነ፣ እባክዎ ሌላ ክፍያ አይፈጽሙ።
> 
> ያለዎትን የግብይት ማጣቀሻ (Transaction Reference) በኋላ ላይ እንደገና ለማስገባት ይሞክሩ ወይም ለእርዳታ የድጋፍ ቡድናችንን ያነጋግሩ።

Proposed, not in use:

> ⚠️ <b>Payment Verification Delayed</b>
> 
> We have not been able to confirm your payment yet. This does not mean that your payment failed.
> 
> Please do not make another payment. You can submit the same transaction reference again, or contact our support team.
>
> ⚠️ <b>የክፍያ ማረጋገጫ ዘግይቷል</b>
> 
> ክፍያዎን እስካሁን ማረጋገጥ አልቻልንም። ይህ ማለት ክፍያዎ አልተሳካም ማለት አይደለም።
> 
> እባክዎ ሌላ ክፍያ አይፈጽሙ። ያለዎትን የግብይት ማጣቀሻ (Transaction Reference) እንደገና ማስገባት ወይም የድጋፍ ቡድናችንን ማነጋገር ይችላሉ።

Your wording (empty = keep):

- English:
- Amharic:

## 3. Payment not found

Message `manual_not_found` (P-022-04): **Amharic not yet approved**.

In use:

> ⚠️ We checked the merchant account and could not find this payment. If you have already paid, please do not pay again. You can submit it again after 24 hours, or contact support.
>
> ⚠️ የነጋዴውን ሂሳብ አጣርተን ይህን ክፍያ ማግኘት አልቻልንም። አስቀድመው ከከፈሉ እባክዎ እንደገና አይክፈሉ። ከ24 ሰዓት በኋላ እንደገና ማስገባት ይችላሉ፣ ወይም የደንበኞች ድጋፍን ያነጋግሩ።

Your wording (empty = keep):

- English:
- Amharic:

## 4. Incorrect transaction reference

Message `claim_rejected` (EN-29): approved. The approved text is general. A more specific one:

In use:

> ⚠️ We could not verify your payment details. Please submit the correct receipt or transaction reference, or contact support.
>
> ⚠️ የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ትክክለኛውን ደረሰኝ ወይም የግብይት ማጣቀሻ ቁጥር እንደገና ያስገቡ፣ ወይም የደንበኞች ድጋፍን ያነጋግሩ።

Proposed, not in use:

> ⚠️ The transaction reference you sent is not correct. Please check it on your payment receipt and enter it again. You do not need to pay again.
>
> ⚠️ ያስገቡት የግብይት ማጣቀሻ ቁጥር ትክክል አይደለም። እባክዎ በክፍያ ደረሰኝዎ ላይ አረጋግጠው እንደገና ያስገቡ። እንደገና መክፈል አያስፈልግዎትም።

Your wording (empty = keep):

- English:
- Amharic:

## 5. Wrong receiving account

Message `manual_wrong_account` (P-032-01): approved.

In use:

> ⚠️ We could not verify that this payment was received through our designated receiving account. Please check your receipt or contact customer support.
>
> ⚠️ ይህ ክፍያ በተመደበው የመቀበያ ሂሳባችን በኩል መድረሱን ማረጋገጥ አልቻልንም። እባክዎ ደረሰኝዎን ያረጋግጡ ወይም የደንበኞች ድጋፍን ያነጋግሩ።

Your wording (empty = keep):

- English:
- Amharic:

## 6. Unclear or unreadable receipt

Message `manual_resubmit` (P-022-03): **Amharic not yet approved**.

In use:

> 📷 We need clearer payment details. Please send a clear screenshot of your payment receipt or enter your transaction reference number. You do not need to pay again.
>
> 📷 ይበልጥ ግልጽ የሆነ የክፍያ ዝርዝር እንፈልጋለን። እባክዎ ግልጽ የሆነ የክፍያ ደረሰኝ ቅጽበታዊ ገጽ እይታ (Screenshot) ይላኩ ወይም የግብይት ማጣቀሻ ቁጥርዎን ያስገቡ። እንደገና መክፈል አያስፈልግዎትም።

Your wording (empty = keep):

- English:
- Amharic:

## 7. Transaction pending or unsuccessful

Message `manual_failed` (P-032-02): approved.

In use:

> ⚠️ We could not confirm that this transaction was successfully completed. Please check its status with your payment provider or contact customer support.
>
> ⚠️ ይህ ግብይት በተሳካ ሁኔታ መጠናቀቁን ማረጋገጥ አልቻልንም። እባክዎ የግብይቱን ሁኔታ ከክፍያ አገልግሎት ሰጪዎ ጋር ያረጋግጡ ወይም የደንበኞች ድጋፍን ያነጋግሩ።

Your wording (empty = keep):

- English:
- Amharic:

## 8. Transaction already used

Message `transaction_used` (P-022-02): **Amharic not yet approved**. An approved alternative exists (EN-30): "⚠️ This payment cannot be used for another enrollment. Please contact support if you believe this is a mistake." / "⚠️ ይህ ክፍያ ለሌላ ምዝገባ ጥቅም ላይ ሊውል አይችልም። ይህ ስህተት ነው ብለው ካመኑ እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።"

In use:

> ⚠️ This transaction has already been used. If you believe this is an error, contact support.
>
> ⚠️ ይህ ግብይት ቀድሞውኑ ጥቅም ላይ ውሏል። ይህ ስህተት ነው ብለው ካመኑ የደንበኞች ድጋፍን ያነጋግሩ።

Your wording (empty = keep):

- English:
- Amharic:

## 9. Suspicious or manipulated receipt

Message `claim_rejected` (EN-29): approved. Neutral on purpose: the customer is not accused.

In use:

> ⚠️ We could not verify your payment details. Please submit the correct receipt or transaction reference, or contact support.
>
> ⚠️ የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ትክክለኛውን ደረሰኝ ወይም የግብይት ማጣቀሻ ቁጥር እንደገና ያስገቡ፣ ወይም የደንበኞች ድጋፍን ያነጋግሩ።

Your wording (empty = keep):

- English:
- Amharic:

## 10. Other

Message `claim_rejected` (EN-29): approved. The reviewer's note is never sent.

In use:

> ⚠️ We could not verify your payment details. Please submit the correct receipt or transaction reference, or contact support.
>
> ⚠️ የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ትክክለኛውን ደረሰኝ ወይም የግብይት ማጣቀሻ ቁጥር እንደገና ያስገቡ፣ ወይም የደንበኞች ድጋፍን ያነጋግሩ።

Your wording (empty = keep):

- English:
- Amharic:

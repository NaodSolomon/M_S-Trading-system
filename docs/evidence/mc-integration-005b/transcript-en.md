# English conversation transcript (SYNTHETIC, mock Telegram)

Generated from the real bot handlers with generated synthetic receipts. Times are the test clock.

**Customer:** sends `/start`

**BOT:**
```
Welcome to M_S Trading!
እንኳን ወደ M_S Trading በደህና መጡ!

Please select your preferred language.
እባክዎ የሚመርጡትን ቋንቋ ይምረጡ።
```
Buttons: [🇪🇹 አማርኛ] [English]

**Customer:** taps [English]

**BOT:**
```
Welcome to M_S Trading!

Trading Masterclass

How did you hear about our masterclass?
```
Buttons: [Influencer 2 (SYNTHETIC)] [M_S Trading]

**Customer:** types `hello`

**BOT:**
```
Sorry, I did not understand that. Please use the buttons below.

How did you hear about our masterclass?
```
Buttons: [Influencer 2 (SYNTHETIC)] [M_S Trading]

**Customer:** taps [Influencer 2 (SYNTHETIC)]

**BOT:**
```
Your enrollment fee is 3,000 ETB.
```
Buttons: [Register Now] [About the Masterclass]

**Customer:** taps [About the Masterclass]

**BOT:**
```
Trading Masterclass (SYNTHETIC)

Course details will be shared by M_S Trading.
```
Buttons: [Register Now] [Main Menu]

**Customer:** taps [Register Now]

**BOT:**
```
Your registration has been completed.

Enrollment ID: **********p62a

Enrollment fee: 3,000 ETB.

Your enrollment is pending payment verification.
```
Buttons: [Payment Information] [Submit Receipt] [Contact Support]

**Customer:** taps [Payment Information]

**BOT:**
```
Payment details will be provided by M_S Trading.

Never share your PIN, password or one-time verification code.
```
Buttons: [Submit Receipt] [Contact Support]

**Customer:** taps [Submit Receipt]

**BOT:**
```
Which payment service did you use?
```
Buttons: [CBE] [telebirr] [Cancel]

**Customer:** taps [CBE]

**BOT:**
```
Please send a screenshot or PDF of your payment receipt. If you prefer, you can enter your transaction reference manually.

Your receipt will be processed to extract payment information. Please do not send unrelated documents or secret codes.
```
Buttons: [Enter Reference Manually] [Cancel]

**Customer:** sends a synthetic screenshot whose QR disagrees with the printed reference

**BOT:**
```
Receipt received. We are reading the payment details.
```
Buttons: [Cancel]

_(receipt processor read the file: 9 permitted fields)_

**BOT:**
```
We could not read all the payment details. Please send a clearer receipt or enter the details manually.
```
Buttons: [Send Another Receipt] [Enter Reference Manually]

**Customer:** taps [Send Another Receipt]

**BOT:**
```
Please send a screenshot or PDF of your payment receipt. If you prefer, you can enter your transaction reference manually.

Your receipt will be processed to extract payment information. Please do not send unrelated documents or secret codes.
```
Buttons: [Enter Reference Manually] [Cancel]

**Customer:** sends a password-protected PDF

**BOT:**
```
Receipt received. We are reading the payment details.
```
Buttons: [Cancel]

_(receipt processor read the file: encrypted)_

**BOT:**
```
We could not open this file. Please send a supported image or an unprotected PDF within the file size limit, or enter the reference manually.
```
Buttons: [Send Another Receipt] [Enter Reference Manually]

**Customer:** taps [Send Another Receipt]

**BOT:**
```
Please send a screenshot or PDF of your payment receipt. If you prefer, you can enter your transaction reference manually.

Your receipt will be processed to extract payment information. Please do not send unrelated documents or secret codes.
```
Buttons: [Enter Reference Manually] [Cancel]

**Customer:** sends a clear synthetic screenshot

**BOT:**
```
Receipt received. We are reading the payment details.
```
Buttons: [Cancel]

_(receipt processor read the file: 8 permitted fields)_

**BOT:**
```
Please check the details we found:

Payment service: CBE

Transaction reference: FT26SYN0001A

Amount: 3,000 ETB

Paid from: ****1234
Date on receipt: 11/12/2026 10:15
Receipt status: completed

Are these details correct?
```
Buttons: [Confirm] [Edit Details] [Send Another Receipt]

**Customer:** taps [Edit Details]

**BOT:**
```
Which detail would you like to correct?
```
Buttons: [Transaction Reference] [Amount] [Send Another Receipt] [Cancel]

**Customer:** taps [Amount]

**BOT:**
```
Enter the amount shown on your receipt, in ETB (for example 3,000).
```
Buttons: [Cancel]

**Customer:** types `2,500`

**BOT:**
```
Please check the details we found:

Payment service: CBE

Transaction reference: FT26SYN0001A

Amount: 2,500 ETB

Paid from: ****1234
Date on receipt: 11/12/2026 10:15
Receipt status: completed

Are these details correct?
```
Buttons: [Confirm] [Edit Details] [Send Another Receipt]

**Customer:** taps [Confirm]

**BOT:**
```
The amount on this receipt (2,500 ETB) is different from your enrollment fee (3,000 ETB). Please check that you sent the correct receipt, or contact support.
```
Buttons: [Edit Details] [Send Another Receipt] [Contact Support]

**Customer:** taps [Edit Details]

**BOT:**
```
Which detail would you like to correct?
```
Buttons: [Transaction Reference] [Amount] [Send Another Receipt] [Cancel]

**Customer:** taps [Amount]

**BOT:**
```
Enter the amount shown on your receipt, in ETB (for example 3,000).
```
Buttons: [Cancel]

**Customer:** types `3,000`

**BOT:**
```
Please check the details we found:

Payment service: CBE

Transaction reference: FT26SYN0001A

Amount: 3,000 ETB

Paid from: ****1234
Date on receipt: 11/12/2026 10:15
Receipt status: completed

Are these details correct?
```
Buttons: [Confirm] [Edit Details] [Send Another Receipt]

**Customer:** sends `/language` mid-flow

**BOT:**
```
Welcome to M_S Trading!
እንኳን ወደ M_S Trading በደህና መጡ!

Please select your preferred language.
እባክዎ የሚመርጡትን ቋንቋ ይምረጡ።
```
Buttons: [🇪🇹 አማርኛ] [English]

**Customer:** taps [🇪🇹 አማርኛ]

**BOT:**
```
የቋንቋ ምርጫዎ ወደ አማርኛ ተቀይሯል።

እባክዎ ያገኘናቸውን ዝርዝሮች ያረጋግጡ፦

የክፍያ አገልግሎት፦ CBE

የግብይት መለያ ቁጥር፦ FT26SYN0001A

የገንዘብ መጠን፦ 3,000 ETB

የተከፈለበት ሂሳብ፦ ****1234
በደረሰኙ ላይ ያለው ቀን፦ 11/12/2026 10:15
የደረሰኙ ሁኔታ፦ completed

እነዚህ መረጃዎች ትክክል ናቸው?
```
Buttons: [አረጋግጥ] [መረጃ አስተካክል] [ሌላ ደረሰኝ ላክ]

**Customer:** sends `/language` again

**BOT:**
```
Welcome to M_S Trading!
እንኳን ወደ M_S Trading በደህና መጡ!

Please select your preferred language.
እባክዎ የሚመርጡትን ቋንቋ ይምረጡ።
```
Buttons: [🇪🇹 አማርኛ] [English]

**Customer:** taps [English]

**BOT:**
```
Your language has been updated to English.

Please check the details we found:

Payment service: CBE

Transaction reference: FT26SYN0001A

Amount: 3,000 ETB

Paid from: ****1234
Date on receipt: 11/12/2026 10:15
Receipt status: completed

Are these details correct?
```
Buttons: [Confirm] [Edit Details] [Send Another Receipt]

**Customer:** taps [Confirm]

**BOT:**
```
We have received your payment details.

Amount submitted: 3,000 ETB

Transaction reference: ********001A

Your payment is being checked. We will notify you when the review is complete.
```
Buttons: [Check Status] [Contact Support]

**Customer:** taps [Check Status]

**BOT:**
```
We have received your payment details and are waiting to confirm the transaction.
```
Buttons: [Check Status] [Contact Support]

**Admin:** approves the claim after checking a synthetic merchant credit (English admin messages)

**BOT→admin:**
```
No recorded credit with this provider+reference. Verify in the merchant statement, then use /approve_statement.
```
**Admin:** uses the statement-verified path (synthetic: there is no real statement)

**BOT→admin:**
```
Approved c_xp8n2pk9tyx6 from statement. Entitlement t_iqi8tenefidg; invite queued.
```
**BOT:**
```
Your payment has been verified. Welcome to the M_S Trading Masterclass!

Open your personal invitation and select Request to join.

Your invitation expires on 12/12/2026 12:00 (Addis Ababa time).
```
Buttons: [Join Masterclass] [Contact Support]

**Customer:** joins the test chat with the personal link (mock join request)

**Customer:** sends `/start` again

**BOT:**
```
Welcome back! Your enrollment is confirmed, and you have joined the masterclass community.
```
Buttons: [My Enrollment] [Help] [Contact Support]

**Customer:** forwards a message

**BOT:**
```
Forwarded messages are not processed. Please type your message or use the buttons.
```
Buttons: [Main Menu]

**Customer:** sends `/foo`

**BOT:**
```
Sorry, I did not understand that. Please use the buttons below.
```
Buttons: [Check Status] [Community Access] [Contact Support] [Change Language]

**Customer:** sends `/help`

**BOT:**
```
How can we help?

Register for the masterclass, submit your receipt, check your enrollment or request assistance using the options below.
```
Buttons: [Check Status] [Community Access] [Contact Support] [Change Language]

**Customer:** taps [Contact Support]

**BOT:**
```
For assistance, please contact M_S Trading through @support_synthetic.

Never share passwords, PINs or one-time codes.
```
Buttons: [Main Menu]


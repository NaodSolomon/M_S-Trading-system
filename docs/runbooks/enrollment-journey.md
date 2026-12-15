# Complete customer enrollment journey (MC-FINAL-FLOW-005)

Automated verification (`tests/e2e/enrollment-journey.test.ts`, mock Telegram, synthetic merchant device, fictional evidence) is **not** live operational acceptance: nothing here has run against real Telegram, real banks, the real channel or a real phone.

## 1. Stage status

| # | Stage | Status |
|---|---|---|
| 1-10 | Open the bot or Kmoney link, language, welcome, Register Now, introduction video, question, discount message, Complete Registration, confirmation with fee | Working before this batch; re-verified in all six combinations |
| 11-12 | Payment Information with the approved instructions **and the exact payable amount** | Amount line **added** (was missing) |
| 13-19 | CBE or Telebirr, screenshot / PDF / typed reference, extraction, claim, confirmation | Working; extraction never approves; Mistral-first with local fallback unchanged |
| 20-23 | Merchant evidence (device SMS or merchant statement), validation, review, independent approval | Working; manual approval with automatic matching off verified |
| 24-26 | Paid enrollment, allocation, revenue, Kmoney commission, customer confirmation | Working; repeated approval creates nothing twice |
| 27-33 | Channel Access button, personal link, join request, identity and entitlement check, approval, joined | Working for a private **channel** (no supergroup assumption exists in the code); terminology corrected |

## 2. Corrections made in this batch
1. Payment Information now states the exact payable amount (frozen enrollment price) in English (`Birr`) and Amharic (`ብር`), and a customer who is already paid, refunded or cancelled no longer receives a payment request (shown their status instead).
2. Customer wording says **private channel**: "Channel Access" (was "Community Access"), "joined the private masterclass channel"; `/health` says "Masterclass private channel". Amharic: የቻናል መዳረሻ, የማስተርክላሱን የግል ቻናል (developer-proposed, awaiting approval).
3. Refund and revoke replies state the real behavior: the bot revokes the entitlement and open links and declines pending requests, but **does not remove an already-admitted subscriber; a channel administrator removes them in Telegram** (the bot has no ban right and none is requested).

Everything else in the journey worked without modification, including channel admission: the code compares the join request's chat id with `MASTERCLASS_CHAT_ID` (`-1006062088429`), creates links with `creates_join_request`, and approves with `approveChatJoinRequest`; none of these depends on a supergroup.

## 3. Channel behavior (private channel `-1006062088429`)
- Entitlement is created only by an approved payment. The customer receives the personal link with the payment confirmation (or from Channel Access / `/status`).
- A link is bound to the customer's Telegram id, valid 24 hours, usable once (consumed on approval). Someone else holding it is declined; a repeated request after joining is declined; an expired link is replaced only on the customer's request ("Get New Invitation"), which revokes the old one.
- No entitlement means no invitation. Refund or `/revoke_access` revokes the entitlement and open links; later requests are declined.
- **Removing someone already in the channel is a manual channel-administrator action.** Automating it would need the bot to hold the "Ban users" right; that is not configured or implemented.

## 4. Configuration A: registration-only operation
```
PAYMENT_FLOW_ENABLED       "false"
AUTO_MATCH_CBE_ENABLED     "false"
AUTO_MATCH_TELEBIRR_ENABLED "false"
ALLOWED_TEMPLATES          ""
MERCHANT_SMS_SENDERS       ""            (capture off; nothing is needed from the phone)
PAYMENT_INSTRUCTIONS / _AM optional      (never shown while collection is off)
RECEIVING_ACCOUNTS         optional
RECEIPT_PROCESSOR_TOKEN    not needed
MASTERCLASS_CHAT_ID        "-1006062088429"  (needed only for access; no one is entitled in this mode)
MASTERCLASS_VIDEO_FILE_ID  <the file id>     MASTERCLASS_VIDEO_PUBLIC "true"
```
Customers register, watch the video, read About and get the enrollment confirmation. Payment Information, Submit Receipt and `/pay` answer "Payment is not open yet. Please do not send any money."

## 5. Configuration B: complete enrollment with manual financial approval
Only after you separately authorize it **and** the Telegram payment-platform decision (`commercial-configuration.md` section 5) and, for external OCR, the privacy checks are settled. In `wrangler.staging.jsonc` (private values from your hand-off; never committed):
```
PAYMENT_FLOW_ENABLED       "true"
PAYMENT_INSTRUCTIONS       <private text>      PAYMENT_INSTRUCTIONS_AM <private text>
RECEIVING_ACCOUNTS         "cbe:2065,telebirr:8269"
MERCHANT_SMS_SENDERS       "CBE:cbe,127:telebirr"
ALLOWED_TEMPLATES          ""                  (no genuine template is approved: see below)
AUTO_MATCH_CBE_ENABLED     "false"             AUTO_MATCH_TELEBIRR_ENABLED "false"   (keep; /automatch stays off)
MASTERCLASS_CHAT_ID        "-1006062088429"
MASTERCLASS_VIDEO_FILE_ID  <the file id>       MASTERCLASS_VIDEO_PUBLIC "true"
secret RECEIPT_PROCESSOR_TOKEN  (32+ characters, the same value in the processor's env)
```
Processor: unchanged (local OCR; `MANAGED_OCR` stays unset until the privacy authorization). **What happens to real SMS:** with no approved template, an SMS from `CBE` or `127` arrives as a review candidate (`/sms_candidates`); `/sms_accept <id> <reason>` records it as an available credit **without a receiving-account suffix**, which `/approve` refuses by design, so the approval path is `/approve_statement <claimId> <amount> <reason>` after you check the merchant statement. Structured credits with `/approve` become possible only after genuine templates are approved from real messages.
Deploy: from the staging `apps\worker` folder (the block at the top of `cloudflare-staging-deployment.md`), `npx wrangler deploy --config ".\wrangler.staging.jsonc"` (add `--secrets-file` or `wrangler secret put RECEIPT_PROCESSOR_TOKEN --config ".\wrangler.staging.jsonc"` for the secret). Rollback: set `PAYMENT_FLOW_ENABLED` back to `"false"` and redeploy; registrations and payment records are untouched.

## 6. Owner-operated acceptance checklist (live; not yet run)
Use fresh Telegram accounts (one per source) and a staging/test channel or, for the final run, the real channel with the owner's own second account.
1. Config A: `/start`, language, welcome, Register Now (video), answer, discount message, Complete Registration, confirmation; Payment Information says not open. `/health` shows Payment collection: Disabled.
2. Switch to Config B. Payment Information shows the instructions and the exact amount for each source (3,000 / 3,000 / 3,150).
3. Submit Receipt: CBE then Telebirr; a screenshot, a PDF and a typed reference; an unreadable image (expect manual entry offered).
4. Claim confirmation; `/status` says awaiting; `/pending` and `/claim <id>` show it.
5. Merchant evidence: phone sync (`/devices`), `/sms_candidates` for a real SMS, or the statement. Wrong amount and wrong account must not be approvable.
6. `/approve_statement <claimId> <amount> <reason>` (or `/approve` for a structured credit): enrollment paid; `/stats` and the dashboard show revenue; Kmoney shows 500 ETB commission, others none.
7. Customer receives the confirmation with Join; a second account opening the link is declined; the owner joins; reuse is declined.
8. After 24 hours (or by test): Get New Invitation replaces the link. `/refund` or `/revoke_access` blocks new admission; remove the member yourself in Telegram.
9. Support: both official accounts reachable from every step without losing the payment step.

## 7. Remaining blockers
Telegram payment-platform compliance decision; genuine CBE/Telebirr templates and sender ids confirmed on the real phone; merchant consent for SMS capture; external OCR privacy authorization (only if Mistral is wanted); live acceptance of the checklist above; Amharic wording approvals (Channel Access, Complete Registration, discount messages); the Kmoney affiliate code and Resend domain. **No Android or receipt-processor update is needed for this journey** (neither was changed; Worker redeploy is required).

# Conversation flow (rendered from the live message catalogue)

## English conversation

**1 Welcome (after the language choice; also for a Kmoney link, nothing else is revealed)**  (buttons: Register Now | About the Masterclass | Contact Support)

```html
✨ Welcome to <b>M_S Trading</b>!

<b>2027 The Elite Circle Masterclass</b>

🎁 <b>Special Discount for Grade 12 Students</b>

Students who did not pass the Grade 12 National Examination are eligible for an additional enrollment discount upon providing valid proof of their examination results.

To claim this discount and complete your registration, please contact:

➡️ <a href="https://t.me/M_STrading_MASTERCLASS">@M_STrading_MASTERCLASS</a>
```

**2 Register Now: the introduction video is sent, then (no Kmoney link) the neutral question**  (buttons: Bertemios | M_S Trading)

```html
📍 Before you register, how did you hear about our masterclass?
```

**3 Discount message (Kmoney link: right after the video; others: after the answer)**  (buttons: Complete Registration | Contact Support)

```html
🎉 Congratulations!

Since you joined us through Kmoney's exclusive invitation, you are eligible for a special discount of 300 Birr on your Masterclass enrollment fee.

💰 Enrollment Fee: <b><s>3,300 Birr</s> ➔ 3,000 Birr</b>
```

**3b Bertemios**

```html
🎉 Congratulations!

Since you heard about our Masterclass through Bertemios, you are eligible for a special discount of 300 Birr on your Masterclass enrollment fee.

💰 Enrollment Fee: <b><s>3,300 Birr</s> ➔ 3,000 Birr</b>
```

**3c M_S Trading**

```html
🎉 Congratulations!

Since you joined us directly through M_S Trading, you are eligible for a special discount of 150 Birr on your Masterclass enrollment fee.

💰 Enrollment Fee: <b><s>3,300 Birr</s> ➔ 3,150 Birr</b>
```

**4 Complete Registration: confirmation with the quoted fee**  (buttons: Payment Information | Submit Receipt | Contact Support)

```html
🎉 Your registration has been completed.

Enrollment ID: <code>****AB12</code>

Enrollment fee: &lt;b&gt;&lt;s&gt;3,300 Birr&lt;/s&gt; ➔ 3,000 Birr&lt;/b&gt;

Your enrollment is pending payment verification.
```

**5 Payment Information (payment collection on)**  (buttons: Submit Receipt | Contact Support)

```html
💸 &lt;the private payment instructions&gt;

💵 Amount to pay: <b>3,000 Birr</b>

⚠️ Never share your PIN, password or one-time verification code.
```

**6 Submit Receipt: which account was paid**  (buttons: CBE | telebirr | Cancel)

```html
💵 Which M_S Trading account did you send your payment to?
```

**7 Receipt or reference request**  (buttons: (screenshot, PDF or typed reference))

```html
✉️ Please send a screenshot or PDF of your payment receipt, or enter your transaction reference, transaction number or transaction ID.
```

**8 Receipt received / reference unreadable / invalid**

```html
✔️ Receipt received. We are checking your payment details.
```

**8b**

```html
⚠️ We could not read the transaction reference from your receipt. Please enter the transaction reference, transaction number or transaction ID.
```

**8c**

```html
⚠️ Please enter a valid transaction reference, transaction number or transaction ID and try again.
```

**9 Payment details received**  (buttons: Check Status | Contact Support)

```html
⌛ We have received your payment details. Your payment is being verified.
```

**10 Awaiting merchant evidence**

```html
⌛ We have received your payment details and are waiting to confirm the transaction.
```

**11 Under review**

```html
⌛ Your payment is under review. We will notify you when the review is complete.
```

**12 Amount differs**

```html
⚠️ The payment amount does not match your enrollment fee. Please contact support so we can review your payment.
```

**13 Rejected**  (buttons: Submit Receipt Again | Contact Support)

```html
⚠️ We could not verify your payment details. Please submit the correct receipt or transaction reference, or contact support.
```

**14 Payment already used**

```html
⚠️ This payment cannot be used for another enrollment. Please contact support if you believe this is a mistake.
```

**15 Payment verified: personal link to the private channel**  (buttons: Join Masterclass | Contact Support)

```html
🎉 Your payment has been verified. Welcome to <b>2027 The Elite Circle Masterclass</b>!

Open your personal invitation and select <b>Request to join</b>.

Your invitation expires on <b>17/12/2026 14:05</b> (Addis Ababa time).
```

**16 Existing / expired / renewed / unavailable invitation**  (buttons: Get New Invitation)

```html
⌛ Your previous invitation has expired. You can request a new one.
```

**17 Joined**

```html
🎉 Welcome back! Your enrollment is confirmed, and you have joined the private masterclass channel.
```

**18 Access not active (revoked or refunded)**

```html
⚠️ Your masterclass access is not active. Please contact support.
```

**19 Payment not open yet (registration-only operation)**

```html
⌛ Payment is not open yet. Please do not send any money. We will let you know here as soon as payments open.
```

**20 Registration closed**

```html
⌛ Registration is not open at the moment. Please check again later.
```


## Amharic conversation

**1 Welcome (after the language choice; also for a Kmoney link, nothing else is revealed)**  (buttons: Register Now | About the Masterclass | Contact Support)

```html
✨ እንኳን ወደ <b>M_S Trading</b> በደህና መጡ!

<b>2027 The Elite Circle Masterclass</b>

🎁 <b>ለ12ኛ ክፍል ተማሪዎች የተዘጋጀ ልዩ ቅናሽ</b>

የ12ኛ ክፍል ብሔራዊ ፈተናን ያላለፉ ተማሪዎች የፈተና ውጤታቸውን ትክክለኛ ማስረጃ ሲያቀርቡ ተጨማሪ የምዝገባ ቅናሽ ያገኛሉ።

ይህንን ቅናሽ ለማግኘት እና ምዝገባዎን ለማጠናቀቅ እባክዎ የሚከተለውን አድራሻ ያናግሩ፦

➡️ <a href="https://t.me/M_STrading_MASTERCLASS">@M_STrading_MASTERCLASS</a>
```

**2 Register Now: the introduction video is sent, then (no Kmoney link) the neutral question**  (buttons: Bertemios | M_S Trading)

```html
📍 ከመመዝገብዎ በፊት፣ ስለ ማስተርክላሳችን ከየት ሰሙ?
```

**3 Discount message (Kmoney link: right after the video; others: after the answer)**  (buttons: Complete Registration | Contact Support)

```html
🎉 እንኳን ደስ አላችሁ!

በ Kmoney ልዩ ግብዣ ስለተቀላቀሉን፣ ለማስተርክላስ (Masterclass) የምዝገባ ክፍያዎ የ300 ብር ልዩ ቅናሽ አግኝተዋል።

💰 የምዝገባ ክፍያ፦ <b><s>3,300 ብር</s> ➔ 3,000 ብር</b>
```

**3b Bertemios**

```html
🎉 እንኳን ደስ አላችሁ!

ስለ ማስተርክላሳችን (Masterclass) በ Bertemios በኩል ስለሰሙ፣ ለማስተርክላስ የምዝገባ ክፍያዎ የ300 ብር ልዩ ቅናሽ አግኝተዋል።

💰 የምዝገባ ክፍያ፦ <b><s>3,300 ብር</s> ➔ 3,000 ብር</b>
```

**3c M_S Trading**

```html
🎉 እንኳን ደስ አላችሁ!

በቀጥታ በ M_S Trading በኩል ስለተቀላቀሉን፣ ለማስተርክላስ (Masterclass) የምዝገባ ክፍያዎ የ150 ብር ልዩ ቅናሽ አግኝተዋል።

💰 የምዝገባ ክፍያ፦ <b><s>3,300 ብር</s> ➔ 3,150 ብር</b>
```

**4 Complete Registration: confirmation with the quoted fee**  (buttons: Payment Information | Submit Receipt | Contact Support)

```html
🎉 ምዝገባዎ ተጠናቋል።

የምዝገባ መለያ (Enrollment ID)፦ <code>****AB12</code>

የምዝገባ ክፍያ፦ &lt;b&gt;&lt;s&gt;3,300 Birr&lt;/s&gt; ➔ 3,000 Birr&lt;/b&gt;

ምዝገባዎ የክፍያ ማረጋገጫ በመጠባበቅ ላይ ነው።
```

**5 Payment Information (payment collection on)**  (buttons: Submit Receipt | Contact Support)

```html
💸 &lt;the private payment instructions&gt;

💵 የሚከፍሉት መጠን፦ <b>3,000 ብር</b>

⚠️ የይለፍ ቃልዎን (Password)፣ ፒን (PIN) ወይም የአንድ ጊዜ የማረጋገጫ ኮድዎን (OTP) ለማንም አያጋሩ።
```

**6 Submit Receipt: which account was paid**  (buttons: CBE | telebirr | Cancel)

```html
💵 ክፍያዎን የላኩት ወደ የትኛው የ M_S Trading ሂሳብ ነው?
```

**7 Receipt or reference request**  (buttons: (screenshot, PDF or typed reference))

```html
✉️ እባክዎ የክፍያ ደረሰኝዎን ቅጽበታዊ ገጽ እይታ (Screenshot) ወይም PDF ይላኩ፣ ወይም የግብይት ማጣቀሻ ቁጥርዎን (Transaction reference / Transaction number / Transaction ID) ያስገቡ።
```

**8 Receipt received / reference unreadable / invalid**

```html
✔️ ደረሰኝዎ ደርሶናል። የክፍያ ዝርዝርዎን እያረጋገጥን ነው።
```

**8b**

```html
⚠️ ከደረሰኝዎ ላይ የግብይት ማጣቀሻ ቁጥሩን (Transaction reference) ማንበብ አልቻልንም። እባክዎ የግብይት ማጣቀሻ ቁጥርዎን (Transaction reference / Transaction number / Transaction ID) በጽሑፍ ያስገቡ።
```

**8c**

```html
⚠️ እባክዎ ትክክለኛ የግብይት ማጣቀሻ ቁጥር (Transaction reference / Transaction number / Transaction ID) ያስገቡና እንደገና ይሞክሩ።
```

**9 Payment details received**  (buttons: Check Status | Contact Support)

```html
⌛ የክፍያ ዝርዝርዎ ደርሶናል። ክፍያዎ እየተረጋገጠ ነው።
```

**10 Awaiting merchant evidence**

```html
⌛ የክፍያ ዝርዝርዎ ደርሶናል፤ ግብይቱን ለማረጋገጥ እየጠበቅን ነው።
```

**11 Under review**

```html
⌛ ክፍያዎ በመገምገም ላይ ነው። ግምገማው ሲጠናቀቅ እናሳውቅዎታለን።
```

**12 Amount differs**

```html
⚠️ የተከፈለው የገንዘብ መጠን ከምዝገባ ክፍያዎ ጋር አይመሳሰልም። ክፍያዎን እንድንገመግም እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።
```

**13 Rejected**  (buttons: Submit Receipt Again | Contact Support)

```html
⚠️ የክፍያ ዝርዝርዎን ማረጋገጥ አልቻልንም። እባክዎ ትክክለኛውን ደረሰኝ ወይም የግብይት ማጣቀሻ ቁጥር እንደገና ያስገቡ፣ ወይም የደንበኞች ድጋፍን ያነጋግሩ።
```

**14 Payment already used**

```html
⚠️ ይህ ክፍያ ለሌላ ምዝገባ ጥቅም ላይ ሊውል አይችልም። ይህ ስህተት ነው ብለው ካመኑ እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።
```

**15 Payment verified: personal link to the private channel**  (buttons: Join Masterclass | Contact Support)

```html
🎉 ክፍያዎ ተረጋግጧል። እንኳን ወደ <b>2027 The Elite Circle Masterclass</b> በደህና መጡ!

የግል መጋበዣዎን ይክፈቱና «Request to join» የሚለውን ይምረጡ።

መጋበዣዎ በ <b>17/12/2026 14:05</b> (በአዲስ አበባ ሰዓት አቆጣጠር) ያበቃል።
```

**16 Existing / expired / renewed / unavailable invitation**  (buttons: Get New Invitation)

```html
⌛ የቀድሞ መጋበዣዎ ጊዜው አልፎበታል። አዲስ መጋበዣ መጠየቅ ይችላሉ።
```

**17 Joined**

```html
🎉 እንኳን በደህና ተመለሱ! ምዝገባዎ ተረጋግጧል፣ የማስተርክላሱን የግል ቻናልም ተቀላቅለዋል።
```

**18 Access not active (revoked or refunded)**

```html
⚠️ የማስተርክላስ መዳረሻዎ (Access) አሁን ንቁ አይደለም። እባክዎ የደንበኞች ድጋፍን ያነጋግሩ።
```

**19 Payment not open yet (registration-only operation)**

```html
⌛ ክፍያ ገና አልተከፈተም። እባክዎ ምንም ገንዘብ አይላኩ። ክፍያ እንደተከፈተ በዚሁ ቦት እናሳውቅዎታለን።
```

**20 Registration closed**

```html
⌛ ምዝገባ በአሁኑ ጊዜ ክፍት አይደለም። እባክዎ ቆይተው እንደገና ይሞክሩ።
```


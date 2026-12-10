# Client discovery questionnaire
## Confirmed scope
- One trading masterclass, one affiliate creator, one private Telegram group or channel (type to confirm).
- Regular enrollment: 3,300 ETB. Creator-referral enrollment: 3,000 ETB (300 ETB discount).
- Only Commercial Bank of Ethiopia (CBE) and Telebirr. CBE transfer channels and actual SMS formats are still to be confirmed.
- Desired flow: receipt screenshot -> reference and amount extraction -> merchant incoming SMS reconciliation -> identity-bound Telegram access.
- Affiliate report about every six hours; exact start, end, metrics and recipient to confirm.
- Target: development complete Sunday, 13 Dec 2026; client acceptance testing Monday, 14 Dec; launch Tuesday, 15 Dec. Quotation target: 30,000 ETB; commercial agreement not yet confirmed.

P0 = blocking; P1 = operational decision. Do not place secrets or raw financial records in this file.

## A. Campaign and enrollment rules
### Q01 [P0] What is the exact masterclass name, organizer name and public support contact to display?
Answer: TBD

### Q02 [P0] Confirm registration opening and closing date/time in Addis Ababa time (UTC+3), and the exact Tuesday launch time. Can late payments be accepted?
Answer: TBD

### Q03 [P0] Is access to a private group, a private channel, or both? Provide the exact chat type and who owns it. Scope assumes one chat only.
Answer: TBD

### Q04 [P0] Is 3,300 ETB the final direct price and 3,000 ETB the final referral price, including any transfer charges? Must the merchant receive the exact amount?
Answer: TBD

### Q05 [P0] Who qualifies for the 300 ETB discount: anyone using the creator link, or only a defined audience? If a direct user later uses it, when may attribution change?
Answer: TBD

### Q06 [P1] May one Telegram account buy access for another person or purchase more than one seat? If so, describe how ownership should be verified.
Answer: TBD

### Q07 [P1] Which registration details are strictly necessary: Telegram ID only, name, phone, email, or another field? Which languages are needed (Amharic/English)?
Answer: TBD

### Q08 [P1] What happens after the masterclass ends: permanent access, expiry on a date, or manual removal? Can paid participants rejoin after leaving?
Answer: TBD


## B. CBE receiving account and receipt evidence
### Q09 [P0] Which CBE receiving product is used: CBE bank account via CBE Mobile, branch/ATM/interbank transfer, or CBE Birr wallet? Confirm which are in scope; do not assume CBE Birr is included.
Answer: TBD

### Q10 [P0] How many CBE receiving accounts will be used? Provide the authorized account name and number privately to the developer, not in this form or GitHub.
Answer: TBD

### Q11 [P0] Does every supported CBE transfer produce an incoming credit SMS on the merchant device? Which sender IDs or numbers appear?
Answer: TBD

### Q12 [P0] Supply at least three genuine matched pairs per supported CBE transfer channel: customer receipt screenshot and corresponding merchant incoming SMS, ideally including 3,000 and 3,300 ETB where available.
Answer: TBD

### Q13 [P0] In each pair, is the transaction reference identical on both sides? If different, what documented common identifier can be matched?
Answer: TBD

### Q14 [P0] Which fields appear in the incoming SMS: credited amount, currency, reference, transaction time, payer identity, account suffix, balance, direction and success status?
Answer: TBD

### Q15 [P1] Provide redacted examples of debit, failed, reversed, pending or duplicate notifications if available. If not, mark unavailable; do not fabricate evidence.
Answer: TBD

### Q16 [P0] Can an authorized merchant independently confirm a CBE credit in the bank app or statement for manual review? Who performs this and how quickly?
Answer: TBD


## C. Telebirr receiving wallet and receipt evidence
### Q17 [P0] Is the receiving wallet personal or merchant/business Telebirr? Is accepting commercial masterclass payments permitted for that wallet?
Answer: TBD

### Q18 [P0] How many receiving wallets are used? Share the authorized registered number and wallet/account name via a private approved channel.
Answer: TBD

### Q19 [P0] Does Telebirr send an incoming-credit SMS for every payment method you intend to accept? Is any payment notification delivered only in the app?
Answer: TBD

### Q20 [P0] Supply at least three genuine matched Telebirr receipt/SMS pairs, including 3,000 and 3,300 ETB where available, covering each intended transfer channel.
Answer: TBD

### Q21 [P0] Does the receipt transaction ID exactly match the incoming SMS ID? Identify any prefix, case, punctuation or leading-zero differences using real samples.
Answer: TBD

### Q22 [P0] Which merchant SMS sender IDs, currency, credit amount, reference, payer information and time fields are present? Is the receiving wallet identifiable?
Answer: TBD

### Q23 [P1] Provide available examples of failed, debit, reversal, pending and repeated notifications. Is a reversal notified separately?
Answer: TBD

### Q24 [P0] Can the authorized merchant confirm the Telebirr transaction independently in their wallet history for disputed or incomplete matches?
Answer: TBD


## D. Merchant receiver device and permissions
### Q25 [P0] What is the exact phone manufacturer, model, Android version, and OS build? Is it a dedicated business Android or a personal phone?
Answer: TBD

### Q26 [P0] Do both receiving accounts send SMS to SIMs installed in this Android? If dual SIM, identify which SIM receives each provider, without publishing full numbers.
Answer: TBD

### Q27 [P0] Does the merchant own and control the phone and authorize an app to process only designated incoming payment messages? Obtain explicit consent.
Answer: TBD

### Q28 [P0] Can the merchant install and test a signed private APK using an authorized installation method? Does the OS/installer actually grant RECEIVE_SMS?
Answer: TBD

### Q29 [P0] Will the device be powered, online and accessible during registration? Who can restart it, restore connectivity, and monitor the health indicator?
Answer: TBD

### Q30 [P1] Is receiving only new payment messages after activation sufficient? If not, what authorized manual process will reconcile earlier payments without broad inbox scraping?
Answer: TBD

### Q31 [P1] What is the fallback when the phone is unavailable, a permission is revoked, a SIM changes, or SMS arrives late? Name the responsible reviewer.
Answer: TBD

### Q32 [P1] Who holds the device and signing credentials after handover? Who can revoke device access or enroll a replacement phone?
Answer: TBD


## E. Matching, fraud and payment exceptions
### Q33 [P0] Will the customer be asked to confirm or manually enter the transaction reference and amount when screenshot extraction is uncertain?
Answer: TBD

### Q34 [P0] How can the system associate a genuine transfer with the actual registrant, rather than the first person who copies a valid receipt? Is a documented payer identifier available on both sides, or is merchant review required?
Answer: TBD

### Q35 [P0] Should an exact provider, merchant account, reference, currency, incoming-credit status, expected amount and permitted time window be required for automatic matching?
Answer: TBD

### Q36 [P0] What payment time window is valid? How long can a payment remain pending for a delayed SMS, and what happens after that time?
Answer: TBD

### Q37 [P0] How are underpayments, overpayments, split payments, duplicate claims, old receipts and reversals resolved? Who may override a match and on what evidence?
Answer: TBD

### Q38 [P0] Who can verify ambiguous references or masked recipient data against the actual merchant account before access is granted?
Answer: TBD

### Q39 [P1] What happens if a paid participant sends the wrong screenshot, loses access to Telegram, or pays using another person’s account?
Answer: TBD

### Q40 [P0] What is the cancellation/refund policy? Who authorizes refunds outside the system and decides whether to revoke access? No automated refund execution in MVP.
Answer: TBD


## F. Telegram access and operational control
### Q41 [P0] Who owns the dedicated Telegram bot and will create it in BotFather? Deliver its token using a secure secret channel only.
Answer: TBD

### Q42 [P0] Who can add the bot as administrator in the private destination chat, with invite/join-request and member-status permissions as needed?
Answer: TBD

### Q43 [P0] Can existing uncontrolled invite links be reviewed/revoked by the chat owner, and can manual admissions be restricted or logged?
Answer: TBD

### Q44 [P0] Provide authorized admin numeric Telegram user IDs and role assignments. Who is permitted to review, approve, reject, pause and export?
Answer: TBD

### Q45 [P0] How long should a unique invitation remain valid? If it expires or is forwarded, should the eligible user receive a replacement after identity checks?
Answer: TBD

### Q46 [P1] What should a non-paying, refunded, already-joined, or previously removed account see when it requests admission?
Answer: TBD

### Q47 [P0] What is the approved enrollment/payment arrangement under Telegram’s digital-goods rules? If bank-transfer checkout cannot be used for this sale, will the client accept Stars or a genuinely independent permitted enrollment flow?
Answer: TBD

### Q48 [P1] Does the client want an external enrollment page, or only Telegram for access and support? Confirm the design only after the policy gate is cleared.
Answer: TBD


## G. Affiliate reporting and notifications
### Q49 [P0] What is the creator’s display name, affiliate code and numeric Telegram user ID? Will the creator start the reporting bot before launch?
Answer: TBD

### Q50 [P0] Confirm whether the six-hour report should use 00:00, 06:00, 12:00 and 18:00 Addis Ababa time, or another schedule; specify campaign start and stop dates.
Answer: TBD

### Q51 [P0] Which metrics may the creator see: referred registrations, payments confirmed, actual joins, period totals and cumulative totals? Should revenue or discounts be included?
Answer: TBD

### Q52 [P1] Is the creator entitled to commission? If yes, specify rate/base, when it is earned, refund treatment, payout responsibility and whether commission calculation is in scope.
Answer: TBD

### Q53 [P0] Should reports go to a private direct chat, a dedicated private report group, or both? Who can access the reports?
Answer: TBD

### Q54 [P1] Should the bot send an end-of-campaign final report? Who receives an alert if a scheduled report fails?
Answer: TBD

### Q55 [P1] Which participant notifications are required: registration, pending payment, confirmed payment, rejected receipt, expired link and support instructions?
Answer: TBD

### Q56 [P1] What language and tone should the affiliate reports and participant messages use? Who approves the final copy?
Answer: TBD


## H. Privacy, deployment, acceptance and commercial terms
### Q57 [P0] Who is the legal business/controller responsible for participant data and merchant SMS, and who approves the privacy notice and applicable payment/platform compliance?
Answer: TBD

### Q58 [P0] What retention periods apply separately to screenshots, extracted payment data, enrollment records, device queue, reports and audit events? Who handles deletion and disputes?
Answer: TBD

### Q59 [P0] May screenshots be processed on the participant device without permanent storage? If reviewer evidence is needed, what private storage and access policy is approved?
Answer: TBD

### Q60 [P0] How many registrations, payment claims and peak submissions per hour are expected? Is the client willing to approve paid capacity/API fallback if free limits fail?
Answer: TBD

### Q61 [P0] Who owns the private GitHub repo, Cloudflare account, bot, Android signing key and production data after payment/handover? Who may deploy?
Answer: TBD

### Q62 [P0] Who signs off on acceptance on Monday? Can the client provide a real Android, iPhone test user, two bank payment samples and a private test chat before Friday?
Answer: TBD

### Q63 [P0] Confirm 30,000 ETB fixed scope, advance/final payment, deadline dependencies, third-party fees, warranty, launch support and ownership handover. Is 2,500 ETB/month maintenance accepted or excluded?
Answer: TBD

### Q64 [P0] If automatic SMS matching or policy approval fails, which fallback is approved: manual statement verification, sanctioned verification API with separate cost, Stars, or postpone the affected flow?
Answer: TBD


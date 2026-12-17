# Release 022: founder acceptance checklist (staging)

Do these checks on staging after the deployment runbook (`docs/runbooks/integrated-release-022-staging.md`). Tick each box only when you have seen the result yourself. Use small test amounts and your own test Telegram accounts.

## Before you start

- [ ] The D1 backup from runbook step 1 exists.
- [ ] Migrations 0016 and 0017 show as applied (`wrangler d1 migrations list`).
- [ ] `DASHBOARD_ROLES` includes your owner id and at least one `reviewer` id.
- [ ] `PDF_RECEIPT_ENABLED` is absent, so it is off.

## 1. Dashboard Support section

- [ ] As owner, the menu shows **Support** and **Support tickets**. Support shows "Manual CBE verification: OFF" and a green "Live · refreshed …" that updates every few seconds.
- [ ] Signed in as a `reviewer`: only Support is visible, with no analytics pages and no ON/OFF button.
- [ ] Signed in as a `viewer`: there is no Support page.
- [ ] With your internet briefly off, the pill turns red ("Stale"). With it back on, it turns green again.
- [ ] The phone pill says "in contact" and has no "SMS permission missing".

## 2. Manual CBE (switch ON)

- [ ] Press **Switch manual CBE ON** and confirm.
- [ ] Customer A (Kmoney link, English) pays 3,000 ETB by CBE and types the FT reference. The bot answers once: "Your payment is awaiting manual verification…". It sends no other "verifying" message.
- [ ] Customer B (Bertemios, Amharic) sends a CBE screenshot. They get the same notice in Amharic, once.
- [ ] Both cases appear in the CBE manual queue, oldest first. The waiting time ticks, and after 2 minutes the status reads "Waiting for merchant evidence".
- [ ] Wait more than 5 minutes. The row turns high priority, and you get one owner alert in Telegram. Nothing is sent to the customer.
- [ ] Open case A:
  1. Take it.
  2. On the merchant SMS row press **View text**, then **Open official receipt**. It opens the CBE page in a new tab.
  3. Press **Reserve for this case**.
  4. Type the values from the official receipt or statement (FT reference, amount credited, account last 4, status, time), tick the confirmation and press **Verify payment**.
- [ ] Customer A receives exactly one invitation, with no stale "may take 2 minutes" after it. They can join the group.
- [ ] The used SMS now shows "Used (read-only)" in the Merchant SMS tab.
- [ ] A second browser signed in as another reviewer cannot take case B while you hold it.
- [ ] Case B: enter a deliberately wrong amount, then press Verify. It is refused, and nothing is approved.
- [ ] Case B: press **Request clearer receipt or reference**. The customer gets the request, can send again at once, and the case keeps its original waiting time.
- [ ] Kmoney: exactly one commission for customer A (check `/report` or the Financial page). No commission for Bertemios.

## 3. Payment not found and the 24-hour rule (optional, slow)

- [ ] On a case with no payment, press **Reject: payment not found** and confirm that the sources are healthy. The customer is told, and is told not to pay again.
- [ ] The same customer submits again within 24 hours. They are told when they can resubmit, and no new case appears.

## 4. Telebirr (receiver and stale-notice fix)

- [ ] Pay by telebirr and type the transaction number. The invitation arrives, with no "may take 2 minutes" message after it.
- [ ] Repeat with a screenshot instead of typing. Same result.
- [ ] Before paying: `/devices` shows **capture ready** and the telebirr link active for your one merchant phone. Revoke any other device ids.
- [ ] After paying, `/devices` shows the counters rising: SMS seen, captured, then the uploads row (queued, sent, accepted), then server accepted. If "while capture was off" rose instead, capture was off.

## 5. PDF receipts (off)

- [ ] Send any PDF as the receipt (English, then Amharic). The bot replies "PDF receipts are currently not supported…" in that language, and you can then send a screenshot or type the reference.
- [ ] The receipt prompt no longer mentions PDF.

## 6. Switch OFF

- [ ] Press **Switch manual CBE OFF**. The confirmation shows how many cases are still open. Open cases stay in the queue until you decide them.

## Not part of this acceptance

- **App 0.5.0 on the phone.** The APK could not be built on the agent's PC (no Android SDK). Build it with your usual setup (`./gradlew :parser:test :app:assembleProductionDebug`), sign it like 0.4.0 and install it over 0.4.0 without uninstalling. Then repeat section 4. With 0.4.0 still installed, the server-side counters still work; the phone-side ones need 0.5.0.

- CBE automatic retrieval through the browser. It stays off until CBE's written authorization and the VPS probe pass.
- Gmail sending. Do it only after the OAuth steps in `docs/runbooks/gmail-email-022.md`; first test with your own address as the test recipient.
- Proposed Amharic wording, P-022-01 to P-022-09. A native speaker should review it before customers see it widely.

Accepted by: ____________________  Date: ____________

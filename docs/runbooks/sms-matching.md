# Backend amount / date / payer-name matching of merchant SMS (MC-FINAL-SMS-006)

Backend only. No customer message, button, flow, Android code, dashboard screen or administrator command syntax changed. Android and the receipt processor need no update.

## What it does
An authorized merchant SMS (sender `CBE` or `127`, from the paired phone) is stored as a **review candidate** (as before). New: its fields are parsed from the genuine structure, and any waiting claim of the same provider is compared with it on **amount, date and payer name**. The result (unique, multiple, conflicting, missing, none) is an audit row (`sms_match`) and one administrator alert, and appears as a line in `/claim <id>`. **It changes no claim, creates no credit, allocates nothing, recognizes no revenue, creates no commission and grants no access.** Approval is still `/approve_statement <claimId> <amount> <reason>` after you check the merchant statement.

## Parsing
- **CBE** (`CBE`): principal amount after "You have received ETB"; payer name = the parenthesised name; payer account suffix and receiving account suffix from the masked numbers; the balance, the receipt link and the feedback link are ignored and never fetched. The SMS prints no date and no FT reference: the **phone's SMS reception time (Addis Ababa date)** is the provisional date, and no reference is invented. Such a candidate stays in review state (`reference_missing_or_ambiguous`) and `/sms_accept` refuses it: the statement path is the way to pay it.
- **Telebirr** (`127`): principal amount, payer name, payer phone suffix, printed transaction date (day-first; a day/month reading that cannot be told apart is flagged, and the phone's reception date anchors it when possible), the transaction number (kept for duplicate detection, not required to match). The E-Money balance and the extra numeric field are ignored. No receiving account is inferred from the sender id.
- The parsers follow the structure described by the founder with sanitized fictional fixtures; **the exact genuine strings must be confirmed against real messages** (labels, punctuation and date format may differ). A message that does not parse leaves fields empty and the candidate in review.

## Matching rules
Amount: SMS principal = receipt principal = frozen enrollment price, in integer minor units. Date: Addis calendar date; a CBE reception just after midnight for the previous day's receipt is *uncertain*. Name: normalized (case, spaces, punctuation, Unicode) and then **identical**; abbreviations, reordering, other transliterations and the Telegram profile name are never used. Provider and incoming direction must agree; a printed receiving account must equal the configured suffix (`cbe:2065`).
Outcomes: **unique** (one candidate, no competing claim) / **multiple** (several candidates, or another open claim fits the same SMS) / **conflicting** (same amount, but date, name or receiving account differ) / **missing** (a needed field is absent or uncertain) / **none**. Only *unique* says "a candidate agrees"; it is still not ownership or approval.

## Receipt side and its limit
The receipt result may now carry an optional `payerName` (Worker schema, additive). The deployed receipt processor (007F) does **not** send a name, so until a separately approved processor update extracts it, receipt-side name evidence is absent and every claim resolves to *missing* (manual review). Nothing in the customer's steps asks for it. The name is kept only in the receipt job result (retention 7 days); no migration was needed.

## Configuration
`MERCHANT_SMS_SENDERS=CBE:cbe,127:telebirr`, `RECEIVING_ACCOUNTS=cbe:2065,telebirr:8269`; automatic matching stays off. **`ALLOWED_TEMPLATES`** is unchanged and empty: it lists the *phone-side* structured templates (`synthetic-cbe-v1`, `synthetic-telebirr-v1`, test only); the backend parsers here are not gated by it and need no entry. Deploy the Worker only.

# Telebirr: matching by transaction reference (MC-TELEBIRR-DEMO-007)

**Parser (sanitized fixture, exact text and line breaks, also with CRLF):** reference `QAREF001` (the printed `QA-REF-001`; hyphens in a printed number are dropped only here), principal amount 3,000.00 ETB (never the E-Money balance), payer name `QA Sample Payer`, payer phone suffix `0001`, transaction time `15/12/2026 19:58:21`, incoming, Telebirr. The unidentified number `100209` and the balance are ignored; no receiving account is invented. Fixed on the way: an SMS-derived Telebirr candidate carried no currency, so `/sms_accept` failed with a misleading message; it is now ETB.

**Reference matching:** for a Telebirr claim the transaction reference is the primary key. The backend looks for a waiting merchant SMS candidate with that reference, in either arrival order (SMS first, claim later: checked at claim submission; claim first, SMS later: checked when the SMS arrives) and for older retained SMS. It needs no receipt payer name. It checks provider, incoming direction, the exact principal amount against the frozen price (and the receipt amount when one was read); a printed date or payer name that **differs** blocks it, an absent one does not. Outcomes: unique / multiple (another open claim uses the same reference) / conflicting (different amount, date, name, or the reference is already allocated or reversed) / none (the amount-date-name method of the previous section is used instead). The same SMS delivered twice counts once. Matching is advisory: an audit row, one administrator alert, and a line in `/claim`. It never moves a claim.

**Can `/approve` be used? Not yet.** A Telebirr SMS prints no receiving account, the `devices` table holds only a label and a key (no account association) and the sender id `127` says nothing about which Telebirr account was paid, so nothing independently ties this phone to `telebirr:8269`. `/sms_accept` records an available credit with no account, the claim goes to review, and `/approve` refuses it (by design). **Payment is `/approve_statement <claimId> 3000 <reason>` after you see the transaction in the Telebirr merchant statement.** To allow `/approve` later, the phone/device would have to be associated with the account by a deliberate owner decision (for example an approved phone-side template that carries the receiving number); that was not built or assumed.

**Receipt processor:** needs no change. The text extractor returns the Telebirr transaction number for text-layer PDFs and OCR text (`DL…` style, alphanumeric, 6-32); a printed reference containing hyphens is not accepted from a receipt (existing strict rule), so the customer types it, which the bot already offers. Not verified on genuine receipts or with genuine OCR. No paid Mistral call was made.

## Minimal controlled demonstration (Telebirr only; payment collection on, automatic matching off)
Worker variables (private values from your hand-off): `PAYMENT_FLOW_ENABLED=true`; `PAYMENT_INSTRUCTIONS` and `_AM` with the Telebirr details; `RECEIVING_ACCOUNTS=telebirr:8269` (plus `cbe:2065` if kept); `MERCHANT_SMS_SENDERS=127:telebirr`; `ALLOWED_TEMPLATES=""`; `AUTO_MATCH_CBE_ENABLED=false`, `AUTO_MATCH_TELEBIRR_ENABLED=false`; `MASTERCLASS_CHAT_ID=-1006062088429`; secret `RECEIPT_PROCESSOR_TOKEN`. The customer screens are unchanged and still offer CBE: tell demo customers to choose Telebirr.
1. Phone: installed, paired (`/paircode`), SMS permission and consent on, `/devices` shows it.
2. Customer registers (Telebirr is chosen later) and pays the exact amount to the Telebirr number.
3. Customer submits the screenshot, the PDF or types the transaction number.
4. Merchant phone syncs the SMS: an administrator alert "Telebirr SMS candidate … same transaction number and the exact amount" (`/claim <id>` shows "SMS match by transaction reference (unique …)").
5. Check the transaction in the Telebirr merchant statement (amount, number, payer).
6. `/approve_statement <claimId> <amount ETB> <reason>`; the customer receives the payment confirmation and the personal channel link; `/stats` and the dashboard show the revenue and the Kmoney commission.
7. Repeat with a second account to show that the same transaction number cannot pay twice.
Automated tests are not live acceptance; steps 1-7 are the live check.

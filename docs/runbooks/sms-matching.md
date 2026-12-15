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

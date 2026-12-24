# Payment system diagnostics: where did a payment stop?

Written for: the founder or operator looking at a payment that was not verified. Everything here is read-only.
The commands print states, counts, record ids and reason codes. They do not print SMS text, receipt content, names,
account numbers or tokens. Queries that would show a transaction reference say so.

## 1. Two Telegram commands first (administrator)

* `/health`: the two "Automatic ... verification" lines now state the **effective** policy:
  * `Enabled`: claims are accepted and can be approved.
  * `Disabled (<reason>)`: every claim for that provider is refused at submission. Reasons:
    `switched off at runtime: send /automatch on` (stored in the database; survives deployments; overrides the flags),
    `AUTO_MATCH_<PROVIDER>_ENABLED is not "true" in the deployed Worker`, `REFERENCE_REDEMPTION is not "true" ...`,
    `PAYMENT_FLOW_ENABLED is not "true"`.
  * `Enabled, NOT READY (<reason>)`: claims are accepted but none can be approved until the reason is fixed:
    `ALLOWED_TEMPLATES lacks cbe-receipt-v1` / `backend-sms-v1`, `no paired merchant phone: /paircode`,
    `the merchant phone is not linked to the telebirr account: /associate`, `the receipt processor is not polling`,
    `RECEIVING_ACCOUNTS has no ...`, `MERCHANT_SMS_SENDERS has no ...`.
  * `Connected devices` counts phones that contacted the server in the last 30 minutes. `0` does **not** mean unpaired.
* `/diagnose`: the pipeline for the last 24 hours, one numbered line per stage, then the last events. Read it top to
  bottom; the first line that shows nothing (or a reason) is where payments stop.

| `/diagnose` line | Healthy | If not |
|---|---|---|
| 1 Policy | `Enabled` for the provider | see `/health` reasons above |
| 2 Merchant phones | `active`, last contact minutes ago, `SMS permission yes`, `waiting on phone 0` | "no status report yet": open the app, **Sync now**. `SMS permission NO`: grant it. `waiting on phone` above 0: the phone cannot reach the server |
| 3 Merchant SMS received by the server | `telebirr extracted accepted N`, `cbe ... pending/accepted` | Nothing here although the customer paid: the SMS never left the phone (section 3). `extracted pending` for telebirr: phone not linked (`/associate`). `review`: the text did not parse |
| 4 CBE official receipts | `enriched/corroborated` | `pending`: processor not reading (is `CBE_RECEIPT_ENRICHMENT=on`?). `failed unreadable`/`unsupported`: the receipt page could not be read. `enriched/conflict` or `incomplete ...`: the reason codes follow |
| 5 Merchant credits | `<provider> available <template>` then `allocated` | none: stages 3-4 did not produce one |
| 6 Customer receipts read | `done` | `failed timeout`: over 60 s. Processor "last polled" old: the processor is down |
| 7 Claims refused at submission | none | `verification_unavailable`: line 1 was Disabled at that moment |
| 8 Claims | `approved` | `rejected <reason>`: table below |
| 9 Allocations, invitations | equal numbers, invitations `sent` | `failed`/`pending` invitations: channel id or bot rights (`/retry <outboxId>`) |

## 2. Reason codes on a rejected claim (`/claim <claimId>` or line 8)

| Code | Meaning | What to do |
|---|---|---|
| `verification_timeout` | No merchant evidence for that reference within 60 s | Check lines 2-5: did the merchant SMS arrive and become a credit? The customer can submit again |
| `amount_mismatch` | The merchant received an amount other than the enrollment price | Genuine under/overpayment: refund or settle outside the system |
| `wrong_or_unknown_account` | CBE: money went to another account. Telebirr: phone not linked, link or phone revoked | `/associate`, or check the account |
| `unverified_template` | `ALLOWED_TEMPLATES` lacks the template | Fix the configuration and redeploy |
| `credit_allocated` | The reference already paid for an enrollment | Nothing: correct refusal |
| `credit_reversed` | The bank reversed the credit | Nothing |
| `competing_claim` | Two customers submitted one reference at the same moment | The payer submits again |
| `conflicting_evidence` | Two official receipts carry the same reference | Check the merchant statement |
| `receipt_total_out_of_tolerance`, `receipt_principal_mismatch`, `receipt_status_not_completed` | The customer's own receipt contradicts the payment | The customer sends the right receipt or types the reference |
| `outside_payment_window` | The merchant payment's time is not inside the enrollment's window: from 1 h before the enrollment was created (registration) to `PAYMENT_WINDOW_HOURS` (72) + 1 h after it. The window starts at registration, not at the payment | Support decision |
| `auto_match_disabled` | Verification was switched off while the claim waited | `/automatch on`, the customer submits again |

## 3. The phone: what each word and number means (app 0.5.6 and later)

**Start with Payment history on the phone.** It lists every payment message the app captured, newest first, with how far it
got. Opening it asks the server once for the current state. Only the server can make a line say "confirmed" or "verified".

| State on the phone | What is known | What to do |
|---|---|---|
| `Captured · waiting to upload`, `Uploading now` | Stored on the phone, not yet on the server | Check the phone's internet. It uploads by itself |
| `Received by the server · awaiting verification` | The server has the message; for CBE the official receipt is not read yet. The amount shown is what the SMS says | Section 1, line 4, if it stays like this |
| `Payment confirmed · no customer matched yet` | The money's evidence is recorded; no customer has claimed it | Nothing, or help the customer submit |
| `Verified · matched to a customer` | A customer's payment was approved against it | Nothing |
| `Unclear message · admin notified` | It has an amount but not clearly an incoming payment. The text stayed on the phone | Check the merchant statement |
| `Already on the server (duplicate)` | The server already had it; nothing was counted twice | Nothing |
| `Refused by the server: <reason>` | Final: the server will not take it again | Check the payment in the merchant statement |
| `Not sent: <reason>` | It did not reach the server | **Recover missed payment messages**, then check the statement |
| `Not accepted after review`, `Payment reversed` | A person declined it / the server recorded a reversal | Nothing |

An empty list means that no payment message reached the app. Messages older than 60 days leave the list.

**The totals.** They only grow, and start again with a new pairing. The same words are used on the phone, in the diagnostic
export ("Counter meanings") and in `/devices`.

| Total | Counts |
|---|---|
| SMS seen | Every SMS Android gave the app, from any sender = captured + unclear + not forwarded |
| Payment messages captured | From an authorized sender (`CBE`, `127`), reads as an incoming payment, capture allowed |
| Unclear | From an authorized sender, with an amount, but not clearly incoming |
| Not forwarded | Other senders + not an incoming payment (codes, outgoing payments) + payments while capture was off |
| Queued | Captured + unclear + found by inbox recovery, minus what could not be stored |
| Upload attempts | Re-sends count again. **Not deliveries** |
| Accepted / duplicate / refused | The server's answers. Accepted is a payment *candidate*, not a verified payment |
| Waiting to upload | The queue right now, not a total |
| Could not be stored | Queue full or a storage failure. Use **Recover missed payment messages** |
| Legacy counters ("recognised", "notifications recognised") | Message templates inside old apps. None are installed, so **0 is normal** and says nothing about payments |

A phone paired before app 0.5.1 (the merchant phone of December 2026) says so under "About these totals": its SMS totals
can include an older pairing, and its upload totals began with app 0.5.0, so "captured" can be larger than "queued" without anything being lost.
In `/devices`, "last merchant credit from this phone" is the newest credit recorded from its messages by any path.

**Why a payment SMS is not captured.** All of these must hold, in this order:

1. The app is a **production build** (bottom of the screen) and the SMS permission is granted.
2. The phone is paired and has had contact with the server **after** pairing (**Sync now**): the list of authorized senders
   (`CBE`, `127`) arrives in the server's reply. The capture row must name them.
3. You gave **consent** in the app (the capture row says `On for CBE, 127`).
4. The SMS is from one of those senders and reads as an incoming ETB payment.
5. The message came as an SMS, not as a chat (RCS) message, and Samsung has not put the app to deep sleep.

A missed payment SMS that is still in the phone's Messages inbox can be fetched with **Recover missed payment messages**:
at most 7 days back, and only messages that arrived after you allowed capture (3).

Pairing again creates a **new device** (new id). The old link to the telebirr account does not carry over: run
`/associate` again for the new phone id. A phone that was offline keeps its pairing; a phone whose clock is more than
5 minutes wrong is refused (the app says "Server refused this device (revoked or clock wrong)") until the clock is fixed.

## 4. Read-only D1 queries (owner-operated)

Run from the staging Worker folder, same window as every other wrangler command:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker
$q = { param($sql) npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command $sql }
```

```powershell
# A. Is verification switched off in the database, and who did it? (the incident's leading cause)
& $q "SELECT key, value FROM settings WHERE key = 'auto_match'"
& $q "SELECT at, actor, detail FROM audit_log WHERE action = 'auto_match_set' ORDER BY id DESC LIMIT 5"

# B. Phones: paired, alive, what they report (counts only)
& $q "SELECT id, status, created_at, last_seen_at, json_extract(last_status,'$.smsPermission') sms_permission, json_extract(last_status,'$.queueDepth') waiting, json_extract(last_status,'$.appVersion') app, json_extract(last_status,'$.stages.received') sms_seen FROM devices ORDER BY created_at DESC LIMIT 5"

# C. Merchant SMS that reached the server (no text, no reference)
& $q "SELECT id, device_id, provider, parse_status, verification_status, review_reason, amount_minor, credit_id IS NOT NULL has_credit, received_at FROM sms_candidates ORDER BY received_at DESC LIMIT 10"

# D. Phone linked to the telebirr account?
& $q "SELECT id, device_id, provider, account_suffix, status, activated_at FROM merchant_account_associations ORDER BY created_at DESC LIMIT 5"

# E. CBE official receipts: read, and with what result
& $q "SELECT id, enrichment_status, verification_status, attempts, last_error, review_reason, amount_minor, created_at FROM merchant_transactions ORDER BY created_at DESC LIMIT 10"

# F. Credits (the only thing a claim can be approved against)
& $q "SELECT id, provider, amount_minor, account_ref, template_id, status, source, received_at FROM incoming_credits ORDER BY received_at DESC LIMIT 10"

# G. Customer receipts read by the processor
& $q "SELECT id, provider, kind, status, error, attempts, created_at, finished_at FROM receipt_jobs ORDER BY created_at DESC LIMIT 10"

# H. Claims and why they ended; refused submissions
& $q "SELECT id, provider, status, review_reason, entry_method, decided_by, created_at, decided_at FROM payment_claims ORDER BY created_at DESC LIMIT 10"
& $q "SELECT at, actor, subject, detail FROM audit_log WHERE action = 'claim_refused' ORDER BY id DESC LIMIT 10"

# I. Money and access
& $q "SELECT a.id, a.method, a.actor, a.created_at, e.status enrollment, e.price_minor FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id ORDER BY a.created_at DESC LIMIT 10"
& $q "SELECT id, kind, status, attempts, last_error, created_at FROM outbox WHERE kind IN ('issue_invite','customer','flow_notice') ORDER BY created_at DESC LIMIT 10"

# J. One attempt end to end, by claim id (shows the reference: handle privately)
& $q "SELECT p.id, p.status, p.review_reason, p.reference_norm, k.id credit, k.status credit_status, k.amount_minor, e.price_minor FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id LEFT JOIN incoming_credits k ON k.provider = p.provider AND k.reference_norm = p.reference_norm WHERE p.id = '<claimId>'"
```

What the deployed Worker really runs with (not the local file): `npx wrangler deployments list --config wrangler.staging.jsonc`,
then `npx wrangler versions view <version-id> --config wrangler.staging.jsonc` lists its variables. A config file edited
after the last `wrangler deploy` is not what is running.

## 5. The processor (VPS, read-only)

```bash
sudo docker compose -p ms-receipts-staging -f /opt/ms-trading/releases/<release>/deploy/receipt-processor/compose.yaml logs --since 30m | grep -E "receipt route|job |enrichment|managed OCR"
```

* `receipt route: managed ...; worker: submit_reference` and `post 200`: the receipt was read and the Worker stored the
  result. **It does not mean a claim exists or was approved**: that is decided afterwards (lines 7-8 of `/diagnose`).
* `worker: ask_reference` / `manual_review`: the reference was missing, uncertain or conflicting; the customer was asked
  to type it. `model_reported_ambiguity`: Mistral itself flagged a character it could read two ways; the local read then
  has to agree or the customer types it. `provider_without_visible_evidence`: the document does not name the bank in
  text; harmless (the claim's provider is the account the customer chose) but it costs one local read.
* `post 409`: the result arrived after the 60-second deadline or the job was cancelled.
* **Since 021 (D-126), `RECEIPT_EXTRACTION_MODE=mistral`:** there is no local read, recovery or reconciliation; `ask_reference`
  comes from the Mistral reply itself (reasons in the managed OCR checks line) or from a Mistral failure (`managed: <error>`).
  `/health` shows `extractionMode`, `ocrEngine: none` and the contract; `managed-admin.mjs status` shows usage for documents and
  merchant SMS. Merchant SMS extraction states: `/diagnose` line 3b and docs/reports/MC-LIVE-CORRECTIONS-021.md section 12.
* `enrichment <id>... -> html:deterministic fields:N (post 200)` is an official CBE receipt read and stored;
  `-> unreadable`, `unsupported`, `timeout` or `host_not_allowed` is the reason it was not. No `enrichment` line at all
  while CBE SMS arrive means `CBE_RECEIPT_ENRICHMENT` is not `on` (the start-up log says `CBE receipt enrichment ON`).

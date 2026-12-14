# 7. SMS receiver and device event ingestion

Sources: `apps/android-receiver/` (parser module and app), `packages/contracts/src/index.ts`, `apps/worker/src/device/index.ts`. The Android code was read, not run: the Kotlin tests and the emulator were not executed in this audit (see document 16).

## What happens to an SMS

1. Android delivers `SMS_RECEIVED` to `SmsReceiver` (Receiver.kt lines 25-41). The manifest requires the sender of that broadcast to hold `BROADCAST_SMS`, which only the system has.
2. Parts are joined per sender. `SmsParser.parse()` (SmsParser.kt lines 56-86):
   - sender name, upper-cased, must be in a template's allowlist, otherwise the message is ignored and never leaves the phone;
   - a guard drops OTPs and outgoing-payment wording;
   - the whole message must match a strict template; a credit needs an amount and either a reference or a receipt-link token (only the token's SHA-256 is kept);
   - allowlisted sender but no template match: an "unparsed" event with no content.
3. The event (parsed fields only) is encrypted with a Keystore AES key and queued on disk, at most 2,000.
4. `SyncWorker` (Sync.kt) posts batches of 50 to `/device/events`, signed with the Keystore P-256 key.
5. The Worker (`device/index.ts`) checks size, header shapes, 5-minute freshness, device status, signature, then records the nonce (lines 43-66), validates the body against the strict contract, and `ingest()` (lines 82-140) writes an `incoming_credits` row.

## Where each piece of information comes from

| Information | Origin | Can the server check it? |
|---|---|---|
| Sender name | SMS header, as the network delivered it | **No.** It is not in the event |
| Message text | SMS body | **No.** Never leaves the phone, by design |
| Provider | The template that matched, on the phone | No |
| Reference, amount, account digits, payer digits | Parsed from the text on the phone | Shape only (contract) |
| Template id | The phone | Only against the allowlist, and only as a soft review reason |
| `synthetic` flag | App build flavor | Refused outside local or test environments |
| Event id | SHA-256 of sender, timestamp and body, on the phone | Used for de-duplication |
| Time | Message text if the template has a time, else SMS arrival time | Rejected if more than 5 minutes in the future or older than 30 days |
| Device identity | Public key registered at pairing with a one-time admin code | **Yes**, cryptographically |
| Request freshness and uniqueness | Timestamp and nonce under the signature | **Yes** |

## What a valid signature proves

It proves that the paired phone, holding a key that cannot be exported, produced this exact request within the last five minutes and has not sent it before. It does not prove that a bank sent the SMS, that the text said what the event says, or that money moved. SMS sender names can be set by whoever sends the message through some gateways; the phone cannot tell a forged "CBE" from a real one. The server cannot either, because it never sees the sender (AUD-04).

This is a property of SMS, not a coding error, and the design choice to keep message text on the phone is right for privacy. The consequence is a policy one: **an SMS credit is corroboration, not proof.** Today that is respected: automatic matching is off, the production template list is empty, and the `/approve` help text tells the reviewer they must have verified payer and merchant evidence.

## Does the backend validate incoming events independently?

| Check | Where | Tested |
|---|---|---|
| Malformed headers, stale timestamp, tampered body, wrong path | `authenticate()` | device-reconciliation.test.ts line 113 onward (parameterised) |
| Replayed nonce, revoked device, unknown device | `authenticate()` | line 122 |
| Unknown fields, wrong type, more than 50 events, oversized body | contract, `signedJson()` | line 130 |
| Future or too-old event time, bad reference shape, non-ETB currency | `ingest()` | line 130 |
| Synthetic event in a non-test environment | `ingest()` line 97 | lines 149, 269 |
| Duplicate event id; second credit with the same reference | unique keys; alert to admins | lines 101, 107; financial-integrity.test.ts line 131 |
| Invalid base64 or DER signature | `derToP1363()` | lines 162, 332 |
| Sender allowlist | **Phone only** | Kotlin SmsParserTest (not run here) |
| Receiving account is the merchant's | Soft review reason only | financial-integrity.test.ts line 51 |
| Template is allowlisted | Soft review reason only | covered indirectly |

All of the server-side tests above ran inside `npm run verify` during this audit and passed.

**The QA harness gap the work order asks about:** the 006C harness drops events marked untrusted-sender or invalid-envelope in its own adapter (`tests/qa/policy.ts` `adaptEvent`, line 94), because the server has no input through which "this sender was not trusted" could be expressed. So those scenarios test the harness's mirror of the phone's allowlist, not the server. The server's actual rejection paths are the ones in the table, and they are tested separately as shown. Bad signatures in the harness do reach the real server and get a real 401.

## Reversals

A reversal event marks a known credit `reversed`. If it was already allocated, admins are alerted and access is not changed. If it was not yet allocated, it can no longer be approved with `/approve` (AUD-24). A reversal for an unknown reference is logged and alerted.

## Operational notes

- **Clock.** A phone clock more than five minutes off produces `stale` (401). The app then stops fast retries and shows "revoked or clock wrong; re-pair". The queue is kept. Worth a line in the client runbook.
- **Rejected acks are final.** An event the server rejects (for example older than 30 days) is removed from the phone queue. Intended; the count is visible only in the server audit log.
- **Queue full.** Beyond 2,000 queued events new ones are dropped and counted; the count is reported in the heartbeat as queue depth.
- **Templates.** Production flavor: none. Development templates (inactive) show the anticipated genuine formats: the CBE credit message carries payer and receiving account digits and a receipt link but **no transaction reference**; the telebirr one carries a transaction number and a time. The telebirr sender "127" has only been seen on outgoing messages and is unconfirmed for credits.

## Assessment

| Area | Rating |
|---|---|
| Device identity, signing, replay protection, pairing | Sound |
| Privacy filtering on the phone | Sound: only parsed fields leave it |
| Offline queue and retry | Sound on the emulator; physical-device behaviour not tested |
| Duplicate handling | Sound |
| Authenticity of the underlying bank message | **Not established by this system, and cannot be** |
| Production and synthetic separation | Sound: separate app flavors, environment gate on the server, template allowlist filter |

## Recommended (not implemented)

1. Write into the review runbook and the `/approve` reply that an SMS credit alone is not proof; the merchant statement or app is.
2. Send two more facts from the phone: the SMS service-centre timestamp, and whether the originating address was alphanumeric or a number. Neither proves authenticity; both help a reviewer and a later anomaly check.
3. Never enable automatic matching on SMS-only evidence without an approved payer-ownership rule (AUD-03).
4. Ask CBE and Ethio telecom whether a merchant notification API, statement export or verification endpoint exists. This is the only route to genuine authenticity.

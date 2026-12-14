# 2. Architecture and data flow

Reconstructed from the source at `9bc8c6e`, not from earlier reports.

## End-to-end flow

```mermaid
flowchart TD
  subgraph T["Telegram (untrusted input)"]
    C[Customer: photo, file or typed text]
  end
  subgraph W["Cloudflare Worker + D1 (system of record)"]
    WH[webhook.ts: secret, de-dup]
    CONV[customer.ts: flow state in bot_flows]
    Q[(receipt_jobs)]
    CL[(payment_claims)]
    CR[(incoming_credits)]
    M[payments: tryMatchClaim / evaluateMatch]
    AL[(allocations + guard trigger)]
    EN[(entitlements, invites, joins)]
    ADM[admin commands]
  end
  subgraph P["Receipt processor (VPS, pulls only)"]
    POLL[poller.mjs]
    RD[reader child: decode, QR, OCR, PDF, parse]
  end
  subgraph A["Merchant phone"]
    SMS[SmsParser: sender allowlist + template]
    QU[encrypted queue]
  end
  C --> WH --> CONV
  CONV -- metadata only --> Q
  POLL -- lease, bearer token --> Q
  POLL -- file, lease token --> WH2[Worker fetches from Telegram, streams, stores nothing]
  POLL --> RD --> POLL
  POLL -- permitted fields only --> Q
  Q -- notice --> CONV
  CONV -- confirm or manual entry --> CL
  SMS --> QU -- signed batch --> CR
  CL --> M
  CR --> M
  M -- review reasons --> ADM
  ADM -- approve / statement / link --> AL
  M -- auto, only if enabled --> AL
  AL --> EN --> INV[personal invite, join request approved for that account only]
```

## Boundaries

| Boundary | Authentication | What crosses | Retry and recovery |
|---|---|---|---|
| Telegram to Worker | Webhook secret header; `update_id` de-duplication | Messages, button presses, file ids (not bytes) | Telegram retries on 500; handlers are idempotent |
| Processor to Worker | Bearer token (32+ chars); per-lease token for file and result | Job id; file bytes out; permitted fields in | Fixed 4 s retry while the 2-minute lease lasts; job re-offered once; then failed and the customer is told |
| Worker to Telegram file store | Bot token in URL, never returned or logged | Receipt bytes, streamed, size-capped | 20 s timeout; processor retries |
| Phone to Worker | ECDSA P-256 signature over method, path, timestamp, nonce, body hash; 5-minute freshness; nonce table | Parsed fields only: no sender, no message text | Phone retries 10 s to 60 s for an hour, then every 15 minutes; acks are final |
| Admin to Worker | Telegram user id in `ADMIN_TELEGRAM_IDS`; private chat only; forwarded messages refused | Commands with a reason | Audit log, append-only |

**Trust.** Everything the customer sends is untrusted, including QR content. The processor is trusted to return honest fields but can only return a fixed set of shapes. The phone is trusted once paired; the server cannot see what the phone saw (AUD-04). An admin approval is the point where financial approval is established today.

## Where data lives and for how long

| Data | Location | Lifetime |
|---|---|---|
| Receipt bytes | Telegram; processor memory during one job | Never stored by us; processor zero-fills its copy |
| Read fields | `receipt_jobs.result` | 7 days |
| Conversation step and the values shown to the customer | `bot_flows` (one row per user) | 30 minutes idle, deleted on submit or cancel |
| Claim | `payment_claims` | Permanent |
| Merchant credit | `incoming_credits` | Permanent |
| SMS text | Merchant phone only | Not kept by the app |

## State transitions that carry money

`payment_claims`: pending → review → approved or rejected (trigger-enforced). `incoming_credits`: available → allocated → reversed, or available → reversed. `allocations`: one row, unique on credit, claim and enrollment; the insert trigger requires an available credit, an open claim, a pending enrollment, and provider, reference, amount and currency agreement. Enrollment becomes `paid`, an entitlement is created and an invite is queued in the same database batch.

## Field lineage

Where each value comes from, and where it stops. "Lost" means no durable record reaches the reviewer.

| Value | Origin | Transformations | Becomes authoritative | Lost or overwritten at |
|---|---|---|---|---|
| Required fee | Campaign price by first-touch source, fixed at enrollment (`enrollments.price_minor`) | None | At enrollment creation | Never |
| Amount read from receipt | `principalAmount()` | `permittedFields()` bounds it; stored in job result; copied to `bot_flows.amount_minor` only when a reference was also found | Never | `applyOutcome()` clears it when no reference; `flowText()` clears it on manual entry; `submit()` does not pass it on; job row deleted after 7 days |
| Amount the customer typed | "Edit Details" | Overwrites `bot_flows.amount_minor` | Never | `submit()`; no record that it was edited |
| Claim amount | `enrollments.price_minor` | None | Written at `submitClaim()` | It is always the fee (AUD-01) |
| Merchant credit amount | SMS text on the phone, parsed there | Integer minor units | At ingestion | Not lost. For statement approvals it is copied from the claim, so it is the fee (AUD-02) |
| Verified amount | No separate value: "verified" means credit amount = fee, enforced by the allocation trigger | | At allocation | |
| Provider | Customer's button, replaced by the receipt's printed provider if read | | On the claim | A customer cannot change it later except by starting over |
| Reference | QR (exact) over OCR when they agree; typed text otherwise | Upper-cased, spaces removed, must be 6 to 32 letters or digits | On the claim | Anything with other characters is refused, never stripped |
| Payer digits | Receipt, or typed | 4 digits | On the claim (`payer_hint`) | Cleared with the rest on a partial read, then asked again |
| Recipient digits | Receipt (`receiverSuffix`) | Stored in job result | Never | Never read by any code after storage |
| Receipt status | Receipt | Lower-cased word | Never | Shown once on the confirm screen; not stored on the claim |
| Uncertain / conflict flags | Reader | `conflict` blocks the confirm path; `uncertain` adds a "please compare" line | Never | Not stored on the claim |

Three values have no home at all: what the receipt said about the amount, who it said was paid, and whether it said the payment succeeded. Document 6 follows this in detail.

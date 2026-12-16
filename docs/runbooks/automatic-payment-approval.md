# Automatic payment approval (MC-FINAL-OCR-011B)

Written for: the founder and the person who deploys the Worker. Supersedes the human-approval parts of
`payment-verification.md` (that runbook still describes SMS capture, enrichment and the association; its
`/approve` steps now apply only to the emergency override).

**Status:** built and tested with fictional evidence, mocked services and an in-memory database only. Nothing here has
been accepted with a genuine CBE or Telebirr payment, and nothing was deployed, migrated remotely or switched on.
Every new switch defaults to **off**, so deploying this code changes nothing for customers until you turn it on.

## 1. The policy (founder decision, 2026-12-16)

A customer's claim is approved without any administrator when all of this is true. Any single failure ends the
attempt; nothing waits in an unattended queue.

| # | Condition | Checked by |
|---|---|---|
| 1 | Independent merchant evidence exists: a CBE SMS corroborated by its official receipt, or a Telebirr SMS from a paired phone | credit row, template in `ALLOWED_TEMPLATES` |
| 2 | Same provider | claim and credit |
| 3 | Same reference after normalization | claim and credit |
| 4 | The receiving account is verified | CBE: account printed on the SMS/receipt is in `RECEIVING_ACCOUNTS`. Telebirr: the phone has an **active** owner-verified association |
| 5 | Merchant principal equals the frozen enrollment price **exactly** | `evaluateMatch`, allocation guard trigger |
| 6 | The customer's receipt total is `price .. price + 100 ETB` (inclusive), when the receipt prints one | `receiptEvidenceReasons` |
| 7 | The credit was never allocated | unique keys, guard trigger |
| 8 | Not reversed or refunded | credit status |
| 9 | No conflicting evidence (disputed merchant transaction, contradictory receipt) | allocation guard, receipt rules |
| 10 | No competing open claim for the reference | `tryMatchClaim` |
| 11 | Allocation, paid, entitlement, invitation and commission are written in one atomic batch | `allocate()` |

The customer is told, and receives the personal identity-bound invitation, automatically (outbox, delivered at once).

### Payer binding (what changed and the risk you accept)

`payer_not_bound` no longer blocks approval **when `REFERENCE_REDEMPTION=true`**. An independently verified, unused
merchant reference may be redeemed by whoever submits it first. The stronger payer-binding rule is still in the code
and applies whenever `REFERENCE_REDEMPTION` is off. No OTP, no account-ownership check and no extra registration
question was added, and a receipt is never treated as proof of who paid.

**Residual risk:** a person who obtains another customer's genuine, unused transaction reference (for example from a
shared screenshot) and submits it before that customer does is approved instead of them. Mitigations in place: the
reference must have independent merchant evidence for the exact price, each enrollment has one open claim at a time (020, D-123: no count of claims), two
people claiming one reference at the same moment are both refused, and an allocated reference can never be used again.
Customers should be told not to share receipts. This is a founder-accepted risk, not a solved problem.

### Outcomes

| Situation | Result |
|---|---|
| Exact merchant evidence, all conditions met | Approved, invitation sent |
| No merchant evidence within 120 seconds (019C; was 60) | Attempt ends (`verification_timeout`), customer told, may retry |
| Evidence arrives after the 120 seconds | Not used for that attempt; the customer's retry is approved at once |
| Wrong reference (no evidence for it) | Same as no evidence |
| Merchant principal not the price (under or over) | Rejected (`amount_mismatch`); evidence untouched |
| Receipt total above price + 100 ETB, or an explicit principal that is not the price | Rejected (`receipt_total_out_of_tolerance`, `receipt_principal_mismatch`) |
| Receipt says failed / pending / reversed | Rejected (`receipt_status_not_completed`) |
| Wrong receiving account / revoked association or device | Rejected (`wrong_or_unknown_account`) |
| Reference already allocated | Rejected (`credit_allocated`) |
| Credit reversed | Rejected (`credit_reversed`) |
| Disputed merchant transaction | Rejected (`conflicting_evidence`), administrators alerted |
| Two customers claim one reference | Both attempts ended (`competing_claim`), administrators alerted; first to retry after the evidence exists wins |
| Receipt cannot be read | Customer is asked for the reference or to retry (unchanged) |
| Automatic approval is off | The claim is **refused at submission** (`claim_failed` message), never queued |

A rejected claim never ends the enrollment (`payment_claims` allows a new claim once the old one is closed).
The customer sees the existing messages EN-29 (could not verify), EN-28 (amount differs) and EN-30 (already used).
A timeout gets its own founder-approved message (D-109, MC-FINAL-RELEASE-012): "Payment verification is taking longer
than expected. Please try again later." / "የክፍያ ማረጋገጫው ከተጠበቀው በላይ ጊዜ እየወሰደ ነው። እባክዎ ቆይተው እንደገና ይሞክሩ።",
with the usual Submit Receipt Again and Support buttons. One notice per attempt.

### Fee tolerance (integer minor units)

`minimum = frozen price`, `maximum = frozen price + 10,000`. Kmoney and Bertemios 3,000-3,100 ETB; M_S Trading
3,150-3,250 ETB. It applies **only to the customer's receipt total**; the merchant principal must equal the price.
An explicit principal on the receipt that differs from the price is never reinterpreted as a total debit. A receipt
that prints only a total is accepted within the range only because the merchant evidence confirms the exact principal
and reference. Fees, service charges and VAT are not revenue and not commission (commission is computed from the price).

### The 120-second deadline (absolute, coordinated in MC-FINAL-RELEASE-012; 60 s until MC-LIVE-CORRECTIONS-019C, D-121)

* It counts from acceptance of the attempt: the receipt's arrival, or the typed reference. A claim created by the
  receipt reader inherits the receipt's start, so reading and the evidence wait share one 120 seconds.
* Worker: a receipt job is handed to the processor only with 15 s or more left, and its lease ends at the deadline, so
  a job taken late never gets a fresh allowance. After the deadline the job fails (`timeout`) and a late result is
  refused (409); a waiting claim is rejected (`verification_timeout`). Both send the timeout message once.
* Processor: reading gets at most 110 s (50 s until 019C) and never past the lease end minus 7 s (download and posting margins). Mistral
  gets that window minus 10 s kept for a local fallback (all of it when the window is shorter than 15 s); each request
  and retry is cut to the window; a local read starts only with 10 s left and is stopped at the deadline. No fallback or
  retry starts without the time to finish.
* Deadlines are stored timestamps in D1, not timers, so a Worker or processor restart, a duplicate delivery or a lost
  connection cannot extend them.
* **When the customer is told** (no new infrastructure was added for this): the deadline is decided exactly, but the
  notice goes out when something next looks. While the processor runs it polls every 2 s and each poll ends overdue
  jobs and claims, so the message normally arrives 2-5 s after the 120 s. With the processor down, the minute cron does
  it: up to about 60 s late, plus outbox delivery. A notice is never sent early, never twice, and never changes a result.
* Never undone by a delay: an approved claim, its allocation, entitlement and invitation are untouched however old,
  and a notice that cannot be delivered is retried by the outbox without changing the decision.

## 2. Configuration

| Name | Where | Default | Meaning |
|---|---|---|---|
| `AUTO_MATCH_CBE_ENABLED`, `AUTO_MATCH_TELEBIRR_ENABLED` | Worker var | `false` | Provider switch (existing) |
| `/automatch on\|off` | admin command | on | Runtime kill switch (existing) |
| `REFERENCE_REDEMPTION` | Worker var | `false` | **New.** The reference-redemption policy above |
| `MANUAL_APPROVAL_OVERRIDE` | Worker var | `false` | **New.** Emergency only: re-enables `/approve`, `/approve_statement`, `/sms_accept`, `/link_credit` and the human review queue; turns automatic Telebirr credit recognition off |
| `ALLOWED_TEMPLATES` | Worker var | | Must contain `cbe-receipt-v1` and `backend-sms-v1` for genuine evidence |
| `RECEIVING_ACCOUNTS`, `MERCHANT_SMS_SENDERS`, `PAYMENT_FLOW_ENABLED` | Worker var | | Unchanged |

Automatic approval for a provider needs **all three**: its `AUTO_MATCH_*` flag, the runtime switch, and
`REFERENCE_REDEMPTION=true`. With any one missing, claims for it are refused at submission (fail closed). No other
configuration was added. The Android app and the receipt processor need no change for these switches.

Manual commands without the override reply "Manual approval is disabled", write an audit row
(`manual_approval_refused`) and change nothing. `/reject`, `/refund`, `/revoke_access`, `/claim`, `/pending`,
`/credits`, `/sms_candidates`, `/sms_reject`, `/devices` and the rest of the read-only tools are unchanged.
`/health` shows automatic verification as Enabled only when it is really operating, and shows
`Manual approval: EMERGENCY OVERRIDE ON` when the override is set.

## 3. Telebirr: one-time association, then fully automatic

Per payment there is nothing for an administrator to do. The one-time owner act is the association of the paired phone
with `telebirr:8269` (`payment-verification.md` section 4; unchanged, owner-operated SQL). While it is **active**:

* each eligible Telebirr SMS (complete extraction, incoming, ETB, a real transaction number) becomes one available
  credit by itself (audit actor `system`, template `backend-sms-v1`), on arrival and on the next minute tick for an
  SMS that arrived before the association was activated;
* revoking the association or the device stops new recognition and makes existing credits of that phone ineligible for
  automatic approval at once (the account can no longer be established).

CBE needs no association: the official receipt, cross-checked against the original SMS, records the credit
(`CBE_RECEIPT_ENRICHMENT=on` on the processor, as before).

## 4. Activating it (owner-operated, after the genuine acceptance below)

Run from the staging Worker folder, same window and `--config wrangler.staging.jsonc` as the other runbooks.
Do **not** run these until section 6 has been done with a genuine payment.

```powershell
# 1. Deploy the code (no migration: none was added in this batch). Switches stay off, so nothing changes yet.
npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc      # read-only; must list nothing pending beyond 0013
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config wrangler.staging.jsonc
# 2. The cron now runs every minute: confirm "triggers" shows * * * * * and 5 21 * * * in the deploy output.
# 3. Set the vars in wrangler.staging.jsonc (or the dashboard): ALLOWED_TEMPLATES=cbe-receipt-v1,backend-sms-v1
#    REFERENCE_REDEMPTION=true   AUTO_MATCH_TELEBIRR_ENABLED=true   (CBE later: AUTO_MATCH_CBE_ENABLED=true)
#    MANUAL_APPROVAL_OVERRIDE stays false, ALLOW_SYNTHETIC_EVENTS stays false. Then redeploy:
npx wrangler deploy --config wrangler.staging.jsonc
# 4. In Telegram, as an administrator: /health must show Automatic Telebirr verification: Enabled
```

Receipt processor: **redeploy it with MC-FINAL-RELEASE-012** (`release-012-deployment.md`): the coordinated deadline and
the CBE reference rule are in the processor. An older processor keeps working against the new Worker (same calls), but
its 110 s budget would let slow reads finish after the deadline and be refused.

## 5. Emergency shutdown and rollback

Fastest first; each stops new automatic approvals without touching any record:

1. `/automatch off` in Telegram (immediate; new claims are refused; claims already waiting end at their deadline).
2. Set `REFERENCE_REDEMPTION=false` (or the provider flag) and redeploy.
3. To put humans back in charge (only with the owner's explicit decision): `MANUAL_APPROVAL_OVERRIDE=true`,
   redeploy; then `/approve`, `/approve_statement`, `/sms_accept`, `/link_credit` and the review queue return,
   exactly as in `payment-verification.md`. Turn it off again afterwards.
4. Roll back the code: `npx wrangler deployments list --config wrangler.staging.jsonc`, then
   `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc`. No schema changed, so the previous
   Worker runs on the same database. Claims left `review` by the old version are retired by the new one with a
   customer notice; after a rollback they simply wait for a human again.

Records are never deleted by any of this. An approval already made stays approved; reverse it with `/refund`.

## 6. Genuine acceptance checklist (owner-operated; none of it has been run)

Fresh accounts, the smallest genuine transfer to the commercial account, nothing recorded with names, balances,
references or Telegram ids. Start with the override **off** and one provider on.

Telebirr
1. [ ] Association active (`payment-verification.md` section 4); `/devices` shows the phone active.
2. [ ] `/health`: Automatic Telebirr verification Enabled, Manual approval line absent.
3. [ ] Kmoney customer registers, pays 3,000 ETB (a normal Telebirr fee applies), submits the receipt or the number.
4. [ ] Within the minute: approved, invitation arrives, **no administrator command was typed**.
5. [ ] `/stats`: revenue 3,000 and commission 500 once. The fee is in neither.
6. [ ] A second account submits the same reference: refused. The payer submits it again: refused (already used).
7. [ ] Submit a reference that was never paid: the attempt ends at 120 s with a notice; retry works.
8. [ ] Pay, then send the number *before* the SMS arrives (airplane mode on the phone for a minute): ends at 120 s, retry after the SMS is approved at once.
9. [ ] Revoke the association: a new payment is not recorded and not approved.

CBE
1. [ ] Processor `CBE_RECEIPT_ENRICHMENT=on`; genuine receipt link format and status line confirmed (D-104).
2. [ ] M_S Trading customer pays 3,150 ETB: credit recorded from SMS + receipt, claim approved, invitation sent.
3. [ ] Pay with a fee: receipt total 3,150-3,250 ETB approved; confirm what the genuine receipt prints for principal, fee and total.
4. [ ] Receipt whose official page cannot be retrieved: not approved from the customer's own screenshot.

Shut-down drill: `/automatch off`, submit a claim (refused with the existing message), `/automatch on`.

## 7. Blockers and what is not proven

* **B-1 Processor read budget vs the attempt deadline: RESOLVED in MC-FINAL-RELEASE-012** (50 s budget of 60; 110 s of 120 since 019C, lease-derived
  deadline, clamped requests; see "The 120-second deadline" above). Takes effect when the processor is redeployed.
* **B-2 No genuine CBE or Telebirr evidence** has been used: parsing, the receipt layout, the fee fields and the
  Telebirr association have only been tested with fictional fixtures.
* **B-6 Telebirr has one source of evidence: the SMS.** CBE is cross-checked against its official receipt page; a
  Telebirr SMS is not. Under automatic recognition, a forged SMS made to look like it came from `127` and delivered to
  the merchant phone would be recorded as a credit and could be redeemed with no human check. Sender-id spoofing of a
  short code is harder than of a name but is not excluded, and nothing in the app can tell a forged SMS from a real one.
  Recommended owner routine while this stands: compare the day's Telebirr credits with the Telebirr merchant statement
  each morning (`/stats`, or `SELECT … FROM incoming_credits WHERE provider = 'telebirr'`), and `/refund` and
  `/revoke_access` anything the statement does not show. An independent confirmation for Telebirr (a statement or API
  feed) is the real fix and needs an external service decision. Not introduced here.
* **B-3 Telegram payment-platform compliance** and external-OCR privacy authorization remain separate release gates.
* **B-4 Redemption risk** (section 1) is accepted in writing by the founder's decision, not removed.
* **B-5 RESOLVED (D-109):** timeouts use the founder's own English and Amharic message.
* There is no claim-count limit (020, D-123, founder; supersedes D-115), in testing or production; do not restore one when
  leaving testing. Guessing room is bounded by one open claim at a time, the 120-second deadline and the requirement of an unused
  merchant credit with the exact reference, principal and receiving account.

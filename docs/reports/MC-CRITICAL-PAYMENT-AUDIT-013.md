# MC-CRITICAL-PAYMENT-AUDIT-013: why payment verification did not work, and what was fixed

Written for: the founder. Operators: the two runbooks named in sections 20-25.

## 1. Executive summary

The deployed system did not fail in one place. A payment has to pass six gates in a row, and at least three were
closed at once, none of them visible to you:

1. **Verification was effectively off.** `/health` said "Disabled" while every flag in your file is `"true"`. The only
   thing in the code that can cause that is the runtime switch `/automatch off`, which is stored in the database,
   survives every deployment and overrides the flags (or a live version deployed before the file was edited). In
   that state every claim is refused at submission.
2. **That refusal was invisible.** The processor read the receipt, posted the result and got HTTP 200; the Worker then
   refused to create the claim, wrote nothing to the audit log, and sent the customer a generic "could not be
   submitted" message. Your processor logs looked healthy while no claim existed.
3. **Telebirr could never produce a credit.** A telebirr SMS becomes a credit only when the phone is linked to the
   telebirr account, and the link was a three-file SQL procedure that had not been done. Pairing the phone again made a
   new device, which would have lost a link anyway.
4. **The phone counts SMS it does not upload.** "SMS seen" counts every message. Nothing is uploaded until the phone
   has synced after pairing (to get the sender list) and you have given consent in the app; earlier messages are dropped.
5. **`ALLOWED_TEMPLATES` was empty** in the configuration you quoted. That does not switch verification off; it makes
   every payment unapprovable. (Your file now has the right value; it has to be the deployed one.)
6. **CBE has one unknown that only a genuine receipt can settle** (section 3).

What was done: the system now tells you which gate is closed (`/health` with reasons, a new `/diagnose`), the telebirr
link is one command (`/associate`), official CBE receipts are read at once instead of on a 30-second timer, a CBE
receipt without a status line no longer blocks by itself, a customer dead end is fixed, and a new test suite runs the
whole journey for both providers with **your staging configuration and only real entry points**.

`npm run verify` on the clean tree: exit 0, **897 passed, 2 skipped (known opt-in), 0 failed**. Nothing was deployed,
no remote data was read or changed, no genuine payment, receipt, SMS or phone was involved. **The system is not
operationally proven**: the acceptance in `payment-audit-013-deployment.md` §7 has to be run by you.

## 2. Confirmed root causes (from the code and your local staging file)

| # | Cause | Where |
|---|---|---|
| RC-1 | The effective policy is `flag AND runtime switch AND redemption`; the runtime switch lives in D1 (`settings.auto_match`), is written only by `/automatch`, and `/health` printed "Disabled" without a reason. Two older runbooks instructed `/automatch off` | `apps/worker/src/payments/index.ts:43,51`; `apps/worker/src/admin/index.ts:403`; shown now by `admin/diagnostics.ts:21-43` and `admin/index.ts:127-128` |
| RC-2 | A claim refused because verification is off returned an error with no audit row and no claim; the processor's result POST had already returned 200 | `apps/worker/src/enrollment/service.ts:72-76` (audit added); `receipts/index.ts` result route |
| RC-3 | Telebirr credit recognition requires an active association; none existed and creating one took three SQL files | `apps/worker/src/merchant/candidates.ts:76-77`; `merchant/association.ts:33` (new command) |
| RC-4 | Android uploads a payment SMS only when `captureOn` (consent given AND sender list received on a heartbeat); every SMS increments "received"; the status row says "sent for review" for queued messages | `apps/android-receiver/.../Receiver.kt:50-52,88`; `Sync.kt:127`; `MainActivity.kt:282,287` |
| RC-5 | A credit whose template is not in `ALLOWED_TEMPLATES` is never approved (`unverified_template`); with the variable empty that is every credit | `packages/domain/src/index.ts:155` |
| RC-6 | Official CBE receipts were fetched on a 30-second idle timer inside a 60-second customer deadline | `services/receipt-processor/server.mjs:36,110`; `apps/worker/src/receipts/index.ts:206` |
| RC-7 | After an automatic rejection for a wrong amount or a used reference the customer had no button to submit again | `apps/worker/src/telegram/customer.ts:376-378` |

## 3. Suspected, not confirmed (need the live system or genuine evidence)

* **Which of the two RC-1 variants is live.** Query A in `payment-system-diagnostics.md` §4 answers it in one line.
* **Whether the phone was uploading at all.** Query B and C show it (waiting count, candidates received).
* **The genuine CBE receipt page.** It has never been retrieved by this system (out of bounds). If
  `mbreciept.cbe.com.et` serves a page drawn by JavaScript, the reader returns `unreadable` and CBE cannot verify
  automatically until that is handled. `/diagnose` line 4 will show `failed unreadable` on the first real CBE payment.
* **Whether genuine CBE receipts print a status line.** If not, they could never have produced a credit before this
  audit (now fixed, section 14).
* **Phone clock.** A phone more than 5 minutes off is refused (`device/index.ts:52`); the app then stops retrying
  until the next periodic sync.

## 4. The payment pipeline as built

```
merchant phone (paired; consent; sender list)        customer in the bot
  SMS from CBE / 127                                   registers -> enrollment with a frozen price
  -> signed POST /device/events (sms_raw)              -> receipt (photo/PDF) or typed reference
  -> sms_candidates (text unchanged)
  telebirr: active phone link -> incoming_credits      receipt -> receipt_jobs -> processor poll (2 s)
            (template backend-sms-v1, no account)        -> Mistral first, local fallback, 50 s max
  cbe: merchant_transactions (pending)                   -> POST result (200 = stored, nothing more)
       -> processor reads the official receipt           -> submitClaim: refused if policy off (audited)
       -> SMS and receipt agree -> incoming_credits      -> payment_claims (pending)
          (template cbe-receipt-v1, account 2065)
                          \\                              /
                           tryMatchClaim (on either arrival, on retry, on every poll/cron)
                           provider, reference, exact price, account verified, template allowed,
                           unused, not reversed, no competing claim, receipt total within +100 ETB
                           -> allocate(): allocation + paid + entitlement + commission + invite job (one batch)
                           -> outbox -> personal invitation; otherwise rejected with a reason, retry allowed
```

Deadline: 60 s from the receipt's arrival (or the typed reference), stored in D1, enforced on processor polls and the
minute cron. Manual approval commands stay disabled (`MANUAL_APPROVAL_OVERRIDE` default `false`, untouched).

## 5. Why 876 tests passed while the deployment failed

* The shared test environment sets `ALLOWED_TEMPLATES` to synthetic templates and `ALLOW_SYNTHETIC_EVENTS=true`, and
  most "merchant evidence" was a synthetic `credit` event: a path the production phone build never uses (its template
  list is empty; it only sends raw SMS).
* The legacy suites run with `MANUAL_APPROVAL_OVERRIDE=true`.
* Associations were created by running SQL directly; no test did the setup the way an operator has to.
* Every test starts from a new database, so the persisted runtime switch was never "off".
* The phone app (consent, sender list, queue) is not part of any automated test; the Worker side was tested with a
  synthetic signer only.
* No test used the deployed configuration values.

The new suite `tests/e2e/payment-audit-013.test.ts` (21 tests) uses the staging values and only the real entry points.
It still cannot cover the phone app itself, the VPS network, Mistral's real answers or a genuine receipt.

## 6-13. Findings by area

* **Configuration (6).** RC-1, RC-5. Staging and production files are not confused: the staging file is standalone
  (no `env` block), all flags are strings. `ENVIRONMENT=test` is correct for staging. One cron (`* * * * *`) is enough.
* **Android (7).** RC-4. Version 0.4.0 is compatible (it sends `sms_raw`; the contract is unchanged). Acknowledged
  events leave the queue whatever the status: an event the server rejects (`sender_not_authorized`,
  `not_payment_message`, too old) is gone by design, and an accepted telebirr SMS is only a candidate until the link
  exists. No Android defect that needs a new APK was demonstrated; the "seen"/"sent for review" wording is misleading
  and is documented instead.
* **Pairing (8).** A pairing code lives 15 minutes; pairing never expires by being offline; "Connected devices" counts
  contact in the last 30 minutes (`admin/index.ts:130`), not pairing; a re-pair is a new device id.
* **CBE (9).** RC-6, the status rule, and the two unknowns in section 3. The pipeline is otherwise complete and tested
  with a mocked receipt page.
* **Telebirr (10).** RC-3. A configured account suffix alone is still not treated as proof: the link needs one
  captured SMS the administrator found on the statement. The SMS sender is still not cryptographically verified (the
  documented single-source risk stands).
* **Mistral (11).** Reading works. `model_reported_ambiguity`: Mistral flagged a character it could read two ways, so
  the reference needs an identical local read or the customer types it. `provider_without_visible_evidence`: the
  document does not name the bank in text; harmless but costs a local read. Neither blocks a correct, confirmed
  reference. The checks were left as they are; loosening them needs genuine samples.
* **Automatic approval (12).** One function decides for both providers and every arrival order
  (`payments/index.ts` `tryMatchClaim`); `payer_not_bound` does not block under `REFERENCE_REDEMPTION=true`; no legacy
  path is reachable without the override. Not a cause of the incident.
* **Allocation and invitations (13).** Atomic and recoverable; invitation delivery does not depend on the cron alone
  (the outbox runs after bot, phone and processor requests). Not a cause of the incident.

## 14. Corrections

| Bug | Root cause | Correction | Regression test |
|---|---|---|---|
| MC-INC-013-1 | RC-1 | `/health` prints `Disabled (<switch that is off>)` or `Enabled, NOT READY (<what stops approvals>)`; `/automatch` says it is persistent | "ROOT CAUSE: /automatch off ..." and two config tests |
| MC-INC-013-2 | RC-2 | `claim_refused` audit row with the reason; `/diagnose` line 7 | same test (asserts the 200, no claim, the audit row) |
| MC-INC-013-3 | RC-3 | `/associate <candidate> <note>`: request, verify and activate in one command, same triggers, admins alerted; waiting messages recorded at once | Test B and three telebirr tests |
| MC-INC-013-5 | RC-6 | Lease poll header `x-enrichment-due`; the processor wakes its receipt loop | Test A; poller unit test; checked inside the built image |
| MC-INC-013-6 | D-104 | Missing status line is a note, not a block, when the SMS corroborates; printed non-success still a conflict | unit test and Test A variant |
| MC-INC-013-7 | RC-7 | Submit Receipt Again on those two views | "a used reference ..." test |
| (visibility) | none | `/diagnose`: nine pipeline stages with counts and reason codes, no payment content | `/diagnose` test (asserts no SMS text, name, reference, balance) |

Remaining uncertainty for each is in section 26. One change was tried and reverted: stripping dashes from typed
references conflicted with the existing "punctuation is refused, never stripped" rule; genuine references have none.

## 15-17. Results

| | Before (`36ca0aa`) | After |
|---|---|---|
| Tests | 876 passed, 2 skipped | **897 passed, 2 skipped, 0 failed** (21 new; 1 existing assertion updated for D-104) |
| `npm run verify` on a clean tree | exit 0 | exit 0 |
| Receipt processor image | built | built again (`:013`, 523 MB); modules load; wake-up verified in the image |
| Android | not built | not changed, not built |
| Migrations | none | none |

Branch `fix/mc-critical-payment-audit-013`; commits `9a84307` (fixes and tests), `81d215e` (runbooks, registers;
the verified tree), and the final commit adding this report. Working tree clean. `release/mc-final-012` is untouched at
`36ca0aa`.

## 18. Files changed

Worker: `admin/diagnostics.ts` (new), `admin/index.ts`, `admin/menu.ts`, `enrollment/service.ts`,
`merchant/association.ts`, `receipts/index.ts`, `telegram/customer.ts`. Domain: `merchant-transaction.ts`.
Processor: `poller.mjs`, `poller.d.mts`, `server.mjs`. `scripts/telegram-commands.json`.
Tests: `tests/e2e/payment-audit-013.test.ts` (new), `tests/unit/merchant-transaction.test.ts`. Docs and registers.

## 19-23. What you need to do

* **Migrations:** none.
* **Worker:** deploy (`payment-audit-013-deployment.md` §2-3).
* **Processor:** redeploy for prompt CBE reading (§4); the old one keeps working, slower for CBE.
* **Android:** no update. Check version 0.4.0, Sync now, consent (§5).
* **Configuration:** the five modes with exact values are in §3 of that runbook.

## 24. Acceptance

`payment-audit-013-deployment.md` §7. Start with query A, then telebirr, then CBE. None of it has been run.

## 25. Rollback

`payment-audit-013-deployment.md` §8. Immediate stop without deploying: `/automatch off`.

## 26. Remaining risks and unverified assumptions

* The live cause of RC-1 is inferred from code, not observed.
* The genuine CBE receipt page and its layout are untested (section 3).
* D-113 (`/associate` by any administrator) and D-114 (the status rule) were decided under the incident mandate and
  await your approval.
* Telebirr rests on the SMS alone; reference redemption lets the first claimant win. Both stand as documented.
* The phone can still drop payment SMS that arrive before consent and the first sync; only an app change fixes that.
* Telegram payment-platform compliance and privacy authorization for genuine receipts remain open release gates.

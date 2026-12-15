# MC-FINAL-RELEASE-012: final automatic payment verification release

Written for: the founder (what is done, what is proven, what is left) and the operator who deploys it.

## 1. Summary

The integrated release is complete on `release/mc-final-012`. It combines MC-FINAL-OCR-011B (automatic approval, kept
unchanged in behaviour) with the MC-FINAL-OCR-011 requirements. **No committed 011 implementation existed anywhere in
the repository history** (branches, tags, stashes, commit messages all checked), so they were implemented here:

* Mistral-first reading kept; CBE documents now keep their FT transaction reference apart from receipt numbers, invoice
  ids, additional references and link tokens, on BOTH the Mistral path and the local reader (MC-REC-020: before this,
  every CBE receipt of that layout ended with the customer typing the reference).
* One absolute 60-second deadline from the receipt's arrival through queueing, download, Mistral, retries, local
  fallback, posting and the merchant-evidence wait; the processor budget is 50 s and shrinks with what is left.
* The founder's timeout message in English and Amharic (D-109).

Verified locally only: `npm run verify` on the clean tree, exit 0, **876 passed, 2 skipped (the known opt-in ones),
0 failed**; the lightweight processor image builds and loads every module. Nothing ran against Cloudflare, the VPS,
Mistral, a bank or Telegram. Automatic approval is not activated anywhere. **Not production-ready**: genuine
acceptance (section 9) is outstanding.

## 2. Git

| | |
|---|---|
| Baseline | `64aabca` (MC-FINAL-OCR-011B), tested 850 passed / 2 skipped |
| Branch, worktree | `release/mc-final-012`, `C:\Users\naods\Documents\Projects\Masterclass-enrollment-012` |
| Commits | `bf2d8fe` CBE rule, coordinated deadline, timeout message; `bd68ce9` tests and two fixes found by them; `8f271da` deployment runbook and registers (verified tree); the final commit adds this report (docs only) |
| Staging | `deployment/cloudflare-staging` (`97b37b4`) fast-forwards to this branch (checked) |
| Pushed / deployed / migrated remotely | none |

## 3. Requirements

| WO | Status |
|---|---|
| 01 Baseline | COMPLETE. Clean tree at `64aabca`; no 011 commit exists |
| 02 Mistral-first | COMPLETE (kept). Authentication, admin switch, limits, ledger, cache, circuit breaker unchanged |
| 03 CBE extraction | COMPLETE locally; **genuine CBE layouts unconfirmed** (D-112) |
| 04 telebirr extraction | COMPLETE locally (number, principal, charge, total, date/time, status, receiver); payer name not required |
| 05 Fee tolerance | COMPLETE (011B rule kept); principal and total stay separate from Mistral to the claim check |
| 06 Coordinated deadline | COMPLETE |
| 07 Durable timeout | COMPLETE; notification timing limits documented (section 6) |
| 08 Timeout messages | COMPLETE (D-109) |
| 09-13 Approval, rejection, manual disablement, merchant evidence, invitation | COMPLETE (011B, re-verified in the combined suite) |
| 14 Integration tests | COMPLETE (26 new: 18 processor, 8 end-to-end) |
| 15 Deployment verification | COMPLETE locally: verify, image build, modules; single runbook written. Remote steps NOT RUN |
| 16 Handoff | this report |

## 4. Mistral extraction behaviour

* Every supported customer document (CBE and telebirr screenshots, native-text and scanned PDFs) and every official CBE
  receipt PDF/image goes to Mistral first when `MANAGED_OCR=mistral`; structured CBE HTML is read deterministically.
* The model's answer is checked against Mistral's own OCR text. On a document that names CBE (not telebirr) with exactly
  one FT reference, that FT is the reference; if the model put a printed receipt number or invoice id in `reference`,
  the FT replaces it (noted `cbe_reference_relabelled`); any other disagreement, or two FTs, is a conflict and the
  customer types the reference. On telebirr documents the transaction/invoice number is the reference and an injected
  "FT…" line stays a conflict (the existing injection test caught an early version of this rule; fixed before commit).
* Principal, service charge and total debit are separate fields in integer minor units; an amount printed only on a
  balance line is never a principal or total; VAT and the receipt number are kept for official CBE receipts only.
  Missing or uncertain values stay unknown; nothing is calculated or guessed.
* Schema `receipt-v1` unchanged; the prompt changed, so cached results from before are re-read once (small cost).

## 5. Verification, fee tolerance, approval, manual disablement

Unchanged from MC-FINAL-OCR-011B (`docs/runbooks/automatic-payment-approval.md`):

* **Approval:** automatic when independent merchant evidence matches provider, reference, verified receiving account
  and the exact frozen price, the reference is unused and uncontested, nothing conflicts, and the allocation commits.
* **Payer binding:** not required under `REFERENCE_REDEMPTION=true`. The first person to submit a valid unused
  reference is approved (founder-accepted risk).
* **Fee tolerance:** the customer's receipt total may be 0-100 ETB above the price (inclusive, minor units); the
  merchant principal must equal the price exactly. Fees are neither revenue nor commission.
* **Rejections:** every failure ends the attempt with a notice, never the enrollment.
* **Manual commands:** `/approve`, `/approve_statement`, `/sms_accept` and `/link_credit` refuse and are audited unless
  `MANUAL_APPROVAL_OVERRIDE=true`. The default is `false` and it was not enabled.
* **Telebirr credits:** recognized automatically only while the phone has an active, owner-verified association.
* **CBE credits:** come from the official receipt corroborated by the SMS.
* **Invitations:** sent automatically, recoverable, and never duplicated.

## 6. Timeout and cancellation

* Absolute 60 s from acceptance of the attempt; a claim from the reader inherits the receipt's start.
* Worker: leases only jobs with 15 s or more left and ends every lease at the deadline (no fresh allowance for late
  jobs); refuses late results; ends overdue jobs and claims on every processor poll and on the minute cron.
* Processor: at most 50 s, never past lease end minus 7 s. Mistral gets the window minus 10 s for a fallback (all of it
  when under 15 s); each request and retry is cut to the window (`AbortSignal`) and a cut-short request does not trip the
  circuit breaker; a local read starts only with 10 s left and the reader child is stopped at the deadline (1.5 s grace,
  then killed). The download is bounded by the lease.
* Restarts, duplicate delivery and outages cannot extend a deadline (timestamps in D1).
* **Notification timing:** decided exactly; delivered on the next look. Typically 2-5 s after the 60 s while the
  processor polls; up to about a minute later (cron) when it does not. Never early, never twice.

## 7. Configuration and migrations

* **Migrations:** none.
* **Worker variables:** `AUTO_MATCH_CBE_ENABLED` and `AUTO_MATCH_TELEBIRR_ENABLED` (default `false`),
  `REFERENCE_REDEMPTION` (default `false`), `MANUAL_APPROVAL_OVERRIDE` (default `false`, emergency only), and
  `ALLOWED_TEMPLATES` (`cbe-receipt-v1,backend-sms-v1` for genuine evidence). `RECEIVING_ACCOUNTS`,
  `MERCHANT_SMS_SENDERS` and `PAYMENT_FLOW_ENABLED` are unchanged.
* **Cron:** `* * * * *` plus `5 21 * * *`.
* **Processor:** unchanged variables. Keep your existing env file, compose project name and `receipt-state` volume.

## 8. Deployment

`docs/runbooks/release-012-deployment.md` covers, with exact commands:

* Windows preparation, the staging fast-forward and the D1 export.
* The migration check (nothing pending), the Worker dry run and deploy.
* The release archive and SCP to the VPS, environment preservation (copied from your running processor's own folder),
  and a Mistral state backup.
* The default image build under the `:local` tag compose runs (with a `:before-012` rollback tag), recreation under the
  same project, and health checks.
* Association, activation, emergency shutdown and rollback.

While writing it I found that `ovhcloud-vps-deployment.md` §10 tags the image `:<VERSION>` but compose runs `:local`
(MC-REL-012-1). That sequence would silently restart the old image; the new runbook avoids it.

## 9. Genuine acceptance (owner-operated; none of it run)

1. Deploy (runbook sections 1-7) with automatic approval off. `/health` shows Disabled.
2. Fictional Mistral smoke test on the redeployed processor: route `managed`, `submit_reference`, under 50 s.
3. One genuine CBE receipt (the founder's own small transfer): Mistral and local both return the FT reference, not
   the receipt number; record which identifiers and amount labels the genuine receipt prints (D-112, D-104).
4. One genuine telebirr screenshot: transaction number, principal, fee and total read correctly.
5. Association for the merchant phone (`payment-verification.md` §4).
6. Then `automatic-payment-approval.md` §6: telebirr and CBE end to end with automatic approval switched on for one
   provider, fee cases, reuse refused, a never-paid reference timing out with the new message, the shutdown drill.
7. Timing: send a receipt while the processor is stopped; the timeout message arrives within about a minute.

## 10. Risks and release blockers

* **Telebirr SMS authenticity (B-6, MC-PAY-011B-8):** a Telebirr payment is proven by the SMS alone. Nothing verifies
  the sender cryptographically; a forged SMS from "127" to the merchant phone would become a redeemable credit.
  Mitigation until an independent confirmation exists: compare each day's Telebirr credits with the merchant statement.
* **Reference redemption:** the first claimant of a valid unused reference is approved (accepted by the founder).
* **Genuine CBE receipt layout:** the identifier separation and the status line are unconfirmed (D-104, D-112).
* **Release gates outside this code:** Telegram payment-platform compliance; external-OCR privacy authorization for
  genuine receipts.
* **Owner approvals still open:**
  * D-110: the every-minute cron.
  * D-111: the deadline numbers.
  * D-112: the CBE rule.
  * D-102 to D-104 (from 010): the association procedure, manual approval of a disputed CBE transaction, and CBE
    receipts without a status line.
* Not tested here: real network timeouts on the VPS, real processor polling intervals under load, or genuine documents.

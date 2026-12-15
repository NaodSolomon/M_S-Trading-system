# MC-FINAL-OCR-011B: automatic payment verification policy

Written for: the founder (decisions, risks, what to do next) and the person who deploys the Worker.

## 1. Executive summary

The founder-authorized policy is built: CBE and Telebirr claims are approved without an administrator when independent
merchant evidence matches exactly, the customer is told and invited automatically, a 0-100 ETB transaction-fee
tolerance applies to the customer's receipt total, every attempt ends within 60 seconds, and manual approval is
removed from the normal journey (kept only behind an emergency override). Everything is **switched off by default**;
deploying the code changes nothing for customers until the owner turns it on after genuine acceptance.

Verified here with fictional evidence, an in-memory database, mock Telegram and mocked HTTP only:
`npm run verify` on the clean committed tree, exit 0, **850 passed, 2 skipped (the usual opt-in ones), 0 failed**.
Nothing was run against a genuine CBE or Telebirr payment, Telegram, Cloudflare, Mistral or the VPS.

Classification: **LOCAL SYNTHETIC, implemented but awaiting genuine acceptance.** Not production-ready.

**The MC-FINAL-OCR-011 batch this was meant to join is not in this repository.** There is no branch, worktree or
commit for it, and the Worker had no 60-second deadline or Mistral-first Worker change to preserve. I built from the
latest verified payment baseline (010, `97b37b4`) and implemented the deadline myself on the Worker side. If 011 runs
elsewhere, merge it into this branch (or this branch into it) and re-run `npm run verify`; expect textual overlap in
`apps/worker/src/receipts/index.ts` and the processor's read budget (blocker B-1).

Two risks you should read before activating (details in `docs/runbooks/automatic-payment-approval.md` section 7):

* **B-6, new, not covered by the work order:** a Telebirr SMS is the only evidence for a Telebirr payment. With
  automatic recognition a forged SMS to the merchant phone becomes a redeemable credit with no human look.
  CBE is protected by its official receipt page. Recommended meanwhile: reconcile each morning against the Telebirr
  merchant statement.
* **Reference redemption (your decision D-106):** whoever submits an unused verified reference first is approved.

## 2. Git

| | |
|---|---|
| Starting commit | `97b37b4` (MC-FINAL-PAYMENT-010, branch `feature/mc-unified-matching-009`) |
| Branch / worktree | `feature/mc-final-ocr-011b`, `C:\Users\naods\Documents\Projects\Masterclass-enrollment-011b` |
| Commits | `73b337e` policy; `dffa112` type fix; `fa8a21c` acceptance suite; `e163eb4` runbook, registers, config; the final commit adds the Telebirr risk note and this report |
| Verified tree | `e163eb4` (docs added afterwards do not change code) |
| Pushed / merged / deployed | none |

## 3. Work orders

| WO | Status | Evidence |
|---|---|---|
| 10 Automatic verification | COMPLETE (tested, off by default) | `payments/index.ts` `tryMatchClaim`; `auto-approval.test.ts` |
| 11 `payer_not_bound` | COMPLETE | `evaluateMatch` ignores it when `REFERENCE_REDEMPTION=true`; the stricter rule is kept when it is off |
| 12 Manual approval disabled | COMPLETE | four commands refuse and audit; emergency override `MANUAL_APPROVAL_OVERRIDE`; review queue retired |
| 13 Automatic Telebirr recognition | COMPLETE (tested) | `merchant/candidates.ts`; needs the one-time association |
| 14 Automatic CBE recognition | COMPLETE (already built in 010; now ends in approval) | enrichment test cases in the suite |
| 15 Fee tolerance | COMPLETE | `receiptEvidenceReasons`, `FEE_TOLERANCE_MINOR`; matrix test |
| 16 Outcomes | COMPLETE | table in the runbook; each row has a test |
| 17 Invitation | COMPLETE | existing atomic outbox path; recovery and duplicate tests |
| 18 60-second deadline | COMPLETE on the Worker; **B-1 open on the processor** | receipts routes, `expireClaimAttempts`, every-minute cron |
| 19 Configuration | COMPLETE | `REFERENCE_REDEMPTION`, `MANUAL_APPROVAL_OVERRIDE`; existing switches reused; shutdown by `/automatch off` |
| 20 Acceptance tests | COMPLETE for the list (see 6) | 58 new cases |
| 21 Verification and handoff | COMPLETE locally; genuine acceptance NOT RUN | this report, the runbook |

## 4. How it works

* `tryMatchClaim` is the single decision point (receipt-first, SMS-first, retry and the minute sweep all call it).
  Anything that is not a verified, exact, unused, uncontested payment ends the attempt as `rejected` with the reasons
  recorded (`decided_by = system`) and a customer notice; nothing waits for a person.
* `submitClaim` refuses a claim when automatic verification is not fully on for that provider (fail closed), so no
  customer sits in a queue nobody works.
* The allocation batch, the guard trigger, unique keys, commission rule, invitation outbox and refund/revocation are
  unchanged and still the final authority.
* Receipt jobs: 60 s from creation; late results refused; the processor's lease and result calls keep their shape.
* No database migration was added.

## 5. Files

31 files, +1,142 / -138 against `97b37b4`. Worker: `payments/index.ts`, `merchant/candidates.ts` (new),
`merchant/index.ts`, `receipts/index.ts`, `enrollment/service.ts`, `device/index.ts`, `jobs/scheduled.ts`,
`admin/index.ts`, `admin/menu.ts`, `core.ts`, `telegram/customer.ts`, `payments/sms-match.ts`;
`packages/domain/src/index.ts`; config: `wrangler.jsonc`, `wrangler.production.example.jsonc`, `.dev.vars.example`,
`scripts/telegram-commands.json`; tests: `auto-approval.test.ts` (new) and five adapted suites; docs and registers.
Not changed: `services/receipt-processor`, `apps/android-receiver`, the migrations, the customer conversation.

## 6. Tests

| Run | Result |
|---|---|
| `npm run verify` (secrets, l10n, lint, typecheck, test, build dry-run), clean tree | exit 0 |
| Vitest | 61 files passed, 1 skipped; **850 passed, 2 skipped, 0 failed** (792 before this batch + 58 new) |
| New suite `tests/e2e/auto-approval.test.ts` | 58/58 |
| Light receipt-processor image (`docker build`, default stage) | exit 0, 523 MB tag `ms-trading/receipt-processor:011b`; its modules import; processor source unchanged from 010 |
| Migrations | none added; 0001-0013 apply in every test database |
| Android parser tests | not run: the Android tree is unchanged |
| Genuine CBE / Telebirr / Telegram / Mistral / VPS | **NOT RUN** |

The new suite covers, for both providers where it applies: automatic approval with no administrator and no payer
binding, claim-first and evidence-first, M_S Trading price, under and overpayment, wrong account, wrong reference,
late evidence then retry, reused reference, competing and concurrent claims, reversed and refunded credits, a bot
conversation, the fee matrix (no fee, 1.20, 25, 50, 99.99, exactly 100, 100.01, total-only, wrong principal, failed
receipt, manual), Telebirr recognition with, without, revoked and duplicate SMS, CBE SMS plus receipt, contradicting
receipt, unavailable receipt, conflicting receipts, the deadline never undoing an approval, delayed notices, invitation
failure and recovery, duplicate claims, manual commands disabled, the emergency override, and shutdown.

Existing suites were adapted, not weakened: the shared test environment (`tests/helpers/env.ts`) now sets
`MANUAL_APPROVAL_OVERRIDE=true` so the legacy human-review tests still exercise that path (now the emergency path);
the receipt-queue, lease and killed-processor tests moved from the 3 and 10 minute rules to the 60-second rule with
the same safety assertions; the Phase A contract test now pins the processor-facing surface (result schema, route set,
lease reply) instead of whole-file equality for `receipts/index.ts`, because that file had to change.

## 7. Security validation

Kept and tested: exact-price principal; one credit per reference; one allocation per credit and claim; atomic batch
with the guard trigger; the receipt as contradiction-only evidence; identity-bound invitations; device signatures;
audit rows for refused manual commands. New: manual financial commands cannot bypass the automatic rules; shutdown
works by `/automatch off`, by either flag, or by the override; Telebirr recognition stops the moment an association or
device is revoked. Residual risks: B-6 and reference redemption (above).

## 8. Remaining blockers and owner decisions

* B-1 processor total read budget 110 s versus the 60-second deadline (align to about 50 s with the 011 work).
* B-2 no genuine evidence has been used (receipt layouts, fee fields, Telebirr association).
* B-3 Telegram payment-platform compliance and external-OCR privacy authorization.
* B-4 reference-redemption risk; B-6 Telebirr single-source risk.
* D-109 wording for timeouts; D-110 the every-minute cron (needs your redeploy; the cron count stays 2, invocations rise from 288 to 1,440 a day).
* Your existing local `apps/worker/.dev.vars` needs `MANUAL_APPROVAL_OVERRIDE=true` for `npm run smoke:local` and
  `scripts/demo-approve.mjs` (they use `/approve`). The checked-in `.dev.vars.example` has it.

## 9. Owner commands, acceptance, rollback

Exact deployment, D1, OVHcloud and activation commands, the association setup, the genuine acceptance checklists, the
emergency shutdown drill and rollback are in `docs/runbooks/automatic-payment-approval.md` (sections 4, 5 and 6).
Short form: no migration to apply; deploy the Worker with the switches still off; run the acceptance with one provider
on and the override off; no processor redeployment is needed for this batch.

Demonstration, locally: `npm run dev` with the example vars minus `MANUAL_APPROVAL_OVERRIDE`, plus
`AUTO_MATCH_*_ENABLED=true`, `REFERENCE_REDEMPTION=true`; then `scripts/receipt-demo.mjs` and a synthetic device
credit, as in the existing local-testing runbooks.

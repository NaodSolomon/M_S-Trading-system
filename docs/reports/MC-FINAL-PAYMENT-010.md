# MC-FINAL-PAYMENT-010: Unified payment verification (final report)

Date: 2026-12-15. Branch `feature/mc-unified-matching-009`, worktree
`C:\Users\naods\Documents\Projects\Masterclass-enrollment-unified`. Local only: nothing was pushed, merged, deployed or
applied remotely. No live Telegram, banking, CBE receipt, Mistral or email contact.

**Classification of the system: ready for controlled owner-operated acceptance. NOT commercially production-ready.**
No genuine CBE or Telebirr payment has been verified through this backend, and automatic approval is structurally
blocked by the payer-binding decision (D-105).

## 1. Commits

| Commit | Content |
|---|---|
| `415ff76` | Merge of the CBE enrichment checkpoint `8e1667f` into the Telebirr baseline `6664f33` (no textual conflicts) |
| `6684adc` | Receipt-corroborated CBE credits, merchant lookup in matching (P1..P4), account association (0013), allocation and Payment History integration |
| `2eecdb6` | Processor: CBE FT reference and receipt number kept apart in PDF/image receipts |
| `2a4b658` | 0013 foreign-key retention fix, migration and retention tests, consolidated runbook |
| (this commit) | Report and register entries (documentation only) |

Final code commit verified: `2a4b658`. The report commit changes documentation only.

## 2. Verification

| Check | Result |
|---|---|
| `npm run verify` on the clean committed tree `2a4b658` (secrets, l10n, lint, typecheck, tests, build dry-run) | **exit 0**: 61 test files (60 passed, 1 skipped), **792 passed, 2 skipped (the known opt-in skips), 0 failed** |
| Combined baseline after the merge (`415ff76`) | 781 passed, 2 skipped |
| Local wrangler D1, empty scratch database, `migrations apply --local` | 0001..0013 all applied |
| Owner utility SQL on local wrangler D1 | request / verify / activate succeeded; identity change refused by trigger; 3 audit rows |
| Docker `--target paddle` build (local Docker 29.10.1) | exit 0, image `ms-trading/receipt-processor:unified-010`, 2.69 GB; patched modules import and behave in the container |
| Android | Not built or changed (no Android source touched; no emulator used) |

Merge conflicts: none textual. Test changes are deliberate requirement changes, not weakened assertions: the 008
enrichment tests asserted "no credit"; WO-11 requires one. They now assert exactly one credit with its account and
template, and still assert no allocation, entitlement, commission or paid status until a human `/approve`. The 008
test that documented the PDF identifier limitation now asserts the fix.

## 3. Requirement classification

Legend: **C** = Complete and automatically tested. **G** = Implemented but awaiting genuine acceptance. **P** =
Partial. **B** = Blocked. **D** = Deferred.

| WO | Requirement | Class | Notes |
|---|---|---|---|
| 01 | Baseline inspection | C | Both branches clean; shared files identified (device ingest, scheduled job, index) |
| 02/03 | Merge CBE enrichment, combined verification | C | `415ff76`; 781 passed |
| 04 | Retrieval security (HTTPS, exact host, DNS/SSRF, redirects, time and size limits, enrichment off by default) | G | Unchanged from 008 and its tests; genuine CBE retrieval never attempted (prohibited) |
| 05 | FT reference, receipt number, opaque link kept separate; PDF/image limitation | G | Fixed for local reading (`cbe-receipt` profile). Under managed OCR the generic schema plus FT-only filter applies (managed OCR is off) |
| 06 | Receipt status policy | P | Fail-closed kept (missing status = incomplete). Narrow policy proposed, not implemented (D-104) |
| 07 | Mistral-first with local fallback, provenance | G | Unchanged; never activated; field provenance recorded per transaction |
| 08 | Persistent merchant transactions (0012) | C | One per SMS and per receipt link; unique reference |
| 09 | Lookup integrated in matching, both arrival orders, late enrichment, manual/screenshot/PDF references | C | `matchByMerchantTransaction`; claim reference only searches, never creates evidence |
| 10 | Enrichment-completion trigger without duplicate alerts or credits | C | Repeat results: no new credit, no new alert (dedupe keys) |
| 11 | Idempotent, concurrency-safe credits from eligible transactions | C | `INSERT OR IGNORE` + unique constraints; follow-ups conditional on the row; existing statement credit kept |
| 12 | Telebirr reference matching kept | C | Unchanged; now carries priority and association status |
| 13 | Auditable device-account association, owner procedure | C (mechanics) / B (activation) | 0013 + triggers + `scripts/merchant-association.mjs`; activation needs the founder's approval of the procedure (D-102) and genuine evidence |
| 14 | Approval uses an active association without fabricating an account | C | `allocate` and `evaluateMatch`; revoked association or device stops it; the reason names the association |
| 15 | Matching priority P1..P4 | C | In alerts, `/claim`, audit |
| 16 | Exact pricing in integer minor units | C | Frozen price compared; 3,000 / 3,000 / 3,150; commission 50000 minor once |
| 17 | Duplicate and concurrency protection | C | Unique credit per reference; disputed transaction never auto-allocated; one allocation per credit/claim (existing guard) |
| 18 | Automatic-approval readiness (isolated) | C (isolated) / B (genuine) | CBE: auto-allocates once when every gate is enabled and a payer binding is simulated in an isolated DB. Genuine: blocked by D-105 |
| 19 | Manual commands kept | C | `/approve`, `/approve_statement`, `/link_credit`, `/sms_accept`, `/sms_reject` syntax unchanged |
| 20 | Payment History enrichment | C | Additive keys only; Android unchanged |
| 21/22 | Processor concurrency and recovery | C | Existing: one reader shared serially, leases (3 min), retries (5 min, 30 min, max 3), expired leases fail to manual review |
| 23 | Retention | C | Purge keeps working with associations (MC-PAY-010A fixed); cron not activated |
| 24 | Local migration verification | C | Row-preservation test + local wrangler run |
| 25 | Docker build | C | Built locally; not pushed or deployed |
| 26 | Five configuration modes | C | Runbook §2 |
| 27/28/29 | Provider, lifecycle and security tests | C | See §2 |
| 30 | Commit and verify on a clean tree | C | §2 |
| 31/32 | Consolidated runbook and acceptance checklists | C | `docs/runbooks/payment-verification.md` |
| 33 | This report | C | |

## 4. Architecture in one page

* **CBE:** merchant SMS (sender `CBE`, paired phone) -> candidate + pending merchant transaction -> processor retrieves
  the official receipt (enrichment on) -> Worker cross-validates SMS and receipt -> corroborated -> one available
  credit (`cbe-receipt-v1`, account from both sources) -> existing matcher: claim to review, P1 alert -> `/approve`.
* **Telebirr:** merchant SMS (sender `127`) -> extracted candidate -> reference match with the claim (either order) ->
  P1 only with an active association, otherwise P3 -> `/sms_accept` + `/approve` (association) or `/approve_statement`.
* **Association:** `merchant_account_associations` (0013), written only by owner-run SQL, read by `activeAssociation`
  (active row, active device, account in `RECEIVING_ACCOUNTS`).
* **Historical lookup:** `lookupMerchantTransaction(env, provider, reference)` scoped to the configured account; finds
  payments recorded days earlier without a new SMS.
* **Manual fallback:** `/approve_statement <claim> <amount> <reason>` always works when the reviewer has seen the
  statement; a different amount is refused.
* **Payment History:** `/device/payments` keeps its contract; receipt credits add `payerName`, `receiptId`,
  `timeSource`, `provenance`.

## 5. Changed files (this package, after the merge)

Worker: `migrations/0013_merchant_account_associations.sql` (new), `src/merchant/association.ts` (new),
`src/merchant/index.ts`, `src/payments/index.ts`, `src/payments/sms-match.ts`, `src/device/index.ts`;
domain `packages/domain/src/index.ts` (one optional context flag). Processor: `reader.mjs`, `routed.mjs`,
`cbe-receipt.mjs`. Script: `scripts/merchant-association.mjs` (new). Tests: `tests/e2e/merchant-association.test.ts`,
`tests/integration/migrations-0012-0013.test.ts`, `tests/fixtures/telebirr.ts` (new); `cbe-enrichment.test.ts`,
`telebirr-reference.test.ts`, `cbe-receipt.test.ts`, `helpers/device.ts`. Docs: `runbooks/payment-verification.md`
(new), `cbe-receipt-enrichment.md`, `sms-matching.md`, registers.

Unchanged, as required: customer messages, buttons, conversation flow, Payment Information, registration, video,
About, dashboard UI, Android source and Payment History interface, administrator Help, command syntax, attribution,
commission formulas, email, channel admission. The only administrator-visible text changes are alert and `/claim`
match lines (a `P1..P4` prefix and the association wording). No customer-facing text changed.

## 6. Configuration and deployment

No new configuration variable. Required: migrations 0012 and 0013 (additive), Worker redeploy. Processor redeploy is
needed only to use CBE enrichment (mode 3/5). Exact commands, rollback and modes: `docs/runbooks/payment-verification.md`
§2–§3. Telebirr association procedure: §4. Acceptance checklists: §5.

## 7. Founder decisions and blockers

| Item | Type | Effect |
|---|---|---|
| D-102 association procedure | Decision | Needed before the first activation; until then Telebirr approval is `/approve_statement` |
| D-103 disputed transaction: manual `/approve` allowed after a statement check | Decision | Current behaviour; change if you want it refused |
| D-104 CBE receipt without printed status | Decision after acceptance | If genuine receipts print no status, every CBE transaction stays `incomplete` until decided |
| D-105 payer binding | Decision | Blocks any genuine automatic approval |
| Genuine CBE receipt retrieval (format, redirects, access) | Genuine acceptance | Unknown; checklist §5 CBE |
| Genuine Telebirr capture on the merchant phone | Genuine acceptance | Checklist §5 Telebirr |
| External OCR privacy authorization (Mistral) | Release gate | Managed OCR stays off |
| Telegram payment-platform compliance for selling the masterclass | Release gate | Unresolved; outside this package |
| Migrations 0012/0013 not applied remotely; Worker and processor not deployed | Deployment | Owner-operated |

## 8. What was not done

* No genuine data, link, receipt, banking service, Mistral request, Telegram call, email, deployment or remote
  migration (all prohibited).
* WO-06 policy not implemented (needs a decision and a genuine receipt).
* Telebirr credits are not created automatically from SMS even with an association; `/sms_accept` stays the step
  (smallest change; avoids automatic credits from a message type whose genuine format is not yet accepted).
* Managed (Mistral) path does not use the CBE profile for identifiers.
* The existing amount/date/name advisory still runs for a CBE SMS before its receipt is read and may send one extra
  "missing" alert in that window (pre-existing behaviour).

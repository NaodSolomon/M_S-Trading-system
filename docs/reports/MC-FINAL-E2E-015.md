# MC-FINAL-E2E-015: final targeted end-to-end testing

Date: 2026-12-16. Branch `fix/mc-final-e2e-015`, baseline `82026df`. Timebox: 60 minutes.

**No payment logic changed.** This release adds one end-to-end test and one owner-run read-only diagnostic script. Nothing needs deploying.

## 1. Executive readiness assessment

| Readiness | Status | Why |
| --- | --- | --- |
| Local automated functional | **READY** | All six payment journeys pass from registration to channel admission under the deployed policy, with no administrator step. 907 passed, 2 skipped, 0 failed. |
| Deployment | **READY, to be confirmed by you** | The staging worktree is at `82026df`, clean, and its configuration matches the expected values. Whether that is what is live needs the read-only commands in section 12. |
| Genuine client acceptance: Telebirr | **READY to test** | No defect found. The existing credit is approvable when the conditions in section 3 hold. |
| Genuine client acceptance: CBE | **BLOCKED** | The live official CBE receipt came back `unreadable`. The cause cannot be determined from the repository; one of two owner-run checks in section 12 identifies it. |
| Unrestricted commercial launch | **NOT READY** | No genuine payment has been approved end to end, the client's merchant phone has not been accepted, and CBE is blocked. |

Mocked tests are not genuine acceptance. Nothing in this report claims a genuine payment was verified.

## 2. CBE `unreadable`: what is known and what is needed

**Confirmed from the live evidence**

- The SMS link was recognised and the receipt was queued (release 014 works: `mt_ps2cit8hmma5` exists).
- The processor retrieved it: CBE answered HTTP 200 with a content type the processor accepts. Every network, redirect, host, timeout, size and content-type failure has its own code (`network`, `redirect_not_allowed`, `host_not_allowed`, `timeout`, `too_large`, `unsupported`, `http_error`, `unavailable`), so none of those happened.
- `unreadable` is final: the Worker retries only `timeout`, `unavailable` and `network`.

**`unreadable` hides four different causes.** The code paths that produce it:

| # | What CBE returned | Why nothing was read | Where |
| --- | --- | --- | --- |
| 1 | A web page drawn by JavaScript | The page has no visible text until a browser runs it | `cbe-receipt.mjs` `enrichReceipt`, HTML branch |
| 2 | A web page with text but no receipt: an error, "expired", or a block page shown to a foreign server | No amount and no FT reference found | same |
| 3 | A real receipt web page in a layout the reader does not know | Labels not recognised | same, via `extractCbeReceiptText` |
| 4 | A PDF or image | Mistral unavailable or refused and the local reader found no fields, or no time was left | `routed.mjs` `localFallback`, `reader.mjs` |

Cause 1 is reproduced by an existing test and by the new probe on a fictional JavaScript-only page (`result: 'unreadable'`). Which cause applies to the genuine receipt is **unknown**: I did not fetch the genuine link, as instructed.

**Is a browser (Playwright, Chromium) needed?** Not established. Only cause 1 could need one, and even then the page's own data request is usually enough. No browser was added.

**Remaining evidence requirement** (either one; both are in section 12):

1. The processor log lines around 04:36Z. A `receipt route:` line directly before the `enrichment mt_ps2... -> unreadable` line means cause 4; no such line means causes 1 to 3.
2. The probe `scripts/cbe-receipt-probe.mjs`, run with the link from the merchant phone's own SMS. It prints only the shape of CBE's answer and separates all four causes.

**One consequence to decide.** `mt_ps2cit8hmma5` is now `failed` and is never read again; release 014's re-queue only covers SMS that were never queued. After the cause is fixed, that existing CBE payment still cannot verify by itself. Either a new CBE payment is used at acceptance, or you reset that one row yourself. I did not build a recovery mechanism and did not touch live records.

## 3. Telebirr timeouts

**No defect found. No Telebirr code changed.**

- The five `verification_timeout` claims are historical (your clarification). The timeline agrees: `c_uq8gg7nngt6v` and `c_babcndzhvr7e` were submitted at 04:31 and 04:33Z, before the CBE receipt was even read at 04:36Z. A claim with no matching unused merchant credit waits 60 seconds and ends as `verification_timeout`; that is the designed outcome, not a failure of matching.
- Whether those two claims were Telebirr or CBE, and whether an exact credit existed, is not known from here. Query C in section 12 shows it without printing references.
- Locally, under the deployed policy, a Telebirr SMS sent through the phone's signed route becomes a credit under the active link and a matching screenshot, PDF or typed reference is approved at once (section 4).
- Credit `k_3ez5sm9smkmi` is approved on a fresh attempt when: enrollment `pending_payment`, price equals the credit amount, credit `available`, payment within 72 hours of registration, phone link `active`, fewer than 5 attempts in 24 hours. Your earlier query confirmed all of these.

**Duplicate `claim_auto_rejected` event.** Cause found: the every-minute cron and the processor's job poll both call `expireClaimAttempts`, and can reach the same claim at the same moment. The claim update is guarded (`WHERE status IN ('pending','review')`), so the claim is rejected once; the customer notice has one key per claim, so it is sent once. Only the audit row is written twice. It is cosmetic, not a payment-state problem, and was left unchanged as instructed.

## 4. Test matrix: six positive journeys

New test: `MC-FINAL-E2E-015: the six payment journeys end in admission` in `tests/e2e/payment-audit-013.test.ts`. Each journey uses its own fictional transaction and the staging configuration.

| Journey | Result |
| --- | --- |
| CBE screenshot | PASS |
| CBE PDF | PASS |
| CBE typed reference | PASS |
| Telebirr screenshot | PASS |
| Telebirr PDF | PASS |
| Telebirr typed reference | PASS |

Each one runs: Telegram registration, frozen price 3,000 ETB, merchant SMS through the phone's signed `/device/events` route, (CBE) official receipt through the enrichment worker and cross-validation, (Telebirr) credit under the one-time `/associate` link, customer receipt through the bot, the Worker job queue, the processor's poller and Mistral-first router, automatic matching, one allocation, enrollment paid, entitlement, invitation through the outbox, a stranger with the forwarded link declined, the paying customer admitted, and no administrator action.

**PASS here means "passes locally with the mocks in section 6".** For genuine payments: Telebirr is untested, CBE is blocked (section 2).

## 5. Negative scenarios (existing tests, all passing)

| Scenario | Test (in `payment-audit-013.test.ts` unless noted) |
| --- | --- |
| Wrong reference, wrong principal, receipt with no merchant evidence | "no evidence, a wrong reference, a wrong merchant principal: rejected; ... a correct retry is approved" |
| Wrong receiving account | "wrong receiving account, or a principal that differs between SMS and receipt: no credit" |
| Duplicate reference, competing claim | "a used reference, the same SMS twice, the same receipt twice and two customers at once never pay twice" |
| Ambiguous or conflicting reference | "a CBE SMS without a recognised official receipt link ... (also two different links)"; "a conflicting receipt reference still gives no credit" |
| Unauthorized device or sender | "an SMS from a sender the owner did not authorize is refused"; `device-reconciliation.test.ts` "rejects replayed nonce, revoked and unknown devices" |
| SMS after a failed attempt, then a successful retry | "the customer first, the merchant SMS afterwards"; "attempts that timed out before the telebirr SMS arrived do not lock the customer out" |
| Deadline expiry, invitation failure and recovery | "a late processor result creates nothing; the invitation survives a Telegram failure without a second allocation" |

## 6. Mocked boundaries

- **Telegram**: mock API (messages, files, invite links, join requests).
- **Mistral**: the provider's HTTP reply is mocked; the router, validation and Worker contract are real. No paid request.
- **Official CBE receipt**: retrieval is mocked and returns a fictional HTML page in an **assumed** layout. The real layout has never been seen. This is the boundary where the live system fails.
- **Merchant phone**: a synthetic device key signs requests as the app does; the SMS text is fictional in the genuine format. No physical phone.
- **Database**: in-memory SQLite with the real migrations, not D1.
- **PDF and screenshot bytes**: placeholder files; their content comes from the mocked Mistral reply, so local OCR accuracy is not measured here.

## 7. Confirmed defects and corrections

| Finding | Severity | Action |
| --- | --- | --- |
| Live CBE receipt `unreadable`, cause undetermined | Blocks CBE | No code change (no reproducible evidence). Diagnostic procedure added. |
| `unreadable` does not say which of four causes | Diagnostic gap | Owner-run probe script added; no processor change, so no rebuild. |
| A `failed` merchant transaction is never re-read | Operational limit | Not changed. Decision for you (section 2). |
| Duplicate rejection audit row | Cosmetic | Not changed. |
| Telebirr matching | None found | Not changed. |

## 8. Files changed

- `tests/e2e/payment-audit-013.test.ts`: six-journey test; `sendReceipt` can send a PDF.
- `scripts/cbe-receipt-probe.mjs`: new, owner-run, read-only.
- `docs/reports/MC-FINAL-E2E-015.md`, `docs/registers/ISSUES.md`.

No file under `apps/worker/src`, `services/receipt-processor`, `packages`, `apps/android-receiver` or migrations changed.

## 9. Regression results

`npm run verify`: exit 0.

- secrets check OK; 69 messages and 26 buttons checked; lint and typecheck clean.
- 64 test files passed, 1 skipped. **907 passed, 2 skipped (known opt-in), 0 failed.** That is 901 plus the 6 new journeys.
- Worker build (wrangler dry run) OK.
- Processor image and Android APK not rebuilt: their source is unchanged.

## 10. Deployment compatibility

- Worker: `82026df` remains the release. This branch changes no Worker code.
- Processor: `git diff 7011d43 82026df` is empty for `services/`, `packages/`, `deploy/`, so a processor built at `7011d43` is identical to one built now.
- Android: 0.4.0, source unchanged. Migrations: none.
- Local test defaults differ from staging (the local `wrangler.jsonc` has payments and automatic matching off). The parity tests set the staging values explicitly; the staging worktree's `wrangler.staging.jsonc` matches every value listed in the work order, including the every-minute cron.

**Android and "0 recently connected".** Not a software defect on the evidence available. "Connected" means a signed contact in the last 30 minutes. The app contacts the server when an SMS arrives, when opened, and on a 15-minute background schedule that Android may delay or stop (battery saver, no network, app force-stopped, phone off). Five identities are registered because pairings are kept; none is the accepted client phone yet. Device authentication, sender policy on the signed heartbeat, capture, queued upload and offline recovery are covered by existing tests and were not changed. Physical-phone behaviour (permissions, battery settings, real carrier SMS) can only be accepted on the client's phone.

## 11. Remaining genuine-data acceptance requirements

1. Identify the CBE `unreadable` cause (section 12, D or E), then correct it and read one genuine CBE receipt successfully.
2. One genuine Telebirr payment approved end to end on a fresh attempt.
3. The client's merchant phone: paired, SMS permission granted, battery optimisation off for the app, shown as connected in `/diagnose`, one real SMS of each provider captured.
4. One genuine CBE payment approved end to end, after step 1.
5. Duplicate-reference and wrong-amount attempts refused with genuine data.
6. Accepted policy risks unchanged: Telebirr SMS authenticity rests on the paired phone and sender id; the first person to submit a genuine unused reference redeems it.

## 12. Read-only diagnostic commands (owner-operated)

**A. Worker release and configuration** (PowerShell, staging worktree, `apps\worker`):

```powershell
git log --oneline -1                                             # expect 82026df
npx wrangler deployments list --config wrangler.staging.jsonc    # newest deployment is after the 014 commit
```

Then `/diagnose` in Telegram for the effective policy lines.

**B. Processor release and switches** (VPS, in the deployed folder, with the same `-p`/`-f` options you start it with):

```bash
git log --oneline -1    # 7011d43 or later
sudo docker compose -f deploy/receipt-processor/compose.yaml exec receipt-processor printenv CBE_RECEIPT_ENRICHMENT MANAGED_OCR OCR_ENGINE
```

Expect `on` and `mistral`. These three values are not secrets.

**C. The claims and their matching blockers** (no references or customer data printed):

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT c.id, c.provider, c.status, c.entry_method, c.review_reason, round((julianday(c.decided_at) - julianday(c.created_at)) * 86400) AS seconds_open, e.status AS enrollment, e.price_minor AS expected_minor, (SELECT count(*) FROM incoming_credits k WHERE k.provider = c.provider AND k.reference_norm = c.reference_norm) AS exact_credit, (SELECT k.amount_minor FROM incoming_credits k WHERE k.provider = c.provider AND k.reference_norm = c.reference_norm) AS received_minor, (SELECT k.status FROM incoming_credits k WHERE k.provider = c.provider AND k.reference_norm = c.reference_norm) AS credit, (SELECT round((julianday(k.occurred_at) - julianday(e.created_at)) * 24, 1) FROM incoming_credits k WHERE k.provider = c.provider AND k.reference_norm = c.reference_norm) AS hours_paid_after_registration, (SELECT a.status FROM incoming_credits k JOIN merchant_account_associations a ON a.device_id = k.device_id AND a.provider = k.provider WHERE k.provider = c.provider AND k.reference_norm = c.reference_norm ORDER BY a.rowid DESC LIMIT 1) AS phone_link, (SELECT count(*) FROM payment_claims o WHERE o.provider = c.provider AND o.reference_norm = c.reference_norm AND o.id <> c.id) AS other_claims_same_reference, (SELECT count(*) FROM audit_log a WHERE a.action = 'claim_auto_rejected' AND a.subject = c.id) AS rejection_events FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id WHERE c.id IN ('c_babcndzhvr7e', 'c_uq8gg7nngt6v', 'c_j94ev9i3d8d9')"
```

Reading it: `exact_credit = 0` means no merchant payment with that reference had arrived, so the timeout was correct. `exact_credit = 1` with `credit = available`, equal amounts, `phone_link = active` and hours between -1 and 73 means a fresh attempt is approved.

**D. Processor log around the CBE failure** (VPS; no request to CBE):

```bash
sudo docker compose -f deploy/receipt-processor/compose.yaml logs --since 2026-12-16T04:30:00Z --until 2026-12-16T04:40:00Z receipt-processor | grep -E "enrichment|receipt route|managed OCR"
```

**E. The probe.** It makes one request to the official CBE host and prints only the shape of the answer: no link, name, amount, account or reference. Use the link from the merchant phone's own CBE SMS. Run it in both places; a different answer on the VPS means CBE treats the foreign server differently.

PC, repository root:

```powershell
$env:LINK = Read-Host 'CBE receipt link'
Get-Content scripts\cbe-receipt-probe.mjs | node --input-type=module -
Remove-Item Env:LINK
```

VPS (copy `scripts/cbe-receipt-probe.mjs` there first):

```bash
read -rs LINK
sudo LINK="$LINK" docker compose -f deploy/receipt-processor/compose.yaml exec -T -e LINK receipt-processor node --input-type=module - < cbe-receipt-probe.mjs
unset LINK
```

| Probe output | Cause | Next step |
| --- | --- | --- |
| `kind: 'html'`, `textChars` near 0, `scripts` above 0 | 1: JavaScript page | Send the name of the data request the page makes (browser network tab); the retrieval is adjusted |
| `kind: 'html'`, little text, `hasFT: false` | 2: error or block page | Compare PC and VPS; if only the VPS fails, CBE blocks it |
| `kind: 'html'`, much text, `hasFT: true`, `result: 'unreadable'` or few fields | 3: unknown layout | Send a redacted copy of the page text; the labels are corrected |
| `kind: 'pdf'` or `'image'` | 4: document reading | Use the log lines from D |
| `{ ok: false, error: ... }` | Retrieval differs from the live run | Send the code |

## 13. Deployment commands

None. No deployed component changed.

## 14. Rollback

Nothing to roll back. To drop this branch's additions: `git checkout fix/mc-production-finalization-014`. Rolling back release 014 itself is unchanged: `npx wrangler rollback <previous-version-id> --config wrangler.staging.jsonc`.

## 15. Final commit

Tests, probe and report: `ebc7dc1` on `fix/mc-final-e2e-015` (this line was added in the commit after it).

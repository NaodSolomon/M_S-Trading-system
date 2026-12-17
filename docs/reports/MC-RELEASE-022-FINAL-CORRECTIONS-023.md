# MC-RELEASE-022-FINAL-CORRECTIONS-023: final code corrections to release 022

Written for: the founder (owner build, deployment and acceptance).

- Branch: `fix/mc-release-022-final-corrections-023`. It starts from `b4e51de`, the 022 head: code `2dee6a7` plus the docs.
- Started 05:52:49 EAT on 2026-12-17; code and tests finished 06:03 EAT (about 11 minutes of the 58).
- Commits: `bf89716` and `40df697` (manual CBE), `017133d` (browser packaging), `bfbf75e` (Telegram). This report follows them.
- **No migration.** No new package. No pricing, commission or payment-rule change.
- No APK or Docker build was attempted. No live call, deploy, push or remote D1 operation was made.

Status labels used below: **code complete** · **mock-tested** · **owner build pending** · **live acceptance pending** · **explicitly unresolved**.

## 1. Results by scope

| Scope | What changed | Status |
|---|---|---|
| §2 Manual CBE evidence | Captured SMS facts outlive the raw text while a case is open. Approval always needs merchant evidence. Retention is bounded. | Code complete, mock-tested, live acceptance pending |
| §3 Android receiver | **No code change.** Source review found no compile mismatch and no lost or duplicated event path. | Owner build pending, live acceptance pending |
| §4 Telegram concurrency | Holds are per request. Pending notices are tied to their own attempt. Seven race tests added. | Code complete, mock-tested |
| §5 CBE browser packaging | Browser-only Compose override with limits sized for Chromium. The default service is unchanged. | Code complete. Image unbuilt, sizes unmeasured |
| §6 Regression | Full verification: see §6 | See §6 |

## 2. Manual CBE: evidence lifecycle (§2)

### What 022 actually did (traced in code)

- **The daily purge deleted the whole SMS row, not just its text.** For an open manual case it kept a matching SMS for at most 7 days past its purge date, then deleted it. After that, `verifyManual` answered `sms_not_available`. The case stayed open but could never be resolved through the SMS.
- **"Statement only" could approve with no merchant SMS and no device credit.** `evidenceSource: 'statement'` with an empty SMS field created a credit from the reviewer's word alone. That breaks the rule that a statement checkbox or a reviewer assertion alone must never approve.
- The SMS time was never compared with the transaction time the reviewer entered. Only the amount and the account were compared.
- Good, kept as it is:
  - The payment window is checked against the **transaction time**, never the review time.
  - Queue age counts from `queued_at` and survives a reopen.
  - No timer ever rejects a manual case.

### What 023 does

1. **Text versus facts** (`jobs/scheduled.ts`):
   - Raw SMS text (and the receipt link inside it) still ends at most **7 days past purge_after**.
   - After that, only the captured facts stay: device, sender, time, amount, account and reference (if any). They stay only while an open manual case may need them.
   - A row is "needed" in one of two cases:
     - **Reserved by a reviewer for that case:** kept while the case is open.
     - **Unreserved, same amount, inside the case's payment window:** kept at most **30 days past purge_after**.
   - Once the case closes, the normal purge deletes the row.
   - Payer and recipient names in `merchant_transactions` are still cleared at the normal deadline (unchanged).
2. **Verify** (`payments/manual.ts`):
   - No merchant SMS and no existing device credit → `sms_required`, whatever evidence box is ticked. The case stays open for escalation. There is no override.
   - Merchant SMS time more than 1 hour from the entered transaction time → `sms_time_mismatch`.
   - Text expired → accepted only with the captured amount **and** account intact, and only as "Merchant SMS + merchant statement". Otherwise → `evidence_text_expired`.
   - Every other 022 check is unchanged: exact reference and price, ETB, configured account, successful status, payment window, no competing claim, one allocation/entitlement/invite/commission, lease, audit.
3. **Dashboard wording** (`dashboard/page.ts`, three strings):
   - The SMS field says it is required unless a device credit exists.
   - The statement-only option says it needs a recorded device credit.
   - An expired text reads "Text expired under the retention policy… use Merchant SMS + merchant statement with a fresh statement, or escalate to the owner".

### Incomplete parsing and the phone (§2.3): no change needed

- A CBE incoming SMS containing "received / credited / deposited" and an amount is sent as **full text** (`sms_raw`) and stored as a candidate even when no field is recognised. CBE SMS never print an FT number, so none is required. Reviewers see it in Merchant SMS and can reserve it. Tests confirm `reference_norm` is null and verification still works.
- Unclear direction (both or neither incoming/outgoing words) sends only a **content-free notice** (time and provider). The server records an audit line and an admin alert, never a candidate or credit.
  - **Recovery limit:** such a payment can only be approved through the merchant SMS path once the merchant phone receives a clear SMS. Otherwise it needs a new owner-approved merchant evidence policy. 023 escalates; it does not weaken the checks.

### What support should know

| Situation | What happens |
|---|---|
| Case waits 2 min, 24 h, a week | Stays open, oldest first. Nothing expires it. The customer gets no timeout message. |
| SMS text older than retention + 7 days | Text gone, facts kept. Verify with "Merchant SMS + merchant statement" against a fresh statement. |
| Long wait expected (over 30 days past the SMS purge date) | Reserve the SMS for the case, so it stays while the case is open. |
| No merchant SMS at all | Verify is refused. Escalate. The owner gets a fresh official merchant statement **and** a captured SMS or device credit. A statement alone does not approve. |
| Ambiguous SMS (content-free notice) | Not approvable through this path. Escalate (policy limit above). |

### Tests (in `tests/e2e/integrated-022.test.ts`)

- Waiting past 120 s, 24 h and retention expiry, keeping its age.
- Expired text refused with the official-receipt option.
- SMS time mismatch.
- Approval with retained facts + statement: exactly one allocation, entitlement, commission and invite.
- No SMS: all three evidence options refused, a fake SMS id refused, four audited refusals, escalation works.
- Wrong SMS amount or account, payment before or after the window, expired text without an amount: nothing written.
- OTP, unauthorized sender and content-free notice: no candidate, no credit.
- The 022 retention test now checks every step:
  - text kept, then cleared;
  - facts kept;
  - a reserved row pinned past 30 days;
  - an unreserved row deleted;
  - an SMS outside the window never kept;
  - the row deleted after the case closes.

  Before 023 it only checked "row deleted after 8 days".

## 3. Android receiver source (§3)

Source review only. There was no SDK and no Gradle cache on this PC, so nothing was compiled.

- **Compile-level, checked by hand:**
  - Every app → parser call matches a public parser symbol and signature.
  - Every `when` covers all cases.
  - The heartbeat keys match the strict contract.
  - The manifest classes exist.
  - 022 changed only versionCode 5 / versionName 0.5.0 in Gradle.
- **Pipeline:**
  - Enqueued on receive (encrypted file write, then one-time work).
  - Resumed in `MainActivity.onStart` and by WorkManager's own persistence across reboot.
  - Worker class and input keys are unchanged, so work queued by 0.4.0 still resolves.
  - Event ids are deterministic, and `UNIQUE(device_id, event_id)` turns retries into `duplicate`.
  - Backoff is bounded: 10/20/40 s, then every 60 s about 60 times, then the 15-minute periodic sync.
  - Queue files are deleted **only for acknowledged ids**.
  - Refused events are removed and counted on the phone and the server.
- **Clock skew** cannot future-date a transaction:
  - `occurredAt` is the earlier of service-centre time and arrival time.
  - The server enforces +5 min / −30 days on its own clock.
  - Template credits skip that min(), but the production build has no templates.
- **Gaps found, not fixed** (design decisions, explicitly unresolved):
  1. Whole-request signature refusals (`bad_signature`, `stale`, `replay`) are not counted on the server. They look like "no recent contact".
  2. A 400 on `/device/events` blocks the queue and the heartbeat behind it.
  3. `sent` counts attempts (accepted/duplicate/refused are the reliable numbers).
  4. A queue file that can no longer be decrypted (Keystore key lost) is never removed. Fifty such files would block the queue.
  5. Consent revocation stops new raw captures; captures already queued still upload.
- **Parser tests: not run this time.** No Gradle distribution is available offline. The parser is unchanged since `f11aa46` (36/36 then).
- **F8 (Doze, OEM standby, force-stop): not proven fixed.** It needs the physical phone.

## 4. Telegram concurrency (§4)

What was already sound:
- Every pending notice ("being verified", "awaiting review", "already open") is rendered **after** its outbox lease and re-checks its claim.
- An invitation exists only after the allocation.
- An invitation that finds another in-flight row for the chat waits 3 s, picked up on the next run.

Together these rule out the stale-after-invite order across concurrent outbox runs. A dead send's lease (5 min) delays the invitation; the retried notice is then skipped.

Two real gaps, fixed:
1. **Holds released by the wrong request.**
   - `releaseChat` cleared *every* hold of the chat.
   - A second message from the same customer, answered while the first request was still sending "being verified", released the first request's hold. An invitation could then overtake it.
   - Holds are now scoped per update with `AsyncLocalStorage`: the webhook update, a finished receipt and an outbox notice each release only their own. Outside a scope the old behaviour stays.
   - The 30-second hold bound is unchanged.
2. **Notice scope.**
   - A finished-receipt notice now carries its `claimId` and is sent only while *that* attempt is open.
   - A retried notice of an ended attempt is no longer sent when the customer has started a new one.
   - Older rows without `claimId` behave as before.

Tests:
- In-flight pending send with a slow Telegram (deterministic gate) while the payment is verified: the invitation waits, then follows. One link, one allocation.
- Two simultaneous outbox runs: one link.
- Paid customer: no receipt step and no pending message.
- Retried old-attempt notice skipped.
- Manual approval while an "awaiting review" notice is queued: the notice is dropped, the inline answer given at submission is kept, one invitation.
- Invitation failure (500), then recovery: no second allocation.
- Per-request hold.
- Both fixes were mutation-checked: their tests fail with the fix removed.

**Not promised:**
- Exactly-once network delivery. If Telegram accepts a message but the response is lost, the send is retried.
- For a lost `createChatInviteLink` response, the retry creates a second link for the same entitlement. The join request is still checked against the entitlement, so no extra access results.

## 5. CBE browser packaging (§5)

New `deploy/receipt-processor/compose.browser.yaml`. It applies only when added with `-f`, and it does **not** switch `browser_json` on.

| Setting | Default service (unchanged) | Browser profile |
|---|---|---|
| image | `:local` | `:browser` (rollback image untouched) |
| mem_limit | 1g | 1536m |
| pids_limit | 64 | 512 (Chromium ≈ 4–6 processes, 80–150 threads; pids count threads) |
| shm_size | default | 256m |
| /tmp | 64m | 256m, replaced via `!override` (Compose ≥ 2.24) |

- These values are **estimates**, not measurements.
- `read_only`, `cap_drop: ALL`, `no-new-privileges`, user `node` and `cpus: 1.0` are inherited unchanged. No privileged mode and no SYS_ADMIN were added.
- Validated with client-side `docker compose config` only. Docker Desktop was not started and nothing was built.
- Code confirmed:
  - `direct_json` never launches a browser.
  - Launch failure fails closed.
  - Browser and context close in `finally`.
  - Only two official hosts are allowed.
  - The receiving-account check is not relaxed.
  - 401/403/challenge are final.
  - The manual route never triggers retrieval.
- Cleanup tests were extended to cover a timeout and an error after launch: 31/31 passed.
- **Risks:**
  - Playwright starts Chromium with `--no-sandbox` by default; that is what works with `cap_drop: ALL`.
  - At `cpus: 1.0` a slow page may hit the 30 s cap (unmeasured).

## 6. Verification

| Check | Result |
|---|---|
| Baseline `npm run verify` on `b4e51de` (before changes) | exit 0: 1,205 passed, 2 skipped |
| Final `npm run verify` on `bfbf75e` (secrets, l10n, lint, typecheck, tests, build) | exit 0: 77 files passed + 1 skipped; **1,216 passed, 2 skipped, 0 failed** (+11: 10 new e2e, 1 new browser unit) |
| `tests/e2e/integrated-022.test.ts` | 28/28 (18 from 022 + 10 new) |
| `tests/unit/cbe-browser-retrieval.test.ts` | 31/31 |
| Typecheck | clean |
| Worker dry-run bundle | Total Upload 1378.87 KiB, gzip 300.76 KiB |

Still true from 022, no change:
- PDF intake is OFF by default.
- Screenshots and typed references work.
- Manual CBE has no deadline.
- Telebirr automatic matching and its 120 s deadline are unchanged.
- Dashboard polls every 3 s with ETag.
- Gmail adapter, send-only scope, ambiguous-send handling and the test-only recipient in staging are unchanged.

Not re-audited in 023: the report payload privacy.

## 7. Owner steps

### 7.1 APK 0.5.0 (owner build pending)

Run in `apps\android-receiver`, with the usual G: SDK and Gradle home mounted:

```powershell
.\gradlew :parser:test :app:assembleProductionDebug
apksigner verify --print-certs app\build\outputs\apk\production\debug\app-production-debug.apk   # must match the 0.4.0 certificate
adb install -r app\build\outputs\apk\production\debug\app-production-debug.apk
```

- It must be signed with the same `%USERPROFILE%\.android\debug.keystore` as 0.4.0. Never create a new key.
- **Never uninstall.** Uninstalling wipes the pairing key and creates an unlinked device id.
- If the install reports `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, stop.
- Afterwards, Details must show the same device id, and Sync must succeed.

### 7.2 Staging Worker (round 2)

- Config: `apps\worker\wrangler.staging.round2.jsonc`, binding `DB`, database `840bd5d6-ac64-4098-9fcf-b0a9352701b5`.
- The archived `1a663198-6d25-403e-a7e3-6668a5795c7b` is never touched.
- **023 adds no migration.** The 022 preconditions still apply: back up, then apply 0016 and 0017 (and 0015 if missing).

```powershell
$CFG = "wrangler.staging.round2.jsonc"
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-023-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler d1 migrations list DB --remote --config $CFG
npx wrangler d1 migrations apply DB --remote --config $CFG
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-023
npx wrangler deploy --config $CFG
npx wrangler deployments list --config $CFG | Select-Object -First 8
```

- Vars as in `docs/runbooks/integrated-release-022-staging.md` §2: add a `reviewer` to `DASHBOARD_ROLES`, and leave `PDF_RECEIPT_ENABLED` unset.
- Manual CBE stays off until Dashboard › Support after the smoke checks.
- **Rollback:**
  - Back to 022: `npx wrangler rollback <previous version id> --config $CFG`. There is no schema difference.
  - Back to 021: release 021 cannot handle open manual cases. Drain or decide every open case first (022 runbook §7).

### 7.3 Optional browser retrieval (only after CBE's written permission)

```bash
docker build -f services/receipt-processor/Dockerfile --target browser -t ms-trading/receipt-processor:browser .
# probe exactly as docs/runbooks/cbe-browser-002.md §4B (hidden link prompt). PASS only with transactionHttpStatus=200,
# validJson=true, financialSchemaCompatible=true, errorCategory=null, issues=[]  (HTTP 200 alone proves nothing)
# then in the processor env file: CBE_RECEIPT_RETRIEVAL=browser_json and CBE_AUTOMATED_ACCESS_AUTHORIZED=yes
docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.yaml up -d --no-build
docker stats --no-stream            # record real memory / pids
# rollback: remove CBE_RECEIPT_RETRIEVAL (or set direct_json), then
docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build
```

- On 401, 403 or an access challenge: stop and ask CBE. Never retry another way.

### 7.4 Gmail

Unchanged from 022. Follow `docs/runbooks/gmail-email-022.md` §1–§3. Secrets go through the authorize script's pipe into `wrangler secret put`, never as arguments.

## 8. Acceptance checklist (additions to the 022 checklist)

- [ ] APK 0.5.0 installed over 0.4.0. Same device id. Telebirr link still shown. Sync succeeds.
- [ ] Phone with screen off for 10 min, then a genuine Telebirr SMS: does it arrive, and how late (F8)?
- [ ] Phone offline, SMS received, back online: uploaded once, no duplicate.
- [ ] Phone clock off by 10 min: the app recovers without re-pairing.
- [ ] Exactly one linked merchant device in `/devices`.
- [ ] Genuine CBE incoming SMS appears under Dashboard › Support › Merchant SMS (no FT needed).
- [ ] Manual case with no SMS: Verify is refused (`sms_required`), Escalate works, the case stays open.
- [ ] Manual case verified with SMS + official receipt: one invitation. No "may take 2 minutes" after it.
- [ ] Customer sends two messages quickly while a payment verifies: the invitation is the last message.
- [ ] Optional: browser probe from the VPS returns compatible financial JSON before any enablement.
- [ ] Amharic review of P-022-01 to P-022-09 (unchanged in 023).

## 9. Explicitly unresolved

- Whether the app compiles and the APK builds: owner build pending.
- F8 (Doze, OEM standby): live acceptance pending.
- Browser image size, memory and real CBE page behaviour: unmeasured.
- Ambiguous-direction payments and payments with no captured SMS cannot be approved through the existing checks. Recovery needs a new owner-approved merchant evidence policy. 023 does not change the business policy.
- The receiver's server-side counting of signature refusals, and the queue-blocking 400 (§3 gaps 1–2): design decision for the owner.
- CBE is **not** claimed fixed. Genuine acceptance from the intended VPS with a receiving-account match is still required.

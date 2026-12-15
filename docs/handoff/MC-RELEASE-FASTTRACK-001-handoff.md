# MC-RELEASE-FASTTRACK-001 — Release-readiness handoff

Branch `feature/mc-release-fasttrack-001`, baseline `190013c`. Code commit `171f8fe` (007F processor integration).
Nothing was pushed, deployed, sent or paid for. No VPS, D1, Telegram or Mistral contact.

## 1. Executive summary

The 007F receipt processor (`work/mc-integration-007f` @ `454de8c`, verified, unchanged since report) is now on the
release branch. The 007F code delta (`9471aa1..454de8c`) was applied as a 3-way patch, not a branch merge. The
processor, deploy and `packages/domain` trees are byte-identical to `454de8c`. 007F contained **no** `apps/worker`
change, so nothing from it alters the Worker, and the receipt-result contract (`apps/worker/src/receipts/index.ts`) is
identical to `9471aa1`. `npm run verify` passes. Android parser tests pass and APKs were rebuilt. No production
code defect was found; one test pin needed narrowing (see §5).

| Component | Classification |
|---|---|
| Receipt processor (Tesseract image, managed OCR off) | **Ready for staging deployment** |
| Receipt processor, Mistral-first | **Ready for owner-operated acceptance** after privacy checkpoint P1–P6 and B-03a/B-12/B-13 |
| Android receiver, production-debug APK | **Ready for owner-operated acceptance** (pairing, heartbeat, queue). SMS crediting **blocked**: allowlist empty by design |
| Android production release | **Blocked**: no release keystore, APK unsigned |
| Administration dashboard | **Ready for owner-operated acceptance** (automated tests only; no browser pass this session) |
| End-to-end on staging | **Not tested** (requires owner deployment) |

Nothing is production-ready.

## 2. Final branch and commit

`feature/mc-release-fasttrack-001`: `171f8fe` (code) + the documentation commit that adds this file.

## 3. Completed work

- WO-01: verified `007f` worktree: branch `work/mc-integration-007f`, HEAD `454de8c`, clean except an untracked
  evidence zip. Merge-base with `190013c` is `9471aa1` (007D-A), so 190013c lacked 007D-B, 007E and 007F processor work.
  Only overlapping files: `package.json`, `tests/e2e/telegram-native.test.ts`. Both merged cleanly.
- WO-02: 007F processor integrated; tests for routing, managed OCR (mocked fetch), durable state/ledger, currency,
  leasing, lease expiry, Worker outage, lost acknowledgement, killed processor, token rejection, plain-HTTP refusal all pass.
- WO-03: `:parser:test` 18/18 passed; `assembleSyntheticDebug`, `assembleProductionDebug`, `assembleProductionRelease`
  built offline with the existing SDK (G:\Android\SDK, JDK 17, Gradle 8.14.3 wrapper).
- WO-04/05: code review of price and commission sources plus the existing automated suites (below).

## 4. Incomplete work

- Dashboard desktop/mobile browser viewport pass: not done (time box). Prior evidence: `docs/evidence/mc-integration-006a/dashboard-*`, `007c/regression/dashboard-roles-runtime-8799.md`.
- Synthetic receipt dataset benchmark subset: not re-run (007F evidence covers it; no paid calls allowed).
- PaddleOCR (`--target paddle`) image: not rebuilt. Not needed for the recommended lightweight configuration.

## 5. Defects found and corrected

| Item | Severity | Action |
|---|---|---|
| `processor-worker-contract.test.ts` pinned "no `apps/worker` change since 9471aa1", which is false on any branch carrying the D-81 / MC-FINAL-CONFIG Telegram commits | Test-only | Pin narrowed to `apps/worker/src/receipts` + `packages/contracts`. The line asserting `receipts/index.ts` equals 9471aa1 is unchanged and passes |
| Developer shell had `MANAGED_OCR=mistral`, `MANAGED_OCR_FALLBACK=local`, `MISTRAL_OCR_MODEL=mistral-ocr-4-1` inherited from earlier 007F acceptance (no key) | Environment | Not a code defect: the processor correctly refused to start (exit 2). Cleared for the test run. **Founder: close that PowerShell session or `Remove-Item env:MANAGED_OCR*,env:MISTRAL_OCR_MODEL` before running tests** |

No production code was changed by this assignment.

## 6. Remaining blockers

1. Worker secret `RECEIPT_PROCESSOR_TOKEN` must be set on the staging Worker (owner) and the same value in `processor.env`.
2. Merchant SMS templates: production allowlist is `emptyList()`. Real CBE/Telebirr credits are **ignored** until genuine authorized incoming messages are inspected and templates approved (D02/D03/D04).
3. Release keystore for a commercially signed APK (owner decision).
4. Privacy checkpoint P1–P6 before any genuine receipt goes to Mistral; founder checks B-03a, B-12, B-13.
5. Dockerfile base image digest pin before the first **production** build (runbook §10).
6. Commercial payments, automatic matching: remain disabled (`PAYMENT_FLOW_ENABLED=false`, `AUTO_MATCH_*=false`).

## 7. Receipt processor version to deploy

Commit `171f8fe` on `feature/mc-release-fasttrack-001` (processor = MC-INTEGRATION-007F `454de8c`).
Image: default target (Tesseract, ~523 MB, measured 266 MiB peak), `compose.yaml` only (1 GB / 1 vCPU limits).
Managed OCR **off**. The hybrid PaddleOCR image (2.69 GB, 726 MiB peak) also fits the VPS but is not required.

## 8. Deployment commands (owner-operated)

Owner PC, PowerShell, in this worktree:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-release-qa
$V = "ft001-171f8fe"
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" 171f8fe
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" msadmin@<VPS_IP>:~
```

`git archive` contains only committed files: no `node_modules`, `.dev.vars`, `processor.env` or APKs.

Ubuntu VPS, first time only (private configuration, type the token in the editor, never on the command line):

```bash
sha256sum ~/ms-trading-ft001-171f8fe.tar.gz          # must equal the PowerShell hash
sudo install -d -m 755 /opt/ms-trading/shared /opt/ms-trading/releases
echo 'RECEIPT_WORKER_URL=https://ms-trading-enrollment-staging.milkyassisay02.workers.dev' | sudo tee /opt/ms-trading/shared/.env
sudo install -m 600 -o root -g root /dev/null /opt/ms-trading/shared/processor.staging.env
sudo nano /opt/ms-trading/shared/processor.staging.env
#   RECEIPT_PROCESSOR_TOKEN=<same 32+ char value as the staging Worker secret>
#   MANAGED_OCR_ENVIRONMENT=staging
sudo ls -l /opt/ms-trading/shared/processor.staging.env   # -rw------- root root
```

Install, build, start:

```bash
V=ft001-171f8fe
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                   /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env  /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:$V .
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current
```

Health and authenticated polling:

```bash
cd /opt/ms-trading/current
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml ps        # Up ... (healthy) within ~20 s
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml logs --tail 30   # "receipt processor polling https://..."; no "token rejected (401)"
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml exec receipt-processor \
  node -e "fetch('http://127.0.0.1:8790/health').then(r=>r.json()).then(h=>console.log(h.lastPollOk, h.managedOcr?.enabled))"
# expect a recent ISO time and false (managed OCR off). Dashboard > Operations > Receipt reader: "Recent contact".
```

Enable managed OCR (only after written approval, P1–P6, Mistral console spending limit):

```bash
sudo nano /opt/ms-trading/shared/processor.staging.env
#   MANAGED_OCR=mistral
#   MISTRAL_API_KEY=<staging key>
#   MISTRAL_OCR_MODEL=mistral-ocr-4-1
#   MANAGED_OCR_FALLBACK=local
#   MANAGED_OCR_DAILY_MAX_USD=2
#   MANAGED_OCR_MONTHLY_MAX_USD=10
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml exec receipt-processor node services/receipt-processor/managed-admin.mjs status
# emergency off without restart:
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml exec receipt-processor node services/receipt-processor/managed-admin.mjs disable
```

Logs, stop, restart:

```bash
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml logs --tail 50 -f
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml stop      # stop_grace_period 75 s lets a leased job finish
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml start
sudo docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml restart
```

Full detail: `docs/runbooks/ovhcloud-vps-deployment.md` §10–§17, `docs/runbooks/mistral-ocr-acceptance.md`.

## 9. Android APKs (built from 190013c Android sources, unchanged by this branch)

| File | Application ID | Version | Flavor | Signing | SHA-256 |
|---|---|---|---|---|---|
| `apps\android-receiver\app\build\outputs\apk\production\debug\app-production-debug.apk` | `et.masterclass.receiver` | 0.3.0 (3) | production | **Debug** certificate (CN=Android Debug) | `a86ace544bc44bf4d8da3666ae0fd35fd4f2fdb8b94e4475436b9f6479385624` |
| `apps\android-receiver\app\build\outputs\apk\synthetic\debug\app-synthetic-debug.apk` | `et.masterclass.receiver.synthetic` | 0.3.0-synthetic (3) | synthetic | Debug | `41ac015a0badccd7a4e8ee864781cc947ba67b6f648d4f9ae99442456f237843` |
| `apps\android-receiver\app\build\outputs\apk\production\release\app-production-release-unsigned.apk` | `et.masterclass.receiver` | 0.3.0 (3) | production | **Unsigned**: cannot be installed | `5cdcf878eeab53924a9fb4d104c51ea35f89e9d7f74723141138145ae9343244` |

Paths are relative to the worktree root. APKs are build output (git-ignored), so rebuild with
`cd apps\android-receiver; .\gradlew.bat --offline --no-daemon :parser:test :app:assembleProductionDebug` if they are cleaned.

The production-debug APK is a **demonstration build**, not a commercially signed release. Use the production flavor on
the merchant phone: it enforces `https://`, cleartext off, and its template allowlist is empty, so it pairs, sends
heartbeats and reports status but forwards **no** SMS content. The synthetic flavor accepts invented templates and
cleartext loopback, and its events are refused by a production Worker; never install it on the merchant phone.

## 10. Installation and pairing (owner authorization required; do not uninstall existing apps)

```powershell
adb devices                                     # Galaxy M13 listed as "device" (USB debugging on)
adb install -r "C:\Users\naods\Documents\Projects\Masterclass-enrollment-release-qa\apps\android-receiver\app\build\outputs\apk\production\debug\app-production-debug.apk"
adb shell dumpsys package et.masterclass.receiver | Select-String versionName
```

If an earlier build signed with a different key is installed, `-r` fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`.
Stop and decide. Do not uninstall without owner approval (it deletes the device key and queue).

Pairing:
1. Admin in Telegram (staging bot): `/paircode` gives an 8-character code, single use, valid 15 min.
2. In the app: server `https://ms-trading-enrollment-staging.milkyassisay02.workers.dev`, enter the code, Pair.
3. Grant SMS permission when Android asks. The app requests RECEIVE_SMS only, no READ_SMS.
4. Telegram `/devices` lists the device; dashboard Operations shows a recent heartbeat.
5. Lost or replaced phone: `/revoke_device <id>`, then pair again.

Background operation on Samsung (Android 14):
- Settings > Apps > Receiver > Battery > **Unrestricted**.
- Settings > Battery > Background usage limits: make sure Receiver is not in **Sleeping / Deep sleeping apps**; add it to **Never sleeping apps**.
- Settings > Apps > Receiver > Mobile data: allow background data. Data saver must not block it.
- Do not "Force stop" the app: Android then blocks SMS broadcasts until it is opened again.

## 11. Dashboard access

Admin sends `/dashboard` to the bot and receives a single-use sign-in link. Opening it sets the session cookie.
A reused or expired link is refused. Roles and session rules are covered by `tests/**/dashboard-auth.test.ts`.
Staging: `https://ms-trading-enrollment-staging.milkyassisay02.workers.dev/dashboard`.

## 12. Automated test results (this session, commit 171f8fe, clean environment)

- `npm run verify`: **PASS**. secrets:check OK (723 files), l10n check, eslint, tsc, vitest **552 passed, 2 skipped,
  0 failed** (44 files), Worker `wrangler deploy --dry-run` build 1167.58 KiB / gzip 247.70 KiB.
  The build reports `PAYMENT_FLOW_ENABLED=false` and `AUTO_MATCH_CBE/TELEBIRR_ENABLED=false`.
- Includes: processor-worker-contract, receipt-processor (real child process vs real Worker routes: lease, expiry,
  outage, lost ack, killed processor, rejected token), receipt-queue, receipt-routing, managed-ocr, managed-state,
  financial-integrity, device-reconciliation, enrollment-access, dashboard-auth, dashboard-reports, analytics.
- Android: `:parser:test` 18 passed, 0 failed. Three APK variants: BUILD SUCCESSFUL.

## 13. Manual acceptance checklist (owner)

- [ ] Processor container `healthy`, logs show polling, `/health.lastPollOk` recent, `managedOcr.enabled=false`.
- [ ] Wrong token in `processor.staging.env` gives `token rejected (401)` in the logs, never the token itself; restore the correct token and recreate.
- [ ] Fictional image receipt via staging bot: reference extracted, claim waits in review, **no** access granted.
- [ ] Fictional PDF receipt: same.
- [ ] Unreadable image: customer is asked to type the reference (manual fallback).
- [ ] Same receipt sent twice: one claim.
- [ ] `docker compose stop` mid-job, then `start`: job finishes once after the lease expires.
- [ ] APK installed, paired, `/devices` shows it, heartbeat visible after 15+ min with the screen off.
- [ ] Airplane mode 10 min, then back on: status recovers without user action.
- [ ] A non-merchant SMS: nothing sent (status counters unchanged except "ignored").
- [ ] `/dashboard` link works once; second open refused; a non-admin Telegram user gets no link.
- [ ] Dashboard pending claims show the receipt result and the persisted order price; manual approve requires credit evidence.
- [ ] CSV export downloads; date and source filters change the counts; empty state renders on an empty date range.
- [ ] Mobile viewport (phone browser): claims list and review controls are usable.

## 14. Integration requirements with MC-HOTFIX-002 (feature/mc-telegram-final-001)

Verified: payment matching uses persisted `claims.price_minor` (`expectedAmountMinor: claim.price_minor`);
statement approval refuses any amount other than the order price; commission is
`affiliateCommission({pricing_basis, affiliate_id, price_minor})` = persisted price − fixed 500 ETB, only for
`pricing_basis = 'influencer1_link'`. No hardcoded fee exists in `apps/worker/src`. Therefore the revised pricing needs
**no** change in processor, dashboard or reconciliation code, provided MC-HOTFIX-002:

1. Persists the payable fee in `enrollments.price_minor` at enrollment time (Kmoney 300000, Bertemios 300000, organic 315000).
2. Keeps Kmoney enrollments on `pricing_basis = 'influencer1_link'` with `affiliate_id` set (gives 50000 commission / 250000 company share).
3. Keeps Bertemios on a basis other than `influencer1_link` (currently `influencer2`), and organic likewise, so no commission row is written.
4. Does **not** change `AFFILIATE_COMMISSION_MINOR` or `affiliateCommission` unless Kmoney commission changes from 500 ETB.
5. Note: `tests/e2e/processor-worker-contract.test.ts` pins `packages/` changes since `9471aa1` to exactly
   `packages/domain/src/receipt.ts` (blob `CHECKED_DOMAIN_BLOB`). If MC-HOTFIX-002 edits **any** file under `packages/`
   (for example pricing in `packages/domain/src/index.ts`), that assertion fails after merge. Expected resolution: extend
   the pin to name the pricing file, after confirming the receipt-result schema is untouched, and re-run `npm run verify`.
6. Existing enrollments keep their stored price; the reference fee 3,300 ETB is display-only.

## 15. Recommended merge strategy

Both branches start at `190013c`; this branch changes no Telegram handler, pricing or campaign file.

1. Finish and verify MC-HOTFIX-002 on `feature/mc-telegram-final-001`.
2. On a new integration branch from `feature/mc-telegram-final-001`:
   `git cherry-pick 171f8fe <docs commit>`
   Expected conflicts: none in code. Possible trivial conflict only in `package.json` scripts (keep both) or
   `tests/e2e/telegram-native.test.ts` (keep both the `workerResult` import/call and the hotfix's message expectations).
3. Run `npm run verify` with `MANAGED_OCR*` unset. Resolve item 14.5 if `packages/` changed.
4. Founder deploys the Worker from the integration branch; the processor can be deployed from `171f8fe` independently,
   because its Worker contract is unchanged.

Do **not** merge `work/mc-integration-007f` itself: it is based on `9471aa1` and carries 007F-era registers
(`docs/registers/*`, `docs/decisions/REGISTER.md`) and evidence that conflict with this branch's registers. Its code is
already here via `171f8fe`.

## 16. Rollback

Processor (keeps the state volume and usage ledger):

```bash
P=<previous release dir name>
cd /opt/ms-trading/releases/$P
sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
```

First deployment (no previous release): `docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml down`.
Customers then get the manual-reference path. Leased jobs return to the queue when the lease expires.
Managed OCR only: `managed-admin.mjs disable`, or remove `MANAGED_OCR=mistral` and recreate.
Android: reinstall the previous APK with `adb install -r` (same signing key), or `/revoke_device <id>` to stop all of its uploads.
Code: `git revert 171f8fe` on the release branch restores the 190013c processor.

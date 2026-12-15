# MC-FINAL-INTEGRATION-001: release candidate handoff

Written for: the founder (owner-operated deployment). Local only: nothing pushed, deployed, applied to a remote database, or sent to Telegram or the VPS.

## 1. What this is

Branch `release/mc-final-001`, worktree `C:\Users\naods\Documents\Projects\Masterclass-enrollment-final-release`, built from `bf44f16` (Telegram branch) plus the five receipt/Android commits cherry-picked in order (`-x` records the source commit in each message):

| Source | Integrated as | Content |
|---|---|---|
| 171f8fe | a1c15e1 | Receipt processor 007F (Mistral-first, off by default) |
| 8f93ad9 | 80126c6 | Release-readiness handoff (doc) |
| 9f33db2 | 972e5b0 | Authorized merchant SMS capture, SMS candidates, payment history (migration 0011) |
| 9a4df2a | 61c685c | Dashboard sign-in chip test |
| 51d5ef3 | 76494d1 | Android 0.4.0 (code 4) |
| (this batch) | see `git log -1` | Integration fixes below |

Ancestry: the release branch forked from `190013c`, so it did not contain the pricing (b6cd9af) or the administrator-menu (bf44f16) work; the five commits are linear. The old 007F and 007C branches were not merged. `0010_founder_demo.sql` (007C) is not in this branch.

## 2. Conflicts and corrections

- **One conflict, `apps/worker/src/admin/index.ts`** (imports and `/help`): both sides kept: the video type import plus `onCreditRecorded`, and my grouped `/help` plus a "Merchant SMS" line. `core.ts`, `package.json`, `dashboard/auth.ts` and the shared contracts merged cleanly.
- **Administrator menu:** `sms_candidates`, `sms_accept`, `sms_reject` added to `admin/menu.ts` and to `scripts/telegram-commands.json` (31 administrator-only commands). The existing test fails if any registered command is missing from the menu. Customer menu unchanged (`/start /status /help`).
- **`sms-capture.test.ts`:** its fixtures assumed M_S Trading at 3,300 ETB. Updated to 3,150 (SMS text, claim amount, expected credit, statement amount). Assertions are the same; two were added (below).
- **`processor-worker-contract.test.ts`:** it pins the files that changed under `packages/` since Phase A. The pricing helper `referencePrice` (b6cd9af) adds `packages/domain/src/attribution.ts` to that list, so the pin now lists three files. The receipt-result schema (`apps/worker/src/receipts`) is still asserted byte-identical to Phase A (`9471aa1`), and `receipt.ts` is still pinned by blob.

## 3. Verification (this worktree, `MANAGED_OCR*` / `MISTRAL*` not set in the shell: none were inherited)

| Check | Result |
|---|---|
| `npm run verify` | exit 0: secrets OK (734 files), 65 messages / 25 buttons, lint and typecheck OK, **584 passed, 2 known opt-in skips, 0 failed**, build 1,199.45 KiB (gzip 257.80 KiB) |
| Kotlin tests (`:parser:test`, app unit tests, both flavors) | 26 passed, 0 skipped, 0 failed |
| Android build | BUILD SUCCESSFUL (production debug + synthetic debug) |

Financial compatibility (all in the suite): prices Kmoney 3,000, Bertemios 3,000, M_S Trading 3,150, reference 3,300; Kmoney commission 500 ETB; 100 + 100 + 100 paid enrollments = 915,000 ETB gross, 50,000 commission, 865,000 company share; frozen historical prices. **Access:** `sms-capture.test.ts` now asserts that after `/sms_accept` (and a receipt claim) there are zero entitlements, zero invitations and no paid enrollment, the claim is in review, and exactly one entitlement exists only after the administrator's `/approve_statement`. Automatic matching and payment collection stay off.

**Receipt processor on OVHcloud (171f8fe / 007F `454de8c`):** `services/` and `deploy/` in this branch are byte-identical to `171f8fe` and `services/receipt-processor` to `454de8c`; the Worker's receipt job/result routes and schema are identical to Phase A, enforced by the contract test. **No processor redeploy is needed.**

## 4. APKs (debug-signed, not commercially signed)

| | Production debug (HTTPS staging) | Synthetic debug (emulator only) |
|---|---|---|
| Path | `C:\Users\naods\Documents\Projects\Masterclass-enrollment-final-release\apps\android-receiver\app\build\outputs\apk\production\debug\app-production-debug.apk` | `...\apk\synthetic\debug\app-synthetic-debug.apk` |
| Application ID | `et.masterclass.receiver` | `et.masterclass.receiver.synthetic` |
| Version | 0.4.0 (code 4) | 0.4.0-synthetic (code 4) |
| SHA-256 | `c9bb79563745b705b4254df05f715e4b5ae43bc6e79dbac5ec2396c544e8f4a8` | `b855e966531e2ff50be89d19ef85600366689ce942e7e5bc31a7e9706ed0417d` |

## 5. Migrations (do not apply from here; owner-operated)

`0001`..`0009` already applied in staging. Pending, in this order: `0010_reference_price.sql` (one nullable column, backfilled), `0011_sms_candidates.sql` (new `sms_candidates` table). Both additive; no number conflicts. Check: `git ls-tree --name-only HEAD apps/worker/migrations/` ends `0009`, `0010_reference_price`, `0011_sms_candidates`.

## 6. Staging Worker deployment (owner-operated; each block is its own PowerShell step)

```powershell
# 1. Bring the code in (fast-forward only; your untracked wrangler.staging.jsonc is kept)
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
git -C $Stg status --short                         # expect only: ?? apps/worker/wrangler.staging.jsonc
git -C $Stg merge --ff-only release/mc-final-001   # staging is at 190013c, an ancestor: fast-forward works
Set-Location $Stg; npm ci; npm run verify

# 2. From here on, every wrangler command
Set-Location "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker"
if (-not (Test-Path ".\wrangler.staging.jsonc")) { throw "Staging configuration file not found" }   # never --env staging

# 3. Back up, then migrate (0010 then 0011)
npx wrangler d1 export DB --remote --config ".\wrangler.staging.jsonc" --output "$env:USERPROFILE\ms-staging-before-release.sql"
npx wrangler d1 migrations list DB --remote --config ".\wrangler.staging.jsonc"     # expect exactly 0010 and 0011 pending
npx wrangler d1 migrations apply DB --remote --config ".\wrangler.staging.jsonc"

# 4. Configuration (edit the untracked wrangler.staging.jsonc; see sections 8 and 10), then build check and deploy
npx wrangler deploy --config ".\wrangler.staging.jsonc" --dry-run --outdir ..\..\dist\worker-staging
npx wrangler deploy --config ".\wrangler.staging.jsonc"          # existing secrets are kept
```

Keep `PAYMENT_FLOW_ENABLED`, `AUTO_MATCH_CBE_ENABLED` and `AUTO_MATCH_TELEBIRR_ENABLED` at `"false"`. The webhook stays registered.

## 7. Campaign prices and names (after the deploy; exact commands in `docs/runbooks/final-configuration.md`)

- **Prices:** read-only before; `UPDATE campaigns SET reference_price_minor = 330000, direct_price_minor = 315000, referral_price_minor = 300000, influencer2_price_minor = 300000 WHERE id = '<CAMPAIGN_ID>';`; read-only after. Existing enrollments keep their frozen prices.
- **Names:** `UPDATE campaigns SET name = '2027 The Elite Circle Masterclass' WHERE id = '<CAMPAIGN_ID>' AND name LIKE '%(SYNTHETIC)%';` and `UPDATE affiliates SET display_name = 'Kmoney' WHERE id = '<AFFILIATE_ID>' AND code = 'CREATOR';` (the code and the link `https://t.me/mstrading1bot?start=ref_CREATOR` do not change).

## 8. Merchant SMS capture (`MERCHANT_SMS_SENDERS`)

A Worker variable (not a secret), in `wrangler.staging.jsonc`: a comma-separated list of `SENDERID:provider`, for example `SENDERID1:cbe,SENDERID2:telebirr`. Rules: **empty or unset means capture is off** (default; the phone then captures nothing and `/device/heartbeat` returns an empty list); the sender id must be the exact id shown on the merchant phone for the genuine CBE or Telebirr message; the provider is `cbe` or `telebirr`. **I do not know the genuine sender ids and did not guess them**: take them from the merchant phone with the merchant's written consent. Captured messages are review candidates only: `/sms_candidates`, `/sms_accept <id> <reason>`, `/sms_reject <id> <reason>`. Accepting records an available credit that still needs a claim, the receiving-account and price checks and your `/approve`.

## 9. Android APK: installation and pairing

Only on a device you are authorized to use, with the merchant's written consent; never uninstall (it deletes the device key).
```powershell
adb devices
adb -s <serial> install -r "C:\Users\naods\Documents\Projects\Masterclass-enrollment-final-release\apps\android-receiver\app\build\outputs\apk\production\debug\app-production-debug.apk"
```
`INSTALL_FAILED_UPDATE_INCOMPATIBLE` means an earlier build was signed with another key: stop and decide. Pair: administrator sends `/paircode` to the bot; in the app enter the staging address (`https://ms-trading-enrollment-staging.<subdomain>.workers.dev`) and the code; grant the SMS permission; press Sync now; `/devices` lists the phone. On Samsung set the app to Unrestricted battery and background data on. The SMS consent toggle in the app controls capture.

## 10. Administrator menu, video, private group

- **Menu sync:** automatic: the administrator's first message after the deploy (for example `/health`) registers the 34-command menu in their private chat. Immediately from the PC: `Set-Location "C:\Users\naods\Documents\Projects\Masterclass-enrollment-final-release"; node scripts/telegram-commands.mjs --admins <ADMIN_ID>` (dry run), then `--apply`. Revoking: remove the id from `ADMIN_TELEGRAM_IDS`, redeploy, then `node scripts/telegram-commands.mjs --remove <ID> --apply`.
- **Video id:** in the bot chat, reply to the uploaded video with `/videoid`; copy the identifier into `MASTERCLASS_VIDEO_FILE_ID` and redeploy. It is shown to paid customers with active access; add `MASTERCLASS_VIDEO_PUBLIC` = `true` only after you approve public distribution.
- **Private group:** (1) create a private group for the masterclass; (2) add `@mstrading1bot` and make it an administrator with the right to invite users via link (approve join requests); (3) find the group id: open the group in Telegram Web: the number after `#` is `-<digits>`, and the id is `-100` followed by the digits (it must start `-100`); (4) set the variable `MASTERCLASS_CHAT_ID` to it and redeploy; (5) `/health` no longer lists "Masterclass private group". Invitations are one per paying customer, bound to their Telegram account, valid 24 hours, with join-request approval. Never use a commercial group for tests.

## 11. Rollback

1. Worker: `npx wrangler deployments list --config ".\wrangler.staging.jsonc"`, then `npx wrangler rollback <previous-version-id> --config ".\wrangler.staging.jsonc"`.
2. Git: `git -C $Stg reset --keep 190013c` (keeps the untracked staging file).
3. Database: 0010 and 0011 are additive and harmless to the previous Worker; leave them. If needed, restore from the export taken in step 3 (owner decision). Prices and names: rerun the UPDATEs with the values printed before.
4. Phone: `adb install -r` an earlier build; pairing is kept. Processor: unchanged, nothing to roll back.

## 12. Remaining release blockers

1. Genuine CBE and Telebirr sender ids and message templates, and genuine receipts, have not been inspected: automatic recognition stays off; capture is review-only.
2. Payment collection and automatic matching stay disabled until you authorize them; `cbe:2065,telebirr:8269` are provisional.
3. Merchant's written consent for SMS capture on the Galaxy M13; physical-phone acceptance (checklist M1..M13) not run.
4. APKs are debug-signed: a release key needs your decision.
5. Receipt processor: `RECEIPT_PROCESSOR_TOKEN` must be set on the Worker and the processor; Mistral off until the privacy checkpoint P1..P6 is signed.
6. Real Kmoney affiliate code, Resend sender domain, production support contact, final wording approvals (P-FC, P-VID, compact price), video public approval, Grade 12 additional discount amount.
7. The dashboard sign-in page's preview chip and the Git history of the earlier merchant numbers (not rewritten).

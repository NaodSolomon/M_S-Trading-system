# Android SMS recovery (034): deployment, payment recovery and phone acceptance

The founder operates this runbook. Report: `docs/reports/MC-ANDROID-SMS-RECOVERY-034.md`.

- **Release:** Worker (2 small changes in `apps/worker/src/device/index.ts`) and Android app 0.5.1 (versionCode 6). There is **no migration**.
- **Order:** deploy the Worker first, then install the APK over 0.5.0. Either half also works alone: 0.5.0 ignores the new heartbeat field, and 0.5.1 works with a pre-034 Worker (the phone then shows no "Merchant account link" row).
- **Never:** paste SMS text, account numbers, receipt links or pairing codes into chat, tickets or logs. Never edit the database by hand. Every association step below goes through the audited `/associate` command.
- **Do not claim the incident is fixed** until §6 has passed on the real merchant phone.

## 1. Before you start (read-only)

```powershell
$Stg  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$Fix  = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-android-fix"
$B    = "fix/mc-android-sms-recovery-034"
$CFG  = "wrangler.staging.round2.jsonc"       # the same staging config you used for 032
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG | Select-Object -First 3        # WRITE DOWN the current version id ($Prev)
```

**Collect the evidence first.** It decides which hypothesis in the report is true. In Telegram, as admin, send `/devices` and keep the full reply for both phones: `d_pa55edfu72xq` (old) and `d_nsagxkwph98b` (new). Compare the line `phone: not forwarded: other sender A, not a payment B, payment while capture off C; captured …` between the two. The phone saw exactly one more SMS (29 → 30) and neither "captured" nor "unclear" moved, so whichever of A, B or C went up by one tells you how that SMS was classified. Also note any `phone problems:` line (expired / withdrawn / unreadable).

## 2. Worker (staging)

```powershell
git -C $Stg status --short                         # must print nothing
git -C $Stg fetch $Fix "${B}:${B}"
git -C $Stg merge --ff-only $B                     # if MC-033 is already merged here, use "git merge $B" (see report §14)
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations      # must print nothing (034 has no migration)
New-Item -ItemType Directory -Force "$env:USERPROFILE\ms-backups" | Out-Null
npx wrangler d1 export ms-trading-enrollment-staging-round2 --remote --config $CFG --output "$env:USERPROFILE\ms-backups\staging-r2-before-034-$(Get-Date -Format yyyy-MM-dd-HHmm).sql"
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-034
npx wrangler deploy --config $CFG
```

Production uses the same steps with your production config and database name (see `production-deployment.md`), and only after staging §6 has passed.

## 3. Android 0.5.1 (update in place; do NOT uninstall)

The APK is already built at:
`C:\Users\naods\Documents\Projects\Masterclass-enrollment-android-fix\apps\android-receiver\app\build\outputs\apk\production\debug\app-production-debug.apk`
(SHA-256 is in the report §5.) To rebuild it yourself:

```powershell
cd "$Fix\apps\android-receiver"
$env:ANDROID_HOME = "G:\Android\SDK"
.\gradlew.bat :parser:test :app:assembleProductionDebug
G:\Android\SDK\build-tools\36.0.0\apksigner.bat verify --print-certs app\build\outputs\apk\production\debug\app-production-debug.apk
#   Signer #1 certificate SHA-256 digest MUST be e359e7d55681e21c0422d44abc3a3a985ab3d82b5592942c49117d44544730c6 (same as 0.5.0)
Get-FileHash app\build\outputs\apk\production\debug\app-production-debug.apk -Algorithm SHA256
```

Install it over 0.5.0: either `adb install -r app-production-debug.apk`, or copy the file to the phone and open it ("Update"). **Never uninstall first.** Uninstalling deletes the pairing key, the queue and the consent. The header must then show **v0.5.1**, and "Device pairing" must still show `…xph98b`. The update must not ask you to pair again.

## 4. Recover the 17 Dec payment (no new transfer)

1. On the merchant phone: open the app and tap **Sync now**. "Merchant account link" should read **Telebirr NOT linked** (that is expected for `d_nsagxkwph98b`).
2. Tap **Recover missed payment messages**, read the dialog, tap **Recover**, then allow **SMS** when Android asks. The result dialog reports counts only. Expect at least `1 payment recovered`.
   - If the result says `0 payments recovered … 1 not incoming payments`, the phone's screen classifies that Telebirr SMS as "not a payment" (hypothesis H1 in the report). Nothing was uploaded. Look at the SMS text on the phone yourself (do not send it anywhere) and report the exact wording **class** (for example "contains the word 'paid'"). That needs a screen fix, not a pairing fix. Use the merchant-statement path in step 6 for this payment.
   - If it says `No message from the authorized senders in the recovery window`: the SMS is older than 7 days, older than the current capture consent, or not from sender `127`.
3. In Telegram: `/sms_candidates`. A new candidate for `127` shows ref `…` and 3,150 ETB. Note its id `sc_…`. Its time is the SMS's own arrival time (≈ 13:44 on 17 Dec), not the recovery time.
4. **Check the payment independently** in the Telebirr merchant app/statement for the receiving account (transaction at 13:44:33 on 17 Dec, 3,150 ETB, same transaction number). Only if it is there, run **§5**: link the new phone, using this very candidate as evidence.
5. After `/associate`, the credit is recorded automatically. The customer's first attempt stays **rejected (verification_timeout)**. By design, late evidence never approves an expired attempt. Ask the customer to tap **Submit Receipt Again** and send the **same** transaction number. It is approved at once: one allocation, one invitation, one commission (tested in `tests/e2e/android-recovery-034.test.ts`).
6. If recovery cannot produce the candidate, use your existing manual path for the payment (merchant statement check, per `payment-verification.md`). Do not ask the customer to pay again.

## 5. Link the new phone to the existing Telebirr receiving account

The account association is per device identity, deliberately. The new key on `d_nsagxkwph98b` is a different device, and nothing transfers automatically: not by model, label, SIM or sender. The existing audited workflow does it, with independent evidence:

```text
/associate                                                   # lists phones and usable captured messages
/associate sc_<id from §4.3> telebirr merchant app 17 Dec 13:44 3150 ETB ref …<last 4> checked by <you>
/devices                                                     # d_nsagxkwph98b: "telebirr account link active"
/revoke_device d_pa55edfu72xq                                # the old pairing: its key no longer exists on the phone
```

- `/associate` checks that the candidate is from **this** phone and provider. The account is the configured Telebirr receiving account (never typed), and the step is audited (`merchant_association_requested/verified/activated`). Each candidate can be used once as evidence.
- `/revoke_device` only stops the old key. Its credits, candidates, allocations and audit history are kept. The old association stops being used because the device is no longer active.
- If `/associate` answers "an unfinished link to another account exists", revoke that unfinished one first: `node scripts/merchant-association.mjs list`, then `node scripts/merchant-association.mjs revoke --id ma_… --reason "replaced by d_nsagxkwph98b" --by <you>`. Review the printed SQL and run it with `npx wrangler d1 execute DB --remote --config $CFG --file <saved.sql>`.

## 6. Client phone acceptance checklist (real merchant phone)

Record pass or fail and the time for each. Use a small genuine payment only where marked.

| # | Check | Pass when |
|---|---|---|
| 1 | Update 0.5.0 → 0.5.1 in place | header v0.5.1, same device `…xph98b`, no re-pair asked, queue unchanged |
| 2 | Sync now | "Last server contact" updates. "Merchant account link: Telebirr linked" after §5 |
| 3 | Status wording | The title says "Operational" only with a link. Text states the last time a **payment message** reached the server, not only the last sync |
| 4 | Recovery of the 17 Dec SMS | §4: one payment recovered, candidate with the original time, then one approval after the customer resubmits |
| 5 | Recovery again | the second run says "already uploaded or waiting". `/sms_candidates` shows no second copy |
| 6 | Samsung battery | Settings → Apps → M_S Trading receiver → Battery → **Unrestricted**. Device care → Background usage limits: the app is **not** in Sleeping or Deep sleeping apps |
| 7 | One small genuine Telebirr payment to the merchant (screen on, then repeat with screen off) | "Messages checked … newest: captured payment" within seconds. `/sms_candidates` or credit within a minute. "Last payment message received by server" updates |
| 8 | Same with the phone in airplane mode for 2 minutes during the payment | the item waits in "Waiting to upload", then uploads after airplane mode is off |
| 9 | Phone restart, then one more small payment | captured and uploaded without opening the app first |
| 10 | Re-pair with a WRONG code | "Pairing failed … The current pairing still works". Sync now still succeeds |
| 11 | CBE: one small genuine CBE credit (if CBE is in use) | captured, candidate created, receipt flow as in 031/032 |
| 12 | An outgoing Telebirr transfer from the merchant phone, and an OTP | "newest: authorized sender, not an incoming payment". Nothing new in `/sms_candidates` |

## 7. Rollback

- **Worker:** `npx wrangler rollback $Prev --config $CFG`. Nothing in the database depends on 034 (no migration). After a rollback, a duplicate SMS from a second pairing creates a second *candidate* again. It still cannot create a second credit, because `(provider, reference)` stays unique.
- **App:** 0.5.1 → 0.5.0 needs a downgrade (`adb install -r -d app-0.5.0.apk`, the 0.5.0 APK from MC-032). The pairing survives in both directions: 0.5.1 keeps the key under the 0.5.0 alias unless the phone was re-paired on 0.5.1. A phone re-paired on 0.5.1 may hold its key under the second alias, and 0.5.0 cannot use that key: re-pair after downgrading, then repeat §5. The READ_SMS grant can be removed in Android Settings → Apps → Permissions.

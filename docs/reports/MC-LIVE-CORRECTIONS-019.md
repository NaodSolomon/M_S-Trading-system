# MC-LIVE-CORRECTIONS-019: Telebirr screenshot verification and Amharic referral attribution

Date: 2026-12-16. Branch `fix/mc-live-corrections-019`, baseline `27a7878` (MC-LIVE-TESTING-018B). Code commit `f9f057c`.

## 1. Executive summary

| Defect | Outcome |
| --- | --- |
| WO-01 Telebirr screenshot does not complete by itself | **One reproducible defect found and fixed** in the receipt processor. Whether it is *the* failure your client hit is unconfirmed until one genuine screenshot is tried (section 2.6) |
| WO-02 Amharic referral shows the questionnaire | **Not reproduced.** No code path treats the two languages differently; tests prove identical outcomes. **No code was changed for it.** Section 3 explains the most likely cause and gives read-only queries that settle it |
| WO-03 Demo reset compatibility | Verified with reset on and off, fresh and registered, unpaid and paid |

**Deploy only the receipt processor.** The Worker, Android app and database are unchanged (no migration). `npm run verify`: **958 passed, 2 known skips, 0 failed**.

## 2. WO-01: Telebirr screenshots

### 2.1 What the pipeline does
Telegram photo → receipt job → processor leases it → Mistral reads it → the processor checks the reading → **only if everything else is already complete** the result goes back as it is; **otherwise the local OCR is also run to fill gaps** → the Worker submits a claim only when a reference is present, not marked uncertain and not in conflict (`afterReceipt`, `onReceiptFinished`, `submitFromFlow` in `telegram/customer.ts`; the checks are in `extraction.mjs` and `routed.mjs`). The receipt amount is evidence only: the claim is always for the enrollment fee.

### 2.2 Root cause (reproduced)
- The Telebirr screen prints amounts as `-3,000.00 (ETB)`. The minus marks a debit; the currency sits in parentheses.
- `amountToMinor` (the parser for the amounts Mistral reports) removed "ETB" but left `()`, so it returned *nothing* for that form. It already ignored a leading sign.
- With no principal, the managed result was "incomplete" (`complete()` needs reference, amount, provider). An incomplete result starts the **local OCR** as a second opinion.
- The local reading can then disagree with a good Mistral reference (a typical `S`/`5` or `O`/`0` slip on a phone screenshot) and the merge declares a **conflict**, so the customer is asked to type the reference (the same screen as an unreadable receipt). It can also use the time budget before the 60-second deadline.
- The deterministic text parser in the Worker's domain package already read this format. Only the managed-result parser did not, which is why the same amounts looked fine elsewhere.

### 2.3 Evidence
- **Before the fix:** a failing test (section 7) built from a fictional Telebirr screen with `-3,000.00 (ETB)` amounts and a local engine that disagrees on one character. The local engine was called, the receipt amount was missing, and the customer was sent to manual entry. A unit probe showed `amountToMinor('-3,000.00 (ETB)')`, `'3,000.00 (ETB)'` and `'(ETB) 3,000.00'` all returned `null`.
- **After the fix:** the managed result is complete, the local engine is never called, the claim is submitted by itself (`entry_method = receipt`) and approved against the merchant evidence, and the invitation follows.
- **What it does not prove:** that your client's failed screenshot had this exact form. I had no sanitized diagnostics from the live screenshot. Other causes remain possible (for example a reference Mistral itself flags as uncertain, or time). Section 2.6 gives the queries that show which.

### 2.4 The correction
One line in `services/receipt-processor/extraction.mjs`: the currency word may be wrapped in parentheses.
- **Accepted:** `-3,000.00 (ETB)`, `3,000.00 (ETB)`, `(ETB) 3,000.00`, `-3,000.00 (Birr)`, `ETB -3,000.00`, `−3,000.00 ETB`, `3,000.00 ብር`, plus the plain forms.
- **Still refused:** `3,000.00 (USD)`, `(3,000.00)`, unmatched brackets, text, empty.
- **Meaning:** the sign is ignored (as before). The principal is the amount carrying the principal label, never the total debit. A test with principal 3,000.00, fee 1.20 and total 3,001.20 keeps `amountMinor` 300000 and `totalMinor` 300120, and the claim stays for 3,000.00.
- **Unchanged:** every confidence rule. An uncertain, ambiguous or conflicting reading still asks for the reference, and the typed reference then completes the payment. A reference that is not printed on the page is never accepted, and a model amount that the page does not print is still refused.

### 2.5 Customer journey
- **Before:** screenshot → "We could not read the transaction reference…" → customer types it → approved.
- **After:** screenshot → "Receipt received" → automatic claim → approved by the independent merchant evidence → invitation. Manual entry remains for genuinely unreadable, ambiguous or conflicting readings.

### 2.6 What would confirm it on the genuine failure (read-only, no payment data printed)
Run in `apps\worker` (replace nothing; the output holds flags and codes only, never a reference or name):

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT j.created_at, j.provider, j.kind, j.status, j.error, json_extract(j.result,'$.uncertain') AS uncertain, json_extract(j.result,'$.conflict') AS conflict, (json_extract(j.result,'$.reference') IS NOT NULL) AS has_reference, json_extract(j.result,'$.amountMinor') AS amount_minor, json_extract(j.result,'$.reasons') AS reasons, (SELECT status FROM payment_claims c WHERE c.enrollment_id = j.enrollment_id AND c.created_at >= j.created_at ORDER BY c.created_at LIMIT 1) AS claim_after FROM receipt_jobs j ORDER BY j.created_at DESC LIMIT 10"
```

On the VPS, the processor logs the route and outcome per receipt without field values:

```bash
sudo docker logs --since 6h ms-receipts-staging-receipt-processor-1 2>&1 | grep -E "receipt route|managed OCR (checks|unavailable)|-> " | tail -30
```

How to read the result:

| What you see | Meaning |
| --- | --- |
| `reasons` contains `amount_missing`, route mentions `local` or `recovery` | This defect |
| `uncertain` = 1, or reasons contain `reference_uncertain` | Mistral flagged the reference itself: correct behaviour; the cause is the image or a look-alike token |
| `conflict` = 1 or `reference_conflict` | Mistral and the text parser or local OCR disagreed on the reference |
| `error` = `timeout` | Time ran out before the 60-second deadline |
| `has_reference` = 1, none of the above, `claim_after` empty | The claim was not created; send me the row |

The one-screenshot test after deploying (section 8) is the real confirmation.

### 2.7 Preserved
Mistral-first routing, the Tesseract fallback, exact reference and principal matching, merchant account and device association, independent SMS evidence, uniqueness, the 60-second deadline, the 5 claims per enrollment per 24 hours, unlimited receipt uploads, duplicate-allocation prevention. Nothing is approved from a screenshot alone: the approval tests above still need the merchant's own SMS.

## 3. WO-02: Amharic referral

### 3.1 What was checked
- **Trace:** `/start ref_<code>` → link validation (`affiliates.code`, active, same campaign) → first-touch record → language picker (`l:am|en:s`) → welcome (`affiliate_welcome`) → **Register Now** → video → discount → **Complete Registration** → enrollment with price, referral and pricing basis from the participant's category.
- **Language:** it is stored on the participant and used only to choose the words and the payment instruction text. **There is no branch on the language** in referral validation, attribution, the questionnaire decision, the price or the commission. In the attribution, registration and referral code the only language-dependent logic is which payment instructions text is shown.
- **Combinations run (all with the same valid link):** English and Amharic × demo reset on and off × {fresh; language chosen before; plain `/start` first; unpaid Bertemios; unpaid M_S Trading}. Every run that applied the link recorded Kmoney and skipped the questionnaire. The runs where reset is off and a language was already chosen show no picker, as designed.
- **Paid replay:** English and Amharic, with and without the link, leave attribution, commission, pricing and access unchanged.

### 3.2 Result: not reproduced
I found no state where Amharic loses the referral and English keeps it. Nothing was changed, to avoid a speculative fix to attribution, which affects commission.

### 3.3 Most likely cause, not confirmed
- **A plain `/start` after the link.** When a chat already exists, opening the link again may not send the referral code: the client can just show the chat, and the customer's next "Start" sends a plain `/start`. With demo reset on, a plain `/start` deliberately clears the earlier category so the journey can be repeated (D-118/D-119). The customer then sees the questionnaire.
- **Why it would look like Amharic:** a first run (English) came from a fresh chat that sent the code; a later run (Amharic) was in the same chat.
- **Why it is not a defect by itself:** demo reset exists to restart. It is the only case where the questionnaire legitimately returns for someone who used a link earlier.
- **A workaround for testers:** type the whole command, `/start ref_CREATOR` (with your real code), instead of using the Start button.

### 3.4 How to settle it (read-only)
Replace `<TELEGRAM_ID>` with the affected account's Telegram ID. It prints categories and times only.

```powershell
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT language, acquisition_source, attribution_method, (attribution_affiliate_id IS NOT NULL) AS has_affiliate, source_selected_at FROM participants WHERE telegram_user_id = '<TELEGRAM_ID>'"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT a.at, a.action, a.detail FROM audit_log a WHERE a.action IN ('attribution_recorded','demo_reset','attribution_corrected','enrollment_reselected') AND (a.subject = (SELECT id FROM participants WHERE telegram_user_id = '<TELEGRAM_ID>') OR a.subject = '<TELEGRAM_ID>') ORDER BY a.at DESC, a.rowid DESC LIMIT 30"
```

- **If the history shows `attribution_recorded` with `affiliate_link`, then a later `demo_reset`:** the link was recorded and a later `/start` cleared it.
- **If it shows `self_reported` after a `demo_reset` with `had_source: null`:** the customer arrived without a link.
- **If it shows a link recorded and no reset, yet the questionnaire appeared:** that would be a real defect; send me those rows and the time.

### 3.5 Required behaviour, as tested
For English and Amharic with a valid link: the link is validated and recorded; the video is sent once before the discount; the questionnaire is skipped; the Kmoney discount (3,000 ETB) is shown; the enrollment is 300,000 minor units, `influencer1_link`, with the affiliate; the two languages produce identical records. After allocation: commission 500 ETB, company share 2,500 ETB, and one influencer report (none before payment). Invalid, unknown, malformed or other payloads, and no payload, still go to the questionnaire in both languages (Bertemios 3,000, M_S Trading 3,150). An unpaid customer who registered before restarts through the link and becomes Kmoney with demo reset on (migration 0014 door, from 018B); with it off, the earlier category stays (first touch is final).

## 4. Financial safeguards preserved
No Worker, database or pricing code changed. Exact reference and principal, merchant evidence, association, uniqueness, the deadline, the 5-claim allowance, duplicate protection, migration 0014's repricing door (still closed unless demo reset authorizes it for an unpaid enrollment) and paid-customer protection are untouched, and their tests pass.

## 5. Files changed
- `services/receipt-processor/extraction.mjs`: the fix.
- `tests/unit/telebirr-amount-019.test.ts` (new).
- `tests/e2e/referral-019.test.ts` (new).
- `tests/e2e/payment-audit-013.test.ts`: the helper `readCustomerReceipts` takes an optional local-engine stub; two new describes.
- `docs/registers/ISSUES.md` (MC-019-1, MC-019-2), this report.

## 6. Build and regression results
- `npm run verify`, exit 0: secrets check OK (791 files), 68 messages and 26 buttons, lint, typecheck, **958 passed, 2 skipped (known opt-in), 0 failed**, Worker build and dry run OK (1278.88 KiB, unchanged from 018B).
- **Processor image: not rebuilt here.** Docker Desktop was not running on this PC, and I did not start it. The processor module loads and gives the right answers under Node v22.19.0 (the image's version). The VPS build in section 8 is the build check.

## 7. Tests added
| Required check | Test |
| --- | --- |
| Valid screenshot, confident reference; automatic claim without manual entry; allocation; invitation | `payment-audit-013`: "the screenshot is submitted by itself and approved…" (fails before the fix) |
| Amount format variations | `telebirr-amount-019`: `amountToMinor` forms and refusals |
| Principal versus total debit | `telebirr-amount-019` and `payment-audit-013`: "principal and total debit stay apart…" |
| Missing evidence, wrong reference, wrong principal | `payment-audit-013`: "a wrong reference on the screenshot, no merchant evidence, and a wrong principal…" and the earlier "required decisions…" tests |
| Wrong receiving account, duplicates, competing claims, unauthorized device, late SMS, deadline, invitation failure | Existing tests (unchanged, passing) |
| Uncertain or conflicting reading; manual fallback | `payment-audit-013`: "a genuinely uncertain or conflicting reading still asks…" |
| Telebirr PDF | Existing `MC-FINAL-E2E-015` journeys (unchanged, passing) |
| Referral, both languages, both reset settings, fresh and registered, invalid payloads, Bertemios, M_S Trading | `referral-019` |
| Kmoney commission and report after allocation; paid replay unchanged | `payment-audit-013`: "an Amharic customer from a valid Kmoney link pays…" |

## 8. Deployment
**Required: the receipt processor only.** Not required: Worker (no source change), Android, database, webhook, secrets.

Owner's PC, in this worktree:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
git log --oneline -2                                 # f9f057c (then the report commit)
$V = "final-019-" + (git rev-parse --short fix/mc-live-corrections-019)
git archive --format=tar.gz --output "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" fix/mc-live-corrections-019
Get-FileHash "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" -Algorithm SHA256
scp "$env:USERPROFILE\Desktop\ms-trading-$V.tar.gz" ms-trading:~
$V
```

VPS (`ssh ms-trading`); use the printed value as `V`:

```bash
V=final-019-xxxxxxx
sha256sum ~/ms-trading-$V.tar.gz                       # equals the PowerShell hash
sudo docker image ls ms-trading/receipt-processor     # the previous tag (final-017-69d0c37) stays for rollback
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env                  /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.staging.env /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.staging.env
cd /opt/ms-trading/releases/$V
sudo docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:$V .
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current

C=ms-receipts-staging-receipt-processor-1
[ "$(sudo docker inspect $C --format '{{.Image}}')" = "$(sudo docker image inspect ms-trading/receipt-processor:$V --format '{{.Id}}')" ] && echo "running $V"
sudo docker inspect $C --format '{{.State.Health.Status}}'     # healthy within about 20 s
sudo docker logs --tail 20 $C                                  # polling; no 401
sudo docker volume ls | grep ms-receipts-staging_receipt-state # data kept
```

The same project name keeps the volume (Mistral usage ledger and cache) and `processor.staging.env` keeps every setting, including the CBE and Mistral switches. The processor caches readings of identical files, so a screenshot read **before** this fix may return its old reading; test with a new screenshot, or tell me and we will check the cache.

**Acceptance test (one real screenshot):** with a Telebirr payment whose merchant SMS the phone has captured, send the screenshot. Expected: "Receipt received", then approval and the invitation, with no typing. If it still asks for the reference, run the section 2.6 queries and send me the output.

## 9. Rollback

```bash
P=final-017-69d0c37
sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
cd /opt/ms-trading/releases/$P
sudo PROCESSOR_ENV_FILE=processor.staging.env docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate
sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
```

No data or schema changed, so nothing else needs undoing.

## 10. Remaining genuine acceptance
1. One genuine Telebirr screenshot after the processor update (section 8).
2. The section 3.4 queries from the account that saw the questionnaire, if it happens again; and re-test the Amharic link by typing the full `/start ref_<code>`.
3. Carried over: CBE JSON access decision, Resend sender, client phone acceptance, payment-policy approvals.

## 11. Commit
Code `f9f057c`; this report is in the commit after it, on `fix/mc-live-corrections-019`.

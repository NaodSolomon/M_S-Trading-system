# Founder acceptance guide (MC-INTEGRATION-007C)

For the founder, on Windows PowerShell. Everything here is local and synthetic. No real money is sent, nothing is deployed, and no real customer is contacted. Telegram messages go only to your two authorised test accounts: 477462298 (admin) and 1418141322 (customer only).

```powershell
$W = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-007c"   # the 007C code (git worktree, branch work/mc-integration-007c)
$M = "C:\Users\naods\Documents\Projects\Masterclass-enrollment"        # your main checkout: secrets files, databases, bridge
$adb = "G:\Android\SDK\platform-tools\adb.exe"
```

## 1. What changed for you

| Area | Now |
|---|---|
| Receipt reading | A new extractor reads references, amounts, fees, totals and status from the receipt's layout. Two different references on one receipt are now a conflict, never a guess. The bot asks for the reference only when it is missing, unsupported, unclear or in conflict, and the reason is recorded for each receipt. |
| OCR engines | Three modes, chosen by a setting, never by editing code: `tesseract` (as before), `paddle` (PaddleOCR) and `hybrid` (Tesseract first, PaddleOCR only when it can help). |
| Prices | M_S Trading 3,300 ETB. Kmoney link 3,000 ETB (500 ETB commission). Bertemios 3,150 ETB, shown as 3,300 minus a 150 discount. Existing enrollments keep the price they were given. |
| Names | Kmoney and Bertemios replace "Influencer 1/2" everywhere customers, the dashboard and the email see them. The masterclass is "2027 The Elite Circle Masterclass". |
| About | Your bilingual About text, identical for English and Amharic customers. |
| Payment details | Your real CBE and telebirr details exist **only** in the production template. Local and test bots never show them, so no tester can pay a real account. |
| Customer support | Optional (off by default). Customers write to support from the bot. Staff answer from a new "Customer Support" dashboard section. Roles: owner, finance, support, viewer. |
| Safety | A phone credit with no receiving account recorded can no longer be approved unless a statement check confirms it. |

## 2. Start the 007C environment

Your existing Workers and databases are not touched. 007C uses its own new database, `state-007c`, and port 8799.

**Once: a small settings file for 007C.** Create `$M\apps\worker\.dev.vars.007c` with these two lines. 9000101 and 9000102 are synthetic staff IDs, so you can sign in as each role without a real account.

```
SUPPORT_TICKETS_ENABLED=true
DASHBOARD_ROLES=9000101:support,9000102:finance
```

**Terminal 1: the 007C Worker (port 8799).** First time only, prepare its database:

```powershell
cd "$W\apps\worker"
npx wrangler d1 migrations apply DB --local --persist-to "$M\apps\worker\.wrangler\state-007c"
npx wrangler d1 execute DB --local --persist-to "$M\apps\worker\.wrangler\state-007c" --file seed/local.sql
```

Then each time:

```powershell
cd "$W\apps\worker"
npx wrangler dev --local --ip 127.0.0.1 --port 8799 --test-scheduled --persist-to "$M\apps\worker\.wrangler\state-007c" --env-file "$M\apps\worker\.dev.vars" --env-file "$M\apps\worker\.dev.vars.live" --env-file "$M\apps\worker\.dev.vars.007c"
```

For a mock-only session (no Telegram at all), leave out the `.dev.vars.live` file. Check: `Invoke-WebRequest http://127.0.0.1:8799/health -UseBasicParsing | Select-Object StatusCode` returns 200.

**Terminal 2: the Telegram bridge, moved to 8799.** One bot can have only one bridge.

```powershell
cd $M
npm run telegram:bridge:stop
$env:BRIDGE_WORKER_URL = "http://127.0.0.1:8799"; npm run telegram:bridge
```

**Terminal 3: the receipt reader for 8799, with the OCR engine of your choice.** It uses health port 8792, so any other reader keeps running.

```powershell
cd $W
npm run receipt:processor -- --worker http://127.0.0.1:8799 --vars "$M\apps\worker\.dev.vars" --health-port 8792 --ocr-engine hybrid
```

Use `--ocr-engine tesseract` to go back to the previous behaviour, or `--ocr-engine paddle` to try PaddleOCR alone. Check which engine runs: `Invoke-RestMethod http://127.0.0.1:8792/health` shows `ocrEngine`. PaddleOCR needs its one-time install first (section 6).

**Phone:** the 007B QA app is unchanged in 007C. To use it with 8799, run `& $adb reverse tcp:8799 tcp:8799`, then pair it with a code from `cd $W; npm run pair:local -- --persist "$M\apps\worker\.wrangler\state-007c"`. This moves the phone away from 8798. You can pair it back later with a new code from 8798.

## 3. Acceptance checklist

Record PASS, FAIL or NOT RUN, with the time. Customer steps use 1418141322. Admin steps use 477462298.

| # | Do | Expect |
|---|---|---|
| G-01 | Customer: `/start`, choose English, tap **Bertemios** | The fee message shows "Original enrollment fee: 3,300 ETB / Your discount: 150 ETB / Your enrollment fee: 3,150 ETB". No other price appears. |
| G-02 | Same in አማርኛ (new test or `/language`) | "መደበኛ የምዝገባ ክፍያ፦ 3,300 ብር / የተሰጥዎት ቅናሽ፦ 150 ብር / የሚከፍሉት የምዝገባ ክፍያ፦ 3,150 ብር" |
| G-03 | New test: answer **M_S Trading** | 3,300 ETB, with no discount lines |
| G-04 | Admin: `/affiliate_links`, open the link with a fresh test account | 3,000 ETB, attributed to Kmoney. (CREATOR is the synthetic test code; Kmoney's real code is still to be supplied.) |
| G-05 | Customer: menu, then **About the Masterclass** | Your full bilingual text, identical in English and Amharic, with the Register and Menu buttons |
| G-06 | Welcome and invitation messages | They name "2027 The Elite Circle Masterclass" |
| G-07 | Customer: Submit Receipt, CBE, then send a clear synthetic receipt screenshot (`npm run receipt:read -- --write-fixtures C:\temp\fx` writes some) | Clear reference: the claim is created at once. Otherwise only the reference is asked. Never a confirm or edit screen. |
| G-08 | Admin: `/claim <id>` for that claim | Shows the reader's flags or reasons, if any (for example `reference_uncertain`) |
| G-09 | Customer: **Contact Support**, then type a question | "Thank you. Your message has been sent to our support team…" Your payment step, if any, is shown again and is unchanged. |
| G-10 | Customer: Contact Support, then type something that looks like a reference, for example `FT26ABCDEF12` | It goes to support. No payment claim is created. |
| G-11 | Dashboard as owner: `cd $W; node scripts/dashboard-login.mjs --user 477462298 --persist "$M\apps\worker\.wrangler\state-007c" --base http://127.0.0.1:8799 --vars "$M\apps\worker\.dev.vars" --vars "$M\apps\worker\.dev.vars.007c"` | All seven sections, including Customer Support |
| G-12 | In Customer Support: open the ticket, add an **internal note**, then **send a reply** | The customer receives only the reply, with a Reply button. The note never reaches Telegram. The delivery shows "Delivered to Telegram". |
| G-13 | Customer: tap **Reply**, write again | The same ticket shows 1 unread again |
| G-14 | Mark resolved, then reopen | Works. Replying to a resolved ticket is refused until it is reopened. |
| G-15 | Sign in as the support agent (same command with `--user 9000101`) | Only Customer Support is visible. Opening `http://127.0.0.1:8799/dashboard/api/analytics` in that browser returns 403. |
| G-16 | Sign in as finance (`--user 9000102`) | The analytics sections only, with no Customer Support |
| G-17 | Financial check (synthetic): approve one Kmoney, one Bertemios and one direct payment (`/approve_statement <claimId> <amount> founder acceptance (synthetic)`) | Dashboard Financial: revenue 3,000 + 3,150 + 3,300 = 9,450 ETB. Commission 500. Company share 8,950. The Bertemios discount appears separately and is not subtracted again. |
| G-18 | Email preview: Dashboard, Influencer reports, Preview (after the next Addis day closes). No email is sent. | Named for Kmoney and the campaign title. Commission 500 ETB per verified Kmoney payment. Nothing about Bertemios. |

## 4. OCR engines and the benchmark (optional)

Run in `$W`.

| What | Command |
|---|---|
| Read one receipt with an engine | `$env:OCR_ENGINE="paddle"; npm run receipt:read -- C:\path\receipt.png` (the reference is masked; add `--show` to see it) |
| Parser only (perfect text, no OCR) | `npm run bench:parser -- --qa "$M\private-qa\ms-trading-v3"` |
| All engines on the synthetic, stress and fictional sets | `npm run bench:ocr -- --engines tesseract,paddle,hybrid --sets A,S,B --qa "$M\private-qa\ms-trading-v3"` (about 30 minutes; results in `tests\bench\results`, which is git-ignored) |

## 5. Genuine receipts (when you have authorised samples)

Put them in `$M\private-qa\genuine\` (git-ignored), never in the repository. Do not send them to any online OCR service. Each file needs a hand-checked entry in `ground-truth.json` in the same folder (format in `docs\evidence\mc-integration-007c\ocr-benchmark\README.md`; we can prepare it with you). Then run `npm run bench:parser -- --genuine "$M\private-qa\genuine"` and `npm run bench:ocr -- --engines tesseract,paddle,hybrid --sets C --qa "$M\private-qa\ms-trading-v3"` (set C is read from the `genuine` folder next to `ms-trading-v3`). This is the only evidence that can show genuine accuracy. Until then, every accuracy figure in the 007C report is synthetic or fictional.

## 6. PaddleOCR one-time install

See `services\receipt-processor\paddle\README.md`. In short, run in `$W\services\receipt-processor`:

```powershell
py -3.13 -m venv paddle\.venv
paddle\.venv\Scripts\python.exe -m pip install -r paddle\requirements.txt
paddle\.venv\Scripts\python.exe -I paddle\fetch_models.py --check
```

## 7. Stop

Press Ctrl+C in Terminals 1 and 3, then `npm run telegram:bridge:stop` in Terminal 2. To return to 007B, start the bridge with `$env:BRIDGE_WORKER_URL = "http://127.0.0.1:8798"`.

## 8. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The dashboard login script says "missing migrations: 0008…, 0009…" | The database is older than 007C | Run the migration command in section 2 against `state-007c` (never against your 007B databases) |
| No Customer Support section | `SUPPORT_TICKETS_ENABLED` is not `true`, or your role is not owner or support | Check `.dev.vars.007c` and the `--env-file` list |
| Contact Support only shows the contact line | The same: the feature is off | The same |
| The reader health shows `ocrEngine: tesseract` although you asked for paddle | A different reader is answering on that port | Stop it, or use another `--health-port` |
| The reader log shows "PaddleOCR … not ready" | The venv or models are missing, or the model lock does not match | Repeat section 6; `fetch_models.py --check` names the file that differs |

## 9. What this does not prove

Synthetic receipts, the fictional LAB set and mock Telegram show only that the system behaves correctly and safely. They do not prove that genuine CBE or telebirr receipts are read correctly, that a payer owns an account, or that money arrived. Genuine samples, payer verification, production signing, and your payment and support policies remain open (see the 007C report, section M).

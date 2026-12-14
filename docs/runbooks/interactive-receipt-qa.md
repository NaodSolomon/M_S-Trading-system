# Interactive receipt and payment-verification QA (MC-INTEGRATION-006C)

A local, TEST-ONLY controller for the audited fictional dataset in `private-qa/ms-trading-v3/`. Pick any eligible receipt in any order. The controller then:

1. Runs the English or Amharic customer conversation through the real bot code.
2. Reads the receipt through the real receipt queue and reader.
3. Delivers that scenario's predetermined receiving-side events through the signed device route.
4. Consults the scenario's independent mock ledger.
5. Shows the decision.

Every scenario runs in its own empty in-memory database with mock Telegram and a test clock. The normal (8787), demo and live-test databases are never opened. No SMS, email, Telegram message, invitation or payment leaves the machine.

This is **not** genuine payment verification and **not** live Telegram acceptance. An accepted scenario ends in a simulated entitlement: a `https://t.me/+mock…` link from the mock transport.

## Commands (PowerShell, repository root)

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment

npm run qa:fixtures                                   # integrity only: 20 entries, 19 inputs + 1 held, hashes recomputed
npm run qa:interactive                                # menu: pick receipts in any order
npm run qa:interactive -- --lang am --blind           # Amharic conversation, expected outcome hidden until the end
npm run qa:interactive -- --fixture 4878987b          # one scenario by opaque id
npm run qa:interactive -- --file private-qa\ms-trading-v3\inputs\<file>   # identify a file by SHA-256
npm run qa:interactive -- --all --lang en             # all 19 eligible scenarios
npm run qa:interactive -- --all --lang am --evidence docs\evidence\mc-integration-006c   # also write the shareable summary
```

**Options**

| Option | Effect |
|---|---|
| `--lang en\|am` | Conversation language (default `en`) |
| `--blind` | Hides the case and expected outcome until the scenario has finished |
| `--realtime` | Waits the real seconds between event offsets (default: the test clock jumps) |
| `--photo` | Sends the receipt through Telegram's compressed-photo path instead of as a file |
| `--report <path>` | Where to write the restricted JSON report (default `private-qa/ms-trading-v3/reports/`) |
| `--evidence <dir>` | Also write a shareable summary: opaque ids and observed results, no expected labels |

**Menu commands**

| Command | Effect |
|---|---|
| `<n>` or `<id>` | Run that scenario |
| `f <path>` | Run a file, identified by its hash |
| `c <id> <path>` | Run scenario `<id>` with a Telegram-compressed copy |
| `l` | Toggle language |
| `b` | Toggle blind mode |
| `r` | Toggle real-time offsets |
| `e` | Export the report |
| `q` | Quit (exports the report if anything ran) |

## Testing in arbitrary order

1. Run `npm run qa:interactive`. The integrity checks run first. If any check fails, no scenario runs.
2. The list shows the 19 eligible inputs by opaque id (the first 8 hex digits of the fictional file name) and file type only. The held file is never listed. Selecting it is refused.
3. Type a number or an id. The controller then:
   - **Enrolls:** a fresh customer joins in the chosen language. The order price comes from the trusted `order_context`:
     - profile A uses a valid affiliate link, 3,000 ETB;
     - profile S answers M_S Trading, 3,300 ETB;
     - a profile S order with `untrusted_affiliate_claim` uses an invalid link first, which the backend ignores.
     - If the bot's price does not match the trusted context, the run stops with `SETUP_ERROR`.
   - **Registers and submits:** the customer registers at the start of the eligibility window. The clock is then frozen at `2026-12-14T09:00:00+03:00` (t0), and the customer taps Submit Receipt, picks the provider button that matches the fictional family (bank or wallet), and uploads the file as a document.
   - **Delivers events:** events with `offset_seconds = 0` are delivered at t0, before reading starts.
   - **Reads the receipt** through `/receipts/jobs/lease`, `/file` and `/result`, with the real isolated reader.
   - **Answers as an honest customer:** they confirm or correct the shown details from their own receipt. When the bot cannot read the receipt, they use manual entry. If the receipt shows no reference, they cannot enter one.
   - **Advances the test clock:** it moves to each later event offset and to the ledger recovery time, delivers the due events, and lets the simulated reviewer decide at each step. If the claim is still pending afterwards, the clock moves to the configured expiry, the manifest's eligibility end.
4. The controller prints the report described under "What is reported", then starts the next scenario on a fresh state.

## Telegram-compressed photos

Telegram re-encodes photos, so a photo's SHA-256 no longer matches the manifest. Scenario identification never uses fuzzy matching, OCR text or visual similarity. An unknown or modified file only gets an extraction-only read: no scenario, no events, no ledger.

To test the compressed path:

- **Your own compressed copy:** in the menu, type `c <id> <path-to-compressed.jpg>`. You choose the scenario by its opaque id, and the compressed bytes are sent through the photo path.
- **The original bytes through the photo path:** use `--photo` with `--fixture <id>`.

For a hash-based run, send the original file, not a photo.

## What the controller passes to the system under test

**Passed in:**
- The receipt bytes, through mock Telegram.
- Device credit events produced by `tests/qa/policy.ts#adaptEvent`, signed like the Android app signs them.
- Admin `/approve` and `/reject` commands from the simulated reviewer.

**Never passed in:**
- The restricted manifest.
- Expected outcomes.
- File names or fixture ids.

The QA markings and file names are never evidence. A static test (`tests/unit/qa-policy.test.ts`) fails if any Worker, processor or domain source mentions the restricted dataset.

**Test-boundary encodings (production rules unchanged):**

- **References:** fictional references contain hyphens (`QA-B-C01-A`), which production normalization rejects on purpose (D02/D03). The customer first types the printed form; the bot rejects it, which is recorded. The customer then types it without hyphens. The device event uses the same encoding. The encoding is checked collision-free for all 21 references in the manifest.
- **Senders:** the device model keeps the Android sender allowlist. A `PERSONAL_SMS` / `QA_PERSON` message never leaves the phone, so the Worker never sees it. It is counted as an untrusted event.
- **Signatures and replays:** a non-`VALID_TEST` signature is signed with a stranger key, and the Worker answers 401. A `replayed_request` re-sends the previous identical signed request. If there is none, nothing is sent.
- **Accounts:** fictional parties map to account suffixes. `QA-MERCHANT-01` is the only configured receiving account (`0101`).
- **Mock ledger:** `null` means no confirmed record. It is never proof of failure. The C36 outage restores at t+10 s, as the contract text states.

## The simulated reviewer

Production automatic matching stays disabled. Every claim goes to manual review (`auto_match_disabled`). The harness stands in for the authorized human with one fixed rule list (`review()` in `tests/qa/policy.ts`). It approves only when a trusted credit, the ledger and the order price agree exactly. Overpayments stay in review. A claim with no trusted evidence stays pending until the configured expiry.

The reviewer reads the receiver from the customer's receipt. Production claims do not store the receiver. See MC-QA-002 in the issue register.

Labels map to the contract vocabulary afterwards (`canonical()`). The mapping never sees the expected label.

## What is reported

**Per scenario:**
- Opaque id, file type, language and required price.
- Extracted provider, principal amount, reference and status.
- Missing or conflicting fields.
- Manual corrections.
- The bot's claim outcome and the claim's end state.
- Each event: what the adapter did and the Worker's answer.
- The ledger timeline and the reviewer's decisions with the admin actions taken.
- Grants and the test entitlement.
- Actual and expected decision, PASS or FAIL, and durations.

**Where it goes:**
- **Restricted report:** `private-qa/ms-trading-v3/reports/*.json`. It contains run ids and expected labels and is git-ignored.
- **Shareable summary:** `--evidence <dir>` writes `scenario-results-<lang>.md` and `transcripts-<lang>.json`, with opaque ids and observed results only.

## Limits

- The fictional providers (LAB BANK, LAB WALLET) are unsupported by the production classifier by design. Provider classification is reported as UNSUPPORTED, and no bypass exists.
- OCR uses the English model only. The fictional receipts are English. Amharic receipt OCR is not claimed.
- PNG fixtures are 916 x 1717, not the 1080 x 1920 the specification asks for (audit: CONDITIONAL).
- Results describe fictional specimens in an in-memory Worker. Genuine receipt accuracy, genuine payment verification, real group admission and live Telegram behaviour remain unverified.

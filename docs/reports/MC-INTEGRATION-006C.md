# MC-INTEGRATION-006C — Interactive receipt and payment-verification QA harness

**Date:** 2026-12-14
**Branch:** `work/mc-integration-006c`, from `8ab3fae`. Nothing was pushed, merged or deployed.
**Classification:** LOCAL SYNTHETIC MVP. Every result here comes from fictional fixtures in an isolated in-memory Worker with mock Telegram. None of it is genuine payment verification, live Telegram acceptance or real group admission.

## Summary

The owner can now pick any of the 19 eligible fictional receipts, in any order, and run the whole path in English or Amharic. Each run:

1. Enrolls through the real bot conversation, with the price from the trusted order context.
2. Uploads the file through the real receipt queue and reader.
3. Delivers that scenario's receiving-side events through the signed device route at their offsets, on a test clock.
4. Consults the independent mock ledger.
5. Has a simulated reviewer approve or reject through the real admin commands.
6. Shows the decision next to the expected outcome. The expected outcome is hidden until the end in blind mode.

Both full runs matched all 19 expected outcomes, in English and in Amharic.

**Caveat on 19/19:** the reviewer's rule list (`review()` in `tests/qa/policy.ts`) was written after reading the fixture contract. A 19/19 result therefore shows that the harness, the real Worker paths and this rule list agree with the contract. It is not an independent blind validation of payment policy. The rules are generic: they use no run id, case id or expected label. They are tested on invented cases in `tests/unit/qa-policy.test.ts`.

**Reader findings, two fixed:**
- **MC-REC-006**, the two-column layout problem from 006B, now has a root cause and is fixed for upright screens.
- **MC-REC-009**, the missing "Principal" amount label, is fixed.

On the 19 fictional receipts, amounts went from 2 to 13 exact, with none wrong. On the 006B synthetic suite, exact extractions went from 9 to 14, with none wrong and unflagged.

**Three findings recorded for owner attention:**
- **MC-QA-001:** fictional providers and references are unsupported by design.
- **MC-QA-002:** claims lose the receipt's own amount and receiver.
- **MC-QA-003:** a paid customer who re-sends a receipt gets "not understood".

## Work orders

| WO | Status | Notes |
|---|---|---|
| M129 Import and verify the dataset | COMPLETE | `npm run qa:fixtures`: 13/13 checks. 20/20 hashes recomputed. The held file is never listed or run. `private-qa/` was untracked but **not** git-ignored before this batch; it is now ignored. |
| M130 Interactive orchestrator | COMPLETE | Selects scenarios by opaque id or by SHA-256. Unknown or modified files get an extraction-only read with no events. The hash requirement for Telegram-compressed photos is documented (`c <id> <file>`, `--photo`). |
| M131 Synthetic event orchestration | COMPLETE | The manifest's `incoming_events` are delivered at `offset_seconds` through the real signed `/device/events` route. Nothing is rewritten or generated. An empty array injects nothing. Untrusted senders stop at the modelled phone allowlist. A bad signature gets a 401. A replay re-sends the previous signed request. |
| M132 Mock ledger | COMPLETE | Handles a record, `null` (meaning no confirmed record, not a failure) and an outage that recovers at t+10 s. The ledger is the reviewer's independent source. The receipt or SMS alone never grants anything. |
| M133 Independent scenario state | COMPLETE | Each scenario gets a fresh in-memory database, queue, clock, claims, credits, ledger and entitlements. Replay state is kept within its own run. There is no reset endpoint, and the owner databases are never opened. |
| M134 EN/AM conversation | COMPLETE (mock) | Both full runs saved transcripts covering welcome, language, questionnaire, affiliate link, registration, provider choice, PDF and file uploads, manual entry and correction, pending, rejection, and the accepted message with a mock invite. No new customer wording was added. Telegram text is unchanged. |
| M135 Expected financial outcomes | COMPLETE (simulated) | All 13 canonical labels are mapped. Production automatic matching stays off, and every claim goes to review (`auto_match_disabled`). |
| M136 Receipt accuracy investigation | PARTIALLY COMPLETE | Fixed: MC-REC-006 (PSM 4 pass) and MC-REC-009 ("Principal"). Recorded and not changed: fictional providers and hyphenated references are unsupported (MC-QA-001); payer suffixes cannot be read from names; failed and pending status is still not called out to the customer (MC-REC-008, open). R12-rot is still a fallback. |
| M137 Control interface | COMPLETE | `npm run qa:interactive` provides a menu, blind mode, real-time option, language toggle and restricted report export. It is not part of any Worker build or the landing page. |
| M138 Final local verification | COMPLETE | Results: verify 303/0/2 skipped, isolated smoke 31/31, 32-fixture regression, container rebuild and in-image read. Fixed 4-second retry and financial-integrity suites pass inside verify. |

## Exact commands (PowerShell)

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment
npm run qa:fixtures                          # dataset integrity
npm run qa:interactive                       # pick receipts in any order (menu)
npm run qa:interactive -- --lang am --blind  # Amharic, expected hidden until the end
npm run qa:interactive -- --fixture <id>     # one scenario
npm run qa:interactive -- --all --lang en    # all 19
npm run verify
```

The full walkthrough is in `docs/runbooks/interactive-receipt-qa.md`.

## Results

| Item | Result | Evidence |
|---|---|---|
| Integrity | 13/13 checks | `docs/evidence/mc-integration-006c/fixture-integrity.txt` |
| Scenarios, English | 19/19 match | `scenario-results-en.md`, `transcripts-en.json` |
| Scenarios, Amharic | 19/19 match, extraction identical | `scenario-results-am.md`, `transcripts-am.json` |
| Simulated entitlements | 6 per language, all mock invites | the same files |
| Extraction (fictional) | provider 0/19, reference 0/19, amount 13/19 exact, status 15/19; 0 wrong | `receipt-extraction.md` |
| 32-fixture regression | 14 exact, 9 fallback, 4 flagged, 5 rejected, 0 incorrect unflagged (006B: 9/13/5/5) | `receipt-regression/` |
| `npm run verify` | 303 passed, 2 skipped (opt-in), 0 failed (006B: 270) | `verify-full.txt` |
| Isolated smoke (8797, own database) | 31/31 | `smoke-test-results.txt` |
| Container | build exit 0; offline in-image read correct | `container/` |

Restricted reports carry the run ids and expected labels, so they stay in git-ignored `private-qa/ms-trading-v3/reports/`. The committed evidence uses opaque ids only.

**New tests:**
- `tests/unit/qa-policy.test.ts`: 23 tests, including a static check that no Worker, processor or domain source mentions the restricted dataset.
- `tests/e2e/qa-harness.test.ts`: 9 tests.
- One extraction test.

## Limitations

- **The reviewer is simulated.** The receiver and receipt amount it compares come from the customer's receipt; production claims do not store them (MC-QA-002).
- **Expiry uses the manifest's eligibility end.** The production expiry policy is still the owner's decision (D-49).
- **Fictional PNGs are 916 x 1717**, not 1080 x 1920 (audit: CONDITIONAL).
- **OCR is English-only.** No Amharic receipt OCR is claimed.
- **Reader times were measured on this laptop.** They are not production capacity.

## Release blockers (unchanged)

- Genuine CBE and telebirr receipts and matched merchant evidence.
- Payer-ownership policy.
- Live Telegram acceptance.
- Physical phones.
- Privacy and retention.
- Licensed logo.
- Production configuration and infrastructure.
- Payment-policy approval.

## Rollback

`git checkout work/mc-integration-006b`. There is no database migration. The reader and domain changes are two small, independent edits.

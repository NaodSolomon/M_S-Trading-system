# 14. Corrective development roadmap

Nothing here has been implemented. Effort is engineering days for one developer including tests, and excludes owner review time. Finding ids refer to [13_FINDINGS_REGISTER.md](13_FINDINGS_REGISTER.md).

## Recommended strategy: balanced

| Strategy | Contents | Effort | Advantages | Disadvantages | Cost |
|---|---|---|---|---|---|
| 1. Minimal | Package A; from C only the pass policy (AUD-05); from E only the status and re-send replies | about 5 days | Closes the data-loss gap and the 4x slowdown quickly | Sentence receipts still go to manual entry; partial reads still discarded; reviewer tools unchanged | No infrastructure cost |
| **2. Balanced (recommended)** | Packages A, B, C, E, the low-cost parts of F, and G; D starts when samples arrive | about 15 days (A 3, B 2.5, C 2, E 3, F1 to F4 2.5, G 2), plus 1 to 2 days per provider after samples | Fixes every confirmed defect in our own code; measurable against the diagnostics already written; stays on the current engine and budget | Needs owner decisions and wording approval early; genuine accuracy still depends on samples | No infrastructure cost |
| 3. Comprehensive | Balanced, plus a new recognition engine or service and a layout model | 4 to 6 weeks | Headroom for difficult inputs (photos of paper, mixed scripts) | Not justified by any measurement; second runtime or external service; privacy decision; unproven on the VPS | Possible per-page fees or a larger server |

The audit recommends strategy 2 because every measured loss is in parsing, conversation or data handling, and none is in the engine.

## Implementation order

1. **A** Financial data integrity
2. **C** Processing performance (small, unblocks capacity)
3. **B** Extraction accuracy
4. **E** Confirmation experience (needs A and wording approval)
5. **G** Independent acceptance (can start in parallel with A)
6. **F** Financial security (after owner decisions)
7. **D** Provider-specific recognition (after genuine samples)

## Package A: financial data integrity

- **Objective:** a claim records what the receipt said, what the customer said and what was required, and the reviewer sees all three.
- **Work orders:** A1 additive migration and `submit()` changes (AUD-01); A2 reviewer views `/claim`, `/pending` with flags for amount difference, unknown recipient, non-success status, customer-edited (AUD-01, AUD-11); A3 `/approve_statement` takes amount and date (AUD-02); A4 correct `claim_received` so it never states the fee as received when the receipt said otherwise.
- **Depends on:** nothing.
- **Owner decisions:** store read values with the claim and for how long; under/overpayment policy; wording for A4.
- **Effort:** 3 days.
- **Risk:** low; additive columns; the allocation trigger is untouched.
- **Regression:** `npm run verify`; the audit reproductions in `diagnostics/claim-integrity.audit.ts` must change from "reproduced" to the corrected behaviour (rewrite as normal tests).
- **Acceptance:** for underpayment, overpayment, wrong-recipient and failed-status receipts, the claim row and `/claim` show the read values; statement approval with a differing amount is refused; no entitlement count changes in any existing financial test.

## Package B: receipt extraction accuracy

- **Objective:** values the engine reads are extracted.
- **Work orders:** B1 sentence-form amounts (AUD-07); B2 sentence-form references (AUD-08); B3 wrapped status (AUD-09); B4 rotated two-column images (AUD-14); B5 text-height normalisation trial (AUD-16), kept only if it helps on genuine samples.
- **Depends on:** C for B4; genuine samples for B5.
- **Owner decisions:** none.
- **Effort:** 2.5 days.
- **Risk:** medium: looser patterns can produce wrong values. The rule "disagreeing candidates give none" must stay.
- **Regression:** both fixture suites; **wrong values must remain zero**; no older-suite case may drop a class.
- **Acceptance:** on the new set, amount 19 of 19 and status 19 of 19 with 0 wrong (the tolerant diagnostic parser shows this is reachable from today's OCR text); R12-rot exact or flagged.

## Package C: processing performance

- **Objective:** one recognition pass for a normal upright screenshot.
- **Work orders:** C1 skip rotations when pass-1 confidence is high; C2 rebuild rows from word boxes instead of a second pass (AUD-05); C3 encode each canvas once (AUD-06); C4 VPS benchmark per document 9; C5 optional second slot, only if C4 shows a need (AUD-19).
- **Depends on:** VPS for C4 and C5.
- **Owner decisions:** waiting limit and slot count after C4.
- **Effort:** 1.5 days plus 0.5 day benchmark; C5 1 day.
- **Risk:** low to medium: the confidence threshold must be validated (measured gap: 80 or more upright, 47 or less misrotated).
- **Regression:** both suites unchanged in classification; pass count asserted per fixture.
- **Acceptance:** median screenshot time on the new set under 2.5 s on this laptop (from 8.6 s); no accuracy change.

## Package D: provider-specific recognition

- **Objective:** rules for CBE and telebirr written from genuine, authorized receipts.
- **Work orders:** D1 collect matched samples per provider and layout (owner); D2 run `stage-profile.mjs` and `ocr-experiments.mjs` on them locally; D3 provider keywords, reference shapes, labels, status words; D4 decide Amharic need (AUD-23); D5 production SMS templates with matched SMS evidence.
- **Depends on:** owner-supplied evidence. **Cannot start without it.**
- **Owner decisions:** authorization to use each sample; which layouts are in scope.
- **Effort:** 1 to 2 days per provider after samples.
- **Risk:** the main unknown of the whole project (AUD-22).
- **Regression:** a private genuine-sample suite, scored per layer.
- **Acceptance:** agreed per-field exact rate per provider with zero wrong unflagged values on a held-out part of the samples.

## Package E: customer confirmation experience

- **Objective:** use partial reads; say clearly when a receipt shows a failed payment; sensible replies outside the flow.
- **Work orders:** E1 correction screen for partial results (AUD-10); E2 non-success status handling (AUD-12); E3 receipt outside the flow (AUD-13); E4 per-field source and confidence in the result contract and a "please check" prompt (AUD-15); E5 "send the PDF if you have one" hint, if approved.
- **Depends on:** A; wording approval in English and Amharic.
- **Owner decisions:** the new messages (document 6 lists the requirements).
- **Effort:** 3 days.
- **Risk:** low.
- **Regression:** conversation tests in both languages; catalogue coverage test.
- **Acceptance:** with a result that has an amount but no reference, the customer is asked only for the reference; manual-entry rate on the new set falls from 19 of 19 to the cases with no printed or readable reference.

## Package F: financial security

- **Objective:** reviewer decisions rest on recorded evidence; ownership has a rule.
- **Work orders:** F1 unresolved-credit candidates show and rank by payer digits and time (AUD-17); F2 explicit override for wrong-account credits (AUD-18); F3 reversals held for review (AUD-24); F4 runbook text: SMS credit is not proof (AUD-04); F5 payer-ownership mechanism (AUD-03); F6 two extra SMS facts from the phone (AUD-04); F7 member removal after refund (AUD-25).
- **Depends on:** owner decisions for F2, F3, F5, F7; genuine CBE SMS for F1 tuning.
- **Effort:** F1 to F4: 2.5 days. F5: 1 to 3 days after the decision. F6: 1 day. F7: 0.5 day.
- **Risk:** F5 is a product decision with customer-experience consequences.
- **Regression:** financial-integrity and device tests; new tests per item.
- **Acceptance:** two same-amount CBE credits: the matching one is ranked first and marked; plain `/approve` refuses a wrong-account credit; automatic matching stays off until F5 is accepted.

## Package G: independent acceptance methodology

- **Objective:** numbers that mean what they say.
- **Work orders:** G1 per-layer scorers (document 10) built on the scripts in `diagnostics/`; G2 held-out set owned outside development; G3 reporting template that never mixes suites; G4 owner-approved decision table for `evaluateMatch` and for reviewer policy.
- **Depends on:** owner to hold the set and approve the table.
- **Effort:** 2 days.
- **Risk:** none technical.
- **Acceptance:** a release report with layers A to J scored separately, on a set the developers did not see.

## Before any of this is released

The existing release gates stand: payment architecture under Telegram's rules, live Telegram acceptance, genuine matched payments for both providers, physical phones, privacy and retention, licensed logo, production configuration, client acceptance.

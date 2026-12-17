# 032 scenario coverage matrix

Real dashboard page and real bot handlers on FICTIONAL in-memory data, with mock Telegram and mocked Mistral; not staging. The "Actual" column records what the capture read from the page; it repeats in `screenshot-index.md`.

**Folders:**
- `D` = `02-dashboard-desktop` (1440 × 900)
- `M` = `03-dashboard-mobile` (390 × 844)
- `T` = `05-transcripts`
- `R` = `04-live-interaction-recording`

| ID | Scenario | Expected | Actual (observed) | Evidence | Status | Defects observed |
|---|---|---|---|---|---|---|
| V01 | Populated verification queue | Longest waiting first; priority pills; Notes readable; cards on a phone | 35 cases; the table fits at 1440 (also checked at 1280); cards on a phone (up to 900 px) | D/A01, M/A01, `01-before-after/queue-*` | Pass | — (the narrow phone caption and the Review button cut off at 1440 in the first capture were both fixed) |
| V02 | Searchable SMS selection | Amount and time filters; filters kept through refreshes | "Showing 1–9" for fee plus time | D/A02, M/A02 | Pass | — |
| V03 | Many same-amount SMS suggestions | Bounded list of 25 per page; closest in time first; "No FT reference" stated | "Showing 1–25 (more on the next page)" with 170 SMS of 3,000 ETB | D/A03, M/A03 | Pass | — |
| V04 | Compact verification workspace | Customer, merchant and decision areas; decisions reachable without passing 20 SMS | Three areas; actions panel sticky at 1440 | D/A04 (+ full page), M/A04 (+ full page), `01-before-after/workspace-*` | Pass | The workspace opens below the queue; with 34 cases the reviewer scrolls down to it (unchanged from 031) |
| V05 | Expanded merchant SMS | Full text and official receipt link, in the workspace | Text and link shown | D/A05 | Pass | — |
| V06 | Selected and reserved SMS | Reserve fills the form and marks the row | The form's SMS field holds the reserved ID | D/A06 | Pass | — |
| V07 | Incorrect amount, inline | Sentence beside the buttons; no allocation | "The credited amount is less than the required enrollment fee." | D/A07, `01-before-after/incorrect-amount-*` | Pass | — |
| V08 | Successful approval, truthful notification | "Verified and allocated"; invitation queued, then accepted by Telegram | Queued, then "accepted by Telegram (this does not prove the customer has read it)" | D/A08-approval-queued, D/A08-approval-accepted | Pass | — |
| V09 | Duplicate payment prevention | A used SMS disables Verify with a reason; the server refuses | A 3,000 ETB customer typed a paid customer's reference and the reviewer entered that payment's used SMS: Verify shows "This transaction has already been used."; the API refused with 409 `competing_claim` | D/A09 | Pass | The live line stays neutral for an SMS typed by hand outside the newest 100 and the search results (Verify and the server still refuse) |
| V10 | Disabled buttons with explanation | Dashed or muted look; reason line | "Verify is unavailable: Take this case before verifying." | D/A10, `01-before-after/disabled-verify-*` | Pass | — |
| V11 | Every rejection decision (6) | Result beside the buttons; customer notification queued | All 6 recorded: "decision recorded … Customer notification: queued" | D/A11-reject-* (6 files) | Pass | — |
| V12 | Phone: successful approval | Result and delivery status where tapped | "Payment verified and allocated … Invitation: queued" | M/A12 | Pass | — |
| V13 | Phone: rejection | Result beside the buttons | "Reject: wrong receiving account: decision recorded…" | M/A13 | Pass | — |
| V14 | Another reviewer takes the case | "Another reviewer holds this case"; Verify and decisions disabled | As expected; the reason says another reviewer holds it | D/A14, R | Pass | Take stays pressable (the server refuses with a clear sentence); kept so the 030 test still passes |
| V15 | Another reviewer releases | Only Take comes back | "Not taken yet…"; Verify says to take the case first | D/A15, R | Pass | — |
| V16 | Another reviewer completes it while open here | "No longer open"; every action disabled | As expected | D/A16, R | Pass | — |
| V17 | Expired SMS text | No raw text; retention message | "Text expired under the retention policy. Captured facts remain" | D/A17 | Pass | A 30-day-old SMS is still listed as "Available" (unchanged policy; verifying with it is refused with evidence_text_expired) |
| V18 | Session expiration | Evidence removed; sign-in link; nothing submitted | "Your dashboard session has ended…"; 0 evidence rows left | D/A18 | Pass | — |
| V19 | Classic theme | Same layout; disabled distinct | Captured | D/A19 | Pass | — |
| V20 | Midnight theme | Same layout; disabled distinct | Captured | D/A20 | Pass | — |
| R01 | Live recording | New SMS, stable rows, open SMS kept, scroll kept, typing kept, ownership changes | 99 of 100 row nodes kept (the oldest dropped off the 100-row list); the open SMS stayed open; the page scroll moved by one row height to keep the same rows on screen (anchoring); the evidence list scroll was kept; the typed note survived take, release and completion | R/R01-live-refresh-and-reviewers.webm, R/R01-observations.json | Pass | — |
| T01 | Wrong receiving account, EN and AM | Specific message; same buttons | Sent through the real bot and outbox | T/T-wrong_receiving_account-{en,am} | Pass (AM not reviewed by a native speaker) | — |
| T02 | Failed, reversed or invalid, EN and AM | Specific message; same buttons | Sent | T/T-failed_payment-{en,am} | Pass (AM not reviewed by a native speaker) | — |
| T03 | Payment not found, EN and AM (unchanged) | 24-hour rule, do not pay again | Sent | T/T-payment_not_found-{en,am} | Pass | — |
| N01 | Notification delivery states in the data | Queued, accepted, failed, outcome unknown | 25 sent, 1 failed (5 attempts), 1 outcome unknown, 1 queued; all produced by the real outbox | `07-review-documents/capture-facts.json`, `06-performance/measurements.json` | Pass | — |

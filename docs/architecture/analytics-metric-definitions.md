# Analytics metric definitions (WO-043, WO-044, WO-046)

Implementation: `apps/worker/src/analytics/index.ts` (`loadDataset` + pure `computeAnalytics`). Served by `GET /dashboard/api/analytics` (authenticated, read-only).

## General rules

- **Source of truth.** Only canonical records are used: `participants`, `enrollments`, `payment_claims`, `allocations` + `incoming_credits`, `invites`, `joins`, `entitlements`. There is no separate event store. A repeated `/start`, a replayed update, a second button press or a retried invite creates no extra row, so it cannot be counted twice.
- **No join multiplication.** Each query returns at most one row per entity:
  - one per participant;
  - one per enrollment (a participant has at most one per campaign);
  - one per claim;
  - one per allocation (unique per credit, claim and enrollment);
  - one first invite per enrollment;
  - one join per entitlement.
  
  Totals are summed in code over those rows.
- **Money.** All amounts are integer minor units (ETB × 100). Revenue for an enrollment is its `enrollments.price_minor`, the amount the allocation guard already proved equal to the credit.
- **Days.** All days are Africa/Addis_Ababa days (UTC+3, no daylight saving): 00:00 inclusive to the next 00:00 exclusive.
  - Ranges: `today`, `yesterday`, `7d` (today and the 6 days before), `30d`, `campaign` (from `campaigns.opens_at`, or earlier if today is earlier, to the end of today) and `custom` (`from`/`to` dates inclusive, at most 366 days).
  - Invalid dates, reversed ranges and unknown range names return 400.
- **Rates.** Every rate is `numerator / denominator × 100` with one decimal, or `null` (shown as "n/a") when the denominator is 0. A rate is never shown as NaN or ∞.
- **Synthetic data.** Synthetic test payments are counted like any other, so the demo and acceptance data can be checked. The dashboard shows a banner with the synthetic count whenever any exist (`current.syntheticVerifiedPayments`). Production refuses synthetic events (`ALLOW_SYNTHETIC_EVENTS`).

## Period activity vs acquisition cohort

Two views exist so that no rate mixes periods.

- **Period activity** (`activity.*`): events whose own timestamp falls in the range. Use it for "what happened this week". No conversion rate is computed from activity counts.
- **Acquisition cohort** (`cohort.*`, `funnel`, `byCategory`): users first seen (`participants.created_at`) in the range, and the furthest stage each has reached **up to now**. Every conversion rate (registration, payment, admission, per source) uses this view. Numerator and denominator are the same users.

## Period activity metrics

| Metric | Definition (event in range) | Source column |
|---|---|---|
| New bot users | participants first seen | `participants.created_at` |
| Classified / unclassified | new users with a source / without one (unanswered or legacy) | `acquisition_source` |
| Marketing source identified | source recorded in the period | `participants.source_selected_at` |
| Registration started | `/register` used or web enrollment created | `registration_started_at`, else `enrollments.created_at` |
| Registration completed | enrollment (order) created | `enrollments.created_at` |
| Payment claims submitted | claims submitted (a resubmission after rejection counts again) | `payment_claims.created_at` |
| Verified payments | allocations made, which equals unique paid enrollments (one allocation per enrollment) | `allocations.created_at` |
| Verified enrollment revenue | Σ `price_minor` of those enrollments | `enrollments.price_minor` |
| Discounts granted | Σ (`direct_price_minor` − `price_minor`) over verified enrollments | campaign + enrollment |
| Discounted / regular enrollments | verified enrollments with price below / equal to the direct price | — |
| Rejected payment claims | claims rejected | `payment_claims.decided_at`, status `rejected` |
| Invitations issued | first invite link created per enrollment | `min(invites.created_at)` with a link |
| Community admissions | identity-checked joins | `joins.joined_at` |
| Access revoked | entitlements revoked | `entitlements.revoked_at` |
| Refunds recorded / refunded value | paid enrollments refunded in the period | `enrollments.refunded_at` |
| Net verified revenue | verified revenue − refunded value (same period) | — |
| Provider distribution | verified payments and revenue by provider | `incoming_credits.provider` via allocation |

## Current state (not bound to the period)

| Metric | Definition |
|---|---|
| Unique bot users | participants first seen before the end of the range |
| Pending payment claims | claims in `pending` or `review` now |
| Pending payment value | Σ `price_minor` of those claims' enrollments. **Never revenue** |
| Reversed after approval | allocations whose credit was later reversed by the bank or device (`credit_status = reversed`). Shown for a manual decision; not subtracted automatically |

## Cohort and funnel

For users first seen in the range, the funnel stages are: bot started → source identified → registration started → registration completed → payment submitted → payment verified → invitation issued → community admitted.
- **"From previous"** is stage *n* ÷ stage *n−1*; **"from start"** is stage *n* ÷ users. Both use the same users.
- A user not at a stage may still progress. The dashboard says this is **not confirmed abandonment**.

`byCategory` gives the same stages per first-touch category, plus `conversion` = verified ÷ users. The categories are mutually exclusive, so the per-category users add up to the cohort total (checked by `scripts/demo-data.mjs`). The dashboard also shows Influencer 1 combined (link + self-reported), with each part listed separately.

## Treatment of special cases

| Case | Treatment |
|---|---|
| Duplicates (repeated `/start`, replayed updates, button re-presses, duplicate SMS, repeated approvals, retried invites) | No new canonical row is created, so nothing is double-counted |
| Unmatched credits, unresolved CBE receipt-link credits | Not revenue (no allocation). Shown under operations |
| Pending claims | Not revenue. Shown as pending value |
| Access revocation without refund | Not a refund; revenue unchanged; counted under "access revoked" |
| Refund (`/refund`) | Counted in refunded value in the period it was recorded; net revenue subtracts it |
| Bank/device reversal of an allocated credit | Flagged (`reversedAllocatedCredits`); revenue unchanged until an admin records a refund. Reversal data from SMS is not yet verified as reliable |
| Legacy participants | Category `legacy`. Their payments count in activity; their enrollment kept its original price (`pricing_basis` NULL) |
| Rejected then resubmitted claim | Both claims count as submitted; only an approval creates revenue |
| Filters | `source` (a category, or `influencer1` for link + self) limits participants and everything that depends on them. `provider` limits claim and payment metrics only, not user counts |

## CSV export

`GET /dashboard/api/export.csv` exports per-category cohort rows, period totals, provider totals and the range. It contains no names, Telegram IDs, references or accounts. It is audited (`dashboard_export`) and formula-safe (cells starting with `= + - @` are prefixed).

## Verification

- `tests/unit/analytics.test.ts`: hand-computed expectations, including boundaries, cohort vs period, zero denominators and refunds.
- `tests/e2e/journey.test.ts`: values after a full synthetic journey.
- `scripts/demo-data.mjs`: 181 values from 9 ranges and filters on real local D1, compared with an independent calculation.

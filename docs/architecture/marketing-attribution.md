# Marketing attribution and pricing (WO-040, WO-041, WO-042)

Status: implemented and tested locally with synthetic data (MC-INTEGRATION-004). The business rules below are **provisional defaults**; see decisions D11–D14 in `docs/decisions/REGISTER.md`.

## Categories

Every participant is in exactly one category. The category is derived from two columns on `participants`, so no separate marketing table exists.

| Category | `acquisition_source` | `attribution_method` | Price (default) | Commission evidence |
|---|---|---|---|---|
| `influencer1_link`: Influencer 1, validated affiliate link | `influencer1` | `affiliate_link` (+ `attribution_affiliate_id`) | 300000 | Yes, the only category that is |
| `influencer1_self`: Influencer 1, self-reported | `influencer1` | `self_reported` | 300000 | No |
| `influencer2`: Influencer 2, self-reported | `influencer2` | `self_reported` | 300000 | No |
| `client_ads`: M_S Trading advertisements | `client_ads` | `self_reported` | 330000 | — |
| `organic`: friend or recommendation | `organic` | `self_reported` | 330000 | — |
| `other`: other / not sure | `other` | `self_reported` | 330000 | — |
| `unclassified`: started the bot, question not answered | NULL | NULL | can't enroll until answered | — |
| `legacy`: existed before migration 0002 | `legacy` | `legacy` | price already fixed on their enrollment | — |

The mapping lives in one place: `categoryOf()` and `CATEGORY_SQL` in `packages/domain/src/attribution.ts`. A correction made by an admin keeps the source and sets the method to `admin_correction`. A corrected `influencer1` is reported as `influencer1_self`, never as link traffic.

## Flows

**Flow A, affiliate link.**
1. `/start ref_<CODE>` in the bot, or `?ref=` on the web page, is checked against `affiliates` (active, same campaign).
2. A valid code on the participant's first touch sets the source to `influencer1` with method `affiliate_link`. No question is asked, and the fee shown is 3,000 ETB.
3. An invalid code records nothing. The user gets the normal question, and the code alone gives no discount.

**Flow B, direct entry.**
1. `/start` without a valid code asks "How did you hear about our Trading Masterclass?" with five inline buttons.
2. The answer is recorded as `self_reported`, and the fee follows from the answer.
3. On the web page, if no source is known yet, `/api/enroll` answers `409 source_required` with the same choices before it consumes the login. The page shows the question and resubmits with `source`.

**First touch is final.**
- `recordFirstTouch()` only writes when `acquisition_source IS NULL`.
- The trigger `participants_first_touch` aborts any later change unless the new method is `admin_correction`.
- A later link or answer therefore changes neither the source nor the price.

## Questionnaire callback security

Callback buttons are honoured only for the questionnaire; every other callback is answered and ignored, as before (I11).
- `callback_data` is `src:<nonce>:<choice>`, where the choice is one of `i1 i2 ad or ot`. Anything that does not match `CALLBACK_RE` is ignored.
- The nonce is 12 random characters, stored in `bot_prompts`, and bound to the Telegram user and the campaign. It expires after 2 hours.
- It is accepted only:
  - in a private chat, where `chat.id` equals `from.id`;
  - from a non-bot sender;
  - while the participant has no source;
  - for the same campaign.
- The answer, the audit row and the nonce deletion run in one D1 batch. A replay, an expired nonce, another user's button, a group copy or a manipulated choice therefore changes nothing (`tests/e2e/attribution.test.ts`).

## Pricing

- `priceForCategory()` returns the campaign's `referral_price_minor` (300000) for categories in `DISCOUNT_CATEGORIES` (default: `influencer1_link`, `influencer1_self`, `influencer2`). Every other category gets `direct_price_minor` (330000).
- Only two prices exist, so discounts cannot stack. The client never sends an amount.
- The price is written to `enrollments.price_minor`, and `enrollments.pricing_basis` records the category that set it. Both are immutable by trigger.
- Claims must match the enrollment's price exactly. A tampered payload (`priceMinor`, `amount`, `affiliate`) is ignored (test "price cannot be chosen or tampered with").

## Corrections

The command is `/correct_source <telegramUserId|participantId> <source> <reason>`.
- Admin only. The reason must be at least 8 characters.
- It writes an append-only `attribution_corrections` row with the old and new values, a timestamp, the actor and `price_effect`.
- **It never changes an existing enrollment price.**
  - `price_effect = none`: the price is unaffected.
  - `no_enrollment_yet`: the new source sets the price at enrollment.
  - `price_kept_differs`: the enrollment keeps its price although the new source would price differently. Settle any refund or top-up outside the system and record it.

## Historical records

Migration 0002 labels every participant who already existed as `legacy`. No marketing source is inferred. Their enrollments keep `pricing_basis = NULL` and their original price.

## Configuration (all optional; unset = placeholder, never invented)

`INFLUENCER_1_NAME`, `INFLUENCER_2_NAME` (button and report labels), `DISCOUNT_CATEGORIES` (comma list of categories), and the affiliate code in the `affiliates` table (seed: synthetic `CREATOR`).

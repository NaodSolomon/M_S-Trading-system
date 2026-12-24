# Marketing attribution and pricing (WO-040..042, revised in WO-052/053)

Status: implemented and tested locally with synthetic data. MC-INTEGRATION-005A applied the owner's final decisions (D21–D24 in `docs/decisions/REGISTER.md`). This is an owner-requested change of rules (MC-CHG-001), not a defect fix: the MC-INTEGRATION-004 model followed the earlier requirements.

## Programme switch (MC-039D, D-127): off since December 2026

`INFLUENCER_PROGRAM_ENABLED` must be exactly `"true"`. Anything else, including not set, is off. The rest of this page describes the programme while it is on. While it is off:

- There is no question and no influencer button. `/start ref_<CODE>` is an ordinary start. A button of an older questionnaire records nothing and leads to the offer.
- Every new enrollment pays the direct price (3,150 ETB, shown against 3,300 ETB) with `pricing_basis = client_ads` and no affiliate. The participant is recorded as `client_ads` without a method, because nobody was asked.
- No commission row and no influencer report is created, also not for enrollments made through a link before the switch.
- Existing enrollments keep their agreed price. Sources, commissions and reports already recorded are not changed.

## Active sources (exactly three)

| Category | How it is established | `acquisition_source` / `attribution_method` | Fee | Commission evidence |
|---|---|---|---|---|
| `influencer1_link`: Influencer 1 | **Validated affiliate link only** (`/start ref_<CODE>` or `?ref=` on the optional website) | `influencer1` / `affiliate_link` + `attribution_affiliate_id` | 300000 | Yes, the only category that is |
| `influencer2`: Influencer 2 | Questionnaire answer (self-reported) | `influencer2` / `self_reported` | 300000 | No |
| `client_ads`: M_S Trading | Questionnaire answer (self-reported) | `client_ads` / `self_reported` | 330000 | — |

The direct-entry question "How did you hear about our Trading Masterclass?" has **exactly two buttons**: the configured Influencer 2 name and "M_S Trading". Influencer 1, friend or recommendation, organic, other, unknown and not sure are not offered anywhere (bot, website, contracts, admin corrections).

## Internal states (never offered as answers)

| Category | Meaning | Fee |
|---|---|---|
| `pending` | Started the bot, question not answered yet (`acquisition_source` NULL) | None yet: `/register`, `/api/enroll` and `createEnrollment()` refuse with `source_required` until the question is answered. **Never counted as M_S Trading.** |
| `legacy_influencer1_self` | Answered "Influencer 1" under the MC-INTEGRATION-004 rules (no link evidence) | Keeps the 3,000 ETB it was quoted (D22, provisional). Never counted as link traffic or in the Influencer 1 email. |
| `legacy_organic`, `legacy_other` | Answered a retired option under the MC-INTEGRATION-004 rules | 3,300 ETB as quoted. Not counted as M_S Trading. |
| `legacy` | Existed before attribution (migration 0002) | Price already fixed on the enrollment |

The mapping lives in one place: `categoryOf()` in `packages/domain/src/attribution.ts`. Nothing is reclassified: retired answers stay in the rows exactly as recorded and are only labelled `legacy_*` in reports.

## Enforcement layers

1. **Callbacks**: `CALLBACK_RE` is `^src:([a-z0-9]{12}):(i2|ad)$`. A button payload with any removed code (`i1`, `or`, `ot`) or any other shape is refused with "This button is not active". Nonce rules are unchanged: 12 random characters in `bot_prompts`, bound to the Telegram user and campaign, 2-hour expiry, private chat only, non-bot sender, only while the participant has no source; answer + audit + nonce deletion run in one D1 batch.
2. **Website contract**: `enrollRequest.source` in `packages/contracts` is `z.enum(['influencer2', 'client_ads'])`.
3. **Admin corrections**: `/correct_source` accepts only `influencer2` or `client_ads`. Influencer 1 cannot be set by a correction ("Influencer 1 attribution needs their affiliate link and cannot be set by a correction").
4. **Database** (migration 0003, additive): triggers `participants_active_source_insert` and `participants_active_source_update` abort any new or changed row whose source is not `influencer2`, `client_ads`, or `influencer1` **with** `affiliate_link` and an affiliate id. Rows already holding a retired value are untouched; the update trigger only fires when the source, method or affiliate actually changes. The 0002 trigger `participants_first_touch` still makes the first touch final.

## Flows

**Flow A, Influencer 1 link.** A valid, active code for the current campaign on the participant's first touch records `influencer1/affiliate_link`. No question is asked; the fee shown is 3,000 ETB. Repeating the link changes nothing.

**Invalid, disabled or other-campaign code.** Nothing is recorded and no discount is given. The bot says "That referral link is not valid, so no referral was recorded" and shows the normal two-button question (the website answers `unknown_referral_code` and tells the customer to open the page without the code).

**Flow B, direct entry.** The two-button question. The answer is recorded as `self_reported`; the fee follows from it. An unanswered question leaves the participant `pending`; repeated `/start` shows the question again; `/register` asks it first.

## Pricing

- `priceForCategory()` returns `referral_price_minor` (300000) for categories in `DISCOUNT_CATEGORIES`, default `influencer1_link, influencer2, legacy_influencer1_self`; every other category gets `direct_price_minor` (330000). `pending` has no price.
- Only two prices exist, so discounts cannot stack. The client never sends an amount: the bot claim conversation uses the enrollment's own price, and the website must send exactly that price (`amount_must_equal_price`).
- `enrollments.price_minor` and `pricing_basis` are immutable by trigger; nothing reprices an existing enrollment.

## Corrections

`/correct_source <telegramUserId|participantId> <influencer2|client_ads> <reason>`: admin only, reason at least 8 characters, an append-only `attribution_corrections` row with old and new values, actor, time and `price_effect` (`none`, `no_enrollment_yet`, `price_kept_differs`). It never changes an existing enrollment price; settle any difference outside the system and record it.

## Configuration (unset = placeholder, never invented)

`INFLUENCER_1_NAME`, `INFLUENCER_2_NAME` (button and report labels; placeholders "Influencer 1" / "Influencer 2"), `DISCOUNT_CATEGORIES`, and the affiliate code in the `affiliates` table (seed: synthetic `CREATOR`).

## Tests

`tests/e2e/attribution.test.ts` (two buttons, removed answers refused at every layer, pending never M_S Trading, invalid/disabled/repeated codes, correction refusals including the DB trigger, 0003 upgrade keeps legacy rows), `tests/unit/domain.test.ts` (category and price mapping), `tests/e2e/telegram-first.test.ts` (bot-only journeys).

-- MC-INTEGRATION-007C (WO-208). Additive only: no existing row's price, constraint or trigger changes.
-- Founder-approved three-tier pricing, integer minor units:
--   M_S Trading (questionnaire)      direct_price_minor       330000  (3,300 ETB)
--   Kmoney, Influencer 1 (link only) referral_price_minor     300000  (3,000 ETB; 500 ETB commission, migration 0007)
--   Bertemios, Influencer 2 (quest.) influencer2_price_minor  315000  (3,150 ETB; no commission, no report)
-- Prices are frozen on each enrollment when it is created (enrollments.price_minor), so this changes only enrollments
-- created after the migration: nobody already enrolled is repriced (no retroactive increase without a policy).
ALTER TABLE campaigns ADD COLUMN influencer2_price_minor INTEGER CHECK (influencer2_price_minor IS NULL OR influencer2_price_minor > 0);
-- Only a campaign whose standard price is the approved 3,300 ETB gets the approved Bertemios price; any other campaign
-- keeps the pre-0008 rule (Bertemios pays the referral price) until it is configured explicitly.
UPDATE campaigns SET influencer2_price_minor = 315000 WHERE direct_price_minor = 330000 AND influencer2_price_minor IS NULL;
-- The same rule for a campaign created later without the column (seed files written for older schemas, a new
-- deployment): set only when not given, only at the approved standard price.
CREATE TRIGGER campaigns_influencer2_price AFTER INSERT ON campaigns
WHEN NEW.influencer2_price_minor IS NULL AND NEW.direct_price_minor = 330000
BEGIN UPDATE campaigns SET influencer2_price_minor = 315000 WHERE id = NEW.id; END;

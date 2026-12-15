-- MC-HOTFIX-002. Additive only: one nullable column; no existing row's price, constraint or trigger changes.
-- Separates two meanings that direct_price_minor used to carry:
--   reference_price_minor  the original "list" price (330000) every customer discount is measured against; never charged
--   direct_price_minor     what an M_S Trading (organic) customer pays (315000 from the final pricing decision)
-- referral_price_minor (Kmoney) and influencer2_price_minor (Bertemios) stay the payable prices (300000 each).
-- Enrollment prices are frozen when created (enrollments.price_minor), so nobody already enrolled is repriced.
ALTER TABLE campaigns ADD COLUMN reference_price_minor INTEGER CHECK (reference_price_minor IS NULL OR reference_price_minor > 0);
-- Existing campaigns: the reference is the standard price they had until now (a no-op for behaviour).
UPDATE campaigns SET reference_price_minor = direct_price_minor WHERE reference_price_minor IS NULL;

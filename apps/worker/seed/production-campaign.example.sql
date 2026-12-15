-- PRODUCTION CAMPAIGN TEMPLATE (007C WO-208/209/217). Copy, replace every REPLACE_ value, review, then apply ONCE:
--   npx wrangler d1 execute <production-db> --remote --file <your copy>.sql
-- Never commit the filled-in copy. Prices are integer santim (ETB x 100) and are frozen into each enrollment when it is
-- created; changing a campaign price later never changes an existing customer's fee.
--   original reference price (never charged) reference_price_minor 330000  (3,300 ETB; every discount is measured from it)
--   M_S Trading (questionnaire)      direct_price_minor      315000  (3,150 ETB; 150 ETB discount)
--   Kmoney (validated affiliate link) referral_price_minor   300000  (3,000 ETB; 300 ETB discount; 500 ETB commission per verified payment)
--   Bertemios (questionnaire)        influencer2_price_minor 300000  (3,000 ETB; 300 ETB discount; no commission, no report)
-- Dates are UTC: Addis Ababa midnight is 21:00Z of the previous day.
INSERT INTO campaigns (id, name, currency, direct_price_minor, referral_price_minor, influencer2_price_minor, reference_price_minor, status, opens_at, closes_at)
VALUES ('elite2027', '2027 The Elite Circle Masterclass', 'ETB', 315000, 300000, 300000, 330000, 'active', 'REPLACE_OPENS_AT_ISO_UTC', 'REPLACE_CLOSES_AT_ISO_UTC');

-- Kmoney's affiliate code (the ?start=ref_<code> link) is supplied by the founder; it is not invented here.
-- report_chat_id stays NULL: the daily report goes by email (INFLUENCER_1_EMAIL secret), never to a Telegram chat.
INSERT INTO affiliates (id, campaign_id, code, display_name, report_chat_id, active)
VALUES ('kmoney', 'elite2027', 'REPLACE_KMONEY_AFFILIATE_CODE', 'Kmoney', NULL, 1);

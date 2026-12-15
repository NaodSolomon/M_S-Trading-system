-- LOCAL/TEST ONLY. Synthetic placeholder values; real campaign name, dates, affiliate code and
-- recipient are open questions Q01/Q02/Q49/Q53. Never apply to production.
-- Final pricing: reference 3,300 (never charged), M_S Trading 3,150, Kmoney 3,000, Bertemios 3,000.
INSERT OR IGNORE INTO campaigns (id, name, currency, direct_price_minor, referral_price_minor, influencer2_price_minor, reference_price_minor, status, opens_at, closes_at)
VALUES ('mc1', '2027 The Elite Circle Masterclass (SYNTHETIC)', 'ETB', 315000, 300000, 300000, 330000, 'active', '2026-12-10T21:00:00.000Z', '2026-12-31T21:00:00.000Z');
INSERT OR IGNORE INTO affiliates (id, campaign_id, code, display_name, report_chat_id, active)
VALUES ('aff1', 'mc1', 'CREATOR', 'Creator (SYNTHETIC)', '9000002', 1);

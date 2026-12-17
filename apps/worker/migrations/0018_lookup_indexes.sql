-- MC-PAYMENT-PERFORMANCE-FINALIZATION-033 (033D). Additive, index-only; no data or column changes; safe to apply before or after
-- the 033 Worker, and harmless to older Workers. Measured in the 033 load harness (EXPLAIN QUERY PLAN of every statement):
-- 1. Every bot interaction looks the customer's enrollment up by participant; enrollments was unique only on
--    (campaign_id, participant_id), so that lookup read the whole table (3,000 rows at campaign size; 92 -> 5 us locally).
-- 2. The SMS behind a merchant credit was found by scanning sms_candidates (grows with every merchant SMS for 30 days).
CREATE INDEX IF NOT EXISTS enrollments_participant ON enrollments (participant_id);
CREATE INDEX IF NOT EXISTS sms_candidates_credit ON sms_candidates (credit_id) WHERE credit_id IS NOT NULL;
-- 3. A customer's latest claim (status questions, the payment-status button) scanned payment_claims.
CREATE INDEX IF NOT EXISTS payment_claims_enrollment ON payment_claims (enrollment_id, created_at);

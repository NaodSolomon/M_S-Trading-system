-- MC-LIVE-TESTING-018B. Replaces two triggers; no table, column or row is changed or removed.
-- The enrollment's price, validated referral and pricing basis stay immutable EXCEPT through one narrow door: an UNPAID enrollment
-- (status pending_payment) with no open or decided-approved payment claim, while a per-enrollment authorization row exists in
-- `settings` ('enrollment_reselect:<enrollment id>'). Only the Worker's demonstration-reset path (DEMO_RESET_ON_START=true, never
-- in production) writes that row, in the same batch as the update, and deletes it again. A paid, cancelled or refunded enrollment,
-- one with a claim being verified, and any update without the row are refused exactly as before. Participant, campaign and
-- currency stay immutable always. Claims are never touched (a decided claim is final: claims_transition).
-- Rollback: restore the 0001 and 0002 trigger bodies (docs/reports/MC-LIVE-TESTING-018B.md, section 9).
DROP TRIGGER enrollments_immutable;
CREATE TRIGGER enrollments_immutable BEFORE UPDATE OF price_minor, currency, affiliate_id, participant_id, campaign_id ON enrollments
WHEN NOT (
  OLD.status = 'pending_payment'
  AND NEW.participant_id IS OLD.participant_id AND NEW.campaign_id IS OLD.campaign_id AND NEW.currency IS OLD.currency
  AND EXISTS (SELECT 1 FROM settings WHERE key = 'enrollment_reselect:' || OLD.id)
  AND NOT EXISTS (SELECT 1 FROM payment_claims WHERE enrollment_id = OLD.id AND status IN ('pending', 'review', 'approved'))
)
BEGIN SELECT RAISE(ABORT, 'enrollment price/attribution/identity is immutable'); END;

DROP TRIGGER enrollments_pricing_basis_immutable;
CREATE TRIGGER enrollments_pricing_basis_immutable BEFORE UPDATE OF pricing_basis ON enrollments
WHEN NOT (
  OLD.status = 'pending_payment'
  AND EXISTS (SELECT 1 FROM settings WHERE key = 'enrollment_reselect:' || OLD.id)
  AND NOT EXISTS (SELECT 1 FROM payment_claims WHERE enrollment_id = OLD.id AND status IN ('pending', 'review', 'approved'))
)
BEGIN SELECT RAISE(ABORT, 'enrollment pricing basis is immutable'); END;

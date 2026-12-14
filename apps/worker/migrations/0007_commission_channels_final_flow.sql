-- MC-INTEGRATION-007B. Additive only: no existing row, constraint or trigger changes.
-- 1. Affiliate commission ledger (WO-168/169): one immutable earning per verified Influencer 1 allocation.
-- 2. Receipt evidence the final conversation no longer asks the customer to confirm (WO-156/164).
-- 3. Receiving-channel provenance for device credits and cross-channel corroboration (WO-161/162).
-- 4. Invitation delivery bookkeeping so a renewed or synchronous invitation is never announced twice (WO-164).

-- ---- 1. Commission ledger ----
-- The amounts are copied at earning time (founder-approved fixed 500 ETB per eligible verified payment), so a later
-- rate change never rewrites history. company_share_minor = gross_minor - commission_minor (CHECK below).
-- status: earned | on_hold (refund or reversal recorded: settlement policy pending, never silently deleted).
-- Settlement (actual payout) is not recorded here: there is no payout record, so nothing is ever "paid".
CREATE TABLE commission_earnings (
  id TEXT PRIMARY KEY,
  allocation_id TEXT NOT NULL UNIQUE REFERENCES allocations(id),
  enrollment_id TEXT NOT NULL UNIQUE REFERENCES enrollments(id),
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  gross_minor INTEGER NOT NULL CHECK (gross_minor > 0),
  commission_minor INTEGER NOT NULL CHECK (commission_minor > 0),
  company_share_minor INTEGER NOT NULL CHECK (company_share_minor >= 0),
  status TEXT NOT NULL DEFAULT 'earned' CHECK (status IN ('earned', 'on_hold')),
  hold_reason TEXT,
  basis TEXT NOT NULL, -- 'allocation' (live) or 'migration_0007_backfill' (verified allocations that existed before 0007)
  earned_at TEXT NOT NULL, -- = allocation time, so period reports match verified-payment counts
  created_at TEXT NOT NULL,
  CHECK (company_share_minor = gross_minor - commission_minor)
);
CREATE INDEX commission_earned_at ON commission_earnings (earned_at);

-- Money columns are immutable; only status/hold_reason may change (earned -> on_hold).
CREATE TRIGGER commission_immutable BEFORE UPDATE OF allocation_id, enrollment_id, affiliate_id, gross_minor, commission_minor, company_share_minor, earned_at, basis ON commission_earnings
BEGIN SELECT RAISE(ABORT, 'commission earning amounts are immutable'); END;
CREATE TRIGGER commission_transition BEFORE UPDATE OF status ON commission_earnings
WHEN NOT (OLD.status = 'earned' AND NEW.status = 'on_hold')
BEGIN SELECT RAISE(ABORT, 'invalid commission status transition'); END;
CREATE TRIGGER commission_no_delete BEFORE DELETE ON commission_earnings
BEGIN SELECT RAISE(ABORT, 'commission earnings are never deleted'); END;

-- Backfill: verified allocations of validated-link enrollments that existed before this migration. Derived from the
-- allocation and the enrollment's own frozen price; marked by basis so it is distinguishable from live earnings.
INSERT INTO commission_earnings (id, allocation_id, enrollment_id, affiliate_id, gross_minor, commission_minor, company_share_minor, status, hold_reason, basis, earned_at, created_at)
SELECT 'ce_' || a.id, a.id, e.id, e.affiliate_id, e.price_minor, 50000, e.price_minor - 50000,
       CASE WHEN e.status = 'refunded' OR c.status = 'reversed' THEN 'on_hold' ELSE 'earned' END,
       CASE WHEN e.status = 'refunded' THEN 'refund_recorded' WHEN c.status = 'reversed' THEN 'credit_reversed' END,
       'migration_0007_backfill', a.created_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id JOIN incoming_credits c ON c.id = a.credit_id
WHERE e.pricing_basis = 'influencer1_link' AND e.affiliate_id IS NOT NULL AND e.price_minor > 50000;

-- ---- 2. Receipt evidence on the claim (read-only copies of what the reader returned) ----
ALTER TABLE payment_claims ADD COLUMN receipt_provider TEXT; -- provider printed on the receipt (the sending side); the claim's provider is the receiving account the customer chose
ALTER TABLE payment_claims ADD COLUMN receipt_payer_suffix TEXT; -- never copied into payer_hint: possession of a receipt is not ownership
ALTER TABLE payment_claims ADD COLUMN receipt_flags TEXT; -- 'uncertain', 'conflict' (comma list) as reported by the reader

-- ---- 3. Receiving channel ----
ALTER TABLE incoming_credits ADD COLUMN channel TEXT; -- 'sms' | 'notification' for device credits; NULL for older rows and statements
-- A second observation of an already recorded credit (same provider + reference + amount) from another channel or
-- device: kept as provenance, never a second credit.
CREATE TABLE credit_observations (
  id TEXT PRIMARY KEY,
  credit_id TEXT NOT NULL REFERENCES incoming_credits(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  event_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'notification')),
  observed_at TEXT NOT NULL,
  UNIQUE (device_id, event_id)
);

-- ---- 4. Invitations ----
ALTER TABLE invites ADD COLUMN notified_at TEXT; -- when the customer was sent this link (EN-31/EN-34)
UPDATE invites SET notified_at = created_at WHERE invite_link IS NOT NULL AND notified_at IS NULL;

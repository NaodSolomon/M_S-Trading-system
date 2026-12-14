-- MC-INTEGRATION-007A (MC-AUDIT-001 AUD-01 / MC-QA-002). Additive only: no table is rebuilt, no trigger changes, no
-- existing row is modified (old claims keep NULL in every new column).
-- payment_claims.amount_minor stays the order price: the allocation guard compares it with enrollments.price_minor.
-- These columns keep, separately, what the customer's receipt said and what the customer stated, so a reviewer can
-- see an underpayment, an overpayment, another recipient or an unsuccessful status. NULL always means "not known";
-- the enrollment fee is never written into them.
ALTER TABLE payment_claims ADD COLUMN entry_method TEXT CHECK (entry_method IS NULL OR entry_method IN ('receipt', 'receipt_partial', 'manual'));
ALTER TABLE payment_claims ADD COLUMN receipt_job_id TEXT;            -- the receipt job whose result is recorded below
ALTER TABLE payment_claims ADD COLUMN receipt_amount_minor INTEGER CHECK (receipt_amount_minor IS NULL OR receipt_amount_minor > 0); -- principal as read
ALTER TABLE payment_claims ADD COLUMN declared_amount_minor INTEGER CHECK (declared_amount_minor IS NULL OR declared_amount_minor > 0); -- amount the customer confirmed or typed
ALTER TABLE payment_claims ADD COLUMN receipt_reference TEXT;         -- reference as read (the claim's reference is what the customer confirmed)
ALTER TABLE payment_claims ADD COLUMN receipt_receiver_suffix TEXT;   -- last 4 digits of the recipient account as read
ALTER TABLE payment_claims ADD COLUMN receipt_status TEXT;            -- status word as read (completed, failed, pending, ...)
ALTER TABLE payment_claims ADD COLUMN edited_fields TEXT;             -- comma list of read values the customer changed

-- MC-INTEGRATED-RELEASE-022 (MC-CBE-MANUAL-BACKUP-001, MC-TELEGRAM-RACE-001). Additive only: nullable columns, one table,
-- indexes. No row is changed. Independent of 0015 (it may still be unapplied in staging): nothing here reads 0015's columns.
-- Rollback: the new columns and table are ignored by older Workers; never DROP them while a manual case is open (see the
-- release-022 runbook: drain or switch manual CBE off first).

-- The route a claim was given when it was submitted, persisted per claim. NULL (older claims) = automatic.
ALTER TABLE payment_claims ADD COLUMN route TEXT CHECK (route IS NULL OR route IN ('auto', 'manual'));
-- When the usable reference first entered the manual queue (UTC). A reopened attempt inherits the original case's value.
ALTER TABLE payment_claims ADD COLUMN queued_at TEXT;
ALTER TABLE payment_claims ADD COLUMN reopened_from TEXT; -- the earlier claim of the same case (resubmission or reopening)
ALTER TABLE payment_claims ADD COLUMN manual_state TEXT CHECK (manual_state IS NULL OR manual_state IN ('escalated'));
ALTER TABLE payment_claims ADD COLUMN assigned_to TEXT;      -- reviewer holding the review lease
ALTER TABLE payment_claims ADD COLUMN lease_expires_at TEXT; -- short, renewable; a lapsed lease frees the case
ALTER TABLE payment_claims ADD COLUMN updated_at TEXT;
CREATE INDEX claims_manual_queue ON payment_claims (route, status, queued_at);

-- A reviewer's short reservation of one eligible merchant SMS while comparing it with a case. Consumption is not a
-- reservation: a consumed SMS has a credit (credit_id) and a manual_verifications row, permanently.
ALTER TABLE sms_candidates ADD COLUMN reserved_by TEXT;
ALTER TABLE sms_candidates ADD COLUMN reserved_for TEXT; -- payment_claims.id
ALTER TABLE sms_candidates ADD COLUMN reserved_until TEXT;
CREATE INDEX sms_candidates_provider_time ON sms_candidates (provider, verification_status, occurred_at);

-- The reviewer-confirmed independent evidence behind a manual CBE approval, written in the same batch as the allocation.
-- One per claim, one per SMS: the same merchant SMS can never verify two payments.
CREATE TABLE manual_verifications (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL UNIQUE REFERENCES payment_claims(id),
  sms_candidate_id TEXT UNIQUE,           -- NULL only when the merchant statement was the evidence
  credit_id TEXT NOT NULL UNIQUE REFERENCES incoming_credits(id),
  reviewer TEXT NOT NULL,
  reference_norm TEXT NOT NULL,           -- reviewer-confirmed official FT reference
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0), -- independently confirmed credited principal
  currency TEXT NOT NULL,
  receiver_suffix TEXT NOT NULL,
  status_word TEXT NOT NULL,
  transaction_at TEXT NOT NULL,
  evidence_source TEXT NOT NULL CHECK (evidence_source IN ('sms_and_official_receipt', 'sms_and_statement', 'statement')),
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE TRIGGER manual_verifications_immutable BEFORE UPDATE ON manual_verifications BEGIN SELECT RAISE(ABORT, 'manual verifications are append-only'); END;
CREATE TRIGGER manual_verifications_no_delete BEFORE DELETE ON manual_verifications BEGIN SELECT RAISE(ABORT, 'manual verifications are append-only'); END;

-- Per-customer ordering of outgoing messages (MC-TELEGRAM-RACE-001): the chat a row writes to, and a marker set only while
-- a row is being sent, so a later message to the same chat waits for an earlier one already in flight.
ALTER TABLE outbox ADD COLUMN chat_id TEXT;
ALTER TABLE outbox ADD COLUMN sending_until TEXT;
CREATE INDEX outbox_chat ON outbox (chat_id, status, created_at);

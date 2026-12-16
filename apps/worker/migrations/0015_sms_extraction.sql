-- MC-LIVE-CORRECTIONS-021 (WO-05, D-126). Additive only: six nullable columns and one index on sms_candidates; no row changes.
-- Mistral text extraction of a merchant SMS is asynchronous (the receipt processor holds the key, the Worker never calls out), so a
-- candidate needs a durable work state and a lease: the existing table has neither, and its parse_status CHECK allows only
-- 'extracted' | 'review'. Used ONLY when MERCHANT_SMS_EXTRACTION=mistral; with the default (deterministic) nothing reads or writes
-- these columns, and existing rows keep extraction_status NULL (= extracted at capture, the existing behaviour).
-- Compatible both ways: the previous Worker ignores the columns. Rollback: leave them (harmless), or drop them when no row uses them.
ALTER TABLE sms_candidates ADD COLUMN extraction_status TEXT CHECK (extraction_status IS NULL OR extraction_status IN ('pending', 'processing', 'done', 'failed'));
ALTER TABLE sms_candidates ADD COLUMN extraction_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sms_candidates ADD COLUMN extraction_next_at TEXT;
ALTER TABLE sms_candidates ADD COLUMN extraction_lease TEXT;
ALTER TABLE sms_candidates ADD COLUMN extraction_lease_expires_at TEXT;
ALTER TABLE sms_candidates ADD COLUMN extraction_error TEXT;
CREATE INDEX sms_candidates_extraction ON sms_candidates (extraction_status, extraction_next_at);

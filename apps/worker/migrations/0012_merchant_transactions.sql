-- MC-CBE-ENRICHMENT-008. Additive only: one new table, no existing table or row changed.
-- A merchant transaction is an independently received merchant SMS (sms_candidates, kept unchanged) enriched with the
-- official digital receipt its link points to. It is EVIDENCE, never revenue: incoming_credits + allocations remain the
-- only source of truth for verified payments, commissions and entitlements, and the allocation status shown for a
-- transaction is always derived from them (never stored here).
-- Rollback (before any row matters): DROP TABLE merchant_transactions; also remove this file's row from d1_migrations.
-- Recovery: rows are re-creatable from sms_candidates while their text is retained; see docs/runbooks/cbe-receipt-enrichment.md.
CREATE TABLE merchant_transactions (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('cbe', 'telebirr')),
  device_id TEXT NOT NULL REFERENCES devices(id),   -- the authorized merchant device that captured the SMS
  sms_candidate_id TEXT NOT NULL UNIQUE,            -- the original SMS (sms_candidates.id). Not a foreign key: the SMS text expires, this record does not
  sms_sender TEXT NOT NULL,
  sms_received_at TEXT NOT NULL,                    -- the phone's SMS reception time
  receipt_key TEXT NOT NULL UNIQUE,                 -- SHA-256 of the official receipt link: one retrieval per receipt. The link itself is never stored here
  -- Enriched facts. Each carries its source in `provenance` (JSON: field -> 'sms' | 'receipt' | 'sms+receipt').
  reference_norm TEXT,                              -- financial transaction reference (FT...) from the official receipt only
  receipt_id TEXT,                                  -- a receipt/invoice number printed separately; never a reference
  amount_minor INTEGER CHECK (amount_minor IS NULL OR amount_minor > 0),
  currency TEXT,
  payer_name TEXT,                                  -- cleared at purge_after unless the payment is allocated
  payer_suffix TEXT,
  receiver_suffix TEXT,
  recipient_name TEXT,                              -- cleared at purge_after unless the payment is allocated
  transaction_time_text TEXT,                       -- payment date/time as printed on the receipt
  transaction_at TEXT,                              -- ISO instant when the printed time reads unambiguously
  status_word TEXT,
  fee_minor INTEGER,
  vat_minor INTEGER,
  total_minor INTEGER,
  extraction_source TEXT,                           -- e.g. html:deterministic, pdf:managed, image:local_ocr_fallback
  provenance TEXT,
  enrichment_status TEXT NOT NULL DEFAULT 'pending' CHECK (enrichment_status IN ('pending', 'processing', 'enriched', 'partial', 'failed', 'duplicate')),
  verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'corroborated', 'incomplete', 'conflict', 'ineligible', 'rejected')),
  review_reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  lease_token TEXT,
  lease_expires_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  purge_after TEXT NOT NULL
);
-- One merchant transaction per provider reference: a second receipt with the same reference is a duplicate for review.
CREATE UNIQUE INDEX merchant_transactions_reference ON merchant_transactions (provider, reference_norm) WHERE reference_norm IS NOT NULL;
CREATE INDEX merchant_transactions_work ON merchant_transactions (enrichment_status, next_attempt_at);

-- MC-INTEGRATION-005B. Additive only: no table is rebuilt and no existing row is changed.

-- ---- Customer language (WO-065/066) ----
-- NULL = not chosen yet: the bilingual welcome asks on the next /start. Changing it touches nothing else.
ALTER TABLE participants ADD COLUMN language TEXT CHECK (language IN ('en', 'am'));

-- ---- Button-driven claim conversation with native receipts (WO-069/071/076) ----
-- Replaces bot_conversations (0003), whose step CHECK cannot be widened without a rebuild; that table is left in
-- place, unused. One short-lived row per user; holds no raw message text and no receipt bytes. `nonce` binds
-- inline buttons to the current step: a press from an older step is refused.
CREATE TABLE bot_flows (
  telegram_user_id TEXT PRIMARY KEY,
  step TEXT NOT NULL CHECK (step IN ('claim_provider', 'claim_receipt', 'claim_processing', 'claim_confirm', 'claim_reference', 'claim_payer', 'claim_edit_reference', 'claim_edit_amount')),
  nonce TEXT NOT NULL,
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  provider TEXT CHECK (provider IN ('cbe', 'telebirr')),
  reference TEXT,            -- normalized; typed or read from the receipt, shown to the customer before submission
  amount_minor INTEGER CHECK (amount_minor IS NULL OR amount_minor > 0), -- principal read from the receipt (never the claim amount)
  payer_hint TEXT CHECK (payer_hint IS NULL OR payer_hint GLOB '[0-9][0-9][0-9][0-9]'),
  job_id TEXT,
  origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'receipt')),
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---- Receipt-processing jobs (WO-071/072) ----
-- The processor pulls jobs; the file is fetched from Telegram by the Worker only while a job is leased, streamed
-- to the processor and never stored. `result` holds only permitted fields (provider, reference, principal amount,
-- account suffixes, status word, printed date): no names, balances or raw text. Rows older than 7 days are deleted.
CREATE TABLE receipt_jobs (
  id TEXT PRIMARY KEY,
  telegram_user_id TEXT NOT NULL,
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  provider TEXT NOT NULL CHECK (provider IN ('cbe', 'telebirr')),
  file_id TEXT NOT NULL,
  file_unique_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('photo', 'image', 'pdf')),
  file_size INTEGER,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_expires_at TEXT,
  result TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (enrollment_id, file_unique_id)
);
CREATE INDEX receipt_jobs_status ON receipt_jobs (status, created_at);
CREATE INDEX receipt_jobs_user ON receipt_jobs (telegram_user_id, created_at);

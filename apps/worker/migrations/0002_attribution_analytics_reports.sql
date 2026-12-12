-- MC-INTEGRATION-004. Additive only: no table is dropped or rebuilt and no existing value is changed,
-- except that participants who existed before this migration are labelled 'legacy' (no marketing source is
-- inferred for them; WO-040).

-- ---- First-touch marketing attribution (WO-040/041/042) ----
-- acquisition_source NULL = not classified yet (bot started, question not answered).
ALTER TABLE participants ADD COLUMN acquisition_source TEXT
  CHECK (acquisition_source IN ('influencer1', 'influencer2', 'client_ads', 'organic', 'other', 'legacy'));
ALTER TABLE participants ADD COLUMN attribution_method TEXT
  CHECK (attribution_method IN ('affiliate_link', 'self_reported', 'admin_correction', 'legacy'));
ALTER TABLE participants ADD COLUMN attribution_affiliate_id TEXT REFERENCES affiliates(id); -- validated link only
ALTER TABLE participants ADD COLUMN source_selected_at TEXT;
ALTER TABLE participants ADD COLUMN registration_started_at TEXT;

UPDATE participants SET acquisition_source = 'legacy', attribution_method = 'legacy' WHERE acquisition_source IS NULL;

-- First touch is final. Only an audited admin correction (method 'admin_correction') may change it.
CREATE TRIGGER participants_first_touch BEFORE UPDATE OF acquisition_source, attribution_method, attribution_affiliate_id ON participants
WHEN OLD.acquisition_source IS NOT NULL AND NEW.attribution_method IS NOT 'admin_correction'
BEGIN SELECT RAISE(ABORT, 'first-touch attribution is final; use an audited correction'); END;

CREATE TABLE attribution_corrections (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  old_source TEXT,
  old_method TEXT,
  new_source TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) >= 8),
  price_effect TEXT NOT NULL CHECK (price_effect IN ('none', 'no_enrollment_yet', 'price_kept_differs')),
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER corrections_no_update BEFORE UPDATE ON attribution_corrections BEGIN SELECT RAISE(ABORT, 'corrections are append-only'); END;
CREATE TRIGGER corrections_no_delete BEFORE DELETE ON attribution_corrections BEGIN SELECT RAISE(ABORT, 'corrections are append-only'); END;

-- Which attribution category set the price. NULL for enrollments created before this migration.
ALTER TABLE enrollments ADD COLUMN pricing_basis TEXT;
CREATE TRIGGER enrollments_pricing_basis_immutable BEFORE UPDATE OF pricing_basis ON enrollments
BEGIN SELECT RAISE(ABORT, 'enrollment pricing basis is immutable'); END;

-- One open questionnaire per Telegram user. The nonce is single-use: answering deletes the row.
CREATE TABLE bot_prompts (
  telegram_user_id TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- ---- Lifecycle timestamps the analytics need (WO-043) ----
ALTER TABLE entitlements ADD COLUMN revoked_at TEXT;

-- ---- CBE credits without an FT reference (WO-031) ----
-- reference_norm 'RCPTX…' is a placeholder derived from the receipt-link hash. It can be replaced once, by an
-- admin linking the credit to a claim; a real provider reference can never be rewritten.
ALTER TABLE incoming_credits ADD COLUMN time_source TEXT CHECK (time_source IN ('message', 'received'));
CREATE TRIGGER credits_reference_immutable BEFORE UPDATE OF reference_norm ON incoming_credits
WHEN OLD.reference_norm NOT LIKE 'RCPTX%' OR OLD.status <> 'available'
BEGIN SELECT RAISE(ABORT, 'credit reference is immutable'); END;

-- ---- Client dashboard authentication (WO-050) ----
CREATE TABLE dashboard_logins (
  code_hash TEXT PRIMARY KEY, -- SHA-256 of a single-use 128-bit code
  telegram_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE dashboard_sessions (
  token_hash TEXT PRIMARY KEY, -- SHA-256 of the HttpOnly cookie value
  telegram_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- ---- Daily Influencer 1 email report (WO-047/048/049) ----
-- One immutable snapshot per campaign, influencer and Addis Ababa calendar day. Only Influencer 1 can ever
-- have a row: Influencer 2 receives no automated report.
CREATE TABLE influencer_reports (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  influencer TEXT NOT NULL CHECK (influencer = 'influencer1'),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  snapshot TEXT NOT NULL, -- JSON aggregate counts only
  generated_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'simulated', 'failed', 'ambiguous', 'skipped')),
  transport TEXT, -- transport of the last attempt: mock | live
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT, -- redacted, no addresses
  delivered_at TEXT,
  resend_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (campaign_id, influencer, period_start)
);
CREATE INDEX influencer_reports_due ON influencer_reports (status, next_attempt_at);
CREATE TRIGGER influencer_reports_snapshot_immutable BEFORE UPDATE OF snapshot, period_start, period_end, influencer, campaign_id ON influencer_reports
BEGIN SELECT RAISE(ABORT, 'report snapshots are immutable'); END;

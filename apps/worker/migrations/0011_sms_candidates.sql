-- MC-SMS-FASTTRACK-002. Additive only. NOTE: 0010_reference_price.sql lives on feature/mc-telegram-final-001; this file
-- is deliberately numbered after it and touches no table that migration changes.
-- A raw merchant SMS (authorized sender, payment-looking) whose template the phone did not recognise. It is EVIDENCE TO
-- REVIEW, never an incoming credit: only an admin action (/sms_accept) turns an extracted candidate into a credit, and
-- that credit still needs the normal receiving-account / price / reference checks and review before any payment is verified.
CREATE TABLE sms_candidates (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  event_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  body TEXT,                    -- complete eligible text; NULL after reject. Deleted at purge_after unless the credit is allocated
  occurred_at TEXT NOT NULL,    -- SMS receipt time on the phone
  received_at TEXT NOT NULL,
  provider TEXT CHECK (provider IS NULL OR provider IN ('cbe', 'telebirr')),
  reference_norm TEXT,
  amount_minor INTEGER,
  currency TEXT,
  account_ref TEXT,
  direction TEXT,
  status_word TEXT,
  parse_status TEXT NOT NULL CHECK (parse_status IN ('extracted', 'review')),
  review_reason TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'accepted', 'rejected')),
  credit_id TEXT REFERENCES incoming_credits(id),
  purge_after TEXT NOT NULL,
  UNIQUE (device_id, event_id)
);
CREATE INDEX sms_candidates_pending ON sms_candidates (verification_status, received_at);

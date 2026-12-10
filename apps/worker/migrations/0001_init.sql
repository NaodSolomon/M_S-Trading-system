-- MC-OVERNIGHT-001 initial schema. Money: integer minor units (ETB cents). Time: ISO-8601 UTC text.
-- Telegram IDs: TEXT (lossless, exceeds 2^53 safety in some clients). No raw SMS or receipt images stored.

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'ETB' CHECK (currency = 'ETB'),
  direct_price_minor INTEGER NOT NULL CHECK (direct_price_minor > 0),
  referral_price_minor INTEGER NOT NULL CHECK (referral_price_minor > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  opens_at TEXT NOT NULL,
  closes_at TEXT NOT NULL
);

CREATE TABLE affiliates (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  report_chat_id TEXT, -- authorized recipient; NULL = reports are generated but never sent
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (campaign_id, code)
);

CREATE TABLE participants (
  id TEXT PRIMARY KEY,
  telegram_user_id TEXT NOT NULL UNIQUE CHECK (telegram_user_id GLOB '[1-9]*' AND telegram_user_id NOT GLOB '*[^0-9]*'),
  display_name TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE enrollments (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  participant_id TEXT NOT NULL REFERENCES participants(id),
  affiliate_id TEXT REFERENCES affiliates(id), -- first-touch, frozen at creation
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'ETB'),
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'paid', 'cancelled', 'refunded')),
  web_key_hash TEXT NOT NULL UNIQUE, -- SHA-256 of the browser bearer key
  created_at TEXT NOT NULL,
  refunded_at TEXT,
  UNIQUE (campaign_id, participant_id)
);
CREATE INDEX enrollments_affiliate_created ON enrollments (affiliate_id, created_at);

-- Price, currency, attribution and identity are immutable once the order exists.
CREATE TRIGGER enrollments_immutable BEFORE UPDATE OF price_minor, currency, affiliate_id, participant_id, campaign_id ON enrollments
BEGIN SELECT RAISE(ABORT, 'enrollment price/attribution/identity is immutable'); END;

CREATE TRIGGER enrollments_transition BEFORE UPDATE OF status ON enrollments
WHEN NOT (
  (OLD.status = 'pending_payment' AND NEW.status IN ('paid', 'cancelled')) OR
  (OLD.status = 'paid' AND NEW.status = 'refunded')
)
BEGIN SELECT RAISE(ABORT, 'invalid enrollment transition'); END;

CREATE TABLE payment_claims (
  id TEXT PRIMARY KEY,
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  provider TEXT NOT NULL CHECK (provider IN ('cbe', 'telebirr')),
  reference_norm TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  payer_hint TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'review', 'approved', 'rejected')),
  review_reason TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT
);
-- At most one open claim per enrollment; rejected claims allow a corrected resubmission.
CREATE UNIQUE INDEX claims_one_open ON payment_claims (enrollment_id) WHERE status IN ('pending', 'review');
CREATE INDEX claims_reference ON payment_claims (provider, reference_norm);

CREATE TRIGGER claims_transition BEFORE UPDATE OF status ON payment_claims
WHEN NOT (
  (OLD.status = 'pending' AND NEW.status IN ('review', 'approved', 'rejected')) OR
  (OLD.status = 'review' AND NEW.status IN ('approved', 'rejected')) OR
  (OLD.status = NEW.status)
)
BEGIN SELECT RAISE(ABORT, 'invalid claim transition'); END;

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  public_key_spki TEXT NOT NULL UNIQUE, -- ECDSA P-256 public key (base64 SPKI); private key never leaves Android Keystore
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT,
  last_credit_at TEXT,
  last_status TEXT -- JSON heartbeat: permission, queue depth, app version
);

CREATE TABLE pairing_codes (
  code_hash TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  device_id TEXT
);

CREATE TABLE device_nonces (
  device_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (device_id, nonce)
);

CREATE TABLE incoming_credits (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('device', 'manual_statement')),
  device_id TEXT REFERENCES devices(id),
  event_id TEXT, -- stable device event ID
  provider TEXT NOT NULL CHECK (provider IN ('cbe', 'telebirr')),
  reference_norm TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  account_ref TEXT, -- receiving account suffix as shown in SMS
  payer_hint TEXT,
  template_id TEXT,
  synthetic INTEGER NOT NULL DEFAULT 0,
  occurred_at TEXT NOT NULL, -- when the SMS/credit happened (may be old if device was offline)
  received_at TEXT NOT NULL, -- when the server accepted it
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'allocated', 'reversed')),
  recorded_by TEXT, -- admin for manual_statement credits
  UNIQUE (device_id, event_id),
  UNIQUE (provider, reference_norm) -- verified namespace: one credit per provider reference
);

CREATE TRIGGER credits_transition BEFORE UPDATE OF status ON incoming_credits
WHEN NOT (
  (OLD.status = 'available' AND NEW.status IN ('allocated', 'reversed')) OR
  (OLD.status = 'allocated' AND NEW.status = 'reversed')
)
BEGIN SELECT RAISE(ABORT, 'invalid credit transition'); END;

-- The single source of truth for "this credit paid for this enrollment". Every column is unique.
CREATE TABLE allocations (
  id TEXT PRIMARY KEY,
  credit_id TEXT NOT NULL UNIQUE REFERENCES incoming_credits(id),
  claim_id TEXT NOT NULL UNIQUE REFERENCES payment_claims(id),
  enrollment_id TEXT NOT NULL UNIQUE REFERENCES enrollments(id),
  method TEXT NOT NULL CHECK (method IN ('auto', 'manual')),
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX allocations_created ON allocations (created_at);

-- Defence in depth: an allocation is only valid against an available credit and an open claim
-- whose provider/reference/amount match exactly.
CREATE TRIGGER allocations_guard BEFORE INSERT ON allocations
WHEN NOT EXISTS (
  SELECT 1 FROM incoming_credits c
  JOIN payment_claims p ON p.id = NEW.claim_id
  JOIN enrollments e ON e.id = p.enrollment_id
  WHERE c.id = NEW.credit_id AND c.status = 'available'
    AND p.status IN ('pending', 'review') AND e.id = NEW.enrollment_id AND e.status = 'pending_payment'
    AND c.provider = p.provider AND c.reference_norm = p.reference_norm
    AND c.amount_minor = e.price_minor AND p.amount_minor = e.price_minor AND c.currency = e.currency
)
BEGIN SELECT RAISE(ABORT, 'allocation preconditions failed'); END;

CREATE TABLE entitlements (
  id TEXT PRIMARY KEY,
  enrollment_id TEXT NOT NULL UNIQUE REFERENCES enrollments(id),
  participant_id TEXT NOT NULL REFERENCES participants(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL
);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  entitlement_id TEXT NOT NULL REFERENCES entitlements(id),
  telegram_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  invite_link TEXT UNIQUE, -- NULL until Telegram returns it
  status TEXT NOT NULL DEFAULT 'creating' CHECK (status IN ('creating', 'active', 'consumed', 'revoked')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX invites_one_open ON invites (entitlement_id) WHERE status IN ('creating', 'active');

CREATE TABLE joins (
  id TEXT PRIMARY KEY,
  entitlement_id TEXT NOT NULL UNIQUE REFERENCES entitlements(id),
  invite_id TEXT NOT NULL REFERENCES invites(id),
  telegram_user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  joined_at TEXT NOT NULL
);
CREATE INDEX joins_joined ON joins (joined_at);

CREATE TABLE auth_replays (
  hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE telegram_updates (
  update_id INTEGER PRIMARY KEY,
  received_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE, -- e.g. report:<campaign>:<affiliate>:<windowStart>
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'ambiguous', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX outbox_due ON outbox (status, next_attempt_at);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  subject TEXT,
  detail TEXT
);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;

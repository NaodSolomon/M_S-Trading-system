-- MC-FINAL-PAYMENT-010 (WO-13). Additive only. An auditable statement that one authorized merchant device receives the
-- payments of one merchant receiving account for one provider. A Telebirr SMS prints no receiving account, so without
-- this a device credit has an UNKNOWN recipient and only /approve_statement may allocate it.
-- Proof is the owner's own check: an SMS candidate from this device and provider whose transaction the owner found on
-- the merchant account statement or app (evidence_ref describes where). A device label, SIM, sender id or the
-- configured suffix alone is never proof. Only an ACTIVE association, on an active device, for an account listed in
-- RECEIVING_ACCOUNTS, is used. Rows are never deleted; revocation is final (request a new association instead).
CREATE TABLE merchant_account_associations (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id),
  provider TEXT NOT NULL CHECK (provider IN ('cbe', 'telebirr')),
  account_suffix TEXT NOT NULL CHECK (length(account_suffix) = 4 AND account_suffix NOT GLOB '*[^0-9]*'),
  status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'verified', 'active', 'revoked')),
  requested_by TEXT NOT NULL,
  evidence_ref TEXT,
  evidence_candidate_id TEXT, -- sms_candidates.id, checked when verified. Not a foreign key: the SMS expires (retention purge), the record does not
  verified_by TEXT,
  verified_at TEXT,
  activated_by TEXT,
  activated_at TEXT,
  revoked_by TEXT,
  revoked_at TEXT,
  revoke_reason TEXT,
  created_at TEXT NOT NULL
);
-- At most one live association per device and provider.
CREATE UNIQUE INDEX merchant_account_associations_live ON merchant_account_associations (device_id, provider) WHERE status <> 'revoked';

CREATE TRIGGER merchant_account_associations_insert BEFORE INSERT ON merchant_account_associations
WHEN NEW.status <> 'unverified' OR NEW.verified_by IS NOT NULL OR NEW.activated_by IS NOT NULL OR NEW.revoked_by IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'association must start unverified'); END;

CREATE TRIGGER merchant_account_associations_identity BEFORE UPDATE OF id, device_id, provider, account_suffix, requested_by, created_at ON merchant_account_associations
BEGIN SELECT RAISE(ABORT, 'association identity is immutable'); END;

CREATE TRIGGER merchant_account_associations_transition BEFORE UPDATE OF status ON merchant_account_associations
WHEN NOT (
  (OLD.status = 'unverified' AND NEW.status = 'verified'
    AND length(trim(coalesce(NEW.evidence_ref, ''))) >= 8 AND NEW.verified_by IS NOT NULL AND NEW.verified_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM sms_candidates s WHERE s.id = NEW.evidence_candidate_id AND s.device_id = NEW.device_id AND s.provider = NEW.provider))
  OR (OLD.status = 'verified' AND NEW.status = 'active' AND NEW.activated_by IS NOT NULL AND NEW.activated_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM devices d WHERE d.id = NEW.device_id AND d.status = 'active'))
  OR (OLD.status IN ('unverified', 'verified', 'active') AND NEW.status = 'revoked'
    AND NEW.revoked_by IS NOT NULL AND NEW.revoked_at IS NOT NULL AND length(trim(coalesce(NEW.revoke_reason, ''))) >= 4)
)
BEGIN SELECT RAISE(ABORT, 'invalid association transition'); END;

-- Evidence and approvals are written once, by the transition that needs them.
CREATE TRIGGER merchant_account_associations_evidence BEFORE UPDATE OF evidence_ref, evidence_candidate_id, verified_by, verified_at, activated_by, activated_at ON merchant_account_associations
WHEN NOT (
  (OLD.status = 'unverified' AND NEW.status = 'verified' AND OLD.verified_by IS NULL)
  OR (OLD.status = 'verified' AND NEW.status = 'active' AND OLD.activated_by IS NULL
    AND NEW.evidence_ref IS OLD.evidence_ref AND NEW.evidence_candidate_id IS OLD.evidence_candidate_id AND NEW.verified_by IS OLD.verified_by AND NEW.verified_at IS OLD.verified_at)
  OR (NEW.evidence_ref IS OLD.evidence_ref AND NEW.evidence_candidate_id IS OLD.evidence_candidate_id AND NEW.verified_by IS OLD.verified_by
    AND NEW.verified_at IS OLD.verified_at AND NEW.activated_by IS OLD.activated_by AND NEW.activated_at IS OLD.activated_at)
)
BEGIN SELECT RAISE(ABORT, 'association evidence is write-once'); END;

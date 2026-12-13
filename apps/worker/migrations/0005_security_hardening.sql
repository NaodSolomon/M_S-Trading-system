-- MC-OVERNIGHT-002 security hardening (WO-093). Additive only: no table is rebuilt and no existing row is changed.

-- SEC-06a: a receipt result must come from the holder of the current lease. NULL for jobs leased before this
-- migration (they finish or time out under the old rules within minutes).
ALTER TABLE receipt_jobs ADD COLUMN lease_token TEXT;

-- SEC-06c: the per-customer daily receipt limit counts the append-only 'receipt_queued' audit rows (re-sending a
-- cancelled file no longer resets it). This index keeps that count cheap.
CREATE INDEX IF NOT EXISTS audit_actor_action_at ON audit_log (actor, action, at);

-- SEC-03/SEC-04: failed dashboard sign-ins and device pairings are limited per client instead of globally, so
-- one client cannot lock everyone out. `client` is a truncated SHA-256 of the connecting IP, never the IP itself.
-- Rows older than one day are deleted by the scheduled job.
CREATE TABLE rate_events (
  bucket TEXT NOT NULL,
  client TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX rate_events_lookup ON rate_events (bucket, client, at);

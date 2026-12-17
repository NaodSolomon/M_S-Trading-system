-- MC-TELEBIRR-RECEIVER-001. Additive only; depends on 0001 (devices) and nothing newer.
-- Server-side receipt counters per merchant phone: what the Worker acknowledged for each uploaded event
-- (ack_accepted, ack_duplicate, rejected_<reason code>). Independent of the phone's own heartbeat report, so
-- "the phone sent it and the server acknowledged it" can be told apart from "it never arrived" even when the
-- phone has not reported for a while. Counts, reason codes and times only: no SMS text, sender, amount or reference.
CREATE TABLE IF NOT EXISTS device_stage_counters (
  device_id TEXT NOT NULL REFERENCES devices(id),
  stage TEXT NOT NULL CHECK (length(stage) BETWEEN 1 AND 60 AND stage NOT GLOB '*[^a-z_]*'),
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  last_at TEXT NOT NULL,
  PRIMARY KEY (device_id, stage)
);

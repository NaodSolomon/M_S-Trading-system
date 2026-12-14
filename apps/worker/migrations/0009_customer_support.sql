-- MC-INTEGRATION-007C (WO-220). Additive only: new tables; no payment, registration or enrollment row is touched.
-- Customer support tickets: a customer writes from the bot, staff answer from the dashboard, the bot delivers the
-- answer through the outbox (kind 'support_reply', dedupe key 'support:<message id>'). Delivery status is the outbox
-- row's status (pending | sent | failed | ambiguous), never a second copy that could disagree.
-- Retention: kept until the owner approves a retention period (Decision register); resolved_at is indexed so a
-- scheduled purge can be added without a table scan.

CREATE TABLE support_tickets (
  id TEXT PRIMARY KEY,
  telegram_user_id TEXT NOT NULL, -- the only address replies may go to (from the customer's own private chat)
  participant_id TEXT REFERENCES participants(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting_customer', 'resolved')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  assigned_to TEXT, -- staff Telegram id
  language TEXT CHECK (language IN ('en', 'am')),
  stage TEXT, -- where the customer was when they wrote: registration | payment | enrolled | none (context only)
  unread_staff INTEGER NOT NULL DEFAULT 0 CHECK (unread_staff >= 0), -- customer messages not yet opened by staff
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_customer_at TEXT,
  last_staff_at TEXT,
  resolved_at TEXT
);
CREATE INDEX support_tickets_inbox ON support_tickets (status, updated_at);
CREATE INDEX support_tickets_customer ON support_tickets (telegram_user_id, status);
CREATE INDEX support_tickets_resolved ON support_tickets (resolved_at);
-- At most one unresolved ticket per customer: a new message joins it instead of opening another.
CREATE UNIQUE INDEX support_one_open_ticket ON support_tickets (telegram_user_id) WHERE status <> 'resolved';

CREATE TABLE support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id),
  author_kind TEXT NOT NULL CHECK (author_kind IN ('customer', 'staff', 'note')), -- note = internal, never delivered
  author_id TEXT NOT NULL, -- customer or staff Telegram id
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 3500),
  idempotency_key TEXT UNIQUE, -- staff replies and notes: a resubmitted form never creates a second message
  created_at TEXT NOT NULL
);
CREATE INDEX support_messages_ticket ON support_messages (ticket_id, created_at);
CREATE TRIGGER support_messages_immutable BEFORE UPDATE ON support_messages
BEGIN SELECT RAISE(ABORT, 'support messages are immutable'); END;

-- The customer pressed Contact Support (or Reply): their next text message is for support, not a transaction
-- reference. One row per customer; expires so a forgotten press never swallows a later reference.
CREATE TABLE support_compose (
  telegram_user_id TEXT PRIMARY KEY,
  ticket_id TEXT REFERENCES support_tickets(id),
  expires_at TEXT NOT NULL
);

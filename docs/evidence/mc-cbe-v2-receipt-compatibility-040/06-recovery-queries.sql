-- MC-040: READ-ONLY (SELECT only). Ids, states, times and fees; no name, phone, account, reference or link.

-- R1 The verification mode, what the processor reports, and why Manual is in effect
SELECT key, value FROM settings WHERE key IN ('manual_cbe', 'cbe_mode_requested', 'cbe_auto_hold', 'cbe_retry_given_up_before', 'receipt_processor_cbe', 'receipt_processor_seen_at') ORDER BY key;

-- R2 All official CBE receipts by state
SELECT enrichment_status, last_error, attempts, count(*) receipts, min(created_at) oldest, max(created_at) newest FROM merchant_transactions WHERE provider = 'cbe' GROUP BY enrichment_status, last_error, attempts ORDER BY enrichment_status, receipts DESC;

-- R3 The unresolved receipts, and what each needs
SELECT m.id, m.sms_candidate_id, m.sms_received_at, m.attempts, m.last_error, CASE WHEN s.body IS NULL THEN 'link deleted after 7 days: manual only' WHEN julianday(s.reserved_until) > julianday('now') THEN 'reserved by a reviewer: left to them' WHEN m.enrichment_status IN ('pending', 'processing') THEN 'waiting: read once Automatic is on' WHEN (m.last_error = 'unsupported' AND m.attempts < 3) OR (m.last_error = 'response_not_observed' AND m.attempts = 3) OR (m.last_error = 'timeout' AND m.attempts = 9) THEN 'given up: more tries once Automatic is on' ELSE 'manual only' END AS recovery FROM merchant_transactions m JOIN sms_candidates s ON s.id = m.sms_candidate_id WHERE m.provider = 'cbe' AND m.enrichment_status IN ('pending', 'processing', 'failed') AND s.verification_status = 'pending' AND s.credit_id IS NULL ORDER BY m.created_at DESC LIMIT 100;

-- R4 Customers who sent a CBE payment that is still not verified; the fee is their own frozen fee
SELECT e.id AS enrollment_id, e.price_minor / 100 AS fee_etb, count(*) AS tries, max(c.created_at) AS last_try, max(CASE WHEN c.review_reason = 'verification_timeout' THEN 1 ELSE 0 END) AS timed_out, max(CASE WHEN c.status IN ('pending', 'review') AND c.route = 'manual' THEN 1 ELSE 0 END) AS with_reviewer FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id WHERE c.provider = 'cbe' AND e.status = 'pending_payment' GROUP BY e.id, e.price_minor ORDER BY last_try DESC LIMIT 100;

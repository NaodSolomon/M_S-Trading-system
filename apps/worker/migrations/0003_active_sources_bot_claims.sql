-- MC-INTEGRATION-005A. Additive only: no table is rebuilt and no existing row is changed.

-- ---- Active acquisition sources (owner decision D21, WO-052) ----
-- Three active sources: influencer1 (validated affiliate link only), influencer2 and client_ads (questionnaire).
-- Rows that already hold a retired value ('organic', 'other', or influencer1 without link evidence) keep it and are
-- reported as legacy_* categories; no new or changed row may take one. 'legacy' is the 0002 pre-attribution marker.
CREATE TRIGGER participants_active_source_insert BEFORE INSERT ON participants
WHEN NEW.acquisition_source IS NOT NULL AND NOT (
  NEW.acquisition_source IN ('influencer2', 'client_ads', 'legacy')
  OR (NEW.acquisition_source = 'influencer1' AND NEW.attribution_method = 'affiliate_link' AND NEW.attribution_affiliate_id IS NOT NULL)
)
BEGIN SELECT RAISE(ABORT, 'acquisition source is not active'); END;

CREATE TRIGGER participants_active_source_update BEFORE UPDATE OF acquisition_source, attribution_method, attribution_affiliate_id ON participants
WHEN NEW.acquisition_source IS NOT NULL
  AND (NEW.acquisition_source IS NOT OLD.acquisition_source OR NEW.attribution_method IS NOT OLD.attribution_method OR NEW.attribution_affiliate_id IS NOT OLD.attribution_affiliate_id)
  AND NOT (
    NEW.acquisition_source IN ('influencer2', 'client_ads')
    OR (NEW.acquisition_source = 'influencer1' AND NEW.attribution_method = 'affiliate_link' AND NEW.attribution_affiliate_id IS NOT NULL)
  )
BEGIN SELECT RAISE(ABORT, 'acquisition source is not active'); END;

-- ---- Telegram-first payment claim conversation (WO-056/057) ----
-- One short-lived row per user while they type a payment reference in the bot. Holds no raw message text and
-- no receipt; deleted when the claim is created, cancelled or expired.
CREATE TABLE bot_conversations (
  telegram_user_id TEXT PRIMARY KEY,
  step TEXT NOT NULL CHECK (step IN ('claim_provider', 'claim_reference', 'claim_payer')),
  enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
  provider TEXT CHECK (provider IN ('cbe', 'telebirr')),
  reference TEXT, -- normalized reference, held only until the payer digits arrive
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

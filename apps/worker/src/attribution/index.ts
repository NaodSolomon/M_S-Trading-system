// First-touch marketing attribution and the acquisition questionnaire (WO-040/041/042).
// The first recorded source is final (DB trigger). Only an admin correction, with a reason and an append-only
// correction row, can change it, and a correction never changes an existing enrollment's price.
import { categoryOf, priceForCategory, SELF_REPORT_SOURCES, type CampaignPrices, type Category, type SelfReportSource } from '@mc/domain';
import { auditStmt, clock, config, getCampaign, getSetting, nowIso, randomId, type Env } from '../core.ts';

export interface ParticipantRow {
  id: string;
  telegram_user_id: string;
  acquisition_source: string | null;
  attribution_method: string | null;
  attribution_affiliate_id: string | null;
  language: string | null;
}

const PROMPT_TTL_MS = 2 * 3600_000;
// Exactly two answers (owner decision D21). Influencer 1 is never a choice: only a validated link attributes to them.
const CHOICE_CODES: Record<string, SelfReportSource> = { i2: 'influencer2', ad: 'client_ads' };
const CODE_OF = Object.fromEntries(Object.entries(CHOICE_CODES).map(([k, v]) => [v, k])) as Record<SelfReportSource, string>;
export const CALLBACK_RE = /^src:([a-z0-9]{12}):(i2|ad)$/;
export const QUESTION = 'How did you hear about our Trading Masterclass?'; // website copy; the bot uses messages.ts

// MC-LIVE-TESTING-018B. DEMONSTRATION RESET (DEMO_RESET_ON_START=true, never in production) of a customer who already has an enrollment.
//   'reselect' = unpaid: the questionnaire and links work again and Complete Registration re-prices the enrollment (reselectEnrollment).
//   'replay'   = paid (or any other final state): the conversation is replayed; the choice is kept in settings and NEVER written to the
//                participant or the enrollment, so genuine attribution, commission, entitlement and access cannot change.
export const replayKey = (tgId: string) => `demo_replay:${tgId}`;
export const replayChoiceKey = (tgId: string) => `demo_choice:${tgId}`;
export type ReplayMode = 'reselect' | 'replay';
export async function replayModeOf(env: Env, tgId: string): Promise<ReplayMode | null> {
  const cfg = config(env);
  // 034A: the owner's Testing tools reset uses the same reselect/replay states; both settings are off (and refused) in production.
  if (!cfg.demoReset && !cfg.testReset) return null; // setting off, missing, malformed or production: ordinary behaviour, whatever is left in settings
  const v = await getSetting(env.DB, replayKey(tgId));
  // 039D: an unpaid enrollment agreed at a lower (influencer) price keeps it; the reset would register it again at the single price.
  if (v === 'reselect' && !cfg.influencerProgram && (await agreedLowerPrice(env.DB, tgId))) return null;
  return v === 'reselect' || v === 'replay' ? v : null;
}

const agreedLowerPrice = (db: D1Database, tgId: string) =>
  db.prepare('SELECT 1 FROM enrollments e JOIN participants p ON p.id = e.participant_id JOIN campaigns c ON c.id = e.campaign_id WHERE p.telegram_user_id = ? AND e.price_minor < c.direct_price_minor').bind(tgId).first();

export function participantByTelegram(db: D1Database, tgId: string) {
  return db.prepare('SELECT id, telegram_user_id, acquisition_source, attribution_method, attribution_affiliate_id, language FROM participants WHERE telegram_user_id = ?').bind(tgId).first<ParticipantRow>();
}

/** A unique bot user: one participant row per Telegram account, created on first contact (idempotent). */
export async function ensureParticipant(db: D1Database, tgId: string): Promise<ParticipantRow> {
  await db.prepare('INSERT OR IGNORE INTO participants (id, telegram_user_id, created_at) VALUES (?, ?, ?)').bind(randomId('p_'), tgId, nowIso()).run();
  return (await participantByTelegram(db, tgId))!;
}

/** Records a source only if none exists yet. Returns true if this call set it. */
export async function recordFirstTouch(db: D1Database, participantId: string, source: SelfReportSource | 'influencer1', method: 'affiliate_link' | 'self_reported' | null, affiliateId: string | null = null) {
  const r = await db.batch([
    db
      .prepare(`UPDATE participants SET acquisition_source = ?, attribution_method = ?, attribution_affiliate_id = ?, source_selected_at = ? WHERE id = ? AND acquisition_source IS NULL`)
      .bind(source, method, affiliateId, nowIso(), participantId),
    db.prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, 'system', 'attribution_recorded', ?, ? WHERE changes() = 1`).bind(nowIso(), participantId, JSON.stringify({ source, method })),
  ]);
  return r[0]!.meta.changes === 1;
}

export const categoryOfRow = (p: Pick<ParticipantRow, 'acquisition_source' | 'attribution_method'> | null): Category => categoryOf(p?.acquisition_source, p?.attribution_method);

/** What a new registration is priced and attributed as. 039D: with the influencer programme off, M_S Trading for everyone; the participant's own record stays. */
export const registrationCategory = (env: Env, p: Pick<ParticipantRow, 'acquisition_source' | 'attribution_method'>): Category => (config(env).influencerProgram ? categoryOfRow(p) : 'client_ads');

export function priceOf(env: Env, camp: CampaignPrices, category: Category) {
  return priceForCategory(camp, category, config(env).discountCategories);
}

export function choiceLabels(env: Env): { value: SelfReportSource; label: string }[] {
  const n = config(env).influencerNames;
  return [
    { value: 'influencer2', label: n.influencer2 },
    { value: 'client_ads', label: 'M_S Trading' },
  ];
}

/** Opens (or replaces) the user's questionnaire; any older button set stops working. */
export async function openPrompt(env: Env, tgId: string, campaignId: string) {
  const nonce = randomId('', 12);
  await env.DB.prepare(
    `INSERT INTO bot_prompts (telegram_user_id, nonce, campaign_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (telegram_user_id) DO UPDATE SET nonce = excluded.nonce, campaign_id = excluded.campaign_id, expires_at = excluded.expires_at, created_at = excluded.created_at`,
  )
    .bind(tgId, nonce, campaignId, new Date(clock.now() + PROMPT_TTL_MS).toISOString(), nowIso())
    .run();
  return { inline_keyboard: choiceLabels(env).map((c) => [{ text: c.label, callback_data: `src:${nonce}:${CODE_OF[c.value]}` }]) };
}

export async function hasOpenPrompt(db: D1Database, tgId: string) {
  return !!(await db.prepare('SELECT 1 FROM bot_prompts WHERE telegram_user_id = ? AND expires_at > ?').bind(tgId, nowIso()).first());
}

export type AnswerResult = { ok: true; source: SelfReportSource } | { ok: false; reason: 'invalid' | 'expired_or_used' | 'already_recorded' | 'enrolled' | 'no_campaign' };

/**
 * Applies one questionnaire answer. The caller has already checked: private chat, sender is the chat owner,
 * not a bot. Here: payload shape, nonce bound to this Telegram user and campaign, not expired, single use,
 * no attribution yet and no enrollment yet. All in one batch, so a replayed or raced press changes nothing.
 */
export async function answerPrompt(env: Env, tgId: string, data: string): Promise<AnswerResult> {
  const m = CALLBACK_RE.exec(data);
  if (!m) return { ok: false, reason: 'invalid' };
  const source = CHOICE_CODES[m[2]!]!;
  const db = env.DB;
  const camp = await getCampaign(db);
  if (!camp) return { ok: false, reason: 'no_campaign' };
  const now = nowIso();
  const mode = await replayModeOf(env, tgId);
  if (mode === 'replay') {
    // Paid customer replaying the demonstration: the answer is a display choice only; no participant or enrollment row is written.
    const k = await db.batch([
      db
        .prepare(`INSERT INTO settings (key, value) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM bot_prompts WHERE telegram_user_id = ? AND nonce = ? AND campaign_id = ? AND expires_at > ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
        .bind(replayChoiceKey(tgId), source, tgId, m[1]!, camp.id, now),
      db.prepare('DELETE FROM bot_prompts WHERE telegram_user_id = ? AND nonce = ?').bind(tgId, m[1]!),
    ]);
    return k[0]!.meta.changes === 1 ? { ok: true, source } : { ok: false, reason: 'expired_or_used' };
  }
  const r = await db.batch([
    db
      .prepare(
        `UPDATE participants SET acquisition_source = ?, attribution_method = 'self_reported', source_selected_at = ?
         WHERE telegram_user_id = ? AND acquisition_source IS NULL
           AND EXISTS (SELECT 1 FROM bot_prompts WHERE telegram_user_id = ? AND nonce = ? AND campaign_id = ? AND expires_at > ?)
           AND (? = 1 OR NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.participant_id = participants.id))`,
      )
      .bind(source, now, tgId, tgId, m[1]!, camp.id, now, mode === 'reselect' ? 1 : 0),
    db.prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, ?, 'attribution_recorded', ?, ? WHERE changes() = 1`).bind(now, `tg:${tgId}`, tgId, JSON.stringify({ source, method: 'self_reported' })),
    // Single use: a matching nonce is consumed whatever the outcome.
    db.prepare('DELETE FROM bot_prompts WHERE telegram_user_id = ? AND nonce = ?').bind(tgId, m[1]!),
  ]);
  if (r[0]!.meta.changes === 1) return { ok: true, source };
  const p = await participantByTelegram(db, tgId);
  if (p?.acquisition_source) return { ok: false, reason: 'already_recorded' };
  if (p && mode !== 'reselect' && (await db.prepare('SELECT 1 FROM enrollments WHERE participant_id = ?').bind(p.id).first())) return { ok: false, reason: 'enrolled' };
  return { ok: false, reason: 'expired_or_used' };
}

/**
 * Admin correction of a participant's source (e.g. a customer picked the wrong answer). Never changes a price:
 * if an enrollment exists and the corrected category would price differently, the price is kept and the
 * difference is recorded for a human decision (refund/top-up is outside the system).
 */
export async function correctAttribution(env: Env, actor: string, key: string, newSource: string, reason: string): Promise<string> {
  // influencer1 is not a correction target: link evidence cannot be created by hand (WO-052).
  if (!(SELF_REPORT_SOURCES as readonly string[]).includes(newSource)) return `Source must be one of: ${SELF_REPORT_SOURCES.join(', ')}. Influencer 1 attribution needs their affiliate link and cannot be set by a correction.`;
  if (reason.length < 8) return 'A reason (8+ characters) is required.';
  const db = env.DB;
  const p = await db.prepare('SELECT id, telegram_user_id, acquisition_source, attribution_method, attribution_affiliate_id, language FROM participants WHERE telegram_user_id = ? OR id = ?').bind(key, key).first<ParticipantRow>();
  if (!p) return 'No participant found.';
  if (p.acquisition_source === newSource) return 'That is already the recorded source; nothing changed.';
  const camp = await getCampaign(db);
  const e = await db.prepare('SELECT id, price_minor FROM enrollments WHERE participant_id = ?').bind(p.id).first<{ id: string; price_minor: number }>();
  const newPrice = camp ? priceOf(env, camp, categoryOf(newSource, 'admin_correction')) : null;
  const effect = !e ? 'no_enrollment_yet' : newPrice === e.price_minor ? 'none' : 'price_kept_differs';
  await db.batch([
    db
      .prepare(`INSERT INTO attribution_corrections (id, participant_id, old_source, old_method, new_source, reason, price_effect, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(randomId('ac_'), p.id, p.acquisition_source, p.attribution_method, newSource, reason, effect, actor, nowIso()),
    db
      .prepare(`UPDATE participants SET acquisition_source = ?, attribution_method = 'admin_correction', attribution_affiliate_id = NULL, source_selected_at = COALESCE(source_selected_at, ?) WHERE id = ?`)
      .bind(newSource, nowIso(), p.id),
    auditStmt(db, actor, 'attribution_corrected', p.id, { from: p.acquisition_source, method: p.attribution_method, to: newSource, reason, priceEffect: effect }),
  ]);
  const note =
    effect === 'price_kept_differs'
      ? ` The enrollment price stays ${e!.price_minor / 100} ETB; the corrected source would price it at ${newPrice! / 100} ETB. Settle any difference outside the system.`
      : effect === 'no_enrollment_yet'
        ? ' No enrollment yet: the corrected source sets the price when they register.'
        : '';
  return `Source for ${p.id} corrected: ${p.acquisition_source ?? 'none'} → ${newSource}.${note}`;
}

/** The customer's saved language, read when a message is prepared (so a later change applies to queued messages). */
export async function customerLanguage(db: D1Database, tgId: string): Promise<'en' | 'am'> {
  const row = await db.prepare('SELECT language FROM participants WHERE telegram_user_id = ?').bind(tgId).first<{ language: string | null }>();
  return row?.language === 'am' ? 'am' : 'en';
}

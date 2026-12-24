// MC-PAYMENT-PERFORMANCE-FINALIZATION-033 (033F): one owner switch, "CBE verification mode": Automatic or Manual.
//
// Effective mode = the existing settings.manual_cbe ('on' = manual), so every existing path keeps its meaning: new CBE claims are
// routed by it at submission (route persisted per claim), the processor gets no CBE retrieval work while it is on, and no timer ends a
// manual case. Two settings are added (no migration: the settings table is key/value):
//   cbe_mode_requested  'automatic' | 'manual'  the owner's choice
//   cbe_auto_hold       why Automatic is not in effect although requested (a latch; only the owner clears it, by choosing Automatic
//                       again, with an explicit confirmation after a bank refusal)
// Environment flags stay the master constraints: AUTO_MATCH_CBE_ENABLED, the /automatch switch and the reference policy must all
// allow automatic CBE (verificationAvailable), and the processor must report a CBE retrieval transport. Nothing here edits an
// environment file, a secret or a container, starts a retrieval, or changes a claim that already exists.
import { alertAdmins, auditStmt, clock, getSetting, nowIso, type Env } from '../core.ts';
import { PROCESSOR_STALE_MS } from '../receipts/index.ts';
import { verificationAvailable } from './index.ts';

export type CbeMode = 'automatic' | 'manual';
/** Silent processor this long while Automatic is in effect: manual fallback (one cron tick or two; a short blip never trips it). */
export const PROCESSOR_FALLBACK_MS = 3 * 60_000;
/** Final (non-retryable) retrieval failures within an hour that latch the fallback. Retryable ones (timeouts) are the Worker's retries. */
export const FAILURES_FOR_FALLBACK = 3;
export const HOLD_REASONS = ['policy_disabled', 'processor_disconnected', 'retrieval_not_configured', 'access_refused', 'retrieval_failures'] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

const put = (db: D1Database, key: string, value: string) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, value);
/** 040: when the owner last chose Automatic (and it came into effect): the CBE receipts given up before that get one more try (merchant/index.ts requeueEnrichment). */
export const RETRY_GIVEN_UP_BEFORE = 'cbe_retry_given_up_before';
const del = (db: D1Database, key: string) => db.prepare('DELETE FROM settings WHERE key = ?').bind(key);

export interface CbeReadiness {
  policy: boolean; // AUTO_MATCH_CBE_ENABLED + /automatch + reference policy
  processorConnected: boolean;
  processorLastPollAt: string | null;
  retrieval: string | null; // what the processor reports: browser_json | direct_json | page | off (null: a pre-033 processor)
  merchantPhoneConnected: boolean;
  recentFailures: number; // final retrieval failures in the last hour
  retrying: number; // 039: receipts whose last try failed and that wait for (or are in) the next one
  lastEnrichedAt: string | null; // the last official receipt read successfully (any time)
}

export async function cbeReadiness(env: Env): Promise<CbeReadiness> {
  const db = env.DB;
  const hourAgo = new Date(clock.now() - 3600_000).toISOString();
  const [policy, seen, retrieval, phone, fails, again, last] = await Promise.all([
    verificationAvailable(env, 'cbe'),
    getSetting(db, 'receipt_processor_seen_at'),
    getSetting(db, 'receipt_processor_cbe'),
    db.prepare(`SELECT max(last_seen_at) at FROM devices WHERE status = 'active'`).first<{ at: string | null }>(),
    db.prepare(`SELECT count(*) n FROM merchant_transactions WHERE enrichment_status = 'failed' AND updated_at > ? AND coalesce(last_error, '') NOT IN ('sms_unavailable', 'sms_already_used')`).bind(hourAgo).first<{ n: number }>(),
    db.prepare(`SELECT count(*) n FROM merchant_transactions WHERE enrichment_status IN ('pending', 'processing') AND last_error IS NOT NULL`).first<{ n: number }>(),
    db.prepare(`SELECT max(updated_at) at FROM merchant_transactions WHERE enrichment_status IN ('enriched', 'partial')`).first<{ at: string | null }>(),
  ]);
  return {
    policy,
    processorConnected: !!seen && clock.now() - Date.parse(seen) < PROCESSOR_STALE_MS,
    processorLastPollAt: seen,
    retrieval,
    merchantPhoneConnected: !!phone?.at && clock.now() - Date.parse(phone.at) < 30 * 60_000,
    recentFailures: fails?.n ?? 0,
    retrying: again?.n ?? 0,
    lastEnrichedAt: last?.at ?? null,
  };
}

/** Why Automatic cannot be put into effect now, or null when it can. The order is the order the founder fixes them in. */
export function notReady(r: CbeReadiness): HoldReason | null {
  if (!r.policy) return 'policy_disabled';
  if (!r.processorConnected) return 'processor_disconnected';
  if (!r.retrieval || r.retrieval === 'off') return 'retrieval_not_configured'; // null: a pre-033 processor cannot say; not assumed
  return null;
}

/** 039: everything that makes Automatic 'degraded', in words (states and counts only). Empty: nothing is known to be wrong. */
export const degradedBecause = (r: CbeReadiness): string[] =>
  [
    notReady(r)?.replace(/_/g, ' '),
    r.recentFailures ? `${r.recentFailures} receipt(s) failed in the last hour` : null,
    r.retrying ? `${r.retrying} receipt(s) being retried` : null,
    r.merchantPhoneConnected ? null : 'merchant phone not heard from for 30 min',
  ].filter((x): x is string => !!x);

export type CbeStatus = 'manual' | 'manual_fallback' | 'automatic_operational' | 'automatic_validation_pending' | 'automatic_degraded';

export interface CbeModeState {
  requested: CbeMode;
  effective: CbeMode;
  hold: HoldReason | null;
  status: CbeStatus;
  readiness: CbeReadiness;
  /** A refusal latch needs an explicit "I confirm" from the owner before Automatic may be chosen again. */
  confirmRequired: boolean;
}

export async function cbeModeState(env: Env): Promise<CbeModeState> {
  const db = env.DB;
  const [manual, requested, hold, readiness] = await Promise.all([getSetting(db, 'manual_cbe'), getSetting(db, 'cbe_mode_requested'), getSetting(db, 'cbe_auto_hold'), cbeReadiness(env)]);
  const effective: CbeMode = manual === 'on' ? 'manual' : 'automatic';
  const req: CbeMode = requested === 'manual' || requested === 'automatic' ? requested : effective; // before 033: the switch was the choice
  const h = (HOLD_REASONS as readonly string[]).includes(hold ?? '') ? (hold as HoldReason) : null;
  const status: CbeStatus =
    effective === 'manual'
      ? req === 'automatic'
        ? 'manual_fallback'
        : 'manual'
      : degradedBecause(readiness).length
        ? 'automatic_degraded'
        : readiness.lastEnrichedAt
          ? 'automatic_operational'
          : 'automatic_validation_pending'; // configured, but no official receipt has been read yet: live acceptance pending
  return { requested: req, effective, hold: effective === 'manual' && req === 'automatic' ? h : null, status, readiness, confirmRequired: h === 'access_refused' };
}

/**
 * The owner's choice. Manual: in effect at once. Automatic: in effect only if ready; otherwise Manual stays in effect, the reason is
 * kept and shown, and the owner chooses Automatic again once it is fixed (no automatic resumption). After a bank refusal Automatic
 * needs `confirm: true`. Existing claims keep their route; open manual cases stay with reviewers.
 */
export async function requestCbeMode(env: Env, actor: string, mode: CbeMode, confirm = false): Promise<{ ok: true; state: CbeModeState } | { error: 'confirmation_required'; state: CbeModeState }> {
  const db = env.DB;
  const before = await cbeModeState(env);
  if (mode === 'automatic' && before.confirmRequired && !confirm) return { error: 'confirmation_required', state: before };
  const open = (await db.prepare(`SELECT count(*) n FROM payment_claims WHERE route = 'manual' AND status IN ('pending', 'review')`).first<{ n: number }>())?.n ?? 0;
  const why = mode === 'automatic' ? notReady(before.readiness) : null;
  const effective: CbeMode = mode === 'manual' || why ? 'manual' : 'automatic';
  await db.batch([
    put(db, 'cbe_mode_requested', mode),
    put(db, 'manual_cbe', effective === 'manual' ? 'on' : 'off'),
    why ? put(db, 'cbe_auto_hold', why) : del(db, 'cbe_auto_hold'),
    ...(effective === 'automatic' ? [put(db, RETRY_GIVEN_UP_BEFORE, nowIso())] : []),
    // The pre-033 audit actions are kept, so existing reports and diagnostics read the same history.
    auditStmt(db, actor, effective === 'manual' ? 'manual_cbe_on' : 'manual_cbe_off', null, { openManualCases: open, requested: mode, effective, reason: why, confirmedAfterRefusal: before.confirmRequired && confirm }),
  ]);
  return { ok: true, state: await cbeModeState(env) };
}

/**
 * The system's side: Automatic in effect -> Manual, with the reason latched, audited and told to the owners (one alert per reason
 * and hour). Idempotent; never the reverse direction.
 */
export async function cbeFallback(env: Env, reason: HoldReason, detail: Record<string, unknown> = {}): Promise<boolean> {
  const db = env.DB;
  if ((await getSetting(db, 'manual_cbe')) === 'on') return false;
  const hour = nowIso().slice(0, 13);
  await db.batch([
    put(db, 'cbe_mode_requested', 'automatic'),
    put(db, 'manual_cbe', 'on'),
    put(db, 'cbe_auto_hold', reason),
    auditStmt(db, 'system', 'cbe_mode_fallback', null, { reason, ...detail }),
    ...alertAdmins(
      db,
      env,
      `cbefallback:${reason}:${hour}`,
      `CBE verification switched to MANUAL automatically (${reason.replace(/_/g, ' ')}). New CBE payments now go to the reviewers' queue; Telebirr is unaffected. ${reason === 'access_refused' ? 'CBE refused automated access: nothing is retried. Choose Automatic again on the dashboard only after resolving it, with the confirmation.' : 'Choose Automatic again on the dashboard once it is fixed; it does not switch back by itself.'}`,
    ),
  ]);
  return true;
}

/** Cron, every tick: a processor silent for PROCESSOR_FALLBACK_MS while Automatic is in effect. */
export async function checkCbeAutomatic(env: Env): Promise<HoldReason | null> {
  if ((await getSetting(env.DB, 'manual_cbe')) === 'on') return null;
  const seen = await getSetting(env.DB, 'receipt_processor_seen_at');
  if (!(await verificationAvailable(env, 'cbe'))) return null; // automatic CBE is not even configured: claims are refused at submission as before
  // A processor that never polled is shown as not ready (readiness) but does not switch the mode: only one that went silent does.
  if (!seen || clock.now() - Date.parse(seen) < PROCESSOR_FALLBACK_MS) return null;
  await cbeFallback(env, 'processor_disconnected', { lastPollAt: seen });
  return 'processor_disconnected';
}

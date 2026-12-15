// MC-FINAL-PAYMENT-010 (WO-13/14). Reads the owner-verified device -> receiving-account association (migration 0013).
// Rows are written only by the owner-operated utility (scripts/merchant-association.mjs); the Worker never creates,
// verifies or activates one. Used by allocation to establish the receiving account of a device credit whose SMS does
// not print one (Telebirr), without writing a fabricated account into the credit.
import { alertAdmins, auditStmt, config, nowIso, randomId, type Env } from '../core.ts';

export interface ActiveAssociation {
  id: string;
  accountSuffix: string;
}

/** The ACTIVE association of an ACTIVE device for a provider, if its account is a configured receiving account. */
export async function activeAssociation(env: Env, deviceId: string | null | undefined, provider: string): Promise<ActiveAssociation | null> {
  if (!deviceId) return null;
  const r = await env.DB.prepare(
    `SELECT a.id, a.account_suffix FROM merchant_account_associations a JOIN devices d ON d.id = a.device_id AND d.status = 'active'
     WHERE a.device_id = ? AND a.provider = ? AND a.status = 'active'`,
  )
    .bind(deviceId, provider)
    .first<{ id: string; account_suffix: string }>();
  if (!r || !config(env).receivingAccounts.includes(`${provider}:${r.account_suffix}`)) return null;
  return { id: r.id, accountSuffix: r.account_suffix };
}

/**
 * MC-CRITICAL-PAYMENT-AUDIT-013 (WO-05). The one-time merchant-phone setup as ONE administrator command instead of three
 * owner-run SQL files. The evidence is unchanged: one captured SMS of that phone (the candidate) that the administrator
 * found on the provider's own merchant statement, plus their note. The migration's triggers still enforce every step
 * (starts unverified; verification needs evidence text and a candidate of the same phone and provider; activation needs an
 * active device; evidence is write-once; revocation is final). The account is the configured receiving account of the
 * provider, never typed. Nothing here approves a payment: it only lets that phone's eligible SMS become credits.
 */
export async function associateCommand(env: Env, actor: string, [candidateId, ...note]: string[]): Promise<string> {
  const db = env.DB;
  const cfg = config(env);
  if (!candidateId) {
    const rows = await db
      .prepare(
        `SELECT d.id, d.label, a.id AS assoc, a.provider, a.account_suffix, a.status FROM devices d
         LEFT JOIN merchant_account_associations a ON a.device_id = d.id AND a.status <> 'revoked' WHERE d.status = 'active' ORDER BY d.created_at`,
      )
      .all<{ id: string; label: string; assoc: string | null; provider: string | null; account_suffix: string | null; status: string | null }>();
    const waiting = await db.prepare(`SELECT id, device_id, provider FROM sms_candidates WHERE verification_status = 'pending' AND parse_status = 'extracted' AND provider IS NOT NULL ORDER BY received_at DESC LIMIT 5`).all<{ id: string; device_id: string; provider: string }>();
    return [
      'Merchant phone setup (one time per phone and provider).',
      ...(rows.results.length ? rows.results.map((r) => `${r.id} ${r.label}: ${r.assoc ? `${r.provider} …${r.account_suffix} ${r.status}` : 'no receiving account linked'}`) : ['No active device. Pair the phone first: /paircode']),
      ...(waiting.results.length ? ['Captured messages you can use as evidence:', ...waiting.results.map((w) => `${w.id} (${w.provider}, phone ${w.device_id})`)] : ['No captured merchant message yet. Receive one payment on the phone first (/sms_candidates).']),
      'Find ONE of those payments on the merchant statement or app, then: /associate <candidateId> <what you checked, 8+ characters>',
    ].join('\n');
  }
  const evidence = note.join(' ').trim();
  if (evidence.length < 8) return 'Usage: /associate <candidateId> <what you checked on the merchant statement, 8+ characters>';
  const c = await db.prepare('SELECT id, device_id, provider FROM sms_candidates WHERE id = ?').bind(candidateId).first<{ id: string; device_id: string; provider: string | null }>();
  if (!c?.provider) return 'No such captured message with a known provider. See /sms_candidates.';
  const suffixes = cfg.receivingAccounts.filter((a) => a.startsWith(`${c.provider}:`)).map((a) => a.split(':')[1]!);
  if (suffixes.length !== 1) return `Not linked: RECEIVING_ACCOUNTS must name exactly one ${c.provider} account.`;
  const live = await db.prepare(`SELECT id, status, account_suffix FROM merchant_account_associations WHERE device_id = ? AND provider = ? AND status <> 'revoked'`).bind(c.device_id, c.provider).first<{ id: string; status: string; account_suffix: string }>();
  if (live?.status === 'active') return `Already linked: phone ${c.device_id} receives ${c.provider} …${live.account_suffix} (${live.id}).`;
  if (live && live.account_suffix !== suffixes[0]) return `Not linked: an unfinished link to another account exists (${live.id}). Revoke it first (scripts/merchant-association.mjs revoke).`;
  const id = live?.id ?? randomId('ma_');
  const now = nowIso();
  const audit = (action: string) => auditStmt(db, actor, `merchant_association_${action}`, id, { device: c.device_id, provider: c.provider, via: 'associate' });
  try {
    await db.batch([
      ...(live ? [] : [db.prepare(`INSERT INTO merchant_account_associations (id, device_id, provider, account_suffix, requested_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(id, c.device_id, c.provider, suffixes[0]!, actor, now), audit('requested')]),
      ...(live?.status === 'verified' ? [] : [db.prepare(`UPDATE merchant_account_associations SET status = 'verified', evidence_ref = ?, evidence_candidate_id = ?, verified_by = ?, verified_at = ? WHERE id = ? AND status = 'unverified'`).bind(evidence.slice(0, 200), c.id, actor, now, id), audit('verified')]),
      db.prepare(`UPDATE merchant_account_associations SET status = 'active', activated_by = ?, activated_at = ? WHERE id = ? AND status = 'verified'`).bind(actor, now, id),
      audit('activated'),
      ...alertAdmins(db, env, `assoc:${id}`, `Merchant phone ${c.device_id} is now linked to ${c.provider} …${suffixes[0]} (${id}) by ${actor}. Its eligible ${c.provider} messages become credits automatically. If this was not you: /revoke_device ${c.device_id}.`),
    ]);
  } catch {
    return 'Not linked: the phone is not active, or the message is not from this phone and provider. Nothing changed.';
  }
  return `Linked: phone ${c.device_id} receives ${c.provider} …${suffixes[0]} (${id}). Its eligible ${c.provider} messages are now recorded as credits automatically; no per-payment step is needed.`;
}

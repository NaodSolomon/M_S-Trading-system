// MC-FINAL-PAYMENT-010 (WO-13/14). Reads the owner-verified device -> receiving-account association (migration 0013).
// Rows are written only by the owner-operated utility (scripts/merchant-association.mjs); the Worker never creates,
// verifies or activates one. Used by allocation to establish the receiving account of a device credit whose SMS does
// not print one (Telebirr), without writing a fabricated account into the credit.
import { config, type Env } from '../core.ts';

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

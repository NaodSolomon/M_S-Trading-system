#!/usr/bin/env node
// MC-FINAL-PAYMENT-010 (WO-13). Owner-operated: prints the SQL that records one step of a merchant-device ->
// receiving-account association (migration 0013). It connects to nothing; the owner reviews the SQL and runs it with
//   npx wrangler d1 execute <database> --remote --file <saved.sql>
// The database triggers enforce the order (unverified -> verified -> active, revoked from any live state), the evidence
// (an SMS candidate of the same device and provider, plus where the owner saw it on the merchant statement) and that
// identity and evidence are written once. Never verify with fictional evidence in a genuine environment.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ID = /^[a-z]{1,3}_[a-z0-9]{6,32}$/;
const ACTOR = /^[\w.@:-]{2,40}$/;
const TEXT = /^[\p{L}\p{N}\p{P}\p{S} ]{8,200}$/u; // one printable line
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;
const now = () => new Date().toISOString();

function need(o, k, re, what) {
  const v = o[k];
  if (typeof v !== 'string' || !re.test(v)) throw new Error(`--${k}: ${what}`);
  return v;
}

const audit = (actor, action, id, detail, guard) =>
  `INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ${lit(now())}, ${lit(actor)}, ${lit(action)}, ${lit(id)}, ${lit(JSON.stringify(detail))} WHERE EXISTS (SELECT 1 FROM merchant_account_associations WHERE ${guard});`;

/** The SQL for one step. Throws on invalid input. */
export function associationSql(cmd, o = {}) {
  const at = o.at ?? now();
  if (cmd === 'list')
    return `SELECT a.id, a.device_id, d.label, d.status AS device_status, a.provider, a.account_suffix, a.status, a.evidence_candidate_id, a.verified_by, a.verified_at, a.activated_by, a.activated_at, a.revoked_by, a.revoked_at, a.revoke_reason
FROM merchant_account_associations a JOIN devices d ON d.id = a.device_id ORDER BY a.created_at DESC;`;
  const by = need(o, 'by', ACTOR, 'who performs this step (2-40 letters, digits, ._@:-)');
  if (cmd === 'request') {
    const device = need(o, 'device', ID, 'the device id (see /devices)');
    const provider = need(o, 'provider', /^(cbe|telebirr)$/, 'cbe or telebirr');
    const account = need(o, 'account', /^\d{4}$/, 'the last 4 digits of the merchant receiving account');
    const id = o.id ?? `ma_${randomBytes(9).toString('hex').slice(0, 12)}`;
    return [
      `INSERT INTO merchant_account_associations (id, device_id, provider, account_suffix, requested_by, created_at) VALUES (${lit(id)}, ${lit(device)}, ${lit(provider)}, ${lit(account)}, ${lit(by)}, ${lit(at)});`,
      audit(by, 'merchant_association_requested', id, { device, provider, account }, `id = ${lit(id)} AND status = 'unverified'`),
    ].join('\n');
  }
  const id = need(o, 'id', ID, 'the association id');
  if (cmd === 'verify') {
    const candidate = need(o, 'candidate', ID, 'the SMS candidate whose transaction you found on the merchant statement');
    const evidence = need(o, 'evidence', TEXT, 'where you saw it (8-200 characters, one line), e.g. "telebirr merchant app, 16 Dec, ref ending 1234, 3,000 ETB"');
    return [
      `UPDATE merchant_account_associations SET status = 'verified', evidence_ref = ${lit(evidence)}, evidence_candidate_id = ${lit(candidate)}, verified_by = ${lit(by)}, verified_at = ${lit(at)} WHERE id = ${lit(id)} AND status = 'unverified';`,
      audit(by, 'merchant_association_verified', id, { candidate }, `id = ${lit(id)} AND status = 'verified' AND verified_at = ${lit(at)}`),
    ].join('\n');
  }
  if (cmd === 'activate')
    return [
      `UPDATE merchant_account_associations SET status = 'active', activated_by = ${lit(by)}, activated_at = ${lit(at)} WHERE id = ${lit(id)} AND status = 'verified';`,
      audit(by, 'merchant_association_activated', id, {}, `id = ${lit(id)} AND status = 'active' AND activated_at = ${lit(at)}`),
    ].join('\n');
  if (cmd === 'revoke') {
    const reason = need(o, 'reason', /^[\p{L}\p{N}\p{P}\p{S} ]{4,200}$/u, 'why (4-200 characters, one line)');
    return [
      `UPDATE merchant_account_associations SET status = 'revoked', revoked_by = ${lit(by)}, revoked_at = ${lit(at)}, revoke_reason = ${lit(reason)} WHERE id = ${lit(id)} AND status <> 'revoked';`,
      audit(by, 'merchant_association_revoked', id, { reason }, `id = ${lit(id)} AND status = 'revoked' AND revoked_at = ${lit(at)}`),
    ].join('\n');
  }
  throw new Error(`unknown command ${cmd}`);
}

const USAGE = `Usage (prints SQL; run it yourself with wrangler d1 execute):
  node scripts/merchant-association.mjs request  --device <deviceId> --provider telebirr --account 8269 --by <you>
  node scripts/merchant-association.mjs verify   --id <ma_...> --candidate <smsCandidateId> --evidence "<where you saw it>" --by <you>
  node scripts/merchant-association.mjs activate --id <ma_...> --by <you>
  node scripts/merchant-association.mjs revoke   --id <ma_...> --reason "<why>" --by <you>
  node scripts/merchant-association.mjs list`;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = {};
  for (let i = 0; i < rest.length; i += 2) o[rest[i].replace(/^--/, '')] = rest[i + 1];
  try {
    console.log(associationSql(cmd, o));
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    process.exit(1);
  }
}

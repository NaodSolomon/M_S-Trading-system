// Admin controls as bot commands. Authorization is checked once at dispatch for every command (default deny).
import { formatAddis, maskId } from '@mc/domain';
import { audit, config, getCampaign, getSetting, setSetting, type Env } from '../core.ts';
import { approveFromStatement, approveWithCredit, loadClaim, recordRefund, rejectClaim } from '../payments/index.ts';

export function isAdmin(env: Env, telegramUserId: string): boolean {
  return config(env).admins.includes(telegramUserId);
}

const birr = (minor: number) => `${(minor / 100).toLocaleString('en-US')} ETB`;
const when = (iso: string | null) => (iso ? formatAddis(Date.parse(iso)) : 'never');

type Command = (env: Env, actor: string, args: string[]) => Promise<string>;

export const commands: Record<string, Command> = {
  async help() {
    return [
      '/stats  /pending  /claim <id>',
      '/approve <claimId> <reason>: allocate the recorded SMS credit (you verified payer + merchant evidence)',
      '/approve_statement <claimId> <reason>: no SMS; you verified it in the merchant statement',
      '/reject <claimId> <reason>   /refund <enrollmentId> <reason>',
      '/pause  /resume  /automatch on|off',
      '/devices  /paircode  /revoke_device <id>',
      '/report  /retry <outboxId>  /export',
    ].join('\n');
  },

  async stats(env) {
    const db = env.DB;
    const c = await getCampaign(db);
    const one = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
    const cfg = config(env);
    return [
      `Campaign: ${c?.name ?? 'none'} [${c?.status ?? '-'}]`,
      `Enrollments: ${await one(`SELECT count(*) n FROM enrollments`)} (paid ${await one(`SELECT count(*) n FROM enrollments WHERE status = 'paid'`)}, referral ${await one(`SELECT count(*) n FROM enrollments WHERE affiliate_id IS NOT NULL`)})`,
      `Claims pending ${await one(`SELECT count(*) n FROM payment_claims WHERE status = 'pending'`)}, review ${await one(`SELECT count(*) n FROM payment_claims WHERE status = 'review'`)}`,
      `Credits unallocated ${await one(`SELECT count(*) n FROM incoming_credits WHERE status = 'available'`)}`,
      `Invited ${await one(`SELECT count(DISTINCT entitlement_id) n FROM invites WHERE invite_link IS NOT NULL`)}, joined ${await one(`SELECT count(*) n FROM joins`)}`,
      `Outbox failed/ambiguous ${await one(`SELECT count(*) n FROM outbox WHERE status IN ('failed', 'ambiguous')`)}`,
      `Payment flow: ${cfg.paymentFlow ? 'ON' : 'OFF (policy gate D01)'}; auto-match CBE ${cfg.autoMatchEnv.cbe ? 'env-on' : 'OFF'}, Telebirr ${cfg.autoMatchEnv.telebirr ? 'env-on' : 'OFF'}, runtime ${(await getSetting(db, 'auto_match')) ?? 'on'}`,
    ].join('\n');
  },

  async pending(env) {
    const rows = await env.DB.prepare(
      `SELECT p.id, p.provider, p.reference_norm, p.amount_minor, p.status, p.review_reason,
              (SELECT c.status FROM incoming_credits c WHERE c.provider = p.provider AND c.reference_norm = p.reference_norm) AS credit
       FROM payment_claims p WHERE p.status IN ('pending', 'review') ORDER BY p.created_at LIMIT 20`,
    ).all<{ id: string; provider: string; reference_norm: string; amount_minor: number; status: string; review_reason: string | null; credit: string | null }>();
    if (!rows.results.length) return 'No open claims.';
    return rows.results
      .map((r) => `${r.id} ${r.provider} ref ${maskId(r.reference_norm)} ${birr(r.amount_minor)} [${r.status}${r.review_reason ? `: ${r.review_reason}` : ''}] credit: ${r.credit ?? 'none'}`)
      .join('\n');
  },

  async claim(env, _actor, [id]) {
    const c = id ? await loadClaim(env.DB, id) : null;
    if (!c) return 'Usage: /claim <claimId>';
    const credit = await env.DB.prepare('SELECT * FROM incoming_credits WHERE provider = ? AND reference_norm = ?').bind(c.provider, c.reference_norm).first<Record<string, string | number | null>>();
    return [
      `Claim ${c.id} [${c.status}] ${c.review_reason ?? ''}`,
      `Provider ${c.provider}, reference ${c.reference_norm}, amount ${birr(c.amount_minor)} (order price ${birr(c.price_minor)}), payer hint ${c.payer_hint ?? '-'}`,
      `Enrollment ${c.enrollment_id} created ${when(c.enrollment_created_at)}`,
      credit
        ? `Credit ${credit.id} [${credit.status}] source ${credit.source}, ${birr(Number(credit.amount_minor))} ${credit.currency}, account …${credit.account_ref ?? '?'}, payer ${credit.payer_hint ?? '-'}, template ${credit.template_id ?? '-'}${credit.synthetic ? ' SYNTHETIC' : ''}, at ${when(String(credit.occurred_at))}`
        : 'No recorded credit for this reference. Check the merchant statement before /approve_statement.',
    ].join('\n');
  },

  approve: (env, actor, [id, ...reason]) => approveWithCredit(env, actor, id ?? '', reason.join(' ')),
  approve_statement: (env, actor, [id, ...reason]) => approveFromStatement(env, actor, id ?? '', reason.join(' ')),
  reject: (env, actor, [id, ...reason]) => rejectClaim(env, actor, id ?? '', reason.join(' ')),
  refund: (env, actor, [id, ...reason]) => recordRefund(env, actor, id ?? '', reason.join(' ')),

  async pause(env, actor) {
    await env.DB.prepare(`UPDATE campaigns SET status = 'paused' WHERE status = 'active'`).run();
    await audit(env.DB, actor, 'campaign_paused', null);
    return 'Enrollment and claim submission paused. Reviews, approvals and admissions continue.';
  },
  async resume(env, actor) {
    await env.DB.prepare(`UPDATE campaigns SET status = 'active' WHERE status = 'paused'`).run();
    await audit(env.DB, actor, 'campaign_resumed', null);
    return 'Enrollment resumed.';
  },
  async automatch(env, actor, [v]) {
    if (v !== 'on' && v !== 'off') return 'Usage: /automatch on|off';
    await setSetting(env.DB, 'auto_match', v);
    await audit(env.DB, actor, 'auto_match_set', null, { value: v });
    return `Runtime auto-match ${v}. (Per-provider env flags still apply.)`;
  },
};

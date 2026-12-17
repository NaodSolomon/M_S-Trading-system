// Identity-bound admission: one expiring creates_join_request link per entitlement, approved only for the
// Telegram user it was issued to, revoked after use. Payment, invitation and actual join are separate states.
import { auditStmt, clock, config, nowIso, outboxStmt, randomId, type Env } from '../core.ts';
import { telegram, TelegramApiError, TelegramUncertainError } from '../telegram/client.ts';
import { customerLanguage } from '../attribution/index.ts';
import { addisDateTime, label, t } from '../telegram/messages.ts';

const INVITE_TTL_MS = 24 * 3600_000;

interface InviteRow {
  id: string;
  entitlement_id: string;
  telegram_user_id: string;
  chat_id: string;
  invite_link: string | null;
  status: string;
  expires_at: string;
  created_at: string;
  notified_at?: string | null;
}

/**
 * The entitlement's one open, unexpired link: reused if it exists, otherwise created (an expired one is revoked first).
 * Throws if Telegram refuses; the 'creating' row then stays and the next attempt reuses it (no second entitlement).
 */
async function ensureInvite(env: Env, entitlementId: string, telegramUserId: string): Promise<InviteRow> {
  const db = env.DB;
  const chatId = config(env).chatId;
  if (!chatId) throw new Error('MASTERCLASS_CHAT_ID not configured');
  let inv = await db.prepare(`SELECT * FROM invites WHERE entitlement_id = ? AND status IN ('creating', 'active')`).bind(entitlementId).first<InviteRow>();
  if (inv && inv.status === 'active' && Date.parse(inv.expires_at) <= clock.now()) {
    await db.batch([
      db.prepare(`UPDATE invites SET status = 'revoked' WHERE id = ?`).bind(inv.id),
      outboxStmt(db, 'revoke_link', `revoke:${inv.id}`, { inviteLink: inv.invite_link }),
    ]);
    inv = null;
  }
  if (!inv) {
    const id = randomId('i_');
    await db
      .prepare(`INSERT INTO invites (id, entitlement_id, telegram_user_id, chat_id, status, expires_at, created_at) VALUES (?, ?, ?, ?, 'creating', ?, ?)`)
      .bind(id, entitlementId, telegramUserId, chatId, new Date(clock.now() + INVITE_TTL_MS).toISOString(), nowIso())
      .run();
    inv = (await db.prepare('SELECT * FROM invites WHERE id = ?').bind(id).first<InviteRow>())!;
  }
  if (inv.status === 'creating') {
    // If this call's outcome is ambiguous, an orphan link may exist; it is harmless because join requests
    // are approved only for links recorded here.
    const link = (await telegram(env)('createChatInviteLink', {
      chat_id: inv.chat_id,
      name: `ent-${entitlementId.slice(-8)}`,
      expire_date: Math.floor(Date.parse(inv.expires_at) / 1000),
      creates_join_request: true,
    })) as { invite_link: string };
    await db.batch([
      db.prepare(`UPDATE invites SET invite_link = ?, status = 'active' WHERE id = ? AND status = 'creating'`).bind(link.invite_link, inv.id),
      auditStmt(db, 'system', 'invite_issued', inv.id, { entitlementId }),
    ]);
    inv = { ...inv, invite_link: link.invite_link, status: 'active' };
  }
  return inv;
}

/** Marks the link announced; true only for the first caller, so EN-31/EN-34 is sent once per link. */
const claimAnnouncement = async (db: D1Database, inviteId: string) =>
  (await db.prepare('UPDATE invites SET notified_at = ? WHERE id = ? AND notified_at IS NULL').bind(nowIso(), inviteId).run()).meta.changes === 1;

/** Outbox handler (after an approval). Sends EN-31 with the link once; a link already shown by /status or /access is not re-announced. */
export async function issueInvite(env: Env, entitlementId: string): Promise<'sent' | 'skipped'> {
  const db = env.DB;
  const ent = await db
    .prepare(
      `SELECT t.status, p.telegram_user_id, EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined
       FROM entitlements t JOIN participants p ON p.id = t.participant_id WHERE t.id = ?`,
    )
    .bind(entitlementId)
    .first<{ status: string; telegram_user_id: string; joined: number }>();
  if (!ent || ent.status !== 'active' || ent.joined) return 'skipped';
  const inv = await ensureInvite(env, entitlementId, ent.telegram_user_id);
  if (!(await claimAnnouncement(db, inv.id))) return 'skipped';
  const lang = await customerLanguage(db, ent.telegram_user_id);
  try {
    await telegram(env)('sendMessage', {
      chat_id: ent.telegram_user_id,
      text: t(lang, 'access_granted', { expiry_date_time_EAT: addisDateTime(inv.expires_at) }),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[{ text: label(lang, 'join'), url: inv.invite_link }], [{ text: label(lang, 'support'), callback_data: 'n:support' }]] },
    });
  } catch (e) {
    // Definitely not delivered: let the retry announce it. 029A: an unknown outcome (timeout, lost answer) stays announced, so the
    // same link is never sent twice automatically; the customer gets it again with /access (no new link while this one is valid).
    if (!(e instanceof TelegramUncertainError)) await db.prepare('UPDATE invites SET notified_at = NULL WHERE id = ?').bind(inv.id).run();
    throw e;
  }
  return 'sent';
}

export type CustomerInvite =
  | { kind: 'existing' | 'new' | 'renewed'; link: string; expiresAt: string }
  | { kind: 'expired' | 'unavailable' | 'joined' | 'no_entitlement' };

/**
 * The paid customer's invitation, for /status (renew: false) and Get New Invitation / /access (renew: true). A valid
 * link is returned as is (EN-32). With no link yet, one is created now (EN-31), so the customer never sees a
 * "preparing" message. An expired link is replaced only on request (EN-33 -> EN-34). Telegram failure -> 'unavailable'
 * (EN-35); retrying reuses the same entitlement and pending invite. Only for the Telegram account that owns it.
 */
export async function customerInvite(env: Env, telegramUserId: string, renew: boolean): Promise<CustomerInvite> {
  const db = env.DB;
  const ent = await db
    .prepare(
      `SELECT t.id, t.status, EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined,
              EXISTS (SELECT 1 FROM invites i WHERE i.entitlement_id = t.id AND i.invite_link IS NOT NULL) AS linked
       FROM entitlements t JOIN participants p ON p.id = t.participant_id WHERE p.telegram_user_id = ?`,
    )
    .bind(telegramUserId)
    .first<{ id: string; status: string; joined: number; linked: number }>();
  if (!ent || ent.status !== 'active') return { kind: 'no_entitlement' };
  if (ent.joined) return { kind: 'joined' };
  const open = await db
    .prepare(`SELECT * FROM invites WHERE entitlement_id = ? AND status = 'active' AND invite_link IS NOT NULL AND expires_at > ?`)
    .bind(ent.id, nowIso())
    .first<InviteRow>();
  if (open) {
    await claimAnnouncement(db, open.id); // shown now: the queued EN-31 must not repeat it
    return { kind: 'existing', link: open.invite_link!, expiresAt: open.expires_at };
  }
  if (ent.linked && !renew) return { kind: 'expired' };
  try {
    const inv = await ensureInvite(env, ent.id, telegramUserId);
    await claimAnnouncement(db, inv.id);
    await auditStmt(db, `tg:${telegramUserId}`, ent.linked ? 'invite_renewed' : 'invite_delivered', inv.id).run();
    return { kind: ent.linked ? 'renewed' : 'new', link: inv.invite_link!, expiresAt: inv.expires_at };
  } catch (e) {
    await auditStmt(db, 'system', 'invite_unavailable', ent.id, { error: String((e as Error).message).slice(0, 120) }).run();
    return { kind: 'unavailable' };
  }
}

export interface JoinRequest {
  chat: { id: number | string };
  from: { id: number | string; is_bot?: boolean };
  invite_link?: { invite_link: string };
}

export async function handleJoinRequest(env: Env, req: JoinRequest): Promise<'approved' | 'declined' | 'ignored' | 'error'> {
  const db = env.DB;
  const userId = String(req.from.id);
  const chatId = String(req.chat.id);
  if (chatId !== config(env).chatId) {
    await auditStmt(db, 'system', 'join_request_other_chat', chatId).run();
    return 'ignored';
  }
  const link = req.invite_link?.invite_link;
  const inv = link
    ? await db
        .prepare(`SELECT i.*, t.status AS ent_status FROM invites i JOIN entitlements t ON t.id = i.entitlement_id WHERE i.invite_link = ?`)
        .bind(link)
        .first<InviteRow & { ent_status: string }>()
    : null;
  const reason = !inv
    ? 'unknown_link'
    : inv.status !== 'active'
      ? `invite_${inv.status}`
      : inv.telegram_user_id !== userId
        ? 'identity_mismatch'
        : inv.chat_id !== chatId
          ? 'wrong_chat'
          : Date.parse(inv.expires_at) <= clock.now()
            ? 'expired'
            : inv.ent_status !== 'active'
              ? 'entitlement_revoked'
              : null;
  const tg = telegram(env);
  if (reason || !inv) {
    await auditStmt(db, 'system', 'join_declined', inv?.id ?? null, { reason, userId }).run();
    try {
      await tg('declineChatJoinRequest', { chat_id: chatId, user_id: userId });
    } catch {
      // Unanswered requests simply stay pending in Telegram; never approve on failure.
    }
    return 'declined';
  }
  try {
    await tg('approveChatJoinRequest', { chat_id: chatId, user_id: userId });
  } catch (e) {
    if (!(e instanceof TelegramApiError && /USER_ALREADY_PARTICIPANT/i.test(e.description))) {
      // Ambiguous or failed: leave invite active so the same user can retry; nothing is marked joined.
      await auditStmt(db, 'system', 'join_approve_failed', inv.id, { error: String((e as Error).message).slice(0, 200) }).run();
      return 'error';
    }
  }
  await db.batch([
    db.prepare(`UPDATE invites SET status = 'consumed' WHERE id = ? AND status = 'active'`).bind(inv.id),
    db
      .prepare('INSERT OR IGNORE INTO joins (id, entitlement_id, invite_id, telegram_user_id, chat_id, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(randomId('j_'), inv.entitlement_id, inv.id, userId, chatId, nowIso()),
    auditStmt(db, 'system', 'join_approved', inv.id, { entitlementId: inv.entitlement_id }),
    outboxStmt(db, 'revoke_link', `revoke:${inv.id}`, { inviteLink: inv.invite_link }),
  ]);
  return 'approved';
}

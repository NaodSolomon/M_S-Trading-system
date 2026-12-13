// Identity-bound admission: one expiring creates_join_request link per entitlement, approved only for the
// Telegram user it was issued to, revoked after use. Payment, invitation and actual join are separate states.
import { auditStmt, clock, config, nowIso, outboxStmt, randomId, type Env } from '../core.ts';
import { telegram, TelegramApiError } from '../telegram/client.ts';
import { customerLanguage } from '../attribution/index.ts';
import { addisDateTime, label, t } from '../telegram/messages.ts';

const INVITE_TTL_MS = 24 * 3600_000;
const REISSUE_COOLDOWN_MS = 10 * 60_000;

interface InviteRow {
  id: string;
  entitlement_id: string;
  telegram_user_id: string;
  chat_id: string;
  invite_link: string | null;
  status: string;
  expires_at: string;
  created_at: string;
}

/** Outbox handler. Idempotent: re-running reuses the open invite and re-sends the message. */
export async function issueInvite(env: Env, entitlementId: string): Promise<'sent' | 'skipped'> {
  const db = env.DB;
  const chatId = config(env).chatId;
  if (!chatId) throw new Error('MASTERCLASS_CHAT_ID not configured');
  const ent = await db
    .prepare(
      `SELECT t.status, p.telegram_user_id, EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined
       FROM entitlements t JOIN participants p ON p.id = t.participant_id WHERE t.id = ?`,
    )
    .bind(entitlementId)
    .first<{ status: string; telegram_user_id: string; joined: number }>();
  if (!ent || ent.status !== 'active' || ent.joined) return 'skipped';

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
      .bind(id, entitlementId, ent.telegram_user_id, chatId, new Date(clock.now() + INVITE_TTL_MS).toISOString(), nowIso())
      .run();
    inv = (await db.prepare('SELECT * FROM invites WHERE id = ?').bind(id).first<InviteRow>())!;
  }
  const tg = telegram(env);
  if (inv.status === 'creating') {
    // If this call's outcome is ambiguous, an orphan link may exist; it is harmless because join requests
    // are approved only for links recorded here.
    const link = (await tg('createChatInviteLink', {
      chat_id: inv.chat_id,
      name: `ent-${entitlementId.slice(-8)}`,
      expire_date: Math.floor(Date.parse(inv.expires_at) / 1000),
      creates_join_request: true,
    })) as { invite_link: string };
    await db.batch([
      db.prepare(`UPDATE invites SET invite_link = ?, status = 'active' WHERE id = ? AND status = 'creating'`).bind(link.invite_link, inv.id),
      auditStmt(db, 'system', 'invite_issued', inv.id, { entitlementId }),
    ]);
    inv.invite_link = link.invite_link;
  }
  // M30, in the customer's language at send time; the link is a button and works only for this Telegram account.
  const lang = await customerLanguage(db, ent.telegram_user_id);
  await tg('sendMessage', {
    chat_id: ent.telegram_user_id,
    text: t(lang, 'access_granted', { expiry_date_time_EAT: addisDateTime(inv.expires_at) }),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: label(lang, 'join'), url: inv.invite_link }], [{ text: label(lang, 'support'), callback_data: 'n:support' }]] },
  });
  return 'sent';
}

export interface JoinRequest {
  chat: { id: number | string };
  from: { id: number | string };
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

/** /link from the rightful participant: replace an unused/expired invite. Never for other accounts. */
export async function reissueInvite(env: Env, telegramUserId: string): Promise<'no_entitlement' | 'joined' | 'recent' | 'queued'> {
  const db = env.DB;
  const ent = await db
    .prepare(
      `SELECT t.id, t.status, EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined,
              (SELECT max(created_at) FROM invites i WHERE i.entitlement_id = t.id) AS last_invite
       FROM entitlements t JOIN participants p ON p.id = t.participant_id WHERE p.telegram_user_id = ?`,
    )
    .bind(telegramUserId)
    .first<{ id: string; status: string; joined: number; last_invite: string | null }>();
  if (!ent || ent.status !== 'active') return 'no_entitlement';
  if (ent.joined) return 'joined';
  if (ent.last_invite && clock.now() - Date.parse(ent.last_invite) < REISSUE_COOLDOWN_MS) return 'recent';
  const open = await db
    .prepare(`SELECT id, invite_link FROM invites WHERE entitlement_id = ? AND status = 'active'`)
    .bind(ent.id)
    .all<{ id: string; invite_link: string }>();
  await db.batch([
    db.prepare(`UPDATE invites SET status = 'revoked' WHERE entitlement_id = ? AND status IN ('creating', 'active')`).bind(ent.id),
    ...open.results.map((l) => outboxStmt(db, 'revoke_link', `revoke:${l.id}`, { inviteLink: l.invite_link })),
    outboxStmt(db, 'issue_invite', `invite:${ent.id}:${clock.now()}`, { entitlementId: ent.id }),
    auditStmt(db, `tg:${telegramUserId}`, 'invite_reissue_requested', ent.id),
  ]);
  return 'queued';
}

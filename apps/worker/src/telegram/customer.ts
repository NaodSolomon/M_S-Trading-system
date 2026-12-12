// Customer-facing bot (private chat only): the primary enrollment channel (WO-056). Registration and payment-claim
// submission happen here; the website is an optional extra. The bot never takes payment, never asks for card
// details or codes, and only shows the sender their own records. The price is fixed server-side from the
// first-touch source (Influencer 1 link, or the two-option questionnaire); the customer never types an amount.
// Brand: M_S Trading (assets/branding/brand-info.md). Course text comes from configuration, never invented.
import { maskId, normalizePayerHint, normalizeReference, isUnresolvedReference, type Provider } from '@mc/domain';
import { clock, getCampaign, nowIso, type Campaign, type Env } from '../core.ts';
import { reissueInvite } from '../access/index.ts';
import { categoryOfRow, ensureParticipant, hasOpenPrompt, openPrompt, priceOf, QUESTION, recordFirstTouch, type ParticipantRow } from '../attribution/index.ts';
import { createEnrollment, enrollmentOpen, submitClaim, unusedKeyHash } from '../enrollment/service.ts';

export const BRAND = 'M_S Trading';
const birr = (minor: number) => `${(minor / 100).toLocaleString('en-US')} ETB`;
const REF_PAYLOAD = /^ref_([A-Za-z0-9_-]{2,32})$/;
const CONVERSATION_TTL_MS = 30 * 60_000;

export type BotReply = string | { text: string; reply_markup?: unknown };
type Who = { id: string; name: string | null };

export function supportText(env: Env) {
  return env.SUPPORT_CONTACT
    ? `Support: ${env.SUPPORT_CONTACT}. Never share card numbers, PINs or one-time codes with anyone.`
    : `Support: contact ${BRAND} through the official channel where you found this masterclass. Never share card numbers, PINs or one-time codes with anyone.`;
}

export const CUSTOMER_HELP = [
  '/start: welcome, your fee and your next step',
  '/masterclass: about the masterclass',
  '/register: register for the masterclass',
  '/pay: submit your payment reference after paying',
  '/status: your enrollment and payment status',
  '/access: a new personal join link if yours expired',
  '/cancel: stop the current step',
  '/support: how to get help',
].join('\n');

const NEVER_PAY = 'I never ask for card details, PINs or one-time codes.';
const REMOVE_KEYBOARD = { remove_keyboard: true };

function courseText(env: Env, camp: Campaign) {
  return [camp.name, env.COURSE_DESCRIPTION?.trim() || `Course details are shared by ${BRAND}.`];
}

const feeLine = (camp: Campaign) => `Fee: ${birr(camp.direct_price_minor)}, or ${birr(camp.referral_price_minor)} with a partner discount.`;

function enrollmentOf(env: Env, participantId: string) {
  return env.DB.prepare('SELECT e.id, e.status, e.price_minor FROM enrollments e WHERE e.participant_id = ?').bind(participantId).first<{ id: string; status: string; price_minor: number }>();
}

function payInstructions(env: Env, price: number) {
  return env.PAYMENT_INSTRUCTIONS?.trim() ? `Pay ${birr(price)}: ${env.PAYMENT_INSTRUCTIONS.trim()}` : `Pay ${birr(price)} using the payment details ${BRAND} gives you.`;
}

/** The participant's fee and the single next action, before registration. */
function feeAndNext(env: Env, camp: Campaign, p: ParticipantRow) {
  const price = priceOf(env, camp, categoryOfRow(p));
  const discounted = price < camp.direct_price_minor;
  const lines = [`Your enrollment fee: ${birr(price)}${discounted ? ` (includes the ${birr(camp.direct_price_minor - price)} partner discount)` : ''}.`];
  if (!enrollmentOpen(env, camp)) return [...lines, 'Enrollment is not open yet. I will be here when it opens.'];
  return [...lines, '', 'Next: send /register to register.'];
}

async function askSource(env: Env, from: string, camp: Campaign, intro: string[]): Promise<BotReply> {
  const reply_markup = await openPrompt(env, from, camp.id);
  return { text: [...intro, QUESTION, '(Tap one answer. It decides your fee and cannot be changed later.)'].join('\n'), reply_markup };
}

async function start(env: Env, who: Who, args: string[]): Promise<BotReply> {
  const db = env.DB;
  const camp = await getCampaign(db);
  const intro = [`Welcome to ${BRAND}.`, ''];
  if (!camp) return [...intro, 'No masterclass is open for registration right now.', '', CUSTOMER_HELP].join('\n');
  let p = await ensureParticipant(db, who.id);
  intro.push(...courseText(env, camp), '');
  // Flow A: a valid Influencer 1 link fixes the source on first touch; no question is asked.
  const m = REF_PAYLOAD.exec(args[0] ?? '');
  if (m) {
    const aff = await db.prepare('SELECT id, code FROM affiliates WHERE campaign_id = ? AND code = ? AND active = 1').bind(camp.id, m[1]!.toUpperCase()).first<{ id: string; code: string }>();
    if (!aff) intro.push('That referral link is not valid, so no referral was recorded.', '');
    else if (await recordFirstTouch(db, p.id, 'influencer1', 'affiliate_link', aff.id)) {
      p = await ensureParticipant(db, who.id);
      intro.push(`Referral code ${aff.code} recognised.`, '');
    } else if (p.attribution_affiliate_id !== aff.id) intro.push('Your first recorded source is kept; a later link does not change it.', '');
  }
  // Repeated /start resumes where the customer is.
  if (await enrollmentOf(env, p.id)) return [`Welcome back to ${BRAND}.`, '', await status(env, who), '', 'Send /help for all commands.'].join('\n');
  // Flow B: no source yet -> the two-option question, once.
  if (!p.acquisition_source) return askSource(env, who.id, camp, [...intro, feeLine(camp), '']);
  return [...intro, ...feeAndNext(env, camp, p), '', NEVER_PAY].join('\n');
}

async function masterclass(env: Env): Promise<BotReply> {
  const camp = await getCampaign(env.DB);
  if (!camp) return 'No masterclass is open for registration right now.';
  return [...courseText(env, camp), '', feeLine(camp), `Enrollment is ${enrollmentOpen(env, camp) ? 'open' : 'not open yet'}. Send /register to begin.`, '', NEVER_PAY].join('\n');
}

async function register(env: Env, who: Who): Promise<BotReply> {
  const db = env.DB;
  const camp = await getCampaign(db);
  if (!camp) return 'No masterclass is open for registration right now.';
  const p = await ensureParticipant(db, who.id);
  await db.prepare('UPDATE participants SET registration_started_at = COALESCE(registration_started_at, ?), display_name = COALESCE(display_name, ?) WHERE id = ?').bind(nowIso(), who.name, p.id).run();
  if (await enrollmentOf(env, p.id)) return `You are already registered.\n\n${await status(env, who)}`;
  if (!p.acquisition_source) return askSource(env, who.id, camp, ['One question before you register:']);
  if (!enrollmentOpen(env, camp)) return [...feeAndNext(env, camp, p), '', NEVER_PAY].join('\n');
  const made = await createEnrollment(env, camp, p, await unusedKeyHash(), `tg:${who.id}`);
  if ('error' in made) return askSource(env, who.id, camp, ['One question before you register:']);
  const e = (await enrollmentOf(env, p.id))!;
  return [`You are registered. Enrollment ${maskId(e.id)}, fee ${birr(e.price_minor)}.`, '', `Next: ${payInstructions(env, e.price_minor)}`, 'Then send /pay to give me your payment reference.', '', NEVER_PAY].join('\n');
}

async function status(env: Env, who: Who): Promise<string> {
  const db = env.DB;
  const e = await db
    .prepare(
      `SELECT e.id, e.status, e.price_minor, t.status AS entitlement, c.direct_price_minor,
              EXISTS (SELECT 1 FROM invites i WHERE i.entitlement_id = t.id AND i.invite_link IS NOT NULL) AS invited,
              EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined
       FROM enrollments e JOIN participants p ON p.id = e.participant_id JOIN campaigns c ON c.id = e.campaign_id LEFT JOIN entitlements t ON t.enrollment_id = e.id
       WHERE p.telegram_user_id = ? ORDER BY e.created_at DESC LIMIT 1`,
    )
    .bind(who.id)
    .first<{ id: string; status: string; price_minor: number; direct_price_minor: number; entitlement: string | null; invited: number; joined: number }>();
  if (!e) return 'You are not registered yet. Send /register to register.';
  const claim = await db
    .prepare('SELECT provider, reference_norm, status FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 1')
    .bind(e.id)
    .first<{ provider: string; reference_norm: string; status: string }>();
  const lines = [`Enrollment ${maskId(e.id)}: fee ${birr(e.price_minor)} (${e.price_minor < e.direct_price_minor ? 'partner discount' : 'regular'}).`];
  if (e.status === 'pending_payment') {
    if (!claim) lines.push(`Registered, payment not submitted yet. ${payInstructions(env, e.price_minor)} Then send /pay.`);
    else if (claim.status === 'rejected') lines.push(`Payment reference ${maskId(claim.reference_norm)} (${claim.provider.toUpperCase()}) was not accepted. Check it and send /pay to submit it again, or use /support.`);
    else if (claim.status === 'review') lines.push(`Payment reference ${maskId(claim.reference_norm)} (${claim.provider.toUpperCase()}) is with a reviewer. I will message you when it is confirmed.`);
    else lines.push(`Payment reference ${maskId(claim.reference_norm)} (${claim.provider.toUpperCase()}) received and being verified. I will message you when it is confirmed.`);
  } else if (e.status === 'paid') {
    lines.push('Payment confirmed.');
    if (e.entitlement !== 'active') lines.push('Course access is not active. Use /support.');
    else if (e.joined) lines.push('You have been admitted to the course chat.');
    else if (e.invited) lines.push('Your personal join link was sent in this chat. If it expired, send /access.');
    else lines.push('Your personal join link is being prepared and will arrive here.');
  } else {
    lines.push(`Status: ${e.status}. Use /support if this is unexpected.`);
  }
  return lines.join('\n');
}

/** Shown right after a questionnaire answer is recorded. */
export async function sourceRecorded(env: Env, from: string): Promise<BotReply> {
  const camp = await getCampaign(env.DB);
  const p = await ensureParticipant(env.DB, from);
  if (!camp) return 'Thank you.';
  return ['Thank you, your answer is recorded.', '', ...feeAndNext(env, camp, p), '', NEVER_PAY].join('\n');
}

// ---- Payment claim conversation: /pay -> provider -> reference -> payer digits (typed, never an attachment) ----
type Conversation = { step: 'claim_provider' | 'claim_reference' | 'claim_payer'; enrollment_id: string; provider: Provider | null; reference: string | null };

function conversation(db: D1Database, from: string) {
  return db.prepare('SELECT step, enrollment_id, provider, reference FROM bot_conversations WHERE telegram_user_id = ? AND expires_at > ?').bind(from, nowIso()).first<Conversation>();
}
function saveConversation(db: D1Database, from: string, c: Conversation) {
  return db
    .prepare(
      `INSERT INTO bot_conversations (telegram_user_id, step, enrollment_id, provider, reference, expires_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (telegram_user_id) DO UPDATE SET step = excluded.step, enrollment_id = excluded.enrollment_id, provider = excluded.provider, reference = excluded.reference, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    )
    .bind(from, c.step, c.enrollment_id, c.provider, c.reference, new Date(clock.now() + CONVERSATION_TTL_MS).toISOString(), nowIso())
    .run();
}
const endConversation = (db: D1Database, from: string) => db.prepare('DELETE FROM bot_conversations WHERE telegram_user_id = ?').bind(from).run();

const PROVIDER_KEYBOARD = { keyboard: [[{ text: 'CBE' }, { text: 'telebirr' }], [{ text: '/cancel' }]], one_time_keyboard: true, resize_keyboard: true };
const REFERENCE_HELP: Record<Provider, string> = {
  cbe: 'Type the CBE transaction reference from your receipt (it starts with FT).',
  telebirr: 'Type the telebirr transaction number from your SMS or receipt.',
};
export const ATTACHMENT_REPLY = 'I cannot read screenshots or PDFs sent here, and I do not download them. Please type the reference instead (send /pay to start). The reference is on your receipt or payment SMS.';

async function pay(env: Env, who: Who): Promise<BotReply> {
  const db = env.DB;
  const camp = await getCampaign(db);
  const p = await ensureParticipant(db, who.id);
  const e = await enrollmentOf(env, p.id);
  if (!e) return 'You are not registered yet. Send /register first.';
  if (e.status !== 'pending_payment') return status(env, who);
  if (!enrollmentOpen(env, camp)) return 'Payment submission is not open right now. Send /status later or use /support.';
  const open = await db.prepare(`SELECT 1 FROM payment_claims WHERE enrollment_id = ? AND status IN ('pending', 'review')`).bind(e.id).first();
  if (open) return `Your payment reference is already being verified.\n\n${await status(env, who)}`;
  await saveConversation(db, who.id, { step: 'claim_provider', enrollment_id: e.id, provider: null, reference: null });
  return { text: `Which service did you pay ${birr(e.price_minor)} with?`, reply_markup: PROVIDER_KEYBOARD };
}

async function cancel(env: Env, who: Who): Promise<BotReply> {
  await endConversation(env.DB, who.id);
  return { text: 'Stopped. Nothing was submitted. Send /status to see where you are.', reply_markup: REMOVE_KEYBOARD };
}

/** One typed answer in the claim conversation. The amount is always the enrollment's own fixed price. */
async function claimStep(env: Env, who: Who, c: Conversation, text: string): Promise<BotReply> {
  const db = env.DB;
  if (c.step === 'claim_provider') {
    const provider = ({ cbe: 'cbe', telebirr: 'telebirr' } as Record<string, Provider>)[text.trim().toLowerCase()];
    if (!provider) return { text: 'Please tap CBE or telebirr, or send /cancel.', reply_markup: PROVIDER_KEYBOARD };
    await saveConversation(db, who.id, { ...c, step: 'claim_reference', provider });
    return { text: REFERENCE_HELP[provider], reply_markup: REMOVE_KEYBOARD };
  }
  if (c.step === 'claim_reference') {
    const ref = normalizeReference(text);
    if (!ref || isUnresolvedReference(ref)) return `That does not look like a transaction reference. ${REFERENCE_HELP[c.provider!]} Or send /cancel.`;
    await saveConversation(db, who.id, { ...c, step: 'claim_payer', reference: ref });
    return 'Now type the last 4 digits of the account or phone number you paid from.';
  }
  const hint = normalizePayerHint(text);
  if (!hint || !/^\d{4}$/.test(text.trim())) return 'Please type exactly 4 digits: the end of the account or phone number you paid from. Or send /cancel.';
  const e = await db.prepare('SELECT id, status, price_minor FROM enrollments WHERE id = ?').bind(c.enrollment_id).first<{ id: string; status: string; price_minor: number }>();
  await endConversation(db, who.id);
  if (!e) return 'Your enrollment was not found. Send /status.';
  const r = await submitClaim(env, e, c.provider!, c.reference!, hint, `tg:${who.id}`);
  if ('error' in r) {
    const why: Record<string, string> = {
      claim_already_open: 'A payment reference is already being verified for you.',
      too_many_claims: 'Too many payment references were submitted for this enrollment. Please use /support.',
      invalid_reference: 'That reference is not valid. Send /pay to try again.',
      enrollment_paused: 'Enrollment is paused right now. Please try again later.',
    };
    return `${why[r.error] ?? 'Your payment could not be submitted.'}\n\n${await status(env, who)}`;
  }
  return [`Received: ${c.provider!.toUpperCase()} reference ${maskId(c.reference!)} for ${birr(e.price_minor)}.`, '', await status(env, who)].join('\n');
}

/** Free text: continue an open claim step, steer back to an open question, or point to the commands. */
export async function plainText(env: Env, who: Who, text: string): Promise<BotReply> {
  const c = await conversation(env.DB, who.id);
  if (c) return claimStep(env, who, c, text);
  if (await hasOpenPrompt(env.DB, who.id)) return 'Please tap one of the answers above, or send /start to see the question again.';
  return 'I only understand commands. Send /help to see them.';
}

type CustomerCommand = (env: Env, who: Who, args: string[]) => Promise<BotReply>;

const access: CustomerCommand = (env, who) => reissueInvite(env, who.id);
const statusCmd: CustomerCommand = (env, who) => status(env, who);
export const customerCommands: Record<string, CustomerCommand> = {
  start,
  masterclass: (env) => masterclass(env),
  register: (env, who) => register(env, who),
  pay: (env, who) => pay(env, who),
  status: statusCmd,
  payment: statusCmd,
  access,
  link: access,
  cancel: (env, who) => cancel(env, who),
  support: async (env) => supportText(env),
  help: async (env) => `${BRAND} masterclass bot.\n${CUSTOMER_HELP}\n\n${supportText(env)}`,
};

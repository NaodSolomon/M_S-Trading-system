// Customer-facing bot commands (private chat only). Informational: the bot never takes or requests payment
// and only ever shows the sender their own records. Price is decided server-side from the first-touch source
// (affiliate link or the questionnaire answer); the customer can never type an amount.
// Brand: M_S Trading (assets/branding/brand-info.md). Course text comes from configuration, never invented.
import { maskId } from '@mc/domain';
import { config, getCampaign, nowIso, type Campaign, type Env } from '../core.ts';
import { reissueInvite } from '../access/index.ts';
import { categoryOfRow, ensureParticipant, hasOpenPrompt, openPrompt, priceOf, QUESTION, recordFirstTouch, type ParticipantRow } from '../attribution/index.ts';

export const BRAND = 'M_S Trading';
const birr = (minor: number) => `${(minor / 100).toLocaleString('en-US')} ETB`;
const REF_PAYLOAD = /^ref_([A-Za-z0-9_-]{2,32})$/;

export type BotReply = string | { text: string; reply_markup?: unknown };

function pageUrl(env: Env, ref?: string | null) {
  const base = env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
  if (!base) return null;
  return ref ? `${base}/?ref=${encodeURIComponent(ref)}` : `${base}/`;
}

export function supportText(env: Env) {
  return env.SUPPORT_CONTACT
    ? `Support: ${env.SUPPORT_CONTACT}. Never share card numbers, PINs or one-time codes with anyone.`
    : `Support: contact ${BRAND} through the official channel where you found this masterclass. Never share card numbers, PINs or one-time codes with anyone.`;
}

export const CUSTOMER_HELP = [
  '/start: welcome and your enrollment fee',
  '/masterclass: about the masterclass',
  '/register: how to register',
  '/status or /payment: your enrollment and payment status',
  '/access or /link: a new personal join link if yours expired',
  '/support: how to get help',
].join('\n');

const NEVER_PAY = 'I never ask for payment, card details or codes in this chat.';

function feeLines(env: Env, camp: Campaign) {
  const n = config(env).influencerNames;
  return `Fee: ${birr(camp.direct_price_minor)}. Customers who came through ${n.influencer1} or ${n.influencer2} pay ${birr(camp.referral_price_minor)}.`;
}

function courseText(env: Env, camp: Campaign) {
  return [`${camp.name}`, env.COURSE_DESCRIPTION?.trim() || `Course details are shared by ${BRAND}.`];
}

async function affiliateCode(env: Env, camp: Campaign, p: ParticipantRow) {
  if (!p.attribution_affiliate_id) return null;
  return (await env.DB.prepare('SELECT code FROM affiliates WHERE id = ? AND campaign_id = ?').bind(p.attribution_affiliate_id, camp.id).first<{ code: string }>())?.code ?? null;
}

/** Registration steps with the participant's own price. */
async function registrationSteps(env: Env, camp: Campaign, p: ParticipantRow) {
  const open = config(env).paymentFlow && camp.status === 'active';
  const price = priceOf(env, camp, categoryOfRow(p));
  const discounted = price < camp.direct_price_minor;
  const lines = [`Your enrollment fee: ${birr(price)}${discounted ? ` (includes the ${birr(camp.direct_price_minor - price)} partner discount)` : ''}.`];
  if (!open) return [...lines, 'Enrollment is not open yet. I will be here when it opens.'];
  const url = pageUrl(env, await affiliateCode(env, camp, p));
  lines.push('', 'How to register:');
  lines.push(`1. Open the enrollment page${url ? `: ${url}` : ' (link provided by the organizer)'}`);
  lines.push('2. Confirm your Telegram account there. Use this same account: course access is issued only to it.');
  lines.push(`3. Pay using the instructions from ${BRAND}, then enter your payment reference on the page (you can pick your receipt screenshot or PDF to fill it in).`);
  lines.push('4. When the payment is verified, I send your personal join link here.');
  return lines;
}

async function askSource(env: Env, from: string, camp: Campaign, intro: string[]): Promise<BotReply> {
  const reply_markup = await openPrompt(env, from, camp.id);
  return { text: [...intro, QUESTION, '(Tap one answer. It decides your fee and cannot be changed later.)'].join('\n'), reply_markup };
}

async function start(env: Env, from: string, args: string[]): Promise<BotReply> {
  const db = env.DB;
  const camp = await getCampaign(db);
  const intro = [`Welcome to ${BRAND}.`, ''];
  if (!camp) return [...intro, 'No masterclass is open for registration right now.', '', CUSTOMER_HELP].join('\n');
  let p = await ensureParticipant(db, from);
  intro.push(...courseText(env, camp), '');
  // Flow A: a recognised Influencer 1 link fixes the source on first touch; no question is asked.
  const m = REF_PAYLOAD.exec(args[0] ?? '');
  if (m) {
    const aff = await db.prepare('SELECT id, code FROM affiliates WHERE campaign_id = ? AND code = ? AND active = 1').bind(camp.id, m[1]!.toUpperCase()).first<{ id: string; code: string }>();
    if (!aff) intro.push('That referral link is not valid, so no referral was recorded.', '');
    else if (await recordFirstTouch(db, p.id, 'influencer1', 'affiliate_link', aff.id)) {
      p = (await ensureParticipant(db, from))!;
      intro.push(`Referral code ${aff.code} recognised.`, '');
    } else if (p.attribution_affiliate_id !== aff.id) intro.push('Your first recorded source is kept; a later link does not change it.', '');
  }
  // Flow B: no source yet -> ask once.
  if (!p.acquisition_source) return askSource(env, from, camp, [...intro, feeLines(env, camp), '']);
  return [...intro, ...(await registrationSteps(env, camp, p)), '', CUSTOMER_HELP, '', NEVER_PAY].join('\n');
}

async function masterclass(env: Env): Promise<BotReply> {
  const camp = await getCampaign(env.DB);
  if (!camp) return 'No masterclass is open for registration right now.';
  const open = config(env).paymentFlow && camp.status === 'active';
  return [...courseText(env, camp), '', feeLines(env, camp), `Enrollment is ${open ? 'open' : 'not open yet'}. Send /register to begin.`, '', NEVER_PAY].join('\n');
}

async function register(env: Env, from: string): Promise<BotReply> {
  const db = env.DB;
  const camp = await getCampaign(db);
  if (!camp) return 'No masterclass is open for registration right now.';
  const p = await ensureParticipant(db, from);
  await db.prepare('UPDATE participants SET registration_started_at = COALESCE(registration_started_at, ?) WHERE id = ?').bind(nowIso(), p.id).run();
  const enrolled = await db.prepare('SELECT 1 FROM enrollments WHERE participant_id = ?').bind(p.id).first();
  if (enrolled) return `You are already registered. Send /status to see where your enrollment stands.`;
  if (!p.acquisition_source) return askSource(env, from, camp, ['One question before you register:']);
  return [...(await registrationSteps(env, camp, p)), '', NEVER_PAY].join('\n');
}

async function status(env: Env, from: string): Promise<BotReply> {
  const db = env.DB;
  const e = await db
    .prepare(
      `SELECT e.id, e.status, e.price_minor, t.status AS entitlement, c.direct_price_minor,
              EXISTS (SELECT 1 FROM invites i WHERE i.entitlement_id = t.id AND i.invite_link IS NOT NULL) AS invited,
              EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined
       FROM enrollments e JOIN participants p ON p.id = e.participant_id JOIN campaigns c ON c.id = e.campaign_id LEFT JOIN entitlements t ON t.enrollment_id = e.id
       WHERE p.telegram_user_id = ? ORDER BY e.created_at DESC LIMIT 1`,
    )
    .bind(from)
    .first<{ id: string; status: string; price_minor: number; direct_price_minor: number; entitlement: string | null; invited: number; joined: number }>();
  if (!e) return 'No enrollment is linked to this Telegram account yet. Send /register to see how to register.';
  const claim = await db
    .prepare('SELECT provider, reference_norm, status FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 1')
    .bind(e.id)
    .first<{ provider: string; reference_norm: string; status: string }>();
  const lines = [`Enrollment ${maskId(e.id)}: fee ${birr(e.price_minor)} (${e.price_minor < e.direct_price_minor ? 'partner discount' : 'regular'}).`];
  if (e.status === 'pending_payment') {
    const url = pageUrl(env);
    const cont = `Open the enrollment page${url ? ` (${url})` : ''} with this Telegram account to continue.`;
    if (!claim) lines.push(`Registration incomplete: no payment reference submitted yet. ${cont}`);
    else if (claim.status === 'rejected') lines.push(`Payment reference ${maskId(claim.reference_norm)} (${claim.provider.toUpperCase()}) was not accepted. Check it and submit it again. ${cont} Or use /support.`);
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
  return ['Thank you, your answer is recorded.', '', ...(await registrationSteps(env, camp, p)), '', NEVER_PAY].join('\n');
}

/** Free text: steer back to an open question (interrupted conversation) or to the command list. */
export async function plainText(env: Env, from: string): Promise<BotReply> {
  if (await hasOpenPrompt(env.DB, from)) return 'Please tap one of the answers above, or send /start to see the question again.';
  return 'I only understand commands. Send /help to see them.';
}

type CustomerCommand = (env: Env, from: string, args: string[]) => Promise<BotReply>;

const access: CustomerCommand = (env, from) => reissueInvite(env, from);
export const customerCommands: Record<string, CustomerCommand> = {
  start,
  masterclass: (env) => masterclass(env),
  register: (env, from) => register(env, from),
  status: (env, from) => status(env, from),
  payment: (env, from) => status(env, from),
  access,
  link: access,
  support: async (env) => supportText(env),
  help: async (env) => `${BRAND} masterclass bot.\n${CUSTOMER_HELP}\n\n${supportText(env)}`,
};

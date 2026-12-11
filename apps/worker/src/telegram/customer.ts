// Customer-facing bot commands (private chat only). Informational: the bot never takes or requests payment,
// never changes price or attribution (both are fixed server-side at web enrollment), and only ever shows the
// sender their own records. Brand: M_S Trading (assets/branding/brand-info.md).
import { maskId } from '@mc/domain';
import { config, getCampaign, type Env } from '../core.ts';
import { reissueInvite } from '../access/index.ts';

export const BRAND = 'M_S Trading';
const birr = (minor: number) => `${(minor / 100).toLocaleString('en-US')} ETB`;
const REF_PAYLOAD = /^ref_([A-Za-z0-9_-]{2,32})$/;

function pageUrl(env: Env, ref?: string) {
  const base = env.PUBLIC_BASE_URL?.replace(/\/+$/, '');
  if (!base) return null;
  return ref ? `${base}/?ref=${encodeURIComponent(ref)}` : `${base}/`;
}

export function supportText(env: Env) {
  return env.SUPPORT_CONTACT
    ? `Support: ${env.SUPPORT_CONTACT}. Never share card numbers, PINs or one-time codes with anyone.`
    : `Support: contact ${BRAND} through the official channel where you found this masterclass. Never share card numbers, PINs or one-time codes with anyone.`;
}

export const CUSTOMER_HELP = ['/start: masterclass information and how to register', '/status: your enrollment and payment status', '/link: a new personal join link if yours expired', '/support: how to get help'].join('\n');

async function start(env: Env, args: string[]) {
  const db = env.DB;
  const camp = await getCampaign(db);
  const open = config(env).paymentFlow && camp?.status === 'active';
  // Deep link t.me/<bot>?start=ref_CODE: only a recognised active code is passed on; the web enrollment
  // re-validates it and fixes the price server-side.
  const m = REF_PAYLOAD.exec(args[0] ?? '');
  const ref = m && camp ? await db.prepare('SELECT code FROM affiliates WHERE campaign_id = ? AND code = ? AND active = 1').bind(camp.id, m[1]!.toUpperCase()).first<{ code: string }>() : null;
  const url = pageUrl(env, ref?.code);
  const lines = [`Welcome to ${BRAND}.`, ''];
  if (!camp) return [...lines, 'No masterclass is open for registration right now.', '', CUSTOMER_HELP].join('\n');
  lines.push(`${camp.name}: enrollment is ${open ? 'open' : 'not open yet'}.`);
  lines.push(`Fee: ${birr(camp.direct_price_minor)} regular, ${birr(camp.referral_price_minor)} through an affiliate referral link.`);
  if (m) lines.push(ref ? `Referral code ${ref.code} recognised: the referral fee applies when you register through the link below.` : 'That referral link is not valid; the regular fee applies.');
  if (open) {
    lines.push('', 'How to register:');
    lines.push(`1. Open the enrollment page${url ? `: ${url}` : ' (link provided by the organizer)'}`);
    lines.push('2. Confirm your Telegram account there. Use this same account: course access is issued only to it.');
    lines.push(`3. Pay using the instructions from ${BRAND}, then enter your payment reference on the page.`);
    lines.push('4. When the payment is verified, I send your personal join link here.');
  }
  lines.push('', CUSTOMER_HELP, '', `I never ask for payment, card details or codes in this chat.`);
  return lines.join('\n');
}

async function status(env: Env, from: string) {
  const db = env.DB;
  const e = await db
    .prepare(
      `SELECT e.id, e.status, e.price_minor, e.affiliate_id, t.status AS entitlement,
              EXISTS (SELECT 1 FROM invites i WHERE i.entitlement_id = t.id AND i.invite_link IS NOT NULL) AS invited,
              EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined
       FROM enrollments e JOIN participants p ON p.id = e.participant_id LEFT JOIN entitlements t ON t.enrollment_id = e.id
       WHERE p.telegram_user_id = ? ORDER BY e.created_at DESC LIMIT 1`,
    )
    .bind(from)
    .first<{ id: string; status: string; price_minor: number; affiliate_id: string | null; entitlement: string | null; invited: number; joined: number }>();
  if (!e) return 'No enrollment is linked to this Telegram account yet. Send /start to see how to register.';
  const claim = await db
    .prepare('SELECT provider, reference_norm, status FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 1')
    .bind(e.id)
    .first<{ provider: string; reference_norm: string; status: string }>();
  const lines = [`Enrollment ${maskId(e.id)}: fee ${birr(e.price_minor)} (${e.affiliate_id ? 'referral' : 'regular'}).`];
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
    else if (e.invited) lines.push('Your personal join link was sent in this chat. If it expired, send /link.');
    else lines.push('Your personal join link is being prepared and will arrive here.');
  } else {
    lines.push(`Status: ${e.status}. Use /support if this is unexpected.`);
  }
  return lines.join('\n');
}

type CustomerCommand = (env: Env, from: string, args: string[]) => Promise<string>;

export const customerCommands: Record<string, CustomerCommand> = {
  start: (env, _from, args) => start(env, args),
  status: (env, from) => status(env, from),
  link: (env, from) => reissueInvite(env, from),
  support: async (env) => supportText(env),
  help: async (env) => `${BRAND} masterclass bot.\n${CUSTOMER_HELP}\n\n${supportText(env)}`,
};

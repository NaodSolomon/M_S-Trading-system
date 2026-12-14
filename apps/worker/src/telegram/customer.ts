// Customer-facing bot (private chat only): the whole enrollment journey, in English or Amharic (WO-065..077).
// Button-driven; every slash command is a shortcut to the same handler. The price is fixed server-side from the
// first-touch source and shown only after it is known (never both prices, never a hint that an answer changes the
// fee). Receipts are read by the separate processor as suggestions the customer confirms; nothing here approves a
// payment. All wording lives in messages.ts. Brand: M_S Trading; course text comes only from configuration.
import { isUnresolvedReference, maskId, normalizePayerHint, normalizeReference, parseEtbToMinor, type Provider } from '@mc/domain';
import { clock, config, getCampaign, nowIso, outboxStmt, randomId, type Campaign, type Env } from '../core.ts';
import { reissueInvite } from '../access/index.ts';
import { categoryOfRow, ensureParticipant, openPrompt, participantByTelegram, priceOf, recordFirstTouch, type ParticipantRow } from '../attribution/index.ts';
import { createEnrollment, enrollmentOpen, submitClaim, unusedKeyHash, type ClaimEvidence } from '../enrollment/service.ts';
import { attachmentOf, cancelReceiptJob, jobFields, outcomeOf, queueFlowNotice, queueReceipt, type ReceiptOutcome, type ReceiptResult } from '../receipts/index.ts';
import { birr, isLang, label, t, type ButtonKey, type Lang, type MessageKey, type Vars } from './messages.ts';
import { telegram } from './client.ts';

export const BRAND = 'M_S Trading';
const REF_PAYLOAD = /^ref_([A-Za-z0-9_-]{2,32})$/;
const FLOW_TTL_MS = 30 * 60_000;
const NAV_BUTTON_MAX_AGE_S = 7 * 86400; // menu and language buttons on older messages are refused (M37)

type Button = { text: string; callback_data: string } | { text: string; url: string };
export type BotReply = string | { text: string; reply_markup?: unknown; parse_mode?: 'HTML' };
export type Who = { id: string; name: string | null };
interface Ctx {
  env: Env;
  who: Who;
  lang: Lang;
}

/** English command list for the admin /help. Customers get the button menu (M48) instead. */
export const CUSTOMER_HELP = [
  '/start: welcome, fee and next step',
  '/masterclass: about the masterclass',
  '/register: register',
  '/pay: submit a receipt or payment reference',
  '/status: enrollment and payment status',
  '/access: a new personal invitation if the old one expired',
  '/cancel: stop the current step',
  '/support: how to get help',
  '/help: main menu',
  '/language: change language (English / Amharic)',
].join('\n');

// ---- Rendering ----
const nav = (lang: Lang, key: ButtonKey, action: string): Button => ({ text: label(lang, key), callback_data: `n:${action}` });
const flowBtn = (lang: Lang, key: ButtonKey, nonce: string, action: string): Button => ({ text: label(lang, key), callback_data: `f:${nonce}:${action}` });

function view(ctx: Ctx, parts: string | string[], rows: Button[][] = []): BotReply {
  const body = (Array.isArray(parts) ? parts : [parts]).filter(Boolean);
  if (config(ctx.env).liveTest) body.unshift(t(ctx.lang, 'test_notice'));
  return { text: body.join('\n\n'), parse_mode: 'HTML', ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) };
}
const msg = (ctx: Ctx, key: MessageKey, vars?: Vars) => t(ctx.lang, key, vars);
const menuRow = (ctx: Ctx) => [nav(ctx.lang, 'menu', 'menu')];
const supportRow = (ctx: Ctx) => [nav(ctx.lang, 'support', 'support')];
const cancelRow = (ctx: Ctx) => [nav(ctx.lang, 'cancel', 'cancel')];
const providerName = (p: string) => (p === 'cbe' ? 'CBE' : 'telebirr');

async function ctxOf(env: Env, who: Who, p?: ParticipantRow | null): Promise<Ctx> {
  const row = p ?? (await participantByTelegram(env.DB, who.id));
  return { env, who, lang: isLang(row?.language) ? row.language : 'en' };
}

function enrollmentOf(env: Env, tgId: string) {
  return env.DB.prepare(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`)
    .bind(tgId)
    .first<{ id: string; status: string; price_minor: number }>();
}

// ---- Entry, language, attribution ----
function languagePicker(env: Env, resume: 's' | 'b' | 'm'): BotReply {
  const ctx: Ctx = { env, who: { id: '', name: null }, lang: 'en' };
  // Equal prominence: one row, same style. Telegram's own language hint is deliberately not used to pre-select.
  return view(ctx, t('en', resume === 'm' ? 'language_choose' : 'welcome_language'), [[{ text: label('en', 'lang_am'), callback_data: `l:am:${resume}` }, { text: label('en', 'lang_en'), callback_data: `l:en:${resume}` }]]);
}

async function start(env: Env, who: Who, args: string[]): Promise<BotReply> {
  const db = env.DB;
  const camp = await getCampaign(db);
  let p = await ensureParticipant(db, who.id);
  let badLink = false;
  if (camp && args[0]) {
    // A valid Influencer 1 link is recorded on first touch, before the language step, so it can never be lost.
    const m = REF_PAYLOAD.exec(args[0]);
    const aff = m ? await db.prepare('SELECT id FROM affiliates WHERE campaign_id = ? AND code = ? AND active = 1').bind(camp.id, m[1]!.toUpperCase()).first<{ id: string }>() : null;
    if (aff) {
      if (await recordFirstTouch(db, p.id, 'influencer1', 'affiliate_link', aff.id)) p = await ensureParticipant(db, who.id);
    } else badLink = !p.acquisition_source;
  }
  if (!isLang(p.language)) return languagePicker(env, badLink ? 'b' : 's');
  return home(await ctxOf(env, who, p), { badLink });
}

/** Where the customer is now: question, fee, or enrollment status. Shared by /start, language change and Continue. */
async function home(ctx: Ctx, opts: { badLink?: boolean } = {}): Promise<BotReply> {
  const db = ctx.env.DB;
  const camp = await getCampaign(db);
  if (!camp) return view(ctx, msg(ctx, 'no_campaign'), [supportRow(ctx)]);
  if (await enrollmentOf(ctx.env, ctx.who.id)) return status(ctx);
  const p = await ensureParticipant(db, ctx.who.id);
  if (!p.acquisition_source) return askSource(ctx, camp, opts.badLink ? 'invalid_link' : 'direct_welcome');
  return feeView(ctx, camp, p);
}

/** The two-option questionnaire: no price, no discount, no warning (owner decision, both specifications). */
async function askSource(ctx: Ctx, camp: Campaign, key: MessageKey): Promise<BotReply> {
  const r = view(ctx, msg(ctx, key)) as { text: string; parse_mode: 'HTML' };
  return { ...r, reply_markup: await openPrompt(ctx.env, ctx.who.id, camp.id) };
}

function feeView(ctx: Ctx, camp: Campaign, p: ParticipantRow): BotReply {
  const fee = birr(priceOf(ctx.env, camp, categoryOfRow(p)));
  const affiliate = p.attribution_method === 'affiliate_link';
  const parts = [msg(ctx, affiliate ? 'affiliate_welcome' : 'fee', { fee })];
  if (!enrollmentOpen(ctx.env, camp)) parts.push(msg(ctx, 'registration_closed'));
  const rows = [[nav(ctx.lang, 'register', 'register'), nav(ctx.lang, 'about', 'about')]];
  if (affiliate) rows.push(supportRow(ctx));
  return view(ctx, parts, rows);
}

/** After a questionnaire answer (callback): the fee for that source and the next step. */
export async function sourceRecorded(env: Env, who: Who): Promise<{ toast: string; reply: BotReply }> {
  const ctx = await ctxOf(env, who);
  const camp = await getCampaign(env.DB);
  return { toast: msg(ctx, 'source_thanks'), reply: camp ? feeView(ctx, camp, await ensureParticipant(env.DB, who.id)) : view(ctx, msg(ctx, 'no_campaign')) };
}

/** Refused questionnaire presses (M37/M38/M42). */
export async function sourceRefused(env: Env, who: Who, reason: string): Promise<BotReply> {
  const ctx = await ctxOf(env, who);
  if (reason === 'invalid') return view(ctx, msg(ctx, 'inactive_button'), [menuRow(ctx)]);
  if (reason === 'expired_or_used') return view(ctx, msg(ctx, 'question_inactive'), [menuRow(ctx)]);
  if (reason === 'no_campaign') return view(ctx, msg(ctx, 'no_campaign'));
  return view(ctx, msg(ctx, 'answer_recorded'), [[nav(ctx.lang, 'continue', 'continue'), nav(ctx.lang, 'support', 'support')]]);
}

// ---- Menu, information ----
async function menuRows(ctx: Ctx): Promise<Button[][]> {
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  const L = ctx.lang;
  const rows: Button[][] = !e
    ? [[nav(L, 'register', 'register'), nav(L, 'about', 'about')]]
    : e.status === 'pending_payment'
      ? [[nav(L, 'receipt', 'receipt'), nav(L, 'status', 'status')], [nav(L, 'payinfo', 'payinfo')]]
      : [[nav(L, 'status', 'status'), nav(L, 'community', 'access')]];
  rows.push([nav(L, 'support', 'support'), nav(L, 'language', 'language')]);
  return rows;
}
const menu = async (ctx: Ctx) => view(ctx, msg(ctx, 'help'), await menuRows(ctx));

async function about(ctx: Ctx): Promise<BotReply> {
  const camp = await getCampaign(ctx.env.DB);
  if (!camp) return view(ctx, msg(ctx, 'no_campaign'));
  const desc = (ctx.lang === 'am' ? ctx.env.COURSE_DESCRIPTION_AM?.trim() : '') || ctx.env.COURSE_DESCRIPTION?.trim() || msg(ctx, 'course_fallback');
  return view(ctx, msg(ctx, 'about', { masterclass_title: camp.name, course_description: desc }), [[nav(ctx.lang, 'register', 'register'), nav(ctx.lang, 'menu', 'menu')]]);
}

function support(ctx: Ctx): BotReply {
  const contact = ctx.env.SUPPORT_CONTACT?.trim();
  return view(ctx, contact ? msg(ctx, 'support', { support_contact: contact }) : msg(ctx, 'support_fallback'), [menuRow(ctx)]);
}

async function paymentInfo(ctx: Ctx): Promise<BotReply> {
  if (!(await enrollmentOf(ctx.env, ctx.who.id))) return notRegistered(ctx);
  const text = (ctx.lang === 'am' ? ctx.env.PAYMENT_INSTRUCTIONS_AM?.trim() : '') || ctx.env.PAYMENT_INSTRUCTIONS?.trim() || msg(ctx, 'payment_info_fallback');
  return view(ctx, msg(ctx, 'payment_info', { payment_information: text }), [[nav(ctx.lang, 'receipt', 'receipt')], supportRow(ctx)]);
}

const notRegistered = (ctx: Ctx) => view(ctx, msg(ctx, 'not_registered'), [[nav(ctx.lang, 'register', 'register')], menuRow(ctx)]);

// ---- Registration and status ----
async function register(ctx: Ctx): Promise<BotReply> {
  const db = ctx.env.DB;
  const camp = await getCampaign(db);
  if (!camp) return view(ctx, msg(ctx, 'no_campaign'), [supportRow(ctx)]);
  const p = await ensureParticipant(db, ctx.who.id);
  await db.prepare('UPDATE participants SET registration_started_at = COALESCE(registration_started_at, ?), display_name = COALESCE(display_name, ?) WHERE id = ?').bind(nowIso(), ctx.who.name, p.id).run();
  if (await enrollmentOf(ctx.env, ctx.who.id)) return status(ctx);
  if (!p.acquisition_source) return askSource(ctx, camp, 'register_needs_source');
  if (!enrollmentOpen(ctx.env, camp)) return view(ctx, msg(ctx, 'registration_closed'), [menuRow(ctx)]);
  const made = await createEnrollment(ctx.env, camp, p, await unusedKeyHash(), `tg:${ctx.who.id}`);
  if ('error' in made) return askSource(ctx, camp, 'register_needs_source');
  return registeredView(ctx, (await enrollmentOf(ctx.env, ctx.who.id))!);
}

const registeredView = (ctx: Ctx, e: { id: string; price_minor: number }) =>
  view(ctx, msg(ctx, 'registered', { masked_enrollment_id: maskId(e.id), fee: birr(e.price_minor) }), [[nav(ctx.lang, 'payinfo', 'payinfo'), nav(ctx.lang, 'receipt', 'receipt')], supportRow(ctx)]);

async function status(ctx: Ctx): Promise<BotReply> {
  const db = ctx.env.DB;
  const L = ctx.lang;
  const e = await db
    .prepare(
      `SELECT e.id, e.status, e.price_minor, t.status AS entitlement,
              EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined,
              (SELECT invite_link FROM invites i WHERE i.entitlement_id = t.id AND i.status = 'active' AND i.expires_at > ? AND i.invite_link IS NOT NULL ORDER BY created_at DESC LIMIT 1) AS link,
              EXISTS (SELECT 1 FROM invites i WHERE i.entitlement_id = t.id AND i.invite_link IS NOT NULL) AS invited
       FROM enrollments e JOIN participants p ON p.id = e.participant_id LEFT JOIN entitlements t ON t.enrollment_id = e.id
       WHERE p.telegram_user_id = ? ORDER BY e.created_at DESC LIMIT 1`,
    )
    .bind(nowIso(), ctx.who.id)
    .first<{ id: string; status: string; price_minor: number; entitlement: string | null; joined: number; link: string | null; invited: number }>();
  if (!e) return notRegistered(ctx);
  if (e.status === 'pending_payment') {
    const claim = await db.prepare('SELECT status FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 1').bind(e.id).first<{ status: string }>();
    if (!claim) return registeredView(ctx, e);
    if (claim.status === 'rejected') return view(ctx, msg(ctx, 'claim_rejected'), [[nav(L, 'receipt_again', 'receipt')], supportRow(ctx)]);
    // Receipt received / recognised is never "verified": pending claims wait for an independent credit or review.
    return view(ctx, msg(ctx, claim.status === 'review' ? 'status_review' : 'status_awaiting_credit'), [[nav(L, 'status', 'status'), nav(L, 'support', 'support')]]);
  }
  if (e.status !== 'paid' || e.entitlement !== 'active') return view(ctx, msg(ctx, 'access_inactive'), [supportRow(ctx)]);
  if (e.joined) return view(ctx, msg(ctx, 'admitted'), [[nav(L, 'my_enrollment', 'status'), nav(L, 'help', 'menu')], supportRow(ctx)]);
  if (e.link) return view(ctx, msg(ctx, 'invite_sent'), [[{ text: label(L, 'join'), url: e.link }], supportRow(ctx)]);
  if (e.invited) return view(ctx, msg(ctx, 'invite_expired'), [[nav(L, 'new_invite', 'access')], supportRow(ctx)]);
  return view(ctx, msg(ctx, 'invite_preparing'), [[nav(L, 'status', 'status')], supportRow(ctx)]);
}

async function access(ctx: Ctx): Promise<BotReply> {
  const r = await reissueInvite(ctx.env, ctx.who.id);
  if (r === 'queued') return view(ctx, msg(ctx, 'invite_on_way'), [[nav(ctx.lang, 'status', 'status')]]);
  if (r === 'recent') return view(ctx, msg(ctx, 'invite_recent'), [supportRow(ctx)]);
  return status(ctx); // joined, not paid or not active: the status explains which
}

// ---- Payment claim flow: provider -> receipt (or typed reference) -> confirm -> payer digits -> claim ----
interface Flow {
  step: 'claim_provider' | 'claim_receipt' | 'claim_processing' | 'claim_confirm' | 'claim_reference' | 'claim_payer' | 'claim_edit_reference' | 'claim_edit_amount';
  nonce: string;
  enrollment_id: string;
  provider: Provider | null;
  reference: string | null;
  amount_minor: number | null;
  payer_hint: string | null;
  job_id: string | null;
  origin: 'manual' | 'receipt';
}

const getFlow = (db: D1Database, tgId: string) =>
  db.prepare('SELECT step, nonce, enrollment_id, provider, reference, amount_minor, payer_hint, job_id, origin FROM bot_flows WHERE telegram_user_id = ? AND expires_at > ?').bind(tgId, nowIso()).first<Flow>();

/** Saves the step with a fresh nonce: buttons of any earlier step stop working. */
async function saveFlow(db: D1Database, tgId: string, f: Omit<Flow, 'nonce'> & { nonce?: string }): Promise<Flow> {
  const nonce = randomId('', 10);
  await db
    .prepare(
      `INSERT INTO bot_flows (telegram_user_id, step, nonce, enrollment_id, provider, reference, amount_minor, payer_hint, job_id, origin, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (telegram_user_id) DO UPDATE SET step = excluded.step, nonce = excluded.nonce, enrollment_id = excluded.enrollment_id, provider = excluded.provider,
         reference = excluded.reference, amount_minor = excluded.amount_minor, payer_hint = excluded.payer_hint, job_id = excluded.job_id, origin = excluded.origin,
         expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    )
    .bind(tgId, f.step, nonce, f.enrollment_id, f.provider, f.reference, f.amount_minor, f.payer_hint, f.job_id, f.origin, new Date(clock.now() + FLOW_TTL_MS).toISOString(), nowIso())
    .run();
  return { ...f, nonce };
}
const endFlow = (db: D1Database, tgId: string) => db.prepare('DELETE FROM bot_flows WHERE telegram_user_id = ?').bind(tgId).run();

const providerRows = (ctx: Ctx, f: Flow): Button[][] => [
  [
    { text: 'CBE', callback_data: `f:${f.nonce}:cbe` },
    { text: 'telebirr', callback_data: `f:${f.nonce}:tb` },
  ],
  cancelRow(ctx),
];

async function pay(ctx: Ctx): Promise<BotReply> {
  const db = ctx.env.DB;
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  if (!e) return notRegistered(ctx);
  if (e.status !== 'pending_payment') return status(ctx);
  if (!enrollmentOpen(ctx.env, await getCampaign(db))) return view(ctx, msg(ctx, 'registration_closed'), [menuRow(ctx)]);
  if (await db.prepare(`SELECT 1 FROM payment_claims WHERE enrollment_id = ? AND status IN ('pending', 'review')`).bind(e.id).first())
    return view(ctx, msg(ctx, 'claim_open'), [[nav(ctx.lang, 'status', 'status')]]);
  if ((await getFlow(db, ctx.who.id))?.step === 'claim_processing') return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
  const f = await saveFlow(db, ctx.who.id, { step: 'claim_provider', enrollment_id: e.id, provider: null, reference: null, amount_minor: null, payer_hint: null, job_id: null, origin: 'manual' });
  return view(ctx, msg(ctx, 'choose_provider'), providerRows(ctx, f));
}

const receiptPrompt = (ctx: Ctx, f: Flow) => view(ctx, msg(ctx, 'send_receipt'), [[flowBtn(ctx.lang, 'manual', f.nonce, 'man')], cancelRow(ctx)]);
const referencePrompt = (ctx: Ctx, f: Flow) => view(ctx, msg(ctx, f.provider === 'cbe' ? 'enter_reference_cbe' : 'enter_reference_telebirr'), [cancelRow(ctx)]);
const payerPrompt = (ctx: Ctx) => view(ctx, msg(ctx, 'enter_payer'), [cancelRow(ctx)]);
const receiptRetry = (ctx: Ctx, f: Flow, key: MessageKey, retry: ButtonKey) =>
  view(ctx, msg(ctx, key), [[flowBtn(ctx.lang, retry, f.nonce, 'again'), flowBtn(ctx.lang, 'manual', f.nonce, 'man')]]);

const STATUS_KEYS: Record<string, MessageKey> = {
  completed: 'status_completed',
  complete: 'status_completed',
  successful: 'status_successful',
  success: 'status_successful',
  pending: 'status_pending',
  failed: 'status_failed',
  reversed: 'status_reversed',
  cancelled: 'status_cancelled',
  canceled: 'status_cancelled',
  declined: 'status_declined',
};

/** The enrollment fee as an example amount, so a 3,300 ETB customer is never shown 3,000 (and vice versa). */
async function amountPrompt(ctx: Ctx, f: Flow, key: 'enter_amount' | 'invalid_amount'): Promise<BotReply> {
  const e = await ctx.env.DB.prepare('SELECT price_minor FROM enrollments WHERE id = ?').bind(f.enrollment_id).first<{ price_minor: number }>();
  return view(ctx, msg(ctx, key, { fee: birr(e?.price_minor ?? 0) }), [cancelRow(ctx)]);
}

async function confirmView(ctx: Ctx, f: Flow): Promise<BotReply> {
  const extra = await jobFields(ctx.env.DB, f.job_id);
  const status = extra?.status && STATUS_KEYS[extra.status];
  const lines = [
    // Only while the shown reference is still the one the reader flagged (an edited reference is the customer's own).
    extra?.uncertain && extra.reference === f.reference ? msg(ctx, 'reference_check') : '',
    f.payer_hint ? msg(ctx, 'field_paid_from', { suffix: f.payer_hint }) : '',
    extra?.occurredAt ? msg(ctx, 'field_date', { date: extra.occurredAt }) : '',
    status ? msg(ctx, 'field_status', { status: msg(ctx, status) }) : '',
  ].filter(Boolean);
  const text = msg(ctx, 'receipt_found', { provider: providerName(f.provider!), reference: f.reference!, principal_amount: birr(f.amount_minor!), other_fields: { raw: lines.join('\n') } });
  return view(ctx, text, [[flowBtn(ctx.lang, 'confirm', f.nonce, 'ok'), flowBtn(ctx.lang, 'edit', f.nonce, 'edit')], [flowBtn(ctx.lang, 'another', f.nonce, 'again')]]);
}

/** The prompt for the step the customer is on (after a language change or "Continue"), with fresh buttons. */
async function flowPrompt(ctx: Ctx, f: Flow): Promise<BotReply> {
  const fresh = await saveFlow(ctx.env.DB, ctx.who.id, f);
  switch (f.step) {
    case 'claim_provider':
      return view(ctx, msg(ctx, 'choose_provider'), providerRows(ctx, fresh));
    case 'claim_receipt':
      return receiptPrompt(ctx, fresh);
    case 'claim_processing':
      return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
    case 'claim_confirm':
      return confirmView(ctx, fresh);
    case 'claim_payer':
      return payerPrompt(ctx);
    case 'claim_edit_amount':
      return amountPrompt(ctx, fresh, 'enter_amount');
    default:
      return referencePrompt(ctx, fresh);
  }
}

const FLOW_ACTIONS: Record<Flow['step'], string[]> = {
  claim_provider: ['cbe', 'tb'],
  claim_receipt: ['man', 'again'],
  claim_processing: [],
  claim_confirm: ['ok', 'edit', 'eref', 'eamt', 'again'],
  claim_reference: ['man'],
  claim_edit_reference: ['man'],
  claim_edit_amount: [],
  claim_payer: ['pay4'],
};

/** A flow button press: valid only with the current step's nonce, for an action that step allows. */
async function flowAction(ctx: Ctx, nonce: string, action: string): Promise<BotReply> {
  const db = ctx.env.DB;
  const f = await getFlow(db, ctx.who.id);
  if (!f || f.nonce !== nonce || !FLOW_ACTIONS[f.step].includes(action)) return view(ctx, msg(ctx, 'question_inactive'), [menuRow(ctx)]);
  const L = ctx.lang;
  switch (action) {
    case 'cbe':
    case 'tb':
      return receiptPrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_receipt', provider: action === 'cbe' ? 'cbe' : 'telebirr' }));
    case 'again':
      return receiptPrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_receipt', reference: null, amount_minor: null, payer_hint: null, job_id: null, origin: 'manual' }));
    case 'man':
      return referencePrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: f.step === 'claim_edit_reference' ? f.step : 'claim_reference' }));
    case 'pay4':
      await saveFlow(db, ctx.who.id, f);
      return payerPrompt(ctx);
    case 'edit': {
      const n = await saveFlow(db, ctx.who.id, f);
      return view(ctx, msg(ctx, 'edit_which'), [
        [flowBtn(L, 'field_reference', n.nonce, 'eref'), flowBtn(L, 'field_amount', n.nonce, 'eamt')],
        [flowBtn(L, 'another', n.nonce, 'again'), nav(L, 'cancel', 'cancel')],
      ]);
    }
    case 'eref':
      return referencePrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_edit_reference' }));
    case 'eamt':
      return amountPrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_edit_amount' }), 'enter_amount');
    default:
      return confirm(ctx, f);
  }
}

/** Customer confirmed the receipt details. The receipt amount must equal the fee; the claim amount is always the fee. */
async function confirm(ctx: Ctx, f: Flow): Promise<BotReply> {
  const db = ctx.env.DB;
  const e = await db.prepare('SELECT price_minor FROM enrollments WHERE id = ?').bind(f.enrollment_id).first<{ price_minor: number }>();
  if (!e) return status(ctx);
  if (f.amount_minor !== e.price_minor) {
    const n = await saveFlow(db, ctx.who.id, f);
    return view(ctx, msg(ctx, 'amount_mismatch', { principal_amount: birr(f.amount_minor ?? 0), fee: birr(e.price_minor) }), [
      [flowBtn(ctx.lang, 'edit', n.nonce, 'edit'), flowBtn(ctx.lang, 'another', n.nonce, 'again')],
      supportRow(ctx),
    ]);
  }
  if (!f.payer_hint) {
    await saveFlow(db, ctx.who.id, { ...f, step: 'claim_payer' });
    return payerPrompt(ctx);
  }
  return submit(ctx, f, f.payer_hint);
}

/** The canonical claim (same service as before). The flow ends first, so a repeated Confirm finds no flow (M38). */
async function submit(ctx: Ctx, f: Flow, payerHint: string): Promise<BotReply> {
  const db = ctx.env.DB;
  const e = await db.prepare('SELECT id, status, price_minor FROM enrollments WHERE id = ?').bind(f.enrollment_id).first<{ id: string; status: string; price_minor: number }>();
  const evidence = await claimEvidence(db, f, payerHint);
  await endFlow(db, ctx.who.id);
  if (!e) return status(ctx);
  const r = await submitClaim(ctx.env, e, f.provider!, f.reference!, payerHint, `tg:${ctx.who.id}`, evidence);
  if ('error' in r) {
    if (r.error === 'claim_already_open') return view(ctx, msg(ctx, 'claim_open'), [[nav(ctx.lang, 'status', 'status')]]);
    if (r.error === 'too_many_claims') return view(ctx, msg(ctx, 'too_many_claims'), [supportRow(ctx)]);
    if (r.error === 'invalid_reference') return view(ctx, msg(ctx, 'invalid_reference'), [[nav(ctx.lang, 'try_again', 'receipt')], supportRow(ctx)]);
    if (r.error === 'enrollment_paused') return view(ctx, msg(ctx, 'registration_closed'), [menuRow(ctx)]);
    return view(ctx, msg(ctx, 'claim_failed'), [supportRow(ctx)]);
  }
  return view(ctx, msg(ctx, 'claim_received', { claim_amount: birr(e.price_minor), masked_reference: maskId(f.reference!) }), [[nav(ctx.lang, 'status', 'status'), nav(ctx.lang, 'support', 'support')]]);
}

/**
 * What the receipt said next to what the customer confirmed (AUD-01). Read values come from the job result, never from
 * the order: a missing value stays null. declared = the amount the customer confirmed on the details screen (the read
 * value or their own edit); null when they only typed a reference.
 */
async function claimEvidence(db: D1Database, f: Flow, payerHint: string): Promise<ClaimEvidence> {
  const read = await jobFields(db, f.job_id);
  const edited = read
    ? [read.reference && read.reference !== f.reference && 'reference', read.amountMinor && read.amountMinor !== f.amount_minor && 'amount', read.payerSuffix && read.payerSuffix !== payerHint && 'payer'].filter(Boolean)
    : [];
  return {
    entryMethod: f.origin === 'manual' ? 'manual' : read?.reference && read.amountMinor && !read.conflict ? 'receipt' : 'receipt_partial',
    receiptJobId: read ? f.job_id : null,
    receiptAmountMinor: read?.amountMinor ?? null,
    declaredAmountMinor: f.origin === 'receipt' ? f.amount_minor : null,
    receiptReference: read?.reference ?? null,
    receiptReceiverSuffix: read?.receiverSuffix ?? null,
    receiptStatus: read?.status ?? null,
    editedFields: f.origin === 'receipt' && edited.length ? edited.join(',') : null,
  };
}

/** Typed text inside a flow step. */
async function flowText(ctx: Ctx, f: Flow, text: string): Promise<BotReply> {
  const db = ctx.env.DB;
  const raw = text.trim();
  switch (f.step) {
    case 'claim_provider': {
      const provider = ({ cbe: 'cbe', telebirr: 'telebirr' } as Record<string, Provider>)[raw.toLowerCase()];
      if (!provider) return flowPrompt(ctx, f);
      return receiptPrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_receipt', provider }));
    }
    case 'claim_receipt':
    case 'claim_reference':
    case 'claim_edit_reference': {
      const ref = normalizeReference(raw);
      if (!ref || isUnresolvedReference(ref)) {
        const n = await saveFlow(db, ctx.who.id, { ...f, step: f.step === 'claim_edit_reference' ? f.step : 'claim_reference' });
        return view(ctx, msg(ctx, 'invalid_reference'), [[flowBtn(ctx.lang, 'try_again', n.nonce, 'man')], supportRow(ctx)]);
      }
      if (f.step === 'claim_edit_reference') return confirmView(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_confirm', reference: ref }));
      // The job id stays: what a sent receipt said is still recorded with the claim (AUD-01). The typed reference wins.
      await saveFlow(db, ctx.who.id, { ...f, step: 'claim_payer', reference: ref, origin: 'manual', amount_minor: null, payer_hint: null });
      return payerPrompt(ctx);
    }
    case 'claim_edit_amount': {
      const minor = parseEtbToMinor(raw.replace(/\s*(?:ETB|birr|ብር)\s*$/i, ''));
      if (!minor) return amountPrompt(ctx, f, 'invalid_amount');
      return confirmView(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_confirm', amount_minor: minor }));
    }
    case 'claim_payer': {
      const hint = /^\d{4}$/.test(raw) ? normalizePayerHint(raw) : null;
      if (hint) return submit(ctx, f, hint);
      const n = await saveFlow(db, ctx.who.id, f);
      return view(ctx, msg(ctx, 'invalid_payer'), [[flowBtn(ctx.lang, 'try_again', n.nonce, 'pay4'), nav(ctx.lang, 'cancel', 'cancel')]]);
    }
    default:
      return flowPrompt(ctx, f);
  }
}

async function cancel(ctx: Ctx): Promise<BotReply> {
  const f = await getFlow(ctx.env.DB, ctx.who.id);
  if (f?.job_id) await cancelReceiptJob(ctx.env.DB, f.job_id);
  await endFlow(ctx.env.DB, ctx.who.id);
  return view(ctx, msg(ctx, 'cancelled'), [[nav(ctx.lang, 'status', 'status'), nav(ctx.lang, 'menu', 'menu')]]);
}

// ---- Native receipts ----
/** A photo or document from the customer. Only accepted inside the claim flow, after the provider is chosen. */
export async function attachment(env: Env, who: Who, m: Parameters<typeof attachmentOf>[0]): Promise<BotReply> {
  const ctx = await ctxOf(env, who);
  const db = env.DB;
  const f = await getFlow(db, who.id);
  if (!f) {
    const e = await enrollmentOf(env, who.id);
    if (e?.status === 'pending_payment') return view(ctx, msg(ctx, 'receipt_not_expected'), [[nav(ctx.lang, 'receipt', 'receipt')]]);
    return view(ctx, msg(ctx, 'not_understood'), await menuRows(ctx));
  }
  if (f.step === 'claim_processing') return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
  if (f.step === 'claim_provider') return flowPrompt(ctx, f);
  const q = await queueReceipt(env, who.id, f.enrollment_id, f.provider!, attachmentOf(m)!);
  const base = { ...f, reference: null, amount_minor: null, payer_hint: null, origin: 'manual' as const };
  if (q.status === 'queued') {
    await saveFlow(db, who.id, { ...base, step: 'claim_processing', job_id: q.jobId });
    return view(ctx, msg(ctx, 'receipt_received'), [cancelRow(ctx)]);
  }
  if (q.status === 'busy') return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
  if (q.status === 'duplicate') {
    const fields = await jobFields(db, q.jobId);
    return applyOutcome(ctx, { ...base, job_id: q.jobId }, fields ? outcomeOf({ ok: true, fields }) : 'unreadable', fields);
  }
  const n = await saveFlow(db, who.id, { ...base, step: 'claim_receipt', job_id: null });
  if (q.status === 'rate_limited') return view(ctx, msg(ctx, 'too_many_receipts'), [[flowBtn(ctx.lang, 'manual', n.nonce, 'man')]]);
  return q.status === 'unsupported' ? receiptRetry(ctx, n, 'file_unsupported', 'another') : receiptRetry(ctx, n, 'processing_unavailable', 'try_again');
}

/** Moves the flow to the step a finished receipt leads to and returns that step's message. */
async function applyOutcome(ctx: Ctx, f: Flow, outcome: ReceiptOutcome, fields: { provider?: Provider; reference?: string; amountMinor?: number; payerSuffix?: string; conflict?: boolean } | null): Promise<BotReply> {
  const db = ctx.env.DB;
  // AUD-10: a partial read keeps what was found and asks only for the missing reference or amount; the details screen
  // follows. Conflicting readings still go to "another receipt or manual entry".
  if (outcome === 'unreadable' && fields && !fields.conflict && (fields.reference || fields.amountMinor)) {
    const n = await saveFlow(db, ctx.who.id, {
      ...f,
      step: fields.reference ? 'claim_edit_amount' : 'claim_edit_reference',
      provider: fields.provider ?? f.provider,
      reference: fields.reference ?? null,
      amount_minor: fields.amountMinor ?? null,
      payer_hint: fields.payerSuffix ?? null,
      origin: 'receipt',
    });
    return fields.reference ? amountPrompt(ctx, n, 'enter_amount') : referencePrompt(ctx, n);
  }
  if (outcome === 'found' && fields) {
    // The provider printed on the receipt wins over the tapped one (a mis-tap would otherwise never match).
    const n = await saveFlow(db, ctx.who.id, {
      ...f,
      step: 'claim_confirm',
      provider: fields.provider ?? f.provider,
      reference: fields.reference!,
      amount_minor: fields.amountMinor!,
      payer_hint: fields.payerSuffix ?? null,
      origin: 'receipt',
    });
    return confirmView(ctx, n);
  }
  const n = await saveFlow(db, ctx.who.id, { ...f, step: 'claim_receipt', reference: null, amount_minor: null, payer_hint: null });
  if (outcome === 'unsupported') return receiptRetry(ctx, n, 'file_unsupported', 'another');
  if (outcome === 'unavailable') return receiptRetry(ctx, n, 'processing_unavailable', 'try_again');
  return receiptRetry(ctx, n, 'receipt_unreadable', 'another');
}

/** Called by the receipts module when a job finishes: queues the next-step message (rendered at delivery). */
export async function onReceiptFinished(env: Env, tgId: string, jobId: string) {
  const f = await getFlow(env.DB, tgId);
  if (!f || f.job_id !== jobId || f.step !== 'claim_processing') return; // cancelled, expired or superseded: stay silent
  await queueFlowNotice(env.DB, tgId, jobId).run();
}

/** Outbox renderer for queued customer messages; null = nothing to send any more (the customer moved on). */
export async function renderNotice(env: Env, chatId: string, p: { view?: string; jobId?: string }): Promise<BotReply | null> {
  const ctx = await ctxOf(env, { id: chatId, name: null });
  if (p.view === 'claim_rejected') return view(ctx, msg(ctx, 'claim_rejected'), [[nav(ctx.lang, 'receipt_again', 'receipt')], supportRow(ctx)]);
  if (!p.jobId) return null;
  const f = await getFlow(env.DB, chatId);
  if (!f || f.job_id !== p.jobId || f.step !== 'claim_processing') return null;
  const job = await env.DB.prepare('SELECT status, result, error FROM receipt_jobs WHERE id = ?').bind(p.jobId).first<{ status: string; result: string | null; error: string | null }>();
  if (!job || !['done', 'failed'].includes(job.status)) return null;
  const r = (job.status === 'done' ? { ok: true, fields: JSON.parse(job.result ?? '{}') } : { ok: false, error: job.error ?? 'internal' }) as ReceiptResult;
  return applyOutcome(ctx, f, outcomeOf(r), r.ok ? r.fields : null);
}

/** Sends one reply; the caller decides whether a failure matters. */
export async function sendReply(env: Env, chatId: string, r: BotReply) {
  const { text, reply_markup, parse_mode } = typeof r === 'string' ? { text: r, reply_markup: undefined, parse_mode: undefined } : r;
  await telegram(env)('sendMessage', { chat_id: chatId, text: text.slice(0, 4000), link_preview_options: { is_disabled: true }, ...(parse_mode ? { parse_mode } : {}), ...(reply_markup ? { reply_markup } : {}) });
}

/** Queues N07 for a rejected claim (outbox, rendered at delivery in the customer's language). */
export const queueRejectionNotice = (db: D1Database, tgId: string, claimId: string) => outboxStmt(db, 'customer', `rejected:${claimId}`, { chatId: tgId, view: 'claim_rejected' });

// ---- Free text, buttons, commands ----
export async function plainText(env: Env, who: Who, text: string): Promise<BotReply> {
  const ctx = await ctxOf(env, who);
  const f = await getFlow(env.DB, who.id);
  if (f) return flowText(ctx, f, text);
  // Interrupted before answering the question: ask it again (fresh buttons) instead of a dead end.
  const p = await participantByTelegram(env.DB, who.id);
  const camp = await getCampaign(env.DB);
  if (camp && p && !p.acquisition_source && !(await enrollmentOf(env, who.id))) {
    const { reply_markup } = (await askSource(ctx, camp, 'direct_welcome')) as { reply_markup: unknown };
    const question = msg(ctx, 'direct_welcome').split('\n\n').at(-1)!; // M07's question line, without the welcome header
    return { ...(view(ctx, [msg(ctx, 'not_understood'), question]) as { text: string; parse_mode: 'HTML' }), reply_markup };
  }
  return view(ctx, msg(ctx, 'not_understood'), await menuRows(ctx));
}

export async function forwarded(env: Env, who: Who): Promise<BotReply> {
  const ctx = await ctxOf(env, who);
  return view(ctx, msg(ctx, 'forwarded'), [menuRow(ctx)]);
}

export async function unknownCommand(env: Env, who: Who): Promise<BotReply> {
  const ctx = await ctxOf(env, who);
  return view(ctx, msg(ctx, 'not_understood'), await menuRows(ctx));
}

type Handler = (ctx: Ctx) => Promise<BotReply> | BotReply;
const NAV: Record<string, Handler> = {
  register,
  about,
  support,
  payinfo: paymentInfo,
  receipt: pay,
  status,
  access,
  menu,
  cancel,
  continue: (ctx) => home(ctx),
  language: (ctx) => languagePicker(ctx.env, 'm'),
};

/**
 * Inline button presses (customer side). Callback data is untrusted: only these exact shapes are accepted, menu and
 * language buttons expire with their message, and flow buttons need the current step's nonce. The caller has already
 * checked the press comes from the chat owner in a private chat.
 */
export async function customerCallback(env: Env, who: Who, data: string, messageDate: number | undefined): Promise<BotReply> {
  const fresh = !!messageDate && clock.now() / 1000 - messageDate <= NAV_BUTTON_MAX_AGE_S;
  const lang = /^l:(en|am):([sbm])$/.exec(data);
  if (lang && fresh) {
    const p = await ensureParticipant(env.DB, who.id);
    const firstTime = !isLang(p.language);
    await env.DB.prepare('UPDATE participants SET language = ? WHERE id = ?').bind(lang[1], p.id).run();
    const ctx: Ctx = { env, who, lang: lang[1] as Lang };
    const f = await getFlow(env.DB, who.id);
    const next = (f ? await flowPrompt(ctx, f) : await home(ctx, { badLink: lang[2] === 'b' && firstTime })) as { text: string };
    return firstTime && lang[2] !== 'm' ? next : { ...next, text: `${msg(ctx, 'language_updated')}\n\n${next.text}` };
  }
  const ctx = await ctxOf(env, who);
  const n = /^n:([a-z]{2,12})$/.exec(data);
  if (n && fresh && Object.hasOwn(NAV, n[1]!)) return NAV[n[1]!]!(ctx);
  const f = /^f:([a-z0-9]{10}):([a-z0-9]{2,6})$/.exec(data);
  if (f) return flowAction(ctx, f[1]!, f[2]!);
  return view(ctx, msg(ctx, 'inactive_button'), [menuRow(ctx)]);
}

type CustomerCommand = (env: Env, who: Who, args: string[]) => Promise<BotReply>;
const viaCtx =
  (h: Handler): CustomerCommand =>
  async (env, who) =>
    h(await ctxOf(env, who));
export const customerCommands: Record<string, CustomerCommand> = {
  start,
  masterclass: viaCtx(about),
  register: viaCtx(register),
  pay: viaCtx(pay),
  status: viaCtx(status),
  payment: viaCtx(status),
  access: viaCtx(access),
  link: viaCtx(access),
  cancel: viaCtx(cancel),
  support: viaCtx(support),
  help: viaCtx(menu),
  language: async (env) => languagePicker(env, 'm'),
};

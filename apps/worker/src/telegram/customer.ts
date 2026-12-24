// Customer-facing bot (private chat only): the whole enrollment journey, in English or Amharic, worded exactly as the
// founder's final EN-01..EN-55 conversation (MC-INTEGRATION-007B). Button-driven; every slash command is a shortcut to
// the same handler. The price is fixed server-side from the first-touch source and shown only after it is known (never
// both prices). Receipts are read by the separate processor only to find the transaction reference; nothing read is
// shown back for confirmation, and nothing here approves a payment. All wording lives in messages.ts.
import { AsyncLocalStorage } from 'node:async_hooks';
import { isUnresolvedReference, maskId, normalizeReference, type Provider } from '@mc/domain';
import { clock, config, getCampaign, getSetting, nowIso, outboxStmt, randomId, setSetting, type Campaign, type Env, type Guard } from '../core.ts';
import { customerInvite, type CustomerInvite } from '../access/index.ts';
import { CAMPAIGN_TITLE, referencePrice } from '@mc/domain';
import { ensureParticipant, openPrompt, participantByTelegram, priceOf, recordFirstTouch, registrationCategory, replayChoiceKey, replayKey, replayModeOf, type ParticipantRow, type ReplayMode } from '../attribution/index.ts';
import { createEnrollment, enrollmentOpen, reselectEnrollment, registrationOpen, submitClaim, unusedKeyHash, type ClaimEvidence } from '../enrollment/service.ts';
import { attachmentOf, cancelReceiptJob, jobFields, outcomeOf, queueFlowNotice, queueReceipt, type ReceiptResult } from '../receipts/index.ts';
import { addisDateTime, birr, isLang, label, t, type ButtonKey, type Lang, type MessageKey, type Vars } from './messages.ts';
import { telegram, TelegramApiError } from './client.ts';
import { buttonIcon, hasCustomEmoji, withCustomEmoji } from './emoji.ts';
import { ABOUT } from './about.ts';
import { splitMessage } from './split.ts';
import { customerMessage, endCompose, openCompose, supportEnabled, takeCompose, type Stage } from '../support/index.ts';

export const BRAND = 'M_S Trading';
const REF_PAYLOAD = /^ref_([A-Za-z0-9_-]{2,32})$/;
const FLOW_TTL_MS = 30 * 60_000;
const NAV_BUTTON_MAX_AGE_S = 7 * 86400; // menu and language buttons on older messages are refused (M37)

type Button = ({ text: string; callback_data: string } | { text: string; url: string }) & { icon_custom_emoji_id?: string };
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
  '/about (or /masterclass): about the masterclass',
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
const nav = (lang: Lang, key: ButtonKey, action: string): Button => ({ text: label(lang, key), callback_data: `n:${action}`, ...buttonIcon(key) });
const flowBtn = (lang: Lang, key: ButtonKey, nonce: string, action: string): Button => ({ text: label(lang, key), callback_data: `f:${nonce}:${action}` });

function view(ctx: Ctx, parts: string | string[], rows: Button[][] = []): BotReply {
  const body = (Array.isArray(parts) ? parts : [parts]).filter(Boolean);
  return { text: body.join('\n\n'), parse_mode: 'HTML', ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) };
}
const msg = (ctx: Ctx, key: MessageKey, vars?: Vars) => t(ctx.lang, key, vars);
const menuRow = (ctx: Ctx) => [nav(ctx.lang, 'menu', 'menu')];
const supportRow = (ctx: Ctx) => [nav(ctx.lang, 'support', 'support')];
const cancelRow = (ctx: Ctx) => [nav(ctx.lang, 'cancel', 'cancel')];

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
/** resume: s = /start, b = /start with an unrecognized link, m = Change Language, a = About before any language. */
function languagePicker(env: Env, resume: 's' | 'b' | 'm' | 'a'): BotReply {
  const ctx: Ctx = { env, who: { id: '', name: null }, lang: 'en' };
  // Equal prominence: one row, same style. Telegram's own language hint is deliberately not used to pre-select.
  return view(ctx, t('en', resume === 'm' ? 'language_choose' : 'welcome_language'), [[{ text: label('en', 'lang_am'), callback_data: `l:am:${resume}` }, { text: label('en', 'lang_en'), callback_data: `l:en:${resume}` }]]);
}

/**
 * DEMO_RESET_ON_START (staging only, never production; every customer, no allowlist): /start restarts the customer's experience
 * from the language picker, so the whole journey can be repeated: welcome, video, questionnaire or link, category, discount,
 * Complete Registration, payment instructions.
 *  - No enrollment, or an UNPAID one: language, recorded source, link attribution, the open questionnaire, unfinished steps and support
 *    compose are cleared (the first-touch trigger is passed through its audited admin_correction path). An existing unpaid enrollment is
 *    re-priced for the NEW category when Complete Registration is pressed (reselectEnrollment, migration 0014): same enrollment, so its
 *    claims stay attached and untouched.
 *  - Paid (or cancelled / refunded): the conversation is only REPLAYED. The choice is kept in settings; the participant, the enrollment,
 *    attribution, commission, entitlement and access are never written.
 *  - A claim waiting for verification or a receipt being read: nothing is reset, so the outcome is never orphaned.
 * Claims, credits, allocations, commissions, invitations, entitlements and the audit log are never changed.
 */
async function demoReset(env: Env, tgId: string) {
  await ensureParticipant(env.DB, tgId);
  await resetJourney(env, tgId, 'system', 'demo_reset');
}

/** A claim being verified or a receipt being read: re-checked inside every reset statement, so the check and the write are one transaction. */
const BUSY = `EXISTS (SELECT 1 FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants q ON q.id = e.participant_id
  WHERE q.telegram_user_id = ? AND c.status IN ('pending', 'review'))
  OR EXISTS (SELECT 1 FROM receipt_jobs WHERE telegram_user_id = ? AND status IN ('queued', 'processing'))`;

export type ResetOutcome = 'new' | 'reselect' | 'replay' | 'busy' | 'not_found';
/**
 * The DEMO_RESET_ON_START reset (above), also used by the owner's Testing tools (034A, dashboard/testing.ts). Conversation and
 * attribution state only: claims, credits, allocations, commissions, invitations, entitlements, merchant evidence and the audit log
 * are never written. 'busy' = nothing changed.
 */
export async function resetJourney(env: Env, tgId: string, actor: string, action: 'demo_reset' | 'test_reset'): Promise<ResetOutcome> {
  const p = await participantByTelegram(env.DB, tgId);
  if (!p) return 'not_found';
  const e = await enrollmentOf(env, tgId);
  const now = nowIso();
  if (await env.DB.prepare(`SELECT 1 WHERE ${BUSY}`).bind(tgId, tgId).first()) {
    await setSetting(env.DB, replayKey(tgId), 'none');
    return 'busy';
  }
  const mode: ReplayMode | null = !e ? null : e.status === 'pending_payment' ? 'reselect' : 'replay';
  const clearSource = mode !== 'replay' && config(env).influencerProgram; // 039D: programme off = never asked again, so the recorded source stays
  const idle = `AND NOT (${BUSY})`;
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO audit_log (at, actor, action, subject, detail) SELECT ?, ?, ?, ?, ? WHERE NOT (${BUSY})`)
      .bind(now, actor, action, p.id, JSON.stringify({ had_source: p.acquisition_source ?? null, mode: mode ?? 'new', enrollment: e?.status ?? null }), tgId, tgId),
    ...(clearSource
      ? [
          env.DB.prepare(`UPDATE participants SET acquisition_source = NULL, attribution_method = 'admin_correction', attribution_affiliate_id = NULL WHERE id = ? AND acquisition_source IS NOT NULL ${idle}`).bind(p.id, tgId, tgId),
          env.DB.prepare(`UPDATE participants SET attribution_method = NULL, source_selected_at = NULL, registration_started_at = NULL, language = NULL WHERE id = ? AND acquisition_source IS NULL ${idle}`).bind(p.id, tgId, tgId),
        ]
      : [env.DB.prepare(`UPDATE participants SET language = NULL WHERE id = ? ${idle}`).bind(p.id, tgId, tgId)]),
    env.DB.prepare(`DELETE FROM bot_prompts WHERE telegram_user_id = ? ${idle}`).bind(tgId, tgId, tgId),
    env.DB.prepare(`DELETE FROM bot_flows WHERE telegram_user_id = ? ${idle}`).bind(tgId, tgId, tgId),
  ]);
  if (r[0]!.meta.changes !== 1) {
    await setSetting(env.DB, replayKey(tgId), 'none');
    return 'busy'; // a claim or receipt started between the check and the batch: nothing was written
  }
  await setSetting(env.DB, replayKey(tgId), mode ?? 'none');
  await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(replayChoiceKey(tgId)).run();
  await endCompose(env, tgId);
  return mode ?? 'new';
}

/** In a paid customer's replay the participant row is NOT used: the category comes from the replay choice (none yet = ask). */
async function replayParticipant(env: Env, p: ParticipantRow): Promise<ParticipantRow> {
  const c = await getSetting(env.DB, replayChoiceKey(p.telegram_user_id));
  return { ...p, acquisition_source: c, attribution_method: c === 'influencer1' ? 'affiliate_link' : c ? 'self_reported' : null, attribution_affiliate_id: null };
}

async function start(env: Env, who: Who, args: string[]): Promise<BotReply> {
  const db = env.DB;
  const camp = await getCampaign(db);
  if (config(env).demoReset) await demoReset(env, who.id);
  let p = await ensureParticipant(db, who.id);
  let badLink = false;
  if (camp && args[0] && config(env).influencerProgram) { // 039D: programme off: a shared link is an ordinary start
    // A valid Influencer 1 link is recorded on first touch, before the language step, so it can never be lost.
    const m = REF_PAYLOAD.exec(args[0]);
    const aff = m ? await db.prepare('SELECT id FROM affiliates WHERE campaign_id = ? AND code = ? AND active = 1').bind(camp.id, m[1]!.toUpperCase()).first<{ id: string }>() : null;
    if (aff) {
      if (await recordFirstTouch(db, p.id, 'influencer1', 'affiliate_link', aff.id)) p = await ensureParticipant(db, who.id);
      else if ((await replayModeOf(env, who.id)) === 'replay') await setSetting(db, replayChoiceKey(who.id), 'influencer1'); // paid replay: the link is only a display choice
    } else badLink = !p.acquisition_source && (await replayModeOf(env, who.id)) !== 'replay';
  }
  const reply = !isLang(p.language) ? languagePicker(env, badLink ? 'b' : 's') : await home(await ctxOf(env, who, p), { badLink });
  return reply;
}

/** Where the customer is now: the neutral welcome (no price, no question) or the enrollment status. Shared by /start, language change and Continue. */
async function home(ctx: Ctx, opts: { badLink?: boolean } = {}): Promise<BotReply> {
  const db = ctx.env.DB;
  const camp = await getCampaign(db);
  if (!camp) return view(ctx, msg(ctx, 'no_campaign'), [supportRow(ctx)]);
  const enrolled = await enrollmentOf(ctx.env, ctx.who.id);
  const mode = enrolled ? await replayModeOf(ctx.env, ctx.who.id) : null;
  if (enrolled && !mode) return status(ctx);
  const p = mode === 'replay' ? await replayParticipant(ctx.env, await ensureParticipant(db, ctx.who.id)) : await ensureParticipant(db, ctx.who.id);
  // A recorded source (link or earlier answer) is never announced here: the discount is revealed when registration starts.
  const key: MessageKey = !p.acquisition_source && opts.badLink ? 'invalid_link' : p.attribution_method === 'affiliate_link' ? 'affiliate_welcome' : 'direct_welcome';
  return view(ctx, msg(ctx, key), [[nav(ctx.lang, 'register', 'register'), nav(ctx.lang, 'about', 'about')], supportRow(ctx)]);
}

/** The two-option questionnaire: no price, no discount, no warning (owner decision, both specifications). */
async function askSource(ctx: Ctx, camp: Campaign, key: MessageKey): Promise<BotReply> {
  const r = view(ctx, msg(ctx, key)) as { text: string; parse_mode: 'HTML' };
  return { ...r, reply_markup: await openPrompt(ctx.env, ctx.who.id, camp.id) };
}

/** 039D: the questionnaire is skipped while the influencer programme is off. */
const mustAsk = (ctx: Ctx, p: ParticipantRow) => !p.acquisition_source && config(ctx.env).influencerProgram;

/**
 * Registration step 1 (source known, from the link or the answer): the approved discount message for that source, with
 * a button that completes the registration. Nothing is created yet, so an unregistered account can still be restarted.
 * Amounts are the campaign's (reference, discount, fee); the fee is the server-side category price that the enrollment
 * will freeze, so the advertised price is the price the system will expect.
 */
async function discountView(ctx: Ctx, camp: Campaign, p: ParticipantRow): Promise<BotReply> {
  if (!registrationOpen(camp)) return view(ctx, msg(ctx, 'registration_closed'), [[nav(ctx.lang, 'menu', 'menu'), nav(ctx.lang, 'support', 'support')]]);
  const category = registrationCategory(ctx.env, p);
  const price = priceOf(ctx.env, camp, category);
  const reference = referencePrice(camp);
  const key = ({ influencer1_link: 'discount_kmoney', influencer2: 'discount_bertemios', client_ads: 'discount_ms' } as Record<string, MessageKey>)[category];
  const fee = birr(price);
  const announce = key && price < reference ? msg(ctx, key, { standard_fee: birr(reference), discount: birr(reference - price), fee }) : msg(ctx, 'fee', { fee });
  return view(ctx, announce, [[nav(ctx.lang, 'complete', config(ctx.env).influencerProgram ? 'complete' : 'confirm')], supportRow(ctx)]);
}

/** Registration step 2 (Complete Registration): creates the enrollment at the frozen category price and confirms it. No payment is involved. */
async function completeRegistration(ctx: Ctx): Promise<BotReply> {
  const db = ctx.env.DB;
  const camp = await getCampaign(db);
  if (!camp) return view(ctx, msg(ctx, 'no_campaign'), [supportRow(ctx)]);
  const existing = await enrollmentOf(ctx.env, ctx.who.id);
  const p = await ensureParticipant(db, ctx.who.id);
  if (existing) {
    const mode = await replayModeOf(ctx.env, ctx.who.id);
    if (mode !== 'reselect') {
      if (mode) await setSetting(db, replayKey(ctx.who.id), 'none'); // the paid replay ends here: nothing was changed
      return status(ctx); // a repeated press creates nothing and announces nothing twice
    }
    if (mustAsk(ctx, p)) return askSource(ctx, camp, 'register_needs_source');
    if (!registrationOpen(camp)) return view(ctx, msg(ctx, 'registration_closed'), [[nav(ctx.lang, 'menu', 'menu'), nav(ctx.lang, 'support', 'support')]]);
    const done = await reselectEnrollment(ctx.env, camp, p, `tg:${ctx.who.id}`); // unpaid demonstration enrollment: re-priced for the new category; 'refused' leaves it as it was
    await setSetting(db, replayKey(ctx.who.id), 'none'); // the demonstration journey ends here
    return done === 'changed' ? registeredView(ctx, (await enrollmentOf(ctx.env, ctx.who.id))!) : status(ctx);
  }
  if (mustAsk(ctx, p)) return askSource(ctx, camp, 'register_needs_source');
  if (!registrationOpen(camp)) return view(ctx, msg(ctx, 'registration_closed'), [[nav(ctx.lang, 'menu', 'menu'), nav(ctx.lang, 'support', 'support')]]);
  const made = await createEnrollment(ctx.env, camp, p, await unusedKeyHash(), `tg:${ctx.who.id}`);
  if ('error' in made) return askSource(ctx, camp, 'register_needs_source');
  return registeredView(ctx, (await enrollmentOf(ctx.env, ctx.who.id))!);
}

/** After a questionnaire answer (callback): the discount message for that source. */
export async function sourceRecorded(env: Env, who: Who): Promise<{ toast: string; reply: BotReply }> {
  const ctx = await ctxOf(env, who);
  const camp = await getCampaign(env.DB);
  const p = await ensureParticipant(env.DB, who.id);
  return { toast: msg(ctx, 'source_thanks'), reply: camp ? await discountView(ctx, camp, (await replayModeOf(env, who.id)) === 'replay' ? await replayParticipant(env, p) : p) : view(ctx, msg(ctx, 'no_campaign')) };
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
/** The main menu for where the customer is: new, paying (Continue/Cancel while a payment step is open) or paid. */
async function menuRows(ctx: Ctx): Promise<Button[][]> {
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  const L = ctx.lang;
  const step = e?.status === 'pending_payment' ? await getFlow(ctx.env.DB, ctx.who.id) : null;
  // Channel Access only with an active entitlement (paid and not revoked); /access re-checks it server-side anyway.
  const entitled =
    e?.status === 'paid' && !!(await ctx.env.DB.prepare(`SELECT 1 FROM entitlements WHERE enrollment_id = ? AND status = 'active'`).bind(e.id).first());
  const about = nav(L, 'about', 'about'); // About never touches bot_flows, so it is safe beside an open payment step
  const video = (await videoVisible(ctx.env, e ? { status: e.status, id: e.id } : null)) ? [nav(L, 'video', 'video')] : null;
  const rows: Button[][] = !e
    ? [[nav(L, 'register', 'register'), about]]
    : step
      ? [[nav(L, 'continue', 'continue'), nav(L, 'cancel', 'cancel')], [nav(L, 'status', 'status'), nav(L, 'payinfo', 'payinfo')], [about]]
      : e.status === 'pending_payment'
        ? [[nav(L, 'receipt', 'receipt'), nav(L, 'status', 'status')], [nav(L, 'payinfo', 'payinfo'), about]]
        : entitled
          ? [[nav(L, 'status', 'status'), nav(L, 'community', 'access')], [about]]
          : [[nav(L, 'status', 'status'), about]];
  if (video) rows.push(video);
  rows.push([nav(L, 'support', 'support'), nav(L, 'language', 'language')]);
  return rows;
}
const menu = async (ctx: Ctx) => view(ctx, msg(ctx, 'help'), await menuRows(ctx));

/**
 * The masterclass video (MASTERCLASS_VIDEO_FILE_ID, a Telegram file id; nothing is downloaded or hosted elsewhere). Public
 * distribution needs MASTERCLASS_VIDEO_PUBLIC=true; otherwise it is training material for a paid customer with active access.
 * Hidden (no button, no video) until configured and permitted.
 */
async function videoVisible(env: Env, e: { status: string; id: string } | null): Promise<boolean> {
  if (!env.MASTERCLASS_VIDEO_FILE_ID?.trim()) return false;
  if (env.MASTERCLASS_VIDEO_PUBLIC === 'true') return true;
  return e?.status === 'paid' && !!(await env.DB.prepare(`SELECT 1 FROM entitlements WHERE enrollment_id = ? AND status = 'active'`).bind(e.id).first());
}

/**
 * Sends the configured video (a Telegram file id: nothing is uploaded, downloaded or re-encoded) when this customer may see it.
 * 'hidden' = not configured or not permitted (the public-distribution setting is respected); 'failed' = Telegram refused it.
 * It never throws and changes no registration, attribution, price or access state.
 */
async function deliverVideo(ctx: Ctx): Promise<'sent' | 'hidden' | 'failed'> {
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  const id = ctx.env.MASTERCLASS_VIDEO_FILE_ID?.trim();
  if (!id || !(await videoVisible(ctx.env, e))) return 'hidden';
  try {
    await telegram(ctx.env)('sendVideo', { chat_id: ctx.who.id, video: id, supports_streaming: true, protect_content: ctx.env.MASTERCLASS_VIDEO_PUBLIC !== 'true', caption: CAMPAIGN_TITLE });
    return 'sent';
  } catch {
    return 'failed'; // an invalid or revoked file id must never break the conversation
  }
}

/** The introduction video before the next step. A failure sends one short note and the flow continues; a hidden video says nothing. */
async function introVideo(ctx: Ctx, guard = false): Promise<void> {
  const key = `intro_video:${ctx.who.id}`;
  // A double tap or a retried callback inside 20 s is the same request: one video. Later requests are intentional.
  if (guard) {
    const last = Number((await getSetting(ctx.env.DB, key)) ?? 0);
    if (clock.now() - last < 20_000) return;
    await setSetting(ctx.env.DB, key, String(clock.now()));
  }
  if ((await deliverVideo(ctx)) === 'failed') {
    try {
      await telegram(ctx.env)('sendMessage', { chat_id: ctx.who.id, text: msg(ctx, 'video_unavailable'), parse_mode: 'HTML' });
    } catch {
      // best effort
    }
  }
}

async function video(ctx: Ctx): Promise<BotReply> {
  return (await deliverVideo(ctx)) === 'sent' ? '' : view(ctx, msg(ctx, 'video_unavailable'), await menuRows(ctx)); // the video is the answer
}

/**
 * The About text in the customer's saved language, verbatim from docs/content/masterclass/about.{en,am}.txt (first line =
 * title). English falls back to the Amharic master copy until the English one is supplied (never a translation).
 * Longer than one Telegram message: sendReply splits it at paragraph boundaries; the buttons go under the last part.
 */
export function aboutText(lang: Lang): string {
  const text = ABOUT[lang] ?? ABOUT.am;
  const nl = text.indexOf('\n');
  return t(lang, 'about', { masterclass_title: nl < 0 ? text : text.slice(0, nl), course_description: nl < 0 ? '' : text.slice(nl).trim() });
}

/** /about, /masterclass and the About button. Without a saved language: pick one first, then the text follows. */
async function about(ctx: Ctx, p?: ParticipantRow | null): Promise<BotReply> {
  if (p !== undefined && !isLang(p?.language)) return languagePicker(ctx.env, 'a');
  const camp = await getCampaign(ctx.env.DB);
  if (!camp) return view(ctx, msg(ctx, 'no_campaign'));
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  // Register Now only while it can lead somewhere; an enrolled customer goes to their enrollment instead.
  const next = !e ? nav(ctx.lang, 'register', 'register') : nav(ctx.lang, 'my_enrollment', 'status');
  await introVideo(ctx); // /about, /masterclass and the button: the video first, then the complete description
  return { text: aboutText(ctx.lang), parse_mode: 'HTML', reply_markup: { inline_keyboard: [[next, nav(ctx.lang, 'menu', 'menu')], supportRow(ctx)] } };
}

async function support(ctx: Ctx): Promise<BotReply> {
  const contact = ctx.env.SUPPORT_CONTACT?.trim();
  // Tickets off: direct contact with the two official accounts. Nothing is forwarded; no flow or enrollment state is touched.
  if (!supportEnabled(ctx.env)) {
    const link = (key: 'support_masterclass' | 'support_ms', user: string): Button => ({ text: label(ctx.lang, key), url: `https://t.me/${user}` });
    return view(ctx, msg(ctx, 'support_official'), [[link('support_masterclass', 'M_STrading_MASTERCLASS')], [link('support_ms', 'M_STrading2')], menuRow(ctx)]);
  }
  // 007C WO-221: the next text message goes to the support team (the official contact stays as the fallback).
  await openCompose(ctx.env.DB, ctx.who.id);
  return view(ctx, [msg(ctx, 'support_prompt'), contact ? msg(ctx, 'support_prompt_contact', { support_contact: contact }) : ''], [[nav(ctx.lang, 'cancel', 'scancel')]]);
}

async function supportText(ctx: Ctx, text: string): Promise<BotReply> {
  const p = await participantByTelegram(ctx.env.DB, ctx.who.id);
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  const stage: Stage = !e ? 'registration' : e.status === 'paid' ? 'enrolled' : 'payment';
  const sent = await customerMessage(ctx.env, ctx.who.id, p?.id ?? null, ctx.lang, stage, text);
  const note = msg(ctx, sent === 'sent' ? 'support_sent' : 'support_limit');
  // The enrollment or payment step is untouched: show it again so the customer can carry on.
  const f = await getFlow(ctx.env.DB, ctx.who.id);
  if (!f) return view(ctx, note, await menuRows(ctx));
  const next = (await flowPrompt(ctx, f)) as { text: string };
  return { ...next, text: `${note}\n\n${next.text}` };
}

async function paymentInfo(ctx: Ctx): Promise<BotReply> {
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  if (!e) return notRegistered(ctx);
  if (e.status !== 'pending_payment') return status(ctx); // already paid, cancelled or refunded: no payment request
  // Payment collection closed: no account details and no request to transfer, whatever is configured.
  if (!config(ctx.env).paymentFlow) return view(ctx, msg(ctx, 'payment_unavailable'), [[nav(ctx.lang, 'support', 'support'), nav(ctx.lang, 'menu', 'menu')]]);
  const text = (ctx.lang === 'am' ? ctx.env.PAYMENT_INSTRUCTIONS_AM?.trim() : '') || ctx.env.PAYMENT_INSTRUCTIONS?.trim();
  // EN-15: without approved account details the bot does not solicit payment (no Submit Receipt button here).
  if (!text) return view(ctx, msg(ctx, 'payment_info_fallback'), [[nav(ctx.lang, 'support', 'support'), nav(ctx.lang, 'menu', 'menu')]]);
  return view(ctx, msg(ctx, 'payment_info', { payment_information: text, fee: birr(e.price_minor) }), [[nav(ctx.lang, 'receipt', 'receipt'), nav(ctx.lang, 'support', 'support')]]);
}

const notRegistered = (ctx: Ctx) => view(ctx, msg(ctx, 'not_registered'), [[nav(ctx.lang, 'register', 'register')], menuRow(ctx)]);

// ---- Registration and status ----
async function register(ctx: Ctx): Promise<BotReply> {
  const db = ctx.env.DB;
  const camp = await getCampaign(db);
  if (!camp) return view(ctx, msg(ctx, 'no_campaign'), [supportRow(ctx)]);
  const p = await ensureParticipant(db, ctx.who.id);
  await db.prepare('UPDATE participants SET registration_started_at = COALESCE(registration_started_at, ?), display_name = COALESCE(display_name, ?) WHERE id = ?').bind(nowIso(), ctx.who.name, p.id).run();
  // Demonstration reset of an enrolled customer (replayModeOf is null unless DEMO_RESET_ON_START=true and /start reset them): the whole journey again.
  const enrolled = await enrollmentOf(ctx.env, ctx.who.id);
  const mode = enrolled ? await replayModeOf(ctx.env, ctx.who.id) : null;
  if (enrolled && !mode) return status(ctx);
  const q = mode === 'replay' ? await replayParticipant(ctx.env, p) : p; // a paid customer's own attribution is neither shown as the choice nor changed
  if (registrationOpen(camp)) await introVideo(ctx, true); // Register Now: the introduction video first, then the flow continues (no registration, no price yet)
  if (mustAsk(ctx, q)) return askSource(ctx, camp, 'register_needs_source');
  return discountView(ctx, camp, q);
}

/** The fee the customer was quoted (frozen on the enrollment), compact against the reference price when it is a discount. */
async function registeredView(ctx: Ctx, e: { id: string; price_minor: number }) {
  const camp = await getCampaign(ctx.env.DB);
  const reference = camp ? referencePrice(camp) : 0;
  const fee_line = { raw: e.price_minor < reference ? msg(ctx, 'fee_discount', { standard_fee: birr(reference), fee: birr(e.price_minor) }) : `<b>${birr(e.price_minor)} ${ctx.lang === 'am' ? 'ብር' : 'Birr'}</b>` };
  return view(ctx, msg(ctx, 'registered', { masked_enrollment_id: maskId(e.id), fee_line }), [[nav(ctx.lang, 'payinfo', 'payinfo'), nav(ctx.lang, 'receipt', 'receipt')], supportRow(ctx)]);
}

async function status(ctx: Ctx): Promise<BotReply> {
  const db = ctx.env.DB;
  const e = await db
    .prepare(
      `SELECT e.id, e.status, e.price_minor, t.status AS entitlement
       FROM enrollments e JOIN participants p ON p.id = e.participant_id LEFT JOIN entitlements t ON t.enrollment_id = e.id
       WHERE p.telegram_user_id = ? ORDER BY e.created_at DESC LIMIT 1`,
    )
    .bind(ctx.who.id)
    .first<{ id: string; status: string; price_minor: number; entitlement: string | null }>();
  if (!e) return notRegistered(ctx);
  if (e.status === 'pending_payment') {
    // Read-only: an open claim first, then an unfinished payment step, then the last (rejected) claim or the fee.
    const claim = await db.prepare('SELECT status, review_reason, route FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 1').bind(e.id).first<{ status: string; review_reason: string | null; route: string | null }>();
    if (claim && (claim.status === 'pending' || claim.status === 'review')) return claimStatusView(ctx, claim);
    const f = await getFlow(db, ctx.who.id);
    if (f && f.enrollment_id === e.id) return stepStatusView(ctx, f);
    // MC-CUSTOMER-FLOW-AND-REPORTING-016A: an ended attempt is history; its outcome was sent when it ended. /start and Status show the
    // pending-payment menu (Submit Receipt) instead of repeating it ("verification is taking longer" read as still running).
    // Only a payment already used or of a different amount keeps its explanation: the customer must act differently.
    const reasons = (claim?.review_reason ?? '').split(',');
    return claim && (reasons.includes('credit_allocated') || reasons.includes('amount_mismatch')) ? claimStatusView(ctx, claim) : await registeredView(ctx, e);
  }
  if (e.status !== 'paid' || e.entitlement !== 'active') return view(ctx, msg(ctx, 'access_inactive'), [supportRow(ctx)]);
  return inviteView(ctx, await customerInvite(ctx.env, ctx.who.id, false));
}

/**
 * EN-26..EN-30: what verification has established so far. A receipt being received or read is never "verified".
 * EN-28 and EN-30 only when independent merchant evidence established them (the match found a credit with a
 * different amount, or one already allocated); nothing about another customer is revealed.
 */
function claimStatusView(ctx: Ctx, claim: { status: string; review_reason: string | null; route?: string | null }): BotReply {
  const L = ctx.lang;
  // 022: a manual CBE case waits for a reviewer, without a timer; its decisions have their own wording.
  if (claim.route === 'manual' && (claim.status === 'pending' || claim.status === 'review')) return view(ctx, msg(ctx, 'claim_manual'), [[nav(L, 'status', 'status'), nav(L, 'support', 'support')]]);
  const manualView = claim.route === 'manual' && claim.status === 'rejected' ? manualDecisionView((claim.review_reason ?? '').split(',')) : null;
  if (manualView) return decisionNotice(ctx, manualView);
  const reasons = claim.status === 'review' || claim.status === 'rejected' ? (claim.review_reason ?? '').split(',') : [];
  if (claim.status === 'rejected' && reasons.includes('verification_timeout')) return view(ctx, msg(ctx, 'verification_timeout'), [[nav(L, 'receipt_again', 'receipt'), nav(L, 'support', 'support')]]);
  if (claim.status === 'rejected' && !reasons.includes('credit_allocated') && !reasons.includes('amount_mismatch')) return view(ctx, msg(ctx, 'claim_rejected'), [[nav(L, 'receipt_again', 'receipt'), nav(L, 'support', 'support')]]);
  // MC-CRITICAL-PAYMENT-AUDIT-013: an attempt the automatic verification ended is final for that attempt only: the customer
  // must be able to submit again from here (these two views used to offer Support and Status only: a dead end).
  const again = claim.status === 'rejected' ? [nav(L, 'receipt_again', 'receipt')] : [];
  if (reasons.includes('credit_allocated')) return view(ctx, msg(ctx, 'payment_used'), [[...again, ...supportRow(ctx)]]);
  if (reasons.includes('amount_mismatch')) return view(ctx, msg(ctx, 'amount_discrepancy'), [[...again, nav(L, 'support', 'support'), ...(again.length ? [] : [nav(L, 'status', 'status')])]]);
  return view(ctx, msg(ctx, claim.status === 'review' ? 'status_review' : 'status_awaiting_credit'), [[nav(L, 'status', 'status'), nav(L, 'support', 'support')]]);
}

/** An unfinished payment step, without touching it: Continue shows the step again (fresh buttons), Cancel ends it. */
function stepStatusView(ctx: Ctx, f: Flow): BotReply {
  const L = ctx.lang;
  if (f.step === 'claim_processing') return view(ctx, msg(ctx, 'still_reading'), [[nav(L, 'status', 'status'), nav(L, 'cancel', 'cancel')]]);
  const key = f.step === 'claim_provider' ? 'status_step_account' : f.step === 'claim_reference' ? 'status_step_reference' : config(ctx.env).pdfReceipts ? 'status_step_receipt' : 'status_step_receipt_image';
  return view(ctx, msg(ctx, key), [[nav(L, 'continue', 'continue'), nav(L, 'cancel', 'cancel')], menuRow(ctx)]);
}

/** EN-31..EN-37 from the invitation state. A link is only ever shown when it exists. */
function inviteView(ctx: Ctx, r: CustomerInvite): BotReply {
  const L = ctx.lang;
  const join = (link: string) => [[{ text: label(L, 'join'), url: link }], supportRow(ctx)];
  switch (r.kind) {
    case 'existing':
      return view(ctx, msg(ctx, 'invite_existing'), join(r.link));
    case 'new':
      return view(ctx, msg(ctx, 'access_granted', { expiry_date_time_EAT: addisDateTime(r.expiresAt) }), join(r.link));
    case 'renewed':
      return view(ctx, msg(ctx, 'invite_renewed', { expiry_date_time_EAT: addisDateTime(r.expiresAt) }), join(r.link));
    case 'expired':
      return view(ctx, msg(ctx, 'invite_expired'), [[nav(L, 'new_invite', 'access'), nav(L, 'support', 'support')]]);
    case 'unavailable':
      return view(ctx, msg(ctx, 'invite_unavailable'), [[nav(L, 'new_invite', 'access'), nav(L, 'support', 'support')]]);
    case 'joined':
      return view(ctx, msg(ctx, 'admitted'), [[nav(L, 'my_enrollment', 'status'), nav(L, 'help', 'menu')], supportRow(ctx)]);
    default:
      return view(ctx, msg(ctx, 'access_inactive'), [supportRow(ctx)]);
  }
}

async function access(ctx: Ctx): Promise<BotReply> {
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  if (e?.status !== 'paid') return status(ctx); // not registered, unpaid or refunded: the status explains which
  return inviteView(ctx, await customerInvite(ctx.env, ctx.who.id, true));
}

// ---- Payment claim flow (EN-16..EN-24): receiving account -> receipt or typed reference -> claim. ----
// No extracted detail is shown for confirmation or editing, and the customer never types an amount, payer digits,
// date or status. A usable receipt reference creates the claim at once; otherwise only the reference is asked for.
// What the receipt said is kept on the claim as read-only evidence; a typed reference never overwrites it.
interface Flow {
  step: 'claim_provider' | 'claim_receipt' | 'claim_processing' | 'claim_reference';
  nonce: string;
  enrollment_id: string;
  provider: Provider | null;
  job_id: string | null;
  origin: 'manual' | 'receipt';
}
const STEPS = new Set<string>(['claim_provider', 'claim_receipt', 'claim_processing', 'claim_reference']);

async function getFlow(db: D1Database, tgId: string): Promise<Flow | null> {
  const f = await db.prepare('SELECT step, nonce, enrollment_id, provider, job_id, origin FROM bot_flows WHERE telegram_user_id = ? AND expires_at > ?').bind(tgId, nowIso()).first<Flow>();
  // A step from before MC-INTEGRATION-007B (confirm/edit/payer screens) resumes at the receipt prompt.
  return f && !STEPS.has(f.step) ? { ...f, step: 'claim_receipt' } : f;
}

/** Saves the step with a fresh nonce: buttons of any earlier step stop working. */
async function saveFlow(db: D1Database, tgId: string, f: Omit<Flow, 'nonce'> & { nonce?: string }): Promise<Flow> {
  const nonce = randomId('', 10);
  await db
    .prepare(
      `INSERT INTO bot_flows (telegram_user_id, step, nonce, enrollment_id, provider, reference, amount_minor, payer_hint, job_id, origin, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)
       ON CONFLICT (telegram_user_id) DO UPDATE SET step = excluded.step, nonce = excluded.nonce, enrollment_id = excluded.enrollment_id, provider = excluded.provider,
         reference = NULL, amount_minor = NULL, payer_hint = NULL, job_id = excluded.job_id, origin = excluded.origin,
         expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    )
    .bind(tgId, f.step, nonce, f.enrollment_id, f.provider, f.job_id, f.origin, new Date(clock.now() + FLOW_TTL_MS).toISOString(), nowIso())
    .run();
  return { ...f, nonce };
}
const endFlow = (db: D1Database, tgId: string) => db.prepare('DELETE FROM bot_flows WHERE telegram_user_id = ?').bind(tgId).run();

const providerRows = (ctx: Ctx, f: Flow): Button[][] => [[{ text: 'CBE', callback_data: `f:${f.nonce}:cbe` }, { text: 'telebirr', callback_data: `f:${f.nonce}:tb` }, nav(ctx.lang, 'cancel', 'cancel')]];

async function pay(ctx: Ctx): Promise<BotReply> {
  const db = ctx.env.DB;
  const e = await enrollmentOf(ctx.env, ctx.who.id);
  if (!e) return notRegistered(ctx);
  if (e.status !== 'pending_payment') return status(ctx);
  // Registration is open without payment collection; the payment step is not, and says so truthfully.
  if (!config(ctx.env).paymentFlow) return view(ctx, msg(ctx, 'payment_unavailable'), [[nav(ctx.lang, 'support', 'support'), nav(ctx.lang, 'menu', 'menu')]]);
  if (!enrollmentOpen(ctx.env, await getCampaign(db))) return view(ctx, msg(ctx, 'registration_closed'), [[nav(ctx.lang, 'menu', 'menu'), nav(ctx.lang, 'support', 'support')]]);
  if (await db.prepare(`SELECT 1 FROM payment_claims WHERE enrollment_id = ? AND status IN ('pending', 'review')`).bind(e.id).first()) return submitView(ctx, 'claim_open');
  if ((await getFlow(db, ctx.who.id))?.step === 'claim_processing') return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
  const f = await saveFlow(db, ctx.who.id, { step: 'claim_provider', enrollment_id: e.id, provider: null, job_id: null, origin: 'manual' });
  return view(ctx, msg(ctx, 'choose_provider'), providerRows(ctx, f));
}

const receiptPrompt = (ctx: Ctx, f: Flow) => view(ctx, msg(ctx, config(ctx.env).pdfReceipts ? 'send_receipt' : 'send_receipt_image'), [[flowBtn(ctx.lang, 'manual', f.nonce, 'man'), nav(ctx.lang, 'cancel', 'cancel')]]);
const referencePrompt = (ctx: Ctx) => view(ctx, msg(ctx, 'enter_reference'), [cancelRow(ctx)]);
const invalidReference = (ctx: Ctx, f: Flow) =>
  view(ctx, msg(ctx, 'invalid_reference'), [[flowBtn(ctx.lang, 'try_again', f.nonce, 'man'), nav(ctx.lang, 'support', 'support'), nav(ctx.lang, 'cancel', 'cancel')]]);

/** The prompt for the step the customer is on (after a language change or "Continue"), with fresh buttons. */
async function flowPrompt(ctx: Ctx, f: Flow): Promise<BotReply> {
  const fresh = await saveFlow(ctx.env.DB, ctx.who.id, f);
  if (f.step === 'claim_provider') return view(ctx, msg(ctx, 'choose_provider'), providerRows(ctx, fresh));
  if (f.step === 'claim_processing') return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
  if (f.step === 'claim_reference') return referencePrompt(ctx);
  return receiptPrompt(ctx, fresh);
}

const FLOW_ACTIONS: Record<Flow['step'], string[]> = {
  claim_provider: ['cbe', 'tb'],
  claim_receipt: ['man', 'again'],
  claim_processing: [],
  claim_reference: ['man', 'again'],
};

/** A flow button press: valid only with the current step's nonce, for an action that step allows. */
async function flowAction(ctx: Ctx, nonce: string, action: string): Promise<BotReply> {
  const db = ctx.env.DB;
  const f = await getFlow(db, ctx.who.id);
  if (!f || f.nonce !== nonce || !FLOW_ACTIONS[f.step].includes(action)) return view(ctx, msg(ctx, 'question_inactive'), [menuRow(ctx)]);
  if (action === 'cbe' || action === 'tb') return receiptPrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_receipt', provider: action === 'cbe' ? 'cbe' : 'telebirr' }));
  if (action === 'again') return receiptPrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_receipt', job_id: null, origin: 'manual' }));
  await saveFlow(db, ctx.who.id, { ...f, step: 'claim_reference' }); // 'man': the job id stays, so what a sent receipt said is still recorded
  return referencePrompt(ctx);
}

/** Messages that can follow a claim submission; queued by name when the claim is created outside a reply. */
const SUBMIT_VIEWS = ['claim_received', 'claim_open', 'invalid_reference', 'registration_closed', 'claim_failed', 'claim_ended', 'status', 'claim_manual', 'reopen_wait', 'claim_approved'] as const;
type SubmitView = (typeof SUBMIT_VIEWS)[number];
const isSubmitView = (v: unknown): v is SubmitView => (SUBMIT_VIEWS as readonly unknown[]).includes(v);

/**
 * Creates the canonical claim (same service as every other path) from the flow. The flow ends first, so a repeated
 * submission finds no flow. The claim's provider is the receiving account the customer chose; payer_hint stays empty,
 * so verification always requires independent payer review (payer ownership is unresolved).
 */
async function submitFromFlow(env: Env, tgId: string, f: Flow, reference: string, fromReceipt: boolean): Promise<SubmitView> {
  const db = env.DB;
  const e = await db.prepare('SELECT id, status, price_minor FROM enrollments WHERE id = ?').bind(f.enrollment_id).first<{ id: string; status: string; price_minor: number }>();
  const evidence = await claimEvidence(db, f, fromReceipt);
  await endFlow(db, tgId);
  if (!e || !f.provider) return 'status';
  // MC-TELEGRAM-RACE-001: from before the claim exists until the answer below is sent, this chat is "in flight": an invitation
  // created meanwhile (a credit that arrives at once) waits for it, so "being verified" can never follow the invitation.
  await holdChat(db, tgId).run();
  const r = await submitClaim(env, e, f.provider, reference, undefined, `tg:${tgId}`, evidence);
  if (!('error' in r)) {
    // An attempt the automatic verification already ended is answered from the claim itself (EN-29/EN-28/EN-30), never as "being verified".
    if (r.outcome === 'rejected') return 'claim_ended';
    // Verified at once: the invitation (queued with the allocation) is the answer; no "being verified" message at all.
    if (r.outcome === 'approved') return 'claim_approved';
    return r.outcome === 'manual' ? 'claim_manual' : 'claim_received';
  }
  if (r.error === 'reopen_wait') return 'reopen_wait';
  if (r.error === 'claim_already_open') return 'claim_open';
  if (r.error === 'invalid_reference') return 'invalid_reference';
  if (r.error === 'enrollment_paused') return 'registration_closed';
  return r.error.startsWith('enrollment_') ? 'status' : 'claim_failed';
}

async function endedClaimView(ctx: Ctx): Promise<BotReply> {
  const claim = await ctx.env.DB.prepare(
    `SELECT c.status, c.review_reason, c.route FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id
     WHERE p.telegram_user_id = ? ORDER BY c.created_at DESC LIMIT 1`,
  )
    .bind(ctx.who.id)
    .first<{ status: string; review_reason: string | null; route: string | null }>();
  return claim ? claimStatusView(ctx, claim) : status(ctx);
}

function submitView(ctx: Ctx, v: SubmitView): BotReply | Promise<BotReply> {
  const L = ctx.lang;
  const statusSupport = [[nav(L, 'status', 'status'), nav(L, 'support', 'support')]];
  switch (v) {
    case 'claim_received':
    case 'claim_open':
    case 'claim_manual':
      return view(ctx, msg(ctx, v), statusSupport);
    case 'claim_approved':
      return ''; // nothing: the invitation message is the answer (sent by the outbox right after this update)
    case 'reopen_wait':
      return reopenWaitView(ctx);
    case 'invalid_reference':
      return view(ctx, msg(ctx, v), [[nav(L, 'try_again', 'receipt'), nav(L, 'support', 'support'), nav(L, 'cancel', 'cancel')]]);
    case 'registration_closed':
      return view(ctx, msg(ctx, v), [[nav(L, 'menu', 'menu'), nav(L, 'support', 'support')]]);
    case 'claim_failed':
      return view(ctx, msg(ctx, v), [[nav(L, 'try_again', 'receipt'), nav(L, 'support', 'support')]]);
    case 'claim_ended':
      return endedClaimView(ctx); // the answer to this submission: its outcome, once (status() treats it as history afterwards)
    default:
      return status(ctx);
  }
}

/** What the receipt said (AUD-01), read-only. Values come from the job result, never from the order: missing stays null. */
async function claimEvidence(db: D1Database, f: Flow, fromReceipt: boolean): Promise<ClaimEvidence> {
  const read = await jobFields(db, f.job_id);
  const flags = read ? [read.uncertain && 'uncertain', read.conflict && 'conflict', ...(read.reasons ?? []).filter((r) => r !== 'reference_conflict' && r !== 'reference_uncertain')].filter(Boolean).join(',') : '';
  return {
    entryMethod: fromReceipt ? 'receipt' : read ? 'receipt_partial' : 'manual',
    receiptJobId: read ? f.job_id : null,
    receiptAmountMinor: read?.amountMinor ?? null,
    declaredAmountMinor: null, // the customer never states an amount
    receiptReference: read?.reference ?? null,
    receiptReceiverSuffix: read?.receiverSuffix ?? null,
    receiptStatus: read?.status ?? null,
    editedFields: null, // nothing read from a receipt can be edited
    receiptProvider: read?.provider ?? null,
    receiptPayerSuffix: read?.payerSuffix ?? null,
    receiptFlags: flags || null,
  };
}

/** Typed text inside a flow step: on the receipt or reference step it is the transaction reference (EN-17, EN-21/22). */
async function flowText(ctx: Ctx, f: Flow, text: string): Promise<BotReply> {
  const db = ctx.env.DB;
  const raw = text.trim();
  if (f.step === 'claim_provider') {
    const provider = ({ cbe: 'cbe', telebirr: 'telebirr' } as Record<string, Provider>)[raw.toLowerCase()];
    return provider ? receiptPrompt(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_receipt', provider })) : flowPrompt(ctx, f);
  }
  if (f.step === 'claim_processing') return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
  // Any supported bank or wallet format (6-32 letters/digits); never a CBE-only FT rule for every sender.
  const ref = normalizeReference(raw);
  if (!ref || isUnresolvedReference(ref)) return invalidReference(ctx, await saveFlow(db, ctx.who.id, { ...f, step: 'claim_reference' }));
  return submitView(ctx, await submitFromFlow(ctx.env, ctx.who.id, f, ref, false));
}

async function cancel(ctx: Ctx): Promise<BotReply> {
  const f = await getFlow(ctx.env.DB, ctx.who.id);
  if (f?.job_id) await cancelReceiptJob(ctx.env.DB, f.job_id);
  await endFlow(ctx.env.DB, ctx.who.id);
  return view(ctx, msg(ctx, 'cancelled'), [[nav(ctx.lang, 'status', 'status'), nav(ctx.lang, 'menu', 'menu')]]);
}

// ---- Native receipts ----
type AfterReceipt = { kind: 'submit'; reference: string } | { kind: 'prompt'; key: 'reference_unreadable' | 'file_unsupported' | 'processing_unavailable' | 'verification_timeout' | 'pdf_not_supported' };

/**
 * A reference is used only when the reader is sure of it: not flagged uncertain (re-reads disagreed or ambiguous
 * characters) and no conflict between OCR and QR. Anything else asks for the reference only (EN-20); a wrong
 * reference is never silently chosen. The receipt amount is evidence, not a condition: the claim is always for the fee.
 */
function afterReceipt(r: ReceiptResult): AfterReceipt {
  if (r.ok && r.fields.reference && !r.fields.conflict && !r.fields.uncertain) return { kind: 'submit', reference: r.fields.reference };
  if (!r.ok && r.error === 'timeout') return { kind: 'prompt', key: 'verification_timeout' }; // D-109: out of time, not an invalid payment
  if (!r.ok && (r.error as string) === 'pdf_disabled') return { kind: 'prompt', key: 'pdf_not_supported' }; // 022: a PDF sent as an image
  const o = outcomeOf(r);
  return { kind: 'prompt', key: o === 'unsupported' ? 'file_unsupported' : o === 'unavailable' ? 'processing_unavailable' : 'reference_unreadable' };
}

async function receiptPromptFor(ctx: Ctx, f: Flow, key: Extract<AfterReceipt, { kind: 'prompt' }>['key']): Promise<BotReply> {
  const L = ctx.lang;
  if (key === 'reference_unreadable') {
    const n = await saveFlow(ctx.env.DB, ctx.who.id, { ...f, step: 'claim_reference', origin: 'receipt' });
    return view(ctx, msg(ctx, key), [[flowBtn(L, 'another', n.nonce, 'again'), nav(L, 'cancel', 'cancel')]]);
  }
  const n = await saveFlow(ctx.env.DB, ctx.who.id, { ...f, step: 'claim_receipt' });
  const text = key === 'file_unsupported' && !config(ctx.env).pdfReceipts ? 'file_unsupported_image' : key;
  return view(ctx, msg(ctx, text), [[flowBtn(L, key === 'file_unsupported' || key === 'pdf_not_supported' ? 'another' : 'try_again', n.nonce, 'again'), flowBtn(L, 'manual', n.nonce, 'man')]]);
}

async function jobResult(db: D1Database, jobId: string): Promise<ReceiptResult | null> {
  const job = await db.prepare('SELECT status, result, error FROM receipt_jobs WHERE id = ?').bind(jobId).first<{ status: string; result: string | null; error: string | null }>();
  if (!job || !['done', 'failed'].includes(job.status)) return null;
  return (job.status === 'done' ? { ok: true, fields: JSON.parse(job.result ?? '{}') } : { ok: false, error: job.error ?? 'internal' }) as ReceiptResult;
}

/** A photo or document from the customer. Only accepted inside the claim flow, after the receiving account is chosen. */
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
  const att = attachmentOf(m)!;
  // 022: customer PDF receipts are off (PDF_RECEIPT_ENABLED). Nothing is downloaded, read, queued or counted; the step stays.
  if (att.kind === 'pdf' && !config(env).pdfReceipts) return pdfRefused(ctx, f);
  const q = await queueReceipt(env, who.id, f.enrollment_id, f.provider!, att);
  if (q.status === 'queued') {
    await saveFlow(db, who.id, { ...f, step: 'claim_processing', job_id: q.jobId, origin: 'receipt' });
    return view(ctx, msg(ctx, 'receipt_received'), [cancelRow(ctx)]);
  }
  if (q.status === 'busy') return view(ctx, msg(ctx, 'still_reading'), [cancelRow(ctx)]);
  if (q.status === 'duplicate') {
    const next = afterReceipt((await jobResult(db, q.jobId)) ?? { ok: false, error: 'unreadable' });
    const g = { ...f, job_id: q.jobId, origin: 'receipt' as const };
    return next.kind === 'submit' ? submitView(ctx, await submitFromFlow(env, who.id, g, next.reference, true)) : receiptPromptFor(ctx, g, next.key);
  }
  const n = await saveFlow(db, who.id, { ...f, step: 'claim_receipt', job_id: null });
  return receiptPromptFor(ctx, n, q.status === 'unsupported' ? 'file_unsupported' : 'processing_unavailable');
}

/**
 * Called by the receipts module when a job finishes. A usable reference creates the claim here, so it never depends on
 * a Telegram message being delivered; the customer's next message is queued and rendered at delivery in their language.
 */
export const onReceiptFinished = (env: Env, tgId: string, jobId: string) => withHoldScope(() => receiptFinished(env, tgId, jobId));
async function receiptFinished(env: Env, tgId: string, jobId: string) {
  const f = await getFlow(env.DB, tgId);
  if (!f || f.job_id !== jobId || f.step !== 'claim_processing') return; // cancelled, expired or superseded: stay silent
  const r = await jobResult(env.DB, jobId);
  if (!r) return;
  const next = afterReceipt(r);
  if (next.kind === 'submit') {
    const v = await submitFromFlow(env, tgId, f, next.reference, true);
    // The notice row is created after the claim (and after an inline allocation's invitation): the outbox sends in that order and
    // a pending notice re-checks ITS claim when it is sent (renderNotice), so it is skipped once that attempt is verified or ended.
    const open = await env.DB.prepare(`SELECT id FROM payment_claims WHERE enrollment_id = ? AND status IN ('pending', 'review') ORDER BY created_at DESC LIMIT 1`).bind(f.enrollment_id).first<{ id: string }>();
    if (v !== 'claim_approved') await outboxStmt(env.DB, 'customer', `claim:${jobId}`, { chatId: tgId, view: v, enrollmentId: f.enrollment_id, ...(open ? { claimId: open.id } : {}) }).run();
    await releaseChat(env.DB, tgId);
    return;
  }
  await queueFlowNotice(env.DB, tgId, jobId).run();
}

/** Outbox renderer for queued customer messages; null = nothing to send any more (the customer moved on). */
export async function renderNotice(env: Env, chatId: string, p: { view?: string; jobId?: string; enrollmentId?: string; claimId?: string }): Promise<BotReply | null> {
  const ctx = await ctxOf(env, { id: chatId, name: null });
  const rejection = p.view === 'claim_rejected' || p.view === 'verification_timeout' || p.view === 'manual_wrong_account' || p.view === 'manual_failed' ? p.view : null;
  if ((rejection || isDecisionView(p.view)) && (await approvedSince(env.DB, chatId, p.claimId))) return null; // a delayed rejection never reaches a customer whose payment was approved meanwhile
  if (rejection) return view(ctx, msg(ctx, rejection), [[nav(ctx.lang, 'receipt_again', 'receipt'), nav(ctx.lang, 'support', 'support')]]);
  if (isDecisionView(p.view)) return decisionNotice(ctx, p.view);
  // MC-TELEGRAM-RACE-001: a "being verified / awaiting review" notice is sent only while that is still true at the moment of sending.
  if ((p.view === 'claim_received' || p.view === 'claim_manual' || p.view === 'claim_open') && !(await stillPending(env.DB, chatId, p.enrollmentId, p.claimId))) return null;
  if (p.view === 'invite_unavailable') {
    // Read-only re-check (the outbox already gave up; no further link attempt): stay silent if a link was shown or used meanwhile.
    const waiting = await env.DB.prepare(
      `SELECT 1 FROM entitlements t JOIN participants p ON p.id = t.participant_id
       WHERE p.telegram_user_id = ? AND t.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id)
         AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.entitlement_id = t.id AND i.notified_at IS NOT NULL)`,
    ).bind(chatId).first();
    return waiting ? inviteView(ctx, { kind: 'unavailable' }) : null;
  }
  if (isSubmitView(p.view)) return submitView(ctx, p.view);
  if (!p.jobId) return null;
  const f = await getFlow(env.DB, chatId);
  if (!f || f.job_id !== p.jobId || f.step !== 'claim_processing') return null;
  const r = await jobResult(env.DB, p.jobId);
  if (!r) return null;
  const next = afterReceipt(r);
  return next.kind === 'submit' ? submitView(ctx, await submitFromFlow(env, chatId, f, next.reference, true)) : receiptPromptFor(ctx, f, next.key);
}

/**
 * Sends one reply, split into as many messages as it needs (nothing is cut off), in order, with the buttons under the
 * last part. A failed part stops the rest (no gap, no reordering) and throws; the caller decides whether that matters.
 * Every reply that can be long (About) is read-only, so asking again (/about, /help) is the recovery.
 */
export async function sendReply(env: Env, chatId: string, r: BotReply, fromPart = 0) {
  const { text, reply_markup, parse_mode } = typeof r === 'string' ? { text: r, reply_markup: undefined, parse_mode: undefined } : r;
  const parts = parse_mode ? splitMessage(text) : splitMessage(text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).map(unescapeHtml);
  const send = telegram(env);
  for (const [i, part] of parts.entries()) {
    if (i < fromPart) continue; // 029A: a deferred reply resumes after the parts already delivered
    const last = i === parts.length - 1;
    const body = (text: string, markup: unknown) => ({ chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...(parse_mode ? { parse_mode } : {}), ...(markup ? { reply_markup: markup } : {}) });
    const markup = last ? reply_markup : undefined;
    // Custom emoji (WO-14) are an upgrade only: if Telegram refuses them, the same part goes out once as standard Unicode.
    if (parse_mode && hasCustomEmoji()) {
      try {
        await send('sendMessage', body(withCustomEmoji(part), markup));
        continue;
      } catch (e) {
        if (!(e instanceof TelegramApiError && e.code === 400)) throw Object.assign(e as Error, { sentParts: i });
        if (markup) (markup as { inline_keyboard: Button[][] }).inline_keyboard.forEach((row) => row.forEach((b) => delete b.icon_custom_emoji_id));
      }
    }
    try {
      await send('sendMessage', body(part, markup));
    } catch (e) {
      throw Object.assign(e as Error, { sentParts: i }); // 029A: how many parts went out before the failure
    }
  }
}
const unescapeHtml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Queues N07 for a rejected claim (outbox, rendered at delivery in the customer's language). */
export const queueRejectionNotice = (db: D1Database, tgId: string, claimId: string, view: 'claim_rejected' | 'verification_timeout' | 'manual_wrong_account' | 'manual_failed' | DecisionView = 'claim_rejected', when?: Guard) =>
  outboxStmt(db, 'customer', `rejected:${claimId}`, { chatId: tgId, view, claimId }, when); // one notice per claim, whatever ended it

/** MC-039A: this enrollment (older rows name no claim: any of the customer's) has been approved since the notice was queued. */
const approvedSince = async (db: D1Database, tgId: string, claimId?: string) =>
  !!(await db
    .prepare(
      `SELECT 1 FROM allocations a JOIN enrollments e ON e.id = a.enrollment_id JOIN participants p ON p.id = e.participant_id
       WHERE p.telegram_user_id = ? AND (? IS NULL OR a.enrollment_id = (SELECT enrollment_id FROM payment_claims WHERE id = ?))`,
    )
    .bind(tgId, claimId ?? null, claimId ?? null)
    .first());

// ---- 022: manual CBE decisions, PDF refusal, per-chat send ordering ----
const DECISION_VIEWS = ['transaction_used', 'manual_resubmit', 'manual_not_found', 'amount_discrepancy'] as const;
export type DecisionView = (typeof DECISION_VIEWS)[number];
const isDecisionView = (v: unknown): v is DecisionView => (DECISION_VIEWS as readonly unknown[]).includes(v);
/** The customer wording for a reviewer's decision code (payments/manual.ts). Unlisted codes use EN-29. */
export function manualDecisionView(reasons: string[]): DecisionView | null {
  if (reasons.includes('transaction_already_used')) return 'transaction_used';
  if (reasons.includes('resubmission_requested')) return 'manual_resubmit';
  if (reasons.includes('payment_not_found')) return 'manual_not_found';
  if (reasons.includes('insufficient_amount')) return 'amount_discrepancy';
  return null;
}
/** 032: reviewer decisions that keep EN-29's buttons but now say which check failed (only when the reviewer recorded that reason). */
// MC-039A: a missing merchant SMS is a delay, not a failed payment: the approved "delayed, do not pay again" text (D-109).
export const manualRejectView = (code: string) => (code === 'wrong_receiving_account' ? 'manual_wrong_account' : code === 'failed_payment' ? 'manual_failed' : code === 'merchant_sms_not_received' ? 'verification_timeout' : null);
function decisionNotice(ctx: Ctx, v: DecisionView): BotReply {
  const L = ctx.lang;
  const again = v === 'manual_resubmit' || v === 'manual_not_found' ? [nav(L, 'receipt_again', 'receipt')] : [];
  return view(ctx, msg(ctx, v), [[...again, nav(L, 'support', 'support')]]);
}
async function reopenWaitView(ctx: Ctx): Promise<BotReply> {
  const last = await ctx.env.DB.prepare(
    `SELECT c.decided_at FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id
     WHERE p.telegram_user_id = ? AND c.route = 'manual' AND c.status = 'rejected' ORDER BY c.created_at DESC LIMIT 1`,
  ).bind(ctx.who.id).first<{ decided_at: string | null }>();
  const at = last?.decided_at ? new Date(Date.parse(last.decided_at) + 24 * 3600_000).toISOString() : nowIso();
  return view(ctx, msg(ctx, 'manual_reopen_wait', { retry_at_EAT: addisDateTime(at) }), [[nav(ctx.lang, 'support', 'support'), nav(ctx.lang, 'menu', 'menu')]]);
}
function pdfRefused(ctx: Ctx, f: Flow): Promise<BotReply> {
  return saveFlow(ctx.env.DB, ctx.who.id, { ...f, step: f.step === 'claim_reference' ? 'claim_reference' : 'claim_receipt' }).then((n) =>
    view(ctx, msg(ctx, 'pdf_not_supported'), [[flowBtn(ctx.lang, 'manual', n.nonce, 'man'), nav(ctx.lang, 'cancel', 'cancel')]]),
  );
}
/** The customer's enrollment still has an open claim and is unpaid (the exact enrollment when known). */
async function stillPending(db: D1Database, tgId: string, enrollmentId?: string, claimId?: string) {
  // 023: scoped to the attempt the notice was written for (older rows carry no claimId: the enrollment's open attempt, as before).
  const row = await db
    .prepare(
      `SELECT 1 FROM enrollments e JOIN participants p ON p.id = e.participant_id
       WHERE p.telegram_user_id = ? AND e.status = 'pending_payment' AND (? IS NULL OR e.id = ?)
         AND EXISTS (SELECT 1 FROM payment_claims c WHERE c.enrollment_id = e.id AND c.status IN ('pending', 'review') AND (? IS NULL OR c.id = ?))`,
    )
    .bind(tgId, enrollmentId ?? null, enrollmentId ?? null, claimId ?? null, claimId ?? null)
    .first();
  return !!row;
}
const HOLD_MS = 30_000; // bounded: a reply that never finished frees the chat by itself
// 023: each update (webhook, finished receipt, outbox notice) releases only the holds it created, so a concurrent unrelated
// reply to the same customer cannot free another request's hold early and let an invitation overtake its "being verified".
const holdScope = new AsyncLocalStorage<string[]>();
export const withHoldScope = <T>(fn: () => Promise<T>) => holdScope.run([], fn);
/** Marks the chat as having a reply in flight (an outbox row that is never sent itself). */
export const holdChat = (db: D1Database, tgId: string) => {
  const id = randomId('o_');
  holdScope.getStore()?.push(id);
  return db
    .prepare(`INSERT INTO outbox (id, kind, dedupe_key, payload, status, next_attempt_at, created_at, chat_id, sending_until) VALUES (?, 'hold', ?, '{}', 'skipped', ?, ?, ?, ?)`)
    .bind(id, `hold:${randomId('', 16)}`, nowIso(), nowIso(), tgId, new Date(clock.now() + HOLD_MS).toISOString());
};
/** The reply was sent (or failed): the holds this update created may go (outside a scope: every hold of the chat, as before). */
export const releaseChat = async (db: D1Database, tgId: string) => {
  const mine = holdScope.getStore();
  if (!mine) return db.prepare(`UPDATE outbox SET sending_until = NULL WHERE chat_id = ? AND kind = 'hold' AND sending_until IS NOT NULL`).bind(tgId).run();
  const ids = mine.splice(0);
  if (ids.length) await db.prepare(`UPDATE outbox SET sending_until = NULL WHERE chat_id = ? AND kind = 'hold' AND id IN (${ids.map(() => '?').join(',')})`).bind(tgId, ...ids).run();
};

// ---- Free text, buttons, commands ----
export async function plainText(env: Env, who: Who, text: string): Promise<BotReply> {
  const ctx = await ctxOf(env, who);
  if (text.trim() && (await takeCompose(env, who.id))) return supportText(ctx, text.trim());
  const f = await getFlow(env.DB, who.id);
  if (f) return flowText(ctx, f, text);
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
  // 039D: an offer sent before the programme was switched off may show an influencer price: the current offer comes first.
  complete: (ctx) => (config(ctx.env).influencerProgram ? completeRegistration(ctx) : register(ctx)),
  confirm: completeRegistration,
  video,
  about,
  support,
  payinfo: paymentInfo,
  receipt: pay,
  status,
  access,
  menu,
  cancel,
  continue: async (ctx) => {
    const f = await getFlow(ctx.env.DB, ctx.who.id);
    return f ? flowPrompt(ctx, f) : home(ctx);
  },
  language: (ctx) => languagePicker(ctx.env, 'm'),
  sreply: support, // Reply under a support answer
  scancel: async (ctx) => (await endCompose(ctx.env, ctx.who.id), menu(ctx)),
};

/**
 * Inline button presses (customer side). Callback data is untrusted: only these exact shapes are accepted, menu and
 * language buttons expire with their message, and flow buttons need the current step's nonce. The caller has already
 * checked the press comes from the chat owner in a private chat.
 */
export async function customerCallback(env: Env, who: Who, data: string, messageDate: number | undefined): Promise<BotReply> {
  const fresh = !!messageDate && clock.now() / 1000 - messageDate <= NAV_BUTTON_MAX_AGE_S;
  const lang = /^l:(en|am):([sbma])$/.exec(data);
  if (lang && fresh) {
    const p = await ensureParticipant(env.DB, who.id);
    const firstTime = !isLang(p.language);
    await env.DB.prepare('UPDATE participants SET language = ? WHERE id = ?').bind(lang[1], p.id).run();
    const ctx: Ctx = { env, who, lang: lang[1] as Lang };
    const f = await getFlow(env.DB, who.id);
    const next = (f ? await flowPrompt(ctx, f) : lang[2] === 'a' ? await about(ctx) : await home(ctx, { badLink: lang[2] === 'b' && firstTime })) as { text: string };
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
  about: async (env, who) => {
    const p = await participantByTelegram(env.DB, who.id);
    return about(await ctxOf(env, who, p), p);
  },
  masterclass: async (env, who) => customerCommands.about!(env, who, []),
  register: viaCtx(register),
  pay: viaCtx(pay),
  status: viaCtx(status),
  payment: viaCtx(status),
  access: viaCtx(access),
  link: viaCtx(access),
  cancel: viaCtx(cancel),
  support: viaCtx(support),
  help: viaCtx(menu),
  video: viaCtx(video),
  language: async (env) => languagePicker(env, 'm'),
};

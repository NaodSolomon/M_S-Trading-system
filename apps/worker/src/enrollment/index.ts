// External web enrollment (gated by PAYMENT_FLOW_ENABLED, policy decision D01).
// Identity: Telegram Login Widget payload verified server-side; browser-supplied IDs are never trusted.
import type { Context, Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { claimRequest, enrollRequest } from '@mc/contracts';
import { extractReceiptHints, isUnresolvedReference, maskId, normalizePayerHint, normalizeReference } from '@mc/domain';
import { auditStmt, clock, config, getCampaign, nowIso, randomId, sha256Hex, timingSafeEqual, type Env } from '../core.ts';
import { tryMatchClaim } from '../payments/index.ts';
import { categoryOfRow, choiceLabels, participantByTelegram, priceOf, QUESTION, recordFirstTouch } from '../attribution/index.ts';
import { processOutbox } from '../jobs/outbox.ts';
import { PAGE, PAGE_CSP } from './page.ts';
import { FAVICON_PNG_B64, LOGO_PNG_B64 } from './brand-assets.ts';

const png = (b64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
const LOGO = png(LOGO_PNG_B64);
const FAVICON = png(FAVICON_PNG_B64);

const LOGIN_MAX_AGE_S = 600;
const MAX_CLAIMS_PER_ENROLLMENT = 5;
const COOKIE = 'mc_key';

type C = Context<{ Bindings: Env }>;

/** https://core.telegram.org/widgets/login#checking-authorization */
export async function verifyTelegramLogin(data: Record<string, unknown>, botToken: string): Promise<boolean> {
  const { hash, ...fields } = data;
  const checkString = Object.keys(fields)
    .filter((k) => fields[k] !== undefined)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secret = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(botToken));
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(checkString)));
  const hex = Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
  const age = clock.now() / 1000 - Number(fields.auth_date);
  return typeof hash === 'string' && timingSafeEqual(hex, hash) && age <= LOGIN_MAX_AGE_S && age >= -60;
}

type EnrollmentRow = { id: string; participant_id: string; affiliate_id: string | null; price_minor: number; status: string; created_at: string; pricing_basis: string | null; direct_price_minor: number };

function enrollmentByKeyHash(db: D1Database, keyHash: string) {
  return db.prepare('SELECT e.*, c.direct_price_minor FROM enrollments e JOIN campaigns c ON c.id = e.campaign_id WHERE e.web_key_hash = ?').bind(keyHash).first<EnrollmentRow>();
}

async function enrollmentFromCookie(c: C) {
  const key = getCookie(c, COOKIE);
  return key ? enrollmentByKeyHash(c.env.DB, await sha256Hex(key)) : null;
}

async function statusBody(db: D1Database, e: EnrollmentRow) {
  const claims = await db
    .prepare(`SELECT id, provider, reference_norm, status FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 5`)
    .bind(e.id)
    .all<{ id: string; provider: string; reference_norm: string; status: string }>();
  const access = await db
    .prepare(
      `SELECT t.status AS entitlement,
              EXISTS (SELECT 1 FROM invites i WHERE i.entitlement_id = t.id AND i.invite_link IS NOT NULL) AS invited,
              EXISTS (SELECT 1 FROM joins j WHERE j.entitlement_id = t.id) AS joined
       FROM entitlements t WHERE t.enrollment_id = ?`,
    )
    .bind(e.id)
    .first<{ entitlement: string; invited: number; joined: number }>();
  return {
    enrollmentId: e.id,
    status: e.status,
    priceMinor: e.price_minor,
    currency: 'ETB',
    discounted: e.price_minor < e.direct_price_minor,
    pricingBasis: e.pricing_basis ?? 'legacy',
    claims: claims.results.map((x) => ({ id: x.id, provider: x.provider, reference: maskId(x.reference_norm), status: x.status })),
    access: { entitled: access?.entitlement === 'active', invited: !!access?.invited, joined: !!access?.joined },
  };
}

export function mountEnrollment(app: Hono<{ Bindings: Env }>) {
  app.get('/', (c) => {
    c.header('content-security-policy', PAGE_CSP);
    c.header('x-frame-options', 'DENY');
    return c.html(PAGE);
  });

  const image = (bytes: Uint8Array<ArrayBuffer>) => () => new Response(bytes, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
  app.get('/brand/logo.png', image(LOGO));
  app.get('/favicon.png', image(FAVICON));

  app.get('/api/config', async (c) => {
    const camp = await getCampaign(c.env.DB);
    return c.json({
      enrollmentOpen: config(c.env).paymentFlow && camp?.status === 'active',
      botUsername: c.env.TELEGRAM_BOT_USERNAME ?? null,
      campaign: camp && { name: camp.name, directPriceMinor: camp.direct_price_minor, referralPriceMinor: camp.referral_price_minor },
    });
  });

  app.post('/api/enroll', async (c) => {
    if (!config(c.env).paymentFlow) return c.json({ error: 'enrollment_disabled' }, 503);
    const body = enrollRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const token = c.env.TELEGRAM_BOT_TOKEN;
    if (!token) return c.json({ error: 'enrollment_disabled' }, 503);
    const tgLogin = body.data.telegram;
    if (!(await verifyTelegramLogin(tgLogin, token))) return c.json({ error: 'telegram_login_invalid' }, 401);

    const db = c.env.DB;
    const camp = await getCampaign(db);
    const now = clock.now();
    if (!camp || camp.status !== 'active' || now < Date.parse(camp.opens_at) || now >= Date.parse(camp.closes_at)) return c.json({ error: 'campaign_not_open' }, 409);

    let affiliateId: string | null = null;
    if (body.data.ref) {
      const aff = await db.prepare('SELECT id FROM affiliates WHERE campaign_id = ? AND code = ? AND active = 1').bind(camp.id, body.data.ref.toUpperCase()).first<{ id: string }>();
      if (!aff) return c.json({ error: 'unknown_referral_code' }, 400);
      affiliateId = aff.id;
    }

    const tgId = String(tgLogin.id);
    // Source must be known before the price is fixed. Checked before the login is marked used, so the page can
    // ask the question and resubmit the same signed login.
    const known = await participantByTelegram(db, tgId);
    const hasEnrollment = known && (await db.prepare('SELECT 1 FROM enrollments WHERE participant_id = ?').bind(known.id).first());
    if (!known?.acquisition_source && !affiliateId && !body.data.source && !hasEnrollment) return c.json({ error: 'source_required', question: QUESTION, choices: choiceLabels(c.env) }, 409);

    const replay = await db.prepare('INSERT OR IGNORE INTO auth_replays (hash, created_at) VALUES (?, ?)').bind(tgLogin.hash, nowIso()).run();
    if (replay.meta.changes !== 1) return c.json({ error: 'telegram_login_replayed' }, 401);

    const name = [tgLogin.first_name, tgLogin.last_name].filter(Boolean).join(' ').slice(0, 128) || null;
    await db
      .prepare(
        'INSERT INTO participants (id, telegram_user_id, display_name, created_at, registration_started_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (telegram_user_id) DO UPDATE SET display_name = excluded.display_name, registration_started_at = COALESCE(registration_started_at, excluded.registration_started_at)',
      )
      .bind(randomId('p_'), tgId, name, nowIso(), nowIso())
      .run();
    let participant = (await participantByTelegram(db, tgId))!;
    // First touch: an existing source always wins; otherwise a validated link, otherwise the self-reported answer.
    if (!participant.acquisition_source && (affiliateId || body.data.source)) {
      await (affiliateId ? recordFirstTouch(db, participant.id, 'influencer1', 'affiliate_link', affiliateId) : recordFirstTouch(db, participant.id, body.data.source!, 'self_reported'));
      participant = (await participantByTelegram(db, tgId))!;
    }
    const category = categoryOfRow(participant);

    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
    const keyHash = await sha256Hex(key);
    const enrollmentId = randomId('e_');
    const enrollmentAffiliate = category === 'influencer1_link' ? participant.attribution_affiliate_id : null;
    const ins = await db
      .prepare(
        `INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, web_key_hash, created_at, pricing_basis)
         VALUES (?, ?, ?, ?, ?, 'ETB', ?, ?, ?) ON CONFLICT (campaign_id, participant_id) DO NOTHING`,
      )
      .bind(enrollmentId, camp.id, participant.id, enrollmentAffiliate, priceOf(c.env, camp, category), keyHash, nowIso(), category)
      .run();
    if (ins.meta.changes === 1) {
      await auditStmt(db, `tg:${tgId}`, 'enrollment_created', enrollmentId, { pricingBasis: category }).run();
    } else {
      // Returning participant (new device/browser). Attribution and price stay as first recorded.
      await db.prepare('UPDATE enrollments SET web_key_hash = ? WHERE campaign_id = ? AND participant_id = ?').bind(keyHash, camp.id, participant.id).run();
    }
    setCookie(c, COOKIE, key, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/api', maxAge: 30 * 86400 });
    const e = (await enrollmentByKeyHash(db, keyHash))!;
    return c.json({ ...(await statusBody(db, e)), alreadyEnrolled: ins.meta.changes !== 1 });
  });

  app.get('/api/enrollment', async (c) => {
    const e = await enrollmentFromCookie(c);
    return e ? c.json(await statusBody(c.env.DB, e)) : c.json({ error: 'not_enrolled' }, 401);
  });

  app.post('/api/claims', async (c) => {
    if (!config(c.env).paymentFlow) return c.json({ error: 'enrollment_disabled' }, 503);
    const e = await enrollmentFromCookie(c);
    if (!e) return c.json({ error: 'not_enrolled' }, 401);
    const db = c.env.DB;
    if ((await getCampaign(db))?.status !== 'active') return c.json({ error: 'enrollment_paused' }, 409);
    if (e.status !== 'pending_payment') return c.json({ error: `enrollment_${e.status}` }, 409);
    const body = claimRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const ref = normalizeReference(body.data.reference);
    if (!ref || isUnresolvedReference(ref)) return c.json({ error: 'invalid_reference' }, 400);
    // No automatic over/underpayment acceptance: the order price is the only valid amount.
    if (body.data.amountMinor !== e.price_minor) return c.json({ error: 'amount_must_equal_price', priceMinor: e.price_minor }, 400);
    const count = await db.prepare('SELECT count(*) n FROM payment_claims WHERE enrollment_id = ?').bind(e.id).first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_CLAIMS_PER_ENROLLMENT) return c.json({ error: 'too_many_claims' }, 429);

    const payerHint = normalizePayerHint(body.data.payerHint);
    const claimId = randomId('c_');
    try {
      await db.batch([
        db
          .prepare(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, payer_hint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(claimId, e.id, body.data.provider, ref, body.data.amountMinor, payerHint, nowIso()),
        auditStmt(db, `enrollment:${e.id}`, 'claim_submitted', claimId),
      ]);
    } catch {
      return c.json({ error: 'claim_already_open' }, 409);
    }
    const outcome = await tryMatchClaim(c.env, claimId);
    try {
      c.executionCtx.waitUntil(processOutbox(c.env));
    } catch {
      // no ExecutionContext in unit tests
    }
    return c.json({ claimId, outcome }, 201);
  });

  app.post('/api/receipt-hints', async (c) => {
    // Untrusted QR text decoded on the user's device; we only suggest field values.
    const text = await c.req.text();
    if (text.length > 2000) return c.json({ error: 'too_large' }, 413);
    return c.json(extractReceiptHints(text));
  });
}

// TEST-ONLY. The customer website and its /api routes were removed from the Worker (WO-098). Many payment tests
// were written against those routes, so this harness keeps three of them as a direct entry point into the SAME
// shared services the bot uses (createEnrollment, submitClaim, first-touch attribution, price rules). Nothing here
// is part of any Worker build; `call()` in env.ts sends /api/* requests here and everything else to the real app.
// Identity is the signed Telegram login the tests build (telegramLogin); signature checks were website-only and
// are not re-tested here.
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { claimRequest, enrollRequest } from '@mc/contracts';
import { maskId } from '@mc/domain';
import { config, getCampaign, nowIso, randomId, sha256Hex, type Env } from '../../apps/worker/src/core.ts';
import { choiceLabels, participantByTelegram, QUESTION, recordFirstTouch } from '../../apps/worker/src/attribution/index.ts';
import { createEnrollment, enrollmentOpen, submitClaim } from '../../apps/worker/src/enrollment/service.ts';

type C = Context<{ Bindings: Env }>;
type EnrollmentRow = { id: string; status: string; price_minor: number; direct_price_minor: number; pricing_basis: string | null };
const COOKIE = 'mc_key';

const byKeyHash = (db: D1Database, keyHash: string) =>
  db.prepare('SELECT e.*, COALESCE(c.reference_price_minor, c.direct_price_minor) AS direct_price_minor FROM enrollments e JOIN campaigns c ON c.id = e.campaign_id WHERE e.web_key_hash = ?').bind(keyHash).first<EnrollmentRow>();

async function fromCookie(c: C) {
  const key = getCookie(c, COOKIE);
  return key ? byKeyHash(c.env.DB, await sha256Hex(key)) : null;
}

async function statusBody(db: D1Database, e: EnrollmentRow) {
  const claims = await db.prepare('SELECT id, provider, reference_norm, status FROM payment_claims WHERE enrollment_id = ? ORDER BY created_at DESC LIMIT 5').bind(e.id).all<{ id: string; provider: string; reference_norm: string; status: string }>();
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

export const harness = new Hono<{ Bindings: Env }>();

harness.post('/api/enroll', async (c) => {
  if (!config(c.env).paymentFlow) return c.json({ error: 'enrollment_disabled' }, 503);
  const body = enrollRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_request' }, 400);
  const db = c.env.DB;
  const camp = await getCampaign(db);
  if (!camp || !enrollmentOpen(c.env, camp)) return c.json({ error: 'campaign_not_open' }, 409);
  let affiliateId: string | null = null;
  if (body.data.ref) {
    const aff = await db.prepare('SELECT id FROM affiliates WHERE campaign_id = ? AND code = ? AND active = 1').bind(camp.id, body.data.ref.toUpperCase()).first<{ id: string }>();
    if (!aff) return c.json({ error: 'unknown_referral_code' }, 400);
    affiliateId = aff.id;
  }
  const tgId = String(body.data.telegram.id);
  const known = await participantByTelegram(db, tgId);
  const hasEnrollment = known && (await db.prepare('SELECT 1 FROM enrollments WHERE participant_id = ?').bind(known.id).first());
  if (!known?.acquisition_source && !affiliateId && !body.data.source && !hasEnrollment) return c.json({ error: 'source_required', question: QUESTION, choices: choiceLabels(c.env) }, 409);
  await db
    .prepare('INSERT INTO participants (id, telegram_user_id, display_name, created_at, registration_started_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (telegram_user_id) DO UPDATE SET registration_started_at = COALESCE(registration_started_at, excluded.registration_started_at)')
    .bind(randomId('p_'), tgId, body.data.telegram.first_name ?? null, nowIso(), nowIso())
    .run();
  let participant = (await participantByTelegram(db, tgId))!;
  if (!participant.acquisition_source && (affiliateId || body.data.source)) {
    await (affiliateId ? recordFirstTouch(db, participant.id, 'influencer1', 'affiliate_link', affiliateId) : recordFirstTouch(db, participant.id, body.data.source!, 'self_reported'));
    participant = (await participantByTelegram(db, tgId))!;
  }
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
  const keyHash = await sha256Hex(key);
  const made = await createEnrollment(c.env, camp, participant, keyHash, `tg:${tgId}`);
  if ('error' in made) return c.json({ error: made.error, question: QUESTION, choices: choiceLabels(c.env) }, 409);
  if (!made.created) await db.prepare('UPDATE enrollments SET web_key_hash = ? WHERE campaign_id = ? AND participant_id = ?').bind(keyHash, camp.id, participant.id).run();
  setCookie(c, COOKIE, key, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/api' });
  return c.json({ ...(await statusBody(db, (await byKeyHash(db, keyHash))!)), alreadyEnrolled: !made.created });
});

harness.get('/api/enrollment', async (c) => {
  const e = await fromCookie(c);
  return e ? c.json(await statusBody(c.env.DB, e)) : c.json({ error: 'not_enrolled' }, 401);
});

harness.post('/api/claims', async (c) => {
  if (!config(c.env).paymentFlow) return c.json({ error: 'enrollment_disabled' }, 503);
  const e = await fromCookie(c);
  if (!e) return c.json({ error: 'not_enrolled' }, 401);
  if ((await getCampaign(c.env.DB))?.status !== 'active') return c.json({ error: 'enrollment_paused' }, 409);
  if (e.status !== 'pending_payment') return c.json({ error: `enrollment_${e.status}` }, 409);
  const body = claimRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'invalid_request' }, 400);
  // The bot never lets a customer state an amount; the old route refused anything but the fixed price. Kept for the tests.
  if (body.data.amountMinor !== e.price_minor) return c.json({ error: 'amount_must_equal_price', priceMinor: e.price_minor }, 400);
  const r = await submitClaim(c.env, e, body.data.provider, body.data.reference, body.data.payerHint, `enrollment:${e.id}`);
  if ('error' in r) return c.json({ error: r.error }, r.error === 'too_many_claims' ? 429 : r.error === 'invalid_reference' ? 400 : 409);
  return c.json({ claimId: r.claimId, outcome: r.outcome }, 201);
});

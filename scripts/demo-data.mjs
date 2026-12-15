// LOCAL DEMO ONLY. Loads a deterministic SYNTHETIC campaign (the three active sources, pending answers, legacy users, every lifecycle state,
// Addis day-boundary cases) into an ISOLATED local D1 copy, then checks the dashboard API against totals this
// script computes itself from the records it generated (it does not reuse the Worker's analytics code).
//
//   npm run db:migrate:demo; npm run db:seed:demo      (fresh isolated database: apps/worker/.wrangler/state-demo2)
//   npm run dev:demo                                    (second terminal: Worker on 127.0.0.1:8789)
//   npm run demo:data                                   (load once, then check; re-running only checks)
//
// Refuses the default database (.wrangler/state, the owner's 8787 instance). Every value is invented and marked
// SYNTHETIC; Telegram ids are in the unused 8000000001+ range; no real payment data.
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: { persist: { type: 'string', default: '.wrangler/state-demo2' }, base: { type: 'string', default: 'http://127.0.0.1:8789' }, admin: { type: 'string', default: '9000001' }, out: { type: 'string' } } });
if (/^(\.\/)?\.wrangler\/state\/?$/.test(opt.persist.replace(/\\/g, '/'))) {
  console.error('Refusing the default local database (.wrangler/state). Use an isolated --persist directory.');
  process.exit(2);
}
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(opt.base)) {
  console.error('--base must be a local http://127.0.0.1:<port> instance.');
  process.exit(2);
}

const workerDir = join(import.meta.dirname, '..', 'apps', 'worker');
const wranglerJs = join(import.meta.dirname, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const d1 = (args) => execFileSync(process.execPath, [wranglerJs, 'd1', 'execute', 'DB', '--local', '--persist-to', opt.persist, ...args], { cwd: workerDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const d1q = (sql) => { const out = d1(['--json', '--command', sql]); return JSON.parse(out.slice(out.indexOf('[')))[0].results; };

// ---- Time: Africa/Addis_Ababa is UTC+3 all year ----
const DAY = 86400_000, H = 3600_000, M = 60_000;
const addisDate = (t) => new Date(t + 3 * H).toISOString().slice(0, 10);
const dayStart = (date) => Date.parse(`${date}T00:00:00.000Z`) - 3 * H;
const iso = (t) => new Date(t).toISOString();

// The generation time is stored with the data, so a later check regenerates exactly the same records.
const loaded = d1q(`SELECT value FROM settings WHERE key = 'demo_generated_at'`)[0]?.value;
const NOW = loaded ? Number(loaded) : Date.now();
const anchor = addisDate(NOW);
const realToday = dayStart(addisDate(Date.now())); // the API's today/yesterday/7d follow the real clock
const today = dayStart(anchor);
const DAYS = 12; // demo campaign: 11 completed days + today
const opensAt = today - (DAYS - 1) * DAY;

// ---- Deterministic generator (mulberry32) ----
let seed = 0x4d535452; // fixed: the same anchor day always yields the same dataset
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (weights) => { let r = rnd() * weights.reduce((a, [, w]) => a + w, 0); for (const [v, w] of weights) if ((r -= w) < 0) return v; return weights.at(-1)[0]; };

const REG = 330000, DISC = 300000, ORG = 315000; // reference (never charged) / influencer price / M_S Trading price
// Final rules (MC-INTEGRATION-005A, D21): Influencer 1 by link only; Influencer 2 and M_S Trading by the two-option
// question; 'pending' = question not answered. Retired answers cannot be inserted any more (migration 0003), so the
// demo shows legacy only as pre-attribution users; retired-answer handling is covered by the automated tests.
const CATS = [['influencer1_link', 35], ['influencer2', 30], ['client_ads', 28], ['pending', 7]];
const SRC = { influencer1_link: ['influencer1', 'affiliate_link'], influencer2: ['influencer2', 'self_reported'], client_ads: ['client_ads', 'self_reported'], legacy: ['legacy', 'legacy'], pending: [null, null] };
const ACTIVE = ['influencer1_link', 'influencer2', 'client_ads'];
const discounted = (cat) => ['influencer1_link', 'influencer2'].includes(cat);

const P = [], E = [], C = [], K = [], A = [], T = [], I = [], J = [];
let n = 0;
function person(cat, created, { lifecycle = true } = {}) {
  n++;
  const id = `pdemo${String(n).padStart(4, '0')}`;
  const tg = String(8000000000 + n);
  const [source, method] = SRC[cat];
  const p = { id, tg, cat, created, source, method, affId: cat === 'influencer1_link' ? 'aff1' : null, selAt: source && cat !== 'legacy' ? created + (cat === 'influencer1_link' ? 0 : M) : null, regAt: null };
  P.push(p);
  if (!lifecycle) return p;
  const cap = (t) => Math.min(t, NOW - M); // nothing is in the future
  if (cat === 'pending') { if (rnd() < 0.25) p.regAt = cap(created + 3 * M); return p; } // can't enroll without a source
  if (rnd() > 0.78) return p;
  p.regAt = cap(created + 5 * M);
  if (rnd() > 0.85) return p;
  const price = discounted(cat) ? DISC : ORG;
  const e = { id: `edemo${n}`, pid: id, created: cap(created + 12 * M), price, status: 'pending_payment', refundedAt: null, basis: cat, affId: p.affId };
  E.push(e);
  if (rnd() > 0.87) return p;
  const provider = rnd() < 0.55 ? 'cbe' : 'telebirr';
  const ref = `${provider === 'cbe' ? 'FTDEMO' : 'TBDEMO'}${String(n).padStart(4, '0')}`;
  const claimAt = cap(created + 25 * M);
  const outcome = pick([['approved', 76], ['review', 14], ['rejected', 10]]);
  const c = { id: `cdemo${n}`, eid: e.id, provider, ref, amount: price, status: outcome, created: claimAt, decidedAt: outcome === 'review' ? null : cap(claimAt + 40 * M) };
  C.push(c);
  if (outcome !== 'approved') return p;
  K.push({ id: `kdemo${n}`, provider, ref, amount: price, status: 'allocated', occurred: claimAt - 2 * M, received: claimAt - M });
  A.push({ id: `ademo${n}`, kid: `kdemo${n}`, cid: c.id, eid: e.id, created: c.decidedAt });
  e.status = 'paid';
  const ent = { id: `tdemo${n}`, eid: e.id, pid: id, status: 'active', created: c.decidedAt, revokedAt: null };
  T.push(ent);
  const inv = { id: `idemo${n}`, tid: ent.id, tg, created: cap(c.decidedAt + M), status: 'active' };
  I.push(inv);
  if (rnd() < 0.85) { inv.status = 'consumed'; J.push({ id: `jdemo${n}`, tid: ent.id, iid: inv.id, tg, joined: cap(inv.created + 20 * M) }); }
  return p;
}

for (let d = 0; d < DAYS; d++) {
  const ds = opensAt + d * DAY;
  const span = Math.max(0, Math.min(20 * H, (d === DAYS - 1 ? NOW - ds - 2 * H : 20 * H)));
  const count = d === DAYS - 1 ? 6 : 6 + Math.floor(rnd() * 9);
  for (let i = 0; i < count && span > 0; i++) person(pick(CATS), ds + 30 * M + Math.floor(rnd() * span));
}
// Day-boundary cases (WO-051 #40): exactly 00:00:00.000 Addis yesterday belongs to yesterday; 1 ms before does not.
person('client_ads', today - DAY, { lifecycle: false });
person('influencer2', today - DAY - 1, { lifecycle: false });
// Pre-campaign users with no evidence of a source: "legacy", one of them paid the regular price.
for (let i = 0; i < 3; i++) person('legacy', opensAt - 3 * DAY + i * H, { lifecycle: false });
{
  const p = P.at(-1);
  const e = { id: 'edemolegacy', pid: p.id, created: opensAt + 2 * H, price: REG, status: 'paid', refundedAt: null, basis: null, affId: null };
  E.push(e);
  C.push({ id: 'cdemolegacy', eid: e.id, provider: 'cbe', ref: 'FTDEMOLEG1', amount: REG, status: 'approved', created: opensAt + 3 * H, decidedAt: opensAt + 4 * H });
  K.push({ id: 'kdemolegacy', provider: 'cbe', ref: 'FTDEMOLEG1', amount: REG, status: 'allocated', occurred: opensAt + 2 * H, received: opensAt + 2 * H });
  A.push({ id: 'ademolegacy', kid: 'kdemolegacy', cid: 'cdemolegacy', eid: e.id, created: opensAt + 4 * H });
}
// One refund (paid -> refunded, access revoked) and one access revocation without a refund.
const paidE = E.filter((e) => e.status === 'paid' && e.id !== 'edemolegacy');
const refunded = paidE[3], revokedOnly = paidE[7];
refunded.status = 'refunded';
refunded.refundedAt = Math.min(A.find((a) => a.eid === refunded.id).created + 2 * DAY, NOW - H);
for (const [e, at] of [[refunded, refunded.refundedAt], [revokedOnly, Math.min(A.find((a) => a.eid === revokedOnly.id).created + DAY, NOW - H)]]) {
  const t = T.find((x) => x.eid === e.id);
  t.status = 'revoked';
  t.revokedAt = at;
}
// Credits that are NOT enrollment revenue: an unmatched credit and an unresolved CBE receipt-link credit.
const extraCredits = [
  { id: 'kdemounmatched', provider: 'telebirr', ref: 'TBDEMOUNM1', amount: 250000, status: 'available', occurred: today - 5 * H, received: today - 5 * H },
  { id: 'kdemounresolved', provider: 'cbe', ref: 'RCPTX' + createHash('sha256').update('demo-receipt-link').digest('hex').slice(0, 27).toUpperCase(), amount: REG, status: 'available', occurred: today - 4 * H, received: today - 4 * H, timeSource: 'received' },
];

// ---- Load (once) ----
if (!loaded) {
  const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  const t = (v) => (v === null || v === undefined ? 'NULL' : q(iso(v)));
  const sql = [`-- SYNTHETIC demo dataset, anchor ${anchor}`];
  sql.push(`UPDATE campaigns SET opens_at = ${t(opensAt)} WHERE id = 'mc1'`);
  sql.push(`INSERT INTO devices (id, label, public_key_spki, status, created_at, last_seen_at, last_credit_at, last_status) VALUES ('d_demo', 'Demo receiver (SYNTHETIC)', 'DEMO-NOT-A-KEY-${randomBytes(4).toString('hex')}', 'active', ${t(opensAt)}, ${t(NOW - 10 * M)}, ${t(today - 4 * H)}, '{"smsPermission":true,"queueDepth":0,"app":"synthetic"}')`);
  for (const p of P) sql.push(`INSERT INTO participants (id, telegram_user_id, display_name, created_at, acquisition_source, attribution_method, attribution_affiliate_id, source_selected_at, registration_started_at) VALUES (${q(p.id)}, ${q(p.tg)}, 'Demo user (SYNTHETIC)', ${t(p.created)}, ${q(p.source)}, ${q(p.method)}, ${q(p.affId)}, ${t(p.selAt)}, ${t(p.regAt)})`);
  for (const e of E) sql.push(`INSERT INTO enrollments (id, campaign_id, participant_id, affiliate_id, price_minor, currency, status, web_key_hash, created_at, pricing_basis) VALUES (${q(e.id)}, 'mc1', ${q(e.pid)}, ${q(e.affId)}, ${e.price}, 'ETB', 'pending_payment', '${createHash('sha256').update('demo-' + e.id).digest('hex')}', ${t(e.created)}, ${q(e.basis)})`);
  for (const c of C) sql.push(`INSERT INTO payment_claims (id, enrollment_id, provider, reference_norm, amount_minor, payer_hint, status, review_reason, created_at, decided_at, decided_by) VALUES (${q(c.id)}, ${q(c.eid)}, ${q(c.provider)}, ${q(c.ref)}, ${c.amount}, '0000', ${q(c.status === 'approved' ? 'review' : c.status)}, ${q(c.status === 'rejected' ? 'demo: reference not found' : null)}, ${t(c.created)}, ${c.status === 'rejected' ? t(c.decidedAt) : 'NULL'}, ${c.status === 'rejected' ? q(opt.admin) : 'NULL'})`);
  for (const k of [...K, ...extraCredits]) sql.push(`INSERT INTO incoming_credits (id, source, device_id, event_id, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at, status, time_source) VALUES (${q(k.id)}, 'device', 'd_demo', ${q('ev-' + k.id)}, ${q(k.provider)}, ${q(k.ref)}, ${k.amount}, 'ETB', ${q(k.provider === 'cbe' ? '1234' : '5678')}, '0000', ${q(k.timeSource ? 'dev-cbe-credit-v1' : `synthetic-${k.provider}-v1`)}, 1, ${t(k.occurred)}, ${t(k.received)}, 'available', ${q(k.timeSource ?? 'message')})`);
  for (const a of A) {
    sql.push(`INSERT INTO allocations (id, credit_id, claim_id, enrollment_id, method, actor, reason, created_at) VALUES (${q(a.id)}, ${q(a.kid)}, ${q(a.cid)}, ${q(a.eid)}, 'manual', ${q(opt.admin)}, 'demo: synthetic approval', ${t(a.created)})`);
    sql.push(`UPDATE incoming_credits SET status = 'allocated' WHERE id = ${q(a.kid)}`);
    sql.push(`UPDATE payment_claims SET status = 'approved', decided_at = ${t(a.created)}, decided_by = ${q(opt.admin)} WHERE id = ${q(a.cid)}`);
    sql.push(`UPDATE enrollments SET status = 'paid' WHERE id = ${q(a.eid)}`);
  }
  sql.push(`UPDATE enrollments SET status = 'refunded', refunded_at = ${t(refunded.refundedAt)} WHERE id = ${q(refunded.id)}`);
  for (const x of T) sql.push(`INSERT INTO entitlements (id, enrollment_id, participant_id, status, created_at, revoked_at) VALUES (${q(x.id)}, ${q(x.eid)}, ${q(x.pid)}, ${q(x.status)}, ${t(x.created)}, ${t(x.revokedAt)})`);
  for (const x of I) sql.push(`INSERT INTO invites (id, entitlement_id, telegram_user_id, chat_id, invite_link, status, expires_at, created_at) VALUES (${q(x.id)}, ${q(x.tid)}, ${q(x.tg)}, '-1000000000001', ${q('https://t.me/+DEMO-SYNTHETIC-' + x.id)}, ${q(x.status)}, ${t(x.created + DAY)}, ${t(x.created)})`);
  for (const x of J) sql.push(`INSERT INTO joins (id, entitlement_id, invite_id, telegram_user_id, chat_id, joined_at) VALUES (${q(x.id)}, ${q(x.tid)}, ${q(x.iid)}, ${q(x.tg)}, '-1000000000001', ${t(x.joined)})`);
  sql.push(`INSERT INTO audit_log (at, actor, action, subject, detail) VALUES (${t(NOW)}, 'demo-data', 'demo_dataset_loaded', 'mc1', '{"synthetic":true}')`);
  sql.push(`INSERT INTO settings (key, value) VALUES ('demo_generated_at', '${NOW}')`);
  const file = join(mkdtempSync(join(tmpdir(), 'mc-demo-')), 'demo.sql');
  writeFileSync(file, sql.join(';\n') + ';\n');
  d1(['--file', file]);
  console.log(`Loaded SYNTHETIC demo dataset (anchor ${anchor}): ${P.length} users, ${E.length} enrollments, ${C.length} claims, ${A.length} verified payments.`);
} else {
  console.log(`Demo dataset already loaded (anchor ${anchor}); checking only.`);
}

// ---- Independent expectations ----
const pOf = new Map(P.map((p) => [p.id, p]));
const eOf = new Map(E.map((e) => [e.id, e]));
const inR = (v, s, e) => v !== null && v !== undefined && v >= s && v < e;
function expected(s, e, { cats, provider } = {}) {
  const okP = (p) => !cats || cats.includes(p.cat);
  const okE = (en) => okP(pOf.get(en.pid));
  const allocs = A.filter((a) => okE(eOf.get(a.eid)) && (!provider || C.find((c) => c.id === a.cid).provider === provider));
  const v = allocs.filter((a) => inR(a.created, s, e));
  const rev = v.reduce((t, a) => t + eOf.get(a.eid).price, 0);
  const claims = C.filter((c) => okE(eOf.get(c.eid)) && (!provider || c.provider === provider));
  const open = claims.filter((c) => c.status === 'review');
  const prov = (pv) => v.filter((a) => C.find((c) => c.id === a.cid).provider === pv);
  const cohort = P.filter((p) => okP(p) && inR(p.created, s, e));
  const paidIds = new Set(allocs.map((a) => a.eid));
  const refundsIn = E.filter((en) => okE(en) && paidIds.has(en.id) && inR(en.refundedAt, s, e));
  return {
    'activity.newUsers': cohort.length,
    'activity.newUsersClassified': cohort.filter((p) => ACTIVE.includes(p.cat)).length,
    'activity.newUsersPending': cohort.filter((p) => p.cat === 'pending').length,
    'activity.newUsersLegacy': cohort.filter((p) => p.cat === 'legacy').length,
    'activity.registrationCompleted': E.filter((en) => okE(en) && inR(en.created, s, e)).length,
    'activity.claimsSubmitted': claims.filter((c) => inR(c.created, s, e)).length,
    'activity.verifiedPayments': v.length,
    'activity.verifiedRevenueMinor': rev,
    'activity.discountMinor': v.reduce((t, a) => t + (REG - eOf.get(a.eid).price), 0),
    'activity.discountedEnrollments': v.filter((a) => eOf.get(a.eid).price < REG).length,
    'activity.regularEnrollments': v.filter((a) => eOf.get(a.eid).price === REG).length,
    'activity.rejectedClaims': claims.filter((c) => c.status === 'rejected' && inR(c.decidedAt, s, e)).length,
    'activity.invitationsIssued': I.filter((x) => okE(eOf.get(T.find((t) => t.id === x.tid).eid)) && inR(x.created, s, e)).length,
    'activity.admissions': J.filter((x) => okE(eOf.get(T.find((t) => t.id === x.tid).eid)) && inR(x.joined, s, e)).length,
    'activity.refundedMinor': refundsIn.reduce((t, en) => t + en.price, 0),
    'activity.netVerifiedRevenueMinor': rev - refundsIn.reduce((t, en) => t + en.price, 0),
    'activity.providers.cbe.count': prov('cbe').length,
    'activity.providers.telebirr.revenueMinor': prov('telebirr').reduce((t, a) => t + eOf.get(a.eid).price, 0),
    'current.pendingClaims': open.length,
    'current.pendingValueMinor': open.reduce((t, c) => t + eOf.get(c.eid).price, 0),
    'cohort.users': cohort.length,
    'cohort.verified': cohort.filter((p) => E.some((en) => en.pid === p.id && paidIds.has(en.id))).length,
    'cohort.admitted': cohort.filter((p) => J.some((j) => eOf.get(T.find((t) => t.id === j.tid).eid).pid === p.id)).length,
  };
}

// ---- Check against the running Worker ----
let session;
try {
  const code = randomBytes(16).toString('hex');
  d1(['--command', `INSERT INTO dashboard_logins (code_hash, telegram_user_id, created_at, expires_at) VALUES ('${createHash('sha256').update(code).digest('hex')}', '${opt.admin}', '${iso(Date.now())}', '${iso(Date.now() + 10 * M)}')`]);
  const r = await fetch(`${opt.base}/dashboard/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}`, redirect: 'manual' });
  session = r.status === 303 ? r.headers.get('set-cookie')?.split(';')[0] : null;
} catch { session = null; }
if (!session) {
  console.log(`Worker at ${opt.base} not reachable or sign-in refused; start it with npm run dev:demo and run again to check.`);
  process.exit(loaded ? 1 : 0);
}

const get = (path, o) => path.split('.').reduce((x, k) => x?.[k], o);
const cases = [
  ['campaign (all)', 'range=campaign', expected(opensAt, realToday + DAY)],
  ['today', 'range=today', expected(realToday, realToday + DAY)],
  ['yesterday (boundary cases)', 'range=yesterday', expected(realToday - DAY, realToday)],
  ['last 7 days', 'range=7d', expected(realToday - 6 * DAY, realToday + DAY)],
  ['custom D-6..D-4', `range=custom&from=${addisDate(today - 6 * DAY)}&to=${addisDate(today - 4 * DAY)}`, expected(today - 6 * DAY, today - 3 * DAY)],
  ['Influencer 1 link only', 'range=campaign&source=influencer1_link', expected(opensAt, today + DAY, { cats: ['influencer1_link'] })],
  ['Influencer 2', 'range=campaign&source=influencer2', expected(opensAt, today + DAY, { cats: ['influencer2'] })],
  ['M_S Trading', 'range=campaign&source=client_ads', expected(opensAt, today + DAY, { cats: ['client_ads'] })],
  ['Pending (unanswered)', 'range=campaign&source=pending', expected(opensAt, today + DAY, { cats: ['pending'] })],
  ['Telebirr only', 'range=campaign&provider=telebirr', expected(opensAt, today + DAY, { provider: 'telebirr' })],
];
let fails = 0, checks = 0;
const evidence = [];
for (const [name, qs, exp] of cases) {
  const res = await fetch(`${opt.base}/dashboard/api/analytics?${qs}`, { headers: { cookie: session } });
  const body = await res.json();
  const bad = Object.entries(exp).filter(([k, v]) => get(k, body) !== v).map(([k, v]) => `${k}: expected ${v}, got ${get(k, body)}`);
  checks += Object.keys(exp).length;
  fails += bad.length;
  evidence.push({ case: name, query: qs, expected: exp, mismatches: bad });
  console.log(`${bad.length ? 'FAIL' : 'PASS'}  ${name}  (${Object.keys(exp).length} values)${bad.length ? '\n      ' + bad.join('\n      ') : ''}`);
}
// Per-source marketing rows (cohort over the whole campaign), computed here from the generated records.
const all = await (await fetch(`${opt.base}/dashboard/api/analytics?range=campaign`, { headers: { cookie: session } })).json();
const paidSet = new Set(A.map((a) => a.eid));
for (const cat of [...ACTIVE, 'pending', 'legacy']) {
  const ps = P.filter((p) => p.cat === cat && p.created >= opensAt && p.created < realToday + DAY); // the campaign range starts at opens_at
  const ens = E.filter((en) => ps.some((p) => p.id === en.pid));
  const paid = ens.filter((en) => paidSet.has(en.id));
  const exp = { users: ps.length, registrationCompleted: ens.length, paymentSubmitted: ens.filter((en) => C.some((c) => c.eid === en.id)).length, verified: paid.length, verifiedRevenueMinor: paid.reduce((t, en) => t + en.price, 0), discountMinor: paid.reduce((t, en) => t + (REG - en.price), 0), admitted: ens.filter((en) => J.some((j) => T.find((t) => t.id === j.tid).eid === en.id)).length };
  const row = all.byCategory.find((r) => r.category === cat) ?? {};
  const bad = Object.entries(exp).filter(([k, v]) => row[k] !== v).map(([k, v]) => `${k}: expected ${v}, got ${row[k]}`);
  checks += Object.keys(exp).length;
  fails += bad.length;
  evidence.push({ case: `marketing row: ${cat}`, query: 'range=campaign', expected: exp, mismatches: bad });
  console.log(`${bad.length ? 'FAIL' : 'PASS'}  marketing row ${cat}  (${Object.keys(exp).length} values)${bad.length ? '\n      ' + bad.join('\n      ') : ''}`);
}
// Only the three active sources, pending and legacy can exist; nothing unanswered is counted as M_S Trading.
const unexpected = all.byCategory.filter((r) => r.users > 0 && ![...ACTIVE, 'pending', 'legacy'].includes(r.category)).map((r) => r.category);
checks++;
if (unexpected.length) fails++;
evidence.push({ case: 'no users outside the active sources, pending and legacy', expected: { unexpectedCategories: [] }, mismatches: unexpected });
console.log(`${unexpected.length ? 'FAIL' : 'PASS'}  no users outside the active sources, pending and legacy${unexpected.length ? ': ' + unexpected.join(', ') : ''}`);
// Every participant is in exactly one category: the per-category cohort users add up to all users.
const sumCats = all.byCategory.reduce((t, c) => t + c.users, 0);
checks++;
if (sumCats !== all.cohort.users) fails++;
evidence.push({ case: 'categories are mutually exclusive', expected: { sumOfCategoryUsers: all.cohort.users }, mismatches: sumCats === all.cohort.users ? [] : [`sumOfCategoryUsers: expected ${all.cohort.users}, got ${sumCats}`] });
console.log(`${sumCats === all.cohort.users ? 'PASS' : 'FAIL'}  categories are mutually exclusive (${sumCats} = ${all.cohort.users})`);

// ---- Daily Influencer 1 report (WO-089): generated by the scheduled run, compared with the records above ----
// Yesterday's report must exist, hold exactly the expected affiliate-link numbers, nothing else, and stay single.
const yStart = realToday - DAY;
const sched = await fetch(`${opt.base}/__scheduled?cron=${encodeURIComponent('5 21 * * *')}`);
const reportRows = () => d1q(`SELECT id, snapshot, status, transport, attempts FROM influencer_reports WHERE period_start = '${iso(yStart)}'`);
const rep1 = reportRows();
const snap = rep1[0] ? JSON.parse(rep1[0].snapshot) : {};
const ey = expected(yStart, realToday, { cats: ['influencer1_link'] });
const et = expected(opensAt, realToday, { cats: ['influencer1_link'] });
const repExp = {
  periodStartDate: addisDate(yStart),
  'link.period.newUsers': ey['activity.newUsers'],
  'link.period.registrationCompleted': ey['activity.registrationCompleted'],
  'link.period.verifiedPayments': ey['activity.verifiedPayments'],
  'link.period.verifiedRevenueMinor': ey['activity.verifiedRevenueMinor'],
  'link.period.admissions': ey['activity.admissions'],
  'link.period.pendingConfirmations': ey['current.pendingClaims'],
  'link.toDate.users': et['activity.newUsers'],
  'link.toDate.verifiedPayments': et['activity.verifiedPayments'],
  'link.toDate.verifiedRevenueMinor': et['activity.verifiedRevenueMinor'],
};
const repBad = Object.entries(repExp).filter(([k, v]) => get(k, snap) !== v).map(([k, v]) => `${k}: expected ${v}, got ${get(k, snap)}`);
if (sched.status !== 200) repBad.push(`scheduled run: HTTP ${sched.status} (start the Worker with --test-scheduled)`);
if (rep1.length !== 1) repBad.push(`reports for ${addisDate(yStart)}: expected 1, got ${rep1.length}`);
if (ey['activity.newUsers'] + ey['activity.verifiedPayments'] === 0) repBad.push('the reported day has no Influencer 1 activity, so the check would prove nothing');
// Nothing but Influencer 1's link block: no other source, no self-reported block, no Telegram ID or payment reference.
const text = rep1[0]?.snapshot ?? '';
if (Object.keys(snap).sort().join() !== 'campaignName,generatedAt,influencerName,link,periodStartDate') repBad.push(`unexpected snapshot keys: ${Object.keys(snap).join(',')}`);
const leaks = [/influencer2|client_ads|selfReported|pending_attribution/i, ...P.map((p) => p.tg), ...C.map((c) => c.ref)].filter((x) => (typeof x === 'string' ? text.includes(x) : x.test(text)));
if (leaks.length) repBad.push(`snapshot contains ${leaks.length} forbidden value(s)`);
// A second scheduled run must not add a report or send it again.
await fetch(`${opt.base}/__scheduled?cron=${encodeURIComponent('5 21 * * *')}`);
const rep2 = reportRows();
if (rep2.length !== 1 || rep2[0].attempts !== rep1[0]?.attempts) repBad.push(`second scheduled run changed the report (rows ${rep2.length}, attempts ${rep1[0]?.attempts} -> ${rep2[0]?.attempts})`);
const repChecks = Object.keys(repExp).length + 5;
checks += repChecks;
fails += repBad.length;
evidence.push({ case: `daily Influencer 1 report for ${addisDate(yStart)}`, expected: repExp, delivery: rep2[0] ? { status: rep2[0].status, transport: rep2[0].transport, attempts: rep2[0].attempts } : null, mismatches: repBad });
console.log(`${repBad.length ? 'FAIL' : 'PASS'}  daily Influencer 1 report ${addisDate(yStart)}  (${repChecks} checks; delivery ${rep2[0]?.status ?? '-'} via ${rep2[0]?.transport ?? '-'})${repBad.length ? '\n      ' + repBad.join('\n      ') : ''}`);

await fetch(`${opt.base}/dashboard/logout`, { method: 'POST', headers: { cookie: session }, redirect: 'manual' });
if (opt.out) writeFileSync(opt.out, JSON.stringify({ anchor, generatedRecords: { users: P.length, enrollments: E.length, claims: C.length, verifiedPayments: A.length, joins: J.length }, totalValues: checks, mismatched: fails, cases: evidence }, null, 2) + '\n');
console.log(fails ? `\n${fails} of ${checks} values differ` : `\nALL ${checks} values match the independent calculation`);
process.exit(fails ? 1 : 0);

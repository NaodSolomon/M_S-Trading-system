// Local smoke test against `wrangler dev` (real workerd + real local D1). SYNTHETIC data, mock Telegram.
// Usage: npm run dev (wrangler dev on 8787 with --test-scheduled), npm run db:migrate:local, then npm run smoke:local
// Requires apps/worker/.dev.vars copied from .dev.vars.example (fake values only).
// Another instance: SMOKE_URL=http://127.0.0.1:8789 SMOKE_PERSIST=.wrangler/state-smoke (relative to apps/worker),
// SMOKE_VARS=<path to that instance's vars file> (default apps/worker/.dev.vars).
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// --demo: the isolated demo instance (npm run dev:demo): port 8789, .wrangler/state-demo2, the example vars file.
if (process.argv.includes('--demo')) Object.assign(process.env, { SMOKE_URL: 'http://127.0.0.1:8789', SMOKE_PERSIST: '.wrangler/state-demo2', SMOKE_VARS: join(import.meta.dirname, '..', 'apps', 'worker', '.dev.vars.example') });
const BASE = process.env.SMOKE_URL ?? 'http://127.0.0.1:8787';
const workerDir = join(import.meta.dirname, '..', 'apps', 'worker');
const vars = Object.fromEntries(
  readFileSync(process.env.SMOKE_VARS ?? join(workerDir, '.dev.vars'), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const ADMIN = vars.ADMIN_TELEGRAM_IDS.split(',')[0];
// workerd drops idle keep-alive sockets while a wrangler d1 subprocess runs; that reset comes before the request is read, so one retry is safe.
const rawFetch = globalThis.fetch;
globalThis.fetch = (url, init) => rawFetch(url, init).catch((e) => { if (e.cause?.code !== 'ECONNRESET') throw e; return rawFetch(url, init); });
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
  if (!ok) failures++;
};

function d1(sql) {
  // No shell: the SQL is one argv entry. Wrangler's own JS entry point, run by this Node.
  const wrangler = join(import.meta.dirname, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const out = execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', ...(process.env.SMOKE_PERSIST ? ['--persist-to', process.env.SMOKE_PERSIST] : []), '--json', '--command', sql], { cwd: workerDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

async function req(method, path, body, headers = {}) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html or empty */ }
  return { status: res.status, json, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

let updateId = Date.now();
const tg = (update) => req('POST', '/telegram/webhook', { update_id: updateId++, ...update }, { 'x-telegram-bot-api-secret-token': vars.TELEGRAM_WEBHOOK_SECRET });
const admin = (text) => tg({ message: { text, chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN) } } });

const press = (id, data) => tg({ callback_query: { id: `cb${updateId}`, from: { id, first_name: 'Smoke' }, data, message: { chat: { id, type: 'private' }, date: Math.floor(Date.now() / 1000) } } });
const sayAs = (id, text) => tg({ message: { text, chat: { id, type: 'private' }, from: { id, first_name: 'Smoke' } } });
const promptNonce = (id) => d1(`SELECT nonce FROM bot_prompts WHERE telegram_user_id = '${id}'`)[0]?.nonce;

/** Bot-only enrollment (the customer website is retired, WO-070): start, English, source (unless a link), register, typed CBE claim. */
async function enrollAndClaim(id, reference, ref) {
  await sayAs(id, ref ? `/start ref_${ref}` : '/start');
  await press(id, 'l:en:s');
  if (!ref) await press(id, `src:${promptNonce(id)}:ad`);
  await press(id, 'n:register');
  for (const t of ['/pay', 'CBE', reference, '9876']) await sayAs(id, t);
  const row = d1(`SELECT e.price_minor, c.id AS claim_id, c.status FROM enrollments e JOIN participants p ON p.id = e.participant_id LEFT JOIN payment_claims c ON c.enrollment_id = e.id WHERE p.telegram_user_id = '${id}'`)[0] ?? {};
  return { e: { json: { priceMinor: row.price_minor } }, c: { json: { claimId: row.claim_id, status: row.status } } };
}

const device = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
let deviceId;
async function signedPost(path, body, nonce = randomBytes(16).toString('hex')) {
  const text = JSON.stringify(body);
  const ts = String(Date.now());
  const sig = sign('sha256', Buffer.from(`POST\n${path}\n${ts}\n${nonce}\n${createHash('sha256').update(text).digest('hex')}`), { key: device.privateKey, dsaEncoding: 'der' }).toString('base64');
  return { nonce, res: await req('POST', path, text, { 'x-device-id': deviceId, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig }) };
}
const credit = (eventId, reference, amountMinor) => ({ eventId, type: 'credit', provider: 'cbe', reference, amountMinor, currency: 'ETB', accountRef: '1234', payerHint: '9876', templateId: 'synthetic-cbe-v1', synthetic: true, occurredAt: new Date().toISOString() });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = Date.now().toString(36).toUpperCase();
const startedAt = new Date().toISOString();

check('health', (await req('GET', '/health')).json?.ok === true);
// The customer website is retired (WO-070): off unless ENROLLMENT_WEBSITE_ENABLED (or the demo flag) is set.
if (process.argv.includes('--demo')) check('demo website still served', (await fetch(BASE + '/')).status === 200);
else check('customer website off by default', (await fetch(BASE + '/')).status === 404 && (await req('GET', '/api/config')).status === 404);

const A = await enrollAndClaim(7300000000 + (Date.now() % 1000000), `FTA${run}`, 'CREATOR');
check('referral enrollment priced 300000', A.e.json?.priceMinor === 300000);
check('bot claim awaiting credit', A.c.json?.status === 'pending', JSON.stringify(A.c.json));

// Pairing code inserted directly (bot replies go to the mock transport, which this script cannot read).
const code = randomBytes(6).toString('base64').replace(/[^A-Z0-9]/gi, '').toUpperCase().padEnd(8, 'X').slice(0, 8);
d1(`INSERT INTO pairing_codes (code_hash, created_by, expires_at) VALUES ('${createHash('sha256').update(code).digest('hex')}', 'smoke', '${new Date(Date.now() + 600000).toISOString()}')`);
const pairRes = await req('POST', '/device/pair', { code, publicKeySpki: device.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), label: 'smoke' });
deviceId = pairRes.json?.deviceId;
check('device paired', !!deviceId);
check('pairing code single-use', (await req('POST', '/device/pair', { code, publicKeySpki: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), label: 'x' })).status === 401);

const evA = credit(`smoke-${run}-a`, `FTA${run}`, 300000);
const first = await signedPost('/device/events', { events: [evA] });
check('signed credit accepted', first.res.json?.acks?.[0]?.status === 'accepted', JSON.stringify(first.res.json));
check('replayed nonce rejected', (await signedPost('/device/events', { events: [evA] }, first.nonce)).res.json?.reason === 'replay');
check('duplicate event acked duplicate', (await signedPost('/device/events', { events: [evA] })).res.json?.acks?.[0]?.status === 'duplicate');
check('auto-match off -> claim in review', d1(`SELECT status FROM payment_claims WHERE id = '${A.c.json.claimId}'`)[0]?.status === 'review');

await admin(`/approve ${A.c.json.claimId} smoke test reviewer verified statement`);
check('admin approval allocated (real D1 batch + trigger)', d1(`SELECT status FROM payment_claims WHERE id = '${A.c.json.claimId}'`)[0]?.status === 'approved');

// Stolen receipt on real D1: two registrants, one reference, concurrent approvals.
const B = await enrollAndClaim(7400000000 + (Date.now() % 1000000), `FTB${run}`);
const C = await enrollAndClaim(7500000000 + (Date.now() % 1000000), `FTB${run}`);
await signedPost('/device/events', { events: [credit(`smoke-${run}-b`, `FTB${run}`, 330000)] });
await Promise.all([admin(`/approve ${B.c.json.claimId} concurrent approval one`), admin(`/approve ${C.c.json.claimId} concurrent approval two`)]);
check('concurrent approvals of one credit -> exactly one allocation', d1(`SELECT count(*) AS n FROM allocations a JOIN incoming_credits c ON c.id = a.credit_id WHERE c.reference_norm = 'FTB${run}'`)[0]?.n === 1);
check('immutable price trigger active', (() => { try { d1(`UPDATE enrollments SET price_minor = 1`); return false; } catch { return true; } })());

await sleep(1500); // waitUntil drains the outbox after the webhook
const inv = d1(`SELECT i.invite_link, p.telegram_user_id FROM invites i JOIN entitlements t ON t.id = i.entitlement_id JOIN participants p ON p.id = t.participant_id JOIN enrollments e ON e.id = t.enrollment_id JOIN payment_claims c ON c.enrollment_id = e.id WHERE c.id = '${A.c.json.claimId}'`)[0];
check('invite link issued via outbox', !!inv?.invite_link);
if (inv?.invite_link) {
  await tg({ chat_join_request: { chat: { id: Number(vars.MASTERCLASS_CHAT_ID) }, from: { id: 7999999999 }, invite_link: { invite_link: inv.invite_link } } });
  await tg({ chat_join_request: { chat: { id: Number(vars.MASTERCLASS_CHAT_ID) }, from: { id: Number(inv.telegram_user_id) }, invite_link: { invite_link: inv.invite_link } } });
  const joins = d1(`SELECT j.telegram_user_id FROM joins j JOIN invites i ON i.id = j.invite_id WHERE i.invite_link = '${inv.invite_link}'`);
  check('forwarded link declined, owner admitted', joins.length === 1 && joins[0].telegram_user_id === String(inv.telegram_user_id));
}

const runCron = () => fetch(`${BASE}/__scheduled?cron=${encodeURIComponent('*/5 * * * *')}`);
const sched = await runCron();
// 404 here means the Worker was started without --test-scheduled (fixed in npm run dev since MC-INTEGRATION-005A).
check('scheduled handler runs', sched.status === 200, sched.status === 404 ? 'HTTP 404: restart the Worker with npm run dev, which includes --test-scheduled' : `HTTP ${sched.status}`);
await runCron(); // a second tick must not duplicate anything
// Daily Influencer 1 report: one snapshot per completed Addis day since the campaign opened (catch-up cap 7);
// the former 6-hour Telegram affiliate reports are no longer queued.
const opens = Date.parse(d1(`SELECT opens_at FROM campaigns`)[0].opens_at);
const lastEnd = Math.floor((Date.now() + 3 * 3600_000 - 5 * 60_000) / 86400_000) * 86400_000 - 3 * 3600_000;
const expectedDays = Math.min(7, Math.max(0, Math.floor((lastEnd - opens) / 86400_000)));
const recent = d1(`SELECT period_start, period_end, influencer, snapshot FROM influencer_reports WHERE period_start >= '${new Date(lastEnd - expectedDays * 86400_000).toISOString()}' ORDER BY period_start`);
const wellFormed = recent.every((r, i) => r.influencer === 'influencer1' && r.period_start === new Date(lastEnd - (expectedDays - i) * 86400_000).toISOString() && Date.parse(r.period_end) - Date.parse(r.period_start) === 86400_000);
check('daily influencer report snapshots match completed Addis days', recent.length === expectedDays && wellFormed, `${recent.length} rows, ${expectedDays} expected`);
const fresh = recent.filter((r) => JSON.parse(r.snapshot).generatedAt >= startedAt).map((r) => JSON.parse(r.snapshot));
check('new report snapshots are affiliate-link only', fresh.every((x) => x.link && x.selfReported === undefined), `${fresh.length} generated in this run`);
// History rows from before the 6-hour reports were retired may exist (an upgraded database); none may be queued or new.
const sixHour = d1(`SELECT count(*) AS n FROM outbox WHERE kind = 'report' AND (status = 'pending' OR created_at >= '${startedAt}')`)[0]?.n;
check('no 6-hour affiliate reports queued', sixHour === 0, `${sixHour} queued or new; ${d1(`SELECT count(*) AS n FROM outbox WHERE kind = 'report'`)[0]?.n} history rows kept`);

// CBE credit without an FT reference (receipt link only): stored, never auto-matched.
const rk = createHash('sha256').update(`v2-SMOKE${run}`).digest('hex');
const unres = await signedPost('/device/events', { events: [{ ...credit(`smoke-${run}-u`, null, 330000), receiptKey: rk, timeSource: 'received', templateId: 'dev-cbe-credit-v1' }] });
check('credit without reference accepted under placeholder', unres.res.json?.acks?.[0]?.status === 'accepted' && d1(`SELECT status FROM incoming_credits WHERE reference_norm = 'RCPTX${rk.slice(0, 27).toUpperCase()}'`)[0]?.status === 'available');

// Telegram-first enrollment (WO-056): two-option question, registration and a typed payment claim, no website call.
const T = 7600000000 + (Date.now() % 1000000);
const say = (text) => tg({ message: { text, chat: { id: T, type: 'private' }, from: { id: T, first_name: 'Smoke' } } });
await say('/start');
check('bilingual language picker first', d1(`SELECT language FROM participants WHERE telegram_user_id = '${T}'`)[0]?.language === null);
await press(T, 'l:am:s');
check('language saved (am)', d1(`SELECT language FROM participants WHERE telegram_user_id = '${T}'`)[0]?.language === 'am');
const nonce = promptNonce(T);
await press(T, `src:${nonce}:other`); // a removed / tampered answer: refused
check('removed questionnaire answers rejected', d1(`SELECT acquisition_source FROM participants WHERE telegram_user_id = '${T}'`)[0]?.acquisition_source === null);
await press(T, `src:${nonce}:i2`);
check('questionnaire answer recorded (Influencer 2)', d1(`SELECT acquisition_source FROM participants WHERE telegram_user_id = '${T}'`)[0]?.acquisition_source === 'influencer2');
await press(T, 'n:register');
for (const t of ['/pay', 'telebirr', `TB${run}`.slice(0, 12), '4821']) await say(t);
const tgClaim = d1(`SELECT e.price_minor, e.pricing_basis, c.amount_minor, c.provider, c.status FROM enrollments e JOIN participants p ON p.id = e.participant_id LEFT JOIN payment_claims c ON c.enrollment_id = e.id WHERE p.telegram_user_id = '${T}'`)[0];
check('bot-only registration and claim at 300000', tgClaim?.price_minor === 300000 && tgClaim?.pricing_basis === 'influencer2' && tgClaim?.amount_minor === 300000 && tgClaim?.provider === 'telebirr', JSON.stringify(tgClaim));

// Receipt processor routes (WO-072): closed without the token; with it, a lease answers (204 when idle).
if (vars.RECEIPT_PROCESSOR_TOKEN) {
  check('receipt routes refuse a wrong token', (await req('POST', '/receipts/jobs/lease', undefined, { authorization: 'Bearer wrong' })).status === 401);
  check('receipt processor lease answers', [200, 204].includes((await req('POST', '/receipts/jobs/lease', undefined, { authorization: `Bearer ${vars.RECEIPT_PROCESSOR_TOKEN}` })).status));
} else console.log('SKIP  receipt processor routes (RECEIPT_PROCESSOR_TOKEN not set in the vars file)');

// Dashboard: closed without a session; a single-use code (inserted like the bot would) opens it.
check('dashboard API refuses without session', (await req('GET', '/dashboard/api/analytics')).status === 401);
const dcode = randomBytes(16).toString('hex');
d1(`INSERT INTO dashboard_logins (code_hash, telegram_user_id, created_at, expires_at) VALUES ('${createHash('sha256').update(dcode).digest('hex')}', '${ADMIN}', '${new Date().toISOString()}', '${new Date(Date.now() + 600000).toISOString()}')`);
const dl = await fetch(BASE + '/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${dcode}`, redirect: 'manual' });
const dcookie = dl.headers.get('set-cookie')?.split(';')[0];
const an = await req('GET', '/dashboard/api/analytics?range=campaign', undefined, { cookie: dcookie });
check('dashboard sign-in and analytics on real D1', dl.status === 303 && an.status === 200 && an.json?.activity?.verifiedPayments >= 1, `verified ${an.json?.activity?.verifiedPayments}`);
check('dashboard code is single-use', (await fetch(BASE + '/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${dcode}`, redirect: 'manual' })).status === 401);
check('no raw SMS stored', !JSON.stringify(d1(`SELECT * FROM incoming_credits`)).includes('credited with'));

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);

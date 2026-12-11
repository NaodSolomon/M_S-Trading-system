// Local smoke test against `wrangler dev` (real workerd + real local D1). SYNTHETIC data, mock Telegram.
// Usage: (cd apps/worker && npx wrangler dev --local --ip 127.0.0.1 --port 8787 --test-scheduled)  then  node scripts/smoke-local.mjs
// Requires apps/worker/.dev.vars copied from .dev.vars.example (fake values only).
// Another instance: SMOKE_URL=http://127.0.0.1:8789 SMOKE_PERSIST=.wrangler/state-smoke (relative to apps/worker).
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.SMOKE_URL ?? 'http://127.0.0.1:8787';
const workerDir = join(import.meta.dirname, '..', 'apps', 'worker');
const vars = Object.fromEntries(
  readFileSync(join(workerDir, '.dev.vars'), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const ADMIN = vars.ADMIN_TELEGRAM_IDS.split(',')[0];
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

function login(id) {
  const f = { id, first_name: 'Smoke', auth_date: Math.floor(Date.now() / 1000) };
  const check = Object.keys(f).sort().map((k) => `${k}=${f[k]}`).join('\n');
  return { ...f, hash: createHmac('sha256', createHash('sha256').update(vars.TELEGRAM_BOT_TOKEN).digest()).update(check).digest('hex') };
}

let updateId = Date.now();
const tg = (update) => req('POST', '/telegram/webhook', { update_id: updateId++, ...update }, { 'x-telegram-bot-api-secret-token': vars.TELEGRAM_WEBHOOK_SECRET });
const admin = (text) => tg({ message: { text, chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN) } } });

async function enrollAndClaim(id, reference, ref) {
  const e = await req('POST', '/api/enroll', { telegram: login(id), ...(ref ? { ref } : {}) });
  const c = await req('POST', '/api/claims', { provider: 'cbe', reference, amountMinor: e.json?.priceMinor, payerHint: '9876' }, { cookie: e.cookie });
  return { e, c };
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

check('health', (await req('GET', '/health')).json?.ok === true);
check('config: enrollment open (local flag)', (await req('GET', '/api/config')).json?.enrollmentOpen === true);
const page = await fetch(BASE + '/');
check('enrollment page served with CSP', page.status === 200 && !!page.headers.get('content-security-policy'));

const A = await enrollAndClaim(7300000000 + (Date.now() % 1000000), `FTA${run}`, 'CREATOR');
check('referral enrollment priced 300000', A.e.json?.priceMinor === 300000);
check('claim awaiting credit', A.c.json?.outcome === 'awaiting_credit', JSON.stringify(A.c.json));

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

const sched = await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent('*/5 * * * *')}`);
check('scheduled handler runs', sched.status === 200);
// Seed campaign opens on a window boundary; expect one report per completed window (catch-up cap 8).
const opens = Date.parse(d1(`SELECT opens_at FROM campaigns`)[0].opens_at);
const expectedReports = Math.min(8, Math.max(0, Math.floor((Date.now() - opens) / (6 * 3600_000))));
const reportRows = d1(`SELECT count(*) AS n FROM outbox WHERE kind = 'report'`)[0]?.n;
check('affiliate report rows match completed windows', reportRows === expectedReports, `${reportRows} rows, ${expectedReports} expected`);
check('no raw SMS stored', !JSON.stringify(d1(`SELECT * FROM incoming_credits`)).includes('credited with'));

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);

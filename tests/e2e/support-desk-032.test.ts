// MC-SUPPORT-DASHBOARD-FINAL-STABILITY-032: the real dashboard page in headless Chromium against the in-process Worker (same harness
// as 030/030B: app.request behind page.route, Playwright's clock drives the 3-second timer, every poll forced to a full 200 answer).
// FICTIONAL evidence only, in-memory database, mock Telegram. Plus server-level tests that need no browser.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { BUTTONS, MESSAGES } from '../../apps/worker/src/telegram/messages.ts';
import { REJECT_CODES } from '../../apps/worker/src/payments/manual.ts';
import { call, command, lastButtons, lastReply, makeEnv, processOutbox, startIn, T0, tap } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { cbeSms } from '../fixtures/cbe-enrichment.ts';

const OWNER = '9320001';
const REV = '9320002';
const REV2 = '9320003';
const REV3 = '9320004';
const ORIGIN = 'https://dash.test';
const ENV: Partial<Env> = {
  DEMO_RESET_ON_START: 'false',
  ALLOW_SYNTHETIC_EVENTS: 'false',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  REFERENCE_REDEMPTION: 'true',
  MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  DASHBOARD_ROLES: `${OWNER}:owner,${REV}:reviewer,${REV2}:reviewer,${REV3}:reviewer`,
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`).n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function session(tgId: string) {
  const code = await createLoginCode(env.DB, tgId);
  const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, env);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const dash = (cookie: string, method: string, path: string, body?: unknown) => call(env, method, `/dashboard/api${path}`, body, cookie);
let seq = 0;
/** k fictional CBE SMS of one amount, one minute apart, the newest 5 s before now (sent as the paired phone sends them, ≤50 per batch). */
async function smsBatch(k: number, amount = '3,000.00', newestAgoMs = 5_000) {
  const ev = Array.from({ length: k }, (_, i) => ({ eventId: `sms-032-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - newestAgoMs - (k - 1 - i) * 60_000).toISOString(), body: cbeSms({ amount, token: `v2-SYN032${String(seq).padStart(6, '0')}` }) }));
  for (let i = 0; i < ev.length; i += 50) expect((await sendEvents(env, phone, ev.slice(i, i + 50))).status).toBe(200);
}
const lastSms = () => q<{ id: string }>(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid DESC LIMIT 1`).id;
async function caseFor(u: string, ref: string, lang: 'en' | 'am' = 'en') {
  await startIn(env, u, lang, 'ref_CREATOR');
  await tap(env, u, BUTTONS.register[lang]);
  await tap(env, u, BUTTONS.complete[lang]);
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt[lang], BUTTONS.receipt_again[lang]].find((l) => labels.includes(l)) ?? BUTTONS.receipt[lang]);
  await tap(env, u, 'CBE');
  await command(env, u, ref);
  return q<{ id: string }>(`SELECT p.id FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = ? ORDER BY p.rowid DESC LIMIT 1`, u).id;
}
const verifyBody = (sid: string, ref: string, amount = '3,000.00') => ({ smsCandidateId: sid, reference: ref, amount, currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', transactionAt: new Date(T0).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true });

beforeEach(async () => {
  ({ env, db } = makeEnv(ENV));
  clock.now = () => T0;
  phone = await pairDevice(env);
  Object.assign(net, { state: 0, customers: 0, search: 0, verify: 0, failState: 0, holdSearch: null, holdDetail: null, loseAnswer: null, posts: 0, smsText: 0 });
  expect((await dash(await session(OWNER), 'POST', '/cbe/mode', { manual: true })).status).toBe(200);
});

// ---- server level (no browser) ------------------------------------------------------------------------------------------
describe('032: server-side search, concurrency and customer notices', { timeout: 60_000 }, () => {
  it('032C: 105 same-amount SMS are searchable in pages of 25, ranked reserved → closest in time; filters, no invented reference', async () => {
    await smsBatch(104); // 104 SMS of 3,000 ETB: newest 5 s ago, oldest ~103 min ago
    await smsBatch(1, '2,000.00', 30 * 60_000); // an insufficient payment
    const id = await caseFor('7932000001', 'FT26SYN0001A');
    const rev = await session(REV);
    const s = (qs: string) => dash(rev, 'GET', `/cbe/sms?claim=${id}&${qs}`);
    const p0 = await s('');
    expect(p0.status).toBe(200);
    const r0 = p0.json as unknown as { results: { id: string; occurred_at: string; referenceInSms: boolean; amount_minor: number; matchesFee: boolean }[]; more: boolean; pageSize: number };
    expect([r0.results.length, r0.more, r0.pageSize]).toEqual([25, true, 25]);
    const newest = q<{ id: string }>(`SELECT id FROM sms_candidates WHERE amount_minor = 300000 ORDER BY occurred_at DESC LIMIT 1`).id;
    expect(r0.results[0]!.id).toBe(newest); // nearest in time to the customer's submission
    expect(r0.results.every((x) => x.matchesFee && !x.referenceInSms)).toBe(true); // CBE SMS carry no FT reference: none is invented
    const all: string[] = [];
    for (let p = 0; p < 6; p++) all.push(...((await s(`page=${p}`)).json as unknown as typeof r0).results.map((x) => x.id));
    expect(new Set(all).size).toBe(105); // every eligible SMS reachable, no duplicates across pages
    const oldest = q<{ id: string; occurred_at: string }>(`SELECT id, occurred_at FROM sms_candidates ORDER BY occurred_at LIMIT 1`);
    const byTime = (await s(`to=${encodeURIComponent(oldest.occurred_at)}`)).json as unknown as typeof r0;
    expect(byTime.results.map((x) => x.id)).toEqual([oldest.id]); // an old payment far outside the first page, by date
    const short = (await s('amount=2,000')).json as unknown as typeof r0;
    expect(short.results).toHaveLength(1);
    expect(short.results[0]!.amount_minor).toBe(200000);
    expect((await s(`q=${oldest.id}`)).json).toMatchObject({ results: [{ id: oldest.id }] });
    expect((await s('account=12')).status).toBe(400);
    expect((await s('amount=abc')).status).toBe(400);
    // A reserved SMS for this case ranks first even when it is the oldest.
    expect((await dash(rev, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev, 'POST', `/cbe/sms/${oldest.id}/reserve`, { claimId: id, action: 'reserve' })).status).toBe(200);
    const r1 = (await s('')).json as unknown as { results: { id: string; reservedForCase: boolean; reservedByMe: boolean }[] };
    expect(r1.results[0]).toMatchObject({ id: oldest.id, reservedForCase: true, reservedByMe: true });
    expect(((await s('state=reserved')).json as unknown as typeof r0).results.map((x) => x.id)).toEqual([oldest.id]);
    // An SMS another case holds ranks below the usable ones, even when it is the closest in time.
    const id2 = await caseFor('7932000003', 'FT26SYN0002B');
    expect((await dash(rev, 'POST', `/cbe/claims/${id2}/lease`, { action: 'take' })).status).toBe(200);
    const rr = await dash(rev, 'POST', `/cbe/sms/${newest}/reserve`, { claimId: id2, action: 'reserve' });
    expect(rr.status).toBe(200);
    const r2 = ((await s('')).json as unknown as typeof r0).results.map((x) => x.id);
    expect(r2[0]).toBe(oldest.id); // still this case's own reservation first
    expect(r2.slice(0, 25)).not.toContain(newest); // held for case 2: pushed below the 103 usable 3,000 ETB SMS
    // Search is reviewer-only.
    expect((await call(env, 'GET', `/dashboard/api/cbe/sms`)).status).toBe(401);
  });

  it('032I: three reviewers and the owner on one case: one lease, one reservation, one allocation, owner release, stale verify refused', async () => {
    await smsBatch(2);
    const [sidA, sidB] = db.raw.prepare(`SELECT id FROM sms_candidates ORDER BY occurred_at`).all().map((r) => (r as { id: string }).id) as [string, string];
    const id = await caseFor('7932000002', 'FT26SYN0001A');
    const [r1, r2, r3, own] = await Promise.all([session(REV), session(REV2), session(REV3), session(OWNER)]);
    const takes = await Promise.all([r1, r2, r3].map((c) => dash(c, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })));
    expect(takes.filter((t) => t.status === 200)).toHaveLength(1);
    const holder = [r1, r2, r3][takes.findIndex((t) => t.status === 200)]!;
    const others = [r1, r2, r3].filter((c) => c !== holder);
    expect((await dash(others[0]!, 'POST', `/cbe/sms/${sidA}/reserve`, { claimId: id, action: 'reserve' })).status).not.toBe(200); // no lease
    expect((await dash(others[0]!, 'POST', `/cbe/claims/${id}/verify`, verifyBody(sidA, 'FT26SYN0001A'))).status).not.toBe(200);
    expect((await dash(others[1]!, 'POST', `/cbe/claims/${id}/decision`, { code: 'payment_not_found', sourceHealthy: true })).status).not.toBe(200);
    // The owner releases the case; another reviewer takes it; the first holder's stale verify is refused.
    expect((await dash(own, 'POST', `/cbe/claims/${id}/lease`, { action: 'reassign' })).status).toBe(200);
    expect((await dash(others[0]!, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(holder, 'POST', `/cbe/claims/${id}/verify`, verifyBody(sidA, 'FT26SYN0001A'))).status).not.toBe(200);
    expect((await dash(others[0]!, 'POST', `/cbe/sms/${sidB}/reserve`, { claimId: id, action: 'reserve' })).status).toBe(200);
    const two = await Promise.all([1, 2].map(() => dash(others[0]!, 'POST', `/cbe/claims/${id}/verify`, verifyBody(sidB, 'FT26SYN0001A'))));
    expect(two.filter((t) => t.status === 200)).toHaveLength(1); // a double submit allocates once
    expect([n('allocations'), n('entitlements'), n('commission_earnings')]).toEqual([1, 1, 1]);
    // Delivery status is truthful: queued until the outbox runs, then accepted by Telegram.
    const d0 = (await dash(others[0]!, 'GET', `/cbe/claims/${id}/delivery`)).json as { claimStatus: string; messages: { what: string; status: string }[] };
    expect(d0.claimStatus).toBe('approved');
    expect(d0.messages).toEqual([expect.objectContaining({ what: 'invitation', status: 'pending' })]);
    await processOutbox(env);
    expect(((await dash(others[0]!, 'GET', `/cbe/claims/${id}/delivery`)).json as typeof d0).messages[0]!.status).toBe('sent');
    expect(n(`outbox WHERE kind = 'issue_invite'`)).toBe(1);
    // A role removed mid-session loses access at once.
    env.DASHBOARD_ROLES = `${OWNER}:owner,${REV}:reviewer`;
    expect([401, 403]).toContain((await dash(r3, 'GET', `/cbe/sms?claim=${id}`)).status); // no dashboard role: the session no longer resolves
    expect([401, 403]).toContain((await dash(r3, 'GET', `/cbe/state`)).status);
  });

  it('032G: each recorded rejection reason sends its own message, in English and Amharic, with the same buttons', async () => {
    const view: Record<(typeof REJECT_CODES)[number], keyof typeof MESSAGES> = {
      transaction_already_used: 'transaction_used', insufficient_amount: 'amount_discrepancy', payment_not_found: 'manual_not_found',
      wrong_receiving_account: 'manual_wrong_account', failed_payment: 'manual_failed', resubmission_requested: 'manual_resubmit',
      merchant_sms_not_received: 'verification_timeout', incorrect_reference: 'claim_rejected', suspicious_receipt: 'claim_rejected', other: 'claim_rejected', // MC-039A
    };
    const rev = await session(REV);
    let k = 0;
    for (const lang of ['en', 'am'] as const) {
      for (const code of REJECT_CODES) {
        const u = `79320010${String(++k).padStart(2, '0')}`;
        const id = await caseFor(u, 'FT26SYN0001A', lang);
        expect((await dash(rev, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
        const r = await dash(rev, 'POST', `/cbe/claims/${id}/decision`, { code, sourceHealthy: true });
        expect(r.status, `${lang} ${code}`).toBe(200);
        await processOutbox(env);
        const want = (MESSAGES[view[code]] as unknown as Record<string, string>)[lang]!;
        const piece = want.split(/[{<]/).sort((a, b) => b.length - a.length)[0]!.trim().slice(0, 40);
        expect(lastReply(u), `${lang} ${code}`).toContain(piece);
        expect(lastButtons(u).length, `${lang} ${code} keeps its buttons`).toBeGreaterThan(0);
      }
    }
    expect(MESSAGES.manual_not_found.en).toContain('after 24 hours');
    expect(MESSAGES.manual_not_found.en).toContain('do not pay again');
    for (const key of ['manual_wrong_account', 'manual_failed'] as const) expect(MESSAGES[key].en).not.toMatch(/fraud|another customer/i);
  });
});

// ---- the browser --------------------------------------------------------------------------------------------------------
// Chromium by default; PW_BROWSER=firefox or webkit runs the same browser tests in that engine (when installed);
// PW_EXECUTABLE points at a specific installed build of it.
const launchOpts = process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {};
const engine = { chromium, firefox, webkit }[process.env.PW_BROWSER ?? 'chromium'] ?? chromium;
const available = await engine.launch(launchOpts).then(
  (b) => (b.close(), true),
  () => false,
);
if (!available) console.warn('support-desk-032 browser tests SKIPPED: no Chromium for playwright-core (npx playwright-core install chromium-headless-shell)');
const t = available ? it : it.skip;
let browser: Browser;
let page: Page;
const net: { state: number; customers: number; search: number; verify: number; failState: number; holdSearch: Promise<void> | null; holdDetail: Promise<void> | null; loseAnswer: string | null; posts: number; smsText: number } = { state: 0, customers: 0, search: 0, verify: 0, failState: 0, holdSearch: null, holdDetail: null, loseAnswer: null, posts: 0, smsText: 0 };
beforeAll(async () => {
  if (available) browser = await engine.launch(launchOpts);
});
afterAll(async () => {
  await browser?.close();
});

async function open(tgId: string, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const cookie = await session(tgId);
  const [name, value] = cookie.split('=') as [string, string];
  await ctx.addCookies([{ name, value, url: ORIGIN }]);
  page = await ctx.newPage();
  await page.addInitScript(`localStorage.setItem('ms-desk-advanced', '1')`); // MC-039A: these tests use the detailed form (closed by default)
  page.on('dialog', (d) => void d.accept());
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = await req.allHeaders();
    // The installed WebKit build leaves cookies out of intercepted request headers; the browser still holds this one.
    if (!headers.cookie && ctx.cookies && (await ctx.cookies(ORIGIN)).some((c) => c.name === name)) headers.cookie = cookie;
    const isState = url.pathname === '/dashboard/api/cbe/state';
    if (isState) delete headers['if-none-match'];
    if (isState && net.failState > 0) {
      net.failState--;
      net.state++;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporarily unavailable' }) });
    }
    if (url.pathname === '/dashboard/api/cbe/sms' && net.holdSearch) await net.holdSearch; // an answer that arrives late
    if (/^\/dashboard\/api\/cbe\/claims\/[^/]+$/.test(url.pathname) && net.holdDetail) await net.holdDetail;
    if (/\/verify$/.test(url.pathname)) net.verify++;
    if (req.method() === 'POST') net.posts++;
    if (/^\/dashboard\/api\/cbe\/sms\/[^/]+$/.test(url.pathname)) net.smsText++;
    const r = await app.request(url.pathname + url.search, { method: req.method(), headers, body: req.postData() ?? undefined }, env);
    // 033J: the server carries the action out, then the connection drops before its answer reaches the page.
    if (net.loseAnswer && req.method() === 'POST' && url.pathname.endsWith(net.loseAnswer)) { net.loseAnswer = null; return route.abort('connectionreset'); }
    const body = Buffer.from(await r.arrayBuffer());
    if (isState) net.state++;
    if (url.pathname === '/dashboard/api/cbe/sms') net.search++;
    if (url.pathname === '/dashboard/api/customers') net.customers++;
    return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body });
  });
  await page.clock.install({ time: T0 });
  await page.goto(`${ORIGIN}/dashboard#desk`);
  await page.locator('#desk-body table, #desk-body .empty.panel').first().waitFor();
}
async function cycles(k: number) {
  for (let i = 0; i < k; i++) {
    const before = net.state;
    await page.clock.runFor(3_000);
    for (let w = 0; net.state === before && w < 100; w++) await sleep(10);
    expect(net.state).toBeGreaterThan(before);
    await sleep(60);
  }
}
const ws = (sel: string) => page.locator(`#desk-ws ${sel}`);
/** Marks every row under `sel` with a JS property and starts counting row elements added and removed (032A node identity). */
const markRows = (sel: string) =>
  page.evaluate(`(() => { window.__mut = { added: 0, removed: 0 }; for (const r of document.querySelectorAll(${JSON.stringify(sel)})) r.__kept = 1;
    const isRow = (x) => x.nodeType === 1 && (x.matches('tr[data-row], [data-row]'));
    new MutationObserver((ms) => { for (const m of ms) { for (const a of m.addedNodes) if (isRow(a) && !a.__kept) window.__mut.added++; for (const d of m.removedNodes) if (isRow(d) && !d.isConnected) window.__mut.removed++; } })
      .observe(document.getElementById('desk'), { childList: true, subtree: true }); })()`);
const kept = (sel: string) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((r) => r.__kept).length`) as Promise<number>;
const mut = () => page.evaluate('window.__mut') as Promise<{ added: number; removed: number }>;

describe('032: the Support desk reconciles in place, searches all evidence and tells the reviewer what happened', { timeout: 90_000 }, () => {
  t('032A: unchanged refreshes keep every row node; inserts, updates, reorders and removals touch only their rows; failures keep the workspace', async () => {
    const ids = [await caseFor('7932000101', 'FT26SYN0001A'), await caseFor('7932000102', 'FT26SYN0002B'), await caseFor('7932000103', 'FT26SYN0003C')];
    await smsBatch(3);
    await open(REV);
    const rows = '#desk-body tr[data-row]';
    expect(await page.locator(rows).count()).toBe(3);
    await markRows(rows);
    await cycles(5);
    expect(await kept(rows)).toBe(3);
    expect(await mut()).toEqual({ added: 0, removed: 0 }); // nothing recreated on unchanged refreshes
    // A new case: one row inserted, the others kept.
    await caseFor('7932000104', 'FT26SYN0004D');
    await cycles(1);
    expect([await page.locator(rows).count(), await kept(rows)]).toEqual([4, 3]);
    expect(await mut()).toEqual({ added: 1, removed: 0 });
    // Another reviewer takes case 1: its row updates in place.
    const r1 = page.locator(`#desk-body tr[data-row="claim:${ids[0]}"]`);
    const before = await r1.textContent();
    const rev2 = await session(REV2);
    expect((await dash(rev2, 'POST', `/cbe/claims/${ids[0]}/lease`, { action: 'take' })).status).toBe(200);
    await cycles(1);
    expect(await r1.textContent()).not.toBe(before);
    expect(await r1.evaluate((x) => (x as unknown as { __kept?: number }).__kept)).toBe(1);
    // Case 3 becomes the longest waiting: rows reorder, nodes kept.
    db.raw.prepare(`UPDATE payment_claims SET queued_at = ?, created_at = ? WHERE id = ?`).run(new Date(T0 - 3_600_000).toISOString(), new Date(T0 - 3_600_000).toISOString(), ids[2]!);
    await cycles(1);
    const order = await page.locator(rows).evaluateAll((rs) => rs.map((r) => r.getAttribute('data-row')));
    expect(order[0]).toBe(`claim:${ids[2]}`);
    expect(await kept(rows)).toBe(3);
    // Case 2 completed by another reviewer: only its row goes.
    const sid = lastSms();
    expect((await dash(rev2, 'POST', `/cbe/claims/${ids[1]}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev2, 'POST', `/cbe/sms/${sid}/reserve`, { claimId: ids[1], action: 'reserve' })).status).toBe(200);
    expect((await dash(rev2, 'POST', `/cbe/claims/${ids[1]}/verify`, verifyBody(sid, 'FT26SYN0002B'))).status).toBe(200);
    await cycles(1);
    expect([await page.locator(rows).count(), await kept(rows)]).toEqual([3, 2]);
    expect((await mut()).removed).toBe(1);
    // A failed poll: rows stay, a quiet warning; the next poll clears it.
    net.failState = 1;
    await cycles(1);
    expect(await page.locator('#desk-msg').textContent()).toContain('showing the last data received');
    expect(await page.locator(rows).count()).toBe(3);
    await cycles(1);
    expect(await page.locator('#desk-msg').textContent()).toBe('');
    // The Merchant SMS tab: an open SMS stays open while new SMS arrive, its row node kept.
    await page.getByRole('button', { name: 'Merchant SMS' }).click();
    await page.locator('#desk-body tr[data-row^="sms:"]').first().waitFor();
    const first = page.locator('#desk-body tr[data-row^="sms:"]').first();
    await first.locator('button', { hasText: 'View' }).click();
    await page.locator('[data-sms-text]').first().waitFor();
    await markRows('#desk-body tr[data-row^="sms:"]');
    await smsBatch(2);
    await cycles(2);
    expect(await kept('#desk-body tr[data-row^="sms:"]')).toBe(3);
    expect(await page.locator('[data-sms-text]').count()).toBe(1);
    expect((await mut()).removed).toBe(0);
    await page.context().close();
  });

  t('032C/D/E/F: the workspace searches 100+ same-amount SMS, keeps filters and selection, explains disabled Verify, answers inline and submits once', async () => {
    await smsBatch(104);
    await smsBatch(1, '2,000.00', 30 * 60_000);
    const id = await caseFor('7932000201', 'FT26SYN0001A');
    await open(REV);
    await page.locator(`[data-key="rev:${id}"]`).click();
    await ws('#ws-results [data-sms]').first().waitFor();
    expect(await ws('#ws-results [data-sms]').count()).toBe(25); // a bounded page, not hundreds of rows
    expect(await ws('#ws-results').evaluate((e) => e.ownerDocument.defaultView!.getComputedStyle(e).overflowY)).toBe('auto');
    expect(await ws('#ws-results').textContent()).toContain('No FT reference in this SMS');
    expect(await ws('#ws-why').textContent()).toContain('Take this case before verifying');
    expect(await ws('button[data-act="verify"]').isDisabled()).toBe(true);
    // Disabled looks disabled (dashed outline, not-allowed cursor) in both themes.
    for (const theme of ['classic', 'midnight']) {
      await page.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      const st = await ws('button[data-act="verify"]').evaluate((b) => { const s = b.ownerDocument.defaultView!.getComputedStyle(b); return [s.borderTopStyle, s.cursor]; });
      expect(st, theme).toEqual(['dashed', 'not-allowed']);
    }
    await page.evaluate(`document.documentElement.dataset.theme = 'classic'`);
    // Filters typed while refreshes run stay as typed; an older search answer arriving late is dropped.
    let release!: () => void;
    net.holdSearch = new Promise((r) => (release = r));
    await ws('#wsf-amount').fill('2,000');
    await ws('#wsf-amount').press('Enter');
    await sleep(100);
    net.holdSearch = null;
    release();
    await cycles(3);
    expect(await ws('#wsf-amount').inputValue()).toBe('2,000');
    expect(await ws('#ws-results [data-sms]').count()).toBe(1);
    const shortId = await ws('#ws-results [data-sms]').first().getAttribute('data-sms');
    // Take, reserve the insufficient SMS, try to verify it: refused inline, in words, no allocation.
    await ws('button[data-act="take"]').click();
    await cycles(1);
    await ws(`[data-sms="${shortId}"] button[data-reserve]`).click();
    await cycles(1);
    expect(await ws('#ws-sms').inputValue()).toBe(shortId);
    await ws('#ws-ref').fill('FT26SYN0001A');
    await ws('#ws-amt').fill('2,000.00');
    await ws('#ws-acc').selectOption('2065');
    await ws('#ws-st').fill('Completed');
    await ws('#ws-at').fill('2026-12-11T11:59');
    await ws('#ws-ok').check();
    expect(await ws('button[data-act="verify"]').isDisabled()).toBe(false);
    await ws('button[data-act="verify"]').dblclick();
    for (let w = 0; /^$|Working/.test((await ws('#ws-fb').textContent()) ?? '') && w < 300; w++) await sleep(10);
    expect(await ws('#ws-fb').textContent()).toContain('less than the required enrollment fee');
    expect(await ws('#ws-fb').textContent()).not.toContain('insufficient_amount');
    expect(net.verify).toBe(1); // a double click sends one request
    expect(n('allocations')).toBe(0);
    // Pagination keeps the reserved selection; the reserved SMS is listed first on page 1.
    await ws('#wsf-amount').fill('');
    await ws('#wsf-amount').press('Enter');
    await sleep(150);
    await ws('#wsf-next').click();
    await sleep(150);
    expect(await ws('#wsf-page').textContent()).toContain('2');
    await cycles(2);
    expect(await ws('#ws-sms').inputValue()).toBe(shortId);
    await ws('#wsf-prev').click();
    await sleep(150);
    expect(await ws('#ws-results [data-sms]').first().getAttribute('data-sms')).toBe(shortId);
    // Decision buttons sit in the actions panel, visible without scrolling at 1440 × 900 (sticky).
    await page.evaluate('window.scrollTo(0, document.body.scrollHeight)');
    expect(await ws('button[data-act="verify"]').isVisible()).toBe(true);
    expect(await ws('button[data-act="verify"]').evaluate((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= b.ownerDocument.defaultView!.innerHeight; })).toBe(true);
    await page.context().close();
  });

  t('032E/H: approval answers beside the buttons with the truthful delivery state: queued, Telegram pause, accepted', async () => {
    await smsBatch(1);
    const sid = lastSms();
    const id = await caseFor('7932000301', 'FT26SYN0001A');
    db.raw.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('telegram_pause_until', ?)`).run(String(T0 + 60_000)); // stored as epoch ms, as the Worker stores it
    clock.now = () => T0 + 2_000; // past the Worker's 1-second pause cache
    await open(REV);
    await page.locator(`[data-key="rev:${id}"]`).click();
    await ws('button[data-act="take"]').click();
    await cycles(1);
    await ws(`[data-sms="${sid}"] button[data-reserve]`).click();
    await cycles(1);
    await ws('#ws-ref').fill('FT26SYN0001A');
    await ws('#ws-amt').fill('3,000.00');
    await ws('#ws-acc').selectOption('2065');
    await ws('#ws-st').fill('Completed');
    await ws('#ws-at').fill('2026-12-11T11:59');
    await ws('#ws-ok').check();
    await ws('button[data-act="verify"]').click();
    for (let w = 0; !(await ws('#ws-delivery').textContent()) && w < 300; w++) await sleep(10);
    const d = await ws('#ws-delivery').textContent();
    expect(d).toContain('Claim status: approved');
    expect(d).toContain('Invitation: queued');
    expect(d).toContain('Telegram asked us to wait');
    expect(d).not.toMatch(/customer has been told|delivered to the customer/i);
    for (const b of await ws('button[data-act]').all()) expect(await b.isDisabled()).toBe(true);
    expect([n('allocations'), n('entitlements')]).toEqual([1, 1]);
    db.raw.prepare(`DELETE FROM settings WHERE key = 'telegram_pause_until'`).run();
    clock.now = () => T0 + 4_000;
    await processOutbox(env);
    await page.clock.runFor(3_000);
    for (let w = 0; !(await ws('#ws-delivery').textContent())!.includes('accepted by Telegram') && w < 300; w++) await sleep(10);
    expect(await ws('#ws-delivery').textContent()).toContain('accepted by Telegram (this does not prove the customer has read it)');
    await cycles(3);
    expect(n(`outbox WHERE kind = 'issue_invite'`)).toBe(1); // refreshing the page never duplicates anything
    await page.context().close();
  });

  t('032I: an expired session or a removed role wipes merchant evidence from the page and asks to sign in; nothing is resubmitted', async () => {
    await smsBatch(1);
    const sid = lastSms();
    const id = await caseFor('7932000401', 'FT26SYN0001A');
    await open(REV);
    await page.locator(`[data-key="rev:${id}"]`).click();
    await ws(`[data-sms="${sid}"] button[data-view]`).click();
    await page.locator('[data-sms-text]').first().waitFor();
    await ws('#ws-note').fill('half-typed note');
    db.raw.prepare(`DELETE FROM dashboard_sessions`).run(); // the server-side session ends (8-hour expiry or sign-out elsewhere)
    await cycles(1);
    expect(await page.locator('body').textContent()).toContain('sign in');
    expect(await page.locator('[data-sms-text], #desk-ws [data-sms], #ws-note').count()).toBe(0);
    expect(await page.evaluate('JSON.stringify(localStorage) + JSON.stringify(sessionStorage)')).not.toMatch(/sms|receipt|token|FT26/i);
    expect(net.verify).toBe(0);
    await page.context().close();
    // A reviewer whose role is removed while signed in.
    await open(REV2);
    await page.locator(`[data-key="rev:${id}"]`).click();
    await ws('#ws-results [data-sms]').first().waitFor();
    env.DASHBOARD_ROLES = `${OWNER}:owner,${REV}:reviewer`;
    await cycles(1);
    expect(await page.locator('#desk-ws [data-sms], [data-sms-text]').count()).toBe(0);
    await page.context().close();
  });

  t('032A: opening another case removes the previous case form at once; a late answer for a case no longer open is ignored', async () => {
    const a = await caseFor('7932000601', 'FT26SYN0001A');
    const b = await caseFor('7932000602', 'FT26SYN0002B');
    const c = await caseFor('7932000603', 'FT26SYN0003C');
    await open(REV);
    await page.locator(`[data-key="rev:${a}"]`).click();
    await ws('#ws-note').fill('note for case A');
    let release!: () => void;
    net.holdDetail = new Promise((r) => (release = r));
    // 033G changed the path: an open case hides the queue, so the reviewer goes Back to queue (discarding A's note) before opening B.
    await page.locator('#desk-ws [data-back]').first().click();
    await page.locator(`[data-key="rev:${b}"]`).click();
    expect(await page.locator('#desk-ws #ws-note').count()).toBe(0); // case A's form is gone while B loads
    expect(await page.locator('#desk-ws').textContent()).toContain('Loading case');
    net.holdDetail = null;
    await page.locator('#desk-ws [data-back]').first().click(); // back while B is still loading
    await page.locator(`[data-key="rev:${c}"]`).click(); // C opened before B's answer arrives
    await ws('#ws-note').waitFor();
    release();
    await sleep(300);
    expect(await page.locator('#desk-ws').textContent()).toContain('7932000603'); // B's late answer did not replace C
    expect(await page.locator('#desk-ws').textContent()).not.toContain('7932000602');
    await page.context().close();
  });

  t('032D: phones and tablet (360/390/430/820) show the queue as cards; desktop (1280/1440) fits the table without side-scroll; the workspace actions stay reachable', async () => {
    await smsBatch(3);
    const id = await caseFor('7932000501', 'FT26SYN0001A');
    for (const width of [360, 390, 430, 820, 1280, 1440]) {
      await open(REV, { width, height: 844 });
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), `${width} page`).toBe(true);
      if (width <= 900) expect(await page.locator('#desk-body .table-wrap[data-t="queue"] thead').isVisible()).toBe(false); // cards
      else expect(await page.locator('#desk-body .table-wrap[data-t="queue"]').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `${width} queue fits`).toBe(true);
      await page.locator(`[data-key="rev:${id}"]`).click();
      await ws('#ws-results [data-sms]').first().waitFor();
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), `${width} workspace`).toBe(true);
      for (const a of ['take', 'verify']) {
        await ws(`button[data-act="${a}"]`).scrollIntoViewIfNeeded();
        expect(await ws(`button[data-act="${a}"]`).isVisible(), `${width} ${a}`).toBe(true);
      }
      await page.context().close();
    }
  });
});

describe('033: dedicated workspace, exact SMS lookup, expired text and session end', { timeout: 120_000 }, () => {
  const visible = (sel: string) => page.locator(sel).first().isVisible();
  t('033G: an open case has the page to itself; Back to queue keeps the queue position, asks before discarding typed input, and 100+ cases stay usable', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 105; i++) ids.push(await caseFor(`79330${String(i).padStart(5, '0')}`, `FT26SYN${String(i).padStart(4, '0')}Z`));
    await open(REV);
    expect(await page.locator('#desk-body tr[data-row^="claim:"], #desk-body [data-row^="claim:"]').count()).toBeGreaterThanOrEqual(105);
    const far = ids[90]!;
    await page.locator(`[data-key="rev:${far}"]`).scrollIntoViewIfNeeded();
    const queueY = await (page.evaluate('scrollY') as Promise<number>);
    expect(queueY).toBeGreaterThan(500);
    let dialogs = 0;
    page.on('dialog', () => void dialogs++);
    await page.locator(`[data-key="rev:${far}"]`).click();
    await page.locator('#desk-ws #ws-note').waitFor();
    expect(await visible('#desk-body')).toBe(false); // the queue and the tabs are out of the way
    expect(await page.locator('#desk > .tabs').isVisible()).toBe(false);
    expect(await page.locator('#desk-ws [data-back]').count()).toBe(1);
    await cycles(2); // refreshes keep the dedicated view
    expect(await visible('#desk-body')).toBe(false);
    await page.locator('#desk-ws [data-back]').click(); // nothing typed: no question
    expect(dialogs).toBe(0);
    await page.locator('#desk-body table, #desk-body [data-row]').first().waitFor();
    expect(Math.abs((await (page.evaluate('scrollY') as Promise<number>)) - queueY)).toBeLessThan(40);
    await page.locator(`[data-key="rev:${ids[3]}"]`).click();
    await page.locator('#desk-ws #ws-note').fill('half-written note');
    await page.locator('#desk-ws [data-close]').click(); // the bottom button is Back to queue too
    expect(dialogs).toBe(1); // typed input: asked first (accepted here)
    expect(await page.locator('#desk-ws').textContent()).toBe('');
    expect(await visible('#desk-body')).toBe(true);
    await page.context().close();
  });

  t('033H/I: an SMS ID typed in the workspace shows its exact status (available, this case, another case, used, disputed, expired text, not found) without fetching any SMS text', async () => {
    const id = await caseFor('7933100001', 'FT26SYN0001A');
    const other = await caseFor('7933100002', 'FT26SYN0002B');
    await smsBatch(6);
    const sms = (db.raw.prepare(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid`).all() as { id: string }[]).map((r) => r.id);
    const [free, mine, theirs, used, disputed, expired] = sms as [string, string, string, string, string, string];
    const rev2 = await session(REV2), rev1 = await session(REV);
    expect((await dash(rev1, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev1, 'POST', `/cbe/sms/${mine}/reserve`, { claimId: id, action: 'reserve' })).status).toBe(200);
    expect((await dash(rev2, 'POST', `/cbe/claims/${other}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev2, 'POST', `/cbe/sms/${theirs}/reserve`, { claimId: other, action: 'reserve' })).status).toBe(200);
    db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'accepted' WHERE id = ?`).run(used);
    db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'rejected' WHERE id = ?`).run(disputed);
    db.raw.prepare(`UPDATE sms_candidates SET body = NULL WHERE id = ?`).run(expired); // what the 30-day retention does
    await open(REV);
    await page.locator(`[data-key="rev:${id}"]`).click();
    await page.locator('#desk-ws #ws-sms').waitFor();
    const before = net.smsText;
    const statusOf = async (value: string, want: RegExp) => {
      await page.locator('#ws-sms').fill(value);
      await page.clock.runFor(400);
      await expect.poll(async () => (await page.locator('#ws-chosen').textContent()) ?? '', { timeout: 5_000 }).toMatch(want);
    };
    await statusOf(free, /available/);
    await statusOf(mine, /reserved for this case/);
    await statusOf(theirs, /reserved for another case/);
    await statusOf(used, /· used/);
    await statusOf(disputed, /disputed/);
    await statusOf(expired, /available · text expired \(facts kept\)/);
    await statusOf('sms_doesnotexist01', /not found/);
    expect(await page.locator('#ws-why').textContent()).toContain('No merchant SMS has this ID');
    await statusOf('bad id!', /not a valid SMS ID/);
    expect(net.smsText).toBe(before); // statuses only: no SMS text was requested
    // 033I: the Merchant SMS tab labels expired text instead of offering a View button.
    await page.locator('#desk-ws [data-back]').click();
    await page.locator('#desk > .tabs button', { hasText: 'Merchant SMS' }).click();
    await page.locator(`[data-expired="${expired}"]`).waitFor();
    expect(await page.locator(`[data-expired="${expired}"]`).getAttribute('title')).toContain('retention');
    expect(await page.locator(`[data-key="sms:${expired}"]`).count()).toBe(0);
    await page.context().close();
  });

  t('033J: a warning 15 minutes before the 8-hour session ends; at the end the page wipes evidence and typed input and submits nothing; a lost answer is reported as unknown, not as failure', async () => {
    const id = await caseFor('7933200001', 'FT26SYN0001A');
    await smsBatch(2);
    // This reviewer's session was opened 7 h 50 min ago (sessions last 8 h from sign-in and are not extended).
    await open(REV);
    db.raw.prepare(`UPDATE dashboard_sessions SET expires_at = ?`).run(new Date(T0 + 10 * 60_000).toISOString());
    await page.reload();
    await page.locator('#desk-body table').first().waitFor();
    await page.clock.runFor(1_100);
    await page.locator('[data-expiry]').waitFor();
    expect(await page.locator('[data-expiry]').textContent()).toMatch(/Finish or release your current case.*\/dashboard.*not extended/);
    // An action whose answer is lost: the server took the case, the page cannot know.
    await page.locator(`[data-key="rev:${id}"]`).click();
    await page.locator('#desk-ws button[data-act="take"]').waitFor();
    net.loseAnswer = '/lease';
    await page.locator('#desk-ws button[data-act="take"]').click();
    await expect.poll(async () => (await page.locator('#ws-fb').textContent()) ?? '', { timeout: 5_000 }).toContain('may or may not have been recorded');
    await cycles(1);
    expect(await page.locator('#ws-live').textContent()).toContain('You hold this case'); // the refresh shows what actually happened
    // Typing when the session ends: everything sensitive goes, nothing is sent.
    await page.locator('#ws-note').fill('draft that must not be submitted');
    const posts = net.posts;
    clock.now = () => T0 + 10 * 60_000 + 1_000; // both clocks move past the end of the session
    await page.clock.setSystemTime(T0 + 10 * 60_000 + 1_000);
    await page.clock.runFor(1_100);
    await expect.poll(async () => (await page.locator('#desk-msg').textContent()) ?? '', { timeout: 5_000 }).toContain('session has ended');
    expect(await page.locator('#desk-ws').textContent()).toBe('');
    expect(await page.locator('#ws-note, [data-sms-text], #desk-body tr').count()).toBe(0);
    expect(net.posts).toBe(posts);
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))).not.toMatch(/draft|sms|code=/i);
    await page.context().close();
  });
});

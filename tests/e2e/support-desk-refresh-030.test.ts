// MC-SUPPORT-DASHBOARD-REFRESH-FIX-030: the real dashboard page in headless Chromium against the in-process Worker. Every request
// is answered by app.request (no server, no network). The page's 3-second timer is driven with Playwright's clock, and every poll is
// forced to a full 200 answer (worst case: the page re-renders each time). FICTIONAL evidence, in-memory database, mock Telegram.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import { app } from '../../apps/worker/src/index.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { createLoginCode } from '../../apps/worker/src/dashboard/auth.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { call, command, inviteLinkFor, lastButtons, makeEnv, processOutbox, startIn, T0, tap } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { cbeSms } from '../fixtures/cbe-enrichment.ts';

const OWNER = '9300001';
const REV = '9300002';
const REV2 = '9300003';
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
  DASHBOARD_ROLES: `${OWNER}:owner,${REV}:reviewer,${REV2}:reviewer`,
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
const cbeMerchantSms = (token: string) =>
  sendEvents(env, phone, [{ eventId: `sms-030-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ amount: '3,000.00', token }) }]);
const lastSms = () => q<{ id: string }>(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid DESC LIMIT 1`).id;
async function caseFor(u: string, ref: string) {
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tap(env, u, BUTTONS.register.en);
  await tap(env, u, BUTTONS.complete.en);
  const labels = lastButtons(u).map(([l]) => l);
  await tap(env, u, [BUTTONS.receipt.en, BUTTONS.receipt_again.en].find((l) => labels.includes(l)) ?? BUTTONS.receipt.en);
  await tap(env, u, 'CBE');
  await command(env, u, ref);
  return q<{ id: string }>(`SELECT p.id FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = ? ORDER BY p.rowid DESC LIMIT 1`, u).id;
}

// ---- the browser --------------------------------------------------------------------------------------------------------
const available = await chromium.launch().then(
  (b) => (b.close(), true),
  () => false,
);
if (!available) console.warn('support-desk-refresh-030 tests SKIPPED: no Chromium for playwright-core (npx playwright-core install chromium-headless-shell)');
const t = available ? it : it.skip;
let browser: Browser;
let page: Page;
const net = { state: 0, customers: 0, failState: 0 };
beforeAll(async () => {
  if (available) browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});
beforeEach(async () => {
  ({ env, db } = makeEnv(ENV));
  clock.now = () => T0;
  phone = await pairDevice(env);
  Object.assign(net, { state: 0, customers: 0, failState: 0 });
  expect((await dash(await session(OWNER), 'POST', '/cbe/mode', { manual: true })).status).toBe(200);
});

async function open(tgId: string, viewport = { width: 1280, height: 720 }) {
  const ctx = await browser.newContext({ viewport });
  const [name, value] = (await session(tgId)).split('=') as [string, string];
  await ctx.addCookies([{ name, value, url: ORIGIN }]);
  page = await ctx.newPage();
  await page.addInitScript(`localStorage.setItem('ms-desk-advanced', '1')`); // MC-039A: these tests use the detailed form (closed by default)
  page.on('dialog', (d) => void d.accept());
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = await req.allHeaders();
    const isState = url.pathname === '/dashboard/api/cbe/state';
    if (isState) delete headers['if-none-match']; // worst case: every poll is a full answer and the page re-renders
    if (isState && net.failState > 0) {
      net.failState--;
      net.state++;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporarily unavailable' }) });
    }
    const r = await app.request(url.pathname + url.search, { method: req.method(), headers, body: req.postData() ?? undefined }, env);
    const body = Buffer.from(await r.arrayBuffer());
    if (isState) net.state++;
    if (url.pathname === '/dashboard/api/customers') net.customers++;
    return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body });
  });
  await page.clock.install({ time: T0 });
  await page.goto(`${ORIGIN}/dashboard#desk`);
  await page.locator('#desk-body table, #desk-body .empty.panel').first().waitFor();
}
/** k refresh cycles of the page's 3-second timer, each answered and rendered. */
async function cycles(k: number, counter: 'state' | 'customers' = 'state') {
  for (let i = 0; i < k; i++) {
    const before = net[counter];
    await page.clock.runFor(3_000);
    for (let w = 0; net[counter] === before && w < 100; w++) await sleep(10);
    expect(net[counter]).toBeGreaterThan(before);
    await sleep(60); // the answer is parsed and rendered (promises, not timers)
  }
}
const ws = (sel: string) => page.locator(`#desk-ws ${sel}`);

describe('030: the Support desk keeps the reviewer’s workspace through 3-second refreshes', { timeout: 60_000 }, () => {
  t('an open SMS stays open through 10 refreshes, a new SMS and a failed poll; its text goes once it expires; the receipt link opens a new tab', async () => {
    await caseFor('7930000001', 'FT26SYN0001A');
    await cbeMerchantSms('v2-REFRESH0300001');
    const sid = lastSms();
    await open(REV);
    await page.getByRole('button', { name: 'Merchant SMS' }).click();
    await page.locator(`[data-key="sms:${sid}"]`).click();
    const box = page.locator(`[data-sms-text="${sid}"]`);
    await box.waitFor();
    expect(await box.locator('a', { hasText: 'Open official receipt' }).getAttribute('target')).toBe('_blank');
    expect(await box.locator('a').getAttribute('rel')).toContain('noopener');

    await cycles(10);
    expect(await box.isVisible()).toBe(true);

    await cbeMerchantSms('v2-REFRESH0300002'); // a new SMS while the first is open
    await cycles(1);
    expect(await page.locator('#desk-body tbody tr').count()).toBe(2);
    expect(await box.isVisible()).toBe(true);

    net.failState = 1; // a temporary polling failure: an error banner, nothing closed
    await cycles(1);
    expect(await page.locator('#desk-msg').textContent()).toContain('temporarily unavailable');
    expect(await box.isVisible()).toBe(true);
    await cycles(1);
    expect(await page.locator('#desk-msg').textContent()).toBe('');

    // Raw text past 30 days: the next refresh removes it from the page (never kept client-side).
    const old = new Date(T0 - 31 * 86_400_000).toISOString();
    db.raw.prepare(`UPDATE sms_candidates SET occurred_at = ?, received_at = ? WHERE id = ?`).run(old, old, sid);
    await cycles(1);
    expect(await page.locator(`[data-sms-text="${sid}"]`).count()).toBe(0);
    // 033I changed this from "the View button is back": expired text is now labelled as such, with how to verify without it.
    expect(await page.locator(`[data-expired="${sid}"]`).isVisible()).toBe(true);
    await page.context().close();
  });

  t('typing survives 30 s of refreshes; another reviewer’s lease and a used SMS disable the actions; verifying from the page allocates and invites once', async () => {
    const u = '7930000002';
    const id = await caseFor(u, 'FT26SYN0001A');
    await cbeMerchantSms('v2-REFRESH0300003');
    const sid = lastSms();
    await open(REV);
    await page.locator(`[data-key="rev:${id}"]`).click();
    await ws('#ws-ref').fill('FT26SYN0001A');
    await ws('#ws-note').fill('checking the statement');
    await ws('#ws-ref').focus();
    await cycles(10); // 30 s
    expect(await ws('#ws-ref').inputValue()).toBe('FT26SYN0001A');
    expect(await ws('#ws-note').inputValue()).toBe('checking the statement');
    expect(await page.evaluate('document.activeElement && document.activeElement.id')).toBe('ws-ref');
    expect(await ws('#ws-live').textContent()).toContain('Not taken yet');

    // Another reviewer takes the case: the page says so and disables its actions; released, they come back.
    const rev2 = await session(REV2);
    expect((await dash(rev2, 'POST', `/cbe/claims/${id}/lease`, { action: 'take' })).status).toBe(200);
    await cycles(1);
    expect(await ws('#ws-live').textContent()).toContain('Another reviewer holds this case');
    expect(await ws('button[data-act="verify"]').isDisabled()).toBe(true);
    expect(await ws('button[data-act="take"]').isDisabled()).toBe(false);
    expect((await dash(rev2, 'POST', `/cbe/claims/${id}/lease`, { action: 'release' })).status).toBe(200);
    await cycles(1);
    // 032F changed this from "verify enabled": only actions that are genuinely permitted come back. Verify needs this reviewer's
    // own lease (the server always refused it without one), so Take is enabled and the page says why Verify is not.
    expect(await ws('button[data-act="take"]').isDisabled()).toBe(false);
    expect(await ws('button[data-act="verify"]').isDisabled()).toBe(true);
    expect(await ws('#ws-why').textContent()).toContain('Take this case before verifying');

    // The reviewer verifies from the page while refreshes continue.
    await ws('button[data-act="take"]').click();
    await cycles(1);
    expect(await ws('#ws-live').textContent()).toContain('You hold this case');
    await ws(`[data-sms="${sid}"] button[data-reserve]`).click();
    await cycles(1);
    expect(await ws('#ws-sms').inputValue()).toBe(sid);
    await ws('#ws-amt').fill('3,000.00');
    await ws('#ws-acc').selectOption('2065');
    await ws('#ws-st').fill('Completed');
    await ws('#ws-at').fill('2026-12-11T11:59');
    await cycles(2);
    expect(await ws('#ws-amt').inputValue()).toBe('3,000.00');
    await ws('#ws-ok').check();
    await ws('button[data-act="verify"]').click();
    for (let w = 0; n('allocations') === 0 && w < 200; w++) await sleep(10);
    expect([n('allocations'), n('entitlements'), n('commission_earnings')]).toEqual([1, 1, 1]);
    await processOutbox(env);
    expect(inviteLinkFor(u)).toMatch(/^https:\/\/t\.me\/\+mock/);
    expect(n(`outbox WHERE kind = 'issue_invite'`)).toBe(1);
    // The used SMS cannot verify anything again (the server refuses, whatever a page shows).
    expect((await dash(rev2, 'POST', `/cbe/claims/${id}/verify`, { smsCandidateId: sid, reference: 'FT26SYN0001A', amount: '3,000.00', currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', transactionAt: new Date(T0).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true })).status).not.toBe(200);

    // A second case, open on this page, is verified by the other reviewer meanwhile.
    const u2 = '7930000003';
    const id2 = await caseFor(u2, 'FT26SYN0002B');
    await cbeMerchantSms('v2-REFRESH0300004');
    const sid2 = lastSms();
    await cycles(1);
    await page.locator('#desk-ws [data-back]').first().click(); // 033G: the queue is behind "Back to queue" while a case is open
    await page.locator(`[data-key="rev:${id2}"]`).click();
    await ws('#ws-live').waitFor();
    await ws('#ws-sms').fill(sid); // the SMS already used above
    expect(await ws('#ws-live').textContent()).toContain('used (read-only)');
    expect(await ws('button[data-act="verify"]').isDisabled()).toBe(true);
    // 032F changed this from "decide enabled": decisions need the lease on the server (lease_required), so before Take they are disabled.
    expect(await ws('button[data-act="decide"]').first().isDisabled()).toBe(true);
    expect(await ws('button[data-act="take"]').isDisabled()).toBe(false);
    expect((await dash(rev2, 'POST', `/cbe/claims/${id2}/lease`, { action: 'take' })).status).toBe(200);
    expect((await dash(rev2, 'POST', `/cbe/sms/${sid2}/reserve`, { claimId: id2, action: 'reserve' })).status).toBe(200);
    const v = await dash(rev2, 'POST', `/cbe/claims/${id2}/verify`, { smsCandidateId: sid2, reference: 'FT26SYN0002B', amount: '3,000.00', currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', transactionAt: new Date(T0).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true });
    expect(v.json).toMatchObject({ ok: true });
    await cycles(1);
    expect(await ws('#ws-live').textContent()).toContain('no longer open');
    for (const b of await ws('button[data-act]').all()) expect(await b.isDisabled()).toBe(true);
    expect(n('allocations')).toBe(2);
    await page.context().close();
  });

  t('a search and a filter typed while the customer list refreshes stay as typed, with focus', async () => {
    await caseFor('7930000004', 'FT26SYN0001A');
    await open(OWNER);
    await page.getByRole('button', { name: 'All customers' }).click();
    await page.locator('#cust-list').waitFor();
    await page.getByLabel('Payment', { exact: true }).selectOption('pending_payment');
    await page.locator('#cust-q').fill('7930000004');
    await cycles(3, 'customers');
    expect(await page.getByLabel('Payment', { exact: true }).inputValue()).toBe('pending_payment');
    expect(await page.locator('#cust-q').inputValue()).toBe('7930000004');
    expect(await page.evaluate('document.activeElement && document.activeElement.id')).toBe('cust-q');
    expect(await page.locator('#cust-list').textContent()).toContain('7930000004');
    await page.context().close();
  });
});

// ---- 030B: scroll positions ---------------------------------------------------------------------------------------------
const NARROW = { width: 390, height: 740 };
const winY = () => page.evaluate('scrollY') as Promise<number>;
/** The first table row below the sticky header, and its top on screen. */
const firstVisibleRow = () =>
  page.evaluate(`(() => { const edge = document.querySelector('.top').getBoundingClientRect().bottom; const r = [...document.querySelectorAll('#desk-body tbody tr')].find((x) => x.getBoundingClientRect().bottom > edge); return r ? [r.dataset.row, Math.round(r.getBoundingClientRect().top)] : null; })()`) as Promise<[string, number] | null>;
const rowTop = (key: string) => page.evaluate(`Math.round(document.querySelector('[data-row="${key}"]').getBoundingClientRect().top)`) as Promise<number>;

describe('030B: every scroll position survives the 3-second refresh', { timeout: 90_000 }, () => {
  for (const [name, viewport] of [['desktop', undefined], ['narrow', NARROW]] as const)
    t(`${name}: the window halfway, table side-scroll and a long open SMS stay put through 10 refreshes, a new SMS above and focus; manual scrolling still works`, async () => {
      await caseFor('7930000010', 'FT26SYN0001A');
      for (let i = 0; i < 40; i++) await cbeMerchantSms(`v2-SCROLL030B${String(i).padStart(4, '0')}`);
      const sid = q<{ id: string }>(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid DESC LIMIT 1 OFFSET 30`).id; // far down the list
      const body = q<{ body: string }>(`SELECT body FROM sms_candidates WHERE id = ?`, sid).body;
      db.raw.prepare(`UPDATE sms_candidates SET body = ? WHERE id = ?`).run(body + '\n' + Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a long fictional message`).join('\n'), sid);
      await open(REV, viewport);
      await page.getByRole('button', { name: 'Merchant SMS' }).click();
      await page.locator(`[data-key="sms:${sid}"]`).click();
      const text = page.locator(`[data-sms-text="${sid}"] .smstext`);
      await text.waitFor();
      expect(await text.evaluate((n) => n.scrollHeight > n.clientHeight)).toBe(true);
      await text.evaluate((n) => (n.scrollTop = 150));
      const wrap = page.locator('#desk-body .table-wrap');
      const sideScroll = await wrap.evaluate((n) => n.scrollWidth > n.clientWidth);
      if (name === 'narrow') expect(sideScroll).toBe(true);
      const left = sideScroll ? await wrap.evaluate((n) => ((n.scrollLeft = 90), n.scrollLeft)) : 0; // as far as the table allows
      await page.evaluate('scrollTo(0, (document.documentElement.scrollHeight - innerHeight) / 2)');
      const y = await winY();
      expect(y).toBeGreaterThan(200);

      await cycles(10); // 30 s
      expect(await winY()).toBe(y);
      expect(await text.evaluate((n) => n.scrollTop)).toBe(150);
      if (sideScroll) expect(await wrap.evaluate((n) => n.scrollLeft)).toBe(left);

      // A new SMS lands at the top of the list: the rows the reviewer is reading stay where they are on screen.
      const [row, top] = (await firstVisibleRow())!;
      await cbeMerchantSms('v2-SCROLL030BNEW1');
      await cycles(1);
      expect(await page.locator('#desk-body tbody tr').count()).toBe(41);
      expect(Math.abs((await rowTop(row)) - top)).toBeLessThanOrEqual(1);
      expect(await text.evaluate((n) => n.scrollTop)).toBe(150);
      if (sideScroll) expect(await wrap.evaluate((n) => n.scrollLeft)).toBe(left);

      // Focus restoration never scrolls: a focused button far above the view keeps focus, the view stays.
      const firstKey = await page.locator('#desk-body tbody tr').first().locator('[data-key]').getAttribute('data-key');
      await page.evaluate(`document.querySelector('[data-key="${firstKey}"]').focus({ preventScroll: true })`);
      const y2 = await winY();
      await cycles(2);
      expect(await winY()).toBe(y2);
      expect(await page.evaluate('document.activeElement.dataset.key')).toBe(firstKey);

      // Manual scrolling still responds, and a refresh keeps the new position (not an older one).
      await page.mouse.move(viewport ? 200 : 700, 400);
      await page.mouse.wheel(0, 300);
      for (let w = 0; (await winY()) === y2 && w < 100; w++) await sleep(10);
      const y3 = await winY();
      expect(y3).toBeGreaterThan(y2);
      await cycles(2);
      expect(await winY()).toBe(y3);
      await page.context().close();
    });

  t('narrow: the customer list (window and side-scroll) and the verification workspace keep their position through 10 refreshes each', async () => {
    for (let i = 0; i < 30; i++) await caseFor(`79300011${String(i).padStart(2, '0')}`, `FT26SCR${String(i).padStart(4, '0')}A`);
    await cbeMerchantSms('v2-SCROLL030BWS01');
    await open(OWNER, NARROW);
    await page.getByRole('button', { name: 'All customers' }).click();
    await page.locator('#cust-list tbody tr').first().waitFor();
    const wrap = page.locator('#cust-list .table-wrap');
    expect(await wrap.evaluate((n) => n.scrollWidth > n.clientWidth)).toBe(true);
    await wrap.evaluate((n) => (n.scrollLeft = 120));
    await page.evaluate('scrollTo(0, (document.documentElement.scrollHeight - innerHeight) / 2)');
    const y = await winY();
    expect(y).toBeGreaterThan(200);
    await cycles(10, 'customers');
    expect(await winY()).toBe(y);
    expect(await wrap.evaluate((n) => n.scrollLeft)).toBe(120);

    await page.getByRole('button', { name: 'CBE manual queue' }).click();
    await page.locator('#desk-body tbody tr').first().waitFor();
    await page.locator('#desk-body tbody tr').nth(5).locator('[data-key]').click();
    await ws('#ws-note').scrollIntoViewIfNeeded();
    await ws('#ws-note').fill('reading the statement');
    const yw = await winY();
    expect(yw).toBeGreaterThan(200);
    await cycles(10);
    expect(await winY()).toBe(yw);
    expect(await ws('#ws-note').inputValue()).toBe('reading the statement');
    await page.context().close();
  });
});

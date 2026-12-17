// MC-SUPPORT-DASHBOARD-FINAL-STABILITY-032: captures the 032 visual evidence from the REAL dashboard page and the REAL bot handlers on
// the FICTIONAL in-memory demo world (031 seed + seed032). Mock Telegram, mocked Mistral, no network. Run: npm run evidence:032
// Also measures the page locally (Chromium CDP metrics) against the 030B page script for comparison. LOCAL numbers only.
import { describe, it } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { app } from '../../../apps/worker/src/index.ts';
import { MESSAGES } from '../../../apps/worker/src/telegram/messages.ts';
import { Demo, MIN, NOW, PEOPLE, cust, refFor, seedDemo, tok, type Entry, type Lang } from '../manual-cbe-031/seed.ts';
import { seed032, type Seeded032 } from './seed032.ts';

const OUT = resolve('docs/evidence/mc-support-dashboard-final-stability-032');
const BEFORE031 = resolve('docs/evidence/mc-manual-cbe-visual-review-031/03-dashboard-desktop');
const DIR = { ba: '01-before-after', desk: '02-dashboard-desktop', mob: '03-dashboard-mobile', rec: '04-live-interaction-recording', tr: '05-transcripts', perf: '06-performance', doc: '07-review-documents' };
const ORIGIN = 'https://dash.demo032.test';
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const shots: { file: string; id: string; title: string; action: string; expected: string; actual: string }[] = [];
const notes: string[] = [];
let browser: Browser;
let d: Demo;
let S: Seeded032;
let altJs: string | null = null; // when set, /dashboard/app.js is answered with this script (the 030B comparison)

async function open(who: string, viewport = DESKTOP, video?: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport, ...(video ? { recordVideo: { dir: video, size: viewport } } : {}) });
  const [name, value] = (await d.session(who)).split('=') as [string, string];
  await ctx.addCookies([{ name, value, url: ORIGIN }]);
  const page = await ctx.newPage();
  page.on('dialog', (x) => void (x.type() === 'prompt' ? x.accept('Demo note: escalated for the owner to check the statement') : x.accept()));
  page.on('pageerror', (e) => notes.push(`Page script error (${who}): ${e.message}`));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (altJs && url.pathname === '/dashboard/app.js') return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: altJs });
    const r = await app.request(url.pathname + url.search, { method: req.method(), headers: await req.allHeaders(), body: req.postData() ?? undefined }, d.env);
    return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
  });
  await page.goto(`${ORIGIN}/dashboard#desk`);
  await page.locator('#desk-body table, #desk-body .empty').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await sleep(400);
  return page;
}
async function shot(page: Page, id: string, title: string, action: string, expected: string, o: { full?: boolean; mobile?: boolean; el?: string; actual?: string } = {}) {
  const file = `${o.mobile ? DIR.mob : DIR.desk}/${id}${o.mobile ? '-mobile' : ''}${o.full ? '-fullpage' : ''}.png`;
  await sleep(250);
  if (o.el) await page.locator(o.el).first().screenshot({ path: join(OUT, file), style: '.top{position:static!important}' });
  else await page.screenshot({ path: join(OUT, file), fullPage: !!o.full });
  shots.push({ file, id, title, action, expected, actual: o.actual ?? '' });
}
const ws = (p: Page, sel: string) => p.locator(`#desk-ws ${sel}`);
const text = async (p: Page, sel: string) => ((await p.locator(sel).first().textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
async function review(p: Page, claimId: string) {
  if (await p.locator('#desk-ws [data-back]').count()) await p.locator('#desk-ws [data-back]').first().click(); // 033G: an open case hides the queue
  await p.getByRole('button', { name: 'CBE manual queue', exact: true }).click();
  await sleep(300);
  await p.locator(`[data-key="rev:${claimId}"]`).click();
  await ws(p, '#ws-results [data-sms], #ws-results .empty').first().waitFor({ timeout: 10_000 }).catch(() => {});
  await sleep(400);
}
async function settle(p: Page, sel = '#ws-fb') {
  for (let w = 0; w < 100; w++) {
    const t = await text(p, sel);
    if (t && !/Working/.test(t)) return t;
    await sleep(50);
  }
  return text(p, sel);
}
async function fillVerify(p: Page, ref: string, amount: string) {
  await ws(p, '#ws-ref').fill(ref);
  await ws(p, '#ws-amt').fill(amount);
  await ws(p, '#ws-acc').selectOption('2065');
  await ws(p, '#ws-st').fill('Completed');
  await ws(p, '#ws-at').fill(new Date(NOW + 3 * 3_600_000 - 60_000).toISOString().slice(0, 16));
  await ws(p, '#ws-ok').check();
}
async function takeAndReserve(p: Page, smsId: string) {
  await ws(p, 'button[data-act="take"]').click();
  await settle(p);
  await ws(p, '#wsf-q').fill(smsId);
  await ws(p, '#wsf-q').press('Enter');
  await sleep(500);
  await ws(p, `[data-sms="${smsId}"] button[data-reserve]`).click();
  await sleep(700);
}
async function scene(name: string, f: () => Promise<void>) {
  try {
    await f();
  } catch (e) {
    notes.push(`NOT CAPTURED: ${name}: ${(e as Error).message.split('\n')[0]}`);
  }
}

// ---- transcripts of the changed customer messages (real bot handlers, mock Telegram) ----------------------------------------
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tgHtml = (s: string) => esc(s).replace(/&lt;(\/?)(b|i|u|s|code)&gt;/g, '<$1$2>').replace(/\n/g, '<br>');
const LABEL = 'MOCKED LOCAL TRANSCRIPT — produced by the real bot handlers with mock Telegram. NOT a Telegram screenshot. Fictional customer and payment.';
function transcriptHtml(title: string, entries: Entry[]) {
  const rows = entries.slice(-6).map((e) => {
    const time = new Date(e.at + 3 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ');
    if (e.from === 'note') return `<div class="note">${esc(e.text)}</div>`;
    const btns = e.buttons?.length ? `<div class="kb">${e.buttons.map((r) => `<div class="kr">${r.map((b) => `<span>${esc(b)}</span>`).join('')}</div>`).join('')}</div>` : '';
    return `<div class="m ${e.from}"><div class="b">${e.from === 'bot' ? tgHtml(e.text) : esc(e.text)}<span class="t">${time}</span></div>${btns}</div>`;
  });
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>
body{margin:0;background:#e9eef3;font:14px/1.4 "Segoe UI","Nyala","Abyssinica SIL",system-ui,sans-serif;color:#111}.lab{background:#7a1f1f;color:#fff;padding:8px 12px;font-size:12px;font-weight:600}
.h{background:#2b5278;color:#fff;padding:10px 12px;font-weight:600}.c{padding:10px;max-width:460px}.m{margin:6px 0;display:flex;flex-direction:column}.m.customer{align-items:flex-end}
.b{max-width:85%;padding:7px 10px;border-radius:12px;background:#fff;box-shadow:0 1px 1px #0002}.customer .b{background:#d9f5c5}.t{display:block;font-size:10px;color:#777;text-align:right}
.kb{max-width:85%;margin-top:3px}.kr{display:flex;gap:3px;margin-top:3px}.kr span{flex:1;background:#5a83ad;color:#fff;text-align:center;border-radius:6px;padding:6px;font-size:12px}
.note{margin:8px 0;padding:6px 8px;border:1px dashed #888;border-radius:6px;font-size:12px;background:#fffbe6}</style><div class="lab">${LABEL}</div><div class="h">${esc(title)}</div><div class="c">${rows.join('')}</div>`;
}

// ---- local performance (Chromium CDP metrics; fictional data; NOT Cloudflare numbers) -----------------------------------------
async function measure(label: string): Promise<Record<string, number | string>> {
  const p = await open(PEOPLE.REV1);
  await p.getByRole('button', { name: 'Merchant SMS', exact: true }).click();
  await sleep(3_500);
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Performance.enable');
  await p.evaluate(`(() => { window.__m = { added: 0, removed: 0 }; new MutationObserver((ms) => { for (const m of ms) { window.__m.added += m.addedNodes.length; window.__m.removed += m.removedNodes.length; } }).observe(document.getElementById('desk'), { childList: true, subtree: true }); })()`);
  const metric = async () => Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map((m) => [m.name, m.value]));
  const a = await metric();
  const SECS = 30; // ten 3-second refreshes on an unchanged world (every poll answers 200 or 304 as the server decides)
  await sleep(SECS * 1000);
  const b = await metric();
  const m = (await p.evaluate('window.__m')) as { added: number; removed: number };
  const rows = await p.locator('#desk-body tr[data-row]').count();
  await p.context().close();
  return {
    page: label,
    view: 'Merchant SMS tab, 100 newest SMS, unchanged data, 30 s (≈10 refreshes)',
    rowsShown: rows,
    domNodesAddedPerRefresh: +(m.added / 10).toFixed(1),
    domNodesRemovedPerRefresh: +(m.removed / 10).toFixed(1),
    scriptMsPerRefresh: +((((b.ScriptDuration ?? 0) - (a.ScriptDuration ?? 0)) * 1000) / 10).toFixed(2),
    layoutMsPerRefresh: +((((b.LayoutDuration ?? 0) - (a.LayoutDuration ?? 0)) * 1000) / 10).toFixed(2),
    styleRecalcMsPerRefresh: +((((b.RecalcStyleDuration ?? 0) - (a.RecalcStyleDuration ?? 0)) * 1000) / 10).toFixed(2),
    layoutCountPerRefresh: +(((b.LayoutCount ?? 0) - (a.LayoutCount ?? 0)) / 10).toFixed(1),
  };
}
async function serverTimings() {
  const rev = await d.session(PEOPLE.REV1);
  const get = async (path: string, n = 20, etag?: string) => {
    const t: number[] = [];
    let size = 0;
    let status = 0;
    for (let i = 0; i < n; i++) {
      const s = performance.now();
      const r = await app.request(path, { headers: { cookie: rev, ...(etag ? { 'if-none-match': etag } : {}) } }, d.env);
      const body = await r.arrayBuffer();
      t.push(performance.now() - s);
      size = body.byteLength;
      status = r.status;
    }
    t.sort((x, y) => x - y);
    return { path: path.replace(/claim=[^&]+/, 'claim=…'), status, bytes: size, p50ms: +t[Math.floor(n / 2)]!.toFixed(2), p95ms: +t[Math.floor(n * 0.95) - 1]!.toFixed(2) };
  };
  const st = await app.request('/dashboard/api/cbe/state', { headers: { cookie: rev } }, d.env);
  const etag = st.headers.get('etag') ?? undefined;
  const claim = S.scene.themes.claimId;
  const out = [
    { what: 'refresh, full answer', ...(await get('/dashboard/api/cbe/state')) },
    { what: 'refresh, unchanged (304)', ...(await get('/dashboard/api/cbe/state', 20, etag)) },
    { what: 'workspace search, default ranking', ...(await get(`/dashboard/api/cbe/sms?claim=${claim}`)) },
    { what: 'search by amount', ...(await get(`/dashboard/api/cbe/sms?claim=${claim}&amount=3000`)) },
    { what: 'search page 5', ...(await get(`/dashboard/api/cbe/sms?claim=${claim}&page=5`)) },
    { what: 'claim detail', ...(await get(`/dashboard/api/cbe/claims/${claim}`)) },
  ];
  // Actions: take, reserve, release, verify (each once; fictional).
  const time = async (what: string, f: () => Response | Promise<Response>) => {
    const s = performance.now();
    const r = await f();
    out.push({ what, path: '', status: r.status, bytes: 0, p50ms: +(performance.now() - s).toFixed(2), p95ms: NaN });
  };
  const c = S.scene.rivalTake; // released by reviewer 2 in the "other reviewer" scene: open, nobody holds it
  const post = (path: string, body: unknown) => app.request(`/dashboard/api${path}`, { method: 'POST', headers: { cookie: rev, 'content-type': 'application/json', origin: 'https://dash.example' }, body: JSON.stringify(body) }, d.env);
  await time('take case', () => post(`/cbe/claims/${c.claimId}/lease`, { action: 'take' }));
  await time('reserve SMS', () => post(`/cbe/sms/${c.smsId}/reserve`, { claimId: c.claimId, action: 'reserve' }));
  await time('release SMS', () => post(`/cbe/sms/${c.smsId}/reserve`, { claimId: c.claimId, action: 'release' }));
  await time('release case', () => post(`/cbe/claims/${c.claimId}/lease`, { action: 'release' }));
  await post(`/cbe/claims/${c.claimId}/lease`, { action: 'take' });
  await post(`/cbe/sms/${c.smsId}/reserve`, { claimId: c.claimId, action: 'reserve' });
  await time('verify (allocation, entitlement, invitation queued)', () => post(`/cbe/claims/${c.claimId}/verify`, { smsCandidateId: c.smsId, reference: c.ref, currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', amount: d.priceOf(c.u), transactionAt: new Date(NOW - 60_000).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true }));
  // Three concurrent reviewer sessions polling once each.
  const sess = await Promise.all([PEOPLE.REV1, PEOPLE.REV2, PEOPLE.REV3].map((x) => d.session(x)));
  const s3 = performance.now();
  const rs = await Promise.all(sess.map((ck) => app.request('/dashboard/api/cbe/state', { headers: { cookie: ck } }, d.env)));
  out.push({ what: '3 reviewer sessions polling at once (all three answered)', path: '/dashboard/api/cbe/state', status: rs.every((r) => r.status === 200) ? 200 : 0, bytes: 0, p50ms: +(performance.now() - s3).toFixed(2), p95ms: NaN });
  return out;
}

describe('032 visual evidence', { timeout: 1_800_000 }, () => {
  it('captures the Support dashboard final stability package', async () => {
    for (const x of Object.values(DIR)) rmSync(join(OUT, x), { recursive: true, force: true });
    for (const x of Object.values(DIR)) mkdirSync(join(OUT, x), { recursive: true });
    browser = await chromium.launch();
    d = new Demo().boot();
    await seedDemo(d, { leaveEnglishOpen: true });
    S = await seed032(d);
    d.at(NOW);
    const facts: Record<string, unknown> = {
      enrollments: d.n('enrollments'),
      cbeSms: d.n(`sms_candidates WHERE provider = 'cbe'`),
      sameAmount3000Sms: d.n(`sms_candidates WHERE provider = 'cbe' AND amount_minor = 300000`),
      openManualCases: d.n(`payment_claims WHERE route = 'manual' AND status IN ('pending','review')`),
      allocations: d.n('allocations'),
      prices: d.all(`SELECT pricing_basis, price_minor, count(*) n FROM enrollments GROUP BY pricing_basis, price_minor ORDER BY price_minor`),
      inviteOutbox: d.all(`SELECT status, count(*) n FROM outbox WHERE kind = 'issue_invite' GROUP BY status`),
      seedFailures: d.failures,
    };

    // ---- 1-4: queue, searchable selection, many suggestions, the compact workspace (desktop and phone) ----
    const C6 = { claimId: d.claimOf(cust(6, 'en')).id, u: cust(6, 'en'), ref: refFor(6, 'en') };
    const sms6 = d.q<{ id: string }>(`SELECT id FROM sms_candidates WHERE body LIKE ? LIMIT 1`, `%${tok('C06EN0')}%`).id;
    for (const vp of [DESKTOP, MOBILE]) {
      const m = vp === MOBILE;
      await scene(`queue ${m ? 'mobile' : 'desktop'}`, async () => {
        const p = await open(PEOPLE.REV1, vp);
        await shot(p, 'A01-queue-populated', 'Populated verification queue', 'Reviewer opens Support › CBE manual queue.', 'Longest waiting first; Normal/High/Critical pills; notes column readable; on a phone each case is a card (no side-scroll).', { mobile: m, actual: `${await p.locator('#desk-body tr[data-row]').count()} cases listed; page wider than screen: ${await p.evaluate('document.documentElement.scrollWidth > innerWidth')}` });
        await review(p, C6.claimId);
        await shot(p, 'A04-workspace-compact', 'Complete compact verification workspace (three areas)', 'Press Review on a case.', 'Customer evidence (untrusted), merchant evidence search with a bounded list, verification and decisions with sticky actions.', { mobile: m, actual: await text(p, '#wsf-count') });
        await shot(p, 'A04-workspace-compact', 'Compact workspace, whole page', 'Scroll the page.', 'The page no longer runs through 20 full SMS before the decision buttons.', { mobile: m, full: true });
        await shot(p, 'A03-many-same-amount', 'Many same-amount SMS suggestions (bounded, ranked, paginated)', 'Read the merchant evidence list.', '25 per page, closest in time to the customer’s submission first; “No FT reference in this SMS” shown honestly.', { mobile: m, el: '#desk-ws .ws3 > .panel:nth-child(2)', actual: await text(p, '#wsf-count') });
        await ws(p, '#wsf-amount').fill(d.priceOf(C6.u));
        await ws(p, '#wsf-from').fill(new Date(NOW + 3 * 3_600_000 - 2 * MIN).toISOString().slice(0, 16)).catch(() => {});
        await ws(p, '#wsf-amount').press('Enter');
        await sleep(600);
        await shot(p, 'A02-searchable-selection', 'Searchable SMS selection (amount and time filter)', 'Type the fee and a “from” time; press Enter.', 'Only matching SMS; filters stay typed through refreshes.', { mobile: m, el: '#desk-ws .ws3 > .panel:nth-child(2)', actual: await text(p, '#wsf-count') });
        await p.context().close();
      });
    }

    // ---- 5-8: expanded SMS, reserved SMS, incorrect amount inline, successful approval with delivery status (desktop) ----
    await scene('approval desktop', async () => {
      const p = await open(PEOPLE.REV1);
      await review(p, C6.claimId);
      await ws(p, 'button[data-act="verify"]').scrollIntoViewIfNeeded();
      await shot(p, 'A10-disabled-explained', 'Disabled actions with an explanation', 'Open a case without taking it.', 'Verify is visibly disabled (dashed, muted) and says “Take this case before verifying.”', { el: '#desk-ws .act', actual: await text(p, '#ws-why') });
      await takeAndReserve(p, sms6);
      await ws(p, `[data-sms="${sms6}"] button[data-view]`).click();
      await sleep(600);
      await shot(p, 'A05-sms-expanded', 'Expanded merchant SMS inside the workspace', 'Press “View text” on a result.', 'Full SMS and “Open official receipt” (new tab); stays open through refreshes.', { el: '#desk-ws .ws3 > .panel:nth-child(2)' });
      await shot(p, 'A06-sms-reserved', 'Selected and reserved SMS', 'Take the case, then “Reserve for this case”.', 'Row marked reserved for this case; its ID fills the form; others cannot use it.', { actual: `form SMS = ${await ws(p, '#ws-sms').inputValue()}` });
      await fillVerify(p, C6.ref, '2,000.00');
      await ws(p, 'button[data-act="verify"]').click();
      const fb = await settle(p);
      await shot(p, 'A07-incorrect-amount-inline', 'Incorrect amount refused, explained beside the buttons', 'Enter a lower credited amount and press Verify.', 'Readable sentence next to the buttons; no allocation.', { el: '#desk-ws .act', actual: fb });
      await ws(p, '#ws-amt').fill(d.priceOf(C6.u));
      await ws(p, 'button[data-act="verify"]').click();
      await settle(p);
      for (let w = 0; w < 60 && !(await text(p, '#ws-delivery')); w++) await sleep(50);
      await shot(p, 'A08-approval-queued', 'Successful approval: decision recorded, invitation queued', 'Correct the amount and press Verify.', '“Payment verified and allocated”; Invitation: queued (not “customer told”); buttons locked.', { el: '#desk-ws .act', actual: await text(p, '#ws-delivery') });
      await d.flush();
      await sleep(3_600);
      await shot(p, 'A08-approval-accepted', 'Successful approval: Telegram accepted the invitation', 'Wait for the outbox to send (mock Telegram).', '“accepted by Telegram (this does not prove the customer has read it)”.', { el: '#desk-ws .act', actual: await text(p, '#ws-delivery') });
      await p.context().close();
    });

    // Delivery states for other verified customers: failed and unknown (read-only workspace views).
    await scene('delivery states', async () => {
      const rev = await d.session(PEOPLE.REV1);
      for (const k of ['failed', 'unknown', 'queued'] as const) {
        const r = await app.request(`/dashboard/api/cbe/claims/${S.delivery[k].claimId}/delivery`, { headers: { cookie: rev } }, d.env);
        facts[`delivery_${k}`] = await r.json();
      }
    });

    // ---- 9: duplicate payment prevention ----
    await scene('duplicate', async () => {
      const x = S.scene.duplicate;
      const p = await open(PEOPLE.REV2);
      await review(p, x.claimId);
      await ws(p, 'button[data-act="take"]').click();
      await settle(p);
      await ws(p, '#ws-sms').fill(x.smsId);
      await sleep(400);
      await fillVerify(p, x.ref, d.priceOf(x.u));
      await sleep(300);
      await shot(p, 'A09-duplicate-prevented', 'Duplicate payment prevention', 'Another customer typed a reference that is already paid; the reviewer enters that payment’s (already allocated) SMS.', '“used (read-only)”; Verify disabled with “This transaction has already been used”; the server refuses regardless.', { el: '#desk-ws .act', actual: (await text(p, '#ws-live')) + ' | ' + (await text(p, '#ws-why')) });
      const r = await d.dash(PEOPLE.REV2, 'POST', `/cbe/claims/${x.claimId}/verify`, { smsCandidateId: x.smsId, reference: x.ref, currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', amount: d.priceOf(x.u), transactionAt: new Date(NOW - 60_000).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true });
      facts.duplicateVerifyByApi = { status: r.status, error: (r.json as { error?: string })?.error };
      await p.context().close();
    });

    // ---- 11: every rejection decision (English cases left open by the seed), inline result ----
    const decisions: [number, string, string][] = [[8, 'insufficient_amount', 'Reject: insufficient amount'], [9, 'transaction_already_used', 'Reject: transaction already used'], [10, 'payment_not_found', 'Reject: payment not found'], [11, 'wrong_receiving_account', 'Reject: wrong receiving account'], [12, 'failed_payment', 'Reject: failed, reversed or invalid'], [13, 'resubmission_requested', 'Request clearer receipt or reference']];
    await scene('rejections', async () => {
      const p = await open(PEOPLE.REV1);
      for (const [s, code, label] of decisions) {
        await review(p, d.claimOf(cust(s, 'en')).id);
        await ws(p, 'button[data-act="take"]').click();
        await settle(p);
        // payment_not_found asks the reviewer to confirm the sources are healthy (a confirm dialog, accepted by the capture)
        await ws(p, `button[data-act="decide"]:has-text("${label}")`).click();
        await settle(p);
        await sleep(300);
        await shot(p, `A11-reject-${code}`, `Decision: ${label}`, `Take the case and press “${label}”.`, 'Result beside the buttons; case leaves the queue; customer message queued.', { el: '#desk-ws .act', actual: (await text(p, '#ws-fb')) + ' | ' + (await text(p, '#ws-delivery')) });
        await p.locator('#desk-ws [data-close]').click().catch(() => {});
      }
      await p.context().close();
      await d.flush();
    });

    // ---- 12-13: phone approval and rejection ----
    await scene('mobile approve/reject', async () => {
      const a = S.scene.approveMobile;
      const p = await open(PEOPLE.REV1, MOBILE);
      await review(p, a.claimId);
      await takeAndReserve(p, a.smsId);
      await fillVerify(p, a.ref, d.priceOf(a.u));
      await ws(p, 'button[data-act="verify"]').scrollIntoViewIfNeeded();
      await ws(p, 'button[data-act="verify"]').click();
      await settle(p);
      for (let w = 0; w < 60 && !(await text(p, '#ws-delivery')); w++) await sleep(50);
      await ws(p, '#ws-fb').scrollIntoViewIfNeeded();
      await shot(p, 'A12-approval', 'Phone: successful approval', 'On a 390 px phone: take, reserve, fill, Verify.', 'Result and delivery status visible where the reviewer tapped.', { mobile: true, actual: await text(p, '#ws-delivery') });
      const r = S.scene.rejectMobile;
      await review(p, r.claimId);
      await ws(p, 'button[data-act="take"]').click();
      await settle(p);
      await ws(p, 'button[data-act="decide"]:has-text("Reject: wrong receiving account")').scrollIntoViewIfNeeded();
      await ws(p, 'button[data-act="decide"]:has-text("Reject: wrong receiving account")').click();
      await settle(p);
      await ws(p, '#ws-fb').scrollIntoViewIfNeeded();
      await shot(p, 'A13-rejection', 'Phone: rejection', 'On a phone: take, “Reject: wrong receiving account”.', 'Result beside the buttons.', { mobile: true, actual: await text(p, '#ws-fb') });
      await p.context().close();
    });

    // ---- 14-16: another reviewer takes, releases, completes a case that is open here ----
    await scene('other reviewer', async () => {
      const c = S.scene.rivalTake;
      const p = await open(PEOPLE.REV1);
      await review(p, c.claimId);
      await d.take(PEOPLE.REV2, c.claimId);
      await sleep(3_600);
      await shot(p, 'A14-other-reviewer-takes', 'Another reviewer takes the case', 'Reviewer 2 takes the case this reviewer has open.', '“Another reviewer holds this case”; Verify and decisions disabled (Take stays pressable: the server refuses it and the page says so).', { el: '#desk-ws .act', actual: (await text(p, '#ws-live')) + ' | ' + (await text(p, '#ws-why')) });
      await d.dash(PEOPLE.REV2, 'POST', `/cbe/claims/${c.claimId}/lease`, { action: 'release' });
      await sleep(3_600);
      await shot(p, 'A15-other-reviewer-releases', 'Another reviewer releases the case', 'Reviewer 2 releases it.', 'Only “Take case” comes back; Verify still says to take the case first.', { el: '#desk-ws .act', actual: (await text(p, '#ws-live')) + ' | ' + (await text(p, '#ws-why')) });
      const k = S.scene.rivalComplete;
      await review(p, k.claimId);
      await d.verify(PEOPLE.REV2, k.u, k.smsId, k.ref);
      await sleep(3_600);
      await shot(p, 'A16-other-reviewer-completes', 'Another reviewer completes the case while it is open here', 'Reviewer 2 verifies the case this reviewer is looking at.', '“no longer open”; every action disabled; no second allocation possible.', { el: '#desk-ws .act', actual: await text(p, '#ws-live') });
      await p.context().close();
    });

    // ---- 17: expired SMS text; 19-20: themes ----
    await scene('expired + themes', async () => {
      const p = await open(PEOPLE.REV1);
      const t = S.scene.themes;
      await review(p, t.claimId);
      await ws(p, '#wsf-state').selectOption('all');
      await ws(p, '#wsf-to').fill(new Date(NOW + 3 * 3_600_000 - 30 * 24 * 3_600_000).toISOString().slice(0, 16));
      await ws(p, '#wsf-to').press('Enter');
      await sleep(600);
      const first = ws(p, '#ws-results [data-sms]').first();
      await first.locator('button[data-view]').click().catch(() => {});
      await sleep(600);
      await shot(p, 'A17-expired-sms-text', 'Expired SMS text is not shown', 'Search SMS older than 30 days (state: all) and open one.', 'No raw text in the page: “Text expired under the retention policy”.', { el: '#desk-ws .ws3 > .panel:nth-child(2)', actual: await text(p, '#ws-results') });
      await ws(p, '#wsf-state').selectOption('eligible');
      await ws(p, '#wsf-to').fill('');
      await ws(p, '#wsf-to').press('Enter');
      await sleep(600);
      await shot(p, 'A19-theme-classic', 'Classic theme', 'Workspace in the Classic theme.', 'Same layout; disabled buttons distinct.', { actual: 'classic' });
      await p.evaluate(`document.documentElement.dataset.theme = 'midnight'`);
      await sleep(300);
      await shot(p, 'A20-theme-midnight', 'Midnight theme', 'Workspace in the Midnight theme.', 'Same layout; disabled buttons distinct.', { actual: 'midnight' });
      await p.context().close();
    });

    // ---- 18: session expiry ----
    await scene('session expiry', async () => {
      const p = await open(PEOPLE.REV3);
      await review(p, S.scene.themes.claimId);
      await ws(p, '#ws-note').fill('half-typed note');
      d.db.raw.prepare(`DELETE FROM dashboard_sessions WHERE telegram_user_id = ?`).run(PEOPLE.REV3);
      await sleep(3_600);
      await shot(p, 'A18-session-expired', 'Session expired during verification', 'The 8-hour session ends (or sign-out elsewhere) while a case is open.', 'Merchant SMS and customer evidence removed from the page; a sign-in link; nothing submitted.', { actual: `${await text(p, '#desk-msg')} | evidence rows left: ${await p.locator('#desk-ws [data-sms], [data-sms-text]').count()}` });
      await p.context().close();
    });

    // ---- before/after against 031 (same view, same fictional world) ----
    for (const [before, after, what] of [
      ['D13-workspace-before-approval.png', `${DIR.desk}/A04-workspace-compact.png`, 'workspace'],
      ['D12-incorrect-amount-refused.png', `${DIR.desk}/A07-incorrect-amount-inline.png`, 'incorrect-amount'],
      ['D16a-decision-buttons.png', `${DIR.desk}/A10-disabled-explained.png`, 'disabled-verify'],
      ['D03-queue-populated.png', `${DIR.desk}/A01-queue-populated.png`, 'queue'],
    ] as const) {
      if (existsSync(join(BEFORE031, before))) copyFileSync(join(BEFORE031, before), join(OUT, DIR.ba, `${what}-before-031.png`));
      if (existsSync(join(OUT, after))) copyFileSync(join(OUT, after), join(OUT, DIR.ba, `${what}-after-032.png`));
    }
    const mb = resolve('docs/evidence/mc-manual-cbe-visual-review-031/04-dashboard-mobile/D03-queue-populated-mobile.png');
    if (existsSync(mb)) copyFileSync(mb, join(OUT, DIR.ba, 'queue-mobile-before-031.png'));
    if (existsSync(join(OUT, DIR.mob, 'A01-queue-populated-mobile.png'))) copyFileSync(join(OUT, DIR.mob, 'A01-queue-populated-mobile.png'), join(OUT, DIR.ba, 'queue-mobile-after-032.png'));

    // ---- live interaction recording ----
    await scene('recording', async () => {
      const vdir = join(OUT, DIR.rec, 'tmp');
      const p = await open(PEOPLE.REV1, DESKTOP, vdir);
      const obs: string[] = [];
      await p.getByRole('button', { name: 'Merchant SMS', exact: true }).click();
      await sleep(800);
      await p.evaluate(`(() => { for (const r of document.querySelectorAll('#desk-body tr[data-row]')) r.__kept = 1; })()`);
      const firstView = p.locator('#desk-body tr[data-row^="sms:"] button', { hasText: 'View' }).nth(3);
      await firstView.click();
      await p.locator('[data-sms-text]').first().waitFor();
      await p.evaluate('window.scrollTo(0, 420)');
      await p.locator('#desk-body .table-wrap').first().evaluate((e) => (e.scrollLeft = 120));
      await sleep(3_500);
      await d.sms(tok('LIVE01'), '3,000.00', 2_000);
      await sleep(4_000);
      const scroll = await p.evaluate('window.scrollY');
      obs.push(`New SMS arrived during review: rows ${await p.locator('#desk-body tr[data-row]').count()}, existing row nodes kept: ${await p.evaluate(`[...document.querySelectorAll('#desk-body tr[data-row]')].filter((r) => r.__kept).length`)}, open SMS still open: ${(await p.locator('[data-sms-text]').count()) === 1}, window scroll ${scroll} (set 420)`);
      const c = S.scene.themes;
      await review(p, c.claimId);
      await ws(p, '#ws-note').fill('Checking the statement for this customer');
      await ws(p, '#ws-results').evaluate((e) => (e.scrollTop = 300));
      await sleep(6_500);
      obs.push(`Typed note after two refreshes: “${await ws(p, '#ws-note').inputValue()}”; evidence list scroll ${await ws(p, '#ws-results').evaluate((e) => e.scrollTop)} (set 300)`);
      await d.take(PEOPLE.REV2, c.claimId);
      await sleep(3_800);
      obs.push(`Reviewer 2 took the case: ${await text(p, '#ws-live')}`);
      await d.dash(PEOPLE.REV2, 'POST', `/cbe/claims/${c.claimId}/lease`, { action: 'release' });
      await sleep(3_800);
      obs.push(`Reviewer 2 released it: ${await text(p, '#ws-live')}`);
      await d.verify(PEOPLE.REV2, c.u, c.smsId, c.ref);
      await sleep(4_000);
      obs.push(`Reviewer 2 completed it: ${await text(p, '#ws-live')}; note still typed: ${(await ws(p, '#ws-note').inputValue()) !== ''}`);
      const vid = p.video();
      await p.context().close();
      const src = await vid!.path();
      renameSync(src, join(OUT, DIR.rec, 'R01-live-refresh-and-reviewers.webm'));
      rmSync(vdir, { recursive: true, force: true });
      writeFileSync(join(OUT, DIR.rec, 'R01-observations.json'), JSON.stringify(obs, null, 2));
    });

    // ---- bilingual transcripts of the changed customer messages ----
    await scene('transcripts', async () => {
      const p = await browser.newPage({ viewport: { width: 480, height: 800 }, deviceScaleFactor: 1.5 });
      for (const lang of ['en', 'am'] as Lang[]) {
        for (const [s, code] of [[11, 'wrong_receiving_account'], [12, 'failed_payment'], [10, 'payment_not_found']] as const) {
          const u = cust(s, lang);
          const entries = d.log.get(u);
          if (!entries?.length) continue;
          const html = transcriptHtml(`${code} · ${lang === 'en' ? 'English' : 'Amharic'} · customer ${u}`, entries);
          const name = `T-${code}-${lang}`;
          writeFileSync(join(OUT, DIR.tr, `${name}.html`), html);
          await p.setContent(html);
          await p.screenshot({ path: join(OUT, DIR.tr, `${name}.png`), fullPage: true });
        }
      }
      await p.close();
      writeFileSync(join(OUT, DIR.tr, 'changed-messages.json'), JSON.stringify({ manual_wrong_account: MESSAGES.manual_wrong_account, manual_failed: MESSAGES.manual_failed, note: 'Amharic: template review only; not checked by a fluent speaker.' }, null, 2));
    });

    // ---- performance (local, fictional) ----
    await scene('performance', async () => {
      const after = await measure('032');
      const old = execFileSync('git', ['show', 'a54db59:apps/worker/src/dashboard/page.ts'], { encoding: 'utf8', maxBuffer: 8 << 20 });
      const tmp = join(OUT, DIR.perf, 'page-030b.tmp.ts');
      writeFileSync(tmp, old);
      altJs = ((await import(pathToFileURL(tmp).href)) as { DASHBOARD_JS: string }).DASHBOARD_JS;
      rmSync(tmp);
      const before = await measure('030B (a54db59)');
      altJs = null;
      const server = await serverTimings();
      writeFileSync(join(OUT, DIR.perf, 'measurements.json'), JSON.stringify({ note: 'LOCAL measurements: Node + in-memory SQLite + headless Chromium on the development PC, fictional data. Not Cloudflare, D1 or real-phone numbers.', dataset: facts, page: [before, after], server }, null, 2));
    });

    writeFileSync(join(OUT, DIR.doc, 'screenshot-index.json'), JSON.stringify(shots, null, 2));
    writeFileSync(join(OUT, DIR.doc, 'capture-facts.json'), JSON.stringify({ facts, notes }, null, 2));
    writeFileSync(join(OUT, DIR.doc, 'screenshot-index.md'), `# 032 screenshot index\n\nReal dashboard page, fictional in-memory data, mock Telegram. ${shots.length} screenshots.\n\n| # | File | What | Reviewer action | Expected | Observed on the page |\n|---|---|---|---|---|---|\n${shots.map((s, i) => `| ${i + 1} | ${s.file} | ${s.title} | ${s.action} | ${s.expected} | ${s.actual.replace(/\|/g, '/')} |`).join('\n')}\n${notes.length ? `\n## Capture notes\n\n${notes.map((n) => `- ${n}`).join('\n')}\n` : ''}`);
    // Walkthrough PDF: numbered screenshots with the scenario, the action and the expected outcome.
    const html = `<!doctype html><meta charset="utf-8"><style>body{font:12px system-ui;margin:24px}h1{font-size:20px}.s{page-break-inside:avoid;margin:0 0 18px}img{max-width:100%;max-height:640px;border:1px solid #ccc}.lab{color:#7a1f1f;font-weight:600}</style>
<h1>M_S Trading · Support dashboard final stability (032) · visual walkthrough</h1><p class="lab">Real dashboard page and bot handlers; FICTIONAL in-memory data; mock Telegram and mocked Mistral. Not staging, not production.</p>
${shots.map((s, i) => `<div class="s"><h3>${i + 1}. ${esc(s.title)}</h3><p><b>Action:</b> ${esc(s.action)}<br><b>Expected:</b> ${esc(s.expected)}<br><b>Observed:</b> ${esc(s.actual || '(see image)')}</p><img src="${pathToFileURL(join(OUT, s.file)).href}"></div>`).join('')}`;
    const pdfPage = await browser.newPage();
    const hp = join(OUT, DIR.doc, 'walkthrough.tmp.html');
    writeFileSync(hp, html);
    await pdfPage.goto(pathToFileURL(hp).href);
    await pdfPage.pdf({ path: join(OUT, DIR.doc, 'MS-Trading-Support-Dashboard-Final-032-walkthrough.pdf'), format: 'A4', printBackground: true });
    rmSync(hp);
    await browser.close();
    process.stderr.write(`\n032 evidence: ${shots.length} screenshots, ${readdirSync(join(OUT, DIR.desk)).length} desktop, ${readdirSync(join(OUT, DIR.mob)).length} mobile; notes: ${notes.length}\n${notes.join('\n')}\n`);
  });
});

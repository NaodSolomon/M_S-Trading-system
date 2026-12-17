// MC-PAYMENT-PERFORMANCE-FINALIZATION-033: screenshots of the 033 dashboard changes from the REAL page on the FICTIONAL 031+032 demo
// world (mock Telegram, no network, no bank). Run: npm run evidence:033. Writes docs/evidence/mc-payment-performance-finalization-033/.
import { it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { app } from '../../../apps/worker/src/index.ts';
import { cbeFallback } from '../../../apps/worker/src/payments/cbe-mode.ts';
import { Demo, NOW, PEOPLE, seedDemo } from '../manual-cbe-031/seed.ts';
import { seed032, type Seeded032 } from '../support-desk-032/seed032.ts';

const OUT = resolve('docs/evidence/mc-payment-performance-finalization-033');
const DIRS = ['01-mode-switch', '02-fallback', '03-dedicated-workspace', '04-expired-sms', '05-exact-sms-lookup', '07-session-expiry'];
const ORIGIN = 'https://dash.demo033.test';
const DESKTOP = { width: 1440, height: 900 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const index: { file: string; title: string; shows: string }[] = [];
const dialogs: string[] = [];
const notes: string[] = [];
let browser: Browser;
let d: Demo;

async function open(who: string, o: { viewport?: { width: number; height: number }; midnight?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({ viewport: o.viewport ?? DESKTOP });
  const [name, value] = (await d.session(who)).split('=') as [string, string];
  await ctx.addCookies([{ name, value, url: ORIGIN }]);
  if (o.midnight) await ctx.addInitScript(() => localStorage.setItem('ms-dashboard-theme', 'midnight'));
  const page = await ctx.newPage();
  page.on('dialog', (x) => void (dialogs.push(`${who}: ${x.message()}`), x.accept()));
  page.on('pageerror', (e) => notes.push(`Page script error (${who}): ${e.message}`));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const r = await app.request(url.pathname + url.search, { method: req.method(), headers: await req.allHeaders(), body: req.postData() ?? undefined }, d.env);
    return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
  });
  await page.goto(`${ORIGIN}/dashboard#desk`);
  await page.locator('#desk-body table, #desk-body .empty').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await sleep(500);
  return page;
}
async function shot(page: Page, file: string, title: string, shows: string, o: { full?: boolean; el?: string } = {}) {
  await sleep(300);
  if (o.el) await page.locator(o.el).first().screenshot({ path: join(OUT, file) });
  else await page.screenshot({ path: join(OUT, file), fullPage: !!o.full });
  index.push({ file, title, shows });
}
const setting = (k: string, v: string) => d.db.raw.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run(k, v);
const processorUp = () => { setting('receipt_processor_seen_at', new Date(NOW).toISOString()); setting('receipt_processor_cbe', 'browser_json'); };
async function refresh(p: Page) {
  await p.reload();
  await p.locator('#desk-body table, #desk-body .empty').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await sleep(500);
}

it('captures the 033 dashboard evidence', { timeout: 600_000 }, async () => {
  for (const x of DIRS) rmSync(join(OUT, x), { recursive: true, force: true });
  for (const x of DIRS) mkdirSync(join(OUT, x), { recursive: true });
  browser = await chromium.launch();
  d = new Demo().boot();
  await seedDemo(d, { leaveEnglishOpen: true });
  const S: Seeded032 = await seed032(d);
  d.at(NOW);

  // ---- 01 the owner's CBE verification mode control ----
  const owner = await open(PEOPLE.OWNER);
  await shot(owner, '01-mode-switch/M01-manual-in-effect.png', 'Manual verification in effect', 'Owner strip: "CBE: Manual verification" with the two-button control; reviewers see the status only.', { el: '#desk-strip' });
  // Automatic requested while the processor has never polled: Manual stays in effect, with the reason.
  await owner.locator('#desk-strip [data-mode="automatic"]').click();
  await sleep(800);
  await shot(owner, '01-mode-switch/M02-automatic-requested-not-ready.png', 'Automatic requested, not ready', 'The request is recorded; Manual stays in effect and the reason is shown (processor disconnected).', { el: '#desk-strip' });
  processorUp();
  await owner.locator('#desk-strip [data-mode="automatic"]').click();
  await sleep(800);
  await shot(owner, '01-mode-switch/M03-automatic-validation-pending.png', 'Automatic in effect, live validation pending', 'Processor connected with browser retrieval; no official receipt enriched yet, so the status says validation is pending.', { el: '#desk-strip' });
  const rev = await open(PEOPLE.REV1);
  await shot(rev, '01-mode-switch/M04-reviewer-sees-status-only.png', 'Reviewer view', 'A reviewer sees the mode status but no switch (owner only, also enforced by the server).', { el: '#desk-strip' });
  await rev.context().close();

  // ---- 02 automatic fallback: a bank refusal latches Manual until the owner confirms ----
  await cbeFallback(d.env, 'access_refused', { httpStatus: 403 });
  await refresh(owner);
  await shot(owner, '02-fallback/F01-access-refused-fallback.png', 'Fallback after a bank refusal', 'CBE refused automated access (403): Manual fallback in effect, Automatic still requested, no automatic return.', { el: '#desk-strip' });
  const before = dialogs.length;
  await owner.locator('#desk-strip [data-mode="automatic"]').click();
  await sleep(800);
  writeFileSync(join(OUT, '02-fallback/F02-confirmation-dialogs.txt'), dialogs.slice(before).join('\n\n') + '\n');
  await shot(owner, '02-fallback/F02-after-owner-confirmed.png', 'Owner confirmed the refusal was resolved', 'Restoring Automatic after a refusal needs an explicit confirmation (dialog text in F02-confirmation-dialogs.txt).', { el: '#desk-strip' });
  // Back to Manual for the reviewer scenes.
  await owner.locator('#desk-strip [data-mode="manual"]').click();
  await sleep(800);
  await owner.context().close();

  // ---- 03 dedicated workspace ----
  const r1 = await open(PEOPLE.REV1);
  await shot(r1, '03-dedicated-workspace/W01-queue.png', 'Queue', 'The manual queue before a case is opened.', { full: true });
  await r1.locator(`[data-key="rev:${S.scene.themes.claimId}"]`).click();
  await r1.locator('#desk-ws #ws-note').waitFor();
  await sleep(600);
  await shot(r1, '03-dedicated-workspace/W02-case-open-desktop.png', 'Case open: the page is the workspace', 'Queue and tabs hidden; "Back to queue" at the top and bottom.', { full: true });
  await r1.locator('#ws-note').fill('Half-written note');
  await r1.locator('#desk-ws [data-back]').click();
  await sleep(500);
  await shot(r1, '03-dedicated-workspace/W03-back-to-queue.png', 'Back to queue', 'After confirming the discard question (typed input), the queue returns at the same position.', { full: false });
  await r1.context().close();
  const m = await open(PEOPLE.REV1, { viewport: { width: 390, height: 844 } });
  await m.locator(`[data-key="rev:${S.scene.themes.claimId}"]`).click();
  await m.locator('#desk-ws #ws-note').waitFor();
  await shot(m, '03-dedicated-workspace/W04-case-open-mobile-390.png', 'Case open on a 390 px phone (emulated)', 'Dedicated workspace on a narrow viewport (browser emulation, not a real device).', { full: true });
  await m.context().close();
  const night = await open(PEOPLE.REV1, { midnight: true });
  await night.locator(`[data-key="rev:${S.scene.themes.claimId}"]`).click();
  await night.locator('#desk-ws #ws-note').waitFor();
  await shot(night, '03-dedicated-workspace/W05-case-open-midnight.png', 'Midnight theme', 'Dedicated workspace in the Midnight theme.', { full: false });

  // ---- 05 exact SMS ID lookup ----
  await night.locator('#desk-ws button[data-act="take"]').click();
  await sleep(600);
  const ids = d.all<{ id: string; verification_status: string; credit_id: string | null }>(`SELECT id, verification_status, credit_id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid`);
  const used = ids.find((x) => x.credit_id)?.id;
  const expiredId = [...ids].reverse().find((x) => !x.credit_id && x.verification_status === 'pending')!.id; // the newest: on the first SMS page
  d.db.raw.prepare(`UPDATE sms_candidates SET body = NULL WHERE id = ?`).run(expiredId);
  for (const [tag, id] of [['used', used], ['expired-text', expiredId], ['not-found', 'sms_doesnotexist01'], ['invalid', 'bad id!']] as const) {
    if (!id) { notes.push(`No ${tag} SMS in the demo world`); continue; }
    await night.locator('#ws-sms').fill(id);
    await sleep(900);
    await shot(night, `05-exact-sms-lookup/L-${tag}.png`, `Typed SMS ID: ${tag}`, 'Status from the server only (no SMS text requested); Verify explains why it is unavailable.', { el: '#desk-ws .panel.act' });
  }
  await night.context().close();

  // ---- 04 expired SMS text in the Merchant SMS tab ----
  const r2 = await open(PEOPLE.REV2);
  await r2.getByRole('button', { name: 'Merchant SMS', exact: true }).click();
  await sleep(600);
  await r2.locator(`[data-expired="${expiredId}"]`).scrollIntoViewIfNeeded().catch(() => notes.push('expired SMS not on the first SMS page'));
  await shot(r2, '04-expired-sms/E01-text-expired-label.png', 'Text expired', 'A distinct "Text expired" label (tooltip: verify with a fresh merchant statement or escalate) instead of a View button.');
  await r2.context().close();

  // ---- 07 session end ----
  const r3 = await open(PEOPLE.REV3);
  d.db.raw.prepare(`UPDATE dashboard_sessions SET expires_at = ? WHERE telegram_user_id = ?`).run(new Date(NOW + 9 * 60_000).toISOString(), PEOPLE.REV3);
  await refresh(r3);
  await sleep(1_300);
  await r3.locator('[data-expiry]').waitFor({ timeout: 10_000 });
  await shot(r3, '07-session-expiry/S01-warning.png', '15-minute warning', 'The 8-hour session ends soon: finish or release the case; the session is not extended.', { el: '#desk' });
  d.db.raw.prepare(`UPDATE dashboard_sessions SET expires_at = ? WHERE telegram_user_id = ?`).run(new Date(NOW - 1_000).toISOString(), PEOPLE.REV3);
  await sleep(3_500); // the next poll answers 401
  await shot(r3, '07-session-expiry/S02-ended.png', 'Session ended', 'Merchant SMS, receipts and the workspace are removed; nothing is resubmitted; sign in again from the bot.', { el: '#desk' });
  await r3.context().close();

  await browser.close();
  writeFileSync(join(OUT, 'screenshots-033.json'), JSON.stringify({ generatedAt: new Date().toISOString(), world: 'fictional 031+032 demo, mocked services', index, notes }, null, 2));
});

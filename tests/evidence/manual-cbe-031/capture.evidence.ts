// MC-MANUAL-CBE-VISUAL-REVIEW-031: captures the visual evidence package from the REAL dashboard page and the REAL bot handlers, on the
// fictional in-memory demo dataset (seed.ts). Mock Telegram and mocked Mistral; no network. Run: npm run evidence:031
import { describe, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, copyFileSync, renameSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { app } from '../../../apps/worker/src/index.ts';
import { clock } from '../../../apps/worker/src/core.ts';
import { pairDevice } from '../../helpers/device.ts';
import { mockTelegram } from '../../helpers/env.ts';
import { cust, Demo, finishCustomerFollowUps, NOW, PEOPLE, refFor, seedDemo, type Entry, type Lang, type Seeded } from './seed.ts';

const OUT = resolve('docs/evidence/mc-manual-cbe-visual-review-031');
const DIR = { en: '01-customer-english', am: '02-customer-amharic', desk: '03-dashboard-desktop', mob: '04-dashboard-mobile', rec: '05-live-interaction-recordings', tr: '06-scenario-transcripts', doc: '07-review-documents' };
const ORIGIN = 'https://dash.demo031.test';
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every screenshot taken, in order, for the index and the PDF. */
const shots: { file: string; id: string; title: string; action: string; expected: string }[] = [];
const defects: string[] = [];
let browser: Browser;
let d: Demo;

async function open(who: string, viewport = DESKTOP, video?: string): Promise<Page> {
  const ctx: BrowserContext = await browser.newContext({ viewport, ...(video ? { recordVideo: { dir: video, size: viewport } } : {}) });
  const [name, value] = (await d.session(who)).split('=') as [string, string];
  await ctx.addCookies([{ name, value, url: ORIGIN }]);
  const page = await ctx.newPage();
  page.on('dialog', (x) => void (x.type() === 'prompt' ? x.accept('Demo: amount differs from the statement, owner to check') : x.accept()));
  page.on('pageerror', (e) => defects.push(`Page script error (${who}): ${e.message}`));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const r = await app.request(url.pathname + url.search, { method: req.method(), headers: await req.allHeaders(), body: req.postData() ?? undefined }, d.env);
    return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
  });
  await page.goto(`${ORIGIN}/dashboard#desk`);
  await page.locator('#desk-body table, #desk-body .empty, #cust-list').first().waitFor({ timeout: 10_000 }).catch(() => {});
  await sleep(400);
  return page;
}
async function shot(page: Page, id: string, title: string, action: string, expected: string, o: { full?: boolean; mobile?: boolean; el?: string; banner?: boolean } = {}) {
  const file = `${o.mobile ? DIR.mob : DIR.desk}/${id}${o.mobile ? '-mobile' : ''}${o.full ? '-fullpage' : ''}.png`;
  await sleep(250);
  // Capture-only CSS: the sticky page header would otherwise be painted over the middle of a long element capture.
  if (o.el) await page.locator(o.el).first().screenshot({ path: join(OUT, file), style: '.top{position:static!important}' });
  else await page.screenshot({ path: join(OUT, file), fullPage: !!o.full });
  shots.push({ file, id, title, action, expected });
  if (o.banner) {
    // The result message is written at the top of the Support page; the first shot is what the reviewer sees where they clicked.
    const top = file.replace('.png', '-message-at-top.png');
    await page.evaluate('window.scrollTo(0, 0)');
    await sleep(250);
    await page.screenshot({ path: join(OUT, top) });
    shots.push({ file: top, id: `${id}-message`, title: `${title}: result message (page scrolled to the top)`, action: 'Scroll to the top of the page.', expected: 'The result message for the action just taken.' });
  }
}
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click().then(() => sleep(300));
const ws = (page: Page, sel: string) => page.locator(`#desk-ws ${sel}`);
async function review(page: Page, claimId: string) {
  if (await page.locator('#desk-ws [data-back]').count()) await page.locator('#desk-ws [data-back]').first().click(); // 033G: an open case hides the queue
  await tab(page, 'CBE manual queue');
  await page.locator(`[data-key="rev:${claimId}"]`).click();
  await ws(page, '#ws-live').waitFor();
  await sleep(300);
}
async function takeCase(page: Page) {
  await ws(page, 'button[data-act="take"]').click();
  await sleep(600);
}
const banner = (page: Page) => page.locator('#desk-msg').innerText();

// ---- transcripts -------------------------------------------------------------------------------------------------------
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Telegram HTML, rendered safely: everything escaped, then only Telegram's own simple tags restored. */
const tgHtml = (s: string) =>
  esc(s)
    .replace(/&lt;(\/?)(b|i|u|s|code|pre|tg-spoiler)&gt;/g, '<$1$2>')
    .replace(/&lt;a href=&quot;([^&]*)&quot;&gt;/g, '<a href="$1">')
    .replace(/&lt;\/a&gt;/g, '</a>')
    .replace(/\n/g, '<br>');
const LABEL = 'LOCAL TRANSCRIPT PREVIEW — produced by the real bot handlers with mock Telegram. This is NOT a Telegram screenshot. Fictional customer and payment.';
function transcriptHtml(title: string, entries: Entry[]) {
  const t0 = entries[0]?.at ?? NOW;
  const rows = entries.map((e) => {
    const time = new Date(e.at + 3 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ');
    if (e.from === 'note') return `<div class="note">${esc(e.text)} <span class="t">${time} EAT</span></div>`;
    const btns = e.buttons?.length ? `<div class="kb">${e.buttons.map((r) => `<div class="kr">${r.map((b) => `<span>${esc(b)}</span>`).join('')}</div>`).join('')}</div>` : '';
    return `<div class="m ${e.from}${e.kind === 'tap' ? ' tap' : ''}"><div class="b">${e.from === 'bot' ? tgHtml(e.text) : esc(e.text)}${e.kind === 'edited' ? ' <i class="ed">(edited)</i>' : ''}<span class="t">${time}</span></div>${btns}</div>`;
  });
  void t0;
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>
body{margin:0;background:#e9eef3;font:14px/1.4 "Segoe UI","Nyala","Abyssinica SIL",system-ui,sans-serif;color:#111}
.lab{background:#7a1f1f;color:#fff;padding:8px 12px;font-size:12px;font-weight:600}.h{background:#2b5278;color:#fff;padding:10px 12px;font-weight:600}
.c{padding:10px 10px 18px;max-width:460px}.m{margin:6px 0;display:flex;flex-direction:column}.m.customer{align-items:flex-end}
.b{max-width:85%;padding:7px 10px;border-radius:12px;background:#fff;box-shadow:0 1px 1px #0002;word-wrap:break-word}.customer .b{background:#d9f5c5}.tap .b{background:#cfe3f7;font-style:italic}
.t{display:block;font-size:10px;color:#777;text-align:right;margin-top:2px}.kb{max-width:85%;margin-top:3px}.kr{display:flex;gap:3px;margin-top:3px}
.kr span{flex:1;background:#5a83ad;color:#fff;text-align:center;border-radius:6px;padding:6px;font-size:12px}.note{margin:8px 0;padding:6px 8px;border:1px dashed #888;border-radius:6px;font-size:12px;color:#333;background:#fffbe6}
.ed{color:#777;font-size:11px}a{color:#1a5fa8}</style><div class="lab">${LABEL}</div><div class="h">${esc(title)}</div><div class="c">${rows.join('')}</div>`;
}

// ---- scenarios ---------------------------------------------------------------------------------------------------------
const CUSTOMER: { id: string; s: number; title: string; expected: string }[] = [
  { id: 'C01', s: 1, title: 'CBE payment selection and instructions', expected: 'Payment information shows the merchant CBE account; choosing CBE explains how to submit a screenshot or the FT reference.' },
  { id: 'C02', s: 2, title: 'Screenshot submission, read by the receipt processor (mocked Mistral), awaiting manual verification', expected: 'Bot acknowledges the screenshot, reads the reference and says a person will verify the payment.' },
  { id: 'C03', s: 3, title: 'Typed reference submission, awaiting manual verification, payment status inquiry', expected: 'Bot accepts the FT reference, says it waits for manual verification; the status button reports “being checked”.' },
  { id: 'C05', s: 5, title: 'Extended waiting period (over 24 hours) and status inquiry', expected: 'The case keeps waiting with no time-out rejection; status still says it is being checked.' },
  { id: 'C06', s: 6, title: 'Successful verification, invitation delivery and group admission', expected: 'After a reviewer verifies, the customer gets the confirmation and a private invitation link; the join request is approved.' },
  { id: 'C08', s: 8, title: 'Rejected: insufficient payment', expected: 'Customer is told the amount received is lower than the fee.' },
  { id: 'C09', s: 9, title: 'Rejected: transaction already used', expected: 'Customer is told the transaction was already used.' },
  { id: 'C10', s: 10, title: 'Rejected: payment not found; resubmission within 24 hours', expected: 'Customer is told the payment was not found; a retry inside 24 h is answered without reopening.' },
  { id: 'C11', s: 11, title: 'Rejected: wrong receiving account', expected: 'Customer is told the payment went to another account.' },
  { id: 'C12', s: 12, title: 'Rejected: failed, reversed or invalid transaction', expected: 'Customer is told the transaction failed or was reversed.' },
  { id: 'C13', s: 13, title: 'Request for clearer receipt or reference, corrected evidence, status', expected: 'Customer is asked for a clearer receipt; the corrected reference reopens the case at once.' },
  { id: 'C15', s: 15, title: 'Eligible rejected-case reopening (“not found”, resubmitted after 24 h)', expected: 'After 24 h the same reference reopens the case, keeping its original queue time.' },
];
const lastBot = (u: string) => [...(d.log.get(u) ?? [])].reverse().find((e) => e.from === 'bot')?.text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').slice(0, 160) ?? '(no message)';

async function renderTranscripts() {
  const page = await browser.newPage({ viewport: { width: 480, height: 800 }, deviceScaleFactor: 1.5 });
  for (const lang of ['en', 'am'] as Lang[]) {
    for (const c of CUSTOMER) {
      const u = cust(c.s, lang);
      const entries = d.log.get(u);
      if (!entries?.length) continue;
      const name = `T-${c.id}-${lang}`;
      const html = transcriptHtml(`${c.id} · ${c.title} · ${lang === 'en' ? 'English' : 'Amharic'} · customer ${u}`, entries);
      writeFileSync(join(OUT, DIR.tr, `${name}.html`), html);
      await page.setContent(html);
      await page.screenshot({ path: join(OUT, DIR[lang], `${name}.png`), fullPage: true });
    }
  }
  await page.close();
}

// ---- the run -----------------------------------------------------------------------------------------------------------
describe('031 visual evidence', { timeout: 1_800_000 }, () => {
  it('captures the Manual CBE visual review package', async () => {
    for (const x of Object.values(DIR)) rmSync(join(OUT, x), { recursive: true, force: true }); // README.md at the top stays
    for (const x of Object.values(DIR)) mkdirSync(join(OUT, x), { recursive: true });
    browser = await chromium.launch();

    // A fictional receipt image for the screenshot journey (clearly marked; not a real bank receipt).
    {
      const p = await browser.newPage({ viewport: { width: 450, height: 700 }, deviceScaleFactor: 2 });
      await p.setContent(`<body style="margin:0;font:15px system-ui;background:#fff"><div style="background:#5b2c83;color:#fff;padding:14px;font-weight:700">FICTIONAL DEMO RECEIPT — NOT A BANK DOCUMENT</div>
        <div style="padding:16px;line-height:1.9"><b>Transfer successful</b><br>Amount: 3,000.00 ETB<br>To: M_S DEMO ACCOUNT …2065<br>Reference: ${refFor(2, 'en')} / ${refFor(2, 'am')}<br>Date: 13 Dec 2026<br><br><i style="color:#a00">Synthetic evidence for MC-031 screenshots</i></div></body>`);
      d = new Demo();
      d.receiptPng = new Uint8Array(await p.screenshot({ type: 'png' })) as Uint8Array<ArrayBuffer>;
      await p.close();
    }

    // ---- 1. Manual CBE OFF and ON, empty queue (a separate empty world) ----
    const png = d.receiptPng;
    d.boot();
    d.receiptPng = png;
    d.at(NOW);
    d.phone = await pairDevice(d.env);
    for (const vp of [DESKTOP, MOBILE]) {
      const m = vp === MOBILE;
      const p = await open(PEOPLE.OWNER, vp);
      await shot(p, 'D01-manual-off-empty', 'Manual CBE OFF, empty queue (owner)', 'Owner opens Support.', 'Strip shows “Manual CBE verification: OFF” and the automatic-CBE readiness pill; empty queue message.', { mobile: m });
      await p.getByRole('button', { name: 'Switch manual CBE ON' }).click();
      await sleep(800);
      await shot(p, 'D02-manual-on-empty', 'Manual CBE ON, empty queue (owner)', 'Owner presses “Switch manual CBE ON” and confirms.', 'Strip shows ON; “No CBE payment is waiting for review.”', { mobile: m });
      await p.context().close();
      if (!m) {
        await d.dash(PEOPLE.OWNER, 'POST', '/cbe/mode', { manual: false });
      }
    }

    // ---- 2. The populated demo world ----
    d.boot();
    d.receiptPng = png;
    const S: Seeded = await seedDemo(d, { leaveEnglishOpen: true });
    d.at(NOW);
    const U = S.openForUi;

    for (const vp of [DESKTOP, MOBILE]) {
      const m = vp === MOBILE;
      const p = await open(PEOPLE.OWNER, vp);
      await shot(p, 'D03-queue-populated', 'Populated CBE manual queue with normal, high and critical cases (owner)', 'Owner opens Support › CBE manual queue.', 'Oldest first; priority pills; reopened and “same reference” notes; reviewer column; device pills incl. the phone with no recent contact.', { mobile: m });
      await shot(p, 'D03-queue-populated', 'Populated queue, whole page', 'Scroll through the queue.', 'Every waiting case listed.', { mobile: m, full: true });
      await shot(p, 'D04-status-strip-devices', 'Status strip: manual ON, waiting counts, processor, both merchant phones', 'Read the strip.', 'Second phone shows “no recent contact” in warning colour.', { mobile: m, el: '#desk-strip' });
      await tab(p, 'Merchant SMS');
      await shot(p, 'D05-merchant-sms-list', 'Merchant SMS list (80 fictional CBE SMS)', 'Open the Merchant SMS tab.', 'Available, reserved, used (consumed), disputed and expired-text SMS with amount, account and reference columns.', { mobile: m });
      await shot(p, 'D05-merchant-sms-list', 'Merchant SMS list, whole page', 'Scroll the list.', 'All states visible.', { mobile: m, full: true });
      const avail = S.smsIds.available[0]!;
      await p.locator(`[data-key="sms:${avail}"]`).click();
      await p.locator(`[data-sms-text="${avail}"]`).waitFor();
      await p.locator(`[data-sms-text="${avail}"]`).scrollIntoViewIfNeeded();
      await shot(p, 'D06-sms-expanded', 'Expanded merchant SMS with official receipt link', 'Press “View” on an available SMS.', 'Full SMS text, “Open official receipt” (new tab) and “Hide”.', { mobile: m });
      const exp = S.smsIds.expired[0]!;
      await p.locator(`[data-key="sms:${exp}"]`).scrollIntoViewIfNeeded();
      await p.locator(`[data-key="sms:${exp}"]`).click();
      await sleep(600);
      await p.locator(`[data-key="sms:${exp}"], [data-sms-text="${exp}"]`).first().scrollIntoViewIfNeeded().catch(() => {});
      await shot(p, 'D07-sms-expired-text', 'Expired SMS: raw text removed after 30 days', 'Press “View” on an SMS older than 30 days.', '“Text expired under the retention policy …”; captured facts remain; no raw text.', { mobile: m });
      await tab(p, 'All customers');
      await p.locator('#cust-list table, #cust-list .empty').first().waitFor({ timeout: 5000 }).catch(() => {});
      await shot(p, 'D08-all-customers', 'All customers directory', 'Open the All customers tab.', 'All 60+ fictional enrollments with funnel, language, payment and access state.', { mobile: m });
      await shot(p, 'D08-all-customers', 'All customers, whole page', 'Scroll.', 'Directory complete.', { mobile: m, full: true });
      await p.context().close();
    }

    // Reviewer workspace, desktop + mobile: the screenshot case (receipt image and extracted reference).
    const c2 = d.claimOf(cust(2, 'am')).status === 'pending' ? d.claimOf(cust(2, 'am')) : d.claimOf(cust(2, 'en'));
    for (const vp of [DESKTOP, MOBILE]) {
      const m = vp === MOBILE;
      const p = await open(PEOPLE.REV1, vp);
      await shot(p, 'D09-reviewer-view', 'Reviewer view of Support (no ON/OFF switch, no “Free case”)', 'A reviewer opens Support.', 'Same queue; no manual-mode switch (owner only).', { mobile: m });
      await review(p, c2.id);
      const img = ws(p, 'button').filter({ hasText: 'Show receipt image' });
      if (await img.count()) {
        await img.click();
        await ws(p, 'img.receipt-img').waitFor({ timeout: 5000 }).catch(() => defects.push('Receipt image did not load in the workspace.'));
      } else defects.push('No “Show receipt image” button on the screenshot case.');
      await p.locator('#desk-ws').scrollIntoViewIfNeeded();
      await shot(p, 'D10-receipt-and-extracted-reference', 'Customer receipt image and extracted reference', 'Review the screenshot case; press “Show receipt image”.', '“Receipt read” shows the reference read from the screenshot, labelled not bank-verified; the image is shown.', { mobile: m });
      await shot(p, 'D10-receipt-and-extracted-reference', 'Workspace, whole page', 'Scroll.', 'Evidence panels.', { mobile: m, full: true });
      await p.context().close();
    }

    // ---- 3. Reviewer decisions in the browser (desktop), English cases ----
    const p = await open(PEOPLE.REV1);
    // C6: complete workspace, wrong amount refused, then success.
    await review(p, U.C6!.claimId);
    await takeCase(p);
    const sugg = ws(p, `[data-sms="${U.C6!.smsId}"] button[data-reserve]`);
    if (await sugg.count()) await sugg.click();
    else {
      const listed = await ws(p, '[data-sms]').count();
      defects.push(`Workspace “likely SMS” list showed ${listed} suggestions but not the customer’s own matching SMS: the list is the 20 OLDEST same-amount SMS since one hour before enrollment (dashboard/cbe.ts, ORDER BY occurred_at LIMIT 20). With many same-amount SMS waiting, the newest matching SMS is not offered; the reviewer must type its ID from the Merchant SMS tab, and there is no reserve button there.`);
      await d.dash(PEOPLE.REV1, 'POST', `/cbe/sms/${U.C6!.smsId}/reserve`, { claimId: U.C6!.claimId, action: 'reserve' }); // what the Reserve button would send
      await ws(p, '#ws-sms').fill(U.C6!.smsId!);
      await ws(p, '#ws-sms').dispatchEvent('input');
    }
    await sleep(600);
    await ws(p, '#ws-ref').fill(U.C6!.ref);
    await ws(p, '#ws-amt').fill('2,000.00');
    await ws(p, '#ws-acc').selectOption('2065');
    await ws(p, '#ws-st').fill('Completed');
    await ws(p, '#ws-at').fill(new Date(NOW - 30_000 + 3 * 3_600_000).toISOString().slice(0, 16));
    await ws(p, '#ws-ok').check();
    await p.locator('#desk-ws').scrollIntoViewIfNeeded();
    await shot(p, 'D11-ownership-and-reservation', 'Case taken and SMS reserved by this reviewer', 'Take the case; “Reserve for this case” on the matching SMS.', '“You hold this case”; SMS field filled; reserved button.', { el: '#desk-ws' });
    await ws(p, 'button[data-act="verify"]').click();
    await sleep(800);
    const wrongAmt = await banner(p);
    await shot(p, 'D12-incorrect-amount-refused', 'Incorrect amount refused by the server', 'Enter 2,000.00 for a 3,000+ fee and press Verify.', 'Error: insufficient amount; nothing allocated.', { banner: true });
    await ws(p, '#ws-amt').fill(d.priceOf(U.C6!.u));
    await shot(p, 'D13-workspace-before-approval', 'Complete verification workspace before approval', 'Correct the amount to the exact fee.', 'All fields filled from independent merchant evidence; confirmation ticked.', { el: '#desk-ws' });
    await ws(p, 'button[data-act="verify"]').click();
    await sleep(1000);
    const okMsg = await banner(p);
    await shot(p, 'D14-successful-approval', 'Successful approval', 'Press Verify payment and confirm.', '“Verified. The invitation is queued.”; the case leaves the queue.', { banner: true });
    await d.flush();
    await d.join(U.C6!.u);

    // Duplicate transaction: the rival typed a reference already verified for another customer.
    await review(p, S.rivalOf.claimId);
    await takeCase(p);
    await ws(p, '#ws-sms').fill(S.rivalOf.usedSms);
    await ws(p, '#ws-sms').dispatchEvent('input');
    await sleep(500);
    await p.locator('#desk-ws').scrollIntoViewIfNeeded();
    const dupDisabled = await ws(p, 'button[data-act="verify"]').isDisabled();
    await shot(p, 'D15-duplicate-transaction-prevented', 'Duplicate transaction prevention: used SMS cannot be verified again', 'Open the case whose reference was already verified for another customer; enter the used SMS.', '“Other claims, same reference” lists the approved claim; Verify is disabled for a used SMS.', { el: '#desk-ws' });
    await ws(p, 'button[data-act="release"]').click();
    await sleep(600);

    // Every rejection reason + request for clearer evidence.
    const DEC: [string, string, string][] = [
      ['C8', 'Reject: insufficient amount', 'D16-reject-insufficient-amount'],
      ['C9', 'Reject: transaction already used', 'D17-reject-already-used'],
      ['C10', 'Reject: payment not found', 'D18-reject-not-found'],
      ['C11', 'Reject: wrong receiving account', 'D19-reject-wrong-account'],
      ['C12', 'Reject: failed, reversed or invalid', 'D20-reject-failed-reversed'],
      ['C13', 'Request clearer receipt or reference', 'D21-request-clearer-evidence'],
    ];
    const decided: Record<string, string> = {};
    for (const [k, label, id] of DEC) {
      await review(p, U[k]!.claimId);
      await takeCase(p);
      await ws(p, '#ws-note').fill(`Demo decision: ${label.toLowerCase()}`);
      if (k === 'C8') await shot(p, 'D16a-decision-buttons', 'Decision buttons in the workspace', 'Open a case.', 'Request clearer evidence, five reject reasons and Escalate.', { el: '#desk-ws' });
      await ws(p, 'button[data-act="decide"]').filter({ hasText: label }).click();
      await sleep(900);
      decided[k] = await banner(p);
      await shot(p, id, label, `Take the case and press “${label}” (confirm).`, `“${label}: recorded; the customer was told.”`, { banner: true });
      await d.flush();
    }

    // Escalation and release.
    await review(p, S.escalate);
    await takeCase(p);
    await ws(p, 'button[data-act="decide"]').filter({ hasText: 'Escalate' }).click();
    await sleep(900);
    const escMsg = await banner(p);
    await shot(p, 'D22-escalated', 'Escalation to the owner', 'Press Escalate and give a reason.', '“Escalated to the owner.”; the case shows Escalated.', { banner: true });
    await review(p, S.release);
    await takeCase(p);
    await ws(p, 'button[data-act="release"]').click();
    await sleep(800);
    const relMsg = await banner(p);
    await shot(p, 'D23-released', 'Case released', 'Take a case, then Release.', '“Released.”; the reviewer column is cleared.', { banner: true });
    // Another reviewer holds the case.
    await review(p, S.holdByRev2);
    const heldText = await ws(p, '#ws-live').innerText();
    await shot(p, 'D24-held-by-another-reviewer', 'Another reviewer holds this case', 'Open a case REV2 has taken.', '“Another reviewer holds this case”; Verify disabled.', { el: '#desk-ws' });
    // Consumed SMS in the workspace.
    await ws(p, '#ws-sms').fill(S.smsIds.consumed[1]!);
    await ws(p, '#ws-sms').dispatchEvent('input');
    await sleep(400);
    await shot(p, 'D25-consumed-sms-blocked', 'Consumed SMS cannot be used', 'Enter an SMS already used for another payment.', 'Live status says the SMS is used; Verify disabled.', { el: '#desk-ws' });
    await p.context().close();

    // Owner sees the escalated case and can free a held case.
    {
      const o = await open(PEOPLE.OWNER);
      await review(o, S.holdByRev2);
      await shot(o, 'D26-owner-free-case', 'Owner view of a held case: “Free case (owner)”', 'Owner opens the case REV2 holds.', 'Owner has “Free case (owner)” and the manual-mode switch; reviewers do not.', { el: '#desk-ws' });
      await o.context().close();
    }
    // Permission differences: support and viewer.
    for (const [who, id, title] of [[PEOPLE.SUPPORT, 'D27-support-role', 'Support role'], [PEOPLE.VIEWER, 'D28-viewer-role', 'Viewer role']] as const) {
      for (const vp of [DESKTOP, MOBILE]) {
        const q = await open(who, vp);
        await shot(q, id, `${title}: what this account can see`, `Sign in as the ${title.toLowerCase()}.`, 'Only what the role allows; no CBE review actions.', { mobile: vp === MOBILE });
        await q.context().close();
      }
    }
    // Mobile workspace and decision row (reviewer).
    {
      const q = await open(PEOPLE.REV2, MOBILE);
      await review(q, S.holdByRev2);
      await shot(q, 'D29-workspace-mobile', 'Verification workspace on a phone (REV2, own case)', 'REV2 opens their own case on a 390 px screen.', 'Workspace stacks vertically; every control reachable.', { mobile: true, full: true });
      await q.context().close();
    }

    // ---- 4. Customer follow-ups after the English UI decisions, then transcripts ----
    await finishCustomerFollowUps(d, ['en']);
    await d.flush();
    await renderTranscripts();

    // ---- 5. Live refresh recording (real timers, 3-second polling) ----
    {
      const vdir = join(OUT, DIR.rec, 'tmp');
      const q = await open(PEOPLE.REV1, DESKTOP, vdir);
      await tab(q, 'Merchant SMS');
      const sid = S.smsIds.available[3]!;
      await q.locator(`[data-key="sms:${sid}"]`).scrollIntoViewIfNeeded();
      await q.locator(`[data-key="sms:${sid}"]`).click();
      await q.mouse.wheel(0, 300);
      await sleep(7000);
      await d.sms('v2-DEMO031LIVE01', '3,000.00'); // a new SMS arrives while one is open
      await sleep(7000);
      const stillOpen = await q.locator(`[data-sms-text="${sid}"]`).isVisible();
      const target = S.release;
      await review(q, target);
      await ws(q, '#ws-ref').fill('FT31LIVEDEMO');
      await ws(q, '#ws-note').fill('typing while the page refreshes');
      await sleep(7000);
      await d.take(PEOPLE.REV3, target); // another reviewer takes the case
      await sleep(7000);
      const live = await ws(q, '#ws-live').innerText();
      const kept = (await ws(q, '#ws-ref').inputValue()) === 'FT31LIVEDEMO' && (await ws(q, '#ws-note').inputValue()) === 'typing while the page refreshes';
      await d.dash(PEOPLE.REV3, 'POST', `/cbe/claims/${target}/lease`, { action: 'release' });
      await sleep(7000);
      const verifyBack = !(await ws(q, 'button[data-act="verify"]').isDisabled());
      await q.context().close();
      const vid = readdirSync(vdir).find((f) => f.endsWith('.webm'));
      if (vid) renameSync(join(vdir, vid), join(OUT, DIR.rec, 'R01-live-refresh-review.webm'));
      rmSync(vdir, { recursive: true, force: true });
      writeFileSync(join(OUT, DIR.rec, 'R01-observations.json'), JSON.stringify({ expandedSmsStillOpenAfterNewSmsAndRefreshes: stillOpen, liveStatusAfterAnotherReviewerTook: live, typedInputsKept: kept, verifyEnabledAgainAfterRelease: verifyBack }, null, 2));
      if (!stillOpen) defects.push('Recording: the expanded SMS closed during refresh.');
      if (!kept) defects.push('Recording: typed workspace inputs were lost during refresh.');
      if (!/Another reviewer/i.test(live)) defects.push(`Recording: live status did not report another reviewer (got “${live}”).`);
    }

    // ---- 6. Scenario facts for the coverage matrix ----
    const claim = (u: string) => d.claimOf(u);
    const alloc = (u: string) => d.n(`allocations a JOIN enrollments e ON e.id = a.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = ?`, u);
    const facts = {
      baseline: 'fix/mc-support-dashboard-scroll-030b @ a54db59',
      generatedFor: new Date(NOW).toISOString(),
      dataset: {
        enrollments: d.n('enrollments'), cbeSms: d.n(`sms_candidates WHERE provider = 'cbe'`), allocations: d.n('allocations'),
        smsBySelection: d.all(`SELECT verification_status AS status, count(*) n FROM sms_candidates WHERE provider = 'cbe' GROUP BY verification_status`),
        claimsByStatus: d.all(`SELECT status, count(*) n FROM payment_claims GROUP BY status`),
        expiredTextSms: S.smsIds.expired.length, disputedSms: S.smsIds.disputed.length, reservedSms: S.smsIds.reserved.length,
        joinApprovals: mockTelegram.calls.filter((c) => c.method === 'approveChatJoinRequest').length,
      },
      ui: { wrongAmt, okMsg, decided, escMsg, relMsg, heldText, dupDisabled },
      customers: Object.fromEntries((['en', 'am'] as Lang[]).flatMap((lang) => CUSTOMER.map((c) => {
        const u = cust(c.s, lang);
        return [`${c.id}-${lang}`, { claim: claim(u)?.status ?? null, allocations: alloc(u), lastBotMessage: lastBot(u) }];
      }))),
      seedFailures: d.failures,
      defects,
    };
    writeFileSync(join(OUT, DIR.doc, 'scenario-facts.json'), JSON.stringify(facts, null, 2));
    writeFileSync(join(OUT, DIR.doc, 'screenshot-index.json'), JSON.stringify(shots, null, 2));
    // The dataset itself: a SQLite copy of the fictional demo database (open with any SQLite browser).
    mkdirSync(join(OUT, DIR.doc, 'demo-dataset'), { recursive: true });
    d.db.raw.exec(`VACUUM INTO '${join(OUT, DIR.doc, 'demo-dataset', 'demo-031.sqlite').replace(/\\/g, '/').replace(/'/g, "''")}'`);
    copyFileSync(resolve('tests/evidence/manual-cbe-031/seed.ts'), join(OUT, DIR.doc, 'demo-dataset', 'seed.ts.txt'));

    // ---- 7. PDF walkthrough ----
    const tr = (lang: Lang) => CUSTOMER.filter((c) => d.log.get(cust(c.s, lang))?.length).map((c) => ({ file: `${DIR[lang]}/T-${c.id}-${lang}.png`, id: `T-${c.id}-${lang}`, title: `${c.title} (${lang === 'en' ? 'English' : 'Amharic'})`, action: 'Customer journey through the real bot handlers (mock Telegram).', expected: c.expected }));
    const all = [...shots.filter((s) => !s.file.includes('mobile')), ...tr('en'), ...tr('am')];
    const html = `<!doctype html><meta charset="utf-8"><style>body{font:12px system-ui;margin:24px}h1{font-size:20px}section{page-break-inside:avoid;margin:0 0 18px}h2{font-size:14px;margin:0 0 4px}
      img{max-width:100%;max-height:820px;border:1px solid #ccc}.k{color:#555}.lab{background:#7a1f1f;color:#fff;padding:6px 10px}</style>
      <h1>MS Trading · Manual CBE verification · Visual review 031</h1><p>Baseline <b>${facts.baseline}</b>. Local, fictional, in-memory demo world (mock Telegram, mocked Mistral). Dashboard images are the real page in headless Chromium. Customer images are <b>local transcript previews</b>, not Telegram screenshots.</p>
      <p class="k">Dataset: ${facts.dataset.enrollments} enrollments · ${facts.dataset.cbeSms} CBE merchant SMS · ${facts.dataset.allocations} allocations. Mobile screenshots (390 × 844) are in 04-dashboard-mobile and are not repeated here.</p>
      ${all.map((s, i) => `<section><h2>${i + 1}. ${esc(s.id)} — ${esc(s.title)}</h2><p><b>Action:</b> ${esc(s.action)}<br><b>Expected:</b> ${esc(s.expected)}<br><span class="k">${esc(s.file)}</span></p><img src="../${s.file}"></section>`).join('')}`;
    const htmlFile = join(OUT, DIR.doc, 'walkthrough.html');
    writeFileSync(htmlFile, html);
    const pp = await browser.newPage();
    await pp.goto(pathToFileURL(htmlFile).href);
    await pp.pdf({ path: join(OUT, DIR.doc, 'MS-Trading-Manual-CBE-Visual-Review-031-walkthrough.pdf'), format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } });
    await browser.close();
    clock.now = () => Date.now();
  });
});

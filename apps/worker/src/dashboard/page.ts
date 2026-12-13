// Dashboard shell + script. No framework, no external requests; all text is set with textContent.
// Charts: single-series bars in one accessible hue (#1f6f54, ~6:1 on white), hover via <title>, and a table
// view under every chart. The logo is the supplied (watermarked) asset: private local development only.

export const DASHBOARD_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>M_S Trading · Masterclass analytics</title><link rel="icon" href="/favicon.png">
<style>
:root{--ink:#0f172a;--muted:#475569;--line:#e2e8f0;--bg:#f8fafc;--card:#fff;--brand:#0f3d2e;--bar:#1f6f54}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--ink);background:var(--bg)}
header{display:flex;align-items:center;gap:.75rem;padding:.75rem 1rem;background:var(--card);border-bottom:1px solid var(--line);flex-wrap:wrap}
header img{height:36px;width:auto}header h1{font-size:1.05rem;margin:0;flex:1}header form{margin:0}
button,select,input{font:inherit;color:inherit}button{background:var(--brand);color:#fff;border:0;border-radius:.4rem;padding:.4rem .8rem;cursor:pointer}
.secondary{background:#fff;color:var(--brand);border:1px solid var(--brand)}
nav{display:flex;gap:.25rem;overflow-x:auto;padding:.5rem 1rem;background:var(--card);border-bottom:1px solid var(--line)}
nav a{padding:.4rem .7rem;border-radius:.4rem;color:var(--muted);text-decoration:none;white-space:nowrap}nav a[aria-current=page]{background:var(--brand);color:#fff}
.filters{display:flex;flex-wrap:wrap;gap:.5rem;align-items:end;padding:.75rem 1rem}
.filters label{display:flex;flex-direction:column;font-size:.8rem;color:var(--muted);gap:.15rem}
.filters select,.filters input{padding:.35rem .4rem;border:1px solid #cbd5e1;border-radius:.35rem;background:#fff;min-height:2.2rem}
main{padding:0 1rem 2rem;max-width:1200px}section[hidden]{display:none}
h2{font-size:1.1rem;margin:1rem 0 .5rem}h3{font-size:.95rem;margin:1.25rem 0 .4rem}
.note{color:var(--muted);font-size:.85rem;margin:.25rem 0 .75rem}
.banner{background:#fef3c7;border:1px solid #f59e0b;border-radius:.4rem;padding:.5rem .75rem;margin:.75rem 0;font-size:.9rem}
.error{background:#fee2e2;border-color:#ef4444}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:.6rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.65rem .75rem}
.card .v{font-size:1.45rem;font-weight:650;font-variant-numeric:tabular-nums}.card .k{font-size:.8rem;color:var(--muted)}
.table-wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:.5rem}
table{border-collapse:collapse;width:100%;font-size:.88rem}th,td{padding:.45rem .6rem;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}thead th{background:#f1f5f9;font-weight:600}
.chart{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.5rem;margin:.5rem 0}
.chart svg{width:100%;max-width:640px;height:auto;display:block}.chart text{font-size:12px;fill:#334155}
details{margin:.25rem 0 1rem}summary{cursor:pointer;color:var(--brand);font-size:.85rem}
.pill{display:inline-block;padding:.05rem .45rem;border-radius:1rem;font-size:.78rem;border:1px solid #cbd5e1}
.ok{border-color:#16a34a;color:#166534}.warn{border-color:#d97706;color:#92400e}.bad{border-color:#dc2626;color:#991b1b}
#loading{color:var(--muted);padding:.5rem 0}
</style></head>
<body>
<header><img src="/brand/logo.png" alt="M_S Trading"><h1>Masterclass analytics <span class="note">(read-only)</span></h1>
<form method="post" action="/dashboard/logout"><button class="secondary" type="submit">Sign out</button></form></header>
<nav aria-label="Dashboard pages">
<a href="#overview">Overview</a><a href="#marketing">Marketing</a><a href="#funnel">Funnel</a><a href="#financial">Financial</a><a href="#operations">Operations</a><a href="#reports">Influencer reports</a>
</nav>
<div class="filters" role="group" aria-label="Filters">
<label>Period<select id="range"><option value="today">Today</option><option value="yesterday">Yesterday</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="campaign" selected>Entire campaign</option><option value="custom">Custom</option></select></label>
<label id="fromL" hidden>From<input type="date" id="from"></label><label id="toL" hidden>To<input type="date" id="to"></label>
<label>Marketing source<select id="source"><option value="">All sources</option></select></label>
<label>Payment provider<select id="provider"><option value="">All providers</option><option value="cbe">CBE</option><option value="telebirr">Telebirr</option></select></label>
<button id="apply" type="button">Apply</button><a id="csv" class="secondary" style="padding:.4rem .8rem;border-radius:.4rem;text-decoration:none" href="#">Export CSV</a>
</div>
<main>
<div id="loading" role="status" aria-live="polite">Loading…</div><div id="msg"></div>
<section id="overview"></section><section id="marketing"></section><section id="funnel"></section>
<section id="financial"></section><section id="operations"></section><section id="reports"></section>
</main>
<script src="/dashboard/app.js"></script>
</body></html>`;

export const DASHBOARD_JS = String.raw`(() => {
'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else n.setAttribute(k, v); } for (const k of kids) n.append(k instanceof Node ? k : document.createTextNode(String(k))); return n; };
const etb = (m) => { const s = m < 0 ? '-' : ''; m = Math.abs(m); return s + Math.trunc(m / 100).toLocaleString('en-US') + '.' + String(m % 100).padStart(2, '0') + ' ETB'; };
const pct = (v) => v === null || v === undefined ? 'n/a' : v + '%';
const when = (iso) => iso ? new Date(Date.parse(iso) + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' EAT' : 'never';
const PAGES = ['overview', 'marketing', 'funnel', 'financial', 'operations', 'reports'];
let labels = {};
const ACTIVE = ['influencer1_link', 'influencer2', 'client_ads'];

function card(k, v, hint) { return el('div', { class: 'card' }, el('div', { class: 'v' }, v), el('div', { class: 'k' }, k), ...(hint ? [el('div', { class: 'note' }, hint)] : [])); }
function table(cols, rows) {
  return el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...cols.map((c) => el('th', { class: c.n ? 'n' : '', scope: 'col' }, c.h)))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...cols.map((c) => el('td', { class: c.n ? 'n' : '' }, c.f(r))))))));
}
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (text !== undefined) n.textContent = text; return n; };
// Charts are drawn at the on-screen width so 12px text stays 12px on phones and desktops alike.
const chartWidth = () => Math.min(640, Math.max(300, document.documentElement.clientWidth - 52));
// Horizontal bars, one series. Bars start at zero; value labels in text ink, not the bar colour.
function hbars(title, rows, fmt) {
  const max = Math.max(1, ...rows.map((r) => r.value)); const W = chartWidth(), L = Math.round(Math.min(210, W * 0.45)), R = Math.round(Math.min(110, W * 0.25)), H = 26, h = rows.length * H + 8, chars = Math.floor((L - 8) / 6.6);
  const s = svg('svg', { viewBox: '0 0 ' + W + ' ' + h, role: 'img', 'aria-label': title });
  rows.forEach((r, i) => {
    const y = 4 + i * H, w = Math.max(r.value > 0 ? 3 : 0, (W - L - R) * r.value / max);
    s.append(svg('text', { x: L - 8, y: y + 16, 'text-anchor': 'end' }, r.label.length > chars ? r.label.slice(0, chars - 1) + '…' : r.label));
    const bar = svg('rect', { x: L, y: y + 4, width: w, height: H - 10, rx: 4, fill: '#1f6f54' });
    bar.append(svg('title', {}, r.label + ': ' + fmt(r.value)));
    s.append(bar, svg('text', { x: L + w + 6, y: y + 16 }, fmt(r.value)));
  });
  return el('div', {}, el('h3', {}, title), el('div', { class: 'chart' }, s), el('details', {}, el('summary', {}, 'Table view'), table([{ h: 'Item', f: (r) => r.label }, { h: 'Value', n: 1, f: (r) => fmt(r.value) }], rows)));
}
// Daily columns, one series, zero baseline, sparse date labels.
function columns(title, series, key, fmt) {
  const max = Math.max(1, ...series.map((d) => d[key])); const W = chartWidth(), H = 160, B = 24, T = 14, n = Math.max(series.length, 1), bw = (W - 20) / n, step = Math.max(1, Math.ceil(40 / bw), Math.ceil(series.length / 8));
  const s = svg('svg', { viewBox: '0 0 ' + W + ' ' + (H + B), role: 'img', 'aria-label': title });
  s.append(svg('line', { x1: 10, x2: W - 10, y1: H, y2: H, stroke: '#cbd5e1' }));
  series.forEach((d, i) => {
    const h = (H - T) * d[key] / max, x = 10 + i * bw;
    const bar = svg('rect', { x: x + bw * 0.15, y: H - h, width: Math.max(1, bw * 0.7), height: h, rx: Math.min(4, bw * 0.3), fill: '#1f6f54' });
    bar.append(svg('title', {}, d.date + ': ' + fmt(d[key])));
    s.append(bar);
    if ((series.length - 1 - i) % step === 0) s.append(svg('text', { x: x + bw / 2, y: H + 16, 'text-anchor': 'middle' }, d.date.slice(5)));
  });
  return el('div', {}, el('h3', {}, title), el('div', { class: 'chart' }, s), el('details', {}, el('summary', {}, 'Table view'), table([{ h: 'Date (Addis Ababa)', f: (d) => d.date }, { h: 'Value', n: 1, f: (d) => fmt(d[key]) }], series)));
}

function params() {
  const p = new URLSearchParams({ range: $('range').value });
  if ($('range').value === 'custom') { p.set('from', $('from').value); p.set('to', $('to').value); }
  if ($('source').value) p.set('source', $('source').value);
  if ($('provider').value) p.set('provider', $('provider').value);
  return p.toString();
}
async function get(path) {
  const r = await fetch(path, { credentials: 'same-origin' });
  if (r.status === 401) { location.reload(); throw new Error('Signed out'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || ('HTTP ' + r.status));
  return r.json();
}

function renderOverview(a) {
  const x = a.activity, c = a.current, sec = $('overview'); sec.replaceChildren();
  sec.append(el('h2', {}, 'Executive overview'), el('p', { class: 'note' }, a.campaign.name + ' · ' + a.range.startDate + ' to ' + a.range.endDateInclusive + ' (Addis Ababa). Counts are events in the period unless marked "now".'));
  if (c.syntheticVerifiedPayments > 0) sec.append(el('div', { class: 'banner' }, 'This database contains SYNTHETIC test payments (' + c.syntheticVerifiedPayments + '). Figures are not real revenue.'));
  sec.append(el('div', { class: 'cards' },
    card('Unique bot users (to period end)', c.totalUsers), card('New bot users', x.newUsers), card('New users not yet attributed', x.newUsersPending, 'bot started, question not answered'), card('Registrations started', x.registrationStarted), card('Registrations completed', x.registrationCompleted),
    card('Payment claims submitted', x.claimsSubmitted), card('Verified payments', x.verifiedPayments), card('Pending payments (now)', c.pendingClaims, etb(c.pendingValueMinor) + ' not yet revenue'), card('Rejected payment claims', x.rejectedClaims),
    card('Community admissions', x.admissions), card('Verified enrollment revenue', etb(x.verifiedRevenueMinor)), card('Cohort conversion', pct(a.cohort.paymentRate), 'paid ÷ users first seen in period'), card('Discounts granted', etb(x.discountMinor))));
}
function renderMarketing(a) {
  const sec = $('marketing'); sec.replaceChildren();
  sec.append(el('h2', {}, 'Marketing performance'), el('p', { class: 'note' }, 'Acquisition cohort: users first seen in the period, by first-touch source, and what they have done since. Each user is in exactly one row. Influencer 1 is counted only from their affiliate link. Influencer 2 and M_S Trading are the customer\'s own answer to the bot question (self-reported, not commission evidence).'));
  const cols = [
    { h: 'Source', f: (r) => labels[r.category] || r.category }, { h: 'Acquired users', n: 1, f: (r) => r.users }, { h: 'Reg. started', n: 1, f: (r) => r.registrationStarted }, { h: 'Reg. completed', n: 1, f: (r) => r.registrationCompleted },
    { h: 'Payment claims', n: 1, f: (r) => r.paymentSubmitted }, { h: 'Verified paying', n: 1, f: (r) => r.verified }, { h: 'Verified revenue', n: 1, f: (r) => etb(r.verifiedRevenueMinor) }, { h: 'Discount value', n: 1, f: (r) => etb(r.discountMinor) }, { h: 'Admitted', n: 1, f: (r) => r.admitted }, { h: 'Conversion', n: 1, f: (r) => pct(r.conversion) },
  ];
  const rows = a.byCategory.filter((r) => ACTIVE.includes(r.category));
  sec.append(table(cols, rows));
  const pending = a.byCategory.find((r) => r.category === 'pending');
  if (pending) sec.append(el('p', { class: 'note' }, 'Not yet attributed: ' + pending.users + ' users started the bot in the period and have not answered the question yet. They are not counted as M_S Trading and cannot register until they answer.'));
  const legacy = a.byCategory.filter((r) => r.category.startsWith('legacy') && r.users > 0);
  if (legacy.length) sec.append(el('h3', {}, 'Legacy records (not active channels)'), el('p', { class: 'note' }, 'Recorded before the current two-answer question. Kept exactly as recorded; never moved into an active source.'), table(cols, legacy));
  sec.append(hbars('Acquired users by source', rows.map((r) => ({ label: labels[r.category] || r.category, value: r.users })), String));
  sec.append(hbars('Verified revenue by source', rows.map((r) => ({ label: labels[r.category] || r.category, value: r.verifiedRevenueMinor })), etb));
}
const STAGE = { users: 'Bot started', sourceIdentified: 'Marketing source identified', registrationStarted: 'Registration started', registrationCompleted: 'Registration completed', paymentSubmitted: 'Payment submitted', verified: 'Payment verified', invited: 'Invitation issued', admitted: 'Community admitted' };
function renderFunnel(a) {
  const sec = $('funnel'); sec.replaceChildren();
  sec.append(el('h2', {}, 'Enrollment funnel'), el('p', { class: 'note' }, 'Users first seen in the period and the furthest stage each has reached so far. A user not at a stage may still progress; this is not confirmed abandonment.'));
  sec.append(hbars('Users reaching each stage', a.funnel.map((f) => ({ label: STAGE[f.stage], value: f.count })), String));
  sec.append(table([{ h: 'Stage', f: (f) => STAGE[f.stage] }, { h: 'Users', n: 1, f: (f) => f.count }, { h: 'From previous stage', n: 1, f: (f) => pct(f.fromPrevious) }, { h: 'From bot start', n: 1, f: (f) => pct(f.fromStart) }], a.funnel));
}
function renderFinancial(a) {
  const x = a.activity, c = a.current, sec = $('financial'); sec.replaceChildren();
  const share = (cat) => (a.byCategory.find((r) => r.category === cat) || { verifiedRevenueMinor: 0 }).verifiedRevenueMinor;
  sec.append(el('h2', {}, 'Financial'), el('p', { class: 'note' }, 'Verified revenue = enrollment prices of payments matched to the merchant account and approved in the period. Unmatched credits and pending claims are never revenue. Access revocation is not a refund; net revenue subtracts only recorded refunds.'));
  sec.append(el('div', { class: 'cards' },
    card('Verified enrollment revenue', etb(x.verifiedRevenueMinor)), card('CBE verified', etb(x.providers.cbe.revenueMinor), x.providers.cbe.count + ' payments'), card('Telebirr verified', etb(x.providers.telebirr.revenueMinor), x.providers.telebirr.count + ' payments'),
    card('Regular-price enrollments', x.regularEnrollments), card('Discounted enrollments', x.discountedEnrollments), card('Discounts granted', etb(x.discountMinor)),
    card('Pending payment value (now)', etb(c.pendingValueMinor), c.pendingClaims + ' claims'), card('Refunds recorded', etb(x.refundedMinor), x.refundsRecorded + ' refunds'), card('Net verified revenue', etb(x.netVerifiedRevenueMinor)),
    card('Reversed after approval (now)', c.reversedAllocatedCredits, 'needs a manual decision')));
  sec.append(el('h3', {}, 'Revenue by acquisition source (users first seen in the period)'), table([{ h: 'Source', f: (r) => r.l }, { h: 'Verified revenue', n: 1, f: (r) => etb(r.v) }], [
    { l: labels.influencer1_link, v: share('influencer1_link') }, { l: labels.influencer2, v: share('influencer2') }, { l: labels.client_ads, v: share('client_ads') }, { l: 'Legacy records', v: a.byCategory.filter((r) => r.category.startsWith('legacy')).reduce((t, r) => t + r.verifiedRevenueMinor, 0) }]));
  sec.append(columns('Verified revenue per day', a.series, 'revenueMinor', etb), columns('Verified payments per day', a.series, 'verifiedPayments', String));
}
function pill(text, cls) { return el('span', { class: 'pill ' + cls }, text); }
function renderOperations(o) {
  const sec = $('operations'); sec.replaceChildren();
  sec.append(el('h2', {}, 'Operational monitoring'), el('p', { class: 'note' }, 'A device shows "recent contact" only if it reached the server in the last ' + o.staleDeviceMinutes + ' minutes. Older contact means its state is unknown, not that no payments arrived.'));
  sec.append(el('h3', {}, 'Merchant receiver'), o.devices.length ? table([{ h: 'Device', f: (d) => d.label }, { h: 'Contact', f: (d) => pill(d.contact.replace(/_/g, ' '), d.contact === 'recent_contact' ? 'ok' : 'warn') }, { h: 'Last contact', f: (d) => when(d.lastSeenAt) }, { h: 'Last credit', f: (d) => when(d.lastCreditAt) }, { h: 'SMS permission', f: (d) => d.smsPermission === null ? 'unknown' : d.smsPermission ? 'granted' : 'MISSING' }, { h: 'Queue', n: 1, f: (d) => d.queueDepth ?? '-' }], o.devices) : el('p', { class: 'note' }, 'No paired device.'));
  sec.append(el('div', { class: 'cards' }, card('Last recorded incoming credit', when(o.lastCreditAt)), card('Credits without reference', o.creditsWithoutReference, 'CBE receipt-link SMS awaiting a reviewer'), card('Pending manual reviews', o.pendingReviews), card('Claims awaiting a credit', o.pendingClaims),
    card('Outstanding invitation deliveries', o.outstandingInvites), card('Pending join requests', o.pendingJoinRequests === null ? 'n/a' : o.pendingJoinRequests, 'decided instantly by the bot'), card('Failed access operations', o.failedAccessOperations)));
  const e = o.email;
  sec.append(el('h3', {}, 'Influencer email report'), el('div', { class: 'cards' }, card('Delivery mode', e.mode === 'mock' ? 'SIMULATED (mock)' : e.live ? 'LIVE (Resend)' : e.mode === 'resend' ? 'Live set up but OFF' : 'Disabled'), card('Recipient configured', e.recipientConfigured ? 'yes' : 'no'), card('Last completed period', e.lastCompletedPeriod ? when(e.lastCompletedPeriod).slice(0, 10) : 'none'),
    card('Last simulated delivery', when(e.lastSimulatedDelivery)), card('Last real delivery', when(e.lastRealDelivery)), card('Reports needing attention', e.needsAttention), card('Queued reports', e.queued)));
  sec.append(el('h3', {}, 'Safety flags'), el('p', {}, 'Payment flow ', pill(o.flags.paymentFlow ? 'ON' : 'off', o.flags.paymentFlow ? 'warn' : 'ok'), ' · Synthetic events ', pill(o.flags.syntheticEventsAllowed ? 'allowed (test)' : 'refused', o.flags.syntheticEventsAllowed ? 'warn' : 'ok'), ' · Auto-match CBE ', pill(o.flags.autoMatch.cbe ? 'on' : 'off', 'ok'), ' Telebirr ', pill(o.flags.autoMatch.telebirr ? 'on' : 'off', 'ok'), ' · Telegram ', pill(o.flags.telegramMode, 'ok')));
  if (o.missingConfig.length) sec.append(el('div', { class: 'banner' }, 'Missing configuration: ' + o.missingConfig.join(', ')));
}
function renderReports(r) {
  const sec = $('reports'); sec.replaceChildren();
  sec.append(el('h2', {}, 'Influencer reporting history'), el('p', { class: 'note' }, 'One report per Addis Ababa day, for Influencer 1 only. "simulated" means the mock transport recorded it: no email was sent.'));
  if (!r.reports.length) { sec.append(el('p', { class: 'note' }, 'No reports generated yet.')); return; }
  sec.append(table([{ h: 'Report date', f: (x) => x.report_date }, { h: 'Influencer', f: (x) => x.influencer_name }, { h: 'Period', f: (x) => when(x.period_start) + ' → ' + when(x.period_end) }, { h: 'Generated', f: (x) => when(x.generated_at) },
    { h: 'Delivery', f: (x) => pill(x.status, x.status === 'sent' ? 'ok' : x.status === 'simulated' || x.status === 'pending' || x.status === 'skipped' ? 'warn' : 'bad') }, { h: 'Attempts', n: 1, f: (x) => x.attempts }, { h: 'Last attempt / next', f: (x) => when(x.next_attempt_at) },
    { h: 'Delivered', f: (x) => x.delivered_at ? when(x.delivered_at) + (x.status === 'simulated' ? ' (simulated)' : '') : '-' }, { h: 'Failure', f: (x) => x.last_error || '-' }, { h: '', f: (x) => el('a', { href: '/dashboard/api/reports/' + encodeURIComponent(x.id) + '/preview', target: '_blank', rel: 'noopener' }, 'Preview') }], r.reports));
}

function show() {
  const page = PAGES.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
  for (const p of PAGES) $(p).hidden = p !== page;
  for (const a of document.querySelectorAll('nav a')) { if (a.getAttribute('href') === '#' + page) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
}
async function load() {
  $('loading').textContent = 'Loading…'; $('msg').replaceChildren();
  $('csv').href = '/dashboard/api/export.csv?' + params();
  try {
    const [a, o, r] = await Promise.all([get('/dashboard/api/analytics?' + params()), get('/dashboard/api/operations'), get('/dashboard/api/reports')]);
    labels = a.labels;
    if ($('source').options.length === 1) {
      for (const [k, v] of Object.entries(labels)) $('source').append(el('option', { value: k }, v));
    }
    renderOverview(a); renderMarketing(a); renderFunnel(a); renderFinancial(a); renderOperations(o); renderReports(r);
    $('loading').textContent = 'Updated ' + when(a.generatedAt);
  } catch (e) {
    $('loading').textContent = '';
    $('msg').replaceChildren(el('div', { class: 'banner error', role: 'alert' }, 'Could not load the dashboard: ' + e.message + '. Check the filters and try again.'));
  }
}
$('range').addEventListener('change', () => { const c = $('range').value === 'custom'; $('fromL').hidden = !c; $('toL').hidden = !c; });
$('apply').addEventListener('click', load);
addEventListener('hashchange', show);
show(); load();
})();`;

// Optional enrollment website (decision I05; optional since MC-INTEGRATION-005A: the Telegram bot is the primary
// channel). Receipt images/PDFs never leave the device: /receipt.js (static asset, loaded only when a file is
// picked) runs OCR, PDF text extraction and QR decoding locally and only suggests field values, which the customer
// must confirm. See docs/architecture/receipt-recognition.md. No course facts are invented: the description comes
// from COURSE_DESCRIPTION or a neutral line.
export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>M_S Trading · Masterclass enrollment</title>
<link rel="icon" type="image/png" href="/favicon.png">
<style>
:root{--ink:#0f172a;--muted:#475569;--line:#dbe3ea;--brand:#0f3d2e;--brand-2:#e8f1ed;--bg:#f4f6f8;--err:#a40000;--ok:#0a6b2d;--warn:#8a5a00}
*{box-sizing:border-box}
body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--brand)}
[hidden]{display:none!important}
.demo{background:#fff4d6;color:#5c3d00;border-bottom:1px solid #f0d58c;padding:.55rem 1rem;font-size:.9rem;text-align:center}
.wrap{max-width:72rem;margin:0 auto;padding:1.25rem 1rem 2.5rem}
header.top{display:flex;align-items:center;gap:.7rem;margin-bottom:1.5rem}
header.top img{width:48px;height:48px;border-radius:8px}
header.top strong{font-size:1.05rem;letter-spacing:.02em}
.grid{display:grid;gap:1.5rem}
@media (min-width:960px){.grid{grid-template-columns:minmax(0,1fr) minmax(0,27rem);grid-template-areas:'intro card' 'details card';grid-template-rows:auto 1fr;column-gap:2.5rem;row-gap:0;align-items:start}.intro{grid-area:intro}.details{grid-area:details}.card{grid-area:card;position:sticky;top:1.25rem}}
h1{font-size:clamp(1.6rem,3.2vw,2.3rem);line-height:1.15;margin:0 0 .6rem}
h2{font-size:1.05rem;margin:1.75rem 0 .6rem}
.lede{color:var(--muted);margin:0 0 1.25rem;max-width:38rem}
.prices{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:.75rem;max-width:38rem}
.price{background:#fff;border:1px solid var(--line);border-radius:12px;padding:1rem}
.price .amt{font-size:1.6rem;font-weight:700}
.price.disc{border-color:var(--brand);background:var(--brand-2)}
.price .lbl{font-weight:600}
.price .why{font-size:.85rem;color:var(--muted)}
ol.how{margin:0;padding:0;list-style:none;counter-reset:s;max-width:38rem}
ol.how li{counter-increment:s;display:grid;grid-template-columns:2rem 1fr;gap:.6rem;padding:.55rem 0;border-bottom:1px solid var(--line)}
ol.how li::before{content:counter(s);width:1.75rem;height:1.75rem;border-radius:50%;background:var(--brand);color:#fff;display:grid;place-items:center;font-weight:700;font-size:.9rem}
.privacy{font-size:.85rem;color:var(--muted);max-width:38rem}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:1.25rem;box-shadow:0 1px 2px rgba(15,23,42,.06)}
.card h2{margin:0 0 .25rem;font-size:1.2rem}
ol.steps{display:grid;grid-template-columns:repeat(4,1fr);gap:.35rem;list-style:none;margin:.75rem 0 1.1rem;padding:0;font-size:.75rem;color:var(--muted)}
ol.steps li{border-top:4px solid var(--line);padding-top:.35rem}
ol.steps li.done{border-color:var(--brand);color:var(--ink)}
ol.steps li[aria-current=step]{border-color:var(--brand);color:var(--ink);font-weight:700}
.panel>p:first-child{margin-top:0}
label{display:block;margin:.8rem 0 .25rem;font-weight:600}
input,select{font:inherit;padding:.6rem .65rem;width:100%;border:1px solid #b8c4cf;border-radius:8px;background:#fff}
input:focus-visible,select:focus-visible,button:focus-visible,a.btn:focus-visible{outline:3px solid #7cb7a0;outline-offset:2px}
button,a.btn{font:inherit;font-weight:600;display:inline-flex;justify-content:center;align-items:center;gap:.4rem;width:100%;min-height:2.9rem;padding:.6rem 1rem;margin-top:1rem;border-radius:10px;border:1px solid var(--brand);background:var(--brand);color:#fff;cursor:pointer;text-decoration:none}
button.secondary,a.btn.secondary{background:#fff;color:var(--brand)}
button.link{background:none;border:0;color:var(--brand);text-decoration:underline;min-height:0;width:auto;padding:0;margin-top:.75rem;font-weight:500}
button[disabled]{opacity:.6;cursor:progress}
.choices{display:grid;gap:.5rem}.choices button{margin-top:0}
.note{font-size:.88rem;color:var(--muted)}
.msg{margin:.75rem 0 0;font-size:.92rem}.err{color:var(--err)}.ok{color:var(--ok)}.warn{color:var(--warn)}
.fee{display:flex;justify-content:space-between;align-items:baseline;background:var(--brand-2);border-radius:10px;padding:.7rem .85rem;margin:.25rem 0 .5rem}
.fee b{font-size:1.25rem}
dl.st{display:grid;grid-template-columns:auto 1fr;gap:.3rem .9rem;margin:.5rem 0 0;font-size:.92rem}dl.st dt{color:var(--muted)}dl.st dd{margin:0;font-weight:600}
.pill{display:inline-block;padding:.1rem .5rem;border-radius:999px;font-size:.8rem;font-weight:700;background:#eef2f6}
.pill.ok{background:#dff3e6;color:var(--ok)}.pill.warn{background:#fff1d1;color:var(--warn)}.pill.err{background:#fde2e2;color:var(--err)}
</style></head><body>
<div id="demo" class="demo" hidden role="note"><strong>Local synthetic demonstration.</strong> Demo accounts, payments and join links are invented. Nothing is charged or sent.</div>
<div class="wrap">
<header class="top"><img src="/brand/logo.png" alt="M_S Trading logo" width="48" height="48"><strong>M_S Trading</strong></header>
<main class="grid">
<div class="intro">
  <h1 id="title">Trading Masterclass</h1>
  <p id="lede" class="lede">Course details are shared by M_S Trading.</p>
  <div class="prices" id="prices" hidden>
    <div class="price"><div class="lbl">Regular fee</div><div class="amt" id="pReg"></div><div class="why">For customers who found us through M_S Trading.</div></div>
    <div class="price disc"><div class="lbl">Partner discount fee</div><div class="amt" id="pDisc"></div><div class="why">With a partner's affiliate link, or if a partner introduced you.</div></div>
  </div>
</div>
<section class="card" aria-labelledby="cardTitle">
  <h2 id="cardTitle">Enroll</h2>
  <ol class="steps" aria-label="Enrollment progress">
    <li id="s1">1. Account</li><li id="s2">2. Your fee</li><li id="s3">3. Payment</li><li id="s4">4. Verified</li>
  </ol>
  <div id="loading" class="panel" aria-live="polite"><p class="note">Loading…</p></div>

  <div id="closed" class="panel" hidden><p><strong>Enrollment is not open right now.</strong></p><p class="note">Please check again later, or follow M_S Trading's announcements.</p><a class="btn secondary" id="closedBot" hidden rel="noopener">Open the Telegram bot</a></div>

  <div id="login" class="panel" hidden>
    <p>Confirm the Telegram account that should receive course access.</p>
    <p id="refline" class="note" hidden></p>
    <div id="demoLogin" hidden><button type="button" id="demoBtn">Continue with a synthetic demo account</button><p class="note">Creates an invented Telegram identity for this local demonstration only.</p></div>
    <div id="widget" hidden></div>
    <div id="noLogin" hidden>
      <p class="warn"><strong>Website sign-in is not available here.</strong></p>
      <p class="note" id="noLoginWhy"></p>
      <a class="btn" id="noLoginBot" hidden rel="noopener">Register in the Telegram bot</a>
      <button type="button" class="secondary" id="retry">Try again</button>
    </div>
    <p id="loginmsg" class="msg err" role="alert"></p>
  </div>

  <div id="source" class="panel" hidden>
    <p id="sourceq"><strong>How did you hear about our Trading Masterclass?</strong></p>
    <p class="note">Your answer decides your fee and cannot be changed later.</p>
    <div class="choices" id="sourcebtns"></div>
    <p id="sourcemsg" class="msg err" role="alert"></p>
  </div>

  <form id="claim" class="panel" hidden novalidate>
    <div class="fee"><span>Your fee</span><b id="feeAmt"></b></div>
    <p class="note" id="feeWhy"></p>
    <p class="note">Pay using the details M_S Trading gives you. Then enter the payment exactly as shown on your receipt.</p>
    <label for="receipt">Fill in from a receipt screenshot or PDF (optional)</label>
    <input id="receipt" type="file" accept="image/png,image/jpeg,image/webp,application/pdf" aria-describedby="qrmsg">
    <p id="qrmsg" class="note" aria-live="polite">Read on your device, never uploaded. You can also type everything.</p>
    <p id="qrtext" class="note"></p>
    <label for="provider">Paid with</label>
    <select id="provider" required><option value="">Choose</option><option value="cbe">CBE</option><option value="telebirr">telebirr</option></select>
    <label for="reference">Transaction reference</label>
    <input id="reference" required minlength="6" maxlength="40" autocomplete="off" placeholder="e.g. FT… for CBE">
    <label for="amount">Amount paid (ETB)</label>
    <input id="amount" required inputmode="numeric" pattern="[0-9,]+" autocomplete="off">
    <label for="payer">Last 4 digits of the account or phone you paid from (optional)</label>
    <input id="payer" maxlength="8" inputmode="numeric" autocomplete="off">
    <button type="submit" id="submitBtn">Submit for verification</button>
    <p id="claimmsg" class="msg err" role="alert"></p>
  </form>

  <div id="status" class="panel" hidden aria-live="polite"></div>
  <button type="button" class="link" id="switch" hidden>Use a different Telegram account</button>
</section>
<div class="details">
  <h2>How enrollment works</h2>
  <ol class="how">
    <li><span>Confirm your Telegram account. Course access is issued only to this account.</span></li>
    <li><span>Your fee is set by how you heard about the masterclass. It cannot be changed later.</span></li>
    <li><span>Pay using the details M_S Trading gives you, then enter your payment reference here.</span></li>
    <li><span>After the payment is verified against the merchant account, the Telegram bot sends your personal join link.</span></li>
  </ol>
  <p class="note" id="botline" hidden>Prefer Telegram? You can do all of this in the <a id="botlink" href="#" rel="noopener">M_S Trading Telegram bot</a> instead.</p>
  <h2>Privacy</h2>
  <p class="privacy">We store your Telegram ID and name, your enrollment, and the payment reference and amount you submit, to verify payment and manage course access. Receipt images and PDFs are read on your device and are never uploaded or stored.</p>
</div>
</main></div>
<script>
const $ = (id) => document.getElementById(id);
const birr = (m) => (m / 100).toLocaleString('en-US') + ' ETB';
const ref = new URLSearchParams(location.search).get('ref');
let cfg = null;
const MESSAGES = {
  telegram_login_invalid: 'Telegram sign-in could not be verified. Please try again.',
  telegram_login_replayed: 'That sign-in was already used. Please sign in again.',
  unknown_referral_code: 'This referral link is not valid. Open the page without it to enroll at the regular fee.',
  campaign_not_open: 'Enrollment is not open right now.',
  enrollment_disabled: 'Enrollment is not open.',
  enrollment_paused: 'Enrollment is paused. Please try again later.',
  invalid_reference: 'Enter the transaction reference exactly as on your receipt (6 to 32 letters and digits).',
  amount_must_equal_price: 'The amount must equal your enrollment fee exactly. If you paid a different amount, contact M_S Trading support.',
  claim_already_open: 'A payment reference is already being verified.',
  too_many_claims: 'Too many submissions. Please contact M_S Trading support.',
  invalid_request: 'Please check the highlighted fields.',
};
const errText = (j, status) => MESSAGES[j.error] || 'Something went wrong (' + (j.error || status) + '). Please try again.';
async function api(path, opts) {
  const r = await fetch(path, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(errText(j, r.status)); e.code = j.error; e.body = j; throw e; }
  return j;
}
const PANELS = ['loading', 'closed', 'login', 'source', 'claim', 'status'];
function show(panel, step) {
  for (const p of PANELS) $(p).hidden = p !== panel;
  for (let i = 1; i <= 4; i++) { const li = $('s' + i); li.className = i < step ? 'done' : ''; if (i === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); }
  $('switch').hidden = !(panel === 'claim' || panel === 'status');
}
const botUrl = () => cfg && cfg.botUsername ? 'https://t.me/' + encodeURIComponent(cfg.botUsername) + (ref ? '?start=ref_' + encodeURIComponent(ref) : '') : null;
function pill(text, cls) { const s = document.createElement('span'); s.className = 'pill ' + cls; s.textContent = text; return s; }
function render(s) {
  $('feeAmt').textContent = birr(s.priceMinor);
  $('feeWhy').textContent = s.discounted ? 'Includes the partner discount.' : 'Regular fee.';
  const open = s.claims.find((c) => c.status === 'pending' || c.status === 'review');
  if (s.status === 'pending_payment' && !open) {
    const rejected = s.claims.find((c) => c.status === 'rejected');
    $('claimmsg').textContent = rejected ? 'Your earlier reference ' + rejected.reference + ' was not accepted. Check it and submit again.' : '';
    show('claim', 3);
    return;
  }
  const st = $('status'); st.replaceChildren();
  const add = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; st.appendChild(e); return e; };
  const paid = s.status === 'paid';
  add('p').append(paid ? pill('Payment confirmed', 'ok') : s.status === 'pending_payment' ? pill('Being verified', 'warn') : pill(s.status.replace('_', ' '), 'err'));
  const dl = add('dl', '', 'st');
  const row = (k, v) => { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; dl.append(dt, dd); };
  row('Fee', birr(s.priceMinor) + (s.discounted ? ' (partner discount)' : ''));
  s.claims.forEach((c) => row(c.provider.toUpperCase() + ' ' + c.reference, c.status === 'review' ? 'with a reviewer' : c.status));
  if (paid) add('p', s.access.joined ? 'You have joined the course chat.' : s.access.invited ? 'Your personal join link was sent to you by the M_S Trading bot on Telegram.' : s.access.entitled ? 'Your personal join link is being sent by the M_S Trading bot on Telegram.' : 'Course access is not active. Please contact M_S Trading support.', s.access.entitled || s.access.joined ? 'ok' : 'err');
  else if (open) add('p', 'We check your reference against the merchant account. The Telegram bot messages you when it is confirmed. You can close this page.', 'note');
  if (open && cfg && cfg.demo) add('p', 'SYNTHETIC demo: play the reviewer with  npm run demo:approve -- ' + open.id + '  (add  reject  to reject it), then reload.', 'note');
  show('status', paid ? 5 : 4);
}
async function enroll(user, source) {
  const r = await fetch('/api/enroll', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ telegram: user, ...(ref ? { ref } : {}), ...(source ? { source } : {}) }) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 409 && j.error === 'source_required') {
    $('sourcebtns').replaceChildren(...j.choices.map((c) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'secondary'; b.textContent = c.label; b.onclick = async () => { for (const x of $('sourcebtns').children) x.disabled = true; try { await enroll(user, c.value); } catch (e) { $('sourcemsg').textContent = e.message; for (const x of $('sourcebtns').children) x.disabled = false; } }; return b; }));
    show('source', 2);
    return;
  }
  if (!r.ok) throw new Error(errText(j, r.status));
  render(j);
}
// Called by the Telegram Login Widget.
window.onTelegramAuth = (user) => enroll(user).catch((e) => { $('loginmsg').textContent = e.message; });
$('demoBtn').addEventListener('click', async () => {
  $('demoBtn').disabled = true; $('loginmsg').textContent = '';
  try { await enroll(await api('/api/demo/login', { method: 'POST' })); } catch (e) { $('loginmsg').textContent = e.message; }
  finally { $('demoBtn').disabled = false; }
});
$('retry').addEventListener('click', () => location.reload());
$('switch').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.reload(); });
$('receipt').addEventListener('change', async (ev) => {
  const input = ev.target, f = input.files[0];
  $('qrmsg').textContent = ''; $('qrtext').textContent = '';
  if (!f) return;
  $('claimmsg').textContent = ''; for (const id of ['provider', 'reference', 'amount']) $(id).removeAttribute('aria-invalid');
  const say = (t) => { $('qrmsg').textContent = t; };
  input.disabled = true;
  try {
    say('Loading the receipt reader…');
    const { readReceipt } = await import('/receipt.js');
    const { hints: h, qr } = await readReceipt(f, say);
    const filled = [];
    const fill = (id, v, what) => { if (v) { $(id).value = v; filled.push(what); } };
    fill('provider', h.provider, 'provider');
    fill('reference', h.reference, 'reference');
    fill('amount', h.amountMinor && String(h.amountMinor / 100), 'amount');
    fill('payer', h.payerSuffix, 'payer digits');
    if (qr) $('qrtext').textContent = 'QR code text (not opened): ' + qr.slice(0, 160);
    say(filled.length ? 'Suggested from your receipt: ' + filled.join(', ') + '. Check every field against the receipt and correct anything wrong before submitting.' : 'No details found on this receipt; please type them.');
  } catch (e) { say((e && e.name === 'ReceiptError' ? e.message : 'Could not read this file.') + ' Please type the details.'); }
  finally { input.value = ''; input.disabled = false; }
});
$('claim').addEventListener('submit', async (ev) => {
  ev.preventDefault(); $('claimmsg').textContent = '';
  for (const id of ['provider', 'reference', 'amount']) $(id).removeAttribute('aria-invalid');
  const missing = ['provider', 'reference', 'amount'].filter((id) => !$(id).value.trim());
  const birrAmount = Number($('amount').value.replace(/,/g, ''));
  if (!missing.includes('amount') && (!Number.isInteger(birrAmount) || birrAmount <= 0)) missing.push('amount');
  if (missing.length) { for (const id of missing) $(id).setAttribute('aria-invalid', 'true'); $(missing[0]).focus(); $('claimmsg').textContent = 'Please fill in: ' + missing.map((id) => $(id).labels[0].textContent).join(', ') + (missing.includes('amount') ? ' (whole birr)' : '') + '.'; return; }
  $('submitBtn').disabled = true; $('submitBtn').textContent = 'Submitting…';
  try {
    await api('/api/claims', { method: 'POST', body: JSON.stringify({ provider: $('provider').value, reference: $('reference').value, amountMinor: birrAmount * 100, ...($('payer').value ? { payerHint: $('payer').value } : {}) }) });
    render(await api('/api/enrollment'));
  } catch (e) { $('claimmsg').textContent = e.message; if (e.code === 'amount_must_equal_price') $('amount').setAttribute('aria-invalid', 'true'); if (e.code === 'invalid_reference') $('reference').setAttribute('aria-invalid', 'true'); }
  finally { $('submitBtn').disabled = false; $('submitBtn').textContent = 'Submit for verification'; }
});
(async () => {
  try { cfg = await api('/api/config'); } catch (e) { $('loading').firstElementChild.textContent = 'Could not load enrollment. Check your connection and reload the page.'; $('loading').firstElementChild.className = 'msg err'; return; }
  $('demo').hidden = !cfg.demo;
  if (cfg.campaign) {
    $('title').textContent = cfg.campaign.name;
    $('pReg').textContent = birr(cfg.campaign.directPriceMinor); $('pDisc').textContent = birr(cfg.campaign.referralPriceMinor); $('prices').hidden = false;
  }
  if (cfg.courseDescription) $('lede').textContent = cfg.courseDescription;
  const bot = botUrl();
  if (bot) { $('botlink').href = bot; $('botline').hidden = false; $('closedBot').href = bot; $('closedBot').hidden = false; $('noLoginBot').href = bot; $('noLoginBot').hidden = false; }
  if (!cfg.enrollmentOpen) { show('closed', 1); return; }
  try { return render(await api('/api/enrollment')); } catch {}
  show('login', 1);
  if (ref) { $('refline').textContent = 'Referral code: ' + ref; $('refline').hidden = false; }
  if (cfg.demo) { $('demoLogin').hidden = false; return; }
  if (cfg.botUsername && location.protocol === 'https:') {
    const s = document.createElement('script');
    s.async = true; s.src = 'https://telegram.org/js/telegram-widget.js?22';
    s.dataset.telegramLogin = cfg.botUsername; s.dataset.size = 'large'; s.dataset.onauth = 'onTelegramAuth(user)'; s.dataset.requestAccess = 'write';
    $('widget').appendChild(s); $('widget').hidden = false;
    return;
  }
  // No usable sign-in: explain why and offer the Telegram bot instead of a dead end (MC-UI-002).
  $('noLoginWhy').textContent = !cfg.botUsername ? 'The website sign-in has not been configured. You can register in the M_S Trading Telegram bot instead.' : 'Telegram website sign-in works only on the published https site. You can register in the M_S Trading Telegram bot instead.';
  $('noLogin').hidden = false;
})();
</script></body></html>`;

export const PAGE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; frame-src https://oauth.telegram.org; img-src 'self' data: blob: https://telegram.org https://t.me; connect-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'";

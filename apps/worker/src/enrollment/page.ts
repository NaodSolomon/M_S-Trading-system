// Single static enrollment page (decision I05). Receipt images/PDFs never leave the device: /receipt.js
// (static asset, loaded only when a file is picked) runs OCR, PDF text extraction and QR decoding locally
// and only suggests field values, which the customer must confirm. See docs/architecture/receipt-recognition.md.
export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>M_S Trading · Masterclass enrollment</title>
<link rel="icon" type="image/png" href="/favicon.png">
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:0 auto;padding:1rem;color:#1b1b1b}
fieldset{border:1px solid #ccc;border-radius:8px;margin:1rem 0;padding:1rem}
label{display:block;margin:.6rem 0 .2rem;font-weight:600}
input,select,button{font:inherit;padding:.55rem;width:100%;box-sizing:border-box}
button{margin-top:1rem;cursor:pointer}
header{display:flex;align-items:center;gap:.75rem;margin:.5rem 0 1rem}header img{width:72px;height:72px}header strong{font-size:1.1rem;letter-spacing:.02em}
.note{font-size:.9rem;color:#555}.err{color:#a40000}.ok{color:#0a6b2d}
</style></head><body>
<header><img src="/brand/logo.png" alt="M_S Trading logo" width="72" height="72"><strong>M_S Trading</strong></header>
<h1 id="title">Masterclass enrollment</h1>
<p id="prices" class="note"></p>
<div id="closed" hidden><p><strong>Enrollment is not open.</strong></p></div>
<div id="login" hidden>
  <p>Step 1: confirm your Telegram account. Access to the course chat is issued only to this account.</p>
  <p id="refline" class="note"></p>
  <div id="widget"></div>
  <fieldset id="source" hidden><legend id="sourceq"></legend><p class="note">Your answer decides your fee and cannot be changed later.</p><div id="sourcebtns"></div></fieldset>
</div>
<div id="status" hidden aria-live="polite"></div>
<form id="claim" hidden>
  <fieldset><legend>Step 2: payment reference</legend>
  <p class="note">Payment instructions are provided by the organizer. After paying, enter the details exactly as shown on your receipt. Your enrollment is confirmed only after the payment is verified against the merchant account.</p>
  <label for="receipt">Receipt screenshot or PDF (optional; read on your phone, never uploaded)</label>
  <input id="receipt" type="file" accept="image/png,image/jpeg,image/webp,application/pdf">
  <p id="qrmsg" class="note" aria-live="polite"></p>
  <p id="qrtext" class="note"></p>
  <label for="provider">Paid with</label>
  <select id="provider" required><option value="">Choose</option><option value="cbe">CBE</option><option value="telebirr">Telebirr</option></select>
  <label for="reference">Transaction reference / ID</label>
  <input id="reference" required minlength="6" maxlength="40" autocomplete="off" inputmode="latin">
  <label for="amount">Amount paid (ETB)</label>
  <input id="amount" required inputmode="numeric" pattern="[0-9,]+">
  <label for="payer">Last 4 digits of the account or phone you paid from (optional)</label>
  <input id="payer" maxlength="8" inputmode="numeric" autocomplete="off">
  <button type="submit">Submit for verification</button>
  <p id="claimmsg" role="alert"></p>
  </fieldset>
</form>
<p class="note">Privacy: we store your Telegram ID and name, your enrollment, and the payment reference/amount you submit, to verify payment and manage course access. Receipt images and PDFs are read on your device and are never uploaded or stored.</p>
<script>
const $ = (id) => document.getElementById(id);
const birr = (m) => (m / 100).toLocaleString('en-US') + ' ETB';
const ref = new URLSearchParams(location.search).get('ref');
const MESSAGES = {
  telegram_login_invalid: 'Telegram login could not be verified. Please try again.',
  telegram_login_replayed: 'That login was already used. Please log in again.',
  unknown_referral_code: 'This referral link is not valid. Remove it to enroll at the regular price.',
  campaign_not_open: 'Enrollment is not open right now.',
  enrollment_disabled: 'Enrollment is not open.',
  enrollment_paused: 'Enrollment is paused. Please try again later.',
  invalid_reference: 'The reference must be 6–32 letters and digits.',
  amount_must_equal_price: 'The amount must equal your enrollment price exactly. If you paid a different amount, contact support.',
  claim_already_open: 'A submission is already being verified.',
  too_many_claims: 'Too many submissions. Please contact support.',
};
async function api(path, opts) {
  const r = await fetch(path, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(MESSAGES[j.error] || 'Something went wrong (' + (j.error || r.status) + ').');
  return j;
}
function render(s) {
  $('login').hidden = true;
  const st = $('status'); st.hidden = false;
  const access = s.access.joined ? 'Joined the course chat.' : s.access.invited ? 'Your personal join link was sent to you by the bot on Telegram.' : s.access.entitled ? 'Confirmed. Your join link is being sent by the bot.' : '';
  st.innerHTML = '';
  const p = (t, cls) => { const e = document.createElement('p'); e.textContent = t; if (cls) e.className = cls; st.appendChild(e); };
  p('Your price: ' + birr(s.priceMinor) + (s.discounted ? ' (partner discount)' : ''));
  p('Enrollment status: ' + s.status.replace('_', ' '));
  s.claims.forEach((c) => p('Submitted ' + c.provider.toUpperCase() + ' ' + c.reference + ': ' + c.status));
  if (access) p(access, 'ok');
  $('claim').hidden = s.status !== 'pending_payment' || s.claims.some((c) => c.status === 'pending' || c.status === 'review');
}
// The server fixes the price from the first recorded source. If none is known it asks one question; the same
// signed login is resubmitted with the answer (it is not consumed by the question).
window.onTelegramAuth = async (user, source) => {
  try {
    const r = await fetch('/api/enroll', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ telegram: user, ...(ref ? { ref } : {}), ...(source ? { source } : {}) }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409 && j.error === 'source_required') {
      $('sourceq').textContent = j.question; $('source').hidden = false; $('widget').hidden = true;
      $('sourcebtns').replaceChildren(...j.choices.map((c) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = c.label; b.style.margin = '.25rem .25rem 0 0'; b.onclick = () => onTelegramAuth(user, c.value); return b; }));
      return;
    }
    if (!r.ok) throw new Error(MESSAGES[j.error] || 'Something went wrong (' + (j.error || r.status) + ').');
    render(j);
  } catch (e) { $('refline').textContent = e.message; $('refline').className = 'err'; }
};
$('receipt').addEventListener('change', async (ev) => {
  const input = ev.target, f = input.files[0];
  $('qrmsg').textContent = ''; $('qrtext').textContent = '';
  if (!f) return;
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
  const birrAmount = Number($('amount').value.replace(/,/g, ''));
  if (!Number.isInteger(birrAmount) || birrAmount <= 0) { $('claimmsg').textContent = 'Enter the amount in whole birr.'; return; }
  try {
    await api('/api/claims', { method: 'POST', body: JSON.stringify({ provider: $('provider').value, reference: $('reference').value, amountMinor: birrAmount * 100, ...($('payer').value ? { payerHint: $('payer').value } : {}) }) });
    render(await api('/api/enrollment'));
  } catch (e) { $('claimmsg').textContent = e.message; $('claimmsg').className = 'err'; }
});
(async () => {
  const cfg = await api('/api/config');
  if (cfg.campaign) { $('title').textContent = cfg.campaign.name; $('prices').textContent = 'Regular ' + birr(cfg.campaign.directPriceMinor) + ' · Partner discount price ' + birr(cfg.campaign.referralPriceMinor); }
  if (!cfg.enrollmentOpen) { $('closed').hidden = false; return; }
  try { return render(await api('/api/enrollment')); } catch {}
  $('login').hidden = false;
  if (ref) $('refline').textContent = 'Referral code: ' + ref;
  if (cfg.botUsername) {
    const s = document.createElement('script');
    s.async = true; s.src = 'https://telegram.org/js/telegram-widget.js?22';
    s.dataset.telegramLogin = cfg.botUsername; s.dataset.size = 'large'; s.dataset.onauth = 'onTelegramAuth(user)'; s.dataset.requestAccess = 'write';
    $('widget').appendChild(s);
  }
})();
</script></body></html>`;

export const PAGE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; frame-src https://oauth.telegram.org; img-src 'self' data: blob: https://telegram.org https://t.me; connect-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'";

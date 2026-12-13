// Local end-to-end receipt demo on a mock-mode Worker (SYNTHETIC; no Telegram, no network beyond 127.0.0.1).
// Drives one synthetic customer through the bot with button presses, uploads a generated receipt into the mock
// Telegram file store, waits for the running receipt processor to read it, confirms, and prints the transcript.
//
//   node scripts/receipt-demo.mjs [--base http://127.0.0.1:8787] [--vars apps/worker/.dev.vars] [--pdf] [--lang am]
//
// Needs: the Worker in mock mode with ENVIRONMENT=local (npm run dev uses this), and `npm run receipt:processor`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { receiptImage, receiptPdf } from '../services/receipt-processor/fixtures.mjs';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const BASE = arg('--base', 'http://127.0.0.1:8787');
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) throw new Error('local Worker only (http://127.0.0.1:<port>)');
const VARS = arg('--vars', join(import.meta.dirname, '..', 'apps', 'worker', '.dev.vars'));
const LANG = arg('--lang', 'en');
const vars = Object.fromEntries(readFileSync(VARS, 'utf8').split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
if (vars.TELEGRAM_MODE !== 'mock') throw new Error('this demo only runs against a mock-mode Worker');
const secret = { 'x-telegram-bot-api-secret-token': vars.TELEGRAM_WEBHOOK_SECRET };
const U = 7700000000 + (Date.now() % 10000000);
let updateId = Date.now();
let seen = (await (await fetch(`${BASE}/telegram/mock/calls?since=0`, { headers: secret })).json()).total ?? 0;
if (seen === undefined) throw new Error('mock routes unavailable: is the Worker local + mock?');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (update) => fetch(`${BASE}/telegram/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', ...secret }, body: JSON.stringify({ update_id: updateId++, ...update }) });
const chat = { id: U, type: 'private' };
const from = { id: U, first_name: 'Demo' };
let lastButtons = [];
async function replies() {
  const r = await (await fetch(`${BASE}/telegram/mock/calls?since=${seen}`, { headers: secret })).json();
  seen = r.total;
  const mine = r.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === String(U));
  for (const c of mine) {
    lastButtons = (c.params.reply_markup?.inline_keyboard ?? []).flat();
    console.log(`BOT: ${c.params.text.replace(/<\/?(b|code)>/g, '')}`);
    if (lastButtons.length) console.log(`     [${lastButtons.map((b) => b.text).join('] [')}]`);
  }
  return mine.length;
}
async function say(text) {
  console.log(`\nYOU: ${text}`);
  await post({ message: { text, chat, from } });
  await replies();
}
async function tap(label) {
  const b = lastButtons.find((x) => x.text === label);
  if (!b) throw new Error(`no button "${label}"`);
  console.log(`\nYOU tap: [${label}]`);
  await post({ callback_query: { id: `cb${updateId}`, from, data: b.callback_data, message: { chat, date: Math.floor(Date.now() / 1000) } } });
  await replies();
}

const pdf = process.argv.includes('--pdf');
await say('/start');
await tap(LANG === 'am' ? '🇪🇹 አማርኛ' : 'English');
await tap(lastButtons[0].text); // Influencer 2 (configured name): 3,000 ETB
await tap(lastButtons[0].text); // Register Now
await tap(lastButtons[1].text); // Submit Receipt
await tap('CBE');
const bytes = pdf ? await receiptPdf({ provider: 'cbe' }) : await receiptImage({ provider: 'cbe' });
const fileId = `demo-${U}`;
const up = await fetch(`${BASE}/telegram/mock/files/${fileId}`, { method: 'PUT', headers: secret, body: bytes });
if (!up.ok) throw new Error(`mock file upload refused (${up.status})`);
console.log(`\nYOU send: synthetic ${pdf ? 'PDF' : 'screenshot'} (${Math.round(bytes.length / 1024)} KB)`);
const message = pdf
  ? { document: { file_id: fileId, file_unique_id: fileId, file_size: bytes.length, mime_type: 'application/pdf', file_name: 'receipt.pdf' } }
  : { photo: [{ file_id: fileId, file_unique_id: fileId, file_size: bytes.length, width: 900, height: 900 }] };
const t0 = Date.now();
await post({ message: { ...message, chat, from } });
await replies();
for (let i = 0; i < 60 && !lastButtons.some((b) => /Confirm|አረጋግጥ/.test(b.text)); i++) {
  await sleep(1000);
  await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent('*/5 * * * *')}`).catch(() => {}); // drains the outbox if waitUntil did not
  await replies();
}
console.log(`\n(processing to details shown: ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
if (lastButtons.some((b) => /Confirm|አረጋግጥ/.test(b.text))) await tap(lastButtons[0].text);
else console.log('No details arrived: is `npm run receipt:processor` running with the same RECEIPT_PROCESSOR_TOKEN?');

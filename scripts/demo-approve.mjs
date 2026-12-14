// LOCAL DEMO ONLY. Approves (or rejects) one SYNTHETIC website-demo claim as the example admin, through the normal admin
// command (/approve_statement, or /reject) on the Telegram webhook, so the website can show the "verified" stage. The demo
// Worker runs TELEGRAM_MODE=mock, so the admin reply and the invite go nowhere.
// Usage: npm run demo:approve -- <claimId> <amountETB|reject>   (the demo status panel shows the claim id; the amount must
// equal the demo order price, as /approve_statement now requires the amount seen in the statement, MC-INTEGRATION-007A)
// Options: DEMO_URL (default http://127.0.0.1:8789), DEMO_VARS (default apps/worker/.dev.vars.example)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const claimId = process.argv[2];
if (!claimId || !process.argv[3]) throw new Error('Usage: npm run demo:approve -- <claimId> <amountETB|reject>');
const text = process.argv[3] === 'reject' ? `/reject ${claimId} SYNTHETIC website demo rejection` : `/approve_statement ${claimId} ${process.argv[3]} SYNTHETIC website demo approval`;
const base = new URL(process.env.DEMO_URL ?? 'http://127.0.0.1:8789');
if (!['127.0.0.1', 'localhost'].includes(base.hostname)) throw new Error('demo:approve only talks to a local Worker');
const vars = Object.fromEntries(
  readFileSync(process.env.DEMO_VARS ?? join(import.meta.dirname, '..', 'apps', 'worker', '.dev.vars.example'), 'utf8')
    .split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
if (vars.TELEGRAM_MODE !== 'mock') throw new Error('demo:approve needs a vars file with TELEGRAM_MODE=mock');
const admin = Number(vars.ADMIN_TELEGRAM_IDS.split(',')[0]);
const res = await fetch(new URL('/telegram/webhook', base), {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': vars.TELEGRAM_WEBHOOK_SECRET },
  body: JSON.stringify({ update_id: Date.now(), message: { text, chat: { id: admin, type: 'private' }, from: { id: admin } } }),
});
console.log(res.ok ? `Sent. Refresh the website status panel for claim ${claimId}.` : `Worker answered HTTP ${res.status}`);

// Fails if tracked files contain likely secrets. Complements, not replaces, GitHub push protection.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const patterns = [
  [/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/, 'Telegram bot token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'GitHub token'],
  [/CLOUDFLARE_API_TOKEN\s*=\s*\S{20,}/, 'Cloudflare token'],
];
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean);
let bad = 0;
for (const f of files) {
  if (/\.(png|jpe?g|jar|apk|ico)$/i.test(f)) continue;
  let text;
  try { text = readFileSync(f, 'utf8'); } catch { continue; }
  for (const [re, name] of patterns) if (re.test(text)) { console.error(`possible ${name}: ${f}`); bad++; }
}
if (bad) process.exit(1);
console.log(`secrets:check OK (${files.length} files scanned)`);

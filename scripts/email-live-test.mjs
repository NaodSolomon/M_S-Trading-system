// ONE-OFF, OWNER-AUTHORIZED (MC-INTEGRATION-006A, WO-106). Sends AT MOST ONE synthetic Influencer 1 daily report to the
// single authorized test recipient, through the existing Resend adapter and the approved email template.
//
//   node scripts/email-live-test.mjs --persist .wrangler/state-email-006a            dry run: render the files only
//   node scripts/email-live-test.mjs --persist .wrangler/state-email-006a --send     the single real send
//   node scripts/email-live-test.mjs --status                                        provider status of that message
//
// Safety: the recipient is fixed below and cannot be passed in; the database must be a synthetic demo copy (never
// .wrangler/state); a marker file is written BEFORE the request, so a second run, or a retry after an unclear outcome,
// is refused; the API key is read from apps/worker/.dev.vars.email-test and never printed or passed as an argument.
// Nothing here changes any Worker configuration: scheduled delivery stays mock/disabled everywhere.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadVars } from './telegram-lib.mjs';
import { renderReportEmail, resendSend } from '../apps/worker/src/reports/daily.ts';

const RECIPIENT = 'naod.solomon3@gmail.com'; // the only address the owner authorized (MC-INTEGRATION-006A)
const SUBJECT = '[TEST] M_S Trading — Daily Influencer Performance Report';
const BANNER = 'SYNTHETIC DEMONSTRATION: invented test data, not real customers, payments or influencer results. Sent once for email acceptance testing.';
const DEFAULT_FROM = 'M_S Trading test <onboarding@resend.dev>'; // Resend's shared test sender: no domain or DNS needed

const root = join(import.meta.dirname, '..');
const workerDir = join(root, 'apps', 'worker');
const marker = join(workerDir, '.wrangler', 'email-live-test.json'); // git-ignored
const outDir = join(root, 'docs', 'evidence', 'mc-integration-006a', 'email-delivery');
const { values } = parseArgs({ options: { persist: { type: 'string' }, send: { type: 'boolean', default: false }, status: { type: 'boolean', default: false } } });
const fail = (m) => {
  console.error(m);
  process.exit(2);
};
const maskedTo = RECIPIENT.replace(/^(.{6}).*(@.*)$/, '$1…$2');
const vars = () => {
  const f = join(workerDir, '.dev.vars.email-test');
  if (!existsSync(f)) fail('Missing apps/worker/.dev.vars.email-test (RESEND_API_KEY=re_...).');
  const v = loadVars(f);
  if (!/^re_[A-Za-z0-9_]{16,}$/.test(v.RESEND_API_KEY ?? '')) fail('RESEND_API_KEY in .dev.vars.email-test is missing or malformed.');
  return v;
};

if (values.status) {
  if (!existsSync(marker)) fail('No test email has been sent (no marker file).');
  const m = JSON.parse(readFileSync(marker, 'utf8'));
  if (!m.id) fail(`The send did not return a message id (state: ${m.state}). Nothing to look up.`);
  const res = await fetch(`https://api.resend.com/emails/${encodeURIComponent(m.id)}`, { headers: { authorization: `Bearer ${vars().RESEND_API_KEY}` }, signal: AbortSignal.timeout(15000) });
  const body = await res.json().catch(() => null);
  const status = { checkedAt: new Date().toISOString(), httpStatus: res.status, id: m.id, lastEvent: body?.last_event ?? null, createdAt: body?.created_at ?? null, subject: body?.subject ?? null, error: res.ok ? null : (body?.name ?? `http_${res.status}`) };
  writeFileSync(join(outDir, 'provider-status.json'), JSON.stringify(status, null, 2) + '\n');
  console.log(JSON.stringify(status, null, 2));
  process.exit(0);
}

// ---- Load the newest synthetic daily report from an isolated demo database ----
const persist = values.persist ?? fail('Pass --persist <isolated demo database>, e.g. .wrangler/state-email-006a');
if (/^(\.\/)?\.wrangler\/state\/?$/.test(persist.replace(/\\/g, '/'))) fail('Refusing the default database (.wrangler/state). Use an isolated synthetic copy.');
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const q = (sql) => {
  const out = execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local', '--persist-to', persist, '--json', '--command', sql], { cwd: workerDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
};
if (!q(`SELECT value FROM settings WHERE key = 'demo_generated_at'`).length) fail('This database was not filled by scripts/demo-data.mjs, so it is not known to be synthetic. Refusing.');
const row = q(`SELECT id, campaign_id, influencer, period_start, period_end, snapshot, status, transport FROM influencer_reports ORDER BY period_start DESC LIMIT 1`)[0] ?? fail('No daily report in this database. Run npm run demo:data against it first.');
if (row.influencer !== 'influencer1') fail('Newest report is not an Influencer 1 report. Refusing.');
const snap = JSON.parse(row.snapshot);
// Only Influencer 1's affiliate-link block may appear: no other source, no client-wide totals.
const extra = Object.keys(snap).filter((k) => !['influencerName', 'campaignName', 'periodStartDate', 'generatedAt', 'link'].includes(k));
if (extra.length) fail(`Snapshot has unexpected sections (${extra.join(', ')}). Refusing.`);
const tagged = (t) => (/synthetic/i.test(t) ? t : `${t} (SYNTHETIC)`); // the 2026-12-14 send showed the label twice
const email = renderReportEmail({ ...snap, influencerName: tagged(snap.influencerName), campaignName: tagged(snap.campaignName) }, { subject: SUBJECT, banner: BANNER });

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'test-email.html'), email.html);
writeFileSync(join(outDir, 'test-email.txt'), email.text + '\n');
writeFileSync(join(outDir, 'report-snapshot.json'), JSON.stringify({ reportId: row.id, period: { start: row.period_start, end: row.period_end }, deliveryInDemoDb: { status: row.status, transport: row.transport }, snapshot: snap }, null, 2) + '\n');
console.log(`Rendered report ${row.id} (Addis day ${snap.periodStartDate}) -> docs/evidence/mc-integration-006a/email-delivery/test-email.{html,txt}`);
if (!values.send) {
  console.log(`Dry run. Nothing sent. To send the single authorized test email to ${maskedTo}, add --send.`);
  process.exit(0);
}

// ---- The single real send ----
if (existsSync(marker)) fail(`A test email was already attempted (${marker}). Only one is authorized; not sending again.`);
const v = vars();
const from = v.EMAIL_FROM?.trim() || DEFAULT_FROM;
const idempotencyKey = `email-acceptance:${row.id}:1`;
const attemptedAt = new Date().toISOString();
writeFileSync(marker, JSON.stringify({ state: 'sending', attemptedAt, idempotencyKey }, null, 2)); // before the request: no second try
let result;
try {
  const id = await resendSend({ RESEND_API_KEY: v.RESEND_API_KEY, EMAIL_FROM: from }, { to: RECIPIENT, subject: email.subject, text: email.text, html: email.html, idempotencyKey });
  result = { state: 'accepted', id, httpOutcome: '200 with message id' };
} catch (err) {
  const permanent = err && typeof err === 'object' && 'permanent' in err ? Boolean(err.permanent) : null;
  // Not retried in any case: a transient error may still have been delivered; only the owner decides on another attempt.
  result = { state: permanent === null ? 'ambiguous' : 'failed', id: null, error: err instanceof Error ? err.message : 'unknown', permanent };
}
const record = { ...result, attemptedAt, completedAt: new Date().toISOString(), idempotencyKey, recipient: maskedTo, from: from.replace(/<.*>/, (a) => (a.includes('resend.dev') ? a : '<configured sender>')), subject: email.subject, reportId: row.id, reportDay: snap.periodStartDate, retried: false };
writeFileSync(marker, JSON.stringify(record, null, 2));
writeFileSync(join(outDir, 'send-result.json'), JSON.stringify(record, null, 2) + '\n');
console.log(JSON.stringify(record, null, 2));
process.exit(result.state === 'accepted' ? 0 : 1);

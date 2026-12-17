// MC-PAYMENT-PERFORMANCE-FINALIZATION-033: renders the 033 load and browser-bench JSON as Markdown tables (and CSV is written by the
// harness itself). Run after `npm run load:campaign -- -t 033` (LOAD_033=1) and `npm run bench:033`:
//   node tests/evidence/payment-performance-033/summarize.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const DIR = 'docs/evidence/mc-payment-performance-finalization-033/06-measurements';
const s = (x) => (x && typeof x === 'object' ? (x.n === 0 ? '-' : `${x.p50 ?? '-'} / ${x.p95 ?? '-'} / ${x.max ?? '-'}`) : x ?? '-');
const sec = (x) => (x && typeof x === 'object' && x.n ? `${Math.round(x.p50 / 1000)} / ${Math.round(x.p95 / 1000)} / ${Math.round(x.max / 1000)}` : '-');
const out = ['# 033 measurements (LOCAL, mocked services)', '', 'Generated from the JSON next to this file. Virtual times come from the simulated clock; local times are this workstation. Nothing here is a CBE, Telegram, Mistral, Cloudflare or VPS measurement.', ''];
const load = `${DIR}/load-033/results.json`;
if (existsSync(load)) {
  let r = JSON.parse(readFileSync(load, 'utf8')).results;
  // 033D re-run after migration 0018 (load-033d), replacing the earlier 033D row.
  const d = `${DIR}/load-033d/results.json`;
  if (existsSync(d)) r = [...r.filter((x) => !/^033D/.test(x.scenario ?? '')), ...JSON.parse(readFileSync(d, 'utf8')).results];
  const mix = r.filter((x) => /^033 mix|^033 burst/.test(x.scenario ?? ''));
  out.push('## Mixed providers, 100 customers and bursts (outbox 50/50, CBE retrieval mocked, every 5th CBE retrieval fails once)', '', '| Scenario | CBE / Telebirr customers | Allocated | Injected CBE failures | Telebirr paid before CBE retries | Telebirr claim→invitation p50/p95/max (virtual s) | CBE claim→invitation p50/p95/max (virtual s) | Duplicate allocations per credit | Verifying after invitation | Peak RSS MB |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const x of mix) out.push(`| ${x.scenario} | ${x.cbeCustomers} / ${x.telebirrCustomers} | ${x.allocations} | ${x.cbeRetrievalFailuresInjected} | ${x.telebirrAllocatedBeforeCbeRetries} | ${sec(x.paymentToInvitationVirtualMsTelebirr)} | ${sec(x.paymentToInvitationVirtualMsCbe)} | ${x.duplicateAllocationsPerCredit} | ${x.verifyingNoticeAfterInvitation} | ${x.peakRssMb} |`);
  const hours = r.filter((x) => /virtual minutes/.test(x.scenario ?? ''));
  out.push('', '## 3,000 registrations, 1,800 paying (30 per minute) over a simulated hour', '', '| CBE share | Paying | Allocated | Injected CBE failures | Final CBE failures | Duplicate allocations / entitlements | Statements per cron tick p50/p95/max | Local wall s | Peak RSS MB |', '|---|---|---|---|---|---|---|---|---|');
  for (const x of hours) out.push(`| ${x.cbeShare * 100}% | ${x.paying} | ${x.allocations} | ${x.cbeRetrievalFailuresInjected} | ${x.cbeMerchantTransactionsFailedFinal} | ${x.duplicateAllocationsPerCredit} / ${x.duplicateEntitlementsPerEnrollment} | ${s(x.statementsPerCronTick)} | ${x.localWallSeconds} | ${x.peakRssMb} |`);
  for (const x of r.filter((y) => /^033[DE]/.test(y.scenario ?? ''))) out.push('', `## ${x.scenario}`, '', '```json', JSON.stringify(x, null, 1), '```');
}
const bench = `${DIR}/cbe-browser-concurrency-bench.json`;
if (existsSync(bench)) {
  const b = JSON.parse(readFileSync(bench, 'utf8'));
  out.push('', '## CBE browser: per-receipt (pre-033) vs persistent pool at 1/2/4 (12 receipts at once, mock site, modeled 2 s API delay)', '', '| Configuration | Wall ms | Receipts / min | Latency incl. queue p50/p95/max ms | Browser starts | Peak contexts | Chromium extra memory MB (peak) | Node CPU ms |', '|---|---|---|---|---|---|---|---|');
  for (const x of b.rows) out.push(`| ${x.label} | ${x.wallMs} | ${x.receiptsPerMinute} | ${s(x.latencyIncludingQueueMs)} | ${x.pool?.browserStarts ?? x.receipts} | ${x.pool?.peakActive ?? 1} | ${x.chromiumPeakExtraMb} | ${x.nodeCpuMs} |`);
}
writeFileSync(`${DIR}/SUMMARY.md`, out.join('\n') + '\n');
console.log(out.join('\n'));

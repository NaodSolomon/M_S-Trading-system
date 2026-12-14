// MC-INTEGRATION-006C — interactive receipt and payment-verification QA controller (TEST-ONLY, local).
// Started by `npm run qa:interactive` (scripts/qa-interactive.mjs bundles this file). Not part of any Worker build,
// the bot, the dashboard or the landing page. See docs/runbooks/interactive-receipt-qa.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createIsolatedReader } from '../../services/receipt-processor/isolated.mjs';
import { DEFAULT_ROOT, identify, loadDataset, type Dataset, type Fixture } from './dataset.ts';
import { runScenario, type Reader, type ScenarioReport } from './harness.ts';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const settings = { lang: (opt('--lang') === 'am' ? 'am' : 'en') as 'en' | 'am', blind: flag('--blind'), realtime: flag('--realtime'), photo: flag('--photo') };
const root = resolve(opt('--dataset') ?? DEFAULT_ROOT);
type Result = { fixture: Fixture; report: ScenarioReport; expected: string; pass: boolean };
const results: Result[] = [];

const etb = (m: unknown) => (typeof m === 'number' ? `${(m / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} ETB` : '-');

function printIntegrity(ds: Dataset) {
  console.log(`\nDataset ${ds.root}`);
  for (const c of ds.checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  [${c.detail}]` : ''}`);
  console.log(`  ${ds.eligible.length} eligible inputs, ${ds.held.length} held (excluded). Integrity: ${ds.ok ? 'OK' : 'FAILED'}`);
}

function printReport(f: Fixture, r: ScenarioReport, expected: string) {
  const ex = r.extraction;
  const rows: [string, string][] = [
    ['Fixture (opaque id)', `${r.fixture} (${r.fileType}, sent as ${r.sentAs})`],
    ['Language', r.language],
    ['Required price (trusted)', etb(r.requiredPriceMinor)],
    ['Extracted provider', String(ex.provider ?? `- (${r.layers.providerClassification})`)],
    ['Extracted principal', ex.amountMinor === undefined ? '-' : etb(ex.amountMinor)],
    ['Extracted reference', String(ex.reference ?? '-')],
    ['Extracted status', String(ex.status ?? '-')],
    ['Missing / conflicting', [ex.error && `error ${ex.error}`, !ex.reference && 'reference', ex.amountMinor === undefined && 'amount', !ex.provider && 'provider', ex.conflict && 'CONFLICT', ex.uncertain && 'uncertain reference'].filter(Boolean).join(', ') || 'none'],
    ['Manual correction', r.layers.customerCorrection.join('; ') || 'none'],
    ['Claim', `${r.claim.botOutcome}${r.claim.status ? ` -> ${r.claim.status}${r.claim.reviewReason ? ` (${r.claim.reviewReason})` : ''}` : ''}`],
    ['Events scheduled / sent', `${r.events.length} / ${r.events.filter((e) => e.adapter.startsWith('sent') || e.adapter.startsWith('replayed')).length}${r.events.map((e) => `\n      t+${e.offsetSeconds}s ${e.origin}: ${e.adapter}${e.backend ? ` -> ${e.backend}` : ''}`).join('')}`],
    ['Mock ledger', r.ledgerTimeline.map((l) => `${typeof l.atSeconds === 'number' ? `t+${l.atSeconds}s` : l.atSeconds} ${l.state}`).join('; ')],
    ['Reviewer decisions', r.decisions.map((d) => `${typeof d.atSeconds === 'number' ? `t+${d.atSeconds}s` : d.atSeconds} ${d.decision}/${d.reason}${d.action !== 'none' ? ` [${d.action}]` : ''}`).join('; ')],
    ['Test entitlement', r.testEntitlement],
    ['Actual decision', r.actual],
    ['Expected', expected],
    ['Result', r.actual === expected ? 'PASS' : 'FAIL'],
    ['Duration', `${r.durationMs} ms total, reader ${r.extraction.readerMs ?? '-'} ms`],
  ];
  console.log('\n' + rows.map(([k, v]) => `  ${k.padEnd(26)} ${v}`).join('\n'));
  void f;
}

async function runOne(ds: Dataset, reader: Reader, f: Fixture, bytesOverride?: { bytes: Uint8Array; type: 'png' | 'pdf' | 'jpeg' }) {
  const expected = f.run.family_payload.expected;
  console.log(`\n=== Scenario ${f.id} (${f.type})${settings.blind ? ' [blind]' : `: ${f.run.case_id} ${f.run.format} — expected ${expected}`} — ${settings.lang}`);
  const report = await runScenario(ds.manifest, f.run, {
    lang: settings.lang,
    reader,
    bytes: bytesOverride?.bytes ?? new Uint8Array(readFileSync(f.path)),
    fileType: bytesOverride?.type ?? f.type,
    sendAs: settings.photo ? 'photo' : 'document',
    realtime: settings.realtime,
    log: (l) => console.log(l),
  });
  printReport(f, report, expected);
  const r = { fixture: f, report, expected, pass: report.actual === expected };
  results.push(r);
  return r;
}

function exportReport(out?: string) {
  const dir = join(root, 'reports');
  mkdirSync(dir, { recursive: true });
  const file = out ?? join(dir, `qa-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  // Restricted report: it carries the expected labels and run ids, so it stays in private-qa/ (git-ignored).
  writeFileSync(file, JSON.stringify({ restricted: true, generatedAt: new Date().toISOString(), settings, results: results.map((r) => ({ run_id: r.fixture.run.run_id, case_id: r.fixture.run.case_id, expected: r.expected, pass: r.pass, ...r.report })) }, null, 2));
  console.log(`\nRestricted report written: ${file}`);
  const ev = opt('--evidence');
  if (ev) {
    // Shareable summary: opaque ids and observed results only (no run ids, case ids or expected labels).
    mkdirSync(ev, { recursive: true });
    const lines = results.map((r) => {
      const x = r.report;
      return `| ${x.fixture} | ${x.fileType} | ${x.language} | ${etb(x.requiredPriceMinor)} | ${x.layers.providerClassification.split(' (')[0]} | ${x.extraction.amountMinor === undefined ? '-' : etb(x.extraction.amountMinor)} | ${x.layers.referenceExtraction} | ${x.extraction.status ?? '-'} | ${x.layers.customerCorrection.join('; ') || 'none'} | ${x.events.length}/${x.events.filter((e) => e.backend?.startsWith('200')).length} | ${x.claim.status ?? 'no claim'} | ${x.actual} | ${x.grants} | ${r.pass ? 'PASS' : 'FAIL'} | ${x.extraction.readerMs ?? '-'} |`;
    });
    writeFileSync(
      join(ev, `scenario-results-${settings.lang}.md`),
      `# Interactive receipt QA — scenario results (${settings.lang})\n\nFictional fixtures in an isolated in-memory Worker with mock Telegram; not genuine payment verification. Expected labels stay in the restricted report.\n\n| Fixture | Type | Lang | Price | Provider | Principal | Reference | Status | Customer correction | Events sched/accepted | Claim end state | Actual decision | Grants | Result | Reader ms |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n${lines.join('\n')}\n\n${results.filter((r) => r.pass).length}/${results.length} scenarios matched the restricted expected outcome.\n`,
    );
    writeFileSync(join(ev, `transcripts-${settings.lang}.json`), JSON.stringify(results.map((r) => ({ fixture: r.report.fixture, actual: r.report.actual, transcript: r.report.transcript })), null, 2));
    console.log(`Shareable summary written to ${ev}`);
  }
}

async function main() {
  const ds = loadDataset(root);
  printIntegrity(ds);
  if (flag('--verify')) process.exit(ds.ok ? 0 : 1);
  if (!ds.ok) {
    console.error('\nIntegrity failed: no scenario runs until the dataset matches its manifest.');
    process.exit(1);
  }
  const isolated = createIsolatedReader({});
  const reader = isolated as unknown as Reader;
  try {
    const fileArg = opt('--file');
    const idArg = opt('--fixture');
    if (flag('--all')) {
      for (const f of ds.eligible) await runOne(ds, reader, f);
    } else if (idArg || fileArg) {
      const bytes = fileArg ? new Uint8Array(readFileSync(fileArg)) : undefined;
      const sel = identify(ds, idArg ? { id: idArg } : { bytes });
      if ('refused' in sel) {
        console.log(`\nNo scenario: ${sel.refused}. Nothing is scheduled; reading the file for extraction only.`);
        if (bytes) console.log(JSON.stringify(await reader.read(bytes), null, 2));
      } else {
        const type = fileArg ? (/\.pdf$/i.test(fileArg) ? 'pdf' : /\.jpe?g$/i.test(fileArg) ? 'jpeg' : 'png') : sel.fixture.type;
        await runOne(ds, reader, sel.fixture, bytes ? { bytes, type } : undefined);
      }
    } else await menu(ds, reader);
    if (results.length) {
      console.log(`\n${results.filter((r) => r.pass).length}/${results.length} scenarios matched the expected outcome.`);
      exportReport(opt('--report'));
    }
  } finally {
    await isolated.close();
  }
}

async function menu(ds: Dataset, reader: Reader) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const help = () =>
    console.log(
      `\nEligible inputs (opaque ids):\n${ds.eligible.map((f, i) => `  ${String(i + 1).padStart(2)}. ${f.id}  ${f.type}`).join('\n')}\n\n` +
        `  <number or id>  run that scenario (fresh isolated state every time)\n  f <path>        run the file at <path> (identified by SHA-256; unknown files get extraction only)\n` +
        `  c <id> <path>   run scenario <id> with a Telegram-compressed copy at <path> (sent as a photo)\n  l               language: ${settings.lang}   b  blind: ${settings.blind}   r  realtime offsets: ${settings.realtime}\n` +
        `  e               export report       q  quit (exports if anything ran)`,
    );
  help();
  for (;;) {
    const line = (await rl.question('\nqa> ')).trim();
    const [cmd, a1, a2] = line.split(/\s+/);
    if (!cmd) continue;
    if (cmd === 'q') break;
    else if (cmd === 'l') settings.lang = settings.lang === 'en' ? 'am' : 'en';
    else if (cmd === 'b') settings.blind = !settings.blind;
    else if (cmd === 'r') settings.realtime = !settings.realtime;
    else if (cmd === 'e') exportReport();
    else if (cmd === 'f' && a1) {
      const bytes = new Uint8Array(readFileSync(a1));
      const sel = identify(ds, { bytes });
      if ('refused' in sel) console.log(`No scenario: ${sel.refused}.\n${JSON.stringify(await reader.read(bytes), null, 2)}`);
      else await runOne(ds, reader, sel.fixture, { bytes, type: /\.pdf$/i.test(a1) ? 'pdf' : /\.jpe?g$/i.test(a1) ? 'jpeg' : 'png' });
    } else if (cmd === 'c' && a1 && a2) {
      const sel = identify(ds, { id: a1 });
      if ('refused' in sel) console.log(`No scenario: ${sel.refused}.`);
      else {
        const photo = settings.photo;
        settings.photo = true;
        await runOne(ds, reader, sel.fixture, { bytes: new Uint8Array(readFileSync(a2)), type: /\.png$/i.test(a2) ? 'png' : 'jpeg' });
        settings.photo = photo;
      }
    } else {
      const f = /^\d+$/.test(cmd) ? ds.eligible[Number(cmd) - 1] : undefined;
      const sel = f ? { fixture: f } : identify(ds, { id: cmd });
      if ('refused' in sel) console.log(`No scenario: ${sel.refused}. Type a number, an id from the list, or q.`);
      else await runOne(ds, reader, sel.fixture);
    }
    if (['l', 'b', 'r'].includes(cmd)) help();
  }
  rl.close();
}

await main();

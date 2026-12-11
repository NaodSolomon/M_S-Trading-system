// Controlled sync-recovery measurement on the emulator (synthetic data only).
// Usage: node scripts/android-recovery-test.mjs <backend|network|none> <outageSeconds> [label]
//   backend: blocks 10.0.2.2:8787 inside the emulator (iptables, needs `adb root`); the host Worker keeps running.
//   network: turns emulator Wi-Fi and mobile data off.
//   none:    no outage (normal sync latency).
// All times are reported on the HOST clock; device logcat times are shifted by a measured offset.
// Appends one JSON line per run to docs/evidence/mc-integration-003/recovery-runs.jsonl.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const [mode = 'none', outageArg = '0', label = ''] = process.argv.slice(2);
const SERIAL = process.env.ANDROID_SERIAL ?? 'emulator-5554';
const PKG = 'et.masterclass.receiver';
const D1_DIR = 'apps/worker/.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
const OUT = 'docs/evidence/mc-integration-003/recovery-runs.jsonl';
const BLOCK = ['OUTPUT', '-d', '10.0.2.2', '-p', 'tcp', '--dport', '8787', '-j', 'REJECT', '--reject-with', 'tcp-reset'];
if (!['backend', 'network', 'none'].includes(mode)) throw new Error('mode must be backend|network|none');

const adb = (...args) => execFileSync('adb', ['-s', SERIAL, ...args], { encoding: 'utf8' });
const sh = (cmd) => adb('shell', cmd);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms) => new Date(ms).toISOString();

function deviceOffsetMs() {
  const before = Date.now();
  const dev = Number(sh('date +%s%N').trim()) / 1e6;
  const after = Date.now();
  return dev - (before + after) / 2; // device - host
}

const outage = {
  down() {
    if (mode === 'backend') sh(`iptables -I ${BLOCK.join(' ')}`);
    if (mode === 'network') sh('svc wifi disable; svc data disable');
  },
  up() {
    if (mode === 'backend') sh(`while iptables -D ${BLOCK.join(' ')} 2>/dev/null; do :; done`);
    if (mode === 'network') sh('svc wifi enable; svc data enable');
  },
};

const dbFile = readdirSync(D1_DIR).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
const db = new DatabaseSync(`${D1_DIR}/${dbFile}`, { readOnly: true });
const credit = (ref) => db.prepare('SELECT received_at, amount_minor, device_id FROM incoming_credits WHERE provider = ? AND reference_norm = ?').get('cbe', ref);

const ref = `FTRC${Date.now().toString().slice(-8)}`;
const outageMs = Number(outageArg) * 1000;
const t = {};
const restore = () => {
  try {
    outage.up();
  } catch {
    /* best effort */
  }
};
process.on('SIGINT', () => {
  restore();
  process.exit(130);
});

try {
  const offset = deviceOffsetMs();
  t.start = Date.now();
  if (mode !== 'none') {
    outage.down();
    t.outageStart = Date.now();
    await sleep(2000);
  }
  adb('emu', 'sms', 'send', 'SYN-CBE', `SYNTHETIC CBE: Account ****1234 credited with ETB 3,300.00 from ****9876. Ref ${ref}.`);
  t.smsSent = Date.now();
  if (mode !== 'none') {
    await sleep(Math.max(0, t.outageStart + outageMs - Date.now()));
    outage.up();
    t.outageEnd = Date.now();
  }
  let row;
  const deadline = Date.now() + 20 * 60_000;
  while (!(row = credit(ref)) && Date.now() < deadline) await sleep(500);
  t.accepted = row ? Date.parse(row.received_at) : null;
  await sleep(3000); // let WorkManager log the final attempt result

  // WorkManager logs one INFO line per finished attempt of our worker; shift device epoch to host time.
  // New app (MC-INTEGRATION-003) logs every attempt under tag McSync; older builds only have WorkManager result lines.
  const lines = adb('logcat', '-d', '-v', 'epoch', '-s', 'McSync:I', 'WM-WorkerWrapper:I').split(/\r?\n/);
  const at = (l) => Math.round(Number(l.trim().split(/\s+/)[0]) * 1000 - offset);
  const mc = lines.filter((l) => / McSync\s*: /.test(l)).map((l) => ({ at: at(l), result: / McSync\s*: (.*)$/.exec(l)[1].trim() }));
  const wm = lines
    .filter((l) => l.includes(`${PKG}.SyncWorker`) && /Worker result (\w+)/.test(l))
    .map((l) => ({ at: at(l), result: /Worker result (\w+)/.exec(l)[1] }));
  const attempts = (mc.length ? mc : wm).filter((a) => a.at >= t.start - 1000);

  const after = (ms) => attempts.find((a) => a.at >= ms && !/^(ok|failed)/.test(a.result));
  const result = {
    label,
    mode,
    outageSeconds: Number(outageArg),
    ref,
    deviceOffsetMs: Math.round(offset),
    smsSent: iso(t.smsSent),
    outageStart: t.outageStart ? iso(t.outageStart) : null,
    firstFailedAttempt: attempts.find((a) => /RETRY|FAILURE|^failed/.test(a.result)) ? iso(attempts.find((a) => /RETRY|FAILURE|^failed/.test(a.result)).at) : null,
    outageEnd: t.outageEnd ? iso(t.outageEnd) : null,
    nextAttemptAfterRecovery: t.outageEnd && after(t.outageEnd) ? iso(after(t.outageEnd).at) : null,
    accepted: t.accepted ? iso(t.accepted) : null,
    amountMinor: row?.amount_minor ?? null,
    device: row?.device_id ?? null,
    recoveryLatencySeconds: t.accepted && t.outageEnd ? (t.accepted - t.outageEnd) / 1000 : null,
    smsToAcceptedSeconds: t.accepted ? (t.accepted - t.smsSent) / 1000 : null,
    attempts: attempts.map((a) => `${iso(a.at)} ${a.result}`),
  };
  appendFileSync(OUT, JSON.stringify(result) + '\n');
  console.log(JSON.stringify(result, null, 2));
} finally {
  restore();
}

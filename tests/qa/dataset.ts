// MC-INTEGRATION-006C — restricted QA dataset loader and integrity checks (TEST-ONLY, runs outside the Worker).
// The dataset lives in private-qa/ (git-ignored). Fixture bytes are only read, never modified or renamed.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { qaReference, type QaManifest, type QaRun } from './policy.ts';

export const DEFAULT_ROOT = resolve('private-qa', 'ms-trading-v3');
const MANIFEST = join('restricted', 'test_data_with_sha256.json');
const AUDIT = join('restricted', 'fixture_audit.csv');

export interface Fixture {
  /** Opaque identifier shown to the operator: the first 8 hex digits of the fictional file's UUID name. */
  id: string;
  file: string;
  path: string;
  type: 'png' | 'pdf';
  bytes: number;
  sha256: string;
  run: QaRun;
}
export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
export interface Dataset {
  root: string;
  manifest: QaManifest;
  checks: Check[];
  ok: boolean;
  eligible: Fixture[];
  held: Fixture[];
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const magic = (b: Uint8Array) => (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? 'png' : b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 ? 'pdf' : null);
const listFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile()) : []);

/** Loads the manifest and recomputes every hash. Throws only when the manifest itself is missing or unreadable. */
export function loadDataset(root = DEFAULT_ROOT): Dataset {
  const manifest = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8')) as QaManifest;
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail = '') => checks.push({ name, ok, detail });
  const runs = manifest.runs;
  const inputs = listFiles(join(root, 'inputs'));
  const hold = listFiles(join(root, 'hold'));

  check('manifest has 20 entries', runs.length === 20, `${runs.length}`);
  check('run ids and file names are unique', new Set(runs.map((r) => r.run_id)).size === runs.length && new Set(runs.map((r) => r.filename)).size === runs.length);
  const ext = (f: string) => f.slice(f.lastIndexOf('.') + 1).toLowerCase();
  check('inputs/: 19 files (12 PNG, 7 PDF)', inputs.length === 19 && inputs.filter((f) => ext(f) === 'png').length === 12 && inputs.filter((f) => ext(f) === 'pdf').length === 7, `${inputs.length}`);
  check('hold/: 1 PNG', hold.length === 1 && ext(hold[0]!) === 'png', hold.join(','));
  check('no file outside the manifest', [...inputs, ...hold].every((f) => runs.some((r) => r.filename === f)));
  check('held file is not also an input', hold.every((f) => !inputs.includes(f)));

  const eligible: Fixture[] = [];
  const held: Fixture[] = [];
  const hashes = new Set<string>();
  let hashOk = 0;
  let typeOk = 0;
  for (const run of runs) {
    const where = inputs.includes(run.filename) ? 'inputs' : hold.includes(run.filename) ? 'hold' : null;
    if (!where) {
      check(`file present: ${run.filename.slice(0, 8)}`, false, 'missing');
      continue;
    }
    const path = join(root, where, run.filename);
    const b = new Uint8Array(readFileSync(path));
    const h = sha(b);
    hashes.add(h);
    if (run.sha256 === h) hashOk++;
    const type = magic(b);
    if (type && type === ext(run.filename)) typeOk++;
    const f: Fixture = { id: run.filename.slice(0, 8), file: run.filename, path, type: (type ?? 'png') as 'png' | 'pdf', bytes: b.length, sha256: h, run };
    (where === 'inputs' ? eligible : held).push(f);
  }
  check('all 20 SHA-256 hashes match the manifest (recomputed)', hashOk === runs.length, `${hashOk}/${runs.length}`);
  check('all 20 hashes are distinct', hashes.size === runs.length, `${hashes.size}`);
  check('file contents match their extension (magic bytes)', typeOk === runs.length, `${typeOk}/${runs.length}`);
  check('opaque ids are unique', new Set([...eligible, ...held].map((f) => f.id)).size === eligible.length + held.length);

  if (existsSync(join(root, AUDIT))) {
    const rows = readFileSync(join(root, AUDIT), 'utf8').trim().split(/\r?\n/).slice(1);
    const cells = (row: string) => [...row.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1]!.replace(/^"|"$/g, '').replace(/""/g, '"'));
    const audit = new Map(rows.map(cells).map((c) => [c[4]!, { sha: c[6]!, status: c[15]! }]));
    check('audit CSV agrees with recomputed hashes', [...eligible, ...held].every((f) => audit.get(f.file)?.sha === f.sha256));
    check('audit CSV marks exactly the held file HOLD', [...audit.values()].filter((a) => a.status === 'HOLD').length === 1 && held.every((f) => audit.get(f.file)?.status === 'HOLD'));
  } else check('audit CSV present', false, AUDIT);

  // The harness's reference encoding (hyphens removed) must stay collision-free and valid for every reference used.
  const refs = new Set<string>();
  for (const r of runs) for (const raw of [r.family_payload.document.reference, ...r.family_payload.incoming_events.map((e) => /\| Ref (\S+) \|/.exec(e.raw_sms)?.[1] ?? '')]) refs.add(raw);
  const encoded = [...refs].map(qaReference);
  check('QA reference encoding is valid and collision-free', encoded.every(Boolean) && new Set(encoded).size === refs.size, `${refs.size} references`);

  eligible.sort((a, b) => a.id.localeCompare(b.id));
  return { root, manifest, checks, ok: checks.every((c) => c.ok), eligible, held };
}

/** Selects a scenario by opaque id, by run-independent file hash, or not at all (unknown/modified/held files). */
export function identify(ds: Dataset, q: { id?: string; bytes?: Uint8Array }): { fixture: Fixture } | { refused: string } {
  if (q.id) {
    const id = q.id.toLowerCase();
    const f = ds.eligible.find((x) => x.id === id);
    if (f) return { fixture: f };
    return { refused: ds.held.some((x) => x.id === id) ? 'held fixture: excluded from the baseline campaign' : 'unknown fixture id' };
  }
  if (q.bytes) {
    const h = sha(q.bytes);
    const f = ds.eligible.find((x) => x.sha256 === h);
    if (f) return { fixture: f };
    return { refused: ds.held.some((x) => x.sha256 === h) ? 'held fixture: excluded from the baseline campaign' : 'unknown or modified file: no scenario, no events, no ledger' };
  }
  return { refused: 'nothing selected' };
}

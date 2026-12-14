// node tests/bench/container/dump-stress.mjs <dir> : writes the 20 synthetic set-S stress receipts for container/run.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stressDocs } from '../stress.mjs';
const dir = process.argv[2] ?? 'tests/bench/results/container-fx';
mkdirSync(dir, { recursive: true });
for (const d of await stressDocs()) writeFileSync(join(dir, `${d.id}.${d.kind === 'pdf' ? 'pdf' : d.bytes[0] === 0xff ? 'jpg' : 'png'}`), d.bytes);
console.log(`wrote ${dir}`);

// Regenerates apps/worker/src/telegram/about.ts from the founder's About document (007C WO-218). The Worker cannot
// read files at runtime, so the text is bundled; the unit test fails when the document and the module differ.
//   node scripts/about-content.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const src = new URL('../docs/content/masterclass-about.txt', import.meta.url);
const out = new URL('../apps/worker/src/telegram/about.ts', import.meta.url);
export const normalizeAbout = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n+$/, '');

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const text = normalizeAbout(readFileSync(src, 'utf8'));
  writeFileSync(
    out,
    `// GENERATED from docs/content/masterclass-about.txt (founder-supplied, 007C WO-218). Do not edit here: edit the\n` +
      `// document, then run: node scripts/about-content.mjs. tests/unit/about-content.test.ts fails when the two differ.\n` +
      `// One bilingual text for every customer, whichever language they chose; only the buttons around it are localized.\n` +
      `export const ABOUT_TEXT = ${JSON.stringify(text)};\n`,
  );
  console.log(`about.ts written: ${[...text].length} characters`);
}

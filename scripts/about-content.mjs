// Regenerates apps/worker/src/telegram/about.ts from the two authoritative About documents (MC-TELEGRAM-FINAL-001):
//   docs/content/masterclass/about.am.txt  original client-provided Amharic master copy (required)
//   docs/content/masterclass/about.en.txt  founder-approved English master copy (optional until supplied)
// The Worker cannot read files at runtime, so the texts are bundled verbatim (only a BOM, CRLF line endings and
// trailing newlines are normalized); tests/unit/about-content.test.ts fails when a document and the module differ.
//   node scripts/about-content.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../docs/content/masterclass/', import.meta.url);
const out = new URL('../apps/worker/src/telegram/about.ts', import.meta.url);
export const normalizeAbout = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
/** The master copy for a language, or null when it has not been supplied (never an invented replacement). */
export const readAbout = (lang) => {
  const f = new URL(`about.${lang}.txt`, dir);
  if (!existsSync(f)) return null;
  const text = normalizeAbout(readFileSync(f, 'utf8'));
  if (!text.trim()) throw new Error(`about.${lang}.txt is empty`);
  if (text.includes('\uFFFD')) throw new Error(`about.${lang}.txt contains U+FFFD: it was not saved as UTF-8`);
  return text;
};

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const am = readAbout('am');
  if (!am) throw new Error('docs/content/masterclass/about.am.txt is required');
  const en = readAbout('en');
  writeFileSync(
    out,
    `// GENERATED from docs/content/masterclass/about.{en,am}.txt. Do not edit here: edit the documents, then run\n` +
      `// node scripts/about-content.mjs. tests/unit/about-content.test.ts fails when a document and this module differ.\n` +
      `// en is null until the founder-approved English master copy is supplied; English customers then see the Amharic\n` +
      `// master copy, as before (007C D-74), never a translation.\n` +
      `export const ABOUT: { readonly en: string | null; readonly am: string } = {\n` +
      `  en: ${JSON.stringify(en)},\n` +
      `  am: ${JSON.stringify(am)},\n` +
      `};\n`,
  );
  console.log(`about.ts written: am ${[...am].length} characters; en ${en ? `${[...en].length} characters` : 'NOT SUPPLIED (blocked)'}`);
}

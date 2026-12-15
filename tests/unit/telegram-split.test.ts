// TG-WO-004 / TG-WO-015: long Telegram messages are split, never truncated, at natural boundaries, without breaking
// HTML tags, entities, emoji or Amharic grapheme clusters.
import { describe, expect, it } from 'vitest';
import { PART_LIMIT, splitMessage, visibleLength } from '../../apps/worker/src/telegram/split.ts';

const squash = (s: string) => s.replace(/\s/g, '');
const graphemes = (s: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);

describe('splitMessage', () => {
  it('leaves a message within the limit untouched', () => {
    const text = '<b>M_S Trading</b>\n\nእንኳን በደህና መጡ! 🚀 Fee: 3,300 ETB &amp; more';
    expect(splitMessage(text)).toEqual([text]);
  });

  it('counts what Telegram counts: tags 0, entities 1, emoji in UTF-16 units', () => {
    expect(visibleLength('<b>ab</b>')).toBe(2);
    expect(visibleLength('a &amp; b')).toBe(5);
    expect(visibleLength('🚀')).toBe(2);
    expect(visibleLength('ሰላም')).toBe(3);
  });

  it('cuts at paragraph boundaries first and keeps order and every character', () => {
    const paras = Array.from({ length: 12 }, (_, i) => `${i + 1}. ${'ሀ'.repeat(600)} 💵`);
    const text = paras.join('\n\n');
    const parts = splitMessage(text);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(visibleLength(p)).toBeLessThanOrEqual(PART_LIMIT);
    expect(parts.join('\n\n')).toBe(text); // blank lines were the only cuts
    for (const p of parts) expect(p).toMatch(/^\d+\. /); // every part starts on a paragraph
  });

  it('falls back to lines, then spaces, inside an oversized paragraph', () => {
    const line = 'word '.repeat(300).trim(); // 1499 chars
    const text = [line, line, line, line].join('\n');
    const parts = splitMessage(text, 3100);
    expect(parts).toHaveLength(2);
    expect(parts.join('\n')).toBe(text);
    const words = 'ሀሁሂ '.repeat(2000).trim();
    const byWord = splitMessage(words, 1000);
    expect(byWord.length).toBeGreaterThan(1);
    for (const p of byWord) expect(p.startsWith('ሀሁሂ') && p.endsWith('ሀሁሂ')).toBe(true); // never mid-word
    expect(squash(byWord.join(''))).toBe(squash(words));
  });

  it('never splits an emoji, a combined grapheme, an HTML entity or a tag', () => {
    const family = '👨‍👩‍👧‍👦'; // one grapheme, 11 UTF-16 units
    const text = `${family}&amp;<b>x</b>`.repeat(400); // no whitespace at all: only atom boundaries
    const parts = splitMessage(text, 997);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p).not.toMatch(/&[a-z]*$/); // no dangling entity start
      expect(p).not.toMatch(/^[a-z]*;/);
      expect(p).not.toMatch(/<[^>]*$/); // no half tag
      expect(graphemes(p)[0] === family || p.startsWith('&amp;') || p.startsWith('<b>')).toBe(true);
      expect((p.match(/<b>/g) ?? []).length).toBe((p.match(/<\/b>/g) ?? []).length); // bold spans stay whole
      expect(visibleLength(p)).toBeLessThanOrEqual(997);
    }
    expect(parts.join('')).toBe(text);
  });

  it('does not cut inside a bold span when a boundary outside it fits', () => {
    const text = `${'a '.repeat(40)}<b>${'b '.repeat(40)}</b>`;
    const parts = splitMessage(text, 100);
    for (const p of parts) expect((p.match(/<b>/g) ?? []).length).toBe((p.match(/<\/b>/g) ?? []).length);
    expect(squash(parts.join(''))).toBe(squash(text));
  });

  it('keeps usernames, currency, punctuation and consecutive line breaks intact', () => {
    const text = `@M_STRADING_MASTERCLASS\n\n\n💰500,000 ሺህ Birr — “A” እስከ “Z”; 250$ → 30,000$`;
    expect(splitMessage(text)).toEqual([text]);
  });
});

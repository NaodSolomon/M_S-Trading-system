// 007C WO-218: the bundled About text is exactly the founder's document, fits one Telegram message, and is shown
// unchanged to English and Amharic customers.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ABOUT_TEXT } from '../../apps/worker/src/telegram/about.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
// @ts-expect-error plain .mjs script without types
import { normalizeAbout } from '../../scripts/about-content.mjs';

const doc = readFileSync(join(import.meta.dirname, '..', '..', 'docs', 'content', 'masterclass-about.txt'), 'utf8');

describe('shared bilingual About (WO-218)', () => {
  it('is byte-for-byte the founder document (line endings normalized); regenerate with node scripts/about-content.mjs', () => {
    expect(ABOUT_TEXT).toBe(normalizeAbout(doc));
    expect(ABOUT_TEXT.startsWith('✨2027 The Elite Circle Masterclass\n')).toBe(true);
  });

  it('renders the same text in both languages, HTML-escaped, within the 4096-unit Telegram limit', () => {
    const nl = ABOUT_TEXT.indexOf('\n');
    const vars = { masterclass_title: ABOUT_TEXT.slice(0, nl), course_description: ABOUT_TEXT.slice(nl).trim() };
    const en = t('en', 'about', vars);
    expect(t('am', 'about', vars)).toBe(en);
    expect(en).toContain('Demo &amp; Real Account Competition'); // '&' escaped for Telegram HTML
    expect(en).toContain('Demo account challenge'); // the Demo Account Challenge is a real feature: never cleaned out
    expect(en.length).toBeLessThan(4096);
  });
});

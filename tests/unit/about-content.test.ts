// About content (007C WO-218, MC-TELEGRAM-FINAL-001 TG-WO-001..004): the bundled texts are exactly the authoritative
// documents, rendered in the customer's language, HTML-escaped, and never cut off.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ABOUT } from '../../apps/worker/src/telegram/about.ts';
import { aboutText } from '../../apps/worker/src/telegram/customer.ts';
import { splitMessage, TELEGRAM_TEXT_LIMIT, visibleLength } from '../../apps/worker/src/telegram/split.ts';
// @ts-expect-error plain .mjs script without types
import { normalizeAbout, readAbout } from '../../scripts/about-content.mjs';

const dir = join(import.meta.dirname, '..', '..', 'docs', 'content', 'masterclass');
const am = readFileSync(join(dir, 'about.am.txt'), 'utf8');

describe('About master copies', () => {
  it('Amharic is byte-for-byte the client document (line endings normalized); regenerate with node scripts/about-content.mjs', () => {
    expect(ABOUT.am).toBe(normalizeAbout(am));
    expect(ABOUT.am.startsWith('✨2027 The Elite Circle Masterclass\n')).toBe(true);
    expect(ABOUT.am).not.toContain('\uFFFD'); // no mojibake / replacement characters
    expect(ABOUT.am).toContain('@M_STrading_MASTERCLASS'); // the Grade 12 contact is part of the copy, untouched
  });

  it('English is exactly the founder document when supplied, and null (blocked) until then: nothing is invented', () => {
    expect(ABOUT.en).toBe(readAbout('en'));
  });
});

describe('About rendering', () => {
  it('uses the saved language; English falls back to the Amharic master copy until the English one exists', () => {
    const en = aboutText('en');
    const amText = aboutText('am');
    if (ABOUT.en === null) expect(en).toBe(amText);
    else expect(en).toContain(ABOUT.en.slice(0, ABOUT.en.indexOf('\n')));
    expect(amText.startsWith('<b>✨2027 The Elite Circle Masterclass</b>\n\n')).toBe(true);
  });

  it('is HTML-escaped and keeps every word, emoji and the Demo account challenge', () => {
    const text = aboutText('am');
    expect(text).toContain('Demo &amp; Real Account Competition'); // '&' escaped for Telegram HTML
    expect(text).toContain('Demo account challenge'); // the Demo Account Challenge is a real feature: never cleaned out
    for (const s of ['💵100,000ሺህ💵', '1,000,000 Birr', 'i Phone 18 Pro Max 📱', '250$ ወደ 30,000$', 'let’s goooooooooooo 🚀']) expect(text).toContain(s);
  });

  it('every part fits one Telegram message and the parts add up to the whole text, in order', () => {
    for (const lang of ['en', 'am'] as const) {
      const text = aboutText(lang);
      const parts = splitMessage(text);
      for (const p of parts) expect(visibleLength(p)).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
      expect(parts.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
    }
    // Today's Amharic copy still fits one message, as on staging.
    expect(splitMessage(aboutText('am'))).toHaveLength(1);
  });
});

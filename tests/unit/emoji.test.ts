// MC-FINAL-CONFIG-001 WO-13/14: palette, custom-emoji rendering, safe fallback, id extraction.
import { describe, expect, it } from 'vitest';
import { BUTTON_EMOJI, buttonIcon, hasCustomEmoji, PALETTE, withCustomEmoji } from '../../apps/worker/src/telegram/emoji.ts';
// @ts-expect-error plain .mjs script without types
import { extract } from '../../scripts/custom-emoji-ids.mjs';

describe('custom emoji mapping', () => {
  it('without verified ids nothing changes (standard Unicode)', () => {
    expect(hasCustomEmoji()).toBe(false);
    expect(withCustomEmoji('🎟 Fee <b>3,000</b>')).toBe('🎟 Fee <b>3,000</b>');
    expect(buttonIcon('register')).toEqual({});
  });
  it('wraps mapped emoji with tg-emoji outside tags only, keeps the Unicode fallback inside, ignores malformed ids', () => {
    const map = { '🎟': '5368324170671202286', '✏️': 'not-an-id', '⚠️': '5368324170671202287' };
    expect(withCustomEmoji('🎟 <a href="https://t.me/x">⚠️ @x</a> ✏️', map)).toBe('<tg-emoji emoji-id="5368324170671202286">🎟</tg-emoji> <a href="https://t.me/x"><tg-emoji emoji-id="5368324170671202287">⚠️</tg-emoji> @x</a> ✏️');
    expect(buttonIcon('register', map)).toEqual({ icon_custom_emoji_id: '5368324170671202286' });
    expect(buttonIcon('about', map)).toEqual({});
  });
  it('every button emoji is in the founder palette', () => {
    for (const e of Object.values(BUTTON_EMOJI)) expect(PALETTE).toContain(e);
  });
});

describe('id extraction (owner-operated, offline)', () => {
  it('reads a Telegram Desktop export and a Bot API message', () => {
    const exp = { messages: [{ text_entities: [{ type: 'custom_emoji', text: '🎟', document_id: '5368324170671202286' }, { type: 'plain', text: 'x' }] }] };
    expect([...extract(exp)]).toEqual([['🎟', '5368324170671202286']]);
    const api = { message: { text: 'a ⚡ b', entities: [{ type: 'custom_emoji', offset: 2, length: 1, custom_emoji_id: '5368324170671202999' }] } };
    expect([...extract(api)]).toEqual([['⚡', '5368324170671202999']]);
    expect(extract({ text: 'none' }).size).toBe(0);
  });
});

// Founder-approved emoji palette (MC-FINAL-CONFIG-001 WO-13) and the optional Telegram custom-emoji upgrade (WO-14).
// Messages always carry the standard Unicode emoji. Where the founder has supplied a VERIFIED custom emoji id for a palette
// emoji, it is added to CUSTOM_EMOJI below and sendReply renders <tg-emoji emoji-id="..">🎟</tg-emoji> (the Unicode emoji
// stays inside as Telegram's own fallback) and the matching button icon. Never invent an id: scripts/custom-emoji-ids.mjs
// extracts the real ones from a Telegram message or export. A rejected custom emoji is retried once as plain Unicode.
export const PALETTE = ['⚡', '➡️', '⬇️', '🎟', '🔝', '🗓', '✔️', '💰', '🎁', '💵', '👑', '🖥', '💻', '✏️', '🚩', '🎉', '⌛', '🆓', '✨', '🔗', '💸', '🕯', '📉', '🔼', '⚠️', '🚨', '📍', '✉️', '🎰'] as const;

/** palette emoji -> verified Telegram custom emoji id (digits). Empty until the client's ids are imported. */
export const CUSTOM_EMOJI: Record<string, string> = {};

/** Button key -> the palette emoji used as its icon once that emoji has a custom id (button text stays plain). */
export const BUTTON_EMOJI: Record<string, string> = { register: '🎟', about: '✨', support: '✉️', payinfo: '💸', receipt: '✏️', status: '⌛', community: '👑', join: '🎉', menu: '📍' };

const ID = /^\d{5,25}$/;
const customId = (emoji: string | undefined, map: Record<string, string>) => (emoji && ID.test(map[emoji] ?? '') ? map[emoji] : undefined);
export const hasCustomEmoji = (map: Record<string, string> = CUSTOM_EMOJI) => Object.keys(map).some((e) => customId(e, map));

/** Telegram HTML with each mapped palette emoji (outside tags) wrapped in tg-emoji; text without ids is returned unchanged. */
export function withCustomEmoji(html: string, map: Record<string, string> = CUSTOM_EMOJI): string {
  const usable = PALETTE.filter((e) => customId(e, map)).sort((a, b) => b.length - a.length);
  if (!usable.length) return html;
  const re = new RegExp(usable.map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  return html
    .split(/(<[^>]*>)/)
    .map((seg) => (seg.startsWith('<') ? seg : seg.replace(re, (e) => `<tg-emoji emoji-id="${customId(e, map)}">${e}</tg-emoji>`)))
    .join('');
}

/** Extra inline-button field for a button key, when its emoji has a verified id. */
export function buttonIcon(key: string, map: Record<string, string> = CUSTOM_EMOJI): { icon_custom_emoji_id: string } | Record<string, never> {
  const id = customId(BUTTON_EMOJI[key], map);
  return id ? { icon_custom_emoji_id: id } : {};
}

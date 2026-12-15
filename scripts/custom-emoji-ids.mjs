// Lists Telegram custom emoji ids found in a message or export, so they can be pasted into
// apps/worker/src/telegram/emoji.ts (CUSTOM_EMOJI). Offline: reads a file, contacts nothing.
//   node scripts/custom-emoji-ids.mjs <file.json>
// Accepts (a) a Telegram Desktop export (result.json: text_entities with type "custom_emoji" and document_id),
// (b) a Bot API message or update JSON (entities with type "custom_emoji", custom_emoji_id, offset, length, plus text).
// Prints each unique emoji -> id; then add the pairs you have verified to CUSTOM_EMOJI. Ids are not secrets but are never guessed.
import { readFileSync } from 'node:fs';

export function extract(json) {
  const found = new Map();
  const add = (emoji, id) => {
    if (emoji && /^\d{5,25}$/.test(String(id))) found.set(emoji, String(id));
  };
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    // Desktop export: text_entities: [{ type: 'custom_emoji', text: '🎟', document_id: '...' }]
    if (n.type === 'custom_emoji' && n.document_id) add(n.text, n.document_id);
    // Bot API: entities refer to offsets (UTF-16 units) in the message text/caption.
    for (const key of ['text', 'caption']) {
      const entities = n[key === 'text' ? 'entities' : 'caption_entities'];
      if (typeof n[key] === 'string' && Array.isArray(entities)) for (const e of entities) if (e.type === 'custom_emoji') add(n[key].slice(e.offset, e.offset + e.length), e.custom_emoji_id);
    }
    Object.values(n).forEach(walk);
  };
  walk(json);
  return found;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const file = process.argv[2];
  if (!file) throw new Error('usage: node scripts/custom-emoji-ids.mjs <message-or-export.json>');
  const found = extract(JSON.parse(readFileSync(file, 'utf8')));
  if (!found.size) console.log('No custom emoji found.');
  for (const [emoji, id] of found) console.log(`  '${emoji}': '${id}',`);
}

// Splits a Telegram HTML message into parts that each fit one sendMessage, without losing or reordering anything.
// Telegram's limit (4096) counts the text left after parsing the HTML, in UTF-16 units: tags count 0, an entity
// such as &amp; counts 1. Cuts happen only between whole tags, entities and grapheme clusters (an emoji or an
// Amharic syllable with its marks is never broken), preferably at a blank line, then a line break, then a space, and
// never inside <b>...</b> unless a single bold span is itself too long. The separator at a cut is dropped (Telegram
// trims it anyway); everything else is kept in order.

export const TELEGRAM_TEXT_LIMIT = 4096;
/** Kept below Telegram's 4096 so a later edit of a catalogue line cannot push a part over (was the old slice(0, 4000)). */
export const PART_LIMIT = 4000;

const ATOM = /<[^>]*>|&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

type Atom = { s: string; w: number; tag: 0 | 1 | -1 };

function atoms(html: string): Atom[] {
  const out: Atom[] = [];
  const text = (s: string) => {
    for (const { segment } of segmenter.segment(s)) out.push({ s: segment, w: segment.length, tag: 0 });
  };
  let at = 0;
  for (const m of html.matchAll(ATOM)) {
    text(html.slice(at, m.index));
    const s = m[0];
    out.push(s.startsWith('<') ? { s, w: 0, tag: s.startsWith('</') ? -1 : s.endsWith('/>') ? 0 : 1 } : { s, w: 1, tag: 0 });
    at = m.index + s.length;
  }
  text(html.slice(at));
  return out;
}

/** Visible length as Telegram counts it (UTF-16 units after HTML parsing). */
export const visibleLength = (html: string) => atoms(html).reduce((n, a) => n + a.w, 0);

const rank = (prev: string | undefined, a: string) => (a === '\n' && prev === '\n' ? 3 : a === '\n' ? 2 : /^\s$/.test(a) ? 1 : 0);

export function splitMessage(html: string, limit = PART_LIMIT): string[] {
  const list = atoms(html);
  const parts: string[] = [];
  let start = 0;
  while (start < list.length) {
    let width = 0;
    let depth = 0;
    let end = start;
    // best cut so far in this part: [rank, index of the first separator atom, index after the separators]
    let best: [number, number, number] | null = null;
    while (end < list.length && width + list[end]!.w <= limit) {
      const a = list[end]!;
      width += a.w;
      depth = Math.max(0, depth + a.tag);
      end++;
      const r = rank(list[end - 2]?.s, a.s);
      if (depth === 0 && end < list.length) {
        const cutFrom = r === 3 ? end - 2 : r > 0 ? end - 1 : end;
        if (!best || r >= best[0]) best = [r, cutFrom, end];
      }
    }
    if (end === start) end++; // a single atom wider than the limit cannot happen with real text; never loop
    if (end >= list.length) {
      parts.push(join(list, start, list.length));
      break;
    }
    // No boundary outside a tag fits (one very long bold span): cut at the fill point rather than drop text.
    const [, cutFrom, next] = best && best[1] > start ? best : [0, end, end];
    parts.push(join(list, start, cutFrom));
    start = next;
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}

const join = (list: Atom[], from: number, to: number) => list.slice(from, to).map((a) => a.s).join('');

// Magic-byte type detection and header dimensions (no decoding). Shared by the reader and the fixtures.
/** File type from magic bytes only (the Telegram-declared MIME type is not trusted). */
export function sniff(b) {
  const ascii = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  if (b[0] === 0x89 && ascii(1, 3) === 'PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'webp';
  if (ascii(0, 5) === '%PDF-') return 'pdf';
  return null;
}

/** Width/height from the image header, so a decompression bomb is refused before decoding. */
export function imageSize(b, type) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    if (type === 'png') return { w: dv.getUint32(16), h: dv.getUint32(20) };
    if (type === 'webp') {
      const chunk = String.fromCharCode(...b.subarray(12, 16));
      if (chunk === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      if (chunk === 'VP8L') return { w: 1 + (dv.getUint16(21, true) & 0x3fff), h: 1 + ((dv.getUint32(21, true) >> 14) & 0x3fff) };
      if (chunk === 'VP8 ') return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
      return null;
    }
    // JPEG: walk segments to the first SOFn marker.
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: dv.getUint16(i + 5), w: dv.getUint16(i + 7) };
      i += 2 + dv.getUint16(i + 2);
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * MC-037: a PDF's page count from its page objects, without decompressing anything; null when unknown (object streams can
 * hide page objects). Mistral is then asked only for pages that exist. An incremental update can over-count: harmless (capped).
 */
export function pdfPageCount(b) {
  const s = Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');
  if (/\/ObjStm\b/.test(s)) return null;
  return (s.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length || null;
}

// Synthetic receipt fixtures, generated at run time (nothing realistic is committed). Every image and PDF carries
// a "SYNTHETIC TEST FIXTURE" banner and invented values; the layouts are simplified, not copies of provider receipts.
import { createCanvas } from '@napi-rs/canvas';
import { deflateSync } from 'node:zlib';
import QRCode from 'qrcode';
import { imageSize } from './sniff.mjs';

/** 007C benchmark (WO-185): when `lines` is an array, every generator appends the text it draws (ground truth) and
 *  `qr` takes the QR payload. Off (null) by default; never read by the reader. */
export const recorder = { lines: null, qr: null };
const record = (lines, qr) => {
  if (!recorder.lines) return;
  recorder.lines.push(...lines.filter(Boolean));
  if (qr) recorder.qr = qr;
};

export const SYNTHETIC = {
  cbe: {
    lines: [
      'SYNTHETIC TEST FIXTURE - NOT A RECEIPT',
      'Commercial Bank of Ethiopia',
      'Status: Completed',
      'Payer: ****1234',
      'Receiver: ****9876',
      'Payment Date: 11/12/2026 10:15',
      'Reference No: FT26SYN0001A',
      'Transferred Amount: 3,000.00 ETB',
      'Service Charge: 0.50 ETB',
      'VAT: 0.08 ETB',
      'Total Amount Debited: 3,000.58 ETB',
    ],
    reference: 'FT26SYN0001A',
    amountMinor: 300000,
    qr: 'SYNTHETIC FT26SYN0001A',
  },
  telebirr: {
    lines: [
      'SYNTHETIC TEST FIXTURE - NOT A RECEIPT',
      'telebirr',
      'Transaction Status: Completed',
      'Transaction Number: TBSYN00042',
      'Payment Date: 11/12/2026 10:20',
      'Settled Amount: 3,300.00 Birr',
      'Service Fee: 0.00 Birr',
      'Total Paid Amount: 3,300.00 Birr',
    ],
    reference: 'TBSYN00042',
    amountMinor: 330000,
    qr: null,
  },
};

/** A receipt-like image (PNG/JPEG/WebP). `scale` < 1 imitates a compressed photo; `rotate` 90/180/270 a sideways one. */
export async function receiptImage({ provider = 'cbe', format = 'png', scale = 1, rotate = 0, qr, lines } = {}) {
  const spec = SYNTHETIC[provider];
  const rows = lines ?? spec.lines;
  const qrText = qr === undefined ? spec.qr : qr;
  record(rows, qrText);
  const W = 900, lineH = 54, top = 60, qrSize = qrText ? 260 : 0;
  const H = top + rows.length * lineH + qrSize + 80;
  let c = createCanvas(W, H);
  let ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#111';
  ctx.font = '32px sans-serif';
  rows.forEach((l, i) => ctx.fillText(l, 40, top + (i + 1) * lineH - 14));
  if (qrText) {
    const qc = createCanvas(qrSize, qrSize);
    await QRCode.toCanvas(qc, qrText, { width: qrSize, margin: 2 });
    ctx.drawImage(qc, 40, top + rows.length * lineH + 20);
  }
  if (rotate) {
    const swap = rotate % 180 !== 0;
    const r = createCanvas(swap ? H : W, swap ? W : H);
    const rc = r.getContext('2d');
    rc.translate(r.width / 2, r.height / 2);
    rc.rotate((rotate * Math.PI) / 180);
    rc.drawImage(c, -W / 2, -H / 2);
    c = r;
  }
  if (scale !== 1) {
    const s = createCanvas(Math.round(c.width * scale), Math.round(c.height * scale));
    ctx = s.getContext('2d');
    ctx.drawImage(c, 0, 0, s.width, s.height);
    c = s;
  }
  const mime = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }[format];
  return new Uint8Array(await c.encode(format === 'png' ? 'png' : format, format === 'png' ? undefined : 80).catch(() => c.toBuffer(mime)));
}

const esc = (s) => s.replace(/[\\()]/g, (m) => '\\' + m);

/** Assembles a minimal valid PDF from object bodies (1-based), with a correct xref table. */
function assemble(objects, trailerExtra = '') {
  const enc = new TextEncoder();
  const parts = [enc.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  const offsets = [];
  let pos = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(pos);
    const head = enc.encode(`${i + 1} 0 obj\n`);
    const tail = enc.encode('\nendobj\n');
    const b = typeof body === 'string' ? enc.encode(body) : body;
    parts.push(head, b, tail);
    pos += head.length + b.length + tail.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
  parts.push(enc.encode(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${pos}\n%%EOF\n`));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
}

function stream(dict, data) {
  const enc = new TextEncoder();
  const d = typeof data === 'string' ? enc.encode(data) : data;
  const head = enc.encode(`<< ${dict} /Length ${d.length} >>\nstream\n`);
  const tail = enc.encode('\nendstream');
  const out = new Uint8Array(head.length + d.length + tail.length);
  out.set(head);
  out.set(d, head.length);
  out.set(tail, head.length + d.length);
  return out;
}

/**
 * A synthetic receipt PDF. mode 'text': machine-readable text layer (+ QR image when the provider has one);
 * 'scanned': the whole receipt as one JPEG, no text layer; 'encrypted': a standard-security /Encrypt dictionary
 * whose user password is not empty (pdf.js asks for a password); 'pages': `pages` blank pages; 'bomb': a small
 * file whose compressed page content unpacks to `mb` megabytes of drawing operators (SEC-02 tests).
 */
export async function receiptPdf({ provider = 'cbe', mode = 'text', pages = 1, mb = 64 } = {}) {
  const spec = SYNTHETIC[provider];
  const kids = (n, first) => Array.from({ length: n }, (_, i) => `${first + i} 0 R`).join(' ');
  if (mode === 'bomb') {
    const op = '1 0 0 1 0 0 cm\n';
    const content = deflateSync(Buffer.from(op.repeat(Math.ceil((mb * 1024 * 1024) / op.length))), { level: 9 });
    return assemble([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R >>',
      stream('/Filter /FlateDecode', new Uint8Array(content)),
    ]);
  }
  if (mode === 'pages') {
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${kids(pages, 3)}] /Count ${pages} >>`];
    for (let i = 0; i < pages; i++) objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>');
    return assemble(objs);
  }
  if (mode === 'scanned') {
    const jpeg = await receiptImage({ provider, format: 'jpeg' });
    const { w: W, h: H } = imageSize(jpeg, 'jpeg');
    // `pages` copies of the scan (load tests); objects per page: page, image, content.
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${pages} >>`];
    for (let i = 0; i < pages; i++) {
      const o = 3 + i * 3;
      objs.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W / 2} ${H / 2}] /Resources << /XObject << /Im1 ${o + 1} 0 R >> >> /Contents ${o + 2} 0 R >>`,
        stream(`/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, jpeg),
        stream('', `q ${W / 2} 0 0 ${H / 2} 0 0 cm /Im1 Do Q`),
      );
    }
    return assemble(objs);
  }
  const text = spec.lines.map((l, i) => `BT /F1 11 Tf 40 ${760 - i * 20} Td (${esc(l)}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    null, // page, filled below
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let xobj = '';
  let draw = text;
  if (spec.qr) {
    const qc = createCanvas(240, 240);
    await QRCode.toCanvas(qc, spec.qr, { width: 240, margin: 2 });
    const jpeg = new Uint8Array(await qc.encode('jpeg', 95));
    objs.push(stream('/Type /XObject /Subtype /Image /Width 240 /Height 240 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', jpeg));
    xobj = ` /XObject << /Im1 ${objs.length} 0 R >>`;
    draw += '\nq 160 0 0 160 40 60 cm /Im1 Do Q';
  }
  objs.push(stream('', draw));
  objs[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R >>${xobj} >> /Contents ${objs.length} 0 R >>`;
  if (mode !== 'encrypted') return assemble(objs);
  const hex32 = (seed) => Array.from({ length: 32 }, (_, i) => ((seed * 31 + i * 17) & 0xff).toString(16).padStart(2, '0')).join('');
  objs.push(`<< /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <${hex32(7)}> /U <${hex32(11)}> >>`);
  return assemble(objs, `/Encrypt ${objs.length} 0 R /ID [<${hex32(3).slice(0, 32)}> <${hex32(3).slice(0, 32)}>] `);
}

// ---- WO-122 (006B): styled synthetic fixtures for the revised receipt test library (R01-R17) ----------------------
// Fictional app identities only, no bank marks; the permanent label sits inside the content, not a removable margin.
export const QA_LABEL = 'SYNTHETIC TEST - NOT PROOF OF PAYMENT';
const PROFILES = {
  A: { accent: '#4b1e78', app: 'QA Transfer (fictional)', bg: '#ffffff', ink: '#1d1d1f', sub: '#6b6b76' }, // CBE-style cases
  B: { accent: '#1f9d55', app: 'QA Wallet (fictional)', bg: '#f4f6f5', ink: '#18201b', sub: '#5f6b63' }, // telebirr-style cases
  C: { accent: '#2b2d31', app: 'QA Messages (fictional)', bg: '#1e1f22', ink: '#e3e5e8', sub: '#a7abb3' }, // SMS-style
};

/**
 * A mobile-screen style receipt (PNG bytes, or the canvas with `raw`). rows: [label, value] pairs drawn label-left,
 * value-right. variant 'dense' uses smaller type and tighter spacing. status: 'ok' | 'fail' | 'pending' | null.
 */
export async function profileImage({ profile = 'A', headline, rows = [], status = 'ok', variant = 'standard', qr = null, width = 1080, raw = false }) {
  const p = PROFILES[profile];
  record([p.app, QA_LABEL, headline, ...rows.map(([l, v]) => `${l} ${v}`), 'Fictional QA screen. Values are test data only.'], qr);
  const dense = variant === 'dense';
  const fs = dense ? 30 : 38, rowH = dense ? 58 : 84, pad = 64;
  const qrSize = qr ? 300 : 0;
  const H = 230 + 200 + 130 + rows.length * rowH + (qr ? qrSize + 60 : 0) + 160;
  const c = createCanvas(width, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, width, H);
  ctx.fillStyle = p.accent; // app bar
  ctx.fillRect(0, 0, width, 150);
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${dense ? 36 : 42}px sans-serif`;
  ctx.fillText(p.app, pad, 96);
  // permanent synthetic label inside the content
  ctx.fillStyle = '#fff3c4';
  ctx.fillRect(pad - 16, 175, width - 2 * pad + 32, 70);
  ctx.fillStyle = '#7a4b00';
  ctx.font = `bold ${dense ? 30 : 34}px sans-serif`;
  ctx.fillText(QA_LABEL, pad, 222);
  let y = 290;
  if (status) {
    const col = { ok: '#1f9d55', fail: '#c62828', pending: '#b26a00' }[status];
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(width / 2, y + 55, 50, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 10;
    ctx.beginPath();
    const x = width / 2;
    const marks = { ok: [[x - 22, 57], [x - 4, 75], [x + 26, 38]], fail: [[x - 20, 35], [x + 20, 75], null, [x + 20, 35], [x - 20, 75]], pending: [[x, 30], [x, 58], [x + 18, 70]] }[status];
    let pen = false;
    for (const pt of marks) {
      if (!pt) pen = false;
      else if (pen) ctx.lineTo(pt[0], y + pt[1]);
      else {
        ctx.moveTo(pt[0], y + pt[1]);
        pen = true;
      }
    }
    ctx.stroke();
    y += 130;
  }
  if (headline) {
    ctx.fillStyle = p.ink;
    ctx.font = `bold ${dense ? 56 : 72}px sans-serif`;
    const w = ctx.measureText(headline).width;
    ctx.fillText(headline, (width - w) / 2, y + 60);
    y += 120;
  }
  ctx.font = `${fs}px sans-serif`;
  for (const [label, value] of rows) {
    ctx.strokeStyle = profile === 'C' ? '#3a3c42' : '#e3e3e8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(width - pad, y);
    ctx.stroke();
    ctx.fillStyle = p.sub;
    ctx.fillText(label, pad, y + rowH * 0.62);
    ctx.fillStyle = p.ink;
    const w = ctx.measureText(value).width;
    ctx.fillText(value, width - pad - w, y + rowH * 0.62);
    y += rowH;
  }
  if (qr) {
    const qc = createCanvas(qrSize, qrSize);
    await QRCode.toCanvas(qc, qr, { width: qrSize, margin: 2 });
    ctx.drawImage(qc, (width - qrSize) / 2, y + 40);
  }
  ctx.fillStyle = p.sub;
  ctx.font = `${dense ? 24 : 28}px sans-serif`;
  ctx.fillText('Fictional QA screen. Values are test data only.', pad, H - 70);
  return raw ? c : new Uint8Array(await c.encode('png'));
}

/**
 * 007C stress set: a message-style screen (an SMS bubble or a sentence receipt), word-wrapped to `width`.
 * Fictional sender only; `dark` draws light text on a dark background (dark-mode screenshots).
 */
export async function messageImage({ sender = 'QA Messages (fictional)', paragraphs = [], dark = false, width = 1080, fontPx = 40, raw = false }) {
  const pad = 70, lineH = Math.round(fontPx * 1.45);
  const probe = createCanvas(10, 10).getContext('2d');
  probe.font = `${fontPx}px sans-serif`;
  const lines = [];
  for (const p of paragraphs) {
    let cur = '';
    for (const w of p.split(' ')) {
      const t = cur ? `${cur} ${w}` : w;
      if (probe.measureText(t).width > width - 2 * pad - 40 && cur) {
        lines.push(cur);
        cur = w;
      } else cur = t;
    }
    if (cur) lines.push(cur);
  }
  record([sender, QA_LABEL, ...lines]);
  const H = 330 + lines.length * lineH + 160;
  const c = createCanvas(width, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = dark ? '#121317' : '#f5f6f8';
  ctx.fillRect(0, 0, width, H);
  ctx.fillStyle = dark ? '#1f2128' : '#ffffff';
  ctx.fillRect(0, 0, width, 150);
  ctx.fillStyle = dark ? '#e8e9ec' : '#1d1d1f';
  ctx.font = `bold ${fontPx + 4}px sans-serif`;
  ctx.fillText(sender, pad, 96);
  ctx.fillStyle = dark ? '#3b2a63' : '#fff3c4';
  ctx.fillRect(pad - 16, 185, width - 2 * pad + 32, 70);
  ctx.fillStyle = dark ? '#e7dcff' : '#7a4b00';
  ctx.font = `bold ${fontPx - 6}px sans-serif`;
  ctx.fillText(QA_LABEL, pad, 232);
  ctx.fillStyle = dark ? '#2a2d35' : '#e9ebef';
  ctx.fillRect(pad - 30, 280, width - 2 * pad + 60, lines.length * lineH + 60);
  ctx.fillStyle = dark ? '#eceef2' : '#111111';
  ctx.font = `${fontPx}px sans-serif`;
  lines.forEach((l, i) => ctx.fillText(l, pad, 330 + (i + 1) * lineH - lineH * 0.3));
  return raw ? c : new Uint8Array(await c.encode('png'));
}

/** Re-encodes / transforms a canvas: scale to width, rotate 90/180/270, crop to the top `cropH` px, format. */
export async function transformCanvas(src, { width, rotate = 0, cropH, format = 'png', quality = 80 } = {}) {
  let c = src;
  if (cropH) {
    const k = createCanvas(c.width, cropH);
    k.getContext('2d').drawImage(c, 0, 0);
    c = k;
  }
  if (rotate) {
    const swap = rotate % 180 !== 0;
    const r = createCanvas(swap ? c.height : c.width, swap ? c.width : c.height);
    const rc = r.getContext('2d');
    rc.translate(r.width / 2, r.height / 2);
    rc.rotate((rotate * Math.PI) / 180);
    rc.drawImage(c, -c.width / 2, -c.height / 2);
    c = r;
  }
  if (width && width !== c.width) {
    const s = createCanvas(width, Math.round((c.height * width) / c.width));
    s.getContext('2d').drawImage(c, 0, 0, s.width, s.height);
    c = s;
  }
  return new Uint8Array(await c.encode(format, format === 'png' ? undefined : quality));
}

/** A PDF with a text layer: one array of lines per page (empty array = blank page). */
export function textPdf(pages) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const lines of pages) {
    record(lines);
    const draw = lines.map((l, i) => `BT /F1 11 Tf 40 ${780 - i * 20} Td (${esc(l)}) Tj ET`).join('\n');
    objs.push(stream('', draw || ' '));
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objs.length} 0 R >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  return assemble(objs);
}

/** A raster-only one-page PDF (no text layer) from JPEG bytes. */
export function imagePdf(jpeg) {
  const { w: W, h: H } = imageSize(jpeg, 'jpeg');
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W / 2} ${H / 2}] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>`,
    stream(`/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, jpeg),
    stream('', `q ${W / 2} 0 0 ${H / 2} 0 0 cm /Im1 Do Q`),
  ]);
}

// Synthetic receipt fixtures, generated at run time (nothing realistic is committed). Every image and PDF carries
// a "SYNTHETIC TEST FIXTURE" banner and invented values; the layouts are simplified, not copies of provider receipts.
import { createCanvas } from '@napi-rs/canvas';
import { deflateSync } from 'node:zlib';
import QRCode from 'qrcode';
import { imageSize } from './sniff.mjs';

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

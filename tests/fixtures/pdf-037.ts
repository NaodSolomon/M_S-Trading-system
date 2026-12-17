// MC-037: FICTIONAL Mistral OCR replies (per-page markdown + receipt-v2 annotation) in the LAYOUT of the two genuine PDF kinds the
// founder supplied (inspected locally, never committed): a 2-page native-text CBE receipt (payment page + footer-only page, the FT
// printed twice) and a 1-page image-only telebirr invoice (reference under "Invoice No.", principal under "Settled Amount").
// Every name, account digit, reference, date and amount below is invented. No real person, account or transaction.
import type { Ann } from './mistral-012.ts';
import { v2Cbe, v2Tb } from './receipt-v2.ts';

type CbeOpts = { ft?: string; ft2?: string; principal?: string; fee?: string; vat?: string; fund?: string; total?: string; payer?: string; receiver?: string; status?: string };
/** The CBE "Customer Receipt" PDF: page 1 the payment, page 2 the footer only. `ft2` = the second printed copy (normally the same FT). */
export function cbePdfPages(o: CbeOpts = {}): string[] {
  const ft = o.ft ?? 'FT26SYN0001A';
  return [
    [
      '# Commercial Bank of Ethiopia',
      'Customer Receipt',
      `Status: ${o.status ?? 'COMPLETED'}`,
      '## Company Address & Other Information',
      '| Country: | Ethiopia |',
      '| SWIFT Code: | CBETETAA |',
      `| VAT Receipt No: | ${o.ft2 ?? ft} |`,
      '| VAT Registration No: | 000000 |',
      '| VAT Registration Date: | 01/01/2003 |',
      '## Customer Information',
      '| Customer Name: | SAMPLE PAYER |',
      '## Payment / Transaction Information',
      '| Payer: | SAMPLE PAYER |',
      `| Account: | 1****${o.payer ?? '1111'} |`,
      '| Receiver: | SAMPLE MERCHANT TRADING |',
      `| Account: | 1****${o.receiver ?? '2065'} |`,
      '| Payment Type: | A2A |',
      '| Payment Date & Time: | Dec 11, 2026, 9:14 AM |',
      `| Reference No. (VAT Invoice No): | ${ft} |`,
      '| Reason / Type of service: | MB Transfer |',
      `| Transferred Amount: | ${o.principal ?? '3,000.00'} ETB |`,
      `| Service Charge: | ${o.fee ?? '0.50'} ETB |`,
      `| VAT (15% of service charge): | ${o.vat ?? '0.08'} ETB |`,
      `| Disaster Risk Response Fund (5% of service charge): | ${o.fund ?? '0.03'} ETB |`,
      `| Total amount debited from customer's account: | ${o.total ?? '3,000.61'} ETB |`,
    ].join('\n'),
    'The Bank you can always rely on.\n\n© 2026 Commercial Bank of Ethiopia. All rights reserved.',
  ];
}
export const v2CbePdf = (over: Ann = {}): Ann =>
  v2Cbe({
    transaction_status: 'COMPLETED', reference_label: 'Reference No. (VAT Invoice No):', principal: '3,000.00 ETB', principal_label: 'Transferred Amount:',
    service_fee: '0.50 ETB', vat: '0.08 ETB', other_charges: [{ label: 'Disaster Risk Response Fund (5% of service charge):', amount: '0.03 ETB' }], charges_complete: true,
    total_debited: '3,000.61 ETB', total_label: "Total amount debited from customer's account:", account_balance: null, payer_name: 'SAMPLE PAYER', payer_account_suffix: '1111',
    recipient_name: 'SAMPLE MERCHANT TRADING', receiving_account_suffix: '2065', transaction_date: 'Dec 11, 2026', transaction_time: '9:14 AM', date_label: 'Payment Date & Time:', ...over,
  });

type TbOpts = { ref?: string; settled?: string; fee?: string; vat?: string; total?: string; credited?: string; status?: string };
/** The telebirr "Transaction information" invoice PDF (image-only: this is what OCR returns), bilingual labels. */
export function tbInvoicePages(o: TbOpts = {}): string[] {
  return [
    [
      'ethio telecom telebirr',
      '| TIN No. | 0000000000 |',
      '| VAT Reg. Date | 01/01/2003 |',
      '# የቴሌብር ክፍያ መረጃ/telebirr Transaction information',
      '| የከፋይ ስም/Payer Name | sample payer |',
      '| የከፋይ ቴሌብር ቁ./Payer telebirr no. | 2519****1111 |',
      '| የገንዘብ ተቀባይ ስም/Credited Party name | SAMPLE MERCHANT |',
      `| የገንዘብ ተቀባይ ቴሌብር ቁ./Credited party account no | 2519****${o.credited ?? '8269'} |`,
      `| የክፍያው ሁኔታ/transaction status | ${o.status ?? 'Completed'} |`,
      '## የክፍያ ዝርዝር/ Invoice details',
      '| የክፍያ ቁጥር/Invoice No. | የክፍያ ቀን/Payment date | የተከፈለው መጠን/Settled Amount |',
      '| --- | --- | --- |',
      `| ${o.ref ?? 'QAG3O3IIK1'} | 15-12-2026 10:21:07 | ${o.settled ?? '3,000'} Birr |`,
      '| የማህተም ክፍያ/Stamp Duty | 0.0 Birr |',
      '| ቅናሽ/Discount Amount | 0.0 Birr |',
      `| የአገልግሎት ክፍያ/Service fee | ${o.fee ?? '5.22'} Birr |`,
      `| የአገልግሎት ክፍያ ተ.እ.ታ/Service fee VAT | ${o.vat ?? '0.78'} Birr |`,
      `| ጠቅላላ የተከፈለ/Total Paid Amount | ${o.total ?? '3,006'} Birr |`,
      '| የክፍያ ዘዴ/Payment Mode | telebirr |',
      '| የክፍያ መንገድ/Payment channel | API/App |',
      'Scan the QR using telebirr SuperApp to verify the payment',
    ].join('\n'),
  ];
}
/** QAG3O3IIK1: letters O and I next to digits, as on the genuine invoice (the QR there carries 0x4F 'O' and 0x49 'I'). */
export const v2TbInvoice = (over: Ann = {}): Ann =>
  v2Tb({
    document_kind: 'payment_invoice', reference: 'QAG3O3IIK1', reference_label: 'የክፍያ ቁጥር/Invoice No.', currency: 'Birr', principal: '3,000 Birr', principal_label: 'የተከፈለው መጠን/Settled Amount',
    service_fee: '5.22 Birr', vat: '0.78 Birr', other_charges: [{ label: 'የማህተም ክፍያ/Stamp Duty', amount: '0.0 Birr' }], charges_complete: true, total_debited: '3,006 Birr', total_label: 'ጠቅላላ የተከፈለ/Total Paid Amount',
    payer_name: 'sample payer', payer_account_suffix: '1111', recipient_name: 'SAMPLE MERCHANT', receiving_account_suffix: '8269', transaction_status: 'Completed',
    transaction_date: '15-12-2026', transaction_time: '10:21:07', date_label: 'የክፍያ ቀን/Payment date', ...over,
  });

/** A fictional PDF with `pages` uncompressed page objects (enough for the page count; Mistral is mocked). */
export const fictionalPdf = (pages: number, { objStm = false } = {}) =>
  new TextEncoder().encode(
    `%PDF-1.4\n% MC-037 FICTIONAL TEST FILE - NOT A RECEIPT\n1 0 obj << /Type /Pages /Count ${pages} >> endobj\n` +
      Array.from({ length: pages }, (_, i) => `${i + 2} 0 obj << /Type /Page /Parent 1 0 R >> endobj\n`).join('') +
      (objStm ? '99 0 obj << /Type /ObjStm /N 3 >> endobj\n' : '') +
      '%%EOF\n',
  );

/** MC-037P: a FICTIONAL QR payload in the layout of the genuine telebirr receipt: base64( hex( record with tag 0x00, length 0x0A, 10 characters ) ). */
export const tbQr = (ref: string, { tag = 0x00, len = 0x0a, twice = false } = {}) => {
  const field = Buffer.concat([Buffer.from([tag, len]), Buffer.from(ref, 'latin1')]);
  const rec = Buffer.concat([Buffer.from([0x99, 0x18, 0x00, 0x02, 0x06, 0x01, 0x02, 0xa5, 0x02, 0x01, 0x41, 0xb0, 0x2d]), field, ...(twice ? [Buffer.from([0x01]), field] : []), Buffer.from([0x62, 0x04, 0xc1, 0xd2])]);
  return Buffer.from(rec.toString('hex')).toString('base64');
};

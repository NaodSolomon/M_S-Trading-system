// MC-CBE-ENRICHMENT-008: SANITIZED, FICTIONAL fixtures in the STRUCTURE of the genuine CBE incoming SMS the founder supplied
// (greeting and name, "You have received ETB", masked payer account, payer name in parentheses, masked receiving account,
// balance, CBE identification, receipt link, separate feedback link) and of an official CBE receipt as public third-party
// descriptions present it. No real name, account, balance, receipt link or transaction identifier appears here.
// The receipt layout is an ASSUMPTION for tests only, not a verified copy of a CBE receipt.

export const MERCHANT_SUFFIX = '2065';
export const FT = 'FT26SYN0001A'; // fictional FT reference
export const RECEIPT_NO = 'RC26SYN00042'; // fictional receipt number, deliberately different from the FT reference

export interface SmsOpts {
  amount?: string;
  payer?: string;
  payerSuffix?: string;
  receiver?: string;
  token?: string;
  link?: boolean;
  verb?: string;
}
export const receiptLink = (token = 'v2-SYNTHETICTOKEN0001') => `https://mbreciept.cbe.com.et/${token}`;

/** A fictional incoming CBE SMS. */
export const cbeSms = (o: SmsOpts = {}) =>
  `Dear SAMPLE MERCHANT, You ${o.verb ?? 'have received'} ETB ${o.amount ?? '3,150.00'} from account 1*****${o.payerSuffix ?? '4321'} (${o.payer ?? 'KEBEDE BEKELE'}) to your account 1*****${o.receiver ?? MERCHANT_SUFFIX}. ` +
  `Your current balance is ETB 99,999.50. Thanks for Banking with CBE.${o.link === false ? '' : ` ${receiptLink(o.token)}`} for feedback: https://feedback.example.invalid/cbe-survey`;

export interface ReceiptOpts {
  payer?: string | null;
  payerAccount?: string;
  receiver?: string;
  receiverAccount?: string;
  date?: string | null;
  reference?: string | null;
  extraReference?: string;
  receiptNo?: string | null;
  status?: string | null;
  amount?: string;
  fee?: string;
  vat?: string;
  total?: string;
}

/** The text rows of a fictional official receipt (label, value). */
export function receiptRows(o: ReceiptOpts = {}): [string, string][] {
  const rows: [string, string | null | undefined][] = [
    ['Payer', o.payer === undefined ? 'KEBEDE BEKELE' : o.payer],
    ['Account', o.payerAccount ?? '1****4321'],
    ['Receiver', o.receiver ?? 'SAMPLE MERCHANT TRADING'],
    ['Account', o.receiverAccount ?? `1****${MERCHANT_SUFFIX}`],
    ['Payment Date & Time', o.date === undefined ? '11/12/2026, 11:58:12 AM' : o.date],
    ['Reference No. (VAT Invoice No)', o.reference === undefined ? FT : o.reference],
    ['Additional Reference', o.extraReference],
    ['Receipt No', o.receiptNo === undefined ? RECEIPT_NO : o.receiptNo],
    ['Transfer Status', o.status === undefined ? 'Completed' : o.status],
    ['Transferred Amount', `${o.amount ?? '3,150.00'} ETB`],
    ['Commission or Service Charge', `${o.fee ?? '5.00'} ETB`],
    ['15% VAT on Commission', `${o.vat ?? '0.75'} ETB`],
    ['Total amount debited from customers account', `${o.total ?? '3,155.75'} ETB`],
    ['Current Balance', '12,345.67 ETB'],
  ];
  return rows.filter((r): r is [string, string] => typeof r[1] === 'string');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A fictional official receipt as an HTML page (with a script and a link that must never be read as data). */
export const receiptHtml = (o: ReceiptOpts = {}) =>
  `<!DOCTYPE html><html><head><title>Receipt</title><script>window.trap = "FT99SCRIPT99";</script><style>td{padding:2px}</style></head><body>` +
  `<h2>Commercial Bank of Ethiopia</h2><!-- FT88COMMENT8 --><table>` +
  receiptRows(o).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('') +
  `</table><p><a href="https://apps.cbe.com.et:100/?id=FT77URLTRAP7712345678">PDF</a></p></body></html>`;

/** A receipt page whose content is drawn by JavaScript: no receipt text in the markup. */
export const jsRenderedHtml = `<!DOCTYPE html><html><head><script src="/app.js"></script></head><body><div id="root"></div><noscript>Enable JavaScript</noscript></body></html>`;

/** MC-CBE-JSON-INTEGRATION-016: a FICTIONAL transaction-detail response in the structure the founder observed (field names only;
 *  every value invented). Defaults agree with cbeSms({ amount: '3,000.00' }) and receiptLink(). */
export function transactionDetail(o: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FT,
    transactionType: 'ACNX',
    debitAccountNo: '1********4321',
    debitAccountHolder: 'KEBEDE BEKELE',
    debitCurrency: 'ETB',
    debitAmount: '3000.00',
    creditAccountNo: `1********${MERCHANT_SUFFIX}`,
    creditAccountHolder: 'SAMPLE MERCHANT TRADING',
    creditCurrency: 'ETB',
    amountCredited: '3000.00',
    amountCreditedWithCurrency: 'ETB3000.00',
    amountDebited: '3001.20',
    amountDebitedWithCurrency: 'ETB3001.20',
    totalChargeAmount: '1.20',
    serviceChargeValue: 'ETB 1.00',
    vatValue: 'ETB 0.15',
    drCharge: 'ETB 0.05',
    dateTimes: ['2026-12-11T08:58:12Z'],
    processingDate: '2026-12-11',
    status: 'COMPLETED',
    encodedReceipt: 'https://example.invalid/not-followed',
    platformTransactionType: 'A2A',
    ...o,
  };
}

/** MC-040: a FICTIONAL receipt in the structure of CBE's V2 receipt API, as the founder observed it in the browser (field names only;
 *  every value invented). `company.vatReceiptNo` is another number than the transaction reference, as in the genuine answer.
 *  Defaults agree with cbeSms() (3,150 ETB). `payment` replaces single payment fields; undefined removes one. */
export const VAT_RECEIPT_NO = 'FT26SYN0002A';
export function receiptV2(payment: Record<string, unknown> = {}, top: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    company: { name: 'Commercial Bank of Ethiopia', receiptTitle: 'Customer Receipt', vatReceiptNo: VAT_RECEIPT_NO },
    customer: { name: 'KEBEDE BEKELE' },
    payment: {
      payer: 'KEBEDE BEKELE',
      payerAccount: '1****4321',
      receiver: 'SAMPLE MERCHANT TRADING',
      receiverAccount: `1****${MERCHANT_SUFFIX}`,
      dateTime: 'Dec 11, 2026, 11:58 AM',
      referenceNo: FT,
      reason: 'MB Transfer',
      amount: '3150.00 ETB',
      commission: '5.00 ETB',
      vatOnCommission: '0.75 ETB',
      disasterRecovery: '0.25 ETB',
      totalCharge: '6.00 ETB',
      totalDebited: '3156.00 ETB',
      status: 'COMPLETED',
      platformTransactionType: 'A2A',
      billPayment: { paymentType: 'A2A' },
      ...payment,
    },
    amountInWords: 'Three Thousand One Hundred Fifty ETB',
    qrCodeBase64: 'RklDVElPTkFM',
    ...top,
  };
}

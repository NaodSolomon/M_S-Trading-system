// MC-LIVE-CORRECTIONS-020/020B: the genuine telebirr transfer-success screen's STRUCTURE (16 Dec 2026), every value FICTIONAL.
// Large signed headline with no label, Transaction Time / Type: Transfer Money / To / Number, "Service Fee", Finished; no principal or
// total line; the telebirr branding is graphical (no naming text).
import { tbAnn, type Ann } from './mistral-012.ts';

/** The screen as OCR markdown. */
export const screen = (o: { headline?: string; fee?: string | null; feeLabel?: string; ref?: string; type?: string; extra?: string[] } = {}) =>
  ['Successful', `# ${o.headline ?? '-3,006.00 (ETB)'}`, 'Transaction Time: 16/12/2026 15:26:10', `Transaction Type: ${o.type ?? 'Transfer Money'}`, 'Transaction To: SAMPLE MERCHANT', `Transaction Number: ${o.ref ?? 'QAH3D5K7M2'}`,
    ...(o.fee === null ? [] : [`${o.feeLabel ?? 'Service Fee'}: ${o.fee ?? '-6.00 ETB'}`]), ...(o.extra ?? []), 'Finished'].join('\n');
/** What the managed engine plausibly returned for it: the headline in principal_amount with no label, no total, no provider. */
export const headlineAnn = (over: Ann = {}): Ann =>
  tbAnn({ provider: 'unknown', provider_evidence: null, reference: 'QAH3D5K7M2', reference_visible_text: 'Transaction Number: QAH3D5K7M2', stated_status: 'Successful', currency: 'ETB',
    principal_amount: '-3,006.00 (ETB)', principal_label: null, service_fee: '-6.00 ETB', total_debit: null, transaction_date: '16/12/2026', transaction_time: '15:26:10', receiver_account_suffix: null, ...over });

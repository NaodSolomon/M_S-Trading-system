// MC-CBE-BROWSER-001: OWNER-RUN diagnostic. Does an ordinary headless Chromium, opening the official CBE receipt page, receive the
// page's own transaction-detail JSON? Standalone: no Worker, D1, Telegram, email or payment code is imported or contacted, and
// nothing is credited, claimed, allocated or approved. Since MC-CBE-BROWSER-002 the browser part is the processor's own
// (services/receipt-processor/cbe-browser.mjs, reached through cbe-receipt.mjs), with the processor's link validation, fixed
// endpoint and JSON mapper, so "compatible" here means exactly what the pipeline would accept.
//
// It prints ONE sanitized report: booleans, an HTTP status, an error category and timings. Never a link, token, reference,
// name, account, amount, cookie or raw response. Run it only when CBE's permission for automated access is established
// (CBE_AUTOMATED_ACCESS_AUTHORIZED=yes); an access refusal or challenge stops the run, it is never retried or worked around.
//
//   $s = Read-Host 'CBE receipt link' -AsSecureString
//   $env:CBE_RECEIPT_LINK = [System.Net.NetworkCredential]::new('', $s).Password
//   $env:CBE_AUTOMATED_ACCESS_AUTHORIZED = 'yes'
//   node scripts/cbe-browser-probe.mjs ; Remove-Item Env:CBE_RECEIPT_LINK
//
// Optional: CBE_EXPECTED_RECEIVER_SUFFIX (last 4 digits of the merchant account), CBE_BROWSER_PATH (a Chromium/Chrome/Edge
// executable instead of Playwright's headless shell), CBE_BROWSER_BLOCK_RESOURCES=off (do not drop images/media/fonts).
import { lookup as dnsLookup } from 'node:dns/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const cbe = await import('../services/receipt-processor/cbe-receipt.mjs');
const core = await cbe.browserTransport();

export const ALLOWED_HOSTS = core.ALLOWED_HOSTS;
export const hostRules = core.hostRules;
const SUCCESS_STATUS = /^(complete|completed|success|successful)$/; // same words as apps/worker/src/device/sms.ts OK_STATUS
const FIELD_NAME = /^[A-Za-z0-9_]{1,40}$/;

/** Judge the response with the pipeline's own mapper. Returns the report fields and the error category (null = compatible). */
function judge(data, version, expectedSuffix) {
  const f = cbe.officialReceiptFacts(data, version);
  if (!f) return { fields: { schema: 'unrecognized' }, issues: ['schema_not_recognized'], category: 'financial_schema_incompatible' };
  const missing = [];
  const incompatible = [];
  if (f.reference === undefined) missing.push('reference');
  if (f.currency === undefined) missing.push('currency');
  else if (f.currency !== 'ETB') incompatible.push('currency_not_etb');
  else if (f.amountMinor === undefined) missing.push('principal');
  if (f.receiverSuffix === undefined) missing.push('receiving_account');
  else if (expectedSuffix && f.receiverSuffix !== expectedSuffix) {
    incompatible.push('receiving_account_mismatch');
    // 002: the merchant's digits on the PAYER (debit) side: the link came from a payment the merchant SENT, not received.
    if (f.payerSuffix === expectedSuffix) incompatible.push('expected_account_is_payer_side');
  }
  if (f.status === undefined) missing.push('status');
  else if (!SUCCESS_STATUS.test(f.status)) incompatible.push('status_not_success');
  if (f.occurredAt === undefined) missing.push('timestamp'); // 040: the Worker credits nothing without it
  if (f.conflict) incompatible.push('conflicting_values');
  return {
    fields: {
      schema: version,
      referenceIsFT: f.reference !== undefined,
      principalAvailable: f.amountMinor !== undefined,
      currencyAvailable: f.currency !== undefined,
      receivingAccountAvailable: f.receiverSuffix !== undefined,
      transactionStatusAvailable: f.status !== undefined,
      timestampAvailable: f.occurredAt !== undefined,
    },
    issues: [...incompatible, ...missing.map((m) => `${m}_missing`)],
    category: incompatible.length ? 'financial_schema_incompatible' : missing.length ? 'missing_financial_fields' : null,
  };
}

/**
 * @param {string} link the official receipt link (never logged)
 * @param {{authorized?: boolean, expectedReceiverSuffix?: string, executablePath?: string, blockResources?: boolean,
 *   navMs?: number, totalMs?: number, signal?: AbortSignal, resolve?: Function, fulfill?: Function, onBrowser?: Function}} [opts]
 */
export async function probeReceipt(link, opts = {}) {
  const { category, data, version, report: transport } = await core.observeTransactionDetail(link, { ...opts, resolve: opts.resolve ?? dnsLookup, chromium, handleSIGINT: true });
  const report = {
    linkVersion: cbe.receiptEndpoints(link).at(-1)?.version ?? null, // 040: the kind of link; endpointVersion is what the page asked
    ...transport,
    schema: null,
    referenceIsFT: false,
    principalAvailable: false,
    currencyAvailable: false,
    receivingAccountAvailable: false,
    transactionStatusAvailable: false,
    timestampAvailable: false,
    financialSchemaCompatible: false,
    issues: [],
    fieldNames: [],
    errorCategory: category,
  };
  if (category === null) {
    const names = (o, prefix = '') => Object.keys(o ?? {}).filter((k) => FIELD_NAME.test(k)).sort().slice(0, 40).map((k) => prefix + k);
    report.fieldNames = [...names(data), ...(version === 'v2' && !Array.isArray(data.payment) && typeof data.payment === 'object' ? names(data.payment, 'payment.') : [])];
    const j = judge(data, version, opts.expectedReceiverSuffix);
    Object.assign(report, j.fields);
    report.issues = j.issues;
    report.errorCategory = j.category;
  }
  report.financialSchemaCompatible = report.errorCategory === null;
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = process.env;
  const report = await probeReceipt(env.CBE_RECEIPT_LINK, {
    authorized: env.CBE_AUTOMATED_ACCESS_AUTHORIZED === 'yes',
    expectedReceiverSuffix: /^\d{4}$/.test(env.CBE_EXPECTED_RECEIVER_SUFFIX ?? '') ? env.CBE_EXPECTED_RECEIVER_SUFFIX : undefined,
    executablePath: env.CBE_BROWSER_PATH,
    blockResources: env.CBE_BROWSER_BLOCK_RESOURCES !== 'off',
  });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.errorCategory === null ? 0 : 1);
}

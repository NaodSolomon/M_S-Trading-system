// MC-AUDIT-001 diagnostic (audit only): what the production extractor returns for neutral, invented wordings.
// Shows which sentence and label forms the parser supports. Invented text; not provider samples.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { extractReceiptDetails } = await import(pathToFileURL(resolve(import.meta.dirname, '../../../../packages/domain/src/index.ts')).href);
const probes = {
  'label/value row': 'Transaction number TBSYN12345\nAmount 3,000.00 ETB\nStatus Completed',
  'sentence, "number is"': 'Your transaction number is TBSYN12345. You have transferred ETB 3,000.00 to QA Shop.',
  'sentence + fee sentence': 'You have transferred ETB 3,000.00 to QA Shop. Your transaction number is TBSYN12345. The service fee is ETB 1.00 and VAT is ETB 0.15.',
  'sentence, "payment of"': 'A payment of ETB 3,000.00 has been made. Reference: TBSYN12345',
  'sentence, "payment of" + fee': 'A payment of ETB 3,000.00 has been made. Reference: TBSYN12345. A service fee of ETB 1.00 was applied.',
  'status wraps': 'Reference TBSYN12345 and the status is\nCOMPLETED.',
  'status same line': 'The status is COMPLETED.',
  'hyphenated reference': 'Reference AB-C-D01-X\nAmount 3,000.00 ETB',
  'amount without decimals, Birr': 'Amount 3000 Birr\nReference TBSYN12345',
  'OCR letter O in amount': 'Amount 3,0O0.00 ETB\nReference TBSYN12345',
  'total only': 'Total debit 3,001.20 ETB\nReference TBSYN12345',
  'principal + total': 'Principal 3,000.00 ETB\nTotal debit 3,001.20 ETB\nBalance 12,400.00 ETB',
  'two labelled amounts': 'Amount 3,000.00 ETB\nTransferred amount 3,300.00 ETB',
};
for (const [name, text] of Object.entries(probes)) console.log(name.padEnd(30), JSON.stringify(extractReceiptDetails(text)));

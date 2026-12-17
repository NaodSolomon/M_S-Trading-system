// 033L: the founder approved the 032 Amharic wording for two reviewer decisions. It must stay byte-for-byte as approved.
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '../../apps/worker/src/telegram/messages.ts';
import { manualRejectView } from '../../apps/worker/src/telegram/customer.ts';

const FOUNDER = {
  manual_wrong_account: '⚠️ ይህ ክፍያ በተመደበው የመቀበያ ሂሳባችን በኩል መድረሱን ማረጋገጥ አልቻልንም። እባክዎ ደረሰኝዎን ያረጋግጡ ወይም የደንበኞች ድጋፍን ያነጋግሩ።',
  manual_failed: '⚠️ ይህ ግብይት በተሳካ ሁኔታ መጠናቀቁን ማረጋገጥ አልቻልንም። እባክዎ የግብይቱን ሁኔታ ከክፍያ አገልግሎት ሰጪዎ ጋር ያረጋግጡ ወይም የደንበኞች ድጋፍን ያነጋግሩ።',
} as const;

describe('033L founder-approved Amharic (P-032-01, P-032-02)', () => {
  it('keeps the exact approved Amharic and an English counterpart', () => {
    for (const [key, am] of Object.entries(FOUNDER) as [keyof typeof FOUNDER, string][]) {
      const m = MESSAGES[key];
      expect(m.am).toBe(am);
      expect(m.approved).toBe(true);
      expect(m.en.startsWith('⚠️ ')).toBe(true);
      expect(m.en).toMatch(/contact customer support\.$/);
    }
    expect(MESSAGES.manual_wrong_account.ids).toBe('P-032-01');
    expect(MESSAGES.manual_failed.ids).toBe('P-032-02');
  });
  it('maps each recorded reviewer reason to its own message and nothing else to them', () => {
    expect(manualRejectView('wrong_receiving_account')).toBe('manual_wrong_account');
    expect(manualRejectView('failed_payment')).toBe('manual_failed');
    for (const code of ['insufficient_amount', 'transaction_already_used', 'payment_not_found', 'resubmission_requested']) expect(manualRejectView(code)).toBeNull();
  });
});

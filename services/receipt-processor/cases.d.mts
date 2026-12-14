export interface ReceiptCase {
  id: string;
  type?: string;
  provider?: 'cbe' | 'telebirr';
  exp: Record<string, unknown>;
  absent?: string[];
  outcome: string;
  handling: string;
  make: () => Promise<Uint8Array>;
}
export const CASES: ReceiptCase[];
export const FLAGS: string[];
export function classify(c: ReceiptCase, r: unknown): string;

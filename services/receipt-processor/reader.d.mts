export interface ReceiptFields {
  provider?: 'cbe' | 'telebirr';
  reference?: string;
  amountMinor?: number;
  payerSuffix?: string;
  receiverSuffix?: string;
  status?: string;
  occurredAt?: string;
  qrReference?: string;
  conflict?: boolean;
  uncertain?: boolean;
}
export type ReadResult = { ok: true; fields: ReceiptFields; timingsMs: Record<string, number> } | { ok: false; error: string };
export const LIMITS: Record<string, number>;
export function sniff(b: Uint8Array): 'png' | 'jpeg' | 'webp' | 'pdf' | null;
export function imageSize(b: Uint8Array, type: string): { w: number; h: number } | null;
export function permittedFields(d: Record<string, unknown>): ReceiptFields;
export function combine(text: string, qr: string | null): ReceiptFields;
export function createReader(opts?: { jobMs?: number }): Promise<{ read(input: Uint8Array | ArrayBuffer): Promise<ReadResult>; close(): Promise<void> }>;

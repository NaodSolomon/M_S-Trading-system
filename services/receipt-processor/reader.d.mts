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
/** 007F: processor-internal fields: plus currency evidence, removed by workerResult() before anything is posted. */
export interface ReaderFields extends ReceiptFields {
  currency?: 'ETB' | 'foreign' | 'conflict' | 'unclear';
}
export type ReadResult = { ok: true; fields: ReaderFields; timingsMs: Record<string, number> } | { ok: false; error: string };
export const LIMITS: Record<string, number>;
export function sniff(b: Uint8Array): 'png' | 'jpeg' | 'webp' | 'pdf' | null;
export function imageSize(b: Uint8Array, type: string): { w: number; h: number } | null;
export function permittedFields(d: Record<string, unknown>): ReceiptFields;
export function combine(text: string, qr: string | null): ReaderFields;
export function createReader(opts?: { jobMs?: number }): Promise<{ read(input: Uint8Array | ArrayBuffer): Promise<ReadResult>; close(): Promise<void> }>;

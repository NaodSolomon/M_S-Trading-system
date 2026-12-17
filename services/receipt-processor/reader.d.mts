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
/** MC-037P: the telebirr PDF check: the QR's exact transaction number, and the printed 10-character tokens unless the QR equals `confirm`. */
export type TelebirrPdfCheck = { ok: true; telebirrPdf: { qr: string | null; printed?: string[] }; timingsMs: Record<string, number> } | { ok: false; error: string };
export function telebirrQrReference(qr: unknown): string | null;
export function tenCharTokens(text: string): string[];
type ReadOpts = { nativeOnly?: boolean; profile?: string | null; deadline?: number | null };
export function createReader(opts?: { jobMs?: number; engine?: string; diagnostics?: boolean }): Promise<{
  read(input: Uint8Array | ArrayBuffer, opts: ReadOpts & { telebirrPdf: { confirm: string | null } }): Promise<TelebirrPdfCheck>;
  read(input: Uint8Array | ArrayBuffer, opts?: ReadOpts): Promise<ReadResult>;
  close(): Promise<void>;
}>;

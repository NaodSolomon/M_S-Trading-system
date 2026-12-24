import type { CbeReceiptFacts } from '@mc/domain';

export type RetrievalErrorCode = 'host_not_allowed' | 'redirect_not_allowed' | 'private_destination' | 'too_many_redirects' | 'timeout' | 'unavailable' | 'network' | 'http_error' | 'too_large' | 'unsupported';
export type EnrichmentError = RetrievalErrorCode | 'unreadable' | 'internal';
export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}
export type Getter = (url: string, o: { timeoutMs: number; maxBytes: number }) => Promise<HttpResponse>;
export type Retrieved = { ok: true; kind: 'html' | 'pdf' | 'image'; body: Buffer } | { ok: false; error: RetrievalErrorCode; status?: number };
export type EnrichmentStep = { route: 'json' | 'page'; status: number | null; error: string | null; ms: number; category?: string; version?: 'legacy' | 'v2'; observed?: string };
export type EnrichmentResult = { ok: true; source: 'json' | 'html' | 'pdf' | 'image'; route: string; fields: CbeReceiptFacts } | { ok: false; error: EnrichmentError };
// category and refused: set by the browser transport (cbe-browser.mjs) only; refused = 401/403/access challenge, final.
export type Detail = { ok: true; data: Record<string, unknown>; version?: 'legacy' | 'v2' } | { ok: false; error: RetrievalErrorCode | 'unreadable' | 'internal'; status?: number; category?: string; refused?: boolean; observed?: string };
export interface Reader {
  read(bytes: Uint8Array, opts?: unknown): Promise<unknown>;
  close(): Promise<void>;
}

export const RETRIEVAL: { hopMs: number; totalMs: number; maxBytes: number; maxRedirects: number };
export class RetrievalError extends Error {
  constructor(code: RetrievalErrorCode);
  code: RetrievalErrorCode;
}
export function isApprovedRedirect(raw: string): boolean;
export function isPublicAddress(ip: string): boolean;
export function safeLookup(
  resolve?: (host: string, o: { all: true }, cb: (err: Error | null, addrs?: { address: string; family: number }[]) => void) => void,
): (hostname: string, options: { all?: boolean } | undefined, cb: (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void) => void;
export function httpsGet(url: string, o?: { timeoutMs?: number; maxBytes?: number; lookup?: unknown; accept?: string }): Promise<HttpResponse>;
export function transactionDetailUrl(receiptUrl: string): string | null;
export function receiptEndpoints(receiptUrl: unknown): { version: 'legacy' | 'v2'; url: string }[];
export function retrieveTransactionDetail(receiptUrl: string, o?: { get?: (url: string, o: { timeoutMs: number; maxBytes: number; accept: string }) => Promise<HttpResponse>; hopMs?: number }): Promise<Detail>;
export function browserTransport(): Promise<typeof import('./cbe-browser.mjs')>;
export function fromTransactionDetail(d: Record<string, unknown>): CbeReceiptFacts;
export function officialReceiptFacts(data: Record<string, unknown>, version?: 'legacy' | 'v2'): CbeReceiptFacts | null;
export function contentKind(headers: Record<string, unknown>, body: Uint8Array): 'html' | 'pdf' | 'image' | null;
export function retrieveReceipt(url: string, o?: { get?: Getter; now?: () => number; hopMs?: number; totalMs?: number; maxBytes?: number; maxRedirects?: number }): Promise<Retrieved>;
export function htmlToText(html: string): string;
export function enrichmentFields(f: Record<string, unknown>): CbeReceiptFacts;
export function fromReaderResult(r: { fields?: Record<string, unknown> }): CbeReceiptFacts;
export function enrichReceipt(url: string, o: { reader: Reader; retrieve?: (url: string) => Promise<Retrieved>; detail?: ((url: string) => Promise<Detail>) | null; trace?: EnrichmentStep[] | null; pageFallback?: boolean }): Promise<EnrichmentResult>;
export function describeEnrichment(jobId: string, trace: EnrichmentStep[], result: EnrichmentResult, workerStatus: number): string;
export function serialReader<R extends Reader>(reader: R): R;
export function createEnrichmentWorker(o: {
  api: (path: string, init?: RequestInit) => Promise<Response>;
  reader: Reader;
  retrieve?: (url: string) => Promise<Retrieved>;
  detail?: ((url: string) => Promise<Detail>) | null;
  log?: (msg: string) => void;
  pageFallback?: boolean;
}): { runOnce(): Promise<'idle' | 'done' | 'error'> };

import type { Detail } from './cbe-receipt.mjs';

export interface BrowserOptions {
  authorized?: boolean;
  executablePath?: string;
  blockResources?: boolean;
  navMs?: number;
  totalMs?: number;
  signal?: AbortSignal;
  resolve?: (host: string, o: { all: true }) => Promise<{ address: string; family: number }[]>;
  fulfill?: (u: URL, req: { method(): string }) => Promise<{ status: number; headers?: Record<string, string>; contentType?: string; body?: string }>;
  onBrowser?: (browser: { isConnected(): boolean }) => void;
  chromium?: unknown;
  handleSIGINT?: boolean;
}
export interface TransportReport {
  browserStarted: boolean;
  navigationSucceeded: boolean;
  pageHttpStatus: number | null;
  transactionResponseObserved: boolean;
  transactionHttpStatus: number | null;
  validJson: boolean;
  observed: { responses: number; blockedRequests: number; blockedHosts: string[] };
  browserStartMs: number | null;
  elapsedMs: number;
  cleanedUp: boolean | null;
}

export const ALLOWED_HOSTS: Set<string>;
export function hostRules(pins: Map<string, string>): string;
export function statusCategory(status: number): string;
export function observeTransactionDetail(link: unknown, o?: BrowserOptions): Promise<{ category: string | null; data?: Record<string, unknown>; report: TransportReport }>;
export function retrieveTransactionDetailViaBrowser(receiptUrl: unknown, o?: BrowserOptions): Promise<Detail>;

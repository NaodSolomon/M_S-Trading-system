import type { Detail } from './cbe-receipt.mjs';

export interface BrowserOptions {
  authorized?: boolean;
  executablePath?: string;
  blockResources?: boolean;
  navMs?: number;
  totalMs?: number;
  graceMs?: number;
  signal?: AbortSignal;
  resolve?: (host: string, o: { all: true }) => Promise<{ address: string; family: number }[]>;
  fulfill?: (u: URL, req: { method(): string; headers(): Record<string, string> }) => Promise<{ status: number; headers?: Record<string, string>; contentType?: string; body?: string }>;
  onBrowser?: (browser: { isConnected(): boolean }) => void;
  chromium?: unknown;
  handleSIGINT?: boolean;
}
export interface TransportReport {
  browserStarted: boolean;
  navigationSucceeded: boolean;
  pageHttpStatus: number | null;
  endpointVersion: 'legacy' | 'v2' | null;
  transactionRequestSent: boolean;
  transactionRequestError: string | null;
  transactionResponseObserved: boolean;
  transactionHttpStatus: number | null;
  transactionContentType: string | null;
  validJson: boolean;
  observed: { responses: number; blockedRequests: number; blockedHosts: string[]; otherJson: string[] };
  browserStartMs: number | null;
  elapsedMs: number;
  cleanedUp: boolean | null;
  warm?: boolean;
}

export const ALLOWED_HOSTS: Set<string>;
export function hostRules(pins: Map<string, string>): string;
export function statusCategory(status: number): string;
export function observeTransactionDetail(link: unknown, o?: BrowserOptions): Promise<{ category: string | null; data?: Record<string, unknown>; version?: 'legacy' | 'v2'; report: TransportReport }>;
export function retrieveTransactionDetailViaBrowser(receiptUrl: unknown, o?: BrowserOptions): Promise<Detail>;

export interface PoolHealth {
  concurrency: number;
  active: number;
  peakActive: number;
  browserStarts: number;
  browserCrashes: number;
  browserRecycles: number;
  launchFailures: number;
  contextCleanupFailures: number;
  browsersAlive: number;
  launchBackoff: boolean;
  outcomes: Record<string, number>;
  coldMs: { n: number; p50: number | null; p95: number | null; max: number | null };
  warmMs: { n: number; p50: number | null; p95: number | null; max: number | null };
}
export interface BrowserPool {
  observe(link: unknown, o?: BrowserOptions): ReturnType<typeof observeTransactionDetail>;
  retrieve(receiptUrl: unknown, o?: BrowserOptions): Promise<Detail>;
  health(): PoolHealth;
  close(): Promise<boolean>;
}
export const MAX_RETRIEVAL_CONCURRENCY: number;
export function retrievalConcurrencyFromEnv(env: Record<string, string | undefined>): number;
export function createBrowserPool(cfg?: { concurrency?: number; recycleAfter?: number; idleCloseMs?: number; maxLaunchFailures?: number; launchBackoffMs?: number; chromium?: unknown; executablePath?: string; now?: () => number }): BrowserPool;

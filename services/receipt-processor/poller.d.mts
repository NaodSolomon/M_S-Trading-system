export const RETRY_INTERVAL_MS: number;
export const IDLE_MS: number;
export const MAX_RETRY_AFTER_MS: number;
export const LEASE_MARGIN_MS: number;
export const POST_RESERVE_MS: number;
export const DISCONNECTED_AFTER: number;
export function retryAfterMs(value: string | null | undefined, nowMs: number): number;
export interface ProcessorHealth {
  ok: true;
  alive: true;
  ready: boolean;
  status: 'starting' | 'operational' | 'busy' | 'reconnecting' | 'disconnected' | 'configuration_error' | 'stopping';
  busy: boolean;
  startedAt: string;
  lastPollOk: string | null;
  consecutiveFailures: number;
  lastFailureCategory: string | null;
  nextRetryAt: string | null;
  processed: number;
  failed: number;
}
export function createPoller(o: {
  api: (path: string, init?: RequestInit) => Promise<Response>;
  reader: { read(bytes: Uint8Array, opts: { deadline: number }): Promise<unknown> };
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  log?: (msg: string) => void;
  once?: boolean;
  onEnrichmentDue?: () => void;
  onSmsDue?: () => void;
}): { run(): Promise<number>; stop(): void; health(): ProcessorHealth; state: Omit<ProcessorHealth, 'ok' | 'alive' | 'ready'> };

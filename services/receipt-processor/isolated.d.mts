import type { ReadResult } from './reader.mjs';
export function createIsolatedReader(opts?: { jobMs?: number; graceMs?: number; heapMb?: number; recycleMb?: number; onEvent?: (e: string) => void }): {
  read(bytes: Uint8Array | ArrayBuffer, opts?: { nativeOnly?: boolean; profile?: string | null; deadline?: number }): Promise<ReadResult>;
  close(): Promise<void>;
  pid(): number | null;
  usage(): { maxRssKb: number; rssKb: number; cpuMs: number; pid: number } | null;
};
export function childEnv(env: Record<string, string | undefined>): Record<string, string | undefined>;

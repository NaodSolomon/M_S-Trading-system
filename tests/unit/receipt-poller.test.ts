// WO-118..121: the receipt processor loop on a fake clock (no real waiting). The Worker and the reader are mocks;
// these tests are about retry timing, recovery and safety, not OCR.
import { describe, expect, it } from 'vitest';
import { DISCONNECTED_AFTER, MAX_RETRY_AFTER_MS, RETRY_INTERVAL_MS, createPoller, retryAfterMs } from '../../services/receipt-processor/poller.mjs';

type Reply = { status: number; body?: unknown; headers?: Record<string, string>; chunks?: (Uint8Array | Error)[] } | Error;
type Script = (path: string, n: number, init?: RequestInit) => Reply;

const JOB = { id: 'job-abcdef-1', lease: 'lease-1', kind: 'photo', leaseMs: 120_000, maxBytes: 1000 };
const FIELDS = { ok: true, fields: { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 330000 }, timingsMs: { total: 10 } };
const netErr = () => Object.assign(new TypeError('fetch failed'), { name: 'TypeError' });

function harness(script: Script, { once = true, callMs = 0, read = async (_b: Uint8Array): Promise<unknown> => FIELDS, blockSleep = false } = {}) {
  let t = 1_000_000;
  const calls: { path: string; start: number; end: number; body?: string }[] = [];
  const sleeps: number[] = [];
  const logs: string[] = [];
  const counts = new Map<string, number>();
  let inflight = 0;
  let maxInflight = 0;
  let reads = 0;
  const api = async (path: string, init?: RequestInit) => {
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    const key = path.split('/').pop()!;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const start = t;
    await Promise.resolve();
    t += callMs;
    calls.push({ path: key, start, end: t, body: init?.body as string | undefined });
    inflight--;
    const r = script(key, n, init);
    if (r instanceof Error) throw r;
    return {
      status: r.status,
      ok: r.status >= 200 && r.status < 300,
      headers: new Headers(r.headers ?? {}),
      json: async () => r.body,
      body: (async function* () {
        for (const c of r.chunks ?? [new Uint8Array([1, 2, 3])]) {
          if (c instanceof Error) throw c;
          yield c;
        }
      })(),
    } as unknown as Response;
  };
  const sleep = (ms: number, signal: AbortSignal) => {
    sleeps.push(ms);
    if (ms !== Infinity && !blockSleep) {
      t += ms;
      return Promise.resolve();
    }
    return new Promise<void>((ok) => (signal.aborted ? ok() : signal.addEventListener('abort', () => ok(), { once: true })));
  };
  const reader = {
    read: async (b: Uint8Array) => {
      reads++;
      return read(b);
    },
  };
  const p = createPoller({ api, reader, now: () => t, sleep, log: (m: string) => logs.push(m), once });
  return { p, calls, sleeps, logs, get reads() { return reads; }, get maxInflight() { return maxInflight; }, now: () => t };
}

const lease200 = (n: number, jobs = 1) => (n <= jobs ? { status: 200, body: JOB } : { status: 204 });

describe('WO-118 fixed 4-second reconnection', () => {
  it('Worker unavailable for several polls: retries every 4 s, then resumes automatically', async () => {
    const h = harness((path, n) => (n <= 5 ? netErr() : { status: 204 }));
    expect(await h.p.run()).toBe(0);
    expect(h.sleeps).toEqual([4000, 4000, 4000, 4000, 4000]);
    expect(h.p.state.consecutiveFailures).toBe(0);
    expect(h.logs.join('\n')).toMatch(/reconnected after 5 failed poll/);
  });

  it('every transient class waits exactly 4 s: refused, timeout, 500, 502, 503, 504', async () => {
    const seq: Reply[] = [netErr(), Object.assign(new Error('t'), { name: 'TimeoutError' }), { status: 500 }, { status: 502 }, { status: 503 }, { status: 504 }];
    const h = harness((_, n) => seq[n - 1] ?? { status: 204 });
    expect(await h.p.run()).toBe(0);
    expect(h.sleeps).toEqual(Array(6).fill(RETRY_INTERVAL_MS));
  });

  it('the 4 s starts after the failed attempt finishes (a 30 s timeout is followed by a request 4 s later)', async () => {
    const h = harness((_, n) => (n <= 3 ? Object.assign(new Error('t'), { name: 'TimeoutError' }) : { status: 204 }), { callMs: 30_000 });
    await h.p.run();
    for (let i = 1; i < h.calls.length; i++) expect(h.calls[i]!.start - h.calls[i - 1]!.end).toBe(4000);
  });

  it('extended outage (500 failed polls): never gives up, recovers, logs stay bounded', async () => {
    const h = harness((_, n) => (n <= 500 ? { status: 503 } : { status: 204 }));
    expect(await h.p.run()).toBe(0);
    expect(h.sleeps.length).toBe(500);
    expect(h.sleeps.every((s) => s === 4000)).toBe(true);
    expect(h.p.state.consecutiveFailures).toBe(0);
    expect(h.p.state.lastPollOk).not.toBeNull();
    expect(h.logs.filter((l) => l.startsWith('poll failed')).length).toBeLessThanOrEqual(3 + Math.ceil(500 / 15));
  });

  it('health: reconnecting -> disconnected after the threshold (not ready), busy while reading (ready), back to operational', async () => {
    const seen: string[] = [];
    const ref: { p?: ReturnType<typeof createPoller> } = {};
    const snap = () => seen.push(`${ref.p!.health().status}:${ref.p!.health().ready}`);
    const h = harness(
      (path, n) => {
        snap();
        if (path !== 'lease') return { status: 200, body: { ok: true } };
        return n <= DISCONNECTED_AFTER + 1 ? { status: 503 } : n === DISCONNECTED_AFTER + 2 ? { status: 200, body: JOB } : { status: 204 };
      },
      { read: async () => (snap(), FIELDS) },
    );
    ref.p = h.p;
    await h.p.run();
    expect(seen[0]).toBe('starting:false');
    expect(seen[1]).toBe('reconnecting:false');
    expect(seen[DISCONNECTED_AFTER + 1]).toBe('disconnected:false');
    expect(seen).toContain('busy:true');
    expect(seen.at(-1)).toBe('operational:true'); // the final empty poll
  });

  it('never two requests at once', async () => {
    const h = harness((path, n) => (path === 'lease' ? (n <= 3 ? netErr() : lease200(n - 3, 2)) : path === 'file' ? { status: 200 } : { status: 200, body: { ok: true } }), { callMs: 10 });
    await h.p.run();
    expect(h.maxInflight).toBe(1);
  });

  it('invalid token: explicit configuration error, one request, no retry; --once exits 1', async () => {
    const h = harness(() => ({ status: 401 }));
    expect(await h.p.run()).toBe(1);
    expect(h.calls).toHaveLength(1);
    expect(h.p.health()).toMatchObject({ ready: false, status: 'stopping' });
    expect(h.logs.join('\n')).toMatch(/configuration error: token rejected \(401\).*not retrying/);
  });

  it('invalid token without --once: stays up reporting configuration_error (no restart loop) until stopped', async () => {
    const h = harness(() => ({ status: 403 }), { once: false });
    const run = h.p.run();
    await new Promise((r) => setTimeout(r, 5));
    expect(h.p.health()).toMatchObject({ alive: true, ready: false, status: 'configuration_error', lastFailureCategory: 'auth_rejected' });
    expect(h.calls).toHaveLength(1);
    h.p.stop();
    expect(await run).toBe(1);
    expect(h.calls).toHaveLength(1);
  });

  it('429 respects Retry-After (seconds or date), at least 4 s, at most 5 min', async () => {
    const seq: Reply[] = [{ status: 429, headers: { 'retry-after': '30' } }, { status: 429 }, { status: 429, headers: { 'retry-after': '0' } }, { status: 429, headers: { 'retry-after': '9999' } }];
    const h = harness((_, n) => seq[n - 1] ?? { status: 204 });
    await h.p.run();
    expect(h.sleeps).toEqual([30_000, 4000, 4000, MAX_RETRY_AFTER_MS]);
    expect(retryAfterMs(new Date(1_000_000 + 12_000).toUTCString(), 1_000_000)).toBeGreaterThanOrEqual(11_000);
  });

  it('graceful shutdown while waiting to retry: the wait is cancelled and run() returns at once', async () => {
    const h = harness(() => ({ status: 503 }), { once: false, blockSleep: true });
    const run = h.p.run();
    await new Promise((r) => setTimeout(r, 5));
    expect(h.p.health().nextRetryAt).not.toBeNull();
    h.p.stop();
    expect(await run).toBe(0);
    expect(h.calls).toHaveLength(1);
  });

  it('empty healthy queue keeps the 2 s idle poll', async () => {
    let n = 0;
    const h = harness(() => (++n > 3 ? { status: 401 } : { status: 204 }), { once: false });
    const run = h.p.run();
    await new Promise((r) => setTimeout(r, 5));
    h.p.stop();
    await run;
    expect(h.sleeps.slice(0, 3)).toEqual([2000, 2000, 2000]);
  });
});

describe('WO-119 download interruption recovery', () => {
  const post200 = { status: 200, body: { ok: true } };
  it('network down before the download: retried every 4 s, file read once, result posted once', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? (n <= 2 ? netErr() : { status: 200 }) : post200));
    expect(await h.p.run()).toBe(0);
    expect(h.sleeps).toEqual([4000, 4000]);
    expect(h.reads).toBe(1);
    expect(h.calls.filter((c) => c.path === 'result')).toHaveLength(1);
    expect(h.p.state.processed).toBe(1);
  });

  it('connection lost during the download: retried, recovered', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? (n === 1 ? { status: 200, chunks: [new Uint8Array([1]), Object.assign(new Error('socket'), { name: 'TypeError' })] } : { status: 200 }) : post200));
    expect(await h.p.run()).toBe(0);
    expect(h.reads).toBe(1);
    expect(h.sleeps).toEqual([4000]);
  });

  it('Worker cannot fetch from Telegram (502): retried; Worker 409 (customer cancelled during the outage): stop, nothing read or posted', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? (n === 1 ? { status: 502 } : { status: 409 }) : post200));
    expect(await h.p.run()).toBe(0);
    expect(h.reads).toBe(0);
    expect(h.calls.filter((c) => c.path === 'result')).toHaveLength(0);
    expect(h.logs.join('\n')).toMatch(/no longer leased/);
  });

  it('outage longer than the lease: gives up before the lease ends, posts nothing, keeps polling', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? netErr() : post200));
    expect(await h.p.run()).toBe(0);
    const fileCalls = h.calls.filter((c) => c.path === 'file');
    expect(fileCalls.at(-1)!.end).toBeLessThan(1_000_000 + JOB.leaseMs);
    expect(fileCalls.length).toBeGreaterThan(20);
    expect(h.calls.filter((c) => c.path === 'result')).toHaveLength(0);
    expect(h.calls.at(-1)!.path).toBe('lease'); // went back to polling
  });

  it('too large (413) and unsupported files: one failure result, never downloaded again', async () => {
    const big = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 413 } : post200));
    await big.p.run();
    expect(big.reads).toBe(0);
    expect(big.calls.filter((c) => c.path === 'file')).toHaveLength(1);
    expect(JSON.parse(big.calls.find((c) => c.path === 'result')!.body!)).toEqual({ ok: false, error: 'too_large' });
    const bad = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 200 } : post200), { read: async () => ({ ok: false, error: 'unsupported' }) });
    await bad.p.run();
    expect(bad.calls.filter((c) => c.path === 'file')).toHaveLength(1);
    expect(bad.p.state.failed).toBe(1);
  });

  it('a reader crash does not stop the processor: the next job is still processed', async () => {
    let n = 0;
    const h = harness((path, k) => (path === 'lease' ? lease200(k, 2) : path === 'file' ? { status: 200 } : post200), {
      read: async () => {
        if (++n === 1) throw new Error('boom');
        return FIELDS;
      },
    });
    expect(await h.p.run()).toBe(0);
    expect(h.p.state).toMatchObject({ processed: 1, failed: 1 });
    expect(h.logs.join('\n')).toMatch(/failed unexpectedly/);
  });
});

describe('WO-120 result submission recovery', () => {
  it('Worker down right after OCR, back before the lease ends: same result posted every 4 s, OCR not repeated', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 200 } : n <= 4 ? (n % 2 ? netErr() : { status: 503 }) : { status: 200, body: { ok: true } }));
    expect(await h.p.run()).toBe(0);
    expect(h.reads).toBe(1);
    const posts = h.calls.filter((c) => c.path === 'result');
    expect(posts).toHaveLength(5);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    expect(h.sleeps).toEqual([4000, 4000, 4000, 4000]);
    expect(h.logs.at(-1)).toMatch(/post 200/);
  });

  it('lost acknowledgement then 409 (already stored): stops, one read, no further posts', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 200 } : n === 1 ? netErr() : { status: 409 }));
    await h.p.run();
    expect(h.reads).toBe(1);
    expect(h.calls.filter((c) => c.path === 'result')).toHaveLength(2);
    expect(h.logs.at(-1)).toMatch(/post 409/);
  });

  it('cancelled or superseded by manual entry (409) and rejected body (400): one post, no retry', async () => {
    for (const status of [409, 400]) {
      const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 200 } : { status }));
      await h.p.run();
      expect(h.calls.filter((c) => c.path === 'result')).toHaveLength(1);
      expect(h.sleeps).toEqual([]);
    }
  });

  it('007C: a pre-007C Worker refusing the new evidence fields (400) gets one resend in the 007B shape, then never again', async () => {
    const withNew = { ok: true, fields: { ...FIELDS.fields, feeMinor: 500, totalMinor: 330500, direction: 'outgoing', reasons: ['status_missing'] }, timingsMs: { total: 10 } };
    for (const second of [200, 400]) {
      const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 200 } : { status: n === 1 ? 400 : second }), { read: async () => withNew });
      await h.p.run();
      const posts = h.calls.filter((c) => c.path === 'result').map((c) => JSON.parse(c.body!).fields);
      expect(posts).toHaveLength(2);
      expect(posts[0]).toEqual(withNew.fields);
      expect(posts[1]).toEqual(FIELDS.fields);
      expect(h.sleeps).toEqual([]);
    }
  });

  it('Worker down until the lease ends: stops posting before expiry (post 0), never re-reads', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 200 } : { status: 503 }));
    await h.p.run();
    const posts = h.calls.filter((c) => c.path === 'result');
    expect(posts.at(-1)!.end).toBeLessThan(1_000_000 + JOB.leaseMs);
    expect(h.reads).toBe(1);
    expect(h.logs.at(-1)).toMatch(/post 0/);
  });

  it('health carries no token, lease, reference or amount', async () => {
    const h = harness((path, n) => (path === 'lease' ? lease200(n) : path === 'file' ? { status: 200 } : { status: 200, body: { ok: true } }));
    await h.p.run();
    const s = JSON.stringify(h.p.health());
    for (const secret of ['lease-1', 'FT26SYN1001A', '330000', 'job-abcdef-1', 'Bearer']) expect(s).not.toContain(secret);
  });
});

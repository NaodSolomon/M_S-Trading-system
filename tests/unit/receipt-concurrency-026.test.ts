// MC-RECEIPT-PROCESSOR-CONCURRENCY-026: bounded parallel receipt slots. Everything here is SYNTHETIC and runs on a fake clock:
// the Worker is an in-memory model of /receipts/jobs (oldest-first lease, lease ends at the 120 s deadline, 15 s minimum,
// one re-offer, per-lease token, late results refused), and Mistral is a mocked fetch with MODELLED latency. The numbers
// printed are model results, not VPS or Mistral measurements.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CONCURRENCY, concurrencyFromEnv, createPoller } from '../../services/receipt-processor/poller.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { CONTRACTS, createBreaker, createMistralOcr, managedFromEnv } from '../../services/receipt-processor/mistral.mjs';
// @ts-expect-error untyped .mjs
import { memoryBudget } from '../../services/receipt-processor/state.mjs';
import { CBE_MD, TB_MD, v2Cbe, v2Tb } from '../fixtures/receipt-v2.ts';

const DEADLINE = 120_000; // ATTEMPT_DEADLINE_MS (core.ts)
const LEASE = 120_000; // LEASE_MS (receipts/index.ts)
const MIN_LEASE = 15_000; // MIN_LEASE_MS
const MAX_ATTEMPTS = 2; // one re-offer
const PNG = (i: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0, i & 255, (i >> 8) & 255]);

type Job = { id: string; n: number; createdAt: number; status: 'queued' | 'processing' | 'done' | 'failed'; lease: string | null; leaseEnd: number; attempts: number; leasedAt?: number; doneAt?: number; stored: number; result?: { ok: boolean; fields?: Record<string, unknown> } };

/** In-memory Worker: the lease, file and result rules of apps/worker/src/receipts/index.ts, on the fake clock. */
function fakeWorker({ lostAckOnce = new Set<string>() } = {}) {
  const jobs: Job[] = [];
  let seq = 0;
  let maxLeased = 0;
  const leasedNow = () => jobs.filter((j) => j.status === 'processing' && j.leaseEnd > Date.now()).length;
  const reply = (status: number, body?: unknown, bytes?: Uint8Array) =>
    ({ status, ok: status >= 200 && status < 300, headers: new Headers(), json: async () => body, body: (async function* () { if (bytes) yield bytes; })() }) as unknown as Response;
  const api = async (path: string, init: RequestInit = {}) => {
    await Promise.resolve();
    const now = Date.now();
    if (path === '/receipts/jobs/lease') {
      const job = jobs.find((j) => j.createdAt <= now && (j.status === 'queued' || (j.status === 'processing' && j.leaseEnd < now && j.attempts < MAX_ATTEMPTS)) && j.createdAt + DEADLINE - now >= MIN_LEASE);
      if (!job) return reply(204);
      const leaseMs = Math.min(LEASE, job.createdAt + DEADLINE - now);
      Object.assign(job, { status: 'processing', lease: `lease-${++seq}`, leaseEnd: now + leaseMs, attempts: job.attempts + 1, leasedAt: job.leasedAt ?? now });
      maxLeased = Math.max(maxLeased, leasedNow());
      return reply(200, { id: job.id, lease: job.lease, kind: 'photo', provider: null, leaseMs, maxBytes: 1_000_000 });
    }
    const parts = path.split('/');
    const id = parts[3]!;
    const what = parts[4];
    const job = jobs.find((j) => j.id === id)!;
    const lease = (init.headers as Record<string, string>)['x-receipt-lease'];
    if (job.status !== 'processing' || lease !== job.lease) return reply(409);
    if (what === 'file') return reply(200, undefined, PNG(job.n));
    if (now > job.createdAt + DEADLINE) return reply(409); // expired: never stored as current
    Object.assign(job, { status: 'done', doneAt: now, result: JSON.parse(String(init.body)), lease: null });
    job.stored++;
    if (lostAckOnce.delete(id)) throw Object.assign(new TypeError('fetch failed'), { name: 'TypeError' }); // stored, reply lost
    return reply(200, { ok: true });
  };
  return {
    api,
    jobs,
    add: (createdAt: number) => jobs.push({ id: `job-${String(jobs.length).padStart(5, '0')}`, n: jobs.length, createdAt, status: 'queued', lease: null, leaseEnd: 0, attempts: 0, stored: 0 }),
    get maxLeased() { return maxLeased; },
    /** Done, or past the point where the Worker would ever lease it again. */
    settled: () => jobs.every((j) => j.status === 'done' || Date.now() > j.createdAt + DEADLINE),
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** A reader that "reads" for latency(n) modelled ms (n = the receipt number carried in the file bytes). */
const timedReader = (latency: (n: number) => number, fail = (_n: number) => false) => ({
  read: async (b: Uint8Array) => {
    const n = (b[24] ?? 0) | ((b[25] ?? 0) << 8);
    await sleep(latency(n));
    if (fail(n)) throw new Error('synthetic reader crash');
    return { ok: true, fields: { reference: `QA${String(n).padStart(8, '0')}` } };
  },
});

async function drive(until: () => boolean, maxMs = 3 * 3_600_000) {
  const end = Date.now() + maxMs;
  while (!until() && Date.now() < end) {
    if (vi.getTimerCount() === 0) {
      await vi.advanceTimersByTimeAsync(0); // let promise chains settle; nothing left to wait for = done
      if (vi.getTimerCount() === 0 && !until()) break;
      continue;
    }
    await vi.advanceTimersToNextTimerAsync();
  }
}

type Run = { concurrency: number; jobs: number; done: number; expired: number; peak: number; maxLeased: number; perMin: number; waitP95: number | null; totalP95: number | null; totalMax: number | null };
async function simulate({ concurrency, count, gapMs = 0, latency = () => 6_000 }: { concurrency: number; count: number; gapMs?: number; latency?: (n: number) => number }): Promise<Run> {
  const w = fakeWorker();
  const t0 = Date.now();
  for (let i = 0; i < count; i++) w.add(t0 + i * gapMs);
  const p = createPoller({ api: w.api, reader: timedReader(latency), concurrency });
  const run = p.run();
  await drive(() => Date.now() >= t0 + (count - 1) * gapMs && w.settled());
  p.stop();
  await drive(() => false, 10_000);
  await run;
  const done = w.jobs.filter((j) => j.status === 'done');
  const p95 = (xs: number[]) => (xs.length ? (xs.sort((a, b) => a - b)[Math.ceil(0.95 * xs.length) - 1] ?? null) : null);
  const span = Math.max(...done.map((j) => j.doneAt!)) - t0;
  expect(w.jobs.every((j) => j.stored <= 1)).toBe(true); // never stored twice
  expect(p.health().peakActive).toBeLessThanOrEqual(concurrency);
  expect(w.maxLeased).toBeLessThanOrEqual(concurrency); // never leases a backlog that would sit idle
  return {
    concurrency, jobs: count, done: done.length, expired: count - done.length, peak: p.health().peakActive, maxLeased: w.maxLeased,
    perMin: done.length ? Math.round((done.length / Math.max(span, 1)) * 60_000 * 10) / 10 : 0,
    waitP95: p95(done.map((j) => j.leasedAt! - j.createdAt)), totalP95: p95(done.map((j) => j.doneAt! - j.createdAt)), totalMax: done.length ? Math.max(...done.map((j) => j.doneAt! - j.createdAt)) : null,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-17T08:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('026 configuration', () => {
  it('RECEIPT_PROCESSOR_CONCURRENCY: unset = 1; 1..8 accepted; anything else refuses to start', () => {
    expect(concurrencyFromEnv({})).toBe(1);
    expect(concurrencyFromEnv({ RECEIPT_PROCESSOR_CONCURRENCY: '' })).toBe(1);
    for (const ok of ['1', '2', '4', '8', ' 4 ']) expect(concurrencyFromEnv({ RECEIPT_PROCESSOR_CONCURRENCY: ok })).toBe(Number(ok));
    for (const bad of ['0', '9', '-1', '2.5', 'abc', '1e1', '0x2', '16']) expect(() => concurrencyFromEnv({ RECEIPT_PROCESSOR_CONCURRENCY: bad })).toThrow(/1 to 8/);
    expect(MAX_CONCURRENCY).toBe(8);
    expect(() => createPoller({ api: async () => new Response(null, { status: 204 }), reader: { read: async () => ({}) }, concurrency: 9 })).toThrow();
  });

  it('Mistral in-flight limit follows the slots; set below them, the processor refuses to start (no locally refused receipts)', () => {
    const base = { MANAGED_OCR: 'mistral', MISTRAL_API_KEY: 'test-mistral-key-NOT-REAL-0123456789', MANAGED_OCR_ENVIRONMENT: 'local', MANAGED_OCR_STATE_DIR: ':memory:' };
    expect(() => managedFromEnv({ ...base, RECEIPT_PROCESSOR_CONCURRENCY: '4', MANAGED_OCR_MAX_CONCURRENCY: '2' })).toThrow(/must not be below RECEIPT_PROCESSOR_CONCURRENCY/);
    expect(() => createMistralOcr({ apiKey: 'k', maxConcurrency: 0 })).toThrow(/1\.\.8/);
    expect(() => createMistralOcr({ apiKey: 'k', maxConcurrency: 9 })).toThrow(/1\.\.8/);
  });
});

describe('026 dispatcher (modelled 6 s Mistral latency, fake clock)', () => {
  const table: Run[] = [];
  afterAll(() => console.table(table));

  for (const concurrency of [1, 2, 4, 8])
    for (const count of [10, 20, 50])
      it(`burst of ${count} screenshots, concurrency ${concurrency}: bounded slots, each job stored at most once`, async () => {
        const r = await simulate({ concurrency, count });
        table.push(r);
        expect(r.peak).toBe(Math.min(concurrency, count));
        // Honest capacity: a burst larger than slots x (120 s / 6 s) cannot all meet the deadline.
        if (count * 6_000 <= concurrency * (DEADLINE - MIN_LEASE)) expect(r.expired).toBe(0);
        if (concurrency === 1 && count === 50) expect(r.expired).toBeGreaterThan(0);
      });

  it('sustained 50 screenshots/min (3,000/h) for 10 min: 8 slots keep up, 4 fall behind and say so', async () => {
    const at = (concurrency: number) => simulate({ concurrency, count: 500, gapMs: 1_200 });
    const r8 = await at(8);
    const r4 = await at(4);
    table.push(r8, r4);
    expect(r8.expired).toBe(0);
    expect(r8.totalMax!).toBeLessThan(DEADLINE);
    expect(r4.expired).toBeGreaterThan(0); // 4 x 10/min = 40/min < 50/min: the backlog grows; nothing pretends otherwise
  });

  it('one slow receipt (45 s) does not hold up the others', async () => {
    const w = fakeWorker();
    for (let i = 0; i < 10; i++) w.add(Date.now());
    const p = createPoller({ api: w.api, reader: timedReader((n) => (n === 0 ? 45_000 : 3_000)), concurrency: 4, once: true });
    const run = p.run();
    await drive(() => w.jobs.every((j) => j.status === 'done') && p.health().active === 0);
    // The 9 others finished in 3 rounds of 3 s on the 3 free slots while the slow one was still reading.
    expect(Math.max(...w.jobs.slice(1).map((j) => j.doneAt! - j.createdAt))).toBeLessThanOrEqual(9_000);
    expect(w.jobs[0]!.doneAt! - w.jobs[0]!.createdAt).toBe(45_000);
    await run;
  });

  it('a crashing read fails only its own job; the others finish and the processor keeps polling', async () => {
    const w = fakeWorker();
    for (let i = 0; i < 6; i++) w.add(Date.now());
    const p = createPoller({ api: w.api, reader: timedReader(() => 2_000, (n) => n === 2), concurrency: 4, once: true });
    const run = p.run();
    await drive(() => w.jobs.filter((j) => j.n !== 2).every((j) => j.status === 'done'));
    expect(p.health().failed).toBeGreaterThanOrEqual(1);
    p.stop();
    await drive(() => false, 5_000);
    expect(await run).toBe(0);
    expect(w.jobs[2]!.status).toBe('processing'); // left to its lease: the Worker re-offers it once, then times it out
  });

  it('processor restart with leased jobs: the old leases are refused, the new processor reads them once, each stored once', async () => {
    const w = fakeWorker();
    const t0 = Date.now();
    for (let i = 0; i < 4; i++) w.add(t0);
    // The first processor hangs (crash): its jobs stay leased. Leases here end before the deadline only if LEASE < DEADLINE, so
    // the model shortens them like a late re-offer would: the Worker re-offers an expired lease once.
    const hung = createPoller({ api: w.api, reader: timedReader(() => 200_000), concurrency: 4 });
    void hung.run();
    await drive(() => w.jobs.every((j) => j.status === 'processing'));
    for (const j of w.jobs) j.leaseEnd = Date.now() + 10_000; // what a short (late) lease looks like
    await vi.advanceTimersByTimeAsync(11_000);
    const fresh = createPoller({ api: w.api, reader: timedReader(() => 3_000), concurrency: 4, once: true });
    await (async () => {
      const run = fresh.run();
      await drive(() => w.jobs.every((j) => j.status === 'done'));
      await run;
    })();
    expect(w.jobs.map((j) => [j.attempts, j.stored])).toEqual(Array(4).fill([2, 1]));
    hung.stop();
    await drive(() => false, 200_000); // the hung reads finish late: their posts get 409, nothing stored again
    expect(w.jobs.every((j) => j.stored === 1)).toBe(true);
    expect(hung.health().leaseLost).toBe(4);
  });

  it('lost acknowledgement: stored once, the retried post gets 409 and is not stored again', async () => {
    const w = fakeWorker({ lostAckOnce: new Set(['job-00001']) });
    for (let i = 0; i < 3; i++) w.add(Date.now());
    const p = createPoller({ api: w.api, reader: timedReader(() => 1_000), concurrency: 2, once: true });
    const run = p.run();
    await drive(() => w.jobs.every((j) => j.status === 'done') && p.health().active === 0);
    await run;
    expect(w.jobs.map((j) => j.stored)).toEqual([1, 1, 1]);
  });

  it('health: slot and latency metrics, no receipt content', async () => {
    const w = fakeWorker();
    for (let i = 0; i < 5; i++) w.add(Date.now());
    const p = createPoller({ api: w.api, reader: timedReader(() => 4_000), concurrency: 2, once: true });
    const run = p.run();
    await drive(() => p.health().active === 2);
    expect(p.health()).toMatchObject({ concurrency: 2, active: 2, slotsFree: 0, status: 'busy', ready: true });
    await drive(() => w.jobs.every((j) => j.status === 'done') && p.health().active === 0);
    await run;
    const h = p.health();
    expect(h).toMatchObject({ processed: 5, failed: 0, peakActive: 2, active: 0, slotsFree: 2, leaseLost: 0, latencyMs: { jobs: 5 } });
    expect(h.latencyMs.p50).toBeGreaterThanOrEqual(4_000);
    expect(JSON.stringify(h)).not.toMatch(/QA0000|job-0|lease-/);
  });
});

describe('026 shared Mistral state under parallel jobs (mocked fetch, synthetic annotations)', () => {
  /** Mistral mock: identifies the receipt from the bytes it was sent and answers with that receipt's own annotation. */
  function mistral({ latencyMs = 5_000, first429 = false } = {}) {
    let calls = 0;
    let rateLimited = 0;
    const fetchImpl = vi.fn(async (_u: unknown, init: RequestInit) => {
      calls++;
      const url = JSON.parse(String(init.body)).document.image_url as string;
      const b = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      const n = (b[24] ?? 0) | ((b[25] ?? 0) << 8);
      await sleep(latencyMs);
      if (first429 && rateLimited === 0) {
        rateLimited++;
        return new Response('{}', { status: 429, headers: { 'retry-after': '1' } });
      }
      const cbe = n % 2 === 1;
      const ref = cbe ? `FT26SYN${String(n).padStart(4, '0')}A` : `QAS${String(n).padStart(7, '0')}`;
      const ann = cbe ? v2Cbe({ reference: ref }) : v2Tb({ reference: ref });
      const md = (cbe ? CBE_MD.replace('FT26SYN0001A', ref) : TB_MD.replace('QAS7K2M9PL', ref));
      return new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(ann) }), { status: 200 });
    });
    return { fetchImpl, get calls() { return calls; } };
  }
  function processor(m: ReturnType<typeof mistral>, { concurrency = 4, maxRequests = 500 } = {}) {
    const budget = memoryBudget({ maxRequests, maxSpendUsd: 100, pricePer1000Pages: 5 });
    const client = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', contract: CONTRACTS.mistral, fetchImpl: m.fetchImpl, budget, breaker: createBreaker(), maxConcurrency: concurrency, sleep: (ms: number) => sleep(ms) });
    const reader = createRoutedReader({ local: { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} }, managed: client, fallback: 'none', mode: 'mistral' });
    return { reader, client, budget };
  }

  it('mixed Telebirr and CBE in parallel: every job gets its own receipt fields (no cross-customer result)', async () => {
    const w = fakeWorker();
    for (let i = 0; i < 12; i++) w.add(Date.now());
    const m = mistral();
    const { reader } = processor(m, { concurrency: 4 });
    const p = createPoller({ api: w.api, reader, concurrency: 4, once: true });
    const run = p.run();
    await drive(() => w.jobs.every((j) => j.status === 'done') && p.health().active === 0);
    await run;
    expect(m.calls).toBe(12);
    expect(p.health().peakActive).toBe(4);
    for (const j of w.jobs) {
      const cbe = j.n % 2 === 1;
      expect(j.result).toMatchObject({ ok: true, fields: { provider: cbe ? 'cbe' : 'telebirr', reference: cbe ? `FT26SYN${String(j.n).padStart(4, '0')}A` : `QAS${String(j.n).padStart(7, '0')}` } });
    }
  });

  it('duplicate submission of the same screenshot in parallel: one Mistral request (single-flight), both jobs answered', async () => {
    const w = fakeWorker();
    w.add(Date.now());
    w.add(Date.now());
    w.jobs[1]!.n = 0; // the same bytes as job 0
    const m = mistral();
    const { reader } = processor(m, { concurrency: 2 });
    const p = createPoller({ api: w.api, reader, concurrency: 2, once: true });
    const run = p.run();
    await drive(() => w.jobs.every((j) => j.status === 'done') && p.health().active === 0);
    await run;
    expect(m.calls).toBe(1);
    expect(w.jobs.map((j) => (j.result?.fields as { reference: string }).reference)).toEqual(['QAS0000000', 'QAS0000000']);
  });

  it('budget exhaustion under 8 simultaneous jobs: exactly the budget is spent, the rest ask the customer for the reference', async () => {
    const w = fakeWorker();
    for (let i = 0; i < 8; i++) w.add(Date.now());
    const m = mistral();
    const { reader, budget } = processor(m, { concurrency: 8, maxRequests: 3 });
    const p = createPoller({ api: w.api, reader, concurrency: 8, once: true });
    const run = p.run();
    await drive(() => w.jobs.every((j) => j.status === 'done') && p.health().active === 0);
    await run;
    expect(p.health().peakActive).toBe(8);
    expect(m.calls).toBe(3); // reserve() is synchronous: no two jobs can both see the last unit of budget
    expect(budget.snapshot().run).toMatchObject({ requests: 3, refusedByGuard: 5 });
    expect(w.jobs.filter((j) => j.result?.ok).length).toBe(3);
    expect(w.jobs.filter((j) => !j.result?.ok).map((j) => (j.result as unknown as { error: string }).error)).toEqual(Array(5).fill('unreadable'));
  });

  it('rate limit: a 429 waits Retry-After within the deadline, is not billed, and the receipt is read', async () => {
    const w = fakeWorker();
    for (let i = 0; i < 3; i++) w.add(Date.now());
    const m = mistral({ first429: true, latencyMs: 2_000 });
    const { reader, client, budget } = processor(m, { concurrency: 3 });
    const p = createPoller({ api: w.api, reader, concurrency: 3, once: true });
    const run = p.run();
    await drive(() => w.jobs.every((j) => j.status === 'done') && p.health().active === 0);
    await run;
    expect(w.jobs.every((j) => j.result?.ok)).toBe(true);
    expect(m.calls).toBe(4);
    expect(budget.snapshot().run).toMatchObject({ requests: 4, accepted: 3, rejected: 1, pages: { total: 3 } }); // the 429 is not billed
    expect(client.health().failures?.rate_limited ?? 0).toBe(0); // recovered: not a final failure
  });
});

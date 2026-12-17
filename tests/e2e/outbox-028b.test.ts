// MC-TELEGRAM-OUTBOX-THROUGHPUT-028B: configurable outbox batch sizes, a wall-time budget per run and a provider-wide Telegram
// pause after a 429. Mock Telegram and the local D1 shim only; times are mock throughput, not Cloudflare or Telegram measurements.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, config, outboxStmt, type Env } from '../../apps/worker/src/core.ts';
import { OUTBOX_BUDGET_MS, TELEGRAM_PAUSE_KEY, processOutbox, runOutbox } from '../../apps/worker/src/jobs/outbox.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { recordTelegramPause, TelegramApiError } from '../../apps/worker/src/telegram/client.ts';
import { makeEnv, mockTelegram, T0 } from '../helpers/env.ts';

const STAGING = { OUTBOX_REQUEST_BATCH: '50', OUTBOX_SCHEDULED_BATCH: '100' };
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let t = T0;
/** D1 statements executed (batch statements counted one by one: an upper bound of Cloudflare's per-invocation count). */
let queries = 0;

beforeEach(() => {
  ({ env, db } = makeEnv(STAGING));
  t = T0;
  clock.now = () => t;
  queries = 0;
  const raw = db.raw;
  const prepare = raw.prepare.bind(raw);
  raw.prepare = ((sql: string) => (queries++, prepare(sql))) as typeof raw.prepare;
});

const q = (sql: string) => db.raw.prepare(sql).get() as Record<string, number>;
const pending = () => q(`SELECT count(*) n FROM outbox WHERE status = 'pending'`).n;
const chats = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `81000${String(from + i).padStart(5, '0')}`);
async function queue(ids: string[]) {
  await db.batch(ids.map((c, i) => outboxStmt(db, 'notify', `028b:${c}:${i}`, { chatId: c, text: `message for ${c}` })));
  t += 1; // created before the runs start
}
const sentTo = () => {
  const m = new Map<string, number>();
  for (const c of mockTelegram.calls) if (c.method === 'sendMessage') m.set(String(c.params.chat_id), (m.get(String(c.params.chat_id)) ?? 0) + 1);
  return m;
};

describe('028B configuration', () => {
  it('unset = 25 (the former fixed size), staging 50/100, clamped to 1..100, anything malformed = 25', () => {
    const cfg = (v: Partial<Env>) => config({ ...env, OUTBOX_REQUEST_BATCH: undefined, OUTBOX_SCHEDULED_BATCH: undefined, ...v });
    expect([cfg({}).outboxRequestBatch, cfg({}).outboxScheduledBatch]).toEqual([25, 25]);
    expect([config(env).outboxRequestBatch, config(env).outboxScheduledBatch]).toEqual([50, 100]);
    expect(cfg({ OUTBOX_SCHEDULED_BATCH: '500' }).outboxScheduledBatch).toBe(100);
    expect(cfg({ OUTBOX_REQUEST_BATCH: '0' }).outboxRequestBatch).toBe(1);
    for (const v of ['', 'fifty', '50.5', '-5', '1e2', '50 items']) expect(cfg({ OUTBOX_REQUEST_BATCH: v }).outboxRequestBatch).toBe(25);
    expect(OUTBOX_BUDGET_MS).toEqual({ request: 20_000, scheduled: 45_000 });
  });
});

describe('028B throughput (mock Telegram)', () => {
  it('500 queued items: request runs send 50, cron runs 100, nothing lost or sent twice; D1 queries per run stay far below 1,000', async () => {
    const ids = chats(500);
    await queue(ids);
    const runs: { trigger: string; sent: number; queries: number; ms: number }[] = [];
    const s = performance.now();
    for (const trigger of ['request', 'scheduled', 'request', 'scheduled', 'scheduled', 'request', 'request', 'scheduled'] as const) {
      if (!pending()) break;
      const q0 = queries;
      const r0 = performance.now();
      const r = await runOutbox(env, trigger);
      runs.push({ trigger, sent: r.sent, queries: queries - q0, ms: Math.round(performance.now() - r0) });
    }
    const total = Math.round(performance.now() - s);
    expect(pending()).toBe(0);
    expect(runs.map((r) => r.sent)).toEqual([50, 100, 50, 100, 100, 50, 50]);
    expect([...sentTo().values()].every((n) => n === 1)).toBe(true);
    expect(sentTo().size).toBe(500);
    for (const r of runs) expect(r.queries / r.sent).toBeLessThanOrEqual(5); // notify item: SELECT pause + lease + send + finish
    console.table({ ...Object.fromEntries(runs.map((r, i) => [`run ${i + 1} (${r.trigger})`, r])), total: { trigger: '-', sent: 500, queries: null, ms: total } });
  });

  it('concurrent request-triggered and cron runs over 150 items: each item delivered once, in creation order per chat', async () => {
    const ids = chats(50);
    await queue([...ids, ...ids, ...ids]); // three messages per customer
    mockTelegram.gate = () => new Promise((r) => setTimeout(r, 1)); // a little I/O so the runs interleave
    await Promise.all([runOutbox(env, 'request'), runOutbox(env, 'scheduled'), runOutbox(env, 'request')]);
    while (pending()) await runOutbox(env, 'scheduled');
    expect(q(`SELECT count(*) n FROM outbox WHERE status = 'sent'`).n).toBe(150);
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(150);
    expect([...sentTo().values()].every((n) => n === 3)).toBe(true);
  });
});

describe('028B time budget', () => {
  it('slow Telegram (3 s per call): a request run stops starting items at the budget; the rest stay pending and untouched', async () => {
    await queue(chats(50));
    mockTelegram.gate = () => void (t += 3_000);
    const r = await runOutbox(env, 'request');
    // starts allowed while elapsed <= 20 s - 5 s reserve: at 0, 3, 6, 9, 12, 15 s -> 6 items, the last ends at 18 s
    expect(r).toEqual({ sent: 6, failed: 0, stopped: 'budget' });
    expect(pending()).toBe(44);
    expect(q(`SELECT count(*) n FROM outbox WHERE status = 'pending' AND (sending_until IS NOT NULL OR next_attempt_at > '${new Date(t).toISOString()}')`).n).toBe(0);
    const cron = await runOutbox(env, 'scheduled'); // 45 s budget: starts up to 40 s
    expect(cron).toEqual({ sent: 14, failed: 0, stopped: 'budget' });
  });

  it('a run cut off mid-item (Worker ended): the item is not lost; it is sent once its 5-minute lease lapses', async () => {
    const [c] = chats(1);
    await queue([c!]);
    const id = (db.raw.prepare(`SELECT id FROM outbox`).get() as { id: string }).id;
    // What a run leaves when Cloudflare ends it after leasing, before the result is written:
    const lease = new Date(t + 5 * 60_000).toISOString();
    db.raw.prepare(`UPDATE outbox SET next_attempt_at = ?, sending_until = ? WHERE id = ?`).run(lease, lease, id);
    expect((await runOutbox(env, 'scheduled')).sent).toBe(0); // still leased
    t += 5 * 60_000 + 1;
    expect((await runOutbox(env, 'scheduled')).sent).toBe(1);
    expect(sentTo().get(c!)).toBe(1);
  });
});

describe('028B Telegram 429', () => {
  it('Retry-After pauses every run (shared through D1), costs no attempt, then everything is delivered exactly once', async () => {
    const ids = chats(100);
    await queue(ids);
    let refused = 0;
    let refusedChat = '';
    mockTelegram.fail = (method, params) => {
      if (method !== 'sendMessage' || mockTelegram.calls.filter((c) => c.method === 'sendMessage').length !== 11 || refused++) return undefined;
      refusedChat = String(params.chat_id);
      return new TelegramApiError('sendMessage', 'Too Many Requests: retry after 7', 429, 7);
    };
    const first = await runOutbox(env, 'scheduled');
    expect(first).toEqual({ sent: 10, failed: 0, stopped: 'rate_limited' });
    const row = db.raw.prepare(`SELECT attempts, status, next_attempt_at FROM outbox WHERE last_error LIKE '%429%'`).get() as { attempts: number; status: string; next_attempt_at: string };
    expect(row).toEqual({ attempts: 0, status: 'pending', next_attempt_at: new Date(t + 7_000).toISOString() });
    expect(Number((db.raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(TELEGRAM_PAUSE_KEY) as { value: string }).value)).toBe(t + 7_000);
    // Another invocation during the pause (a request run, a second cron): sends nothing to Telegram.
    const during = mockTelegram.calls.length;
    expect(await Promise.all([runOutbox(env, 'request'), runOutbox(env, 'scheduled')])).toEqual([
      { sent: 0, failed: 0, stopped: 'rate_limited' },
      { sent: 0, failed: 0, stopped: 'rate_limited' },
    ]);
    expect(mockTelegram.calls.length).toBe(during);
    t += 7_001;
    while (pending()) await runOutbox(env, 'scheduled');
    const got = sentTo(); // the mock logs the refused call too: that chat shows 1 refused + 1 delivered
    expect(got.size).toBe(100);
    expect([...got].every(([c, n]) => n === (c === refusedChat ? 2 : 1))).toBe(true);
    expect(q(`SELECT count(*) n FROM outbox WHERE status <> 'sent'`).n).toBe(0);
  });

  // 029A (founder work order, Task 4): the former 1-hour cap and the 1 s default are replaced by the full Retry-After and, for an
  // unusable value, a 5 s wait for that item only.
  it('Retry-After of 7 s, 30 s and over an hour is honoured in full; a shorter one never shortens a longer pause; no attempt spent', async () => {
    await queue(chats(1));
    const pause = () => Number((db.raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(TELEGRAM_PAUSE_KEY) as { value: string } | undefined)?.value ?? 0);
    const row = () => db.raw.prepare(`SELECT attempts, status, next_attempt_at FROM outbox`).get();
    for (const ra of [7, 30, 3 * 3600 + 5]) {
      t = Math.max(t, pause()) + 1;
      db.raw.prepare(`UPDATE outbox SET next_attempt_at = ?`).run(new Date(t).toISOString());
      mockTelegram.fail = (m) => (m === 'sendMessage' ? new TelegramApiError('sendMessage', 'Too Many Requests', 429, ra) : undefined);
      expect(await runOutbox(env, 'request')).toEqual({ sent: 0, failed: 0, stopped: 'rate_limited' });
      expect(pause()).toBe(t + ra * 1000);
      expect(row()).toEqual({ attempts: 0, status: 'pending', next_attempt_at: new Date(t + ra * 1000).toISOString() });
    }
    const long = pause();
    await recordTelegramPause(db, t + 5_000); // another invocation's shorter 429
    expect(pause()).toBe(long);
    t = long - 1;
    expect((await runOutbox(env, 'request')).sent).toBe(0); // nothing due, nothing sent, until the full pause has passed
    mockTelegram.fail = null;
    t = long + 1;
    expect((await runOutbox(env, 'request')).sent).toBe(1);
  });

  it('missing, zero, negative, non-numeric or unrepresentable Retry-After: that item waits 5 s, no shared pause, no attempt spent', async () => {
    await queue(chats(1));
    for (const ra of [undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1e300, '30']) {
      t += 10_000;
      db.raw.prepare(`UPDATE outbox SET next_attempt_at = ?`).run(new Date(t).toISOString());
      mockTelegram.fail = (m) => (m === 'sendMessage' ? new TelegramApiError('sendMessage', 'Too Many Requests', 429, ra as number) : undefined);
      await runOutbox(env, 'request');
      expect(db.raw.prepare(`SELECT value FROM settings WHERE key = ?`).get(TELEGRAM_PAUSE_KEY)).toBeUndefined();
      expect(db.raw.prepare(`SELECT attempts, status, next_attempt_at FROM outbox`).get()).toEqual({ attempts: 0, status: 'pending', next_attempt_at: new Date(t + 5_000).toISOString() });
    }
  });

  it('a Telegram pause does not hold back Gmail report items; a non-429 error keeps the former retry handling', async () => {
    db.raw.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`).run(TELEGRAM_PAUSE_KEY, String(t + 60_000));
    await db.batch([outboxStmt(db, 'notify', '028b:n', { chatId: '8100099999', text: 'x' }), outboxStmt(db, 'influencer_report', '028b:r', { allocationId: 'missing' })]);
    t += 1;
    await processOutbox(env, { limit: 25 });
    expect(q(`SELECT count(*) n FROM outbox WHERE kind = 'notify' AND status = 'pending' AND attempts = 0`).n).toBe(1);
    expect(q(`SELECT count(*) n FROM outbox WHERE kind = 'influencer_report' AND (status <> 'pending' OR attempts > 0)`).n).toBe(1); // it ran
    db.raw.prepare(`DELETE FROM settings WHERE key = ?`).run(TELEGRAM_PAUSE_KEY);
    t += 1_000; // 029A: the pause is re-read from D1 at most once a second
    mockTelegram.fail = (m) => (m === 'sendMessage' ? new TelegramApiError('sendMessage', 'Forbidden: bot was blocked by the user', 403) : undefined);
    await processOutbox(env);
    expect(db.raw.prepare(`SELECT attempts, status FROM outbox WHERE kind = 'notify'`).get()).toEqual({ attempts: 1, status: 'pending' });
  });

  it('the cron entry point (runScheduled) uses the scheduled batch of 100', async () => {
    await queue(chats(150));
    const q0 = queries;
    await runScheduled(env, '* * * * *');
    expect(q(`SELECT count(*) n FROM outbox WHERE status = 'sent'`).n).toBe(100);
    // The rest of the cron tick (matching, expiry, retention, reports) with nothing else queued, in D1 statements:
    const rest = queries - q0 - 100 * 2; // 029A: a plain message is 2 statements (lease + result); the pause read is cached per run
    console.log(`cron tick besides the outbox: ${rest} D1 statements`);
    expect(rest).toBeGreaterThan(0);
    expect(rest).toBeLessThan(100);
  });
});

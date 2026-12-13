// SEC-01 / SEC-02 / WO-088: the processor reads each file in a child process that is killed on a hard timeout or
// replaced when it crashes (heap cap), and the next receipt is read normally. Synthetic fixtures only.
import { afterEach, describe, expect, it } from 'vitest';
import { receiptPdf } from '../../services/receipt-processor/fixtures.mjs';
import { childEnv, createIsolatedReader } from '../../services/receipt-processor/isolated.mjs';

const readers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(readers.splice(0).map((r) => r.close()));
  delete process.env.RECEIPT_CHILD_TEST_HANG;
});

describe('isolated receipt reader', () => {
  it('a PDF bomb crashes only the child (heap cap): reported as malformed, the next file is read', async () => {
    const events: string[] = [];
    const r = createIsolatedReader({ heapMb: 192, onEvent: (e) => events.push(e) });
    readers.push(r);
    const bomb = await receiptPdf({ mode: 'bomb', mb: 96 }); // about 190 KB on disk
    expect(bomb.length).toBeLessThan(400_000);
    expect(await r.read(bomb)).toEqual({ ok: false, error: 'malformed' });
    expect(events.join()).toMatch(/exited/);
    expect(await r.read(await receiptPdf({ provider: 'cbe' }))).toMatchObject({ ok: true, fields: { reference: 'FT26SYN0001A', amountMinor: 300000 } });
  }, 120_000);

  it('synchronous work that ignores timers is killed at the hard limit; a fresh child takes the next job', async () => {
    process.env.RECEIPT_CHILD_TEST_HANG = '1';
    const r = createIsolatedReader({ jobMs: 1_500, graceMs: 500 });
    readers.push(r);
    const t0 = Date.now();
    expect(await r.read(await receiptPdf({ provider: 'cbe' }))).toEqual({ ok: false, error: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(r.pid()).toBeNull(); // killed
    delete process.env.RECEIPT_CHILD_TEST_HANG;
    const r2 = createIsolatedReader();
    readers.push(r2);
    expect((await r2.read(await receiptPdf({ provider: 'cbe' }))).ok).toBe(true);
  }, 60_000);

  it('a job sent right after a kill is not failed by the old child exiting late; a child over its memory limit is replaced', async () => {
    process.env.RECEIPT_CHILD_TEST_HANG = '1';
    const events: string[] = [];
    const r = createIsolatedReader({ jobMs: 6_000, graceMs: 300, onEvent: (e) => events.push(e) });
    readers.push(r);
    const pdf = await receiptPdf({ provider: 'cbe' });
    expect(await r.read(pdf)).toEqual({ ok: false, error: 'timeout' });
    delete process.env.RECEIPT_CHILD_TEST_HANG;
    // Same tick as the kill: the killed child's exit event arrives while this job is pending.
    expect(await r.read(pdf)).toMatchObject({ ok: true, fields: { reference: 'FT26SYN0001A' } });
    expect(events.filter((e) => /exited/.test(e))).toEqual([]);

    const small = createIsolatedReader({ recycleMb: 1, onEvent: (e) => events.push(e) });
    readers.push(small);
    expect((await small.read(pdf)).ok).toBe(true);
    expect(events.join()).toMatch(/replaced: memory \d+ MB over 1 MB/);
    expect(small.pid()).toBeNull(); // replaced; the next job starts a fresh child
    expect((await small.read(pdf)).ok).toBe(true);
  }, 60_000);

  it('the child never receives the processor token or other secrets; oversized input never reaches it', async () => {
    const env = childEnv({ RECEIPT_PROCESSOR_TOKEN: 'x'.repeat(40), TELEGRAM_BOT_TOKEN: 'y', SOME_SECRET: 'z', API_KEY: 'k', PATH: '/bin', RECEIPT_HEAP_MB: '384' });
    expect(Object.keys(env).sort()).toEqual(['PATH', 'RECEIPT_HEAP_MB']);
    const r = createIsolatedReader();
    readers.push(r);
    expect(await r.read(new Uint8Array(11 * 1024 * 1024))).toEqual({ ok: false, error: 'too_large' });
    expect(r.pid()).toBeNull(); // no child was started for it
  });
});

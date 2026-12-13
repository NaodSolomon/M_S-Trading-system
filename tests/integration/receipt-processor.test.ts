// WO-072/078: the real receipt processor (services/receipt-processor/server.mjs, child process) against the real
// Worker routes (in-process app behind a loopback forwarder). Synthetic receipt, mock Telegram.
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { receiptImage } from '../../services/receipt-processor/fixtures.mjs';
import { lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
import type { Env } from '../../apps/worker/src/core.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
let servers: Server[] = [];
afterEach(() => {
  servers.forEach((s) => s.close());
  servers = [];
});

/** Loopback HTTP server that hands every request to the Worker app with this env. */
function forwarder(env: Env): Promise<string> {
  const s = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const r = await app.request(req.url!, { method: req.method, headers: req.headers as Record<string, string>, body: chunks.length ? Buffer.concat(chunks) : undefined }, env);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  servers.push(s);
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(s.address() as { port: number }).port}`)));
}

function runProcessor(worker: string, token: string, ...extra: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((ok) => {
    const port = String(20000 + Math.floor(Math.random() * 20000));
    const p = spawn(process.execPath, ['services/receipt-processor/server.mjs', '--worker', worker, '--vars', 'nonexistent.vars', '--health-port', port, ...extra], {
      env: { ...process.env, RECEIPT_PROCESSOR_TOKEN: token, RECEIPT_MAX_FAILURES: '2' },
    });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (code) => ok({ code, out }));
  });
}

describe('receipt processor service', () => {
  it('leases, downloads, reads and posts one job, then exits with --once; logs carry no token or receipt values', async () => {
    const { env } = makeEnv({ RECEIPT_PROCESSOR_TOKEN: TOKEN });
    const U = '7900000001';
    await startIn(env, U);
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Register Now');
    const worker = await forwarder(env);
    expect((await runProcessor(worker, TOKEN, '--once')).code).toBe(0); // idle run: marks the processor as up
    await tap(env, U, 'Submit Receipt');
    await tap(env, U, 'telebirr');
    mockTelegram.files.set('f1', new Uint8Array(await receiptImage({ provider: 'telebirr', format: 'jpeg' })));
    await webhook(env, { message: { photo: [{ file_id: 'f1', file_unique_id: 'u1', file_size: 40000, width: 900, height: 600 }], chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toBe(t('en', 'receipt_received'));

    const run = await runProcessor(worker, TOKEN, '--once');
    expect(run.code).toBe(0);
    expect(run.out).toMatch(/photo -> fields:\d/);
    expect(run.out).not.toContain(TOKEN);
    expect(run.out).not.toContain('TBSYN00042');
    expect(run.out).not.toMatch(/3,?300/);
    await processOutbox(env);
    expect(lastReply(U)).toMatch(/^Please check the details we found:[\s\S]*TBSYN00042[\s\S]*3,300 ETB/);
  }, 60_000);

  it('gives up at once on a rejected token, refuses plain http to a remote host, and refuses a short token', async () => {
    const { env } = makeEnv({ RECEIPT_PROCESSOR_TOKEN: TOKEN });
    const worker = await forwarder(env);
    const wrong = await runProcessor(worker, 'x'.repeat(40));
    expect(wrong.code).toBe(1);
    expect(wrong.out).toMatch(/token rejected \(401\)/);
    expect(wrong.out).not.toContain('x'.repeat(40));
    expect((await runProcessor('http://192.0.2.10:8787', TOKEN)).out).toMatch(/Refusing to send the processor token over plain http/);
    expect((await runProcessor(worker, 'short')).out).toMatch(/32\+ characters/);
  }, 30_000);
});

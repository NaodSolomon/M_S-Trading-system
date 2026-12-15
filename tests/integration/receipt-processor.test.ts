// WO-072/078: the real receipt processor (services/receipt-processor/server.mjs, child process) against the real
// Worker routes (in-process app behind a loopback forwarder). Synthetic receipt, mock Telegram.
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { receiptImage } from '../../services/receipt-processor/fixtures.mjs';
import { T0, clock, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
import type { Env } from '../../apps/worker/src/core.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
let servers: Server[] = [];
afterEach(() => {
  servers.forEach((s) => {
    s.closeAllConnections();
    s.close();
  });
  servers = [];
});

/** What the link to the Worker does with one request: pass it, answer 503, deliver it but lose the answer, or hang. */
type Fault = 'pass' | '503' | 'drop' | 'hang';

/** Loopback HTTP server that hands every request to the Worker app with this env, optionally with faults. */
function forwarder(env: Env, fault: (path: string) => Fault = () => 'pass'): Promise<string> {
  const s = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const f = fault(req.url!);
    if (f === 'hang') return;
    if (f === '503') return res.writeHead(503).end();
    const r = await app.request(req.url!, { method: req.method, headers: req.headers as Record<string, string>, body: chunks.length ? Buffer.concat(chunks) : undefined }, env);
    if (f === 'drop') return res.socket?.destroy(); // the Worker acted on it; the processor never hears back
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  servers.push(s);
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(s.address() as { port: number }).port}`)));
}

function startProcessor(worker: string, token: string, extra: string[] = [], maxFailures = '2') {
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const p = spawn(process.execPath, ['services/receipt-processor/server.mjs', '--worker', worker, '--vars', 'nonexistent.vars', '--health-port', port, ...extra], {
    env: { ...process.env, RECEIPT_PROCESSOR_TOKEN: token, RECEIPT_MAX_FAILURES: maxFailures },
  });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (out += d));
  const done = new Promise<{ code: number | null; out: string }>((ok) => p.on('exit', (code) => ok({ code, out })));
  return { p, done };
}
const runProcessor = (worker: string, token: string, ...extra: string[]) => startProcessor(worker, token, extra).done;

/** A registered customer with one receipt waiting in the queue, the processor already marked as up. */
async function queuedReceipt(env: Env, U: string, provider: 'cbe' | 'telebirr' = 'telebirr') {
  await startIn(env, U);
  await tap(env, U, 'Register Now');
  await tap(env, U, 'M_S Trading');
  await tap(env, U, 'Complete Registration');
  expect((await runProcessor(await forwarder(env), TOKEN, '--once')).code).toBe(0);
  await tap(env, U, 'Submit Receipt');
  await tap(env, U, provider === 'cbe' ? 'CBE' : 'telebirr');
  mockTelegram.files.set('f1', new Uint8Array(await receiptImage({ provider, format: 'jpeg' })));
  await webhook(env, { message: { photo: [{ file_id: 'f1', file_unique_id: 'u1', file_size: 40000, width: 900, height: 600 }], chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
  expect(lastReply(U)).toBe(t('en', 'receipt_received'));
}
const notices = (U: string, key: 'claim_received' | 'reference_unreadable' | 'processing_unavailable') => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === U && c.params.text === t('en', key)).length;

describe('receipt processor service', () => {
  it('leases, downloads, reads and posts one job, then exits with --once; logs carry no token or receipt values', async () => {
    const { env, db } = makeEnv({ RECEIPT_PROCESSOR_TOKEN: TOKEN });
    const U = '7900000001';
    await startIn(env, U);
    await tap(env, U, 'Register Now');
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Complete Registration');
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
    // OCR-only reference (no QR): the re-reads say TBSYNO00042, so it is uncertain and the customer is asked for it (EN-20).
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable'));
    expect(db.raw.prepare('SELECT count(*) n FROM payment_claims').get()).toEqual({ n: 0 });
    await webhook(env, { message: { text: 'TBSYN00042', chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    expect(db.raw.prepare('SELECT entry_method, reference_norm, receipt_amount_minor FROM payment_claims').get()).toEqual({ entry_method: 'receipt_partial', reference_norm: 'TBSYN00042', receipt_amount_minor: 330000 });
  }, 60_000);

  it('WO-088: Worker outage and a lost acknowledgement: bounded retries, the job is read once, one claim, one notice', async () => {
    const { env, db } = makeEnv({ RECEIPT_PROCESSOR_TOKEN: TOKEN });
    const U = '7900000002';
    await queuedReceipt(env, U, 'cbe'); // QR confirms the reference: the claim is created when the result arrives
    let leases = 0;
    let results = 0;
    const worker = await forwarder(env, (path) => {
      if (path.endsWith('/lease') && ++leases <= 2) return '503'; // Worker down for two polls
      if (path.endsWith('/result') && ++results === 1) return 'drop'; // result stored, answer lost
      return 'pass';
    });
    const run = await startProcessor(worker, TOKEN, ['--once'], '5').done;
    expect(run.code).toBe(0);
    expect(run.out.match(/poll failed: HTTP 503/g)).toHaveLength(2);
    expect(run.out).toMatch(/photo -> fields:\d+ .*post 409/); // the retry finds the job already finished
    expect(db.raw.prepare('SELECT status, attempts, lease_token FROM receipt_jobs').get()).toEqual({ status: 'done', attempts: 1, lease_token: null });
    await processOutbox(env);
    await processOutbox(env);
    expect(notices(U, 'claim_received')).toBe(1);
    expect(db.raw.prepare('SELECT count(*) n, min(reference_norm) r FROM payment_claims').get()).toEqual({ n: 1, r: 'FT26SYN0001A' });
  }, 90_000);

  it('WO-088 / MC-FINAL-OCR-011B: a processor killed mid-job: the job fails at its 60-second deadline, the customer is told once, nothing is read twice', async () => {
    const { env, db } = makeEnv({ RECEIPT_PROCESSOR_TOKEN: TOKEN });
    const U = '7900000003';
    await queuedReceipt(env, U);
    let downloading = false;
    const stuck = await forwarder(env, (path) => (path.endsWith('/file') ? ((downloading = true), 'hang') : 'pass'));
    const first = startProcessor(stuck, TOKEN);
    for (let i = 0; i < 100 && !downloading; i++) await new Promise((r) => setTimeout(r, 100));
    expect(downloading).toBe(true);
    first.p.kill('SIGKILL');
    await first.done;
    expect(db.raw.prepare('SELECT status, attempts FROM receipt_jobs').get()).toEqual({ status: 'processing', attempts: 1 });
    clock.now = () => T0 + 61_000; // the 60-second attempt deadline has passed (the lease itself runs 2 minutes)
    expect((await runProcessor(await forwarder(env), TOKEN, '--once')).code).toBe(0); // the restarted processor's poll fails the expired job; nothing to read
    expect(db.raw.prepare('SELECT status, attempts FROM receipt_jobs').get()).toEqual({ status: 'failed', attempts: 1 });
    await processOutbox(env);
    expect(notices(U, 'processing_unavailable')).toBe(1);
    expect(notices(U, 'reference_unreadable')).toBe(0);
  }, 90_000);

  it('stops at once on a rejected token (configuration error, --once exits 1), refuses plain http to a remote host, and refuses a short token', async () => {
    const { env } = makeEnv({ RECEIPT_PROCESSOR_TOKEN: TOKEN });
    const worker = await forwarder(env);
    const wrong = await runProcessor(worker, 'x'.repeat(40), '--once');
    expect(wrong.code).toBe(1);
    expect(wrong.out).toMatch(/token rejected \(401\)/);
    expect(wrong.out).not.toContain('x'.repeat(40));
    expect((await runProcessor('http://192.0.2.10:8787', TOKEN)).out).toMatch(/Refusing to send the processor token over plain http/);
    expect((await runProcessor(worker, 'short')).out).toMatch(/32\+ characters/);
  }, 30_000);
});

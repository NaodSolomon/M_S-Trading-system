// The long-polling bridge against a fake Telegram Bot API and the real Worker app (mock transport) over
// loopback HTTP. No real token, bot or chat is involved.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { ADMIN, CHAT_ID, makeEnv, mockTelegram, WEBHOOK_SECRET } from '../helpers/env.ts';

const TOKEN = '123456:FAKE_BRIDGE_TEST_TOKEN_NOT_REAL_000';
const TESTER = '7000000001';
const STRANGER = '7000000666';

function listen(server: Server): Promise<string> {
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as { port: number }).port}`)));
}

function body(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
}

const msg = (id: number, from: string, text: string, extra: Record<string, unknown> = {}) => ({ update_id: id, message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from) }, ...extra } });

let servers: Server[] = [];
let children: ChildProcess[] = [];
afterEach(() => {
  children.forEach((c) => c.kill());
  servers.forEach((s) => s.close());
  servers = [];
  children = [];
});

async function setup(queue: Record<string, unknown>[], workerDown = false) {
  const { env } = makeEnv({ TELEGRAM_TEST_USER_IDS: `${TESTER},${ADMIN}` }); // dev:live gives the Worker the same list (007D)
  const offsets: number[] = [];
  const tg = createServer(async (req, res) => {
    const params = JSON.parse((await body(req)) || '{}');
    const method = req.url!.split('/').pop();
    expect(req.url).toContain(`/bot${TOKEN}/`);
    let result: unknown = true;
    if (method === 'getWebhookInfo') result = { url: '', pending_update_count: 0 };
    if (method === 'getMe') result = { id: 1, username: 'test_bot', first_name: 'Test' };
    if (method === 'getUpdates') {
      offsets.push(params.offset);
      result = queue.filter((u) => (u.update_id as number) >= params.offset);
      if (!(result as unknown[]).length) await new Promise((r) => setTimeout(r, 200));
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result }));
  });
  let forwarded = 0;
  const worker = createServer(async (req, res) => {
    forwarded++;
    if (workerDown) return void ((res.statusCode = 503), res.end('down'));
    const r = await app.fetch(new Request(`http://local${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: await body(req) }), env);
    res.statusCode = r.status;
    res.end(await r.text());
  });
  servers.push(tg, worker);
  const [tgUrl, workerUrl] = await Promise.all([listen(tg), listen(worker)]);
  const dir = mkdtempSync(join(tmpdir(), 'bridge-'));
  const vars = join(dir, 'vars');
  writeFileSync(vars, `TELEGRAM_BOT_TOKEN=${TOKEN}\nTELEGRAM_WEBHOOK_SECRET=${WEBHOOK_SECRET}\nTELEGRAM_TEST_USER_IDS=${TESTER},${ADMIN}\nMASTERCLASS_CHAT_ID=${CHAT_ID}\n`);
  const childEnv = { ...process.env, TELEGRAM_API_BASE: tgUrl, BRIDGE_WORKER_URL: workerUrl, TELEGRAM_VARS_FILES: vars, BRIDGE_STATE_DIR: join(dir, 'state'), BRIDGE_MAX_FAILURES: '2' };
  const run = (...args: string[]) => {
    const c = spawn(process.execPath, ['scripts/telegram-bridge.mjs', ...args], { env: childEnv });
    children.push(c);
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    const exit = new Promise<number>((r) => c.on('exit', (code) => r(code ?? -1)));
    return { exit, out: () => out };
  };
  return { env, offsets, run, dir, forwarded: () => forwarded };
}

const until = async (cond: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('telegram bridge', () => {
  it('forwards authorized updates once, drops others, keeps offsets, single instance, graceful stop', async () => {
    const queue = [msg(10, TESTER, '/start'), msg(11, STRANGER, '/start'), msg(12, ADMIN, '/health'), { update_id: 13, chat_join_request: { chat: { id: -1009 }, from: { id: Number(TESTER) } } }];
    const s = await setup(queue);
    const bridge = s.run();
    await until(() => s.offsets.includes(14));
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.params.chat_id))).toEqual([TESTER, ADMIN]);
    expect(String(mockTelegram.calls.find((c) => c.params.chat_id === TESTER)!.params.text)).toMatch(/^Welcome to M_S Trading/);
    expect(s.forwarded()).toBe(2); // stranger and the join request for another chat were never forwarded
    expect(readFileSync(join(s.dir, 'state', 'offset'), 'utf8')).toBe('14');

    const second = s.run();
    expect(await second.exit).toBe(1);
    expect(second.out()).toMatch(/Another bridge is running/);

    expect(await s.run('--stop').exit).toBe(0);
    expect(await bridge.exit).toBe(0);
    expect(bridge.out()).toMatch(/bridge stopped cleanly/);
    expect(bridge.out()).not.toContain(TOKEN);
    expect(bridge.out()).not.toContain(WEBHOOK_SECRET);
    expect(existsSync(join(s.dir, 'state', 'bridge.lock'))).toBe(false);

    // Restart resumes from the saved offset: nothing is re-processed.
    // MC-TEST-001: wait for polls made by the restarted bridge itself. The old condition (two polls at 14) was
    // already true from the first bridge, so --stop could run before the restart held its lock and never reach it.
    const before = s.offsets.length;
    const again = s.run();
    await until(() => again.out().includes('bridge up') && s.offsets.length > before);
    expect(s.offsets.slice(before).every((o) => o === 14)).toBe(true);
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(2);
    await s.run('--stop').exit;
    expect(await again.exit).toBe(0);
  }, 30000);

  it('a down Worker never advances the offset and the bridge stops after bounded retries', async () => {
    const s = await setup([msg(20, TESTER, '/start')], true);
    const bridge = s.run();
    expect(await bridge.exit).toBe(1);
    expect(bridge.out()).toMatch(/Worker unreachable; stopping/);
    expect(existsSync(join(s.dir, 'state', 'offset'))).toBe(false);
    expect(new Set(s.offsets)).toEqual(new Set([0]));
  }, 60000);
});

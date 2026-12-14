// PaddleOCR adapter (MC-INTEGRATION-007C, WO-195). A persistent Python sidecar (paddle/ocr_sidecar.py) loads the
// detection and recognition models once and answers one request at a time over stdin/stdout (JSON lines): PNG bytes
// in (base64), text lines with boxes and scores out. No temp files, no network (models are read from PADDLE_MODELS;
// the sidecar refuses to start when a model file's SHA-256 differs from paddle/models.lock.json).
// Lifecycle: started lazily by the first request, restarted after a crash or a timed-out request (a recognition in
// progress cannot be interrupted), stopped by close(). Its environment is the reader's minus secrets.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const HERE = fileURLToPath(new URL('./paddle/', import.meta.url));
const defaultPython = () => {
  const venv = process.platform === 'win32' ? `${HERE}.venv/Scripts/python.exe` : `${HERE}.venv/bin/python`;
  return process.env.PADDLE_PYTHON || (existsSync(venv) ? venv : 'python3');
};

export class PaddleError extends Error {}

export function createPaddle({
  python = defaultPython(),
  script = `${HERE}ocr_sidecar.py`,
  models = process.env.PADDLE_MODELS || `${HERE}models`,
  threads = Number(process.env.PADDLE_THREADS) || 2,
  startMs = Number(process.env.PADDLE_START_MS) || 120_000,
} = {}) {
  let proc = null;
  let ready = null; // promise of the started process
  let seq = 0;
  const pending = new Map(); // id -> { resolve, reject, timer }

  const failAll = (why) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new PaddleError(why));
      pending.delete(id);
    }
  };

  function start() {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/TOKEN|SECRET|PASSWORD|KEY/i.test(k)));
    Object.assign(env, { PADDLE_MODELS: models, PADDLE_THREADS: String(threads), PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' });
    const p = spawn(python, ['-I', script], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    proc = p;
    let stderrTail = '';
    p.stderr.on('data', (d) => (stderrTail = (stderrTail + d).slice(-2000)));
    ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new PaddleError('paddle_start_timeout'));
        p.kill();
      }, startMs);
      const lines = createInterface({ input: p.stdout });
      lines.on('line', (line) => {
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          return; // not ours
        }
        if (m.ready) {
          clearTimeout(timer);
          resolve(m);
          return;
        }
        if (m.fatal) {
          clearTimeout(timer);
          reject(new PaddleError(`paddle_fatal:${m.fatal}`));
          return;
        }
        const job = pending.get(m.id);
        if (!job) return;
        pending.delete(m.id);
        clearTimeout(job.timer);
        if (m.error) job.reject(new PaddleError(`paddle_error:${m.error}`));
        else job.resolve(m);
      });
      p.on('exit', (code) => {
        clearTimeout(timer);
        if (proc === p) {
          proc = null;
          ready = null;
        }
        reject(new PaddleError(`paddle_exit:${code}:${stderrTail.split('\n').filter(Boolean).at(-1) ?? ''}`.slice(0, 300)));
        failAll('paddle_exit');
      });
      p.on('error', (e) => {
        clearTimeout(timer);
        reject(new PaddleError(`paddle_spawn:${e.code ?? e.message}`));
      });
    });
    ready.catch(() => {});
    return ready;
  }

  async function stop() {
    const p = proc;
    proc = null;
    ready = null;
    failAll('paddle_stopped');
    if (p && p.exitCode === null) {
      p.stdin.end();
      await new Promise((r) => {
        const t = setTimeout(() => {
          p.kill();
          r();
        }, 3000);
        p.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  return {
    /** Loads the models now (otherwise the first request does). Resolves with the sidecar's ready message. */
    warm: () => ready ?? start(),
    /** PNG bytes -> { lines: [{ text, score, box: [x0, y0, x1, y1] }], w, h, ms }. Rejects with PaddleError. */
    async recognize(png, timeoutMs = 30_000) {
      await (ready ?? start());
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new PaddleError('paddle_timeout'));
          void stop(); // the request may still be running: replace the process
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        proc.stdin.write(JSON.stringify({ id, png: Buffer.from(png).toString('base64') }) + '\n');
      });
    },
    restart: stop,
    close: stop,
    get pid() {
      return proc?.pid ?? null;
    },
  };
}

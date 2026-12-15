// Runs the receipt reader in a child process, so one hostile or broken file cannot take the processor down
// (SEC-01, SEC-02, WO-088). The child is reused between jobs (loading OCR costs about 1 s) and replaced when:
//  - a job runs past jobMs + grace: killed, even if busy in synchronous code the in-process timeout cannot stop;
//  - it crashes, for example on its heap cap (--max-old-space-size) while unpacking a PDF bomb.
// A crash is reported as `malformed` (the customer is told the file could not be opened and can type the
// reference); a hard timeout as `timeout`. The child gets the environment minus anything token- or secret-like.
// Same interface as createReader(): read(bytes) -> result (never throws), close().
// shortcut: the heap cap bounds JavaScript memory only; native buffers are bounded by the container memory limit.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LIMITS } from './limits.mjs';

export const DEADLINE_GRACE_MS = 1_500;
const CHILD = fileURLToPath(new URL('./reader-child.mjs', import.meta.url));

/** The child's environment: everything except token-, secret-, password- or key-like variables. */
export const childEnv = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/TOKEN|SECRET|PASSWORD|KEY/i.test(k)));

export function createIsolatedReader({
  jobMs = LIMITS.jobMs,
  graceMs = 5_000,
  heapMb = Number(process.env.RECEIPT_HEAP_MB) || 384,
  // WO-087: one file peaks at about 390 MB, but a long-lived child grew to about 570 MB; replace it past this.
  recycleMb = Number(process.env.RECEIPT_RECYCLE_MB) || 450,
  onEvent = () => {},
} = {}) {
  let child = null;
  let seq = 0;
  let usage = null; // last report from the current child
  const pending = new Map(); // job id -> { finish, c }: a child's exit fails only its own jobs

  function spawn() {
    const env = { ...childEnv(process.env), RECEIPT_JOB_MS: String(jobMs) };
    const c = fork(CHILD, [], { execArgv: [`--max-old-space-size=${heapMb}`], env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    c.on('message', (m) => {
      if (m?.usage) usage = { ...m.usage, pid: c.pid };
      pending.get(m?.id)?.finish(m.result);
      if (m?.usage?.rssKb > recycleMb * 1024 && child === c) {
        onEvent(`reader child replaced: memory ${Math.round(m.usage.rssKb / 1024)} MB over ${recycleMb} MB`);
        child = null;
        c.send({ close: true }, () => {});
        setTimeout(() => c.kill('SIGKILL'), 3_000).unref();
      }
    });
    c.on('exit', (code, signal) => {
      if (child === c) child = null;
      const mine = [...pending.values()].filter((p) => p.c === c);
      if (mine.length) onEvent(`reader child exited (${signal ?? code}) during a job`);
      for (const p of mine) p.finish({ ok: false, error: 'malformed' });
    });
    return c;
  }

  function kill(c) {
    if (child === c) child = null;
    c.kill('SIGKILL');
  }

  return {
    read(input, opts) {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      if (bytes.length > LIMITS.maxBytes) return Promise.resolve({ ok: false, error: 'too_large' });
      const c = (child ??= spawn());
      const id = ++seq;
      return new Promise((resolve) => {
        const finish = (r) => {
          clearTimeout(timer);
          pending.delete(id);
          resolve(r);
        };
        // MC-FINAL-RELEASE-012 (WO-06): a job with an absolute deadline (epoch ms): the child stops itself at it (reader.mjs);
        // the parent kills it 1.5 s later if it has not answered, never jobMs + grace later.
        const limit = Number.isFinite(opts?.deadline) ? Math.max(0, Math.min(jobMs + graceMs, opts.deadline - Date.now() + DEADLINE_GRACE_MS)) : jobMs + graceMs;
        const timer = setTimeout(() => {
          onEvent('reader child killed: job over its time limit');
          finish({ ok: false, error: 'timeout' });
          kill(c);
        }, limit);
        pending.set(id, { finish, c });
        c.send({ id, bytes, opts }, (err) => err && finish({ ok: false, error: 'internal' }));
      });
    },
    async close() {
      const c = child;
      child = null;
      if (!c || c.exitCode !== null) return;
      const exited = new Promise((r) => c.once('exit', r));
      c.send({ close: true }, () => {});
      const t = setTimeout(() => c.kill('SIGKILL'), 3_000);
      await exited;
      clearTimeout(t);
    },
    /** For tests and health: the child's pid, or null when none is running. */
    pid: () => child?.pid ?? null,
    /** Peak and current RSS (KB) and CPU (ms) of the child that finished the last job; null before the first. */
    usage: () => usage,
  };
}

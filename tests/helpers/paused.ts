// MC-038 (moved here in MC-039A): a barrier for deterministic races, not timing luck.
import type { Env } from '../../apps/worker/src/core.ts';

/**
 * A view of the same database whose FIRST statement (or batch) matching `re` waits until released. `reached` resolves when
 * the paused operation is blocked there, so the other operation can then run to completion in between.
 */
export function pausedAt(env: Env, re: RegExp) {
  const db = env.DB as D1Database & { raw: unknown };
  let armed = true;
  let release!: () => void;
  let hit!: () => void;
  const open = new Promise<void>((r) => (release = r));
  const reached = new Promise<void>((r) => (hit = r));
  const sqlOf = new WeakMap<object, string>();
  const wait = async (sql: string) => {
    if (!armed || !re.test(sql)) return;
    armed = false;
    hit();
    await open;
  };
  const wrap = (s: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const p = new Proxy(s, {
      get(target, k) {
        if (k === 'bind') return (...v: unknown[]) => wrap(target.bind(...v), sql);
        if (k === 'first' || k === 'all' || k === 'run') return async (...a: unknown[]) => (await wait(sql), (target[k] as (...x: unknown[]) => unknown)(...a));
        const v = Reflect.get(target, k);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    sqlOf.set(p, sql);
    return p;
  };
  const view = {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    batch: async (stmts: D1PreparedStatement[]) => (await wait(stmts.map((s) => sqlOf.get(s) ?? '').join('\n')), db.batch(stmts)),
    exec: (sql: string) => db.exec(sql),
    raw: db.raw,
  } as unknown as D1Database;
  return { env: { ...env, DB: view } as Env, reached, release: () => release() };
}

import { clock, type Env } from '../core.ts';
import { processOutbox } from './outbox.ts';
import { enqueueReports } from '../reports/index.ts';

export async function runScheduled(env: Env, _cron: string) {
  // Every tick: idempotent, so a missed report cron is caught up by the next 5-minute tick.
  await enqueueReports(env);
  const dayAgo = new Date(clock.now() - 86400_000).toISOString();
  // Retention: replay-protection rows are only needed for their freshness window.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_nonces WHERE created_at < ?').bind(dayAgo),
    env.DB.prepare('DELETE FROM auth_replays WHERE created_at < ?').bind(dayAgo),
  ]);
  await processOutbox(env);
}

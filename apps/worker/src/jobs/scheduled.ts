import { clock, type Env } from '../core.ts';
import { processOutbox } from './outbox.ts';

export async function runScheduled(env: Env, _cron: string) {
  const dayAgo = new Date(clock.now() - 86400_000).toISOString();
  // Retention: replay-protection rows are only needed for their freshness window.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_nonces WHERE created_at < ?').bind(dayAgo),
    env.DB.prepare('DELETE FROM auth_replays WHERE created_at < ?').bind(dayAgo),
  ]);
  await processOutbox(env);
}

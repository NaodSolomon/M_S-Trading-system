import { Hono } from 'hono';
import type { Env } from './core.ts';

const app = new Hono<{ Bindings: Env }>();
app.get('/health', (c) => c.json({ ok: true }));

export default { fetch: app.fetch };

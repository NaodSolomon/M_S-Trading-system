import { Hono } from 'hono';
import type { Env } from './core.ts';
import { mountWebhook } from './telegram/webhook.ts';
import { mountDevice } from './device/index.ts';
import { mountDashboard } from './dashboard/index.ts';
import { mountReceipts } from './receipts/index.ts';
import { mountMerchantEnrichment } from './merchant/index.ts';
import { mountSmsExtraction } from './merchant/sms-extraction.ts';
import { runScheduled } from './jobs/scheduled.ts';

export const app = new Hono<{ Bindings: Env }>();
app.get('/health', (c) => c.json({ ok: true }));
mountWebhook(app);
mountDevice(app);
mountDashboard(app);
mountReceipts(app);
mountSmsExtraction(app); // MC-LIVE-CORRECTIONS-021: /receipts/sms/*, also behind the processor token
mountMerchantEnrichment(app); // after mountReceipts: its /receipts/* token middleware guards these routes
app.onError((err, c) => {
  console.error('unhandled', err.message); // message only: never log bodies, tokens or keys
  return c.json({ error: 'internal_error' }, 500);
});

export default {
  fetch: app.fetch,
  scheduled: (event: ScheduledController, env: Env, ctx: ExecutionContext) => ctx.waitUntil(runScheduled(env, event.cron)),
} satisfies ExportedHandler<Env>;

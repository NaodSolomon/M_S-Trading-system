// MC-MANUAL-CBE-VISUAL-REVIEW-031 (shared with 032): serves a seeded FICTIONAL demo world as a local dashboard until stopped.
// In-memory only: stopping it (Ctrl+C) discards everything, starting it again reseeds the same dataset (that is the reset).
// Mock Telegram: nothing leaves this machine.
import { createServer } from 'node:http';
import { app } from '../../../apps/worker/src/index.ts';
import { clock } from '../../../apps/worker/src/core.ts';
import { createLoginCode } from '../../../apps/worker/src/dashboard/auth.ts';
import { processOutbox } from '../../../apps/worker/src/jobs/outbox.ts';
import { Demo, NOW, PEOPLE, seedDemo } from './seed.ts';

export async function serveDemo(label: string, port: number, extend?: (d: Demo) => Promise<unknown>) {
  const PORT = port;
  const d = new Demo().boot();
  await seedDemo(d, { leaveEnglishOpen: true });
  await extend?.(d);
  const start = Date.now();
  clock.now = () => NOW + (Date.now() - start); // the demo's own time keeps running from the seeded "now"
  const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}), passThroughOnException() {} };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
      // Local helper only: /demo/login/owner|rev1|rev2|rev3|support|viewer issues a fresh sign-in link for that fictional person.
      const who = url.pathname.match(/^\/demo\/login\/(\w+)$/)?.[1]?.toUpperCase() as keyof typeof PEOPLE | undefined;
      if (who && PEOPLE[who]) {
        res.writeHead(302, { location: `/dashboard/login?code=${await createLoginCode(d.env.DB, PEOPLE[who])}` }).end();
        return;
      }
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
          `<h1>MS Trading · Manual CBE demo ${label} (fictional, local)</h1><p>Sign in as: ${Object.keys(PEOPLE).map((k) => `<a href="/demo/login/${k.toLowerCase()}">${k}</a>`).join(' · ')}</p><p>Use a private window per person to compare two reviewers side by side.</p>`,
        );
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
      const r = await app.fetch(new Request(url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), d.env, ctx as never);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
      await processOutbox(d.env).catch(() => {}); // customer notices go to mock Telegram only
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  await new Promise<void>((ok) => server.listen(PORT, '127.0.0.1', ok));
  process.stderr.write(`\n${label} demo dashboard: http://localhost:${PORT}/  (fictional data, in memory; Ctrl+C to stop, run again to reset)\n`);
  await new Promise(() => {}); // until stopped
}

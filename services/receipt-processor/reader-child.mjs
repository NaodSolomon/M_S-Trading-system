// Reader child process (see isolated.mjs). One job at a time: { id, bytes } in, { id, result } out over IPC.
// It holds no secret (the parent strips tokens from its environment) and never touches the network.
import { createReader } from './reader.mjs';

const jobMs = Number(process.env.RECEIPT_JOB_MS) || undefined;
const reader = await createReader({ jobMs });
process.on('message', async (m) => {
  if (m?.close) {
    await reader.close();
    process.exit(0);
  }
  // Test seam for the parent's hard kill (tests/integration/receipt-isolation.test.ts): synchronous code that no
  // in-process timer can interrupt, like the catastrophic regex SEC-01 described.
  if (process.env.RECEIPT_CHILD_TEST_HANG === '1') for (;;);
  const result = await reader.read(m.bytes, m.opts);
  const u = process.resourceUsage(); // for health and load tests: peak memory and CPU of this child so far
  process.send?.({ id: m.id, result, usage: { maxRssKb: u.maxRSS, rssKb: Math.round(process.memoryUsage().rss / 1024), cpuMs: Math.round((u.userCPUTime + u.systemCPUTime) / 1000) } });
});
process.on('disconnect', () => process.exit(0)); // the parent is gone
process.send?.({ ready: true });

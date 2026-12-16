// WO-112 / MC-REC-004 / MC-FINAL-OCR-011B: receipt queue orchestration under a backlog (every job lives the 120-second deadline from creation), through the real bot flow and /receipts/* routes.
// The READER IS MOCKED: each job "takes" a simulated time (the clock is advanced), so these numbers are queue
// behaviour, not OCR throughput. Default run: 100 jobs. Full staged run (100/250/500): QUEUE_SCALE=1.
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { T0, call, clock, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
import { ATTEMPT_DEADLINE_MS, type Env } from '../../apps/worker/src/core.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const I2 = 'Creator Two (SYNTHETIC)';
const STAGES = process.env.QUEUE_SCALE ? [100, 250, 500] : [100];
const SPEEDS = [800, 2500]; // simulated ms per receipt: laptop synthetic average (MC-OVERNIGHT-002) and one container screenshot read (006A)
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: I2, RECEIPT_PROCESSOR_TOKEN: TOKEN })));

const rows = (sql: string) => db.raw.prepare(sql).all() as Record<string, unknown>[];
const lease = () => call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);
const post = (id: string, l: string, body: unknown) => call(env, 'POST', `/receipts/jobs/${id}/result`, body, undefined, { ...AUTH, 'x-receipt-lease': l });

/** n customers at the receipt step, each sends one photo at T0. Customer #2 cancels while waiting. */
async function queueBacklog(n: number) {
  clock.now = () => T0;
  await lease(); // processor is up
  const users = Array.from({ length: n }, (_, i) => String(7900000000 + i));
  for (const u of users) {
    await startIn(env, u, 'en');
    await tap(env, u, BUTTONS.register.en);
    await tap(env, u, I2);
    await tap(env, u, BUTTONS.complete.en);
    await tap(env, u, BUTTONS.receipt.en);
    await tap(env, u, 'CBE');
    mockTelegram.files.set(`f-${u}`, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    await webhook(env, { message: { photo: [{ file_id: `f-${u}`, file_unique_id: `u-${u}`, file_size: 4, width: 900, height: 700 }], chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
  }
  await tap(env, users[1]!, BUTTONS.cancel.en);
  return users;
}

/**
 * One processor working through the queue; the reading itself is simulated. After each result, and after a lease
 * whose sweep failed jobs, the Worker sends one outbox batch (25), as its waitUntil does in production. When the
 * queue is empty the processor keeps polling every 2 s (IDLE_MS); we count those polls until every customer is told.
 */
async function drain(simMs: number) {
  let sim = T0;
  let leases = 0;
  let idlePolls = 0;
  let firstDone: { id: string; lease: string } | undefined;
  let late = 0;
  const pending = () => Number(rows(`SELECT count(*) n FROM outbox WHERE status = 'pending'`)[0]!.n);
  const started = performance.now();
  for (;;) {
    const r = await lease();
    if (r.status === 204) {
      await processOutbox(env);
      // A real processor keeps polling every 2 s; jobs with less than 15 s left are not leased but expire on a later poll.
      if (!pending() && !Number(rows(`SELECT count(*) n FROM receipt_jobs WHERE status IN ('queued', 'processing')`)[0]!.n)) break;
      idlePolls++;
      sim += 2000;
      clock.now = () => sim;
      continue;
    }
    leases++;
    const { id, lease: l } = r.json as { id: string; lease: string };
    expect((await app.request(`/receipts/jobs/${id}/file`, { headers: { ...AUTH, 'x-receipt-lease': l } }, env)).status).toBe(200);
    sim += simMs;
    clock.now = () => sim;
    // MC-FINAL-OCR-011B: a result that lands after the job's 60 seconds is refused (409); the job is failed with a notice.
    const res = await post(id, l, { ok: true, fields: { provider: 'cbe', reference: `FT26Q${String(leases).padStart(7, '0')}`, amountMinor: 300000 } });
    if (res.status === 200) firstDone ??= { id, lease: l };
    else {
      expect(res.status).toBe(409);
      late++;
    }
    await processOutbox(env);
  }
  const workerMs = performance.now() - started;
  return { workerMs, leases, late, idlePolls, simEndS: (sim - T0) / 1000, firstDone };
}

describe('receipt queue orchestration (mock reader, simulated reading time)', () => {
  for (const n of STAGES)
    for (const simMs of SPEEDS)
      it(`${n} queued receipts at ${simMs} ms each: every job lives the 120-second deadline from creation; nothing read twice; every customer told the truth`, async () => {
        const users = await queueBacklog(n);
        const { workerMs, leases, late, idlePolls, simEndS, firstDone } = await drain(simMs);
        const byStatus = Object.fromEntries(rows(`SELECT status || coalesce(':' || error, '') s, count(*) n FROM receipt_jobs GROUP BY s`).map((r) => [r.s, r.n]));
        const done = Number(byStatus.done ?? 0);
        const timedOut = Number(byStatus['failed:timeout'] ?? 0);
        // Job k is leased at (k-1)*simMs, only while at least 15 s of its 60 s are left (MC-FINAL-RELEASE-012), and its result
        // lands at k*simMs, accepted only by 60 s. A job leased in time whose result lands after its deadline is refused (409).
        const leasedUpTo = Math.min(n - 1, Math.floor((ATTEMPT_DEADLINE_MS - 15_000) / simMs) + 1);
        const keptUpTo = Math.min(leasedUpTo, Math.floor(ATTEMPT_DEADLINE_MS / simMs));
        const tenMinuteRuleWouldKeep = Math.min(n - 1, Math.floor(600_000 / simMs) + 1);
        // One job (customer #2) was cancelled while waiting.
        expect(byStatus.cancelled).toBe(1);
        expect(done).toBe(keptUpTo);
        expect(late).toBe(leasedUpTo - keptUpTo);
        expect(done + timedOut + 1).toBe(n);
        expect(leases).toBe(done + late); // each job leased at most once: no double reading
        // A repeated result for an already finished job is refused (no duplicate result, no second notice).
        expect((await post(firstDone!.id, firstDone!.lease, { ok: true, fields: {} })).status).toBe(409);
        // Customers: read -> claim created at once (EN-24); timed out -> told and offered manual entry; cancelled -> nothing more.
        const status = (u: string) => rows(`SELECT status FROM receipt_jobs WHERE telegram_user_id = '${u}'`)[0]!.status;
        for (const u of users) {
          if (status(u) === 'done') expect(lastReply(u)).toBe(t('en', 'claim_received'));
          else if (status(u) === 'failed') expect(lastReply(u)).toBe(t('en', 'verification_timeout'));
          else expect(lastReply(u)).toBe(t('en', 'cancelled'));
        }
        expect(rows(`SELECT count(*) n FROM payment_claims`)[0]!.n).toBe(done); // one claim per read job, none for the rest
        expect(rows(`SELECT count(*) n FROM outbox WHERE kind = 'customer' AND dedupe_key LIKE 'claim:%'`)[0]!.n).toBe(done);
        expect(rows(`SELECT count(*) n FROM outbox WHERE kind = 'flow_notice'`)[0]!.n).toBe(timedOut);
        console.log(`QUEUE_RESULT ${JSON.stringify({ queued: n, simulatedMsPerJob: simMs, done, timedOut, cancelled: 1, simulatedSecondsUntilEveryoneTold: simEndS, idlePollsToNotifyTimedOut: idlePolls, previousTenMinuteRuleWouldHaveRead: tenMinuteRuleWouldKeep, lateResultsRefused: late, measuredWorkerMsTotal: Math.round(workerMs), measuredWorkerMsPerJob: +(workerMs / Math.max(1, leases)).toFixed(2) })}`);
      }, 300_000);

  it('processor down: waiting jobs fail after the deadline with a notice (cron tick), and new receipts are not queued at all', async () => {
    const users = await queueBacklog(20);
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000; // no lease poll: the processor is down and the deadline has passed
    await runScheduled(env, '*/5 * * * *');
    await processOutbox(env);
    expect(rows(`SELECT count(*) n FROM receipt_jobs WHERE status = 'failed' AND error = 'timeout'`)[0]!.n).toBe(19);
    expect(lastReply(users[5]!)).toBe(t('en', 'verification_timeout'));
  });

  it('a job waiting longer than the deadline is failed and never leased; one inside the window is leased', async () => {
    await queueBacklog(3); // two live jobs (#2 cancels)
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS / 2;
    expect((await lease()).status).toBe(200); // inside the window: leased
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000;
    expect((await lease()).status).toBe(204); // the sweep failed both (queued and mid-read) and nothing expired is handed out
    expect(rows(`SELECT count(*) n FROM receipt_jobs WHERE status = 'failed' AND error = 'timeout'`)[0]!.n).toBe(2);
    expect(rows(`SELECT count(*) n FROM receipt_jobs WHERE status IN ('queued', 'processing')`)[0]!.n).toBe(0);
  });

  it('MC-FINAL-OCR-011B: a result after the deadline is refused (409) and the customer told; a wrong lease token never posts', async () => {
    const [u] = await queueBacklog(2); // #2 cancels (helper), #1 is leased
    const r = await lease();
    const { id, lease: l } = r.json as { id: string; lease: string };
    const ok = { ok: true, fields: { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 330000 } };
    expect((await post(id, 'not-the-lease-token', ok)).status).toBe(409);
    clock.now = () => T0 + ATTEMPT_DEADLINE_MS + 1_000; // deadline passed (the lease itself runs 2 minutes)
    expect((await post(id, l, ok)).status).toBe(409); // late result refused
    expect(rows(`SELECT status, error FROM receipt_jobs WHERE telegram_user_id = '${u}'`)).toEqual([{ status: 'failed', error: 'timeout' }]);
    await processOutbox(env);
    expect(lastReply(u!)).toBe(t('en', 'verification_timeout'));
    expect(rows(`SELECT count(*) n FROM payment_claims`)[0]!.n).toBe(0); // the refused result created nothing
    expect((await lease()).status).toBe(204); // nothing is handed out again
  });
});

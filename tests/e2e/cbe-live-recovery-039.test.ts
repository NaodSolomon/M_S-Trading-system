// MC-039A: the 24 Dec 2026 incident on the Worker side (redacted): the official receipt of a genuine 3,150 ETB payment was given up after
// ONE attempt, 5 seconds before the customer's claim existed; the claim, and a retry with the same reference, both timed out. Real Worker
// routes and processor loop, staging-parity flags, in-memory database, mock Telegram, the bank answer played by the test. FICTIONAL.
import { beforeEach, describe, expect, it } from 'vitest';
import { diagnose } from '../../apps/worker/src/admin/diagnostics.ts';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { submitClaim } from '../../apps/worker/src/enrollment/service.ts';
import { app } from '../../apps/worker/src/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { cbeModeState } from '../../apps/worker/src/payments/cbe-mode.ts';
import { createEnrichmentWorker, type Detail } from '../../services/receipt-processor/cbe-receipt.mjs';
import { cbeSms, FT, transactionDetail } from '../fixtures/cbe-enrichment.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { enroll, makeEnv, T0 } from '../helpers/env.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const STAGING: Partial<Env> = {
  ALLOW_SYNTHETIC_EVENTS: 'false',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  REFERENCE_REDEMPTION: 'true',
  MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  RECEIPT_PROCESSOR_TOKEN: TOKEN,
};
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
let seq = 0;
const HOUR = 3600_000;
const at = (ms: number) => (clock.now = () => T0 + ms);
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const alerts = (key: string) => (db.raw.prepare(`SELECT payload FROM outbox WHERE kind = 'notify' AND dedupe_key LIKE ?`).all(`%${key}%`) as { payload: string }[]).map((r) => JSON.parse(r.payload).text as string);
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
const poll = (cbe = 'browser_json') => api('/receipts/jobs/lease', { method: 'POST', headers: { 'x-cbe-retrieval': cbe } });
/** The cron, with the processor polling as it always does (silent for 3 minutes, it would latch the manual fallback). */
const tick = async (cbe?: string) => {
  await poll(cbe);
  await runScheduled(env, '* * * * *');
};
/** One retrieval by the real processor loop, with the bank's side of it given. */
const retrieve = (d: Detail) => createEnrichmentWorker({ api, reader: { read: async () => null, close: async () => {} }, detail: async () => d, pageFallback: false }).runOnce();
const tx = (id?: string) => q<Record<string, unknown>>(`SELECT * FROM merchant_transactions ${id ? 'WHERE id = ?' : 'ORDER BY rowid DESC LIMIT 1'}`, ...(id ? [id] : []));

const notAsked: Detail = { ok: false, error: 'unsupported', category: 'transaction_response_not_observed', observed: 'page_http_status=200 request=not_sent net_error=none responses=2 blocked_hosts=none browser_start_ms=12034' };
const connectionFailed: Detail = { ok: false, error: 'network', category: 'transaction_request_failed', observed: 'page_http_status=200 request=failed net_error=ERR_CONNECTION_RESET responses=2 blocked_hosts=none browser_start_ms=12034' };
const paid = (o: Record<string, unknown> = {}): Detail => ({ ok: true, data: transactionDetail({ debitAmount: '3150.00', amountCredited: '3150.00', amountCreditedWithCurrency: 'ETB3150.00', amountDebited: '3151.20', amountDebitedWithCurrency: 'ETB3151.20', ...o }) });
async function merchantSms(o: Parameters<typeof cbeSms>[0] = {}) {
  const r = await sendEvents(env, phone, [{ eventId: `sms-039-${++seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - 5_000).toISOString(), body: cbeSms({ token: `v2-SYN039${String(seq).padStart(6, '0')}`, ...o }) }]);
  expect(r.json.acks![0]!.status).toBe('accepted');
  return tx() as { id: string; sms_candidate_id: string };
}
/** The customer's claim, as the screenshot reading or a typed reference submits it. */
async function claim(u: string, ref = FT) {
  if (!q(`SELECT 1 FROM participants WHERE telegram_user_id = ?`, u)) await enroll(env, u); // the 3,150 ETB direct price
  const e = q<{ id: string; status: string; price_minor: number }>(`SELECT e.id, e.status, e.price_minor FROM enrollments e JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, u);
  expect(e.price_minor).toBe(315000);
  return (await submitClaim(env, e, 'cbe', ref, undefined, `tg:${u}`)) as { claimId: string; outcome: string };
}
const claimRow = (id: string) => q<{ status: string; review_reason: string | null }>(`SELECT status, review_reason FROM payment_claims WHERE id = ?`, id);
const money = () => ({ credits: n('incoming_credits'), allocations: n('allocations'), entitlements: n('entitlements') });

beforeEach(async () => {
  ({ env, db } = makeEnv(STAGING));
  at(0);
  phone = await pairDevice(env);
  await poll();
});

describe('039A: a receipt whose transaction response was not seen', () => {
  it.each([['the page never sent its request', notAsked, 'response_not_observed'], ['its request failed on the network', connectionFailed, 'network']] as const)(
    'incident timeline, %s: the 30 s retry reads the receipt and the waiting claim is approved inside its own 120 s',
    async (_name, fault, lastError) => {
      await merchantSms();
      at(17_500); // as on 24 Dec: 17.5 s, no response
      expect(await retrieve(fault)).toBe('done');
      expect(tx()).toMatchObject({ enrichment_status: 'pending', attempts: 1, last_error: lastError, next_attempt_at: new Date(T0 + 47_500).toISOString() });
      expect(money()).toEqual({ credits: 0, allocations: 0, entitlements: 0 }); // a failed read is never evidence
      at(23_000); // the customer's screenshot arrives 5 s later
      const c = await claim('7939000001');
      expect(c.outcome).toBe('awaiting_credit');
      expect(await retrieve(paid())).toBe('idle'); // never before its time
      // Shown as it is while it lasts...
      expect(await cbeModeState(env)).toMatchObject({ effective: 'automatic', status: 'automatic_degraded', readiness: { recentFailures: 0, retrying: 1 } });
      expect(await diagnose(env)).toContain('4b CBE mode: automatic_degraded (1 receipt(s) being retried)');
      at(47_500);
      expect(await retrieve(paid())).toBe('done');
      expect(claimRow(c.claimId)).toMatchObject({ status: 'approved' });
      expect(money()).toEqual({ credits: 1, allocations: 1, entitlements: 1 });
      expect(q(`SELECT amount_minor, account_ref, template_id FROM incoming_credits`)).toEqual({ amount_minor: 315000, account_ref: '2065', template_id: 'cbe-receipt-v1' });
      // ...and recovered as soon as the receipt was read.
      expect(await cbeModeState(env)).toMatchObject({ status: 'automatic_operational', readiness: { recentFailures: 0, retrying: 0 } });
      expect(alerts('mtfail:')).toEqual([]);
    },
  );

  it('a page that never shows it: three tries (at once, 30 s, 5 min), then final with one alert; nothing is credited', async () => {
    await merchantSms();
    await retrieve(notAsked);
    at(30_000);
    await retrieve(notAsked);
    expect(tx()).toMatchObject({ enrichment_status: 'pending', attempts: 2, next_attempt_at: new Date(T0 + 330_000).toISOString() });
    expect(alerts('mtfail:')).toEqual([]);
    at(330_000);
    await retrieve(notAsked);
    expect(tx()).toMatchObject({ enrichment_status: 'failed', attempts: 3, last_error: 'response_not_observed' });
    expect(alerts('mtfail:')).toHaveLength(1);
    expect(alerts('mtfail:')[0]).toMatch(/could not be read \(response_not_observed\).*merchant statement/);
    at(86400_000);
    await tick(); // the re-queue of pre-039 rows does not touch it
    expect(await cbeModeState(env)).toMatchObject({ effective: 'automatic' });
    expect(await retrieve(paid())).toBe('idle');
    expect(money()).toEqual({ credits: 0, allocations: 0, entitlements: 0 });
  });

  it('a changed site (three receipts given up within the hour) still latches the existing manual fallback', async () => {
    for (let i = 0; i < 3; i++) await merchantSms();
    for (const ms of [0, 30_000, 330_000]) {
      at(ms);
      for (let i = 0; i < 3; i++) await retrieve(notAsked);
    }
    expect(n(`merchant_transactions WHERE enrichment_status = 'failed'`)).toBe(3);
    expect(await cbeModeState(env)).toMatchObject({ requested: 'automatic', effective: 'manual', hold: 'retrieval_failures' });
  });

  it('a genuinely unsupported answer (HTTP 200, not JSON) is still final at once', async () => {
    await merchantSms();
    await retrieve({ ok: false, error: 'unsupported', status: 200 });
    expect(tx()).toMatchObject({ enrichment_status: 'failed', attempts: 1, last_error: 'unsupported' });
  });

  it('a refusal by the bank is still final at once and never retried', async () => {
    await merchantSms();
    await retrieve({ ok: false, error: 'http_error', status: 403, category: 'http_403', refused: true });
    expect(tx()).toMatchObject({ enrichment_status: 'failed', attempts: 1 });
    expect(await cbeModeState(env)).toMatchObject({ effective: 'manual', hold: 'access_refused' });
  });

  it('a long bank outage: the admins are told once after the third try, the retries go on, and the payment is credited when it ends', async () => {
    await enroll(env, '7939000002'); // registered, then paid: the payment window counts from the bank's own time, not from the late read
    await merchantSms();
    for (const ms of [0, 30_000, 330_000, 2_130_000]) {
      at(ms); // at once, 30 s, 5 min, 30 min
      expect(await retrieve(connectionFailed)).toBe('done');
    }
    expect(tx()).toMatchObject({ enrichment_status: 'pending', attempts: 4 });
    expect(alerts('mtretry:')).toHaveLength(1);
    expect(alerts('mtretry:')[0]).toMatch(/still cannot be read after 3 tries \(network\).*merchant statement/);
    at(2_130_000 + 2 * 3600_000);
    expect(await cbeModeState(env)).toMatchObject({ status: 'automatic_degraded', readiness: { retrying: 1 } }); // hours later: still not "operational"
    await retrieve(paid());
    expect(money()).toEqual({ credits: 1, allocations: 0, entitlements: 0 }); // evidence, not an approval
    expect((await claim('7939000002')).outcome).toBe('approved'); // the customer's next try matches at once
  });

  it.each([
    ['another receiving account', { creditAccountNo: '1********7777' }],
    ['another amount than the SMS', { amountCredited: '3000.00', amountCreditedWithCurrency: 'ETB3000.00', debitAmount: '3000.00' }],
    ['a reversed transfer', { status: 'REVERSED' }],
  ])('the retried receipt shows %s: no credit, as before', async (_name, change) => {
    await merchantSms();
    await retrieve(notAsked);
    at(30_000);
    await retrieve(paid(change));
    expect(tx()).toMatchObject({ attempts: 2, last_error: null }); // read, and judged by the unchanged rules
    expect(tx().verification_status).not.toBe('corroborated');
    expect((await claim('7939000003')).outcome).toBe('awaiting_credit');
    expect(money()).toEqual({ credits: 0, allocations: 0, entitlements: 0 });
  });

  it('a new receipt is read before any retry, so receipts that failed never hold up a new customer', async () => {
    const old = await merchantSms();
    await retrieve(notAsked);
    at(30_000);
    const fresh = await merchantSms();
    const lease = async () => ((await (await api('/receipts/enrichment/lease', { method: 'POST' })).json()) as { id: string }).id;
    expect([await lease(), await lease()]).toEqual([fresh.id, old.id]);
  });

  it('the same receipt answered twice records one credit', async () => {
    await merchantSms();
    await retrieve(notAsked);
    at(30_000);
    const job = (await (await api('/receipts/enrichment/lease', { method: 'POST' })).json()) as { id: string; lease: string };
    const post = () => api(`/receipts/enrichment/${job.id}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease }, body: JSON.stringify({ ok: true, source: 'json', route: 'deterministic', fields: { provider: 'cbe', reference: FT, amountMinor: 315000, currency: 'ETB', receiverSuffix: '2065', status: 'completed', occurredAt: '11/12/2026 11:58:12' } }) });
    expect([(await post()).status, (await post()).status]).toEqual([200, 409]);
    expect(money().credits).toBe(1);
  });
});

describe('039A: receipts the earlier release gave up on', () => {
  /** What MC-037 left in the database for the incident: failed / unsupported after one attempt. */
  const givenUp = (id: string, o: { attempts?: number; error?: string } = {}) =>
    db.raw.prepare(`UPDATE merchant_transactions SET enrichment_status = 'failed', attempts = ?, last_error = ? WHERE id = ?`).run(o.attempts ?? 1, o.error ?? 'unsupported', id);

  it('the incident’s own receipt is read again after the deployment; the customer types the same reference once more and is approved, without paying twice', async () => {
    const m = await merchantSms();
    givenUp(m.id);
    const first = await claim('7939000010');
    at(121_000);
    await tick();
    expect(claimRow(first.claimId)).toEqual({ status: 'rejected', review_reason: 'verification_timeout' });
    expect(tx(m.id)).toMatchObject({ enrichment_status: 'failed' }); // not within an hour of a failure
    at(HOUR + 1000);
    await tick();
    expect(tx(m.id)).toMatchObject({ enrichment_status: 'pending', attempts: 1 });
    await retrieve(paid());
    expect(money()).toEqual({ credits: 1, allocations: 0, entitlements: 0 });
    expect((await claim('7939000010')).outcome).toBe('approved');
    expect(money()).toEqual({ credits: 1, allocations: 1, entitlements: 1 });
    expect(claimRow(first.claimId).status).toBe('rejected'); // history is not rewritten
  });

  it('one at a time, and an hour apart when they fail again: old receipts never cause the manual fallback', async () => {
    const old: { id: string }[] = [];
    for (let i = 0; i < 4; i++) {
      at(i * 1000);
      old.push(await merchantSms());
      givenUp(old[i]!.id);
    }
    const statuses = () => old.map((m) => tx(m.id).enrichment_status);
    let now = HOUR + 10_000;
    for (let k = 3; k >= 0; k--) {
      at(now);
      await tick();
      await tick();
      expect(statuses()).toEqual(old.map((_, i) => (i === k ? 'pending' : 'failed'))); // the newest first
      await retrieve(notAsked);
      at((now += 300_000));
      await retrieve(notAsked);
      await tick();
      expect(statuses()).toEqual(Array(4).fill('failed'));
      expect(await cbeModeState(env)).toMatchObject({ effective: 'automatic', hold: null, readiness: { recentFailures: 1 } });
      now += HOUR + 1000;
    }
    at(now);
    await tick();
    expect(statuses()).toEqual(Array(4).fill('failed')); // each had its tries; none is taken again
  });

  it('only those: not a used or rejected SMS, not other failures, not a row out of tries, not another retrieval mode', async () => {
    const [used, rejected, unreadable, spent, open] = [await merchantSms(), await merchantSms(), await merchantSms(), await merchantSms(), await merchantSms()];
    for (const m of [used, rejected, open]) givenUp(m.id);
    givenUp(unreadable.id, { error: 'unreadable' });
    givenUp(spent.id, { attempts: 3 });
    db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, occurred_at, received_at) VALUES ('k_used', 'manual_statement', 'cbe', 'FT26SYNUSED1', 315000, 'ETB', ?, ?)`).run(new Date(T0).toISOString(), new Date(T0).toISOString());
    db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'accepted', credit_id = 'k_used' WHERE id = ?`).run(used.sms_candidate_id);
    db.raw.prepare(`UPDATE sms_candidates SET verification_status = 'rejected' WHERE id = ?`).run(rejected.sms_candidate_id);
    const failed = () => [used, rejected, unreadable, spent, open].map((m) => tx(m.id).enrichment_status);
    at(HOUR + 1000);
    await tick('page');
    expect(q(`SELECT value FROM settings WHERE key = 'receipt_processor_cbe'`)).toEqual({ value: 'page' });
    expect(failed()).toEqual(Array(5).fill('failed'));
    expect(tx(rejected.id).verification_status).toBe('rejected'); // marked by the cron just now...
    expect((await cbeModeState(env)).readiness.recentFailures).toBe(0); // ...which is no retrieval failure of the last hour
    at(HOUR + 61_000);
    await tick();
    expect(failed()).toEqual(['failed', 'failed', 'failed', 'failed', 'pending']);
  });
});

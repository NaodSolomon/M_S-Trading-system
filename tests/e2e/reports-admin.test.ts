// Affiliate reports, admin controls and receipt hints. Synthetic data; mock Telegram transport.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, call, clock, command, enroll, inviteLinkFor, joinRequest, lastReply, makeEnv, mockTelegram, processOutbox } from '../helpers/env.ts';
import { enqueueReports } from '../../apps/worker/src/reports/index.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { TelegramApiError } from '../../apps/worker/src/telegram/client.ts';
import type { Env } from '../../apps/worker/src/core.ts';
import { app } from '../../apps/worker/src/index.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const at = (s: string) => (clock.now = () => Date.parse(s));
const CREATOR_CHAT = '9000002';
const reports = () => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === CREATOR_CHAT).map((c) => String(c.params.text));

async function enrollPaid(tgId: string, reference: string, ref?: string) {
  const e = await enroll(env, tgId, ref);
  const r = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference, amountMinor: Number(e.json.priceMinor) }, e.cookie);
  return { enrollmentId: String(e.json.enrollmentId), claimId: String(r.json.claimId) };
}

beforeEach(() => ({ env, db } = makeEnv()));

describe('affiliate reports', () => {
  async function timeline() {
    at('2026-12-11T09:10:00Z');
    const a = await enrollPaid('7200000001', 'FT2000000001', 'CREATOR');
    at('2026-12-11T09:20:00Z');
    await enrollPaid('7200000002', 'FT2000000002'); // direct: must never appear in the creator's counts
    at('2026-12-11T10:00:00Z');
    const c = await enrollPaid('7200000003', 'FT2000000003', 'CREATOR');
    at('2026-12-11T11:00:00Z');
    await command(env, ADMIN, `/approve_statement ${a.claimId} verified in statement`);
    await processOutbox(env);
    at('2026-12-11T11:30:00Z');
    await joinRequest(env, '7200000001', inviteLinkFor('7200000001'));
    at('2026-12-11T15:30:00Z'); // late payment lands in the next window
    await command(env, ADMIN, `/approve_statement ${c.claimId} verified in statement`);
    at('2026-12-11T16:00:00Z');
    await command(env, ADMIN, `/refund ${a.enrollmentId} merchant refunded outside system`);
  }

  it('counts per [start,end) window and cumulatively, referral only, no personal data', async () => {
    await timeline();
    at('2026-12-11T21:05:00Z');
    expect(await enqueueReports(env)).toBe(4); // 21-03 (empty), 03-09 (empty), 09-15, 15-21 UTC
    expect(await enqueueReports(env)).toBe(0); // durable window key: no duplicates
    mockTelegram.calls = [];
    await processOutbox(env);
    const sent = reports();
    expect(sent).toHaveLength(4);
    expect(sent[0]).toMatch(/2026-12-11 00:00 \(Addis Ababa\) → 2026-12-11 06:00/);
    expect(sent[0]).toMatch(/This window: registrations 0, confirmed payments 0, joined 0, refunds 0/);
    expect(sent[2]).toMatch(/This window: registrations 2, confirmed payments 1, joined 1, refunds 0/);
    expect(sent[2]).toMatch(/Cumulative: registrations 2, confirmed payments 1, joined 1, refunds 0, awaiting payment 1/);
    expect(sent[3]).toMatch(/This window: registrations 0, confirmed payments 1, joined 0, refunds 1/);
    expect(sent[3]).toMatch(/Cumulative: registrations 2, confirmed payments 2, joined 1, refunds 1, awaiting payment 0/);
    for (const t of sent) expect(t).not.toMatch(/FT2|7200000|User/);
  });

  it('stops after the window that contains campaign close', async () => {
    db.raw.exec(`UPDATE campaigns SET closes_at = '2026-12-11T10:00:00.000Z'`);
    at('2026-12-12T03:05:00Z');
    expect(await enqueueReports(env)).toBe(3);
  });

  it('no configured recipient -> generated but never sent', async () => {
    db.raw.exec(`UPDATE affiliates SET report_chat_id = NULL`);
    at('2026-12-11T03:05:00Z');
    await enqueueReports(env);
    await processOutbox(env);
    expect(db.raw.prepare(`SELECT status FROM outbox WHERE kind = 'report'`).get()).toEqual({ status: 'skipped' });
    expect(mockTelegram.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);
  });

  it('definite failures retry with backoff; ambiguous sends stop and alert; admin /retry re-queues', async () => {
    at('2026-12-11T03:05:00Z');
    await enqueueReports(env);
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && p.chat_id === CREATOR_CHAT ? new TelegramApiError(m, 'Forbidden: bot was blocked by the user', 403) : undefined);
    await processOutbox(env);
    expect(db.raw.prepare(`SELECT status, attempts FROM outbox WHERE kind = 'report'`).get()).toEqual({ status: 'pending', attempts: 1 });

    at('2026-12-11T03:30:00Z');
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && p.chat_id === CREATOR_CHAT ? new Error('fetch failed: socket closed') : undefined);
    await processOutbox(env);
    const row = db.raw.prepare(`SELECT id, status FROM outbox WHERE kind = 'report'`).get() as { id: string; status: string };
    expect(row.status).toBe('ambiguous');
    mockTelegram.fail = null;
    await processOutbox(env);
    expect(lastReply(ADMIN)).toMatch(/ambiguous/);

    await command(env, '7200000009', `/retry ${row.id}`);
    expect(lastReply('7200000009')).toMatch(/Unknown command/);
    await command(env, ADMIN, `/retry ${row.id}`);
    expect(lastReply(ADMIN)).toMatch(/twice/);
    await processOutbox(env);
    expect(db.raw.prepare(`SELECT status FROM outbox WHERE id = ?`).get(row.id)).toEqual({ status: 'sent' });
  });

  it('scheduled handler enqueues, sends and purges replay rows', async () => {
    at('2026-12-11T03:01:00Z');
    await enroll(env, '7200000010');
    at('2026-12-12T09:00:00Z');
    await runScheduled(env, '0 3,9,15,21 * * *');
    expect(reports().length).toBeGreaterThan(0);
    expect(db.raw.prepare('SELECT count(*) n FROM auth_replays').get()).toEqual({ n: 0 });
  });
});

describe('admin report preview and export', () => {
  it('preview shows completed + partial window and recipient state; export is formula-safe and admin-only', async () => {
    at('2026-12-11T09:30:00Z');
    await enrollPaid('7200000020', 'FT2000000020', 'CREATOR');
    db.raw.exec(`UPDATE participants SET display_name = '=HYPERLINK("http://x","y")'`);
    await command(env, ADMIN, '/report');
    expect(lastReply(ADMIN)).toMatch(/PREVIEW \(window still open\)/);
    expect(lastReply(ADMIN)).toMatch(/Recipient: configured/);

    await command(env, '7200000020', '/export');
    expect(mockTelegram.calls.some((c) => c.method === 'sendDocument')).toBe(false);
    await command(env, ADMIN, '/export');
    const doc = mockTelegram.calls.find((c) => c.method === 'sendDocument')!;
    expect(doc.params.chat_id).toBe(ADMIN);
    expect(String(doc.params.document)).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(String(doc.params.document).split('\r\n')).toHaveLength(2);
    expect(db.raw.prepare(`SELECT count(*) n FROM audit_log WHERE action = 'export_sent'`).get()).toEqual({ n: 1 });
  });

  it('/stats summarises state and flags', async () => {
    await command(env, ADMIN, '/stats');
    expect(lastReply(ADMIN)).toMatch(/Payment flow: ON/);
    expect(lastReply(ADMIN)).toMatch(/auto-match CBE OFF, Telebirr OFF/);
  });
});

describe('receipt hints endpoint', () => {
  it('suggests fields from QR text and bounds input size', async () => {
    const r = await app.request('/api/receipt-hints', { method: 'POST', body: 'telebirr Transaction Number: 0CK7ABC123 ETB 3,000.00' }, env);
    expect(await r.json()).toEqual({ provider: 'telebirr', reference: '0CK7ABC123', amountMinor: 300000 });
    const big = await app.request('/api/receipt-hints', { method: 'POST', body: 'x'.repeat(2001) }, env);
    expect(big.status).toBe(413);
  });
});

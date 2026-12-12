// Affiliate reports, admin controls and receipt hints. Synthetic data; mock Telegram transport.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, call, clock, command, enroll, lastReply, makeEnv, mockTelegram, processOutbox } from '../helpers/env.ts';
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

describe('former 6-hour affiliate reports (WO-048)', () => {
  it('are no longer queued or sent to the affiliate by the scheduler; replay rows are still purged', async () => {
    at('2026-12-11T09:10:00Z');
    await enrollPaid('7200000001', 'FT2000000001', 'CREATOR');
    at('2026-12-12T10:00:00Z');
    await runScheduled(env, '*/5 * * * *');
    await runScheduled(env, '5 21 * * *');
    expect(reports()).toHaveLength(0);
    expect(db.raw.prepare(`SELECT count(*) n FROM outbox WHERE kind = 'report'`).get()).toEqual({ n: 0 });
    expect(db.raw.prepare('SELECT count(*) n FROM auth_replays').get()).toEqual({ n: 0 });
  });

  it('a legacy queued report: definite failures retry, ambiguous sends stop and alert, admin /retry re-queues', async () => {
    at('2026-12-11T03:05:00Z');
    db.raw.prepare(`INSERT INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at) VALUES ('o_legacy', 'report', 'legacy', ?, ?, ?)`).run(JSON.stringify({ chatId: CREATOR_CHAT, text: 'legacy' }), '2026-12-11T03:05:00.000Z', '2026-12-11T03:05:00.000Z');
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && p.chat_id === CREATOR_CHAT ? new TelegramApiError(m, 'Forbidden: bot was blocked by the user', 403) : undefined);
    await processOutbox(env);
    expect(db.raw.prepare(`SELECT status, attempts FROM outbox WHERE kind = 'report'`).get()).toEqual({ status: 'pending', attempts: 1 });
    at('2026-12-11T03:30:00Z');
    mockTelegram.fail = (m, p) => (m === 'sendMessage' && p.chat_id === CREATOR_CHAT ? new Error('fetch failed: socket closed') : undefined);
    await processOutbox(env);
    expect(db.raw.prepare(`SELECT status FROM outbox WHERE id = 'o_legacy'`).get()).toEqual({ status: 'ambiguous' });
    mockTelegram.fail = null;
    await processOutbox(env);
    expect(lastReply(ADMIN)).toMatch(/ambiguous/);
    await command(env, '7200000009', '/retry o_legacy');
    expect(lastReply('7200000009')).toMatch(/Unknown command/);
    await command(env, ADMIN, '/retry o_legacy');
    expect(lastReply(ADMIN)).toMatch(/twice/);
    await processOutbox(env);
    expect(db.raw.prepare(`SELECT status FROM outbox WHERE id = 'o_legacy'`).get()).toEqual({ status: 'sent' });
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

// MC-EMAIL-GMAIL-001: Gmail API transport. fetch is stubbed (token + send endpoints); synthetic credentials and data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN, call, clock, command, enroll, inviteLinkFor, lastReply, makeEnv, processOutbox } from '../helpers/env.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { deliverDailyReports, EmailError, generateDailyReports, mockEmail } from '../../apps/worker/src/reports/daily.ts';
import { buildMime, emailHealth, gmailSend, resetGmailAuth } from '../../apps/worker/src/reports/gmail.ts';
import { config, liveEmailProblems, missingConfig, type Env } from '../../apps/worker/src/core.ts';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const SECRET = 'SYNTHETIC-client-secret-value';
const REFRESH = 'SYNTHETIC-refresh-token-0123456789';
const ACCESS = 'SYNTHETIC-access-token';
const RECIPIENT = 'creator.one@mailbox-provider.com';
const GMAIL = {
  EMAIL_MODE: 'gmail',
  EMAIL_LIVE_ENABLED: 'true',
  EMAIL_FROM: 'M_S Trading <reports@mstrading-reports.com>',
  GMAIL_SENDER: 'reports@mstrading-reports.com',
  GMAIL_CLIENT_ID: '123456789012-synthetic0abc.apps.googleusercontent.com',
  GMAIL_CLIENT_SECRET: SECRET,
  GMAIL_REFRESH_TOKEN: REFRESH,
  INFLUENCER_1_NAME: 'Creator One (SYNTHETIC)',
  INFLUENCER_1_EMAIL: RECIPIENT,
  EMAIL_TEST_RECIPIENT: RECIPIENT,
} satisfies Partial<Env>;

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const q = <T = Record<string, unknown>>(sql: string) => db.raw.prepare(sql).get() as T;
const n = (from: string) => (db.raw.prepare(`SELECT count(*) n FROM ${from}`).get() as { n: number }).n;
const at = (s: string) => (clock.now = () => Date.parse(s));

let calls: { url: string; init: RequestInit }[] = [];
let tokenAnswer: () => Promise<Response>;
let sendAnswer: () => Promise<Response>;
const realFetch = globalThis.fetch;
const sends = () => calls.filter((c) => c.url === SEND_URL);
const tokens = () => calls.filter((c) => c.url === TOKEN_URL);
const okToken = (expires = 3599) => async () => new Response(JSON.stringify({ access_token: ACCESS, expires_in: expires, scope: 'https://www.googleapis.com/auth/gmail.send', token_type: 'Bearer' }), { status: 200 });
const okSend = (id = 'gmail-msg-1') => async () => new Response(JSON.stringify({ id, threadId: 't1', labelIds: ['SENT'] }), { status: 200 });
/** Decodes the raw MIME sent to Gmail. */
const sentMime = (i = 0) => Buffer.from(JSON.parse(String(sends()[i]!.init.body)).raw as string, 'base64url').toString('utf8');

beforeEach(() => {
  resetGmailAuth();
  mockEmail.reset();
  calls = [];
  tokenAnswer = okToken();
  sendAnswer = okSend();
  globalThis.fetch = (async (url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url) === TOKEN_URL) return tokenAnswer();
    if (String(url) === SEND_URL) return sendAnswer();
    return realFetch(url, init); // nothing else is expected; let it fail loudly
  }) as typeof fetch;
  ({ env, db } = makeEnv(GMAIL));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

const dailyDue = async (o: Partial<Env> = {}) => {
  ({ env, db } = makeEnv({ ...GMAIL, ...o } as Partial<Env>));
  at('2026-12-11T21:10:00Z');
  await generateDailyReports(env);
};

/** Enrolment (with the Kmoney referral link or as a regular customer), claim and admin approval: one allocation. */
async function pay(tg: string, reference: string, ref?: string) {
  const e = await enroll(env, tg, ref);
  const price = Number(e.json.priceMinor);
  const c = await call(env, 'POST', '/api/claims', { provider: 'cbe', reference, amountMinor: price }, e.cookie);
  await command(env, ADMIN, `/approve_statement ${String(c.json.claimId)} ${price / 100} statement line checked, synthetic`);
  return String(c.json.claimId);
}
const PER_PAYMENT = { ...GMAIL, INFLUENCER_REPORT_MODE: 'per_payment' } satisfies Partial<Env>;

describe('Gmail transport: message and token', () => {
  it('sends the daily report once: token refresh, bearer, base64url RFC 5322 multipart text+HTML; recorded as sent via gmail with the message id', async () => {
    await dailyDue();
    await deliverDailyReports(env);
    expect(tokens()).toHaveLength(1);
    const form = new URLSearchParams(String(tokens()[0]!.init.body));
    expect(Object.fromEntries(form)).toEqual({ grant_type: 'refresh_token', client_id: GMAIL.GMAIL_CLIENT_ID, client_secret: SECRET, refresh_token: REFRESH });
    expect(sends()).toHaveLength(1);
    expect((sends()[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${ACCESS}`);
    const raw = JSON.parse(String(sends()[0]!.init.body)).raw as string;
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/); // base64url, no padding
    const mime = sentMime();
    expect(mime).toMatch(/^From: M_S Trading <reports@mstrading-reports\.com>\r\nTo: creator\.one@mailbox-provider\.com\r\nSubject: M_S Trading daily report for Creator One \(SYNTHETIC\): 2026-12-11\r\nMIME-Version: 1\.0\r\nContent-Type: multipart\/alternative; boundary="/);
    const parts = [...mime.matchAll(/Content-Type: (text\/\w+); charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/g)].map((m) => [m[1], Buffer.from(m[2]!.replace(/\r\n/g, ''), 'base64').toString('utf8')]);
    expect(parts.map((p) => p[0])).toEqual(['text/plain', 'text/html']);
    expect(parts[0]![1]).toMatch(/Verified enrollment revenue/);
    expect(parts[1]![1]).toMatch(/<!doctype html>/);
    const row = q<{ id: string; status: string; transport: string; last_error: string | null }>(`SELECT id, status, transport, last_error FROM influencer_reports`);
    expect(row).toMatchObject({ status: 'sent', transport: 'gmail', last_error: null });
    expect(JSON.parse(q<{ detail: string }>(`SELECT detail FROM audit_log WHERE action = 'email_accepted'`).detail)).toEqual({ provider: 'gmail', messageId: 'gmail-msg-1' });
    await deliverDailyReports(env);
    expect(sends()).toHaveLength(1); // sent: never again
  });

  it('UTF-8 subject and sender name become encoded words; CR/LF in any header value is refused before any request', async () => {
    const mime = buildMime('ኤም ኤስ ትሬዲንግ <reports@mstrading-reports.com>', { to: RECIPIENT, subject: `የዕለት ሪፖርት ${'ለ'.repeat(40)}`, text: 'ጽሑፍ', html: '<p>ጽሑፍ</p>' });
    const subject = /\r\nSubject: ([\s\S]*?)\r\nMIME/.exec(mime)![1]!;
    for (const w of subject.split('\r\n ')) expect(w.length).toBeLessThanOrEqual(75);
    const decoded = subject.split('\r\n ').map((w) => Buffer.from(/^=\?UTF-8\?B\?(.*)\?=$/.exec(w)![1]!, 'base64').toString('utf8')).join('');
    expect(decoded).toBe(`የዕለት ሪፖርት ${'ለ'.repeat(40)}`);
    expect(mime).toMatch(/^From: =\?UTF-8\?B\?.+\?= <reports@mstrading-reports\.com>\r\n/);
    for (const bad of [{ subject: 'Report\r\nBcc: victim@mailbox-provider.com' }, { to: `${RECIPIENT}\r\nBcc: victim@mailbox-provider.com` }, { to: 'not an address' }])
      await expect(gmailSend(GMAIL, { to: RECIPIENT, subject: 's', text: 't', html: 'h', idempotencyKey: 'k', ...bad })).rejects.toBeInstanceOf(EmailError);
    await expect(gmailSend({ ...GMAIL, EMAIL_FROM: 'M_S Trading\n <reports@mstrading-reports.com>' }, { to: RECIPIENT, subject: 's', text: 't', html: 'h', idempotencyKey: 'k' })).rejects.toThrow('header_injection');
    expect(calls).toHaveLength(0);
  });

  it('reuses the access token until near expiry, refreshes an expired one, and coalesces concurrent refreshes', async () => {
    const m = { to: RECIPIENT, subject: 's', text: 't', html: 'h', idempotencyKey: 'k' };
    at('2026-12-11T10:00:00Z');
    await Promise.all([gmailSend(GMAIL, m), gmailSend(GMAIL, m)]);
    expect([tokens().length, sends().length]).toEqual([1, 2]);
    at('2026-12-11T10:30:00Z');
    await gmailSend(GMAIL, m);
    expect(tokens()).toHaveLength(1);
    at('2026-12-11T11:00:00Z'); // expires_in 3599 s: within the early-refresh margin
    await gmailSend(GMAIL, m);
    expect(tokens()).toHaveLength(2);
  });

  it('401 on send refreshes once and retries once; a second 401 stops (no loop) as reauthorization_required', async () => {
    await dailyDue();
    let first = true;
    sendAnswer = async () => (first ? ((first = false), new Response('{}', { status: 401 })) : okSend('gmail-msg-2')());
    await deliverDailyReports(env);
    expect([tokens().length, sends().length]).toEqual([2, 2]);
    expect(q(`SELECT status FROM influencer_reports`)).toEqual({ status: 'sent' });

    await dailyDue();
    resetGmailAuth();
    calls = [];
    sendAnswer = async () => new Response('{}', { status: 401 });
    await deliverDailyReports(env);
    expect([tokens().length, sends().length]).toEqual([2, 2]);
    expect(q(`SELECT status, last_error FROM influencer_reports`)).toEqual({ status: 'failed', last_error: 'reauthorization_required' });
  });
});

describe('Gmail transport: failures', () => {
  it('revoked refresh token (invalid_grant): reauthorization_required, not sent, not dropped; resend after reauthorization delivers', async () => {
    await dailyDue();
    tokenAnswer = async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), { status: 400 });
    await deliverDailyReports(env);
    expect(sends()).toHaveLength(0);
    const row = q<{ id: string; status: string; last_error: string; delivered_at: string | null }>(`SELECT id, status, last_error, delivered_at FROM influencer_reports`);
    expect(row).toMatchObject({ status: 'failed', last_error: 'reauthorization_required', delivered_at: null });
    await processOutbox(env);
    expect(lastReply(ADMIN)).toMatch(/is failed \(reauthorization_required\)/);
    expect(await emailHealth(env)).toMatchObject({ provider: 'gmail', configured: true, authorization: 'reauthorization_required', failed: 1, lastFailureReason: 'reauthorization_required', lastAcceptedAt: null });
    // The founder re-authorizes (new secret), then resends.
    tokenAnswer = okToken();
    await command(env, ADMIN, `/resend_report ${row.id} reauthorized gmail, resending`);
    await deliverDailyReports(env);
    expect(sends()).toHaveLength(1);
    expect(q(`SELECT status FROM influencer_reports`)).toMatchObject({ status: 'sent' });
    expect(await emailHealth(env)).toMatchObject({ authorization: 'authorized', failed: 0, queued: 0, lastAcceptedAt: expect.any(String) });
  });

  it('429 with Retry-After: retryable, next attempt no sooner than the provider asked', async () => {
    await dailyDue();
    sendAnswer = async () => new Response('{"error":{"code":429}}', { status: 429, headers: { 'retry-after': '3600' } });
    await deliverDailyReports(env);
    const row = q<{ status: string; last_error: string; next_attempt_at: string }>(`SELECT status, last_error, next_attempt_at FROM influencer_reports`);
    expect(row).toMatchObject({ status: 'pending', last_error: 'temporary_failure' });
    expect(Date.parse(row.next_attempt_at) - clock.now()).toBe(3600_000);
    at('2026-12-11T21:40:00Z'); // the 2-minute backoff alone would allow this
    await deliverDailyReports(env);
    expect(sends()).toHaveLength(1);
    sendAnswer = okSend();
    at('2026-12-11T22:11:00Z');
    await deliverDailyReports(env);
    expect(q(`SELECT status FROM influencer_reports`)).toEqual({ status: 'sent' });
  });

  it('network failure after the request left: ambiguous, never re-sent automatically (daily and per-payment)', async () => {
    await dailyDue();
    sendAnswer = async () => {
      throw new TypeError('fetch failed');
    };
    await deliverDailyReports(env);
    expect(q(`SELECT status, last_error FROM influencer_reports`)).toEqual({ status: 'ambiguous', last_error: 'unknown_outcome' });
    sendAnswer = okSend();
    at('2026-12-13T09:00:00Z');
    await deliverDailyReports(env);
    expect(sends()).toHaveLength(1);

    ({ env, db } = makeEnv(PER_PAYMENT));
    calls = [];
    sendAnswer = async () => {
      throw new TypeError('fetch failed');
    };
    await pay('7600000001', 'FT26GML00001', 'CREATOR');
    await processOutbox(env);
    expect(q(`SELECT status, last_error FROM outbox WHERE kind = 'influencer_report'`)).toEqual({ status: 'ambiguous', last_error: 'network_unknown_outcome' });
    sendAnswer = okSend();
    for (let i = 1; i <= 3; i++) {
      clock.now = () => Date.parse('2026-12-11T09:00:00Z') + i * 3_600_000;
      await processOutbox(env);
    }
    expect(sends()).toHaveLength(1);
    expect(await emailHealth(env)).toMatchObject({ ambiguous: 1, reportMode: 'per_payment' });
  });
});

describe('Gmail transport: configuration guards', () => {
  it('fails closed with no request and no fallback to Resend: any missing credential, sender mismatch or wrong staging recipient', async () => {
    for (const o of [
      { GMAIL_CLIENT_ID: undefined },
      { GMAIL_CLIENT_ID: 'not-a-client-id' },
      { GMAIL_CLIENT_SECRET: undefined },
      { GMAIL_REFRESH_TOKEN: undefined },
      { EMAIL_LIVE_ENABLED: 'false' },
      { EMAIL_FROM: 'M_S Trading <reports@example.com>' },
      { GMAIL_SENDER: 'someone.else@mstrading-reports.com' },
      { EMAIL_TEST_RECIPIENT: 'someone.else@mailbox-provider.com' },
      { EMAIL_TEST_RECIPIENT: undefined },
    ] as Partial<Env>[]) {
      await dailyDue({ ...o, RESEND_API_KEY: 're_SYNTHETICtestkey0123456789' });
      await deliverDailyReports(env);
      expect(calls).toHaveLength(0);
      expect(q(`SELECT DISTINCT status FROM influencer_reports`)).toEqual({ status: 'pending' });
      expect(missingConfig(env).some((m) => m.startsWith('email: '))).toBe(true);
      expect((await emailHealth(env)).configured).toBe(false);
    }
    expect(liveEmailProblems({ ...env, ...GMAIL, GMAIL_SENDER: 'other@mstrading-reports.com' } as Env)).toContain('EMAIL_FROM address must equal GMAIL_SENDER (the authorized Gmail mailbox)');
    await dailyDue({ GMAIL_SENDER: undefined }); // GMAIL_SENDER is optional
    expect(missingConfig(env).filter((m) => m.startsWith('email: '))).toEqual([]);
    expect(config(env).emailMode).toBe('gmail');
    expect(missingConfig({ ...env, EMAIL_MODE: 'smtp' }).join()).toMatch(/EMAIL_MODE=smtp is not supported \(disabled, mock, resend or gmail\)/);
  });

  it('a trailing newline from a piped secret is tolerated', async () => {
    await dailyDue({ GMAIL_REFRESH_TOKEN: `${REFRESH}\r\n`, GMAIL_CLIENT_SECRET: `${SECRET}\n` });
    await deliverDailyReports(env);
    expect(new URLSearchParams(String(tokens()[0]!.init.body)).get('refresh_token')).toBe(REFRESH);
    expect(sends()).toHaveLength(1);
  });

  it('EMAIL_MODE=resend still uses Resend only, even with Gmail secrets present (regression)', async () => {
    await dailyDue({ EMAIL_MODE: 'resend', RESEND_API_KEY: 're_SYNTHETICtestkey0123456789' });
    sendAnswer = okSend();
    const resend: string[] = [];
    globalThis.fetch = (async (url: string) => (resend.push(String(url)), new Response(JSON.stringify({ id: 'resend-1' }), { status: 200 }))) as unknown as typeof fetch;
    await deliverDailyReports(env);
    expect(resend).toEqual(['https://api.resend.com/emails']);
    expect(q(`SELECT status, transport FROM influencer_reports`)).toEqual({ status: 'sent', transport: 'resend' });
  });

  it('switching provider (Resend -> Gmail) never re-sends an already-sent report', async () => {
    await dailyDue({ EMAIL_MODE: 'resend', RESEND_API_KEY: 're_SYNTHETICtestkey0123456789' });
    const realStub = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: 'resend-1' }), { status: 200 })) as unknown as typeof fetch;
    await deliverDailyReports(env);
    globalThis.fetch = realStub;
    expect(q(`SELECT status, transport FROM influencer_reports`)).toEqual({ status: 'sent', transport: 'resend' });
    env = { ...env, ...GMAIL };
    at('2026-12-12T09:00:00Z');
    await deliverDailyReports(env);
    expect(calls).toHaveLength(0);
  });
});

describe('Gmail transport: report policy', () => {
  it('staging per_payment: one report per newly allocated Kmoney payment, to EMAIL_TEST_RECIPIENT only; none for a regular customer or a repeated approval; duplicate processing sends once', async () => {
    ({ env, db } = makeEnv({ ...PER_PAYMENT, INFLUENCER_1_EMAIL: 'kmoney@mailbox-provider.com', EMAIL_TEST_RECIPIENT: 'kmoney@mailbox-provider.com' }));
    const claim = await pay('7600000002', 'FT26GML00002', 'CREATOR');
    await pay('7600000003', 'FT26GML00003'); // M_S Trading customer: no report
    await command(env, ADMIN, `/approve_statement ${claim} 3000 statement line checked again, synthetic`); // already approved
    expect(n(`outbox WHERE kind = 'influencer_report'`)).toBe(1);
    await Promise.all([processOutbox(env), processOutbox(env)]);
    await processOutbox(env);
    expect(sends()).toHaveLength(1);
    expect(sentMime()).toMatch(/\r\nTo: kmoney@mailbox-provider\.com\r\n/);
    expect(sentMime()).toMatch(/Subject: M_S Trading report for Creator One \(SYNTHETIC\): payment confirmed/);
    expect(await generateDailyReports(env)).toBe(0); // never both modes
    expect(q(`SELECT count(*) n FROM audit_log WHERE action = 'email_accepted'`)).toEqual({ n: 1 });
  });

  it('daily mode: exactly one logical report per completed Addis day, one send, however often the scheduler runs', async () => {
    at('2026-12-12T21:05:00Z');
    for (const cron of ['5 21 * * *', '* * * * *', '5 21 * * *']) await runScheduled(env, cron);
    expect(n('influencer_reports')).toBe(2); // 2026-12-11 and 2026-12-12
    expect(sends()).toHaveLength(2);
    expect(n(`influencer_reports WHERE status = 'sent'`)).toBe(2);
  });

  it('production is daily only: per_payment is ignored and named in /health, and no per-payment email is sent', async () => {
    ({ env, db } = makeEnv({ ...PER_PAYMENT, ENVIRONMENT: 'production', EMAIL_TEST_RECIPIENT: undefined }));
    expect(missingConfig(env)).toContain('INFLUENCER_REPORT_MODE=per_payment is ignored in production (daily report only)');
    await pay('7600000004', 'FT26GML00004', 'CREATOR');
    await processOutbox(env);
    expect(sends()).toHaveLength(0);
    at('2026-12-11T21:10:00Z');
    expect(await generateDailyReports(env)).toBe(1);
    expect(await emailHealth(env)).toMatchObject({ reportMode: 'daily', queued: 1 });
  });

  it('a failing email never changes the payment, entitlement, invitation or commission', async () => {
    ({ env, db } = makeEnv(PER_PAYMENT));
    tokenAnswer = async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    await pay('7600000005', 'FT26GML00005', 'CREATOR');
    const money = () => ({ alloc: n('allocations'), ent: n('entitlements'), commission: n('commission_earnings'), paid: n(`enrollments WHERE status = 'paid'`) });
    const before = money();
    expect(before).toEqual({ alloc: 1, ent: 1, commission: 1, paid: 1 });
    await processOutbox(env);
    expect(q(`SELECT status, last_error FROM outbox WHERE kind = 'influencer_report'`)).toEqual({ status: 'failed', last_error: 'reauthorization_required' });
    expect(money()).toEqual(before);
    expect(inviteLinkFor('7600000005')).toBeTruthy();
  });

  it('nothing secret reaches the console or the database', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    await dailyDue();
    tokenAnswer = async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: `revoked ${REFRESH}` }), { status: 400 });
    await deliverDailyReports(env);
    await dailyDue();
    resetGmailAuth();
    tokenAnswer = okToken();
    sendAnswer = async () => new Response(`{"error":"quota for ${RECIPIENT}"}`, { status: 503 });
    await deliverDailyReports(env);
    await dailyDue();
    sendAnswer = okSend();
    await deliverDailyReports(env);
    await processOutbox(env);
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    const stored = ['influencer_reports', 'audit_log', 'outbox', 'settings'].map((t) => JSON.stringify(db.raw.prepare(`SELECT * FROM ${t}`).all())).join();
    const health = JSON.stringify(await emailHealth(env));
    for (const s of [SECRET, REFRESH, ACCESS, RECIPIENT]) {
      expect(logged).not.toContain(s);
      expect(stored).not.toContain(s);
      expect(health).not.toContain(s);
    }
  });
});

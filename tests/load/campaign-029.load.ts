// MC-FINAL-CAMPAIGN-LOAD-TEST-029: repeatable campaign load harness. `npm run load:campaign` (LOAD_SCALE=quick for a short run).
//
// MEASURED LOCAL: the real Worker code (webhook, device events, receipt jobs, payments, outbox, cron) on in-memory SQLite, with
// the receipt processor's own modules. Telegram, Mistral, CBE and Gmail are mocks. A virtual clock advances by a MODELED Telegram
// latency per call and by one minute per cron tick; local CPU milliseconds are this PC's, not Cloudflare's.
// MODELED: receipt-processor slot queueing (simulateSlots) with assumed Mistral read times.
// Nothing here contacts Telegram, Mistral, CBE, Gmail or any deployed database.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { clock, outboxStmt, type Env } from '../../apps/worker/src/core.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { runOutbox } from '../../apps/worker/src/jobs/outbox.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { customerInvite } from '../../apps/worker/src/access/index.ts';
import { mockEmail } from '../../apps/worker/src/reports/daily.ts';
import { TELEGRAM_PAUSE_KEY, TelegramApiError, TelegramUncertainError } from '../../apps/worker/src/telegram/client.ts';
import { createPoller } from '../../services/receipt-processor/poller.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { CONTRACTS, createMistralOcr } from '../../services/receipt-processor/mistral.mjs';
// @ts-expect-error untyped .mjs
import { createMistralText, createSmsWorker } from '../../services/receipt-processor/sms-extraction.mjs';
// @ts-expect-error untyped .mjs
import { memoryBudget } from '../../services/receipt-processor/state.mjs';
import { createEnrichmentWorker } from '../../services/receipt-processor/cbe-receipt.mjs';
import { ADMIN, call, command, lastButtons, lastReply, makeEnv, mockTelegram, press, startIn, T0, tap, webhook } from '../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../helpers/device.ts';
import { cbeSms, receiptLink, transactionDetail } from '../fixtures/cbe-enrichment.ts';
import { screen, v2Headline } from '../fixtures/receipt-v2.ts';
import type { Ann } from '../fixtures/mistral-012.ts';

const QUICK = process.env.LOAD_SCALE === 'quick';
const OUT = process.env.LOAD_OUT ?? join('docs', 'reports', 'load-029');
const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0];
const STAGING: Partial<Env> = {
  ENVIRONMENT: 'test',
  DEMO_RESET_ON_START: 'false',
  ALLOW_SYNTHETIC_EVENTS: 'false',
  PAYMENT_FLOW_ENABLED: 'true',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  REFERENCE_REDEMPTION: 'true',
  MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  SMS_CANDIDATE_RETENTION_DAYS: '7',
  RECEIPT_PROCESSOR_TOKEN: TOKEN,
  INFLUENCER_2_NAME: 'Bertemios',
  MERCHANT_SMS_EXTRACTION: 'mistral',
  EMAIL_MODE: 'mock',
  INFLUENCER_REPORT_ENABLED: 'true',
  INFLUENCER_PROGRAM_ENABLED: 'true',
  INFLUENCER_REPORT_MODE: 'per_payment', // staging demonstration: one (mock) report email per influencer payment
  EMAIL_TEST_RECIPIENT: 'demo-recipient@mail.test',
  INFLUENCER_1_EMAIL: 'demo-recipient@mail.test',
};
type Outbox = readonly [number, number];
const OUTBOX: Record<string, Outbox> = { '25/25': [25, 25], '50/50': [50, 50], '50/100': [50, 100] };
const results: Record<string, unknown>[] = [];

// ---- statistics -----------------------------------------------------------------------------------------------------------
const sleepReal = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]! : null);
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const stats = (xs: number[]) => ({ n: xs.length, avg: avg(xs), p50: pct(xs, 50), p95: pct(xs, 95), max: xs.length ? Math.max(...xs) : null });

// ---- one isolated environment per scenario ----------------------------------------------------------------------------------
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let phone: Device;
let vt = T0; // virtual time
let statements = 0;
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...AUTH, ...(init.headers as Record<string, string>) } }, env) as Promise<Response>;
let smsAnswer: (text: string) => Ann = () => ({});
/** The SMS's own payment time follows the virtual clock (Addis Ababa, UTC+3), 30 s before it arrives. */
const smsTime = () => {
  const d = new Date(clock.now() - 30_000 + 3 * 3_600_000).toISOString();
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)} ${d.slice(11, 19)}`;
};
const SMS_BASE = { schema_version: 'merchant-sms-v1', is_payment_notification: true, transaction_status: null, uncertain_fields: [], contradictions: [], embedded_instructions_detected: false };
const smsModel = async (_u: unknown, init: RequestInit) => {
  const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(smsAnswer(body.messages[1]!.content)) } }], usage: { prompt_tokens: 600, completion_tokens: 120 } }), { status: 200 });
};
const extractSms = () => createSmsWorker({ api, log: () => {}, extractor: createMistralText({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', budget: memoryBudget({ maxRequests: 100_000, maxSpendUsd: 1_000, pricePer1000Pages: 0.2 }), fetchImpl: smsModel, now: () => clock.now() }) }).runOnce();
const noReader = { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} };
// 033M: with cbeFault on, every 5th CBE receipt retrieval fails once with a retryable error (timeout / crashed browser), then succeeds.
const cbeFault = { on: false, failedOnce: new Set<string>(), failures: 0 };
const enrich = () => createEnrichmentWorker({ api, reader: noReader, retrieve: async () => ({ ok: false, error: 'network' }), detail: async (url: string) => Number(url.slice(-4)) % 5 === 0 && cbeFault.on && !cbeFault.failedOnce.has(url) ? (cbeFault.failedOnce.add(url), cbeFault.failures++, { ok: false as const, error: 'network' }) : ({ ok: true, data: transactionDetail({ id: cbeRef(Number(url.slice(-4))), dateTimes: [new Date(clock.now() - 30_000).toISOString().slice(0, 19) + 'Z'], processingDate: new Date(clock.now() + 3 * 3_600_000).toISOString().slice(0, 10) }) }), pageFallback: false }).runOnce();
let seq = 0;
const tbBody = (ref: string) => `Dear QA Recipient\n\nYou have received ETB 3,000.00 from QA Sample Payer(2519****0001) 100209 on ${smsTime()}. Your transaction number is ${ref}. Your current E-Money Account balance is ETB 15,416.30.\n\nThank you for using telebirr\n\nEthio telecom`;
const sms = (sender: string, body: string, eventId = `sms-029-${++seq}`) => sendEvents(env, phone, [{ eventId, type: 'sms_raw', sender, parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(), body }]);
const tbRef = (i: number) => `QA029L${String(i).padStart(4, '0')}`;
const cbeRef = (i: number) => `FT29LOAD${String(i).padStart(4, '0')}`;
const cbeToken = (i: number) => `v2-LOAD029TOKEN${String(i).padStart(4, '0')}`;
const user = (i: number) => `79929${String(10000 + i)}`;

/** Telegram mock: modeled latency (virtual), per-chat order check, invitation and "verifying" timestamps. */
const tg = { advance: false, latencyMs: 150, inviteAt: new Map<string, number>(), verifyingAfterInvite: 0, inflightSameChat: 0, sends: 0 };
const inflight = new Map<string, number>();
async function boot(outbox: Outbox, over: Partial<Env> = {}) {
  ({ env, db } = makeEnv({ ...STAGING, OUTBOX_REQUEST_BATCH: String(outbox[0]), OUTBOX_SCHEDULED_BATCH: String(outbox[1]), ...over }));
  vt = T0;
  clock.now = () => vt;
  mockEmail.reset();
  statements = 0;
  const raw = db.raw;
  const prepare = raw.prepare.bind(raw);
  raw.prepare = ((s: string) => (statements++, prepare(s))) as typeof raw.prepare;
  // Cloudflare counts a db.batch() as one query: count its statements once.
  const batch = db.batch.bind(db);
  db.batch = ((st: unknown[]) => ((statements -= Math.max(0, st.length - 1)), batch(st as never))) as typeof db.batch;
  pauses.waits = 0;
  Object.assign(tg, { advance: false, inviteAt: new Map(), verifyingAfterInvite: 0, inflightSameChat: 0, sends: 0 });
  inflight.clear();
  mockTelegram.gate = async (m, p) => {
    if (m !== 'sendMessage') return;
    const c = String(p.chat_id);
    if ((inflight.get(c) ?? 0) > 0) tg.inflightSameChat++;
    inflight.set(c, (inflight.get(c) ?? 0) + 1);
    if (tg.advance) vt += tg.latencyMs; // outbox runs send one after another; inline webhook replies of different customers run in parallel
    tg.sends++;
    const invite = /t\.me\/\+mock/.test(JSON.stringify(p.reply_markup ?? ''));
    if (invite && !tg.inviteAt.has(c)) tg.inviteAt.set(c, vt);
    if (!invite && String(p.text).includes('Verifying Your Payment') && tg.inviteAt.has(c)) tg.verifyingAfterInvite++;
    await Promise.resolve();
    inflight.set(c, inflight.get(c)! - 1);
  };
  phone = await pairDevice(env);
  // Link the phone to the telebirr merchant account (a 10 birr test payment), as on staging.
  smsAnswer = () => ({ ...SMS_BASE, transaction_date_time: smsTime(), provider: 'telebirr', direction: 'incoming', reference: 'QASETUP029', amount: '10.00', currency: 'ETB', receiving_account_suffix: null, official_receipt_url: null });
  await sms('127', tbBody('QASETUP029').replace('3,000.00', '10.00'));
  await extractSms();
  const cand = q<{ id: string }>(`SELECT id FROM sms_candidates ORDER BY rowid DESC LIMIT 1`);
  await command(env, ADMIN, `/associate ${cand.id} telebirr merchant app, 11 Dec, 10 birr test payment`);
  expect(lastReply(ADMIN)).toMatch(/^Linked: phone/);
}
/** D1 queries made by fn, counted the way Cloudflare's per-invocation limit counts them (a batch is one). */
async function counted<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const s0 = statements;
  const r = await fn();
  return [r, statements - s0];
}
/** An outbox or cron invocation: its Telegram sends advance the virtual clock by the modeled latency. */
async function delivering<T>(fn: () => Promise<T>): Promise<[T, number]> {
  tg.advance = true;
  try {
    return await counted(fn);
  } finally {
    tg.advance = false;
  }
}

// ---- the customer journey ---------------------------------------------------------------------------------------------------
/** A customer during a Telegram pause: their reply was stored (029A). They wait until it arrives (the pause ends, an outbox run sends it). */
async function waitOutPause() {
  const until = Number(q<{ value: string } | undefined>(`SELECT value FROM settings WHERE key = ?`, TELEGRAM_PAUSE_KEY)?.value ?? 0);
  if (until <= vt) return;
  vt = until + 1;
  pauses.waits++;
  await delivering(() => runOutbox(env, 'request'));
}
const pauses = { waits: 0 };
async function tapW(u: string, label: string) {
  await waitOutPause();
  if (!lastButtons(u).some(([l]) => l === label)) await delivering(() => runOutbox(env, 'request'));
  await tap(env, u, label);
}
async function register(u: string) {
  await waitOutPause();
  await startIn(env, u, 'en', 'ref_CREATOR');
  await tapW(u, 'Register Now');
  await tapW(u, 'Complete Registration');
}
/** The Worker's waitUntil outbox run after a processor or phone request (merchant/index.ts, receipts/index.ts): app.request here has no ExecutionContext, so the harness runs it. */
let burstMode = false;
const afterRequest = async () => {
  if (!burstMode) await delivering(() => runOutbox(env, 'request'));
};
async function merchantPays(i: number, cbe: boolean) {
  if (cbe) {
    smsAnswer = () => ({ ...SMS_BASE, transaction_date_time: smsTime(), provider: 'cbe', direction: 'incoming', reference: null, amount: '3,000.00', currency: 'ETB', receiving_account_suffix: '2065', official_receipt_url: receiptLink(cbeToken(i)) });
    await sms('CBE', cbeSms({ amount: '3,000.00', token: cbeToken(i) }));
    await extractSms();
    while ((await enrich()) === 'done');
  } else {
    smsAnswer = () => ({ ...SMS_BASE, transaction_date_time: smsTime(), provider: 'telebirr', direction: 'incoming', reference: tbRef(i), amount: '3,000.00', currency: 'ETB', receiving_account_suffix: null, official_receipt_url: null });
    await sms('127', tbBody(tbRef(i)));
    await extractSms();
  }
  await afterRequest();
}
async function typeReference(u: string, provider: 'CBE' | 'telebirr', ref: string) {
  await waitOutPause();
  const labels = lastButtons(u).map(([l]) => l);
  if (!labels.includes('Cancel')) {
    await tapW(u, [BUTTONS.receipt.en, BUTTONS.receipt_again.en, 'Try Again'].find((l) => labels.includes(l)) ?? BUTTONS.receipt.en);
    await tapW(u, provider);
  }
  await waitOutPause();
  await command(env, u, ref);
}
const poll = () => call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);
async function sendScreenshot(u: string, idx: number) {
  if (!n(`receipt_jobs WHERE status = 'queued'`)) await poll(); // the processor is seen alive; never lease (and strand) a waiting job here
  await tapW(u, BUTTONS.receipt.en);
  await tapW(u, 'telebirr');
  const id = `f029-${++seq}`;
  mockTelegram.files.set(id, new Uint8Array([...PNG, idx & 0xff]));
  await webhook(env, { message: { photo: [{ file_id: id, file_unique_id: id, file_size: PNG.length + 1, width: 900, height: 700 }], chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
}
/** The processor reads every queued screenshot (`slots` in parallel), Mistral mocked: byte -> reference. */
async function readScreenshots(refOf: (b: number) => string, slots: number) {
  const now = () => clock.now();
  const fetchImpl = vi.fn(async (_u: unknown, init: RequestInit) => {
    const url = JSON.parse(String(init.body)).document.image_url as string;
    const b = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
    const ref = refOf(b[b.length - 1] ?? 0);
    return new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: screen({ ref }) }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(v2Headline({ reference: ref })) }), { status: 200 });
  });
  const managed = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', now, sleep: async () => {}, contract: CONTRACTS.mistral, fetchImpl, maxConcurrency: slots });
  const reader = createRoutedReader({ local: noReader, managed, fallback: 'none', mode: 'mistral', now });
  for (let k = 0; k < 50 && n(`receipt_jobs WHERE status = 'queued'`); k++) await createPoller({ api, reader, now, sleep: async () => {}, once: true, concurrency: slots }).run();
  await afterRequest();
}

/** Fixed mix per customer index: half CBE; a quarter of CBE customers type before the merchant SMS; every 5th telebirr customer sends a screenshot. */
// 033M: cbeShare (0..1) replaces the half/half split with a deterministic spread; null keeps the 029 plan exactly.
let cbeShare: number | null = null;
const isCbe = (i: number) => (cbeShare === null ? i % 2 === 1 : (i * 37) % 100 < cbeShare * 100);
const plan = (i: number) => { const cbe = isCbe(i); return { cbe, claimFirst: cbe && i % 4 === 3, screenshot: i % 10 === 0 }; };
/** 033M: the processor keeps polling: retryable CBE failures come due and are retried (virtual minutes pass). */
async function retryCbeOnce() {
  await processorAlive();
  while ((await enrich()) === 'done');
}
/** 033: the real processor polls the job queue every 2 s, which keeps it "in contact"; the harness polls only when nothing waits. */
async function processorAlive() {
  if (!n(`receipt_jobs WHERE status = 'queued'`)) await poll();
}
async function retryCbe() {
  for (let k = 0; k < 12 && n(`merchant_transactions WHERE enrichment_status IN ('pending', 'retry')`); k++) {
    vt += 60_000;
    await processorAlive();
    while ((await enrich()) === 'done');
    await afterRequest();
  }
}

interface Journey {
  label: string;
  customers: number;
  outbox: Outbox;
  burst?: boolean; // everyone at once, the outbox only runs afterwards (request runs + cron)
  cronOnly?: boolean; // with burst: every request-triggered run is lost, the cron catches up alone
  tgLatencyMs?: number;
  inject?: boolean; // 429, uncertain invitations, duplicates, stale buttons
  slots?: number;
}
async function journey(o: Journey) {
  await boot(o.outbox);
  burstMode = !!o.burst;
  tg.latencyMs = o.tgLatencyMs ?? 150;
  const N = o.customers;
  const users = Array.from({ length: N }, (_, i) => user(i));
  const cpu0 = process.cpuUsage();
  let rssPeak = process.memoryUsage().rss;
  const sampler = setInterval(() => (rssPeak = Math.max(rssPeak, process.memoryUsage().rss)), 25);
  const t0 = performance.now();
  const regMs: number[] = [];
  const regStmts: number[] = [];
  const claimMs: number[] = [];
  const claimStmts: number[] = [];
  const reqRunStmts: number[] = [];
  const cronStmts: number[] = [];
  const claimAt = new Map<string, number>();
  const staleButtons = new Map<string, string>();

  // A screenshot whose read never finishes (stuck OCR) stays leased throughout: unrelated claims must not wait for it.
  await register('7992999999');
  await sendScreenshot('7992999999', 255);
  expect((await poll()).status).toBe(200);

  for (const u of users) {
    const s = performance.now();
    const [, st] = await counted(() => register(u));
    regMs.push(performance.now() - s);
    regStmts.push(st);
    const b = lastButtons(u).find(([l]) => l === BUTTONS.receipt.en);
    if (b) staleButtons.set(u, b[1]);
  }
  const tReg = performance.now() - t0;

  // Merchant evidence first (except claim-first customers), then the customers.
  const tPay0 = performance.now();
  for (const [i] of users.entries()) if (!plan(i).claimFirst) await merchantPays(i, plan(i).cbe);
  const shots: number[] = [];
  let inject429 = o.inject;
  if (o.inject) {
    // Two invitations whose Telegram answer is lost (accepted, outcome unknown).
    const lost = new Set([users[2], users[4]]);
    mockTelegram.fail = (m, p) => {
      if (m === 'sendMessage' && lost.has(String(p.chat_id)) && /t\.me\/\+mock/.test(JSON.stringify(p.reply_markup ?? ''))) return new TelegramUncertainError('sendMessage', 'timeout');
      if (m === 'sendMessage' && inject429 && tg.sends > 40) return (inject429 = false), new TelegramApiError('sendMessage', 'Too Many Requests: retry after 7', 429, 7);
      return undefined;
    };
  }
  for (const [i, u] of users.entries()) {
    const p = plan(i);
    if (p.screenshot && !p.cbe) {
      shots.push(i);
      await sendScreenshot(u, shots.length - 1);
      claimAt.set(u, vt);
      continue;
    }
    const s = performance.now();
    const [, st] = await counted(() => typeReference(u, p.cbe ? 'CBE' : 'telebirr', p.cbe ? cbeRef(i) : tbRef(i)));
    claimMs.push(performance.now() - s);
    claimStmts.push(st);
    claimAt.set(u, vt);
    if (!o.burst) reqRunStmts.push((await delivering(() => runOutbox(env, 'request')))[1]); // waitUntil after the request
  }
  await readScreenshots((b) => tbRef(shots[b]!), o.slots ?? 2);
  for (const [i] of users.entries()) if (plan(i).claimFirst) await merchantPays(i, true); // the merchant SMS after the reference
  const tbAllocatedBeforeCbeRetries = users.filter((u, i) => !plan(i).cbe && tg.inviteAt.has(u)).length; // 033M: telebirr never waits for CBE retries
  await retryCbe();
  const tPay = performance.now() - tPay0;

  // Burst: every waiting request run fires now (two at a time), then the cron each virtual minute.
  if (o.burst && !o.cronOnly) {
    for (let k = 0; k < N; k += 2) {
      reqRunStmts.push((await delivering(() => Promise.all([runOutbox(env, 'request'), runOutbox(env, 'request')])))[1] / 2);
    }
  }
  const backlogAfterRequests = n(`outbox WHERE status = 'pending'`);
  const drain0 = vt;
  let ticks = 0;
  while (n(`outbox WHERE status = 'pending'`) && ticks < 120) {
    vt += 60_000;
    cronStmts.push((await delivering(() => runScheduled(env, '* * * * *')))[1]);
    ticks++;
  }
  const drainVirtualS = Math.round((vt - drain0) / 1000);

  // ---- injected checks ----
  const checks: Record<string, unknown> = {};
  if (o.inject) {
    mockTelegram.fail = null;
    const lostUsers = [users[2]!, users[4]!];
    checks.uncertainInvites = n(`outbox WHERE kind = 'issue_invite' AND status = 'ambiguous'`);
    const links = await Promise.all(lostUsers.map((u) => customerInvite(env, u, false)));
    checks.accessRecoversSameLink = links.every((l) => l.kind === 'existing');
    // Duplicate merchant SMS (same event resent; same text as a new event), duplicate reference by another customer.
    const credits = n('incoming_credits');
    smsAnswer = () => ({ ...SMS_BASE, transaction_date_time: smsTime(), provider: 'telebirr', direction: 'incoming', reference: tbRef(0), amount: '3,000.00', currency: 'ETB', receiving_account_suffix: null, official_receipt_url: null });
    await sms('127', tbBody(tbRef(0)), 'sms-029-dup-a');
    await sms('127', tbBody(tbRef(0)), 'sms-029-dup-a');
    await sms('127', tbBody(tbRef(0)));
    await extractSms();
    checks.duplicateSmsAddedCredits = n('incoming_credits') - credits;
    const alloc = n('allocations');
    await register('7992988881');
    await typeReference('7992988881', 'telebirr', tbRef(0));
    checks.reusedReferenceAllocations = n('allocations') - alloc;
    // Stale buttons: a paid customer presses the receipt button captured before payment.
    const claims = n('payment_claims');
    for (const [u, data] of [...staleButtons].slice(0, 5)) await press(env, u, data);
    checks.staleButtonNewClaims = n('payment_claims') - claims;
    // Gmail continues during a Telegram pause.
    db.raw.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run(TELEGRAM_PAUSE_KEY, String(vt + 600_000));
    const mails = mockEmail.sent.length;
    await outboxStmt(db, 'influencer_report', 'load029:pause-check', { allocationId: q<{ id: string }>(`SELECT id FROM allocations LIMIT 1`).id }).run();
    vt += 1_001;
    const tgBefore = tg.sends;
    await runOutbox(env, 'scheduled');
    checks.telegramSendsDuringPause = tg.sends - tgBefore;
    checks.emailDuringPause = mockEmail.sent.length - mails;
  }
  clearInterval(sampler);
  const cpu = process.cpuUsage(cpu0);
  const e2e = users.filter((u) => tg.inviteAt.has(u)).map((u) => tg.inviteAt.get(u)! - claimAt.get(u)!);
  const e2eOf = (cbe: boolean) => users.filter((u, i) => plan(i).cbe === cbe && tg.inviteAt.has(u)).map((u) => tg.inviteAt.get(u)! - claimAt.get(u)!);
  const row = {
    scenario: o.label,
    cbeShare: cbeShare ?? 0.5,
    cbeCustomers: users.filter((_, i) => plan(i).cbe).length,
    telebirrCustomers: users.filter((_, i) => !plan(i).cbe).length,
    telebirrAllocatedBeforeCbeRetries: tbAllocatedBeforeCbeRetries,
    cbeRetrievalFailuresInjected: cbeFault.failures,
    cbeMerchantTransactionsFailedFinal: n(`merchant_transactions WHERE enrichment_status = 'failed'`),
    paymentToInvitationVirtualMsTelebirr: stats(e2eOf(false)),
    paymentToInvitationVirtualMsCbe: stats(e2eOf(true)),
    kind: 'measured-local',
    customers: N,
    outbox: o.outbox.join('/'),
    telegramLatencyModelMs: tg.latencyMs,
    receiptSlots: o.slots ?? 2,
    screenshotClaims: shots.length,
    registrationsPerLocalSecond: Math.round(N / (tReg / 1000)),
    registrationLocalMs: stats(regMs.map(Math.round)),
    paymentPhaseLocalMs: Math.round(tPay),
    typedClaimLocalMs: stats(claimMs.map(Math.round)),
    paymentToInvitationVirtualMs: stats(e2e),
    outboxBacklogAfterRequestRuns: backlogAfterRequests,
    outboxDrainCronTicks: ticks,
    outboxDrainVirtualSeconds: drainVirtualS,
    statementsPerRegistration3Requests: stats(regStmts),
    statementsPerTypedClaimRequests: stats(claimStmts),
    statementsPerRequestOutboxRun: stats(reqRunStmts.filter((x) => x > 0)),
    statementsPerCronTick: stats(cronStmts),
    allocations: n('allocations'),
    entitlements: n('entitlements'),
    commissions: n('commission_earnings'),
    emailReportsSimulated: mockEmail.sent.length,
    invitationLinks: n('invites'),
    customersWithInvitationMessage: users.filter((u) => tg.inviteAt.has(u)).length,
    customersWhoWaitedOutAPause: pauses.waits,
    deferredRepliesStored: n(`outbox WHERE kind = 'reply'`),
    duplicateAllocationsPerCredit: q<{ m: number }>(`SELECT coalesce(max(c), 0) m FROM (SELECT count(*) c FROM allocations GROUP BY credit_id)`).m,
    duplicateInvitesPerEntitlement: q<{ m: number }>(`SELECT coalesce(max(c), 0) m FROM (SELECT count(*) c FROM invites GROUP BY entitlement_id)`).m,
    verifyingNoticeAfterInvitation: tg.verifyingAfterInvite,
    concurrentSendsToOneChat: tg.inflightSameChat,
    failedOrAmbiguousOutbox: n(`outbox WHERE status IN ('failed', 'ambiguous')`),
    failedClaims: n(`payment_claims WHERE status IN ('rejected', 'failed')`),
    expiredClaims: n(`payment_claims WHERE status = 'expired'`),
    stuckOcrJobStillLeased: n(`receipt_jobs WHERE status = 'processing'`),
    cpuUserMs: Math.round(cpu.user / 1000),
    peakRssMb: Math.round(rssPeak / 1048576),
    checks,
  };
  if (process.env.LOAD_DEBUG) console.log(users.map((u, i) => [i, u, tg.inviteAt.has(u), lastReply(u)?.slice(0, 80)]).filter((x) => !x[2]), db.raw.prepare(`SELECT status, error FROM receipt_jobs`).all(), db.raw.prepare(`SELECT c.status, c.review_reason, c.entry_method, c.reference_norm, (SELECT count(*) FROM receipt_jobs) jobs, (SELECT group_concat(status) FROM receipt_jobs) js FROM payment_claims c WHERE c.id NOT IN (SELECT claim_id FROM allocations WHERE claim_id IS NOT NULL)`).all());
  burstMode = false;
  results.push(row);
  return row;
}

// ---- modeled receipt slots ------------------------------------------------------------------------------------------------
/** Deterministic queue model: Poisson-like arrivals, log-normal-ish read times around meanMs, `slots` servers, 120 s deadline. */
function simulateSlots(o: { slots: number; perMinute: number; minutes: number; meanMs: number; burst?: number }) {
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const arrivals: number[] = [];
  if (o.burst) for (let k = 0; k < o.burst; k++) arrivals.push(0);
  else for (let t = -Math.log(1 - rnd()) * (60_000 / o.perMinute); t < o.minutes * 60_000; t += -Math.log(1 - rnd()) * (60_000 / o.perMinute)) arrivals.push(t);
  const free = Array<number>(o.slots).fill(0);
  const wait: number[] = [];
  const total: number[] = [];
  let expired = 0;
  for (const a of arrivals) {
    const k = free.indexOf(Math.min(...free));
    const start = Math.max(a, free[k]!);
    const service = o.meanMs * Math.exp(0.35 * (rnd() * 2 - 1) * 1.6);
    free[k] = start + service;
    wait.push(Math.round(start - a));
    total.push(Math.round(start + service - a));
    if (start + service - a > 120_000) expired++;
  }
  return { kind: 'modeled', scenario: o.burst ? `burst ${o.burst} screenshots` : `${o.perMinute} screenshots/min for ${o.minutes} min`, slots: o.slots, readMeanMs: o.meanMs, screenshots: arrivals.length, queueWaitMs: stats(wait), arrivalToResultMs: stats(total), pastDeadline120s: expired, capacityPerMinute: Math.round((o.slots * 60_000) / o.meanMs) };
}

afterAll(() => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, QUICK ? 'results-quick.json' : 'results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), scale: QUICK ? 'quick' : 'full', node: process.version, results }, null, 2));
  const flat = results.map((r) => Object.fromEntries(Object.entries(r).flatMap(([k, v]) => (v && typeof v === 'object' ? Object.entries(v as Record<string, unknown>).map(([k2, v2]) => [`${k}.${k2}`, v2]) : [[k, v]]))));
  const cols = [...new Set(flat.flatMap((r) => Object.keys(r)))];
  writeFileSync(join(OUT, QUICK ? 'results-quick.csv' : 'results.csv'), [cols.join(','), ...flat.map((r) => cols.map((c) => JSON.stringify(r[c] ?? '')).join(','))].join('\n'));
});

describe('029 campaign load (measured locally, mocks; see header)', () => {
  const sizes = QUICK ? [10, 25] : [10, 25, 50, 100];
  for (const N of sizes) {
    it(`${N} customers, outbox 50/100`, async () => {
      const r = await journey({ label: `${N} customers`, customers: N, outbox: OUTBOX['50/100']!, inject: N >= 50 });
      expect(r.duplicateAllocationsPerCredit).toBeLessThanOrEqual(1);
      expect(r.duplicateInvitesPerEntitlement).toBeLessThanOrEqual(1);
      expect(r.verifyingNoticeAfterInvitation).toBe(0);
      expect(r.concurrentSendsToOneChat).toBe(0);
      expect(r.allocations).toBe(N);
      if (r.checks.uncertainInvites !== undefined) {
        expect(r.checks).toMatchObject({ uncertainInvites: 2, accessRecoversSameLink: true, duplicateSmsAddedCredits: 0, reusedReferenceAllocations: 0, staleButtonNewClaims: 0 });
      }
    }, 600_000);
  }
  for (const [label, ob] of Object.entries(OUTBOX)) {
    for (const burst of QUICK ? [100] : [100, 200]) {
      it(`burst of ${burst}, outbox ${label}`, async () => {
        const r = await journey({ label: `burst ${burst}`, customers: burst, outbox: ob, burst: true });
        expect(r.allocations).toBe(burst);
        expect(r.duplicateInvitesPerEntitlement).toBeLessThanOrEqual(1);
        expect(r.verifyingNoticeAfterInvitation).toBe(0);
      }, 600_000);
    }
  }
  for (const label of ['50/100', '50/50'])
    it(`100 customers, every request-triggered run lost: the cron alone catches up (outbox ${label})`, async () => {
      const r = await journey({ label: 'burst 100, cron only', customers: 100, outbox: OUTBOX[label]!, burst: true, cronOnly: true });
      expect(r.allocations).toBe(100);
      // Finding (029): at 100 per cron run this catch-up measured over Cloudflare's 1,000 queries per invocation; 50 stays under.
      if (label === '50/50') expect(r.statementsPerCronTick.max!).toBeLessThan(1_000);
    }, 600_000);
  it('slow Telegram (1 s modeled per call), burst of 100, outbox 50/100: the time budget bounds every run', async () => {
    const r = await journey({ label: 'burst 100, slow Telegram', customers: 100, outbox: OUTBOX['50/100']!, burst: true, tgLatencyMs: 1_000 });
    expect(r.allocations).toBe(100);
  }, 600_000);

  it('500 queued outbox items per configuration and Telegram latency (cron-only drain)', async () => {
    for (const [label, ob] of Object.entries(OUTBOX)) {
      for (const lat of [150, 1_000]) {
        await boot(ob);
        tg.latencyMs = lat;
        await runOutbox(env, 'scheduled'); // the setup's own messages first
        await db.batch(Array.from({ length: 500 }, (_, i) => outboxStmt(db, 'notify', `q${i}`, { chatId: `8300${String(i).padStart(6, '0')}`, text: `m${i}` })));
        vt += 1;
        const sent0 = n(`outbox WHERE status = 'sent'`);
        const s0 = vt;
        const per: number[] = [];
        let ticks = 0;
        while (n(`outbox WHERE status = 'pending'`) && ticks < 60) {
          per.push((await delivering(() => runOutbox(env, 'scheduled')))[1]);
          ticks++;
          vt = Math.max(vt, s0 + ticks * 60_000);
        }
        results.push({ kind: 'measured-local', scenario: '500 queued items, cron only', outbox: label, telegramLatencyModelMs: lat, cronRuns: ticks, drainVirtualMinutes: ticks, sentPerRun: Math.round(500 / ticks), statementsPerCronRun: stats(per), delivered: n(`outbox WHERE status = 'sent'`) - sent0 });
        expect(n(`outbox WHERE status = 'sent'`) - sent0).toBe(500);
      }
    }
  }, 600_000);

  it(`3,000 registrations over a modeled hour (50 per virtual minute, 60% pay)${QUICK ? ' [quick: 10 minutes]' : ''}`, async () => {
    await boot(OUTBOX['50/100']!);
    const minutes = QUICK ? 10 : 60;
    const cron: number[] = [];
    const reg: number[] = [];
    const t0 = performance.now();
    const cpu0 = process.cpuUsage();
    let rssPeak = process.memoryUsage().rss;
    let i = 0;
    let paidN = 0;
    for (let m = 0; m < minutes; m++) {
      const shots: number[] = [];
      for (let k = 0; k < 50; k++, i++) {
        const u = user(i);
        const s = performance.now();
        await register(u);
        reg.push(performance.now() - s);
        vt += 1_200;
        if (i % 5 >= 3) continue; // 40% register without paying (yet)
        const p = plan(i);
        if (!p.claimFirst) await merchantPays(i, p.cbe);
        if (p.screenshot && !p.cbe) {
          shots.push(i);
          await sendScreenshot(u, shots.length - 1);
          await readScreenshots((b) => tbRef(shots[b]!), 2); // the processor polls continuously
        } else {
          await typeReference(u, p.cbe ? 'CBE' : 'telebirr', p.cbe ? cbeRef(i) : tbRef(i));
          await delivering(() => runOutbox(env, 'request'));
        }
        if (p.claimFirst) await merchantPays(i, true);
        paidN++;
        if (cbeFault.on && k % 10 === 9) await retryCbeOnce();
      }
      cron.push((await delivering(() => runScheduled(env, '* * * * *')))[1]);
      rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
    }
    let drain = 0;
    while (n(`outbox WHERE status = 'pending'`) && drain < 30) {
      vt += 60_000;
      cron.push((await delivering(() => runScheduled(env, '* * * * *')))[1]);
      drain++;
    }
    const cpu = process.cpuUsage(cpu0);
    const row = {
      kind: 'measured-local',
      scenario: `${minutes * 50} registrations over ${minutes} virtual minutes`,
      outbox: '50/100',
      registrations: minutes * 50,
      paying: paidN,
      localWallSeconds: Math.round((performance.now() - t0) / 1000),
      registrationLocalMs: stats(reg.map(Math.round)),
      statementsPerCronTick: stats(cron),
      drainTicksAfterCampaign: drain,
      allocations: n('allocations'),
      commissions: n('commission_earnings'),
      emailReportsSimulated: mockEmail.sent.length,
      invitationLinks: n('invites'),
      duplicateAllocationsPerCredit: q<{ m: number }>(`SELECT coalesce(max(c), 0) m FROM (SELECT count(*) c FROM allocations GROUP BY credit_id)`).m,
      verifyingNoticeAfterInvitation: tg.verifyingAfterInvite,
      expiredClaims: n(`payment_claims WHERE status = 'expired'`),
      failedOrAmbiguousOutbox: n(`outbox WHERE status IN ('failed', 'ambiguous')`),
      cpuUserMs: Math.round(cpu.user / 1000),
      peakRssMb: Math.round(rssPeak / 1048576),
    };
    if (process.env.LOAD_DEBUG) console.log(db.raw.prepare(`SELECT status, review_reason, count(*) n FROM payment_claims WHERE id NOT IN (SELECT claim_id FROM allocations WHERE claim_id IS NOT NULL) GROUP BY 1, 2`).all(), db.raw.prepare(`SELECT parse_status, extraction_status, review_reason, count(*) n FROM sms_candidates GROUP BY 1,2,3`).all(), vt - T0);
    results.push(row);
    expect(row.allocations).toBe(paidN);
    expect(row.duplicateAllocationsPerCredit).toBeLessThanOrEqual(1);
    expect(Math.max(...cron)).toBeLessThan(1_000);
  }, 1_800_000);

  it('receipt processor slots 1/2/4/8 (MODELED queue, assumed Mistral read times)', () => {
    for (const meanMs of [3_000, 6_000, 10_000])
      for (const slots of [1, 2, 4, 8])
        for (const load of [{ perMinute: 10, minutes: 60 }, { perMinute: 30, minutes: 60 }, { perMinute: 50, minutes: 60 }, { burst: 100, perMinute: 0, minutes: 0 }, { burst: 200, perMinute: 0, minutes: 0 }])
          results.push(simulateSlots({ slots, meanMs, ...load }));
    expect(results.some((r) => r.kind === 'modeled')).toBe(true);
  });
});

// ---- 033M: mixed-provider campaign (run with LOAD_033=1; LOAD_SCALE=quick shortens the hour) -------------------------------
const MIXES = [0.05, 0.1, 0.25, 0.5, 1, 0];
describe.runIf(process.env.LOAD_033 === '1')('033 mixed providers (measured locally, mocks; CBE retrieval mocked with injected retryable failures)', () => {
  afterAll(() => { cbeShare = null; cbeFault.on = false; });
  for (const share of MIXES)
    it(`100 customers, ${share * 100}% CBE / ${(1 - share) * 100}% telebirr, CBE faults injected`, async () => {
      cbeShare = share; cbeFault.on = true; cbeFault.failedOnce.clear(); cbeFault.failures = 0;
      const r = await journey({ label: `033 mix ${share * 100}% CBE, 100 customers`, customers: 100, outbox: OUTBOX['50/50']! });
      expect(r.allocations).toBe(100); // every valid payment exactly once, CBE retries included
      expect(r.duplicateAllocationsPerCredit).toBeLessThanOrEqual(1);
      expect(r.duplicateInvitesPerEntitlement).toBeLessThanOrEqual(1);
      expect(r.verifyingNoticeAfterInvitation).toBe(0);
      expect(r.cbeMerchantTransactionsFailedFinal).toBe(0);
      // No starvation: every telebirr customer except the screenshot ones (read later) had the invitation before any CBE retry ran.
      expect(r.telebirrAllocatedBeforeCbeRetries).toBeGreaterThanOrEqual(r.telebirrCustomers - Number(r.screenshotClaims));
    }, 600_000);
  for (const burst of [10, 25, 50, 100])
    it(`burst of ${burst} simultaneous claims, 25% CBE`, async () => {
      cbeShare = 0.25; cbeFault.on = true; cbeFault.failedOnce.clear(); cbeFault.failures = 0;
      const r = await journey({ label: `033 burst ${burst}, 25% CBE`, customers: burst, outbox: OUTBOX['50/50']!, burst: true });
      expect(r.allocations).toBe(burst);
      expect(r.duplicateAllocationsPerCredit).toBeLessThanOrEqual(1);
    }, 600_000);
  it('033E isolation: a CBE receipt retrieval that hangs does not delay telebirr claims or screenshot reading', async () => {
    cbeShare = 0; cbeFault.on = false;
    await boot(OUTBOX['50/50']!);
    // One CBE merchant SMS whose official-receipt retrieval hangs (a stuck browser page) until released.
    let release!: () => void;
    const hung = new Promise<void>((r) => (release = r));
    smsAnswer = () => ({ ...SMS_BASE, transaction_date_time: smsTime(), provider: 'cbe', direction: 'incoming', reference: null, amount: '3,000.00', currency: 'ETB', receiving_account_suffix: '2065', official_receipt_url: receiptLink(cbeToken(1)) });
    await sms('CBE', cbeSms({ amount: '3,000.00', token: cbeToken(1) }));
    await extractSms();
    const stuck = createEnrichmentWorker({ api, reader: noReader, retrieve: async () => ({ ok: false, error: 'network' }), detail: async () => (await hung, { ok: false as const, error: 'timeout' }), pageFallback: false }).runOnce();
    await sleepReal(20);
    expect(n(`merchant_transactions WHERE enrichment_status = 'processing'`)).toBe(1);
    const t0 = performance.now();
    const users = Array.from({ length: 20 }, (_, i) => user(i));
    for (const [i, u] of users.entries()) { await register(u); await merchantPays(i, false); }
    for (const [i, u] of users.slice(0, 10).entries()) await typeReference(u, 'telebirr', tbRef(i));
    for (const [k, u] of users.slice(10).entries()) await sendScreenshot(u, k);
    await readScreenshots((b) => tbRef(10 + b), 2);
    const ms = performance.now() - t0;
    const allocatedWhileCbeHung = n('allocations');
    const stillHung = n(`merchant_transactions WHERE enrichment_status = 'processing'`);
    release();
    await stuck;
    results.push({ kind: 'measured-local', scenario: '033E: telebirr + screenshots while one CBE retrieval hangs', telebirrClaims: 20, allocatedWhileCbeHung, cbeRetrievalStillInProgress: stillHung, localMs: Math.round(ms) });
    expect(allocatedWhileCbeHung).toBe(20);
    expect(stillHung).toBe(1);
  }, 600_000);
  it('033D telebirr: 100 merchant SMS in two batches, 50 claims at once (half before the SMS), equal amounts, a same-reference race; every query plan recorded', async () => {
    cbeShare = 0; cbeFault.on = false;
    await boot(OUTBOX['50/50']!);
    const seen = new Map<string, number>();
    const raw = db.raw as unknown as { prepare: (sql: string) => unknown };
    const orig = raw.prepare.bind(raw);
    raw.prepare = (sql: string) => (seen.set(sql, (seen.get(sql) ?? 0) + 1), orig(sql));
    const users = Array.from({ length: 100 }, (_, i) => user(i));
    for (const u of users) await register(u);
    smsAnswer = (text) => ({ ...SMS_BASE, transaction_date_time: smsTime(), provider: 'telebirr', direction: 'incoming', reference: /transaction number is (\w+)/.exec(text)?.[1] ?? null, amount: '3,000.00', currency: 'ETB', receiving_account_suffix: null, official_receipt_url: null });
    const t0 = performance.now();
    // 25 customers type their reference before their SMS arrives, all at once.
    const early = users.slice(50, 75);
    await Promise.all(early.map((u, k) => typeReference(u, 'telebirr', tbRef(50 + k))));
    const tEarly = performance.now() - t0;
    // 100 merchant SMS, as the phone sends them (50 per batch), equal amounts.
    const t1 = performance.now();
    for (const half of [0, 50]) {
      const events = Array.from({ length: 50 }, (_, k) => ({ eventId: `sms-033d-${half + k}`, type: 'sms_raw', sender: '127', parts: 2, occurredAt: new Date(clock.now() - 5_000).toISOString(), body: tbBody(tbRef(half + k)) }));
      expect((await sendEvents(env, phone, events)).status).toBe(200);
    }
    const tUpload = performance.now() - t1;
    const t2 = performance.now();
    for (let k = 0; k < 300 && n(`sms_candidates WHERE provider = 'telebirr' AND extraction_status IN ('pending', 'retry')`); k++) await extractSms();
    const tExtract = performance.now() - t2;
    // 25 more customers type at once after the SMS (merchant first); a second customer races one of them with the same reference.
    const t3 = performance.now();
    await register('7993399999');
    await Promise.all([...users.slice(0, 25).map((u, k) => typeReference(u, 'telebirr', tbRef(k))), typeReference('7993399999', 'telebirr', tbRef(0))]);
    const tLate = performance.now() - t3;
    await afterRequest();
    raw.prepare = orig;
    const hot = /^(incoming_credits|payment_claims|sms_candidates|allocations|merchant_transactions|entitlements|outbox|enrollments|participants|invites|commission_earnings|receipt_jobs)$/;
    const scans: { table: string; detail: string; calls: number; sql: string }[] = [];
    for (const [sql, calls] of seen) {
      if (!/^\s*(SELECT|UPDATE|DELETE|WITH)/i.test(sql)) continue;
      let plan: { detail: string }[];
      try { plan = db.raw.prepare('EXPLAIN QUERY PLAN ' + sql).all() as { detail: string }[]; } catch { continue; }
      // Every full scan is recorded (SQLite names an aliased table by its alias, so the table is taken from the SQL text as well).
      for (const p of plan) { const m = /^SCAN (\w+)/.exec(p.detail); if (m && !/USING (COVERING )?INDEX|CONSTANT ROW|SUBQUERY/.test(p.detail)) scans.push({ table: m[1]!, detail: p.detail, calls, sql: sql.replace(/\s+/g, ' ').slice(0, 220) }); }
    }
    const row = {
      kind: 'measured-local', scenario: '033D telebirr: 100 SMS, 50 simultaneous claims, same-reference race',
      claimsBeforeSmsLocalMs: Math.round(tEarly), smsUploadTwoBatchesLocalMs: Math.round(tUpload), smsExtractionLocalMs: Math.round(tExtract), claimsAfterSmsLocalMs: Math.round(tLate),
      telebirrCredits: n(`incoming_credits WHERE provider = 'telebirr'`), allocations: n('allocations'),
      raceLoserAllocations: n(`allocations a JOIN payment_claims p ON p.id = a.claim_id JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = '7993399999'`),
      duplicateAllocationsPerCredit: q<{ m: number }>(`SELECT coalesce(max(c), 0) m FROM (SELECT count(*) c FROM allocations GROUP BY credit_id)`).m,
      contestedReferenceClaims: n(`payment_claims WHERE reference_norm = '${tbRef(0)}'`),
      contestedReferenceStatuses: db.raw.prepare(`SELECT status, review_reason FROM payment_claims WHERE reference_norm = ?`).all(tbRef(0)),
      distinctStatements: seen.size, unindexedScansOnPaymentTables: scans,
    };
    results.push(row);
    expect(row.telebirrCredits).toBe(101); // 100 + the setup's 10 birr test payment
    // Two customers claimed one reference at the same moment: never first-come, so neither is approved automatically (both are held
    // for review with the rival flag); the other 49 claims (25 claim-first, 24 merchant-first) are allocated once each.
    expect(row.allocations).toBe(49);
    expect(n(`allocations a JOIN payment_claims p ON p.id = a.claim_id WHERE p.reference_norm = '${tbRef(0)}'`)).toBe(0);
    expect(row.contestedReferenceClaims).toBe(2);
    expect(row.duplicateAllocationsPerCredit).toBe(1);
    const hotScans = scans.filter((x) => hot.test(x.table) || [...x.sql.matchAll(/(?:FROM|JOIN|UPDATE) (\w+)(?: AS)? (\w+)?/gi)].some((m) => hot.test(m[1]!) && (m[2] === x.table || m[1] === x.table)));
    expect(hotScans).toEqual([]); // every payment-table statement of this flow uses an index
  }, 600_000);
  for (const share of QUICK ? [0.1, 0.5] : MIXES)
    it(`3,000 registrations, 1,800 paying, over a modeled hour at ${share * 100}% CBE${QUICK ? ' [quick: 10 minutes]' : ''}`, async () => {
      cbeShare = share; cbeFault.on = true; cbeFault.failedOnce.clear(); cbeFault.failures = 0;
      await boot(OUTBOX['50/50']!);
      const minutes = QUICK ? 10 : 60;
      const cron: number[] = [];
      const t0 = performance.now();
      const cpu0 = process.cpuUsage();
      let rssPeak = process.memoryUsage().rss;
      let i = 0;
      let paidN = 0;
      for (let m = 0; m < minutes; m++) {
        const shots: number[] = [];
        await processorAlive();
        for (let k = 0; k < 50; k++, i++) {
          const u = user(i);
          await register(u);
          vt += 1_200;
          if (i % 5 >= 3) continue; // 40% register without paying: 1,800 of 3,000 pay, 30 per minute
          const p = plan(i);
          if (!p.claimFirst) await merchantPays(i, p.cbe);
          if (p.screenshot && !p.cbe) {
            shots.push(i);
            await sendScreenshot(u, shots.length - 1);
            await readScreenshots((b) => tbRef(shots[b]!), 2);
          } else {
            await typeReference(u, p.cbe ? 'CBE' : 'telebirr', p.cbe ? cbeRef(i) : tbRef(i));
            await delivering(() => runOutbox(env, 'request'));
          }
          if (p.claimFirst) await merchantPays(i, true);
          paidN++;
          if (k % 10 === 9) await retryCbeOnce();
        }
        cron.push((await delivering(() => runScheduled(env, '* * * * *')))[1]);
        rssPeak = Math.max(rssPeak, process.memoryUsage().rss);
      }
      await retryCbe();
      let drain = 0;
      while (n(`outbox WHERE status = 'pending'`) && drain < 30) {
        vt += 60_000;
        cron.push((await delivering(() => runScheduled(env, '* * * * *')))[1]);
        drain++;
      }
      const cpu = process.cpuUsage(cpu0);
      const row = {
        kind: 'measured-local',
        scenario: `033 ${minutes * 50} registrations over ${minutes} virtual minutes, ${share * 100}% CBE`,
        cbeShare: share,
        outbox: '50/50',
        registrations: minutes * 50,
        paying: paidN,
        cbeRetrievalFailuresInjected: cbeFault.failures,
        localWallSeconds: Math.round((performance.now() - t0) / 1000),
        statementsPerCronTick: stats(cron),
        drainTicksAfterCampaign: drain,
        allocations: n('allocations'),
        commissions: n('commission_earnings'),
        invitationLinks: n('invites'),
        duplicateAllocationsPerCredit: q<{ m: number }>(`SELECT coalesce(max(c), 0) m FROM (SELECT count(*) c FROM allocations GROUP BY credit_id)`).m,
        duplicateEntitlementsPerEnrollment: q<{ m: number }>(`SELECT coalesce(max(c), 0) m FROM (SELECT count(*) c FROM entitlements GROUP BY enrollment_id)`).m,
        verifyingNoticeAfterInvitation: tg.verifyingAfterInvite,
        expiredClaims: n(`payment_claims WHERE status = 'expired'`),
        cbeMerchantTransactionsFailedFinal: n(`merchant_transactions WHERE enrichment_status = 'failed'`),
        cpuUserMs: Math.round(cpu.user / 1000),
        peakRssMb: Math.round(rssPeak / 1048576),
      };
      results.push(row);
      expect(row.allocations).toBe(paidN);
      expect(row.duplicateAllocationsPerCredit).toBeLessThanOrEqual(1);
      expect(row.duplicateEntitlementsPerEnrollment).toBeLessThanOrEqual(1);
      expect(Math.max(...cron)).toBeLessThan(1_000);
    }, 1_800_000);
});

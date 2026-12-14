// MC-AUDIT-001 reproductions (audit only). Each test states what the application does TODAY, so a passing test
// is a reproduced finding, not an approval of the behaviour. The real Worker code runs against an in-memory
// database with the mock Telegram transport; reader results are posted through the real /receipts routes.
// Nothing here is imported by the application and no production file is changed.
import { beforeEach, describe, expect, it } from 'vitest';
import { BUTTONS, t } from '../../../../apps/worker/src/telegram/messages.ts';
import { approveFromStatement, approveWithCredit } from '../../../../apps/worker/src/payments/index.ts';
import { ADMIN, T0, call, command, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../../../../tests/helpers/env.ts';
import type { Env } from '../../../../apps/worker/src/core.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const I2 = 'Creator Two (SYNTHETIC)'; // influencer 2: 3,000 ETB
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: I2, RECEIPT_PROCESSOR_TOKEN: TOKEN })));

const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const all = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).all(...a) as T[];
const say = (from: string, text: string) => webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from), first_name: 'Synthetic' } } });
const labels = (u: string) => lastButtons(u).map(([l]) => l);
let seq = 0;

function sendFile(u: string, unique = `uniq${++seq}`) {
  const fileId = `file-${unique}`;
  mockTelegram.files.set(fileId, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  return webhook(env, { message: { document: { file_id: fileId, file_unique_id: unique, file_size: 4, mime_type: 'image/png', file_name: 'receipt' }, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
}
/** Leases the next job and posts this reader result for it (what the processor does after reading). */
async function readerSays(fields: Record<string, unknown>) {
  const lease = await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);
  const job = lease.json as { id: string; lease: string };
  const r = await call(env, 'POST', `/receipts/jobs/${job.id}/result`, { ok: true, fields }, undefined, { ...AUTH, 'x-receipt-lease': job.lease });
  expect(r.status).toBe(200);
  await processOutbox(env);
  return job.id;
}
async function atReceiptStep(u: string) {
  await startIn(env, u, 'en');
  await tap(env, u, I2);
  await tap(env, u, BUTTONS.register.en);
  await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH); // processor liveness
  await tap(env, u, BUTTONS.receipt.en);
  await tap(env, u, 'CBE');
}
function credit(reference: string, p: { amount?: number; payer?: string | null; account?: string; template?: string } = {}) {
  const at = new Date(T0).toISOString();
  db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at)
                  VALUES (?, 'device', 'cbe', ?, ?, 'ETB', ?, ?, ?, 1, ?, ?)`).run(`k${++seq}`, reference, p.amount ?? 300000, p.account ?? '1234', p.payer === undefined ? '4821' : p.payer, p.template ?? 'synthetic-cbe-v1', at, at);
  return `k${seq}`;
}
const adminSees = async (cmd: string) => (await command(env, ADMIN, cmd), lastReply(ADMIN));
const claimColumns = () => all<{ name: string }>(`PRAGMA table_info(payment_claims)`).map((c) => c.name);

describe('MC-QA-002: what the receipt said is not kept with the claim', () => {
  const U = '7811000001';

  it('schema: a claim has one amount column and no link to the receipt job that produced it', () => {
    expect(claimColumns()).toEqual(['id', 'enrollment_id', 'provider', 'reference_norm', 'amount_minor', 'payer_hint', 'status', 'review_reason', 'created_at', 'decided_at', 'decided_by']);
  });

  it('underpayment receipt (2,900 on a 3,000 order): blocked at Confirm, but one edit makes it a normal 3,000 claim; the reviewer never sees 2,900', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ provider: 'cbe', reference: 'FT26AUD0001A', amountMinor: 290000, payerSuffix: '4821', receiverSuffix: '9999', status: 'completed' });
    expect(lastReply(U)).toContain('2,900 ETB');
    await tap(env, U, 'Confirm');
    expect(lastReply(U)).toMatch(/^The amount on this receipt \(2,900 ETB\) is different from your enrollment fee \(3,000 ETB\)/);
    await tap(env, U, 'Edit Details');
    await tap(env, U, lastButtons(U)[1]![0]); // "amount"
    await say(U, '3000');
    await tap(env, U, 'Confirm');
    const claim = q<{ id: string; amount_minor: number }>('SELECT id, amount_minor FROM payment_claims');
    expect(claim.amount_minor).toBe(300000); // the fee, not what the receipt printed
    const seen = await adminSees(`/claim ${claim.id}`);
    expect(seen).toContain('amount 3,000 ETB (order price 3,000 ETB)');
    expect(seen).not.toMatch(/2,900|9999/); // neither the receipt's amount nor its receiver reaches the reviewer
    // The reader's result still exists for 7 days, but nothing connects it to the claim.
    expect(JSON.parse(q<{ result: string }>('SELECT result FROM receipt_jobs').result)).toMatchObject({ amountMinor: 290000, receiverSuffix: '9999' });
  });

  it('partial extraction (amount and status read, no reference): told "could not read", every read field dropped, manual entry records the fee', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ amountMinor: 350000, status: 'completed', payerSuffix: '4821' }); // an overpayment receipt without a readable reference
    expect(lastReply(U)).toBe(t('en', 'receipt_unreadable'));
    expect(q('SELECT reference, amount_minor, payer_hint FROM bot_flows')).toEqual({ reference: null, amount_minor: null, payer_hint: null });
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26AUD0002B');
    expect(lastReply(U)).toBe(t('en', 'enter_payer')); // asked again although the reader had the digits
    await say(U, '4821');
    expect(q('SELECT amount_minor FROM payment_claims')).toEqual({ amount_minor: 300000 });
    expect(lastReply(U)).toContain('3,000 ETB'); // the customer who paid 3,500 is told 3,000
  });

  it('statement approval records the fee as the credit amount, whatever the statement showed', async () => {
    await atReceiptStep(U);
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26AUD0003C');
    await say(U, '4821');
    const id = q<{ id: string }>('SELECT id FROM payment_claims').id;
    expect(await approveFromStatement(env, `admin:${ADMIN}`, id, 'statement entry 14 Dec checked')).toMatch(/^Approved/);
    expect(q('SELECT source, amount_minor FROM incoming_credits')).toEqual({ source: 'manual_statement', amount_minor: 300000 });
  });
});

describe('MC-REC-008: a failed or pending receipt is not stopped', () => {
  const U = '7811000002';
  it.each(['failed', 'pending', 'reversed'])('receipt status "%s": shown as one line among the details; Confirm creates an ordinary pending claim', async (status) => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ provider: 'cbe', reference: 'FT26AUD0004D', amountMinor: 300000, payerSuffix: '4821', status });
    expect(lastReply(U)).toContain('Receipt status:');
    expect(labels(U)).toEqual(['Confirm', 'Edit Details', 'Send Another Receipt']); // same buttons as a completed receipt
    await tap(env, U, 'Confirm');
    expect(lastReply(U)).toMatch(/^We have received your payment details\./);
    expect(q('SELECT status, review_reason FROM payment_claims')).toEqual({ status: 'pending', review_reason: null });
  });
});

describe('MC-QA-003: a receipt sent outside the payment step', () => {
  const U = '7811000003';
  it('paid customer re-sends the receipt: generic "did not understand"', async () => {
    await atReceiptStep(U);
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26AUD0005E');
    await say(U, '4821');
    credit('FT26AUD0005E');
    const id = q<{ id: string }>('SELECT id FROM payment_claims').id;
    expect(await approveWithCredit(env, `admin:${ADMIN}`, id, 'payer checked in statement')).toMatch(/^Approved/);
    await sendFile(U);
    expect(lastReply(U)).toBe(t('en', 'not_understood'));
  });
  it('customer with a claim under review re-sends the receipt: told to tap Submit Receipt, which then says a claim is already open', async () => {
    await atReceiptStep(U);
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26AUD0006F');
    await say(U, '4821');
    await sendFile(U);
    expect(lastReply(U)).toBe(t('en', 'receipt_not_expected'));
    await tap(env, U, BUTTONS.receipt.en);
    expect(lastReply(U)).toBe(t('en', 'claim_open'));
  });
});

describe('payer ownership and reviewer evidence', () => {
  it('a copied receipt wins if it is claimed first: reference and payer digits are both printed on the receipt (auto-match on)', async () => {
    ({ env, db } = makeEnv({ INFLUENCER_2_NAME: I2, RECEIPT_PROCESSOR_TOKEN: TOKEN, AUTO_MATCH_CBE_ENABLED: 'true' }));
    const COPIER = '7811000010';
    const PAYER = '7811000011';
    credit('FT26AUD0007G', { payer: '4821' }); // the genuine payment has reached the merchant
    for (const u of [COPIER, PAYER]) {
      await atReceiptStep(u);
      await tap(env, u, 'Enter Reference Manually');
      await say(u, 'FT26AUD0007G'); // both read it off the same receipt image
      await say(u, '4821');
    }
    const rows = all<{ tg: string; status: string; reason: string | null }>(`SELECT pa.telegram_user_id tg, c.status, c.review_reason reason FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants pa ON pa.id = e.participant_id ORDER BY c.created_at, c.rowid`);
    expect(rows).toEqual([
      { tg: COPIER, status: 'approved', reason: null },
      { tg: PAYER, status: 'review', reason: 'credit_allocated' },
    ]);
  });

  it('with auto-match off (the production setting) the same case waits for a reviewer, whose screen shows only that the 4 digits match', async () => {
    const COPIER = '7811000012';
    credit('FT26AUD0008H', { payer: '4821' });
    await atReceiptStep(COPIER);
    await tap(env, COPIER, 'Enter Reference Manually');
    await say(COPIER, 'FT26AUD0008H');
    await say(COPIER, '4821');
    const c = q<{ id: string; status: string; review_reason: string }>('SELECT id, status, review_reason FROM payment_claims');
    expect(c).toMatchObject({ status: 'review', review_reason: 'auto_match_disabled' });
    const seen = await adminSees(`/claim ${c.id}`);
    expect(seen).toContain('payer hint 4821');
    expect(seen).toContain('payer 4821');
  });

  it('a credit to an account that is not the merchant\'s, from an unlisted template: flagged for review, and /approve still allocates it', async () => {
    const U = '7811000013';
    credit('FT26AUD0009J', { account: '4321', template: 'unknown-template' });
    await atReceiptStep(U);
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26AUD0009J');
    await say(U, '4821');
    const c = q<{ id: string; review_reason: string }>('SELECT id, review_reason FROM payment_claims');
    expect(c.review_reason).toBe('wrong_or_unknown_account,unverified_template,auto_match_disabled');
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c.id, 'looked fine to me')).toMatch(/^Approved/);
    expect(q('SELECT status FROM enrollments')).toEqual({ status: 'paid' });
  });
});

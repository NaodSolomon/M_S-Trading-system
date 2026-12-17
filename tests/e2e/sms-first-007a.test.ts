// MC-INTEGRATION-007A: SMS-first verification. Direct backend checks of the receiving-event route (WO-141), the claim
// and evidence separation (WO-142), claim evidence (WO-143, AUD-01/02) and partial receipt reads (WO-144, AUD-10).
// SYNTHETIC data only, mock Telegram, in-memory database. Reader results are posted through the real /receipts routes.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { approveFromStatement, approveWithCredit } from '../../apps/worker/src/payments/index.ts';
import { ADMIN, call, clock, command, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
import { creditEvent, pairDevice, receiptKey, type Device } from '../helpers/device.ts';
import type { Env } from '../../apps/worker/src/core.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const I2 = 'Creator Two (SYNTHETIC)'; // influencer 2 (Bertemios): 3,000 ETB since MC-HOTFIX-002
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: I2, RECEIPT_PROCESSOR_TOKEN: TOKEN, RECEIVING_ACCOUNTS: 'cbe:1234,telebirr:5678' })));

const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const say = (from: string, text: string) => webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from), first_name: 'Synthetic' } } });
const labels = (u: string) => lastButtons(u).map(([l]) => l);

/** A signed request with optional tampering, exactly as the phone signs (P-256 DER over METHOD/PATH/TS/NONCE/SHA256). */
async function signed(d: Device, body: unknown, o: { nonce?: string; sendBody?: string; key?: KeyObject; id?: string } = {}) {
  const text = JSON.stringify(body);
  const ts = String(clock.now());
  const nonce = o.nonce ?? randomBytes(16).toString('hex');
  const canonical = `POST\n/device/events\n${ts}\n${nonce}\n${createHash('sha256').update(text).digest('hex')}`;
  const sig = sign('sha256', Buffer.from(canonical), { key: o.key ?? d.key, dsaEncoding: 'der' }).toString('base64');
  const res = await app.request('/device/events', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': o.id ?? d.id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig }, body: o.sendBody ?? text }, env);
  return { status: res.status, json: (await res.json()) as { acks?: { eventId: string; status: string; reason?: string }[]; error?: string; reason?: string } };
}

describe('WO-141: receiving-event backend, direct checks (no QA adapter in between)', () => {
  let d: Device;
  beforeEach(async () => void (d = await pairDevice(env)));

  it('1, 5: a valid signed event creates exactly one merchant credit; the same event again is a duplicate', async () => {
    const ev = creditEvent({ reference: 'FT26REC0001A', amountMinor: 300000 });
    expect((await signed(d, { events: [ev] })).json.acks).toEqual([{ eventId: ev.eventId, status: 'accepted' }]);
    expect((await signed(d, { events: [ev] })).json.acks).toEqual([{ eventId: ev.eventId, status: 'duplicate' }]);
    // A different event id carrying the same provider reference is never a second credit: identical facts corroborate
    // the first record (WO-162), different facts are a conflict kept for a human.
    expect((await signed(d, { events: [{ ...ev, eventId: 'other-event-0001' }] })).json.acks?.[0]).toMatchObject({ status: 'duplicate', reason: 'corroborated' });
    expect((await signed(d, { events: [{ ...ev, eventId: 'other-event-0002', amountMinor: ev.amountMinor + 100 }] })).json.acks?.[0]).toMatchObject({ status: 'duplicate', reason: 'reference_already_recorded' });
    expect(n(`incoming_credits WHERE reference_norm = 'FT26REC0001A'`)).toBe(1);
  });

  it('2, 3, 4, 6, 7: wrong key, unknown device, revoked device, modified body and replayed nonce are refused with 401', async () => {
    const ev = creditEvent({ reference: 'FT26REC0002B' });
    const stranger = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    expect((await signed(d, { events: [ev] }, { key: stranger })).json).toMatchObject({ error: 'unauthorized', reason: 'bad_signature' });
    expect((await signed(d, { events: [ev] }, { id: 'd_aaaaaaaaaaaa' })).json).toMatchObject({ reason: 'unknown_or_revoked' });
    expect((await signed(d, { events: [ev] }, { sendBody: JSON.stringify({ events: [{ ...ev, amountMinor: 1 }] }) })).json).toMatchObject({ reason: 'bad_signature' });
    const nonce = randomBytes(16).toString('hex');
    expect((await signed(d, { events: [ev] }, { nonce })).status).toBe(200);
    expect((await signed(d, { events: [ev] }, { nonce })).json).toMatchObject({ reason: 'replay' });
    await command(env, ADMIN, `/revoke_device ${d.id}`);
    expect((await signed(d, { events: [creditEvent({ reference: 'FT26REC0002C' })] })).json).toMatchObject({ reason: 'unknown_or_revoked' });
    expect(n('incoming_credits')).toBe(1); // only the one accepted before the replay
  });

  it('8, 9: invalid amounts and an unsupported provider are refused by the contract; nothing is recorded', async () => {
    for (const bad of [{ amountMinor: 0 }, { amountMinor: -300000 }, { amountMinor: 3000.5 }, { amountMinor: 100_000_001 }, { provider: 'otherbank' }, { currency: 'USD' }]) {
      const r = await signed(d, { events: [creditEvent({ reference: 'FT26REC0003D', ...bad })] });
      if ('currency' in bad) expect(r.json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'unsupported_currency' });
      else expect(r).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } }); // 024: refused by id, not the whole batch
    }
    expect(n('incoming_credits')).toBe(0);
  });

  it('10: a credit to an account that is not the merchant\'s is recorded as evidence but never matched without review', async () => {
    await signed(d, { events: [creditEvent({ reference: 'FT26REC0004E', accountRef: '4321', amountMinor: 300000 })] });
    expect(q(`SELECT account_ref, status FROM incoming_credits`)).toEqual({ account_ref: '4321', status: 'available' });
  });

  it('11: a credit without a reference needs the receipt-link hash, is stored under a placeholder and is never claimable', async () => {
    expect(await signed(d, { events: [creditEvent({ reference: null })] })).toMatchObject({ status: 200, json: { acks: [{ status: 'rejected', reason: 'invalid_event' }] } }); // no reference and no receiptKey
    const ev = creditEvent({ reference: null, receiptKey: receiptKey('v2-synthetic-token') });
    expect((await signed(d, { events: [ev] })).json.acks?.[0]?.status).toBe('accepted');
    expect(q<{ reference_norm: string }>(`SELECT reference_norm FROM incoming_credits`).reference_norm).toMatch(/^RCPTX/);
  });

  it('12: synthetic events are refused outside local/test environments', async () => {
    ({ env, db } = makeEnv({ ENVIRONMENT: 'production', RECEIPT_PROCESSOR_TOKEN: TOKEN }));
    const prod = await pairDevice(env);
    expect((await signed(prod, { events: [creditEvent({ reference: 'FT26REC0005F' })] })).json.acks?.[0]).toMatchObject({ status: 'rejected', reason: 'synthetic_not_allowed' });
    expect(n('incoming_credits')).toBe(0);
  });
});

// ---- Conversation helpers ----
let fileSeq = 0;
function sendFile(u: string) {
  const unique = `u7a${++fileSeq}`;
  mockTelegram.files.set(`file-${unique}`, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  return webhook(env, { message: { document: { file_id: `file-${unique}`, file_unique_id: unique, file_size: 4, mime_type: 'image/png', file_name: 'r' }, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
}
async function readerSays(fields: Record<string, unknown>) {
  const lease = (await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH)).json as { id: string; lease: string };
  expect((await call(env, 'POST', `/receipts/jobs/${lease.id}/result`, { ok: true, fields }, undefined, { ...AUTH, 'x-receipt-lease': lease.lease })).status).toBe(200);
  await processOutbox(env);
}
async function atReceiptStep(u: string) {
  await startIn(env, u, 'en');
  await tap(env, u, BUTTONS.register.en);
  await tap(env, u, I2);
  await tap(env, u, BUTTONS.complete.en);
  await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH); // processor liveness
  await tap(env, u, BUTTONS.receipt.en);
  await tap(env, u, 'CBE');
}
const claimRow = () => q<Record<string, unknown>>(`SELECT amount_minor, entry_method, receipt_amount_minor, declared_amount_minor, receipt_reference, receipt_receiver_suffix, receipt_status, edited_fields, status FROM payment_claims`);
function credit(reference: string, p: { amount?: number; account?: string } = {}) {
  const at = new Date(clock.now()).toISOString();
  db.raw.prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, account_ref, payer_hint, template_id, synthetic, occurred_at, received_at) VALUES (?, 'device', 'cbe', ?, ?, 'ETB', ?, '4821', 'synthetic-cbe-v1', 1, ?, ?)`)
    .run(`k-${reference}`, reference, p.amount ?? 300000, p.account ?? '1234', at, at);
}

describe('WO-144 / final flow: a partial receipt read never asks for an amount; only a missing or unsure reference is asked for', () => {
  const U = '7812000001';

  it('amount and status read, no reference: EN-20 asks for the reference only; the read values stay as evidence', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ amountMinor: 300000, status: 'completed', payerSuffix: '4821' });
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable'));
    expect(labels(U)).toEqual(['Send Another Receipt', 'Cancel']);
    await say(U, 'FT26PART001A');
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    expect(claimRow()).toEqual({ amount_minor: 300000, entry_method: 'receipt_partial', receipt_amount_minor: 300000, declared_amount_minor: null, receipt_reference: null, receipt_receiver_suffix: null, receipt_status: 'completed', edited_fields: null, status: 'pending' });
  });

  it('reference read, no amount: claimed at once for the fee; no amount is asked for or filled in as evidence', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ provider: 'cbe', reference: 'FT26PART002B' });
    expect(q('SELECT count(*) n FROM bot_flows')).toEqual({ n: 0 });
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    expect(claimRow()).toMatchObject({ amount_minor: 300000, entry_method: 'receipt', receipt_amount_minor: null, declared_amount_minor: null, receipt_reference: 'FT26PART002B' });
  });

  it('conflicting readings ask for the reference only; the typed reference is the claim, the read values stay attached', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ provider: 'cbe', reference: 'FT26CONF001A', qrReference: 'FT26CONF002B', amountMinor: 290000, receiverSuffix: '9999', conflict: true });
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable'));
    expect(n('payment_claims')).toBe(0); // neither reading is picked
    await say(U, 'FT26CONF001A');
    expect(claimRow()).toMatchObject({ entry_method: 'receipt_partial', receipt_amount_minor: 290000, declared_amount_minor: null, receipt_receiver_suffix: '9999' });
    expect(q('SELECT receipt_flags FROM payment_claims')).toEqual({ receipt_flags: 'conflict' });
  });

  it('status only (nothing to use): EN-20', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ status: 'completed' });
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable'));
  });
});

describe('WO-143: the claim keeps what the receipt said; the reviewer is warned (AUD-01)', () => {
  const U = '7812000002';

  it('underpaid, failed receipt to an unknown account: claimed (EN-24), never approvable on the receipt; the reviewer sees every warning', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ provider: 'telebirr', reference: 'FT26EVID001A', amountMinor: 290000, payerSuffix: '4821', receiverSuffix: '9999', status: 'failed' });
    expect(lastReply(U)).toBe(t('en', 'claim_received')); // the customer is not asked to edit or explain the receipt
    expect(lastReply(U)).not.toMatch(/2,900/);
    expect(claimRow()).toMatchObject({ amount_minor: 300000, entry_method: 'receipt', receipt_amount_minor: 290000, declared_amount_minor: null, receipt_receiver_suffix: '9999', receipt_status: 'failed', edited_fields: null });
    expect(q('SELECT provider, receipt_provider, payer_hint, receipt_payer_suffix FROM payment_claims')).toEqual({ provider: 'cbe', receipt_provider: 'telebirr', payer_hint: null, receipt_payer_suffix: '4821' });
    const id = q<{ id: string }>('SELECT id FROM payment_claims').id;
    await command(env, ADMIN, `/claim ${id}`);
    const seen = lastReply(ADMIN);
    expect(seen).toContain('receipt read: amount 2,900 ETB');
    expect(seen).toContain('printed provider telebirr, payer …4821 (not ownership proof)');
    expect(seen).toMatch(/RECEIPT AMOUNT DIFFERS[\s\S]*status is FAILED[\s\S]*…9999 is not a configured receiving account/);
    expect(seen).not.toMatch(/customer changed/);
  });

  it('manual entry without a receipt: entry "manual", no amounts invented', async () => {
    await atReceiptStep(U);
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26EVID002B');
    expect(claimRow()).toMatchObject({ entry_method: 'manual', receipt_amount_minor: null, declared_amount_minor: null, receipt_status: null, edited_fields: null });
    await command(env, ADMIN, `/claim ${q<{ id: string }>('SELECT id FROM payment_claims').id}`);
    expect(lastReply(ADMIN)).toContain('Entry: manual; customer amount not stated; no receipt read');
  });
});

describe('AUD-02: statement approval records the amount the reviewer saw, never the fee by default', () => {
  const U = '7812000003';
  async function manualClaim() {
    await atReceiptStep(U);
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26STMT001A');
    return q<{ id: string }>('SELECT id FROM payment_claims').id;
  }

  it('no amount: usage; a different amount: refused, nothing changes; the right amount: credit records it', async () => {
    const id = await manualClaim();
    expect(await approveFromStatement(env, `admin:${ADMIN}`, id, 'statement', 'line checked')).toMatch(/^Usage/);
    expect(await approveFromStatement(env, `admin:${ADMIN}`, id, '2900', 'statement entry 14 Dec checked')).toMatch(/^Not approved: the statement amount \(2900 ETB\) differs from the order price \(3000 ETB\)/);
    expect(n('incoming_credits') + n('allocations')).toBe(0);
    expect(await approveFromStatement(env, `admin:${ADMIN}`, id, '3,000.00', 'statement entry 14 Dec checked')).toMatch(/^Approved/);
    expect(q('SELECT source, amount_minor FROM incoming_credits')).toEqual({ source: 'manual_statement', amount_minor: 300000 });
    expect(q<{ reason: string }>('SELECT reason FROM allocations').reason).toBe('statement 3000 ETB: statement entry 14 Dec checked');
  });
});

describe('WO-142: claim, receipt evidence and receiving-side evidence stay separate', () => {
  const U = '7812000004';
  async function manualClaim(ref: string) {
    await atReceiptStep(U);
    await tap(env, U, 'Enter Reference Manually');
    await say(U, ref);
    return q<{ id: string; status: string; review_reason: string | null }>('SELECT id, status, review_reason FROM payment_claims');
  }

  it('D, E: a manual claim without merchant evidence stays pending; nothing is granted and no credit is made from it', async () => {
    const c = await manualClaim('FT26SMS0001A');
    expect(c).toMatchObject({ status: 'pending', review_reason: null });
    expect(n('incoming_credits') + n('allocations') + n('entitlements')).toBe(0);
  });

  it('C: an unreadable receipt creates no receiving-side evidence', async () => {
    await atReceiptStep(U);
    await sendFile(U);
    await readerSays({ status: 'completed' });
    expect(n('incoming_credits')).toBe(0);
  });

  it('F: evidence arriving later puts the claim in front of a reviewer; it is not granted automatically', async () => {
    const c = await manualClaim('FT26SMS0002B');
    const d = await pairDevice(env);
    await signed(d, { events: [creditEvent({ reference: 'FT26SMS0002B', amountMinor: 300000, payerHint: '4821' })] });
    // payer_hint is empty (a receipt is not ownership), so a reviewer must also bind the payer.
    expect(q('SELECT status, review_reason FROM payment_claims WHERE id = ?', c.id)).toEqual({ status: 'review', review_reason: 'payer_not_bound,auto_match_disabled' });
    expect(n('entitlements')).toBe(0);
  });

  it('G: a matching reference with the wrong amount is never approved, even by a reviewer', async () => {
    const c = await manualClaim('FT26SMS0003C');
    credit('FT26SMS0003C', { amount: 290000 });
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c.id, 'statement checked by owner')).toMatch(/^Refused/);
    expect(n('entitlements')).toBe(0);
  });

  it('H: an allocated credit cannot fund a second enrollment', async () => {
    const c = await manualClaim('FT26SMS0004D');
    credit('FT26SMS0004D');
    expect(await approveWithCredit(env, `admin:${ADMIN}`, c.id, 'statement and payer checked')).toMatch(/^Approved/);
    const V = '7812000005';
    await atReceiptStep(V);
    await tap(env, V, 'Enter Reference Manually');
    await say(V, 'FT26SMS0004D');
    const second = q<{ id: string; status: string }>(`SELECT c.id, c.status FROM payment_claims c JOIN enrollments e ON e.id = c.enrollment_id JOIN participants p ON p.id = e.participant_id WHERE p.telegram_user_id = ?`, V);
    expect(second.status).toBe('review');
    expect(await approveWithCredit(env, `admin:${ADMIN}`, second.id, 'statement and payer checked')).toMatch(/^Refused/);
    expect(n('allocations')).toBe(1);
    expect(n('entitlements')).toBe(1);
  });
});

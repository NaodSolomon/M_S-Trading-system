// MC-INTEGRATION-005B (WO-064..077, WO-079): bilingual conversation, persistent language, native Telegram receipts.
// Mock Telegram transport and generated SYNTHETIC receipt files; the processor side is driven through the real
// /receipts/* routes with the real reader (services/receipt-processor/reader.mjs). No live calls of any kind.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../apps/worker/src/index.ts';
import { BUTTONS, MESSAGES, t } from '../../apps/worker/src/telegram/messages.ts';
import { runScheduled } from '../../apps/worker/src/jobs/scheduled.ts';
import { tryMatchClaim } from '../../apps/worker/src/payments/index.ts';
import { createReader } from '../../services/receipt-processor/reader.mjs';
// @ts-expect-error untyped .mjs
import { workerResult } from '../../services/receipt-processor/fields.mjs';
import { receiptImage, receiptPdf } from '../../services/receipt-processor/fixtures.mjs';
import { ADMIN, BOT_TOKEN, T0, call, clock, command, lastButtons, lastReply, makeEnv, mockTelegram, press, processOutbox, startIn, tap, webhook, WEBHOOK_SECRET } from '../helpers/env.ts';
import type { Env } from '../../apps/worker/src/core.ts';

const TOKEN = 'synthetic-receipt-processor-token-0123456789';
const AUTH = { authorization: `Bearer ${TOKEN}` };
const I2 = 'Creator Two (SYNTHETIC)';
let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
let reader: Awaited<ReturnType<typeof createReader>>;
beforeAll(async () => void (reader = await createReader()));
afterAll(() => reader.close());
beforeEach(() => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: I2, RECEIPT_PROCESSOR_TOKEN: TOKEN })));

const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const say = (from: string, text: string) => webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from), first_name: 'Synthetic' } } });
const labels = (u: string) => lastButtons(u).map(([l]) => l);
const lang = (u: string) => q<{ language: string | null }>('SELECT language FROM participants WHERE telegram_user_id = ?', u).language;
let fileSeq = 0;

/** Sends a receipt the way Telegram delivers it; the bytes sit in the mock file store until the processor asks. */
function sendFile(u: string, bytes: Uint8Array, as: 'photo' | 'pdf' | 'image' = 'photo', unique = `uniq${++fileSeq}`) {
  const fileId = `file-${unique}`;
  mockTelegram.files.set(fileId, new Uint8Array(bytes));
  const message =
    as === 'photo'
      ? { photo: [{ file_id: fileId, file_unique_id: unique, file_size: bytes.length, width: 900, height: 700 }] }
      : { document: { file_id: fileId, file_unique_id: unique, file_size: bytes.length, mime_type: as === 'pdf' ? 'application/pdf' : 'image/png', file_name: 'receipt' } };
  return webhook(env, { message: { ...message, chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
}

/** Lease tokens by job id, as the processor service keeps them (SEC-06a). */
const leases = new Map<string, string>();
const withLease = (id: string) => ({ ...AUTH, 'x-receipt-lease': leases.get(id) ?? '' });
const processor = {
  lease: async () => {
    const r = await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);
    const j = r.json as { id?: string; lease?: string } | undefined;
    if (j?.id && j.lease) leases.set(j.id, j.lease);
    return r;
  },
  file: (id: string) => app.request(`/receipts/jobs/${id}/file`, { headers: withLease(id) }, env),
  result: (id: string, body: unknown) => call(env, 'POST', `/receipts/jobs/${id}/result`, body, undefined, withLease(id)),
};
/** What the processor service does for one job: lease, download, read, post. Then the outbox delivers the notice. */
async function processNext() {
  const lease = await processor.lease();
  expect(lease.status).toBe(200);
  const job = lease.json as { id: string };
  const res = await processor.file(job.id);
  expect(res.status).toBe(200);
  const result = await reader.read(new Uint8Array(await res.arrayBuffer()));
  expect((await processor.result(job.id, workerResult(result))).status).toBe(200); // 007F: the poller posts workerResult()
  await processOutbox(env);
  return result;
}

/** Started, language picked, source answered, registered. */
async function registered(u: string, l: 'en' | 'am' = 'en', answer = I2) {
  await startIn(env, u, l);
  await tap(env, u, BUTTONS.register[l]);
  await tap(env, u, answer);
  await tap(env, u, BUTTONS.complete[l]);
}
async function atReceiptStep(u: string, provider: 'CBE' | 'telebirr' = 'CBE', l: 'en' | 'am' = 'en', answer = I2) {
  await registered(u, l, answer);
  await processor.lease(); // processor liveness (it polls every 2 s in real life)
  await tap(env, u, BUTTONS.receipt[l]);
  await tap(env, u, provider);
}

describe('language selection and persistence (WO-065/066)', () => {
  const U = '7800000001';

  it('first contact gets the bilingual welcome with two equal buttons; nothing else, no language pre-selected', async () => {
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('en', 'welcome_language'));
    expect(lastButtons(U)).toEqual([['አማርኛ', 'l:am:s'], ['English', 'l:en:s']]); // EN-01: no flag, equal prominence
    expect(lastReply(U)).not.toMatch(/ETB|3,[03]00|discount/i);
    expect(lang(U)).toBeNull();
    await command(env, U, '/start'); // repeated /start: same picker, no duplicate participant
    expect(n('participants WHERE telegram_user_id = ?', U)).toBe(1);
  });

  it('Amharic and English selection; the saved language survives a backend restart and is not asked again', async () => {
    await startIn(env, U, 'am');
    expect(lastReply(U)).toBe(t('am', 'direct_welcome'));
    expect(labels(U)).toEqual(['አሁን ይመዝገቡ', 'ስለ ማስተርክላሱ', 'ድጋፍ ያግኙ']);
    expect(lang(U)).toBe('am');
    env = { ...env }; // a new Worker isolate: only D1 state carries over
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('am', 'direct_welcome'));
    const V = '7800000002';
    await startIn(env, V, 'en');
    expect(lastReply(V)).toBe(t('en', 'direct_welcome'));
  });

  it('/language and the menu button change the language, confirm it, and return to the same step', async () => {
    await startIn(env, U, 'en');
    await command(env, U, '/language');
    expect(lastReply(U)).toBe(t('en', 'language_choose'));
    await tap(env, U, 'አማርኛ');
    expect(lastReply(U)).toBe(`${t('am', 'language_updated')}\n\n${t('am', 'direct_welcome')}`);
    await tap(env, U, 'አሁን ይመዝገቡ');
    await tap(env, U, I2);
    expect(lastReply(U)).toBe(t('am', 'discount_bertemios', { standard_fee: '3,300', discount: '300', fee: '3,000' }));
    await command(env, U, '/help');
    await tap(env, U, BUTTONS.language.am);
    await tap(env, U, 'English');
    expect(lastReply(U)).toBe(`${t('en', 'language_updated')}\n\n${t('en', 'direct_welcome')}`); // source kept, nothing announced by the language change
    expect(q('SELECT acquisition_source s FROM participants')).toEqual({ s: 'influencer2' });
    await tap(env, U, 'Register Now');
    expect(lastReply(U)).toBe(t('en', 'discount_bertemios', { standard_fee: '3,300', discount: '300', fee: '3,000' }));
  });

  it('invalid, expired, foreign and group language presses change nothing', async () => {
    await startIn(env, U, 'en');
    await press(env, U, 'l:fr:s');
    expect(lastReply(U)).toBe(t('en', 'inactive_button'));
    await press(env, U, 'l:am:m', undefined, Math.floor(clock.now() / 1000) - 8 * 86400); // 8-day-old message
    expect(lang(U)).toBe('en');
    // Someone else pressing a button on U's chat, or in a group, never touches U's record.
    await webhook(env, { callback_query: { id: 'x1', from: { id: 7800000099 }, data: 'l:am:m', message: { chat: { id: Number(U), type: 'private' }, date: Math.floor(clock.now() / 1000) } } });
    await webhook(env, { callback_query: { id: 'x2', from: { id: Number(U) }, data: 'l:am:m', message: { chat: { id: -100123, type: 'supergroup' }, date: Math.floor(clock.now() / 1000) } } });
    expect(lang(U)).toBe('en');
    expect(q('SELECT language FROM participants WHERE telegram_user_id = ?', '7800000099')).toBeUndefined();
    // Pressing the same language again (a replay) only re-confirms it.
    await press(env, U, 'l:en:m');
    expect(lastReply(U)).toMatch(/^✔️ Your language has been updated to English\./);
    expect(lang(U)).toBe('en');
  });
});

describe('affiliate link, pricing and attribution across language changes (WO-065/067)', () => {
  const U = '7800000010';
  const row = () => q('SELECT acquisition_source, attribution_method, attribution_affiliate_id FROM participants WHERE telegram_user_id = ?', U);

  it('a valid link is recorded before the language step, skips the question, shows only 3,000 ETB, and survives language changes', async () => {
    await command(env, U, '/start ref_CREATOR');
    expect(lastReply(U)).toBe(t('en', 'welcome_language')); // no fee on the welcome
    const before = row();
    expect(before).toMatchObject({ acquisition_source: 'influencer1', attribution_method: 'affiliate_link' });
    await tap(env, U, 'አማርኛ');
    expect(lastReply(U)).toBe(t('am', 'affiliate_welcome')); // no fee or discount in the welcome
    expect(lastReply(U)).not.toMatch(/ብር|\d,\d{3}/);
    await tap(env, U, 'አሁን ይመዝገቡ');
    expect(lastReply(U)).toBe(t('am', 'discount_kmoney', { standard_fee: '3,300', discount: '300', fee: '3,000' }));
    expect(lastReply(U)).not.toMatch(/3,150/);
    await command(env, U, '/start ref_CREATOR'); // repeated link: still once
    await command(env, U, '/language');
    await tap(env, U, 'English');
    expect(row()).toEqual(before);
    await tap(env, U, 'Register Now');
    await tap(env, U, 'Complete Registration');
    expect(q('SELECT price_minor FROM enrollments')).toEqual({ price_minor: 300000 });
    await command(env, U, '/language');
    await tap(env, U, 'አማርኛ');
    expect(q('SELECT price_minor FROM enrollments')).toEqual({ price_minor: 300000 });
    expect(row()).toEqual(before);
    expect(n(`audit_log WHERE action = 'attribution_recorded'`)).toBeLessThanOrEqual(1);
  });

  it('direct entry: the question follows Register Now with exactly two choices, no price or discount before the answer, then the matching message', async () => {
    for (const [u, l] of [['7800000011', 'en'], ['7800000012', 'am']] as const) {
      await startIn(env, u, l);
      expect(lastReply(u)).not.toMatch(/ETB|Birr|ብር|\d,\d{3}/); // no price in the welcome
      await tap(env, u, l === 'en' ? 'Register Now' : 'አሁን ይመዝገቡ');
      expect(labels(u)).toEqual([I2, 'M_S Trading']);
      expect(lastReply(u)).not.toMatch(/ETB|Birr|ብር|\d,\d{3}|discount|ቅናሽ|🎁/i); // and the question itself hints at no discount
    }
    await tap(env, '7800000011', I2);
    expect(lastReply('7800000011')).toBe(t('en', 'discount_bertemios', { standard_fee: '3,300', discount: '300', fee: '3,000' }));
    await tap(env, '7800000012', 'M_S Trading');
    expect(lastReply('7800000012')).toBe(t('am', 'discount_ms', { standard_fee: '3,300', discount: '150', fee: '3,150' }));
    expect(lastReply('7800000012')).not.toMatch(/3,000 ብር/);
  });

  it('an invalid link grants nothing: the neutral welcome, then the two-option question', async () => {
    await startIn(env, U, 'en', 'ref_NOPE');
    expect(lastReply(U)).toBe(t('en', 'invalid_link'));
    await tap(env, U, 'Register Now');
    expect(labels(U)).toEqual([I2, 'M_S Trading']);
    expect(row()).toMatchObject({ acquisition_source: null });
  });
});

describe('message catalogue coverage (WO-064/068)', () => {
  const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  it('every message exists in both languages with the same placeholders, and renders without leftovers', () => {
    for (const [key, m] of Object.entries(MESSAGES)) {
      expect(m.en.trim(), key).not.toBe('');
      expect(m.am.trim(), key).not.toBe('');
      expect(placeholders(m.am).sort(), key).toEqual(placeholders(m.en).sort());
      const vars = Object.fromEntries(placeholders(m.en).map((p) => [p, 'X']));
      for (const l of ['en', 'am'] as const) expect(t(l, key as keyof typeof MESSAGES, vars), key).not.toMatch(/[{}]/);
      // Amharic copy is Amharic (variable-only messages excepted).
      if (m.am.replace(/\{\w+\}|<\/?\w+>/g, '').trim().length > 3) expect(m.am, key).toMatch(/[ሀ-፿]/);
    }
  });
  it('buttons exist in both languages; Amharic labels carry no English explanations in parentheses', () => {
    for (const [key, b] of Object.entries(BUTTONS)) {
      expect(b.en, key).not.toBe('');
      expect(b.am, key).not.toBe('');
      expect(b.am, key).not.toMatch(/\(.*[A-Za-z].*\)/);
    }
  });
  it('a missing placeholder value is an error, never a visible {placeholder}', () => {
    expect(() => t('en', 'fee', {})).toThrow(/missing \{fee\}/);
  });
  it('HTML in variables is escaped; Unicode passes through', () => {
    expect(t('am', 'fee', { fee: '<b>3</b>' })).toContain('&lt;b&gt;3&lt;/b&gt;');
    expect(t('am', 'fee', { fee: '3,000' })).toContain('የምዝገባ ክፍያዎ');
  });
});

describe('native receipt conversation (WO-071..076, final EN-16..EN-24 flow)', () => {
  const U = '7800000020';
  const sentTo = (u: string) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u).length;
  const claimRow = () =>
    q(`SELECT provider, reference_norm AS reference, amount_minor, payer_hint, status, entry_method, receipt_reference, receipt_amount_minor, receipt_payer_suffix,
              receipt_provider, receipt_flags, declared_amount_minor, edited_fields FROM payment_claims`);

  it('screenshot: received -> reference read -> claim for the fee at once (EN-24); nothing read is shown back; never "verified"', async () => {
    await atReceiptStep(U, 'CBE');
    expect(lastReply(U)).toBe(t('en', 'send_receipt'));
    expect(labels(U)).toEqual(['Enter Reference Manually', 'Cancel']);
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    expect(lastReply(U)).toBe(t('en', 'receipt_received'));
    expect(labels(U)).toEqual(['Cancel']);
    expect(q('SELECT status, kind FROM receipt_jobs')).toEqual({ status: 'queued', kind: 'photo' });
    const before = sentTo(U);
    await processNext();
    expect(sentTo(U)).toBe(before + 1); // one message: no details screen, no confirmation, no intermediate notice
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    expect(labels(U)).toEqual(['Check Status', 'Contact Support']);
    expect(lastReply(U)).not.toMatch(/FT26SYN0001A|1234|Confirm|Edit/);
    // The claim is for the receiving account and the fee; what the receipt printed is kept beside it. The payer digits
    // on the receipt are evidence only: possession of a receipt is not ownership, so payer_hint stays empty.
    expect(claimRow()).toEqual({
      provider: 'cbe', reference: 'FT26SYN0001A', amount_minor: 300000, payer_hint: null, status: 'pending', entry_method: 'receipt',
      receipt_reference: 'FT26SYN0001A', receipt_amount_minor: 300000, receipt_payer_suffix: '1234', receipt_provider: 'cbe', receipt_flags: null,
      declared_amount_minor: null, edited_fields: null,
    });
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(0); // recognition alone never pays an enrollment
    await command(env, U, '/status');
    expect(lastReply(U)).toBe(t('en', 'status_awaiting_credit'));
    expect(lastReply(U)).not.toMatch(/verified/i);
  }, 30_000);

  it('PDF to the telebirr account: claimed for that account and the own fee; a different printed amount is evidence, never asked about', async () => {
    await atReceiptStep(U, 'telebirr', 'en', 'M_S Trading');
    await sendFile(U, await receiptPdf({ provider: 'cbe' }), 'pdf');
    const r = await processNext();
    expect(r).toMatchObject({ ok: true, fields: { provider: 'cbe', amountMinor: 300000 } });
    const ref = (r as { fields: { reference: string } }).fields.reference;
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    expect(claimRow()).toMatchObject({ provider: 'telebirr', reference: ref, amount_minor: 315000, receipt_provider: 'cbe', receipt_amount_minor: 300000, payer_hint: null });
    // Independent merchant evidence later shows 3,000 ETB received: the claim goes to review and the customer sees EN-28.
    const claimId = q<{ id: string }>('SELECT id FROM payment_claims').id;
    db.raw
      .prepare(`INSERT INTO incoming_credits (id, source, provider, reference_norm, amount_minor, currency, synthetic, occurred_at, received_at) VALUES ('k_amt', 'manual_statement', 'telebirr', ?, 300000, 'ETB', 1, ?, ?)`)
      .run(ref, new Date(clock.now()).toISOString(), new Date(clock.now()).toISOString());
    expect(await tryMatchClaim(env, claimId)).toBe('review');
    await command(env, U, '/status');
    expect(lastReply(U)).toBe(t('en', 'amount_discrepancy'));
    expect(labels(U)).toEqual(['Contact Support', 'Check Status']);
    expect(n(`enrollments WHERE status = 'paid'`)).toBe(0);
  }, 60_000);

  it('an uncertain reference is never used: reference only (EN-20); the typed one is the claim, the read one stays as flagged evidence', async () => {
    await atReceiptStep(U, 'telebirr', 'am', 'M_S Trading');
    await sendFile(U, await receiptImage({ provider: 'telebirr', format: 'png' }), 'image');
    const job = (await processor.lease()).json as { id: string };
    const fields = { provider: 'telebirr', reference: 'TBSYNO00042', amountMinor: 315000, status: 'completed', uncertain: true };
    expect((await processor.result(job.id, { ok: true, fields })).status).toBe(200);
    await processOutbox(env);
    expect(lastReply(U)).toBe(t('am', 'reference_unreadable'));
    expect(labels(U)).toEqual([BUTTONS.another.am, BUTTONS.cancel.am]);
    expect(lastReply(U)).not.toContain('TBSYNO00042');
    expect(n('payment_claims')).toBe(0);
    await say(U, 'TBSYN00042');
    expect(lastReply(U)).toBe(t('am', 'claim_received'));
    expect(claimRow()).toMatchObject({
      reference: 'TBSYN00042', receipt_reference: 'TBSYNO00042', receipt_flags: 'uncertain', entry_method: 'receipt_partial',
      amount_minor: 315000, receipt_amount_minor: 315000, declared_amount_minor: null, edited_fields: null,
    });
  }, 30_000);

  it('typed reference: any bank or wallet format; invalid input gets EN-23 (Try Again, Contact Support, Cancel); no amount or payer question', async () => {
    await atReceiptStep(U, 'CBE');
    await say(U, 'abc'); // typed at the receipt step: it is the reference (EN-17)
    expect(lastReply(U)).toBe(t('en', 'invalid_reference'));
    expect(labels(U)).toEqual(['Try Again', 'Contact Support', 'Cancel']);
    await tap(env, U, 'Try Again');
    expect(lastReply(U)).toBe(t('en', 'enter_reference'));
    expect(labels(U)).toEqual(['Cancel']);
    await say(U, 'tx 9k2m 4p7q'); // not an FT reference: other senders have other formats
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    expect(claimRow()).toMatchObject({ reference: 'TX9K2M4P7Q', amount_minor: 300000, entry_method: 'manual', receipt_reference: null, payer_hint: null, declared_amount_minor: null });
    const texts = mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === U).map((c) => String(c.params.text));
    expect(texts.join('\n')).not.toMatch(/last four digits|amount shown|Is this correct|Edit Details|Confirm/i);
  }, 30_000);

  it('OCR/QR disagreement asks for the reference only; Send Another Receipt and manual entry both work; the read value stays attached', async () => {
    await atReceiptStep(U, 'CBE');
    await sendFile(U, await receiptImage({ provider: 'cbe', qr: 'FT26OTHER999' }));
    const r = await processNext();
    expect(r).toMatchObject({ ok: true, fields: { conflict: true } });
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable'));
    expect(labels(U)).toEqual(['Send Another Receipt', 'Cancel']);
    await tap(env, U, 'Send Another Receipt');
    expect(lastReply(U)).toBe(t('en', 'send_receipt'));
    await tap(env, U, 'Enter Reference Manually');
    expect(lastReply(U)).toBe(t('en', 'enter_reference'));
    await say(U, 'FT26MANUAL01');
    expect(q('SELECT reference_norm AS reference, amount_minor, entry_method FROM payment_claims')).toEqual({ reference: 'FT26MANUAL01', amount_minor: 300000, entry_method: 'manual' });

    // Typed straight after the EN-20 reply, the read values stay with the claim (flagged).
    const V = '7800000021';
    await atReceiptStep(V, 'CBE');
    await sendFile(V, await receiptImage({ provider: 'cbe', qr: 'FT26OTHER998' }));
    await processNext();
    await say(V, 'FT26MANUAL02');
    expect(q(`SELECT reference_norm, receipt_flags, entry_method, receipt_amount_minor FROM payment_claims WHERE reference_norm = 'FT26MANUAL02'`)).toEqual({
      reference_norm: 'FT26MANUAL02', receipt_flags: 'conflict', entry_method: 'receipt_partial', receipt_amount_minor: 300000,
    });
  }, 30_000);

  it('unsupported, oversized and malformed files: clear message, no download of unsupported ones', async () => {
    await atReceiptStep(U, 'CBE');
    await webhook(env, { message: { document: { file_id: 'z1', file_unique_id: 'z1', mime_type: 'application/zip', file_size: 10 }, chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toBe(t('en', 'file_unsupported'));
    await webhook(env, { message: { document: { file_id: 'z2', file_unique_id: 'z2', mime_type: 'application/pdf', file_size: 11 * 1024 * 1024 }, chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    expect(lastReply(U)).toBe(t('en', 'file_unsupported'));
    expect(n('receipt_jobs')).toBe(0);
    expect(mockTelegram.calls.some((c) => c.method === 'getFile')).toBe(false);
    // Declared as a PDF but the bytes are not: the reader refuses it, the customer gets the same guidance.
    await sendFile(U, new TextEncoder().encode('not really a pdf'), 'pdf');
    await processNext();
    expect(lastReply(U)).toBe(t('en', 'file_unsupported'));
    await sendFile(U, await receiptPdf({ mode: 'encrypted' }), 'pdf');
    await processNext();
    expect(lastReply(U)).toBe(t('en', 'file_unsupported'));
  }, 30_000);

  it('processor down: nothing queued, customer offered manual entry; processor timeout: job fails and the customer is told', async () => {
    await registered(U);
    await tap(env, U, 'Submit Receipt');
    await tap(env, U, 'CBE');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    expect(lastReply(U)).toBe(t('en', 'processing_unavailable'));
    expect(n('receipt_jobs')).toBe(0);
    await processor.lease(); // processor comes up
    await tap(env, U, 'Try Again');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    expect(lastReply(U)).toBe(t('en', 'receipt_received'));
    // ...and then nobody picks the job up for 4 minutes.
    clock.now = () => T0 + 4 * 60_000;
    await runScheduled(env, '*/5 * * * *');
    await processOutbox(env);
    expect(q('SELECT status, error FROM receipt_jobs')).toEqual({ status: 'failed', error: 'timeout' });
    expect(lastReply(U)).toBe(t('en', 'processing_unavailable'));
  }, 30_000);

  it('duplicates: the same file while reading is refused, after reading it reuses the result; daily limit applies', async () => {
    await atReceiptStep(U, 'CBE');
    const png = await receiptImage({ provider: 'cbe', qr: 'FT26OTHER997' }); // conflicting read: EN-20, so the flow stays open
    await sendFile(U, png, 'photo', 'same');
    await sendFile(U, png, 'photo', 'same');
    expect(lastReply(U)).toBe(t('en', 'still_reading'));
    expect(n('receipt_jobs')).toBe(1);
    await processNext();
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable'));
    await tap(env, U, 'Send Another Receipt');
    await sendFile(U, png, 'photo', 'same');
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable')); // the earlier result, not a second read
    expect(n('receipt_jobs')).toBe(1);
    // SEC-06c: the limit counts the append-only audit log, so jobs that were removed still count.
    for (let i = 0; i < 9; i++) db.raw.prepare(`INSERT INTO audit_log (at, actor, action, subject) SELECT at, actor, action, 'rj_x' || ? FROM audit_log WHERE action = 'receipt_queued' LIMIT 1`).run(i);
    db.raw.prepare(`DELETE FROM receipt_jobs`).run();
    await tap(env, U, 'Send Another Receipt');
    await sendFile(U, png, 'photo', 'eleventh');
    expect(lastReply(U)).toBe(t('en', 'too_many_receipts'));
    expect(labels(U)).toEqual(['Enter Reference Manually']);
  }, 30_000);

  it('wrong state: files outside the flow are not queued; cancelling during processing drops the result silently', async () => {
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    expect(lastReply(U)).toMatch(/did not understand/); // not even started
    await registered(U);
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    expect(lastReply(U)).toBe(t('en', 'receipt_not_expected'));
    await processor.lease();
    await tap(env, U, 'Submit Receipt');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    expect(lastReply(U)).toBe(t('en', 'choose_provider')); // provider first
    await tap(env, U, 'CBE');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    const lease = await processor.lease();
    await tap(env, U, 'Cancel');
    expect(q('SELECT status FROM receipt_jobs')).toEqual({ status: 'cancelled' });
    const sent = mockTelegram.calls.length;
    expect((await processor.result((lease.json as { id: string }).id, { ok: true, fields: { reference: 'FT26SYN0001A', amountMinor: 300000 } })).status).toBe(409);
    await processOutbox(env);
    expect(mockTelegram.calls.length).toBe(sent);
  }, 30_000);

  it('SEC-06: a stale lease holder cannot read or post; an expired lease nobody renews fails and the customer is told', async () => {
    await atReceiptStep(U, 'CBE');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    const first = await processor.lease();
    const id = (first.json as { id: string }).id;
    const stale = leases.get(id)!;
    clock.now = () => T0 + 2 * 60_000 + 1_000; // first lease expired; a second processor run takes the job
    expect((await processor.lease()).status).toBe(200);
    expect(leases.get(id)).not.toBe(stale);
    const staleHeaders = { ...AUTH, 'x-receipt-lease': stale };
    expect((await app.request(`/receipts/jobs/${id}/file`, { headers: staleHeaders }, env)).status).toBe(409);
    expect((await call(env, 'POST', `/receipts/jobs/${id}/result`, { ok: true, fields: { reference: 'FT26SYN0001A' } }, undefined, staleHeaders)).status).toBe(409);
    expect((await call(env, 'POST', `/receipts/jobs/${id}/result`, { ok: true, fields: { reference: 'FT26SYN0001A' } }, undefined, AUTH)).status).toBe(409);
    expect((await processor.result(id, { ok: true, fields: { reference: 'FT26SYN0001A', amountMinor: 300000, uncertain: true } })).status).toBe(200);
    expect(q('SELECT status, lease_token FROM receipt_jobs')).toEqual({ status: 'done', lease_token: null });
    await processOutbox(env);
    expect(lastReply(U)).toBe(t('en', 'reference_unreadable'));

    // Next file: leased once, then the processor dies. Before, the job stayed "processing" until someone re-leased it.
    await tap(env, U, 'Send Another Receipt');
    await sendFile(U, await receiptImage({ provider: 'cbe' }), 'photo', 'second');
    await processor.lease();
    clock.now = () => T0 + 2 * 60_000 + 1_000 + 4 * 60_000 + 2_000; // lease expired more than one lease period ago
    await runScheduled(env, '*/5 * * * *');
    await processOutbox(env);
    expect(q(`SELECT status, lease_token FROM receipt_jobs WHERE file_unique_id = 'second'`)).toEqual({ status: 'failed', lease_token: null });
    expect(lastReply(U)).toBe(t('en', 'processing_unavailable')); // the customer is released from "still reading"
  }, 30_000);

  it('a language change mid-flow keeps the step, the pending job and the claim; the notice comes in the new language', async () => {
    await atReceiptStep(U, 'CBE');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    const job = q<{ id: string }>('SELECT id FROM receipt_jobs');
    await command(env, U, '/language');
    await tap(env, U, 'አማርኛ');
    expect(lastReply(U)).toBe(`${t('am', 'language_updated')}\n\n${t('am', 'still_reading')}`);
    expect(q('SELECT id, status FROM receipt_jobs')).toEqual({ id: job.id, status: 'queued' });
    await processNext();
    expect(lastReply(U)).toBe(t('am', 'claim_received'));
    expect(labels(U)).toEqual([BUTTONS.status.am, BUTTONS.support.am]);
    const claim = q('SELECT id, reference_norm, amount_minor, status FROM payment_claims');
    await command(env, U, '/language');
    await tap(env, U, 'English');
    expect(q('SELECT id, reference_norm, amount_minor, status FROM payment_claims')).toEqual(claim);
    expect(q('SELECT price_minor FROM enrollments')).toEqual({ price_minor: 300000 });
    // Rejection notice is rendered at delivery, in the language saved at that moment.
    await command(env, ADMIN, `/reject ${claim.id} synthetic test`);
    await command(env, U, '/language');
    await tap(env, U, 'አማርኛ');
    await processOutbox(env);
    expect(lastReply(U)).toBe(t('am', 'claim_rejected'));
  }, 30_000);

});

describe('processor routes, privacy and website retirement (WO-070/072/077)', () => {
  it('receipt routes: off without a token, 401 with a wrong one, strict result schema, file only while leased', async () => {
    const off = makeEnv({ RECEIPT_PROCESSOR_TOKEN: undefined }).env;
    expect((await call(off, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH)).status).toBe(404);
    expect((await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await call(env, 'POST', '/receipts/jobs/lease')).status).toBe(401);
    expect((await processor.lease()).status).toBe(204);
    expect((await processor.file('rj_nope')).status).toBe(409);
    await atReceiptStep('7800000030', 'CBE');
    await sendFile('7800000030', await receiptImage({ provider: 'cbe' }));
    const id = ((await processor.lease()).json as { id: string }).id;
    expect((await processor.result(id, { ok: true, fields: { reference: 'FT26SYN0001A', payerName: '<b>Someone</b>' } })).status).toBe(400); // 007 privacy rule superseded for the name only (MC-FINAL-SMS-006): a well-formed name is evidence, markup or digits are not
    expect((await processor.result(id, { ok: true, fields: { reference: 'FT26SYN0001A', payerName: 'A'.repeat(200) } })).status).toBe(400);
    expect((await processor.result(id, { ok: true, fields: { reference: 'FT26SYN0001A', amountMinor: 300000.5 } })).status).toBe(400);
    expect((await processor.result(id, { ok: false, error: 'something-else' })).status).toBe(400);
  }, 30_000);

  it('only permitted fields are stored; no file bytes are kept; old jobs are deleted after 7 days', async () => {
    const U = '7800000031';
    await atReceiptStep(U, 'CBE');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    await processNext();
    const stored = JSON.parse(q<{ result: string }>('SELECT result FROM receipt_jobs').result);
    expect(Object.keys(stored).every((k) => ['provider', 'reference', 'amountMinor', 'payerSuffix', 'payerName', 'receiverSuffix', 'status', 'occurredAt', 'qrReference', 'conflict', 'uncertain', 'feeMinor', 'totalMinor', 'direction', 'reasons'].includes(k))).toBe(true);
    const cols = db.raw.prepare(`SELECT name, type FROM pragma_table_info('receipt_jobs')`).all() as { name: string; type: string }[];
    expect(cols.some((c) => /BLOB/i.test(c.type))).toBe(false);
    clock.now = () => T0 + 8 * 86400_000;
    await runScheduled(env, '*/5 * * * *');
    expect(n('receipt_jobs')).toBe(0);
  }, 30_000);

  it('the bot token and Telegram file URLs never reach a customer message or an API response body', async () => {
    const U = '7800000032';
    await atReceiptStep(U, 'CBE');
    await sendFile(U, await receiptImage({ provider: 'cbe' }));
    await processNext();
    const everything = JSON.stringify(mockTelegram.calls.filter((c) => c.method === 'sendMessage'));
    expect(everything).not.toContain(BOT_TOKEN);
    expect(everything).not.toMatch(/api\.telegram\.org\/file/);
    const lease = await processor.lease();
    expect(JSON.stringify(lease.json ?? '')).not.toMatch(/file-|telegram/);
  }, 30_000);

  it('mock file/call routes exist only in local mock mode on loopback with the webhook secret', async () => {
    const put = (e: Env, secret?: string) => app.request('/telegram/mock/files/abc', { method: 'PUT', body: new Uint8Array([1, 2, 3]), headers: secret ? { 'x-telegram-bot-api-secret-token': secret } : {} }, e);
    expect((await put(env, WEBHOOK_SECRET)).status).toBe(404); // ENVIRONMENT=test
    const local = makeEnv({ ENVIRONMENT: 'local' }).env;
    expect((await put(local)).status).toBe(404);
    expect((await put(local, WEBHOOK_SECRET)).status).toBe(200);
    expect((await put(makeEnv({ ENVIRONMENT: 'local', TELEGRAM_MODE: 'live' }).env, WEBHOOK_SECRET)).status).toBe(404);
  });

  it('the customer website is removed in every environment; the dashboard and brand assets stay (WO-098)', async () => {
    for (const e of [env, makeEnv({ ENVIRONMENT: 'local' }).env, makeEnv({ ENVIRONMENT: 'production' }).env]) {
      expect((await app.request('/', {}, e)).headers.get('location')).toBe('/dashboard');
      for (const [m, p] of [['GET', '/api/config'], ['POST', '/api/enroll'], ['POST', '/api/claims'], ['POST', '/api/demo/login'], ['GET', '/receipt.js'], ['GET', '/dist/receipt-extract.mjs']] as const) expect((await app.request(p, { method: m }, e)).status).toBe(404);
    }
    expect((await app.request('/dashboard', {}, env)).status).not.toBe(404);
    expect((await app.request('/brand/logo.png', {}, env)).status).toBe(200);
    // A customer can finish registration and a claim without any website route.
    const U = '7800000033';
    await registered(U);
    await tap(env, U, 'Submit Receipt');
    await tap(env, U, 'CBE');
    await tap(env, U, 'Enter Reference Manually');
    await say(U, 'FT26NOWEB001');
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    expect(n('payment_claims')).toBe(1);
    expect(JSON.stringify(mockTelegram.calls)).not.toMatch(/\/enroll|127\.0\.0\.1:87/);
  });
});

// 007E WO-007E-09: the Mistral-first processor against the Worker. (1) Every route's serialized result passes the
// Worker's strict receiptResult schema; (2) that schema and the fallback reasons are byte-identical to the
// independently deployable Phase A Worker (9471aa1); (3) a "perfect" recognition result, posted through the real routes,
// creates no payment evidence, approval, allocation, commission, entitlement or invitation. Mocked/synthetic only.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { receiptResult } from '../../apps/worker/src/receipts/index.ts';
import { FALLBACK_REASONS } from '../../packages/domain/src/receipt.ts';
import { BUTTONS } from '../../apps/worker/src/telegram/messages.ts';
import { call, clock, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { workerResult } from '../../services/receipt-processor/fields.mjs';
// @ts-expect-error untyped .mjs
import { annotationToFields } from '../../services/receipt-processor/extraction.mjs';
import type { Env } from '../../apps/worker/src/core.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const PDF = new TextEncoder().encode('%PDF-1.7\n% fictional\n');
/** Git blob of packages/domain/src/receipt.ts whose compiled effect on the Worker bundle was checked in 007F. */
const CHECKED_DOMAIN_BLOB = 'ea7c3e445444bbbdf254e8417690165630777411';
const full = { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 315000, status: 'completed', occurredAt: 'Dec 5, 2026, 9:41 AM', payerSuffix: '4821', receiverSuffix: '1234', feeMinor: 100, totalMinor: 315100 };

describe('serialized result contract', () => {
  it('every route produces a result the Phase A Worker schema accepts', async () => {
    const cases: [unknown, unknown, unknown, Uint8Array][] = [
      [{ ok: true, fields: full, ms: 3 }, undefined, undefined, PNG], // managed
      [{ ok: true, fields: { ...full, amountMinor: undefined, reasons: ['amount_missing'] } }, { ok: false, error: 'no_text_layer' }, { ok: true, fields: { reference: 'FT26SYN7777B', amountMinor: 315000 }, timingsMs: { total: 9 } }, PNG], // recovery -> conflict
      [{ ok: true, fields: { ...full, uncertain: true, reasons: ['reference_uncertain'] } }, undefined, { ok: true, fields: { reference: 'FT26SYN1001A', qrReference: 'FT26SYN1001A' }, timingsMs: {} }, PNG], // recovery clears
      [{ ok: false, error: 'circuit_open' }, { ok: true, fields: full, timingsMs: { pdfText: 2 } }, undefined, PDF], // native fallback
      [{ ok: false, error: 'server_error' }, undefined, { ok: true, fields: { reference: 'FT26SYN1001A', reasons: ['provider_unknown'] }, timingsMs: { ocr: 900 } }, PNG], // OCR fallback
      [{ ok: false, error: 'budget_exhausted' }, undefined, { ok: false, error: 'timeout' }, PNG], // local failed
      // 007F: internal currency evidence on both sides, agreeing and disagreeing
      [{ ok: true, fields: { ...full, currency: 'ETB' } }, undefined, undefined, PNG],
      [{ ok: true, fields: { ...full, occurredAt: undefined, currency: 'ETB' } }, undefined, { ok: true, fields: { occurredAt: 'Dec 5, 2026', currency: 'foreign' }, timingsMs: {} }, PNG],
    ];
    for (const [m, native, ocr, bytes] of cases) {
      const local = { read: vi.fn(async (_b: Uint8Array, o?: { nativeOnly?: boolean }) => (o?.nativeOnly ? (native ?? { ok: false, error: 'no_text_layer' }) : ocr)), close: async () => {} };
      const r = createRoutedReader({ local, managed: { read: async () => m, health: () => ({}), cacheTag: 'x' } });
      const read = await r.read(bytes);
      const out = JSON.parse(JSON.stringify(workerResult(read))); // exactly what the poller posts (007F projection)
      expect(receiptResult.safeParse(out).success, JSON.stringify(out)).toBe(true);
      expect(JSON.stringify(out)).not.toMatch(/currency|diagnostics|workerAction/);
    }
    const none = createRoutedReader({ local: { read: async () => ({}), close: async () => {} }, managed: { read: async () => ({ ok: false, error: 'auth' }), health: () => ({}) }, fallback: 'none' });
    expect(receiptResult.safeParse(workerResult(await none.read(PNG))).success).toBe(true);
  });

  it('the Worker result schema and the fallback reasons are identical to the Phase A Worker (9471aa1)', () => {
    const at = (path: string) => execFileSync('git', ['show', `9471aa1:${path}`], { encoding: 'utf8' }).replace(/\r\n/g, '\n');
    const now = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    // MC-FINAL-SMS-006 added ONE optional field (payerName) to the result schema: the file equals Phase A without those lines.
    const additive = (s: string) => s.split('\n').filter((l) => !/MC-FINAL-SMS-006, additive|^\s*payerName: z\.string/.test(l)).join('\n');
    // MC-FINAL-OCR-011B changed receipts/index.ts on purpose (the 60-second attempt deadline in the sweep, lease and result routes), so the
    // pin is on what the deployed processor depends on: the exact result schema, the route set and the lease reply shape. Whole-file
    // equality with Phase A is no longer true and is not what protects the processor.
    const block = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to));
    const schema = (src: string) => additive(block(src, 'export const receiptResult', 'export type ReceiptResult'));
    expect(schema(now('apps/worker/src/receipts/index.ts'))).toBe(schema(at('apps/worker/src/receipts/index.ts')));
    const routes = (src: string) => [...src.matchAll(/app\.(get|post)\('(\/receipts\/[^']+)'/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(routes(now('apps/worker/src/receipts/index.ts'))).toEqual(routes(at('apps/worker/src/receipts/index.ts')));
    // MC-FINAL-RELEASE-012: same keys; leaseMs is now what is left of the job's 60-second deadline (at most the old 2 minutes).
    expect(now('apps/worker/src/receipts/index.ts')).toContain('c.json({ id: job.id, lease, kind: job.kind, provider: job.provider, leaseMs, maxBytes:');
    const reasonsAt = /FALLBACK_REASONS = \[([\s\S]*?)\] as const/.exec(at('packages/domain/src/receipt.ts'))![1]!.match(/'[a-z_]+'/g)!.map((s) => s.slice(1, -1));
    expect([...FALLBACK_REASONS]).toEqual(reasonsAt);
    // 007F: source equality is not compiled identity: packages/domain (bundled into the Worker) changed in 007D. The
    // compiled bundles were compared separately (docs/evidence/mc-integration-007f/worker-bundle-identity.md); this
    // pins the only shared file that changed, so any further change to it fails here and needs a new bundle check.
    const domainDiff = execFileSync('git', ['diff', '--stat', '9471aa1', 'HEAD', '--', 'packages'], { encoding: 'utf8' });
    expect(domainDiff.trim().split('\n').map((l) => l.trim().split(' ')[0])).toEqual(['packages/contracts/src/index.ts', 'packages/domain/src/attribution.ts', 'packages/domain/src/index.ts', 'packages/domain/src/merchant-sms.ts', 'packages/domain/src/merchant-transaction.ts', 'packages/domain/src/receipt.ts', '6']); // those files, "6 files changed"
    // MC-CBE-ENRICHMENT-008 added packages/domain/src/merchant-transaction.ts (CBE receipt-link, receipt-text and SMS/receipt
    // cross-validation rules) and its one export line in index.ts. Additive: receipt.ts (blob below) and the receipt-result
    // schema (apps/worker/src/receipts, pinned above) are unchanged, so the processor/Worker receipt contract is untouched.
    // MC-HOTFIX-002 added the pricing helper referencePrice to packages/domain/src/attribution.ts: price arithmetic only, no receipt or
    // processor-facing type (receipt.ts is still pinned by blob below).
    // MC-SMS-FASTTRACK-002 added one device event type to packages/contracts/src/index.ts. The receipt-result schema lives
    // in apps/worker/src/receipts (pinned identical above), so the processor contract is untouched.
    // MC-TELEBIRR-RECEIVER-001 added optional device-heartbeat fields (stage counters, captureReady, lastAckAt, clockOffsetS)
    // to the same file: device -> Worker only, no receipt or processor type. The file list above is unchanged by it.
    // MC-ANDROID-RECEIVER-FINAL-RELIABILITY-024 added deviceEvent / deviceEventsEnvelope and optional heartbeat fields: device only.
    expect(execFileSync('git', ['rev-parse', 'HEAD:packages/domain/src/receipt.ts'], { encoding: 'utf8' }).trim()).toBe(CHECKED_DOMAIN_BLOB);
    expect(execFileSync('git', ['diff', '--stat', 'HEAD', '--', 'packages'], { encoding: 'utf8' }).trim()).toBe(''); // nor uncommitted
  });
});

describe('financial safety: recognition alone never moves money or grants access', () => {
  const TOKEN = 'synthetic-receipt-processor-token-0123456789';
  const AUTH = { authorization: `Bearer ${TOKEN}` };
  const U = '7812000077';
  let env: Env;
  let db: ReturnType<typeof makeEnv>['db'];
  beforeEach(() => ({ env, db } = makeEnv({ RECEIPT_PROCESSOR_TOKEN: TOKEN, RECEIVING_ACCOUNTS: 'cbe:1234,telebirr:5678' })));
  const n = (t: string) => (db.raw.prepare(`SELECT count(*) n FROM ${t}`).get() as { n: number }).n;

  async function claimWithResult(fields: Record<string, unknown>) {
    await startIn(env, U, 'en');
    await tap(env, U, BUTTONS.register.en);
    await tap(env, U, 'M_S Trading');
    await tap(env, U, BUTTONS.complete.en);
    await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH); // processor liveness
    await tap(env, U, BUTTONS.receipt.en);
    await tap(env, U, 'CBE');
    mockTelegram.files.set('file-fs1', PNG);
    await webhook(env, { message: { photo: [{ file_id: 'file-fs1', file_unique_id: 'fs1', width: 900, height: 1600, file_size: PNG.length }], chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    const lease = (await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH)).json as { id: string; lease: string };
    const res = await call(env, 'POST', `/receipts/jobs/${lease.id}/result`, { ok: true, fields }, undefined, { ...AUTH, 'x-receipt-lease': lease.lease });
    expect(res.status).toBe(200);
    await processOutbox(env);
  }
  const nothingMoved = () => {
    expect({ credits: n('incoming_credits'), allocations: n('allocations'), entitlements: n('entitlements'), commissions: n('commission_earnings'), invites: n('invites') }).toEqual({ credits: 0, allocations: 0, entitlements: 0, commissions: 0, invites: 0 });
    expect((db.raw.prepare(`SELECT count(*) n FROM payment_claims WHERE status = 'approved'`).get() as { n: number }).n).toBe(0);
  };

  it('a complete, unflagged managed-style result (reference, amount, provider, receiver, SUCCESS status) creates no evidence', async () => {
    await claimWithResult({ ...full, amountMinor: 330000, totalMinor: 330100 });
    const claim = db.raw.prepare('SELECT status, receipt_reference, receipt_amount_minor FROM payment_claims').get() as Record<string, unknown>;
    expect(claim).toMatchObject({ receipt_reference: 'FT26SYN1001A', receipt_amount_minor: 330000 }); // the result was used...
    expect(claim.status).not.toBe('approved'); // ...and still waits for independent evidence and review
    nothingMoved();
  });

  it('even when the result matches the fee and a receiving account exactly, approval still needs independent evidence', async () => {
    clock.now = () => Date.parse('2026-12-11T09:00:00.000Z');
    await claimWithResult({ ...full, amountMinor: 330000, totalMinor: 330100, receiverSuffix: '1234', status: 'success' });
    nothingMoved();
    expect(n('payment_claims')).toBe(1);
  });

  // 007F WO-007F-05: a receipt in another currency (or with contradictory currency) cannot reach review as an amount
  // that matches the ETB fee. Recognition as the processor produces it, projected and posted through the real route.
  const MD = ['Commercial Bank of Ethiopia', 'Status: Completed', 'Payment Date: 11/12/2026 10:15', 'Reference No: FT26SYN1001A', 'Transferred Amount: 3,300.00 USD', 'Receiver: ****1234'].join('\n');
  const ann = (currency: string) => ({ schema_version: 'receipt-v1', provider: 'cbe', provider_evidence: 'Commercial Bank of Ethiopia', document_type: 'transfer_receipt', stated_status: 'Completed', source_page_count: 1, reference: 'FT26SYN1001A', reference_label: 'Reference No', reference_visible_text: 'Reference No: FT26SYN1001A', transaction_date: '11/12/2026', transaction_time: '10:15', date_label: 'Payment Date', currency, principal_amount: '3,300.00', principal_label: 'Transferred Amount', service_fee: null, vat: null, levy: null, total_debit: null, other_charges: [], payer_name: null, payer_account_suffix: null, receiver_name: null, receiver_account_suffix: '1234', source_page: 0, supporting_text: [], missing_fields: [], contradictory_fields: [], ambiguous_characters: [], warnings: [], embedded_instructions_detected: false });

  for (const [label, currency, md, flag] of [['foreign (USD)', 'USD', MD, 'amount_missing'], ['contradictory (printed ETB, USD in text)', 'ETB', MD, 'amount_conflict'], ['unclear printed currency', 'B1rr', MD.replace(' USD', ''), 'amount_conflict']] as const) {
    it(`currency ${label}: the claim carries no receipt amount, the review sees why, nothing moves`, async () => {
      const { fields } = annotationToFields(ann(currency), md);
      expect(fields.amountMinor).toBeUndefined();
      await claimWithResult(workerResult({ ok: true, fields }).fields);
      const claim = db.raw.prepare('SELECT status, receipt_amount_minor, receipt_flags, receipt_reference FROM payment_claims').get() as Record<string, unknown>;
      expect(claim).toMatchObject({ receipt_amount_minor: null, receipt_reference: 'FT26SYN1001A' });
      expect(String(claim.receipt_flags)).toContain(flag);
      expect(claim.status).not.toBe('approved');
      nothingMoved();
    });
  }
});

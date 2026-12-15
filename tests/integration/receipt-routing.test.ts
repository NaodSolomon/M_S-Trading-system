// 007E WO-007E-02/03: Mistral-first routing around the REAL isolated reader child (IPC, nativeOnly), with a FAKE managed
// client (no network). Synthetic receipts only.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createIsolatedReader } from '../../services/receipt-processor/isolated.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { imagePdf, receiptImage, textPdf } from '../../services/receipt-processor/fixtures.mjs';

const local = createIsolatedReader();
afterAll(() => local.close());
const managed = (res: unknown) => ({ read: vi.fn(async () => res), health: () => ({}), cacheTag: 't' });
const spy = () => {
  const read = vi.fn((b: Uint8Array, o?: object) => local.read(b, o));
  return { read, close: () => Promise.resolve() };
};
const CBE_PDF = () => textPdf([['Commercial Bank of Ethiopia', 'Status: COMPLETED', 'Payment Date & Time: Dec 5, 2026, 9:41 AM', 'Reference No: FT26SYN1001A', 'Transferred Amount: 3,000.00 ETB']]);
const full = { provider: 'cbe', reference: 'FT26SYN1001A', amountMinor: 300000, status: 'completed', occurredAt: 'Dec 5, 2026, 9:41 AM' };

const omit = <T extends object>(o: T, k: keyof T) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k)) as T;
describe('Mistral-first routing through the isolated reader child', () => {
  it('a complete native-text PDF is sent to managed OCR first; the child is not used', async () => {
    const m = managed({ ok: true, fields: full });
    const l = spy();
    const res = await createRoutedReader({ local: l, managed: m }).read(CBE_PDF());
    expect(res).toMatchObject({ ok: true, fields: full });
    expect(m.read).toHaveBeenCalledTimes(1);
    expect(l.read).not.toHaveBeenCalled();
  }, 60_000);

  it('managed result missing the amount: the child reads only the text layer and fills the gap', async () => {
    const partial = omit(full, 'amountMinor');
    const l = spy();
    const r = createRoutedReader({ local: l, managed: managed({ ok: true, fields: { ...partial, reasons: ['amount_missing'] } }) });
    expect((await r.read(CBE_PDF())).fields).toMatchObject({ reference: 'FT26SYN1001A', amountMinor: 300000 });
    expect(l.read.mock.calls.map((c) => c[1])).toEqual([expect.objectContaining({ nativeOnly: true, deadline: expect.any(Number) })]); // MC-FINAL-RELEASE-012: every local read carries the job's deadline
    expect(r.health().routes.quality_recovery).toBe(1);
  }, 60_000);

  it('managed down: a text PDF falls back to the text layer, a scanned PDF and a screenshot to local OCR', async () => {
    const r = createRoutedReader({ local, managed: managed({ ok: false, error: 'circuit_open' }) });
    expect((await r.read(CBE_PDF())).fields).toMatchObject({ reference: 'FT26SYN1001A', amountMinor: 300000 });
    expect((await r.read(imagePdf(await receiptImage({ format: 'jpeg' })))).ok).toBe(true);
    expect((await r.read(await receiptImage())).ok).toBe(true);
    expect(r.health().routes).toMatchObject({ local_native_fallback: 1, local_ocr_fallback: 2 });
  }, 180_000);
});

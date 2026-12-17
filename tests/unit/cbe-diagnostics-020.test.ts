// MC-LIVE-CORRECTIONS-020 WO-04: the sanitized enrichment trace. Retrieval is mocked; no request leaves the process.
import { describe, expect, it } from 'vitest';
import { createEnrichmentWorker, describeEnrichment, enrichReceipt, retrieveReceipt, RetrievalError, type EnrichmentStep, type Reader, type Retrieved } from '../../services/receipt-processor/cbe-receipt.mjs';
import { receiptLink, transactionDetail } from '../fixtures/cbe-enrichment.ts';

const LINK = receiptLink();
const noReader: Reader = { read: async () => ({ ok: false, error: 'internal' }), close: async () => {} };
const page = (r: Retrieved) => async () => r;
async function traced(detail: (() => Promise<unknown>) | null, retrieve: () => Promise<Retrieved>) {
  const trace: EnrichmentStep[] = [];
  const result = await enrichReceipt(LINK, { reader: noReader, retrieve, detail: detail as never, trace });
  return { result, trace, line: describeEnrichment('mt_abcdef123', trace, result, 200) };
}

describe('MC-LIVE-CORRECTIONS-020: CBE enrichment diagnostics', () => {
  it('401 and 403 from the JSON route: status recorded, final, the page never tried', async () => {
    for (const status of [401, 403]) {
      const { result, trace, line } = await traced(async () => ({ ok: false, error: 'http_error', status }), page({ ok: true, kind: 'html', body: Buffer.from('<p>never</p>') }));
      expect(result).toEqual({ ok: false, error: 'http_error' }); // the Worker contract is unchanged: no status in what is posted
      expect(trace).toEqual([{ route: 'json', status, error: 'http_error', ms: expect.any(Number), refused: true }]); // 033F: a refusal is marked so the Worker latches Manual
      expect(line).toContain(`cbe_http_status=${status}`);
      expect(line).toContain('outcome=http_error retryable=false');
    }
  });
  it('404 is identified on each route; 429 and 500/502/503/504 are retryable as before', async () => {
    expect((await traced(null, page({ ok: false, error: 'http_error', status: 404 }))).line).toMatch(/route=page cbe_http_status=404 error=http_error .*outcome=http_error retryable=false/);
    for (const status of [429, 500, 502, 503, 504]) {
      const { result, line } = await traced(null, page({ ok: false, error: 'unavailable', status }));
      expect(result).toEqual({ ok: false, error: 'unavailable' });
      expect(line).toMatch(new RegExp(`route=page cbe_http_status=${status} error=unavailable .*outcome=unavailable retryable=true`));
    }
  });
  it('the page route reports the provider status itself (retrieveReceipt)', async () => {
    const res = (status: number) => async () => ({ status, headers: {}, body: Buffer.alloc(0) });
    expect(await retrieveReceipt(LINK, { get: res(403) })).toEqual({ ok: false, error: 'http_error', status: 403 });
    expect(await retrieveReceipt(LINK, { get: res(502) })).toEqual({ ok: false, error: 'unavailable', status: 502 });
  });
  it('network (including DNS) and timeout are distinguished; neither has an HTTP status', async () => {
    for (const code of ['network', 'timeout'] as const) {
      const { line } = await traced(async () => ({ ok: false, error: code }), async () => retrieveReceipt(LINK, { get: async () => { throw new RetrievalError(code); } }));
      expect(line).toContain(`route=json cbe_http_status=none error=${code}`);
      expect(line).toContain(`route=page cbe_http_status=none error=${code}`);
      expect(line).toContain(`outcome=${code} retryable=true`);
    }
  });
  it('the Worker lease status and the result-post status are named as the Worker\'s, never as CBE\'s; nothing sensitive is logged', async () => {
    const logs: string[] = [];
    const lease500 = async () => new Response(null, { status: 500 });
    expect(await createEnrichmentWorker({ api: lease500, reader: noReader, log: (m) => logs.push(m) }).runOnce()).toBe('error');
    expect(logs.at(-1)).toBe('enrichment lease: worker_http_status=500');
    const api = async (path: string) => (path.endsWith('/lease') ? new Response(JSON.stringify({ id: 'mt_abcdef123', url: LINK, lease: 'L-secret' }), { status: 200 }) : new Response(null, { status: 409 }));
    await createEnrichmentWorker({ api, reader: noReader, retrieve: async () => ({ ok: false, error: 'network' }), detail: async () => ({ ok: true, data: transactionDetail() }), log: (m) => logs.push(m) }).runOnce();
    const line = logs.at(-1)!;
    expect(line).toMatch(/route=json cbe_http_status=200 error=none .*outcome=ok source=json .*\(worker_post_http_status=409\)$/);
    for (const secret of ['SYNTHETICTOKEN', 'https:', 'L-secret', 'FT26', '2065', '3000', 'abcdef123']) expect(line).not.toContain(secret);
  });
});

// MC-MISTRAL-UNLIMITED-BUDGET-028: explicit unlimited application budget for Mistral OCR. Local SQLite ledgers in temporary
// folders and mocked fetch only: no Mistral request is made.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs
import { openState } from '../../services/receipt-processor/state.mjs';
// @ts-expect-error untyped .mjs
import { ADMIN_FLAG, budgetSettings, managedFromEnv } from '../../services/receipt-processor/mistral.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
import { CBE_MD, v2Cbe } from '../fixtures/receipt-v2.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'm028-'));
const D1 = Date.parse('2026-12-15T10:00:00Z');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
const ok = () => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: CBE_MD }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(v2Cbe()) }), { status: 200 });
const UNLIMITED = { MANAGED_OCR_BUDGET_MODE: 'unlimited' };
const envFor = (d: string, extra: Record<string, string> = {}) => ({ MANAGED_OCR: 'mistral', MISTRAL_API_KEY: 'test-key-not-real', MANAGED_OCR_ENVIRONMENT: 'staging', MANAGED_OCR_STATE_DIR: d, MANAGED_OCR_CACHE_HOURS: '0', ...extra });
const png = (n: number) => { const b = PNG.slice(); b[20] = n & 0xff; b[21] = (n >> 8) & 0xff; return b; };

describe('028 configuration', () => {
  it('unset or capped keeps the former limits; unlimited has no limits at all (not large numbers)', () => {
    for (const env of [{}, { MANAGED_OCR_BUDGET_MODE: '' }, { MANAGED_OCR_BUDGET_MODE: 'capped' }]) {
      expect(budgetSettings(env)).toMatchObject({ mode: 'capped', limits: { day: { requests: 400, pages: 400, usd: 2 }, month: { requests: 2000, pages: 2000, usd: 10 } } });
    }
    for (const v of ['unlimited', ' Unlimited ']) expect(budgetSettings({ MANAGED_OCR_BUDGET_MODE: v })).toEqual({ mode: 'unlimited', limits: null, pricePer1000Pages: 5 });
  });

  it('malformed or contradictory configuration fails safely: the processor refuses to start', () => {
    for (const v of ['none', 'infinite', 'off', '0', 'true', 'unlimited;capped']) {
      expect(() => budgetSettings({ MANAGED_OCR_BUDGET_MODE: v })).toThrow(/must be capped or unlimited/);
      expect(() => managedFromEnv(envFor(dir(), { MANAGED_OCR_BUDGET_MODE: v }))).toThrow(/must be capped or unlimited/);
    }
    expect(() => budgetSettings({ ...UNLIMITED, MANAGED_OCR_DAILY_MAX_REQUESTS: '400' })).toThrow(/conflicts with MANAGED_OCR_DAILY_MAX_REQUESTS/);
    expect(() => budgetSettings({ ...UNLIMITED, MANAGED_OCR_MONTHLY_MAX_USD: '10' })).toThrow(/conflicts with MANAGED_OCR_MONTHLY_MAX_USD/);
    expect(() => budgetSettings({ ...UNLIMITED, MANAGED_OCR_PRICE_PER_1000_PAGES: '-1' })).toThrow(/non-negative/);
    const s = openState({ dir: dir(), environment: 'staging', now: () => D1 });
    expect(() => s.budget({ mode: 'Unlimited', limits: null, pricePer1000Pages: 5 })).toThrow(/unknown budget mode/);
    expect(() => s.budget({ limits: null, pricePer1000Pages: 5 })).toThrow(/capped budget needs limits/);
    s.close();
  });
});

describe('028 ledger', () => {
  it('unlimited: 3,001 requests in one day are all accepted and every one is counted (requests, pages, spend)', () => {
    const s = openState({ dir: dir(), environment: 'staging', now: () => D1 });
    const b = s.budget(budgetSettings(UNLIMITED));
    for (let i = 0; i < 3001; i++) {
      const r = b.reserve(1);
      expect(r.id, `request ${i + 1}`).toBeTruthy();
      b.settle(r.id, 1);
    }
    const snap = b.snapshot();
    expect(snap).toMatchObject({ mode: 'unlimited', staleReservations: 0 });
    expect(snap.day).toMatchObject({ requests: 3001, pages: 3001, estimatedUsd: 15.005, limits: null });
    expect(snap.month).toMatchObject({ requests: 3001, pages: 3001, estimatedUsd: 15.005, limits: null });
    s.close();
  });

  it('the same history under capped mode is refused (rollback still enforces the former limits)', () => {
    const d = dir();
    let s = openState({ dir: d, environment: 'staging', now: () => D1 });
    let b = s.budget(budgetSettings(UNLIMITED));
    for (let i = 0; i < 401; i++) b.settle(b.reserve(1).id, 1);
    s.close();
    s = openState({ dir: d, environment: 'staging', now: () => D1 }); // restart with the mode line removed
    b = s.budget(budgetSettings({}));
    expect(b.reserve(1)).toEqual({ refused: 'daily_requests' });
    expect(b.snapshot()).toMatchObject({ mode: 'capped', day: { requests: 401, limits: { requests: 400 } } });
    s.close();
  });

  it('two processes on one ledger file: interleaved reservations, exact totals, unique ids', () => {
    const d = dir();
    const a = openState({ dir: d, environment: 'staging', now: () => D1 });
    const c = openState({ dir: d, environment: 'staging', now: () => D1 });
    const ba = a.budget(budgetSettings(UNLIMITED));
    const bc = c.budget(budgetSettings(UNLIMITED));
    const ids = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const x = ba.reserve(1);
      const y = bc.reserve(2);
      ids.add(x.id).add(y.id);
      ba.settle(x.id, 1);
      if (i % 2) bc.release(y.id); // refused by the provider: a request, not pages or spend
      else bc.settle(y.id, 2);
    }
    expect(ids.size).toBe(1000);
    expect(ba.snapshot().day).toMatchObject({ requests: 1000, pages: 500 + 250 * 2, estimatedUsd: 0.005 * 1000 });
    a.close();
    c.close();
  });
});

describe('028 through the processor path (mocked Mistral)', () => {
  it('OCR keeps working past 400 / 2,000 / 3,000 requests; health shows mode unlimited with real usage', async () => {
    const d = dir();
    let calls = 0;
    const m = managedFromEnv(envFor(d, UNLIMITED), { fetchImpl: async () => (calls++, ok()), now: () => D1 });
    const fill = m.store.budget(budgetSettings(UNLIMITED));
    for (let i = 0; i < 3000; i++) fill.settle(fill.reserve(1).id, 1);
    const out = await m.client.read(png(1), 'png');
    expect(out).toMatchObject({ ok: true });
    expect(calls).toBe(1);
    const h = m.client.health();
    expect(h.budget).toMatchObject({ mode: 'unlimited', day: { requests: 3001, pages: 3001, limits: null }, month: { requests: 3001, limits: null } });
    expect(JSON.stringify(h)).not.toContain('test-key-not-real');
    m.store.close();
  });

  it('eight parallel reads (8 slots) are all sent and each counted once', async () => {
    let calls = 0;
    const m = managedFromEnv(envFor(dir(), { ...UNLIMITED, RECEIPT_PROCESSOR_CONCURRENCY: '8' }), { fetchImpl: async () => (calls++, await new Promise((r) => setTimeout(r, 5)), ok()), now: () => D1 });
    const outs = await Promise.all(Array.from({ length: 8 }, (_, i) => m.client.read(png(i + 10), 'png')));
    expect(outs.every((o: { ok: boolean }) => o.ok)).toBe(true);
    expect(calls).toBe(8);
    expect(m.client.health().budget.day).toMatchObject({ requests: 8, pages: 8 });
    m.store.close();
  });

  it('duplicate screenshots: one request (single-flight while running, cache afterwards)', async () => {
    let calls = 0;
    const m = managedFromEnv(envFor(dir(), { ...UNLIMITED, MANAGED_OCR_CACHE_HOURS: '24' }), { fetchImpl: async () => (calls++, await new Promise((r) => setTimeout(r, 5)), ok()), now: () => D1 });
    const r = createRoutedReader({ local: { read: async () => ({ ok: false }), close: async () => {} }, managed: m.client, fallback: m.fallback, cache: m.cache, mode: m.mode });
    const same = png(7);
    const [a, b] = await Promise.all([r.read(same), r.read(same.slice())]);
    const c = await r.read(same.slice());
    expect([a.ok, b.ok, c.ok]).toEqual([true, true, true]);
    expect(calls).toBe(1);
    expect(m.client.health().budget.day.requests).toBe(1);
    m.store.close();
  });

  it('admin disable still stops every request in unlimited mode', async () => {
    let calls = 0;
    const m = managedFromEnv(envFor(dir(), UNLIMITED), { fetchImpl: async () => (calls++, ok()), now: () => D1 });
    m.store.setFlag(ADMIN_FLAG, '1');
    expect(await m.client.read(png(2), 'png')).toMatchObject({ ok: false, error: 'admin_disabled' });
    expect(calls).toBe(0);
    m.store.close();
  });

  it('provider refusals are respected: 402 (no funds) stops Mistral, no retry, not billed, customer asked for the reference', async () => {
    let calls = 0;
    const m = managedFromEnv(envFor(dir(), UNLIMITED), { fetchImpl: async () => (calls++, new Response('{"message":"insufficient balance"}', { status: 402 })), now: () => D1 });
    const r = createRoutedReader({ local: { read: async () => ({ ok: false }), close: async () => {} }, managed: m.client, fallback: m.fallback, cache: m.cache, mode: m.mode });
    const out = await r.read(png(3));
    expect([out.ok, out.diagnostics.workerAction]).toEqual([false, 'ask_reference']);
    expect(calls).toBe(1);
    expect(m.client.health().budget.day).toMatchObject({ requests: 1, pages: 0, estimatedUsd: 0 });
    await r.read(png(4)); // disabled after the billing refusal: nothing more is sent
    expect(calls).toBe(1);
    m.store.close();
  });

  it('429 with a long Retry-After is not retried and falls back to the typed reference', async () => {
    let calls = 0;
    const m = managedFromEnv(envFor(dir(), UNLIMITED), { fetchImpl: async () => (calls++, new Response('{}', { status: 429, headers: { 'retry-after': '30' } })), now: () => D1 });
    const r = createRoutedReader({ local: { read: async () => ({ ok: false }), close: async () => {} }, managed: m.client, fallback: m.fallback, cache: m.cache, mode: m.mode });
    const out = await r.read(png(5));
    expect([out.ok, out.diagnostics.workerAction, out.diagnostics.managed.error]).toEqual([false, 'ask_reference', 'rate_limited']);
    expect(calls).toBe(1);
    expect(m.client.health().budget.day).toMatchObject({ requests: 1, estimatedUsd: 0 });
    m.store.close();
  });
});

// 007E WO-007E-04/06: durable managed-OCR usage limits, cache and admin switch (state.mjs, managed-admin.mjs).
// Local SQLite files in temporary folders; no network.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error untyped .mjs
import { ManagedStateError, openState, periodOf } from '../../services/receipt-processor/state.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { managedFromEnv } from '../../services/receipt-processor/mistral.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'mstate-'));
const LIMITS = { day: { requests: 5, pages: 100, usd: 1 }, month: { requests: 8, pages: 1000, usd: 10 } };
const D1 = Date.parse('2026-12-15T10:00:00Z');

describe('durable usage limits', () => {
  it('survive a restart: counts reopened from the file still enforce the daily limit', () => {
    const d = dir();
    let s = openState({ dir: d, environment: 'staging', now: () => D1 });
    let b = s.budget({ limits: LIMITS, pricePer1000Pages: 5 });
    for (let i = 0; i < 3; i++) b.settle(b.reserve(1).id, 1);
    s.close();
    s = openState({ dir: d, environment: 'staging', now: () => D1 }); // "restart"
    b = s.budget({ limits: LIMITS, pricePer1000Pages: 5 });
    expect(b.snapshot().day).toMatchObject({ requests: 3, pages: 3, estimatedUsd: 0.015 });
    expect(b.reserve(1).id).toBeTruthy();
    expect(b.reserve(1).id).toBeTruthy();
    expect(b.reserve(1)).toEqual({ refused: 'daily_requests' });
    s.close();
  });

  it('daily counters reset at 00:00 UTC; monthly counters keep counting and then refuse', () => {
    let t = D1;
    const s = openState({ dir: dir(), environment: 'staging', now: () => t });
    const b = s.budget({ limits: LIMITS, pricePer1000Pages: 5 });
    for (let i = 0; i < 5; i++) expect(b.reserve(1).id).toBeTruthy();
    expect(b.reserve(1).refused).toBe('daily_requests');
    t = Date.parse('2026-12-16T00:00:01Z');
    expect(periodOf(t).day).toBe('2026-12-16');
    for (let i = 0; i < 3; i++) expect(b.reserve(1).id).toBeTruthy();
    expect(b.reserve(1).refused).toBe('monthly_requests');
    t = Date.parse('2027-01-01T00:00:01Z');
    expect(b.reserve(1).id).toBeTruthy();
    s.close();
  });

  it('page and spend limits; settle corrects to reported pages; refused requests cost nothing; an unsettled attempt stays counted', () => {
    let t = D1;
    const s = openState({ dir: dir(), environment: 'staging', now: () => t });
    const b = s.budget({ limits: { day: { requests: 100, pages: 10, usd: 0.035 }, month: { requests: 100, pages: 100, usd: 1 } }, pricePer1000Pages: 5 });
    const a = b.reserve(3);
    b.settle(a.id, 2);
    const refused = b.reserve(3);
    b.release(refused.id);
    b.reserve(3); // the process "crashed" here: never settled
    expect(b.snapshot().day).toMatchObject({ requests: 3, pages: 5, estimatedUsd: 0.025 });
    expect(b.reserve(3)).toEqual({ refused: 'daily_spend' }); // 0.025 + 0.015 > 0.035
    expect(b.reserve(6)).toEqual({ refused: 'daily_pages' });
    t += 11 * 60_000;
    expect(b.snapshot().staleReservations).toBe(1); // visible for reconciliation
    s.close();
  });

  it('concurrent processes never overshoot a limit (4 processes x 10 reservations against a limit of 25)', async () => {
    const d = dir();
    openState({ dir: d, environment: 'staging' }).close(); // create schema first
    const mod = pathToFileURL(join(process.cwd(), 'services/receipt-processor/state.mjs')).href;
    const script = `const { openState } = await import(${JSON.stringify(mod)});
      const s = openState({ dir: ${JSON.stringify(d)}, environment: 'staging' });
      const b = s.budget({ limits: { day: { requests: 25, pages: 1000, usd: 100 }, month: { requests: 1000, pages: 10000, usd: 1000 } }, pricePer1000Pages: 5 });
      let ok = 0; for (let i = 0; i < 10; i++) if (b.reserve(1).id) ok++;
      s.close(); console.log(ok);`;
    const runs = await Promise.all(
      Array.from({ length: 4 }, () => new Promise<number>((resolve, reject) => {
        const c = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', script]);
        let out = '';
        c.stdout.on('data', (x) => (out += x));
        c.on('exit', (code) => (code === 0 ? resolve(Number(out.trim())) : reject(new Error(`exit ${code}`))));
      })),
    );
    expect(runs.reduce((a, b) => a + b, 0)).toBe(25);
    const s = openState({ dir: d, environment: 'staging' });
    expect(s.budget({ limits: LIMITS, pricePer1000Pages: 5 }).snapshot().day.requests).toBe(25);
    s.close();
  }, 30_000);

  it('environments are isolated: staging usage and cache are invisible to production', () => {
    const d = dir();
    const st = openState({ dir: d, environment: 'staging', now: () => D1 });
    const pr = openState({ dir: d, environment: 'production', now: () => D1 });
    st.budget({ limits: LIMITS, pricePer1000Pages: 5 }).reserve(1);
    st.cache({ ttlMs: 3_600_000 }).set('k', { fields: { reference: 'AB12CD34' } });
    expect(pr.budget({ limits: LIMITS, pricePer1000Pages: 5 }).snapshot().day.requests).toBe(0);
    expect(pr.cache({ ttlMs: 3_600_000 }).get('k')).toBeUndefined();
    expect(st.file).not.toBe(pr.file);
    expect(() => openState({ dir: d, environment: 'prod' })).toThrow(/MANAGED_OCR_ENVIRONMENT/);
    st.close();
    pr.close();
  });
});

describe('durable extraction cache and admin switch', () => {
  it('cache: survives restart, expires, can be purged or turned off', () => {
    let t = D1;
    const d = dir();
    let s = openState({ dir: d, environment: 'staging', now: () => t });
    s.cache({ ttlMs: 3_600_000 }).set('k', { fields: { reference: 'AB12CD34' }, notes: [] });
    s.close();
    s = openState({ dir: d, environment: 'staging', now: () => t });
    const c = s.cache({ ttlMs: 3_600_000 });
    expect(c.get('k')).toEqual({ fields: { reference: 'AB12CD34' }, notes: [] });
    t += 3_600_001;
    expect(c.get('k')).toBeUndefined();
    c.set('j', { fields: {} });
    expect(c.purge()).toBe(1);
    const off = s.cache({ ttlMs: 0 });
    off.set('x', { fields: {} });
    expect(off.get('x')).toBeUndefined();
    s.close();
  });

  it('the state file is owner-only (POSIX)', () => {
    if (process.platform === 'win32') return;
    const s = openState({ dir: dir(), environment: 'staging' });
    expect(statSync(s.file).mode & 0o077).toBe(0);
    s.close();
  });

  it('managed-admin disable/enable switches the running client off and on, without the API key', async () => {
    const d = dir();
    const env = { MANAGED_OCR: 'mistral', MISTRAL_API_KEY: 'test-key-not-real', MANAGED_OCR_ENVIRONMENT: 'staging', MANAGED_OCR_STATE_DIR: d };
    let calls = 0;
    const fetchImpl = async () => (calls++, new Response('{}', { status: 503 }));
    const m = managedFromEnv(env, { fetchImpl });
    const admin = (cmd: string) => spawnSync(process.execPath, ['--no-warnings', 'services/receipt-processor/managed-admin.mjs', cmd], { encoding: 'utf8', env: { ...process.env, MANAGED_OCR_STATE_DIR: d, MANAGED_OCR_ENVIRONMENT: 'staging', MISTRAL_API_KEY: '' } });
    const off = admin('disable');
    expect(off.status, off.stderr).toBe(0);
    expect(JSON.parse(off.stdout)).toMatchObject({ environment: 'staging', adminDisabled: true });
    expect(await m.client.read(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'png')).toMatchObject({ ok: false, error: 'admin_disabled' });
    expect(calls).toBe(0);
    expect(JSON.parse(admin('enable').stdout).adminDisabled).toBe(false);
    await m.client.read(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'png');
    expect(calls).toBeGreaterThan(0);
    const status = admin('status');
    expect(status.stdout).not.toContain('test-key-not-real');
    expect(JSON.parse(status.stdout).usage.day.requests).toBeGreaterThan(0);
    m.store.close();
  });
});

// 007F WO-007F-04: the operational path (managedFromEnv + routed reader, as server.mjs wires it) on isolated temporary
// state and a mocked provider. Never the founder's state; never a real request.
describe('operational budget path and state failures (007F)', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
  const MD = 'Commercial Bank of Ethiopia\nStatus: Completed\nPayment Date: 11/12/2026 10:15\nReference No: FT26SYN1001A\nTransferred Amount: 3,000.00 ETB';
  const ANN = { schema_version: 'receipt-v1', provider: 'cbe', provider_evidence: 'Commercial Bank of Ethiopia', document_type: 'transfer_receipt', stated_status: 'Completed', source_page_count: 1, reference: 'FT26SYN1001A', reference_label: 'Reference No', reference_visible_text: 'Reference No: FT26SYN1001A', transaction_date: '11/12/2026', transaction_time: '10:15', date_label: 'Payment Date', currency: 'ETB', principal_amount: '3,000.00 ETB', principal_label: 'Transferred Amount', service_fee: null, vat: null, levy: null, total_debit: null, other_charges: [], payer_name: null, payer_account_suffix: null, receiver_name: null, receiver_account_suffix: null, source_page: 0, supporting_text: [], missing_fields: [], contradictory_fields: [], ambiguous_characters: [], warnings: [], embedded_instructions_detected: false };
  const ok = () => new Response(JSON.stringify({ pages: [{ index: 0, markdown: MD }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(ANN) }), { status: 200 });
  const envFor = (d: string, extra: Record<string, string> = {}) => ({ MANAGED_OCR: 'mistral', MISTRAL_API_KEY: 'test-key-not-real', MANAGED_OCR_ENVIRONMENT: 'staging', MANAGED_OCR_STATE_DIR: d, MANAGED_OCR_DAILY_MAX_REQUESTS: '2', MANAGED_OCR_CACHE_HOURS: '0', ...extra });
  const localOk = { read: async () => ({ ok: true, fields: { reference: 'FT26SYN1001A' } }), close: async () => {} };
  const reader = (m: { client: unknown; fallback: string; cache: unknown }) => createRoutedReader({ local: localOk, managed: m.client, fallback: m.fallback, cache: m.cache });

  it('daily request limit through the real processor path, still enforced after a restart; then local reading (legacy mode)', async () => {
    const d = dir();
    let calls = 0;
    const fetchImpl = async () => (calls++, ok());
    const legacy = { RECEIPT_EXTRACTION_MODE: 'legacy' };
    let m = managedFromEnv(envFor(d, legacy), { fetchImpl, now: () => D1 });
    expect(m.store.initialized).toBe('first');
    expect((await reader(m).read(PNG)).diagnostics.route).toBe('managed');
    expect((await reader(m).read(PNG.slice().fill(1, 20))).diagnostics.route).toBe('managed');
    m.store.close();
    m = managedFromEnv(envFor(d, legacy), { fetchImpl, now: () => D1 }); // restart
    expect(m.store.initialized).toBe('existing');
    const third = await reader(m).read(PNG.slice().fill(2, 20));
    expect(third.diagnostics).toMatchObject({ route: 'local_ocr_fallback', managed: { error: 'budget_exhausted', attempted: false } });
    expect(calls).toBe(2);
    expect(m.client.health().budget.day).toMatchObject({ requests: 2, pages: 2 });
    m.store.close();
  });

  it('MC-LIVE-CORRECTIONS-021: in the Mistral-led mode an exhausted budget means no reading at all (the customer types the reference), never local OCR', async () => {
    let calls = 0;
    const m = managedFromEnv(envFor(dir(), { MANAGED_OCR_DAILY_MAX_REQUESTS: '0' }), { fetchImpl: async () => (calls++, ok()), now: () => D1 });
    const local = { read: vi.fn(localOk.read), close: async () => {} };
    const r = createRoutedReader({ local, managed: m.client, fallback: m.fallback, cache: m.cache, mode: m.mode });
    const out = await r.read(PNG);
    expect([out.ok, out.diagnostics.route, out.diagnostics.workerAction, out.diagnostics.managed.error]).toEqual([false, 'manual_review', 'ask_reference', 'budget_exhausted']);
    expect([calls, local.read.mock.calls.length, r.health().outcomes.localReads, r.health().extractionMode]).toEqual([0, 0, 0, 'mistral']);
    m.store.close();
  });

  it('page, spend and monthly limits refuse before any request is sent', async () => {
    for (const [extra, refused] of [[{ MANAGED_OCR_DAILY_MAX_PAGES: '0' }, 'daily_pages'], [{ MANAGED_OCR_DAILY_MAX_USD: '0.001' }, 'daily_spend'], [{ MANAGED_OCR_MONTHLY_MAX_REQUESTS: '0' }, 'monthly_requests']] as const) {
      let calls = 0;
      const logs: string[] = [];
      const m = managedFromEnv(envFor(dir(), extra), { fetchImpl: async () => (calls++, ok()), now: () => D1, log: (x: string) => logs.push(x) });
      expect(await m.client.read(PNG, 'png')).toMatchObject({ ok: false, error: 'budget_exhausted', attempts: 0 });
      expect(logs.join('\n')).toContain(refused);
      expect(calls).toBe(0);
      m.store.close();
    }
  });

  it('first start vs lost ledger vs corrupt ledger: only a first start creates a budget; the others keep managed OCR off', () => {
    const d = dir();
    const s = openState({ dir: d, environment: 'staging' });
    expect(s.initialized).toBe('first');
    expect(existsSync(join(d, 'managed-ocr-staging.initialized'))).toBe(true);
    s.close();
    rmSync(s.file);
    for (const ext of ['-wal', '-shm']) rmSync(s.file + ext, { force: true });
    expect(() => openState({ dir: d, environment: 'staging' })).toThrow(ManagedStateError);
    try {
      openState({ dir: d, environment: 'staging' });
    } catch (e) {
      expect((e as { code: string }).code).toBe('state_lost');
    }
    expect(() => managedFromEnv(envFor(d))).toThrow(/missing; managed OCR stays off/);
    // Deliberate recovery after a confirmed loss.
    const re = spawnSync(process.execPath, ['--no-warnings', 'services/receipt-processor/managed-admin.mjs', 'reinit'], { encoding: 'utf8', env: { ...process.env, MANAGED_OCR_STATE_DIR: d, MANAGED_OCR_ENVIRONMENT: 'staging' } });
    expect(re.status).not.toBe(0); // needs --confirm-state-loss
    const ack = spawnSync(process.execPath, ['--no-warnings', 'services/receipt-processor/managed-admin.mjs', 'reinit', '--confirm-state-loss'], { encoding: 'utf8', env: { ...process.env, MANAGED_OCR_STATE_DIR: d, MANAGED_OCR_ENVIRONMENT: 'staging' } });
    expect(ack.status, ack.stderr).toBe(0);
    const again = openState({ dir: d, environment: 'staging' });
    expect(again.initialized).toBe('first');
    again.close();
    // Corrupt: garbage where the ledger was.
    const c = dir();
    writeFileSync(join(c, 'managed-ocr-staging.sqlite'), 'not a database '.repeat(400));
    expect(() => openState({ dir: c, environment: 'staging' })).toThrow(expect.objectContaining({ code: 'state_corrupt' }));
    // A bad SETTING is still a start-up error (not silently local).
    expect(() => managedFromEnv(envFor(dir(), { MANAGED_OCR_MAX_PAGES: '99' }))).toThrow(/MANAGED_OCR_MAX_PAGES/);
  });

  it('a ledger that fails while running stops managed OCR for the run (fail closed to local), without sending', async () => {
    let calls = 0;
    const m = managedFromEnv(envFor(dir()), { fetchImpl: async () => (calls++, ok()) });
    m.store.close(); // the database is gone from under the client (disk, lock, removal)
    const r = createRoutedReader({ local: localOk, managed: m.client, fallback: 'local', cache: { get: () => undefined, set() {} } });
    const out = await r.read(PNG);
    expect(out.diagnostics).toMatchObject({ route: 'local_ocr_fallback', managed: { error: 'state_unavailable', attempted: false } });
    expect(m.client.health()).toMatchObject({ disabled: 'state_unavailable', adminDisabled: null });
    expect(calls).toBe(0);
  });

  it('a stale reservation left by an interrupted process stays counted at its estimate and is reported', () => {
    let t = D1;
    const d = dir();
    const s = openState({ dir: d, environment: 'staging', now: () => t });
    s.budget({ limits: LIMITS, pricePer1000Pages: 5 }).reserve(3); // the process "crashes" before settle/release
    s.close();
    t += 11 * 60_000;
    const s2 = openState({ dir: d, environment: 'staging', now: () => t });
    expect(s2.budget({ limits: LIMITS, pricePer1000Pages: 5 }).snapshot()).toMatchObject({ staleReservations: 1, day: { requests: 1, pages: 3, estimatedUsd: 0.015 } });
    s2.close();
  });

  it.each(['legacy', 'mistral'])('the processor starts with a corrupt ledger: managed OCR off (reason in /health); %s mode', async (mode) => {
    const d = dir();
    writeFileSync(join(d, 'managed-ocr-staging.sqlite'), 'not a database '.repeat(400));
    const port = await new Promise<number>((res) => {
      const srv = createServer().listen(0, '127.0.0.1', () => {
        const p = (srv.address() as { port: number }).port;
        srv.close(() => res(p));
      });
    });
    const child = spawn(process.execPath, ['--no-warnings', 'services/receipt-processor/server.mjs', '--worker', 'http://127.0.0.1:9', '--health-port', String(port)], {
      env: { ...process.env, ...envFor(d, { RECEIPT_EXTRACTION_MODE: mode }), RECEIPT_PROCESSOR_TOKEN: 'synthetic-receipt-processor-token-0123456789' },
    });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    try {
      let health: { managedOcr?: { enabled: boolean; reason?: string }; extractionMode?: string; ocrEngine?: string } | null = null;
      for (let i = 0; i < 100 && !health?.managedOcr; i++) {
        await new Promise((r) => setTimeout(r, 100));
        health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json(), () => null);
      }
      // legacy: local reading continues; mistral (MC-LIVE-CORRECTIONS-021): no engine at all, customers type the reference.
      expect(health?.managedOcr).toEqual(mode === 'legacy' ? { enabled: false, reason: 'state_corrupt' } : { extractionMode: 'mistral', enabled: false, reason: 'state_corrupt' });
      expect([health?.extractionMode, health?.ocrEngine]).toEqual(mode === 'legacy' ? ['legacy', 'tesseract'] : ['mistral', 'none']);
      expect(out).toMatch(/MANAGED OCR OFF/);
      expect(out).not.toContain('test-key-not-real');
    } finally {
      child.kill();
    }
  }, 30_000);
});


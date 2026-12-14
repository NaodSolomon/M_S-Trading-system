// MC-INTEGRATION-006C — one isolated QA scenario, end to end, against the real Worker code (TEST-ONLY).
// Every scenario gets its own in-memory database (tests/helpers/d1.ts), mock Telegram transport and test clock, so
// scenarios run in any order and never touch the normal, demo or live-test databases. Telegram is mock-only: an
// accepted scenario ends in a mock invite link (https://t.me/+mock...), the test-only entitlement sink.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { app } from '../../apps/worker/src/index.ts';
import type { Env } from '../../apps/worker/src/core.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, call, clock, inviteLinkFor, lastButtons, lastReply, makeEnv, mockTelegram, processOutbox, startIn, tap, webhook } from '../helpers/env.ts';
import { pairDevice } from '../helpers/device.ts';
import {
  adaptEvent,
  canonical,
  familyProvider,
  ledgerAt,
  LEDGER_RECOVERY_S,
  QA_RECEIVING_ACCOUNTS,
  QA_SUFFIX,
  QA_TEMPLATES,
  qaReference,
  review,
  type Canonical,
  type Decision,
  type Declared,
  type QaManifest,
  type QaRun,
} from './policy.ts';

type Lang = 'en' | 'am';
export interface Reader {
  read(bytes: Uint8Array): Promise<{ ok: true; fields: Record<string, unknown>; timingsMs?: Record<string, number> } | { ok: false; error: string }>;
}
export interface ScenarioOptions {
  lang: Lang;
  reader: Reader;
  /** Receipt bytes. Defaults to the fixture's own file; a Telegram-recompressed copy may be given instead. */
  bytes: Uint8Array;
  fileType: 'png' | 'pdf' | 'jpeg';
  /** document = sent as a file (keeps the original bytes); photo = Telegram's compressed photo path. */
  sendAs: 'document' | 'photo';
  realtime?: boolean;
  log?: (line: string) => void;
}
export interface ScenarioReport {
  fixture: string;
  fileType: string;
  sentAs: string;
  language: Lang;
  requiredPriceMinor: number;
  enrollmentPriceMinor: number | null;
  extraction: { ok: boolean; error?: string; provider?: unknown; amountMinor?: unknown; reference?: unknown; status?: unknown; payerSuffix?: unknown; conflict?: unknown; uncertain?: unknown; readerMs: number | null };
  layers: { providerClassification: string; referenceExtraction: string; amountExtraction: string; customerCorrection: string[] };
  claim: { submitted: boolean; botOutcome: string; id?: string; status?: string; reviewReason?: string | null };
  events: { eventId: string; offsetSeconds: number; origin: string; adapter: string; backend?: string }[];
  ledgerTimeline: { atSeconds: number | 'replay'; state: string }[];
  decisions: (Decision & { atSeconds: number | 'expiry' | 'replay'; action: string })[];
  grants: number;
  testEntitlement: string;
  actual: Canonical;
  durationMs: number;
  transcript: { to: 'customer' | 'admin'; text: string; buttons?: string[] }[];
}

const U = '7700000001';
const PROCESSOR_TOKEN = 'qa-harness-processor-token-0123456789abcdef';
const AUTH = { authorization: `Bearer ${PROCESSOR_TOKEN}` };
const birr = (minor: number) => (minor % 100 ? (minor / 100).toFixed(2) : String(minor / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export async function runScenario(manifest: QaManifest, run: QaRun, o: ScenarioOptions): Promise<ScenarioReport> {
  const started = performance.now();
  const log = o.log ?? (() => {});
  const L = o.lang;
  const doc = run.family_payload.document;
  const provider = familyProvider(run.format);
  const t0 = Date.parse(manifest.clock);
  const expiresAt = Date.parse(manifest.eligible_period.end) + 1000;
  let now = Date.parse(manifest.eligible_period.start);
  const { env, db } = makeEnv({
    INFLUENCER_2_NAME: 'Creator Two (SYNTHETIC)',
    RECEIPT_PROCESSOR_TOKEN: PROCESSOR_TOKEN,
    RECEIVING_ACCOUNTS: QA_RECEIVING_ACCOUNTS,
    ALLOWED_TEMPLATES: Object.values(QA_TEMPLATES).join(','),
  });
  if (env.TELEGRAM_MODE !== 'mock') throw new Error('QA harness refuses to run without mock Telegram');
  clock.now = () => now;
  const q = <T>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T | undefined;
  const count = (sql: string, ...a: (string | number)[]) => (q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a)?.n ?? 0);
  const labels = () => lastButtons(U).map(([l]) => l);
  const say = (text: string) => webhook(env, { message: { text, chat: { id: Number(U), type: 'private' }, from: { id: Number(U), first_name: 'QA' } } });
  const report: ScenarioReport = {
    fixture: run.filename.slice(0, 8),
    fileType: o.fileType,
    sentAs: o.sendAs,
    language: L,
    requiredPriceMinor: run.order_context.required_amount_minor,
    enrollmentPriceMinor: null,
    extraction: { ok: false, readerMs: null },
    layers: { providerClassification: 'not run', referenceExtraction: 'not run', amountExtraction: 'not run', customerCorrection: [] },
    claim: { submitted: false, botOutcome: 'not reached' },
    events: [],
    ledgerTimeline: [],
    decisions: [],
    grants: 0,
    testEntitlement: 'none',
    actual: 'SETUP_ERROR',
    durationMs: 0,
    transcript: [],
  };

  // ---- Merchant device (paired through the real admin /paircode flow) ----
  const device = await pairDevice(env);
  const stranger: KeyObject = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  let lastSigned: { body: string; headers: Record<string, string> } | null = null;
  const signed = (events: unknown[], key: KeyObject) => {
    const body = JSON.stringify({ events });
    const ts = String(clock.now());
    const nonce = randomBytes(16).toString('hex');
    const canonicalReq = `POST\n/device/events\n${ts}\n${nonce}\n${createHash('sha256').update(body).digest('hex')}`;
    const sig = sign('sha256', Buffer.from(canonicalReq), { key, dsaEncoding: 'der' }).toString('base64');
    return { body, headers: { 'content-type': 'application/json', 'x-device-id': device.id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig } };
  };
  const post = async (r: { body: string; headers: Record<string, string> }) => {
    const res = await app.request('/device/events', { method: 'POST', headers: r.headers, body: r.body }, env);
    const j = (await res.json().catch(() => ({}))) as { acks?: { status: string; reason?: string }[]; error?: string };
    return `${res.status} ${j.acks?.map((a) => a.status + (a.reason ? `:${a.reason}` : '')).join(',') ?? j.error ?? ''}`.trim();
  };
  let untrustedSeen = 0;
  async function deliver(ev: QaRun['family_payload']['incoming_events'][number]) {
    const a = adaptEvent(ev);
    const row: ScenarioReport['events'][number] = { eventId: ev.event_id, offsetSeconds: ev.offset_seconds, origin: ev.origin, adapter: '' };
    if (a.action === 'drop') {
      if (a.reason === 'untrusted_sender') untrustedSeen++;
      row.adapter = `dropped: ${a.reason}`;
    } else if (a.replay) {
      row.adapter = 'replayed request';
      row.backend = lastSigned ? await post(lastSigned) : 'nothing to replay: no earlier request in this run (nothing sent)';
    } else {
      lastSigned = signed([a.event], a.signature === 'valid' ? device.key : stranger);
      row.adapter = `sent (${a.signature} signature)`;
      row.backend = await post(lastSigned);
    }
    report.events.push(row);
    log(`  event ${ev.event_id} t+${ev.offset_seconds}s ${ev.origin}/${ev.sender_alias}: ${row.adapter}${row.backend ? ` -> ${row.backend}` : ''}`);
  }

  // ---- Customer: enroll through the bot with the trusted order context ----
  const oc = run.order_context;
  if (oc.pricing_profile === 'A' && oc.verified_affiliate) await startIn(env, U, L, 'ref_CREATOR');
  else {
    await startIn(env, U, L, oc.untrusted_affiliate_claim ? 'ref_QAUNVERIFIED' : undefined);
    await tap(env, U, 'M_S Trading');
  }
  await tap(env, U, BUTTONS.register[L]);
  report.enrollmentPriceMinor = q<{ price_minor: number }>('SELECT price_minor FROM enrollments ORDER BY created_at DESC LIMIT 1')?.price_minor ?? null;
  log(`  enrolled (${L}): order price ${birr(report.enrollmentPriceMinor ?? 0)} ETB, trusted context ${birr(oc.required_amount_minor)} ETB`);
  if (report.enrollmentPriceMinor !== oc.required_amount_minor) return finish('setup: enrollment price does not match the trusted order context');

  // ---- t0: upload (frozen manifest clock) ----
  now = t0;
  await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH); // processor liveness, as its 2 s polling does
  await tap(env, U, BUTTONS.receipt[L]);
  await tap(env, U, provider === 'cbe' ? 'CBE' : 'telebirr');
  const fileId = `qa-${run.filename.slice(0, 8)}`;
  mockTelegram.files.set(fileId, new Uint8Array(o.bytes));
  const mime = o.fileType === 'pdf' ? 'application/pdf' : o.fileType === 'jpeg' ? 'image/jpeg' : 'image/png';
  const media =
    o.sendAs === 'photo'
      ? { photo: [{ file_id: fileId, file_unique_id: fileId, file_size: o.bytes.length, width: 916, height: 1717 }] }
      : { document: { file_id: fileId, file_unique_id: fileId, file_size: o.bytes.length, mime_type: mime, file_name: `receipt.${o.fileType}` } };
  await webhook(env, { message: { ...media, chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
  log(`  uploaded ${o.fileType} as ${o.sendAs}: "${lastReply(U).split('\n')[0]}"`);
  const events = run.family_payload.incoming_events;
  for (const ev of events.filter((e) => e.offset_seconds === 0)) await deliver(ev);
  if (!events.length) log('  no receiving-side events for this scenario: nothing injected');

  // ---- Receipt processing through the real /receipts routes ----
  const lease = await call(env, 'POST', '/receipts/jobs/lease', undefined, undefined, AUTH);
  const job = lease.json as { id?: string; lease?: string } | null;
  if (job?.id && job.lease) {
    const headers = { ...AUTH, 'x-receipt-lease': job.lease };
    const file = await app.request(`/receipts/jobs/${job.id}/file`, { headers }, env);
    const r0 = performance.now();
    const result = await o.reader.read(new Uint8Array(await file.arrayBuffer()));
    report.extraction.readerMs = Math.round(performance.now() - r0);
    await call(env, 'POST', `/receipts/jobs/${job.id}/result`, result, undefined, headers);
    await processOutbox(env);
    if (result.ok) Object.assign(report.extraction, { ok: true }, pick(result.fields));
    else report.extraction.error = result.error;
    log(`  read in ${report.extraction.readerMs} ms: ${JSON.stringify(result.ok ? pick(result.fields) : { error: result.error })}`);
  } else log('  no receipt job was queued (see transcript)');
  const ex = report.extraction;
  report.layers.providerClassification = ex.provider ? `classified as ${String(ex.provider)}` : 'UNSUPPORTED (fictional provider not recognised)';
  report.layers.referenceExtraction = ex.reference ? (qaReference(doc.reference) === ex.reference ? 'exact' : `differs (${String(ex.reference)})`) : 'not extracted';
  report.layers.amountExtraction = ex.amountMinor === undefined ? 'not extracted' : ex.amountMinor === doc.amount_minor ? 'exact' : `differs (${String(ex.amountMinor)})`;

  // ---- What the customer's own receipt says (read, or typed by the customer where the reader could not) ----
  const visibleRef = doc.omit?.includes('reference') ? null : doc.reference;
  const declared: Declared = {
    reference: visibleRef ? qaReference(visibleRef) : null,
    amountMinor: typeof ex.amountMinor === 'number' ? ex.amountMinor : doc.amount_minor,
    receiver: doc.receiver,
    status: typeof ex.status === 'string' ? ex.status : doc.status,
  };
  await customerResponds(visibleRef, declared);

  const claim = () => q<{ id: string; status: string; review_reason: string | null }>('SELECT id, status, review_reason FROM payment_claims ORDER BY created_at DESC LIMIT 1');
  const c0 = claim();
  Object.assign(report.claim, { submitted: !!c0, id: c0?.id, status: c0?.status, reviewReason: c0?.review_reason });
  if (!c0 && report.claim.botOutcome.startsWith('details shown')) report.claim.botOutcome = `refused at confirmation (no claim): "${lastReply(U).split('\n')[0]}"`;
  log(`  customer: ${report.claim.botOutcome}${report.layers.customerCorrection.length ? `; ${report.layers.customerCorrection.join(', ')}` : ''}${c0 ? `; claim ${c0.status}` : ''}`);

  // ---- Checkpoints: scheduled events, ledger recovery, then the configured expiry ----
  const isUnavailableFirst = !!run.family_payload.mock_ledger && 'initial' in run.family_payload.mock_ledger;
  const points = [...new Set([0, ...events.map((e) => e.offset_seconds), ...(isUnavailableFirst ? [LEDGER_RECOVERY_S] : [])])].sort((a, b) => a - b);
  let last: Decision | null = null;
  let prev = 0;
  for (const s of points) {
    if (o.realtime && s > prev) await new Promise((r) => setTimeout(r, (s - prev) * 1000));
    prev = s;
    now = t0 + s * 1000;
    if (s > 0) for (const ev of events.filter((e) => e.offset_seconds === s)) await deliver(ev);
    last = await decide(s);
    if (last.decision !== 'pending') break;
  }
  if (last?.decision === 'pending') {
    now = expiresAt;
    log(`  test clock advanced to the configured expiry (${manifest.eligible_period.end})`);
    last = await decide('expiry');
  }
  // Replay case (contract: C29 repeats the same file for the same account without resetting).
  if (run.family_payload.scenario === 'duplicate' && last?.decision === 'accept') {
    const before = { allocations: count('allocations'), grants: count(`entitlements WHERE status = 'active'`) };
    await webhook(env, { message: { ...media, chat: { id: Number(U), type: 'private' }, from: { id: Number(U) } } });
    log(`  replayed the same file: "${lastReply(U).split('\n')[0]}"`);
    await decide('replay');
    const after = { allocations: count('allocations'), grants: count(`entitlements WHERE status = 'active'`) };
    log(`  allocations ${before.allocations} -> ${after.allocations}, grants ${before.grants} -> ${after.grants}`);
  }
  return finish();

  async function customerResponds(ref: string | null, d: Declared) {
    const B = BUTTONS;
    if (labels().includes(B.confirm[L])) {
      report.claim.botOutcome = 'details shown for confirmation';
      if (ex.reference !== d.reference && d.reference) {
        await tap(env, U, B.edit[L]);
        await tap(env, U, B.field_reference[L]);
        await say(d.reference);
        report.layers.customerCorrection.push('reference corrected');
      }
      if (ex.amountMinor !== doc.amount_minor) {
        await tap(env, U, B.edit[L]);
        await tap(env, U, B.field_amount[L]);
        await say(birr(doc.amount_minor));
        report.layers.customerCorrection.push('amount corrected');
      }
      await tap(env, U, B.confirm[L]);
      if (lastReply(U) === t(L, 'enter_payer')) {
        await say(QA_SUFFIX[doc.payer] ?? '0000');
        report.layers.customerCorrection.push('payer digits typed');
      }
      return;
    }
    // MC-INTEGRATION-007A (MC-REC-012): a partial read keeps the amount and asks only for the missing reference; the
    // details screen follows. The customer types what their receipt shows, as on the manual path.
    if ([t(L, 'enter_reference_cbe'), t(L, 'enter_reference_telebirr')].includes(lastReply(U))) {
      report.claim.botOutcome = 'partial read: only the reference asked for';
      if (!ref) {
        if (labels().includes(B.cancel[L])) await tap(env, U, B.cancel[L]);
        report.claim.botOutcome += '; the receipt shows no reference, so the customer cannot enter one (no claim)';
        report.layers.customerCorrection.push('no reference on the receipt');
        return;
      }
      await say(ref);
      if (lastReply(U) === t(L, 'invalid_reference')) {
        report.layers.customerCorrection.push(`printed reference rejected by production normalization; QA encoding typed`);
        await tap(env, U, B.try_again[L]);
        await say(qaReference(ref)!);
      }
      report.layers.customerCorrection.push('reference typed (partial read)');
      if (ex.amountMinor !== doc.amount_minor) {
        await tap(env, U, B.edit[L]);
        await tap(env, U, B.field_amount[L]);
        await say(birr(doc.amount_minor));
        report.layers.customerCorrection.push('amount corrected');
      }
      await tap(env, U, B.confirm[L]);
      if (lastReply(U) === t(L, 'enter_payer')) {
        await say(QA_SUFFIX[doc.payer] ?? '0000');
        report.layers.customerCorrection.push('payer digits typed');
      }
      if (!labels().length || !lastReply(U).startsWith(t(L, 'claim_received', { claim_amount: '', masked_reference: '' }).slice(0, 20))) report.claim.botOutcome += `; after confirm: "${lastReply(U).split('\n')[0]}"`;
      return;
    }
    if (!labels().includes(B.manual[L])) {
      report.claim.botOutcome = `no receipt path offered: "${lastReply(U).split('\n')[0]}"`;
      return;
    }
    report.claim.botOutcome = 'receipt unreadable: manual entry offered';
    if (!ref) {
      await tap(env, U, B.manual[L]); // the bot asks for the reference ...
      if (labels().includes(B.cancel[L])) await tap(env, U, B.cancel[L]); // ... which this receipt does not show
      report.claim.botOutcome += '; the receipt shows no reference, so the customer cannot enter one (no claim)';
      report.layers.customerCorrection.push('no reference on the receipt');
      return;
    }
    await tap(env, U, B.manual[L]);
    await say(ref); // as printed: production normalization rejects the hyphens
    if (lastReply(U) === t(L, 'invalid_reference')) {
      report.layers.customerCorrection.push(`printed reference rejected by production normalization; QA encoding typed`);
      await tap(env, U, B.try_again[L]);
      await say(qaReference(ref)!);
    }
    if (lastReply(U) === t(L, 'enter_payer')) {
      await say(QA_SUFFIX[doc.payer] ?? '0000');
      report.layers.customerCorrection.push('payer digits typed');
    }
    report.layers.customerCorrection.push('reference typed manually');
  }

  async function decide(at: number | 'expiry' | 'replay') {
    const secs = typeof at === 'number' ? at : Math.round((now - t0) / 1000);
    const ledger = ledgerAt(run.family_payload.mock_ledger, secs);
    report.ledgerTimeline.push({ atSeconds: at === 'replay' ? at : secs, state: ledger.state === 'record' ? `${ledger.record.status} ${birr(ledger.record.amount_minor)} ETB to ${ledger.record.receiver}` : ledger.state });
    const credit = declared.reference ? (q<{ amount_minor: number; status: string }>('SELECT amount_minor, status FROM incoming_credits WHERE provider = ? AND reference_norm = ?', provider, declared.reference) ?? null) : null;
    const d = review({ priceMinor: oc.required_amount_minor, target: manifest.target_receiver, now, expiresAt, declared, credit, untrustedSeen, ledger });
    const c = claim();
    let action = 'none';
    if (c && ['pending', 'review'].includes(c.status)) {
      if (d.decision === 'accept') {
        await adminSays(`/approve ${c.id} QA reviewer: trusted event and mock ledger agree (synthetic)`);
        action = 'approved by admin';
      } else if (d.decision === 'reject') {
        await adminSays(`/reject ${c.id} QA reviewer: ${d.reason.replace(/_/g, ' ')} (synthetic)`);
        action = 'rejected by admin';
      } else if (d.decision === 'review') action = 'left in review (overpayment)';
    }
    await processOutbox(env);
    report.decisions.push({ ...d, atSeconds: at, action });
    const cs = claim();
    log(`  ${typeof at === 'number' ? `t+${at}s` : at}: ledger ${ledger.state}; claim ${cs ? `${cs.status}${cs.review_reason ? ` (${cs.review_reason})` : ''}` : 'none'}; reviewer ${d.decision} (${d.reason}); ${action}`);
    return d;
  }

  async function adminSays(text: string) {
    await webhook(env, { message: { text, chat: { id: Number(ADMIN), type: 'private' }, from: { id: Number(ADMIN) } } });
  }

  function finish(setupError?: string): ScenarioReport {
    report.grants = count(`entitlements WHERE status = 'active'`);
    const link = inviteLinkFor(U);
    if (report.grants) report.testEntitlement = link?.startsWith('https://t.me/+mock') ? `SIMULATED entitlement: mock invite ${link} (no real Telegram call)` : 'entitlement without a mock invite';
    report.actual = setupError ? 'SETUP_ERROR' : canonical(report.decisions, report.grants, untrustedSeen);
    if (setupError) log(`  ${setupError}`);
    const c = q<{ status: string; review_reason: string | null }>('SELECT status, review_reason FROM payment_claims ORDER BY created_at DESC LIMIT 1');
    if (c) Object.assign(report.claim, { status: c.status, reviewReason: c.review_reason });
    report.transcript = mockTelegram.calls
      .filter((m) => m.method === 'sendMessage' && [U, ADMIN].includes(String(m.params.chat_id)))
      .map((m) => {
        const kb = (m.params.reply_markup as { inline_keyboard?: { text: string }[][] } | undefined)?.inline_keyboard;
        return { to: String(m.params.chat_id) === U ? ('customer' as const) : ('admin' as const), text: String(m.params.text), ...(kb ? { buttons: kb.flat().map((b) => b.text) } : {}) };
      });
    report.durationMs = Math.round(performance.now() - started);
    return report;
  }
}

function pick(f: Record<string, unknown>) {
  const { provider, amountMinor, reference, status, payerSuffix, conflict, uncertain } = f;
  return Object.fromEntries(Object.entries({ provider, amountMinor, reference, status, payerSuffix, conflict, uncertain }).filter(([, v]) => v !== undefined));
}

export type { Env };

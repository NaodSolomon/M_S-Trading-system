// MC-MANUAL-CBE-VISUAL-REVIEW-031: a deterministic, FICTIONAL demo dataset for the manual CBE desk, built only through the real
// application logic (bot webhook, signed phone events, processor API, dashboard API, admin commands) on an in-memory database with
// mock Telegram and mocked Mistral. Never point this at staging or production: it has no database of its own beyond memory.
import { vi } from 'vitest';
import { app } from '../../../apps/worker/src/index.ts';
import { clock, type Env } from '../../../apps/worker/src/core.ts';
import { createLoginCode } from '../../../apps/worker/src/dashboard/auth.ts';
import { BUTTONS } from '../../../apps/worker/src/telegram/messages.ts';
import { processOutbox } from '../../../apps/worker/src/jobs/outbox.ts';
import { createPoller } from '../../../services/receipt-processor/poller.mjs';
// @ts-expect-error untyped .mjs
import { createRoutedReader } from '../../../services/receipt-processor/routed.mjs';
// @ts-expect-error untyped .mjs
import { createMistralOcr } from '../../../services/receipt-processor/mistral.mjs';
import { ADMIN, call, command, inviteLinkFor, joinRequest, lastButtons, lastReply, makeEnv, mockTelegram, startIn, T0, tap, webhook } from '../../helpers/env.ts';
import { pairDevice, sendEvents, type Device } from '../../helpers/device.ts';
import { cbeSms } from '../../fixtures/cbe-enrichment.ts';
import { CBE_MD, cbeAnn } from '../../fixtures/mistral-012.ts';

export const PEOPLE = { OWNER: '9310001', REV1: '9310002', REV2: '9310003', REV3: '9310004', SUPPORT: '9310005', VIEWER: '9310006' };
const TOKEN = 'synthetic-receipt-processor-token-0123456789';
export const DEMO_ENV: Partial<Env> = {
  DEMO_RESET_ON_START: 'false',
  ALLOW_SYNTHETIC_EVENTS: 'false',
  AUTO_MATCH_CBE_ENABLED: 'true',
  AUTO_MATCH_TELEBIRR_ENABLED: 'true',
  REFERENCE_REDEMPTION: 'true',
  MANUAL_APPROVAL_OVERRIDE: 'false',
  ALLOWED_TEMPLATES: 'cbe-receipt-v1,backend-sms-v1',
  RECEIVING_ACCOUNTS: 'cbe:2065,telebirr:8269',
  MERCHANT_SMS_SENDERS: 'CBE:cbe,127:telebirr',
  RECEIPT_PROCESSOR_TOKEN: TOKEN,
  INFLUENCER_2_NAME: 'Bertemios',
  PDF_RECEIPT_ENABLED: 'false',
  DASHBOARD_ROLES: `${PEOPLE.OWNER}:owner,${PEOPLE.REV1}:reviewer,${PEOPLE.REV2}:reviewer,${PEOPLE.REV3}:reviewer,${PEOPLE.SUPPORT}:support,${PEOPLE.VIEWER}:viewer`,
};
export type Lang = 'en' | 'am';
export type Funnel = 'kmoney' | 'bertemios' | 'direct';
export interface Entry { from: 'customer' | 'bot' | 'note'; text: string; buttons?: string[][]; at: number; kind?: string }

/** One demo world. All times are virtual (clock.now); `at` moves it. */
export class Demo {
  env!: Env;
  db!: ReturnType<typeof makeEnv>['db'];
  phone!: Device;
  log = new Map<string, Entry[]>();
  private seen = 0;
  private seq = 0;
  receiptPng: Uint8Array<ArrayBuffer> = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 3, 0, 0, 0, 6, 0]);
  q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => this.db.raw.prepare(sql).get(...a) as T;
  all = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => this.db.raw.prepare(sql).all(...a) as T[];
  n = (sql: string, ...a: (string | number)[]) => this.q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;

  boot(over: Partial<Env> = {}) {
    ({ env: this.env, db: this.db } = makeEnv({ ...DEMO_ENV, ...over }));
    this.seen = 0;
    this.log.clear();
    return this;
  }
  at(ms: number) {
    clock.now = () => ms;
  }
  async session(tgId: string) {
    const code = await createLoginCode(this.env.DB, tgId);
    const r = await app.request('/dashboard/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` }, this.env);
    return r.headers.get('set-cookie')!.split(';')[0]!;
  }
  dash = async (who: string, method: string, path: string, body?: unknown) => call(this.env, method, `/dashboard/api${path}`, body, await this.session(who));

  // ---- transcript capture: every bot output per chat, in order, with the customer's own actions between them ----
  collect() {
    const calls = mockTelegram.calls;
    for (; this.seen < calls.length; this.seen++) {
      const c = calls[this.seen]!;
      const chat = String(c.params.chat_id ?? '');
      if (!chat || !this.log.has(chat)) continue;
      const kb = (c.params.reply_markup as { inline_keyboard?: { text: string }[][] } | undefined)?.inline_keyboard;
      const buttons = kb?.map((row) => row.map((b) => b.text));
      if (c.method === 'sendMessage' || c.method === 'editMessageText') this.log.get(chat)!.push({ from: 'bot', text: String(c.params.text ?? ''), buttons, at: clock.now(), kind: c.method === 'editMessageText' ? 'edited' : undefined });
      else if (c.method === 'sendVideo' || c.method === 'sendDocument' || c.method === 'sendPhoto') this.log.get(chat)!.push({ from: 'bot', text: `[${c.method.slice(4).toLowerCase()}]${c.params.caption ? ' ' + String(c.params.caption) : ''}`, buttons, at: clock.now() });
    }
  }
  private me(u: string, text: string, kind?: string) {
    this.collect();
    this.log.get(u)?.push({ from: 'customer', text, at: clock.now(), kind });
  }
  note(u: string, text: string) {
    this.collect();
    this.log.get(u)?.push({ from: 'note', text, at: clock.now() });
  }
  async flush() {
    await processOutbox(this.env);
    this.collect();
  }
  async say(u: string, text: string) {
    this.me(u, text);
    await command(this.env, u, text);
    this.collect();
  }
  async tap(u: string, label: string) {
    this.me(u, label, 'tap');
    await tap(this.env, u, label);
    this.collect();
  }

  // ---- customer journeys -------------------------------------------------------------------------------------------
  async register(u: string, lang: Lang, funnel: Funnel) {
    this.log.set(u, []);
    this.me(u, funnel === 'kmoney' ? '/start ref_CREATOR (Kmoney affiliate link)' : '/start');
    await startIn(this.env, u, lang, funnel === 'kmoney' ? 'ref_CREATOR' : undefined);
    this.log.get(u)!.splice(-1, 0, { from: 'customer', text: lang === 'en' ? 'English' : 'አማርኛ', at: clock.now(), kind: 'tap' });
    await this.flush();
    await this.tap(u, BUTTONS.register[lang]);
    if (funnel !== 'kmoney') await this.tap(u, funnel === 'bertemios' ? 'Bertemios' : 'M_S Trading');
    await this.tap(u, BUTTONS.complete[lang]);
    await this.flush();
  }
  async chooseCbe(u: string, lang: Lang) {
    let labels = lastButtons(u).map(([l]) => l);
    if (labels.includes(BUTTONS.manual[lang]) || labels.includes(BUTTONS.cancel[lang])) return;
    if (!labels.includes(BUTTONS.receipt[lang]) && !labels.includes(BUTTONS.receipt_again[lang]) && labels.includes(BUTTONS.menu[lang])) {
      await this.tap(u, BUTTONS.menu[lang]);
      labels = lastButtons(u).map(([l]) => l);
    }
    await this.tap(u, [BUTTONS.receipt[lang], BUTTONS.receipt_again[lang]].find((l) => labels.includes(l)) ?? BUTTONS.receipt[lang]);
    await this.tap(u, 'CBE');
  }
  async typeRef(u: string, lang: Lang, ref: string) {
    await this.chooseCbe(u, lang);
    await this.say(u, ref);
    await this.flush();
  }
  async screenshot(u: string, lang: Lang, ref: string) {
    if (!this.n(`receipt_jobs WHERE status = 'queued'`)) await call(this.env, 'POST', '/receipts/jobs/lease', undefined, undefined, { authorization: `Bearer ${TOKEN}` }); // the processor is up
    await this.chooseCbe(u, lang);
    const id = `f031-${++this.seq}`;
    mockTelegram.files.set(id, this.receiptPng);
    this.me(u, '[photo: fictional CBE receipt screenshot]');
    await webhook(this.env, { message: { photo: [{ file_id: id, file_unique_id: id, file_size: this.receiptPng.length, width: 900, height: 1400 }], chat: { id: Number(u), type: 'private' }, from: { id: Number(u) } } });
    await this.flush();
    // The receipt processor reads it with Mistral (MOCKED: a fictional CBE receipt with this reference).
    const md = CBE_MD.replace(/FT26SYN0001A/g, ref);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ model: 'mistral-ocr-4-1', pages: [{ index: 0, markdown: md }], usage_info: { pages_processed: 1 }, document_annotation: JSON.stringify(cbeAnn({ reference: ref, reference_visible_text: ref })) }), { status: 200 }));
    const now = () => clock.now();
    const managed = createMistralOcr({ apiKey: 'test-mistral-key-NOT-REAL-0123456789', now, sleep: async () => {}, fetchImpl });
    const reader = createRoutedReader({ local: { read: async () => ({ ok: false, error: 'unreadable' }), close: async () => {} }, managed, now });
    const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } }, this.env) as Promise<Response>;
    await createPoller({ api, reader, now, sleep: async () => {}, once: true }).run();
    await this.flush();
  }
  async status(u: string, lang: Lang) {
    const labels = lastButtons(u).map(([l]) => l);
    if (!labels.includes(BUTTONS.status[lang]) && labels.includes(BUTTONS.menu[lang])) await this.tap(u, BUTTONS.menu[lang]);
    if (lastButtons(u).some(([l]) => l === BUTTONS.status[lang])) await this.tap(u, BUTTONS.status[lang]);
    else this.note(u, `No "${BUTTONS.status[lang]}" button was offered at this point (buttons: ${lastButtons(u).map(([l]) => l).join(', ') || 'none'}).`);
  }
  async join(u: string) {
    const link = inviteLinkFor(u);
    if (!link) return this.note(u, 'No invitation link was sent.');
    this.me(u, `[asks to join the private group with the invitation link]`);
    const before = mockTelegram.calls.length;
    await joinRequest(this.env, u, link);
    await this.flush();
    const approved = mockTelegram.calls.slice(before).some((c) => c.method === 'approveChatJoinRequest' && String(c.params.user_id) === u);
    this.note(u, approved ? 'The bot approved the join request (approveChatJoinRequest, mock Telegram): the customer is admitted to the private group.' : 'The join request was not approved (see above).');
  }

  // ---- merchant phone ----------------------------------------------------------------------------------------------
  async sms(token: string, amount = '3,000.00', occurredMsAgo = 5_000) {
    await sendEvents(this.env, this.phone, [{ eventId: `sms-031-${++this.seq}`, type: 'sms_raw', sender: 'CBE', occurredAt: new Date(clock.now() - occurredMsAgo).toISOString(), body: cbeSms({ amount, token }) }]);
    return this.q<{ id: string }>(`SELECT id FROM sms_candidates WHERE provider = 'cbe' ORDER BY rowid DESC LIMIT 1`).id;
  }
  /** The customer's own frozen fee as the bank SMS prints it, e.g. "3,150.00". */
  priceOf(u: string) {
    const p = this.q<{ price_minor: number }>(`SELECT e.price_minor FROM enrollments e JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = ? ORDER BY e.rowid DESC LIMIT 1`, u).price_minor;
    return (p / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
  }
  claimOf(u: string) {
    return this.q<{ id: string; status: string; reference_norm: string }>(
      `SELECT p.id, p.status, p.reference_norm FROM payment_claims p JOIN enrollments e ON e.id = p.enrollment_id JOIN participants pa ON pa.id = e.participant_id WHERE pa.telegram_user_id = ? ORDER BY p.rowid DESC LIMIT 1`, u);
  }
  // ---- reviewer actions through the dashboard API (the same routes the page uses) ----------------------------------------
  async take(who: string, claimId: string) {
    return this.dash(who, 'POST', `/cbe/claims/${claimId}/lease`, { action: 'take' });
  }
  async decide(who: string, claimId: string, code: string) {
    await this.take(who, claimId);
    const r = await this.dash(who, 'POST', `/cbe/claims/${claimId}/decision`, { code, sourceHealthy: code === 'payment_not_found' ? true : undefined, note: 'demo decision' });
    await this.flush();
    return r;
  }
  async verify(who: string, u: string, smsId: string, ref: string) {
    const c = this.claimOf(u);
    await this.take(who, c.id);
    await this.dash(who, 'POST', `/cbe/sms/${smsId}/reserve`, { claimId: c.id, action: 'reserve' });
    const r = await this.dash(who, 'POST', `/cbe/claims/${c.id}/verify`, { smsCandidateId: smsId, reference: ref, currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', amount: this.priceOf(u), transactionAt: new Date(clock.now() - 5_000).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true });
    await this.flush();
    if (r.status !== 200) this.failures.push(`verify ${u}: ${r.status} ${JSON.stringify(r.json)}`);
    return r;
  }
  failures: string[] = [];
  lastReply = lastReply;
}

export const ft = (tag: string) => `FT${tag.padEnd(10, 'X').slice(0, 10)}`; // FT + 10 letters/digits
export const tok = (tag: string) => `v2-DEMO031${tag}`;
export const MIN = 60_000;
export const HOUR = 3_600_000;
/** The demo's "now". Everything else is placed relative to it. */
export const NOW = T0 + 2 * 24 * HOUR; // the test campaign opens around T0: the oldest (26 h) cases must fall inside it

/** Scenario customers: id per scenario and language. */
export const cust = (scenario: number, lang: Lang) => `7931${lang === 'en' ? 1 : 2}${String(scenario).padStart(2, '0')}000`;
export const refFor = (scenario: number, lang: Lang) => ft(`31${lang === 'en' ? 'E' : 'A'}${String(scenario).padStart(2, '0')}MCB`);

export interface SeedOptions {
  /** Leave the English decision cases open, so a reviewer can decide them in the browser (the visual capture does). */
  leaveEnglishOpen?: boolean;
}
export interface Seeded {
  openForUi: Record<string, { u: string; claimId: string; ref: string; smsId?: string }>;
  smsIds: { expired: string[]; disputed: string[]; consumed: string[]; available: string[]; reserved: string[] };
  holdByRev2: string; // a claim another reviewer holds
  escalate: string;
  release: string;
  rivalOf: { u: string; claimId: string; ref: string; usedSms: string };
}

/**
 * The dataset: 60 enrollments (all three funnels, English and Amharic), 80 CBE merchant SMS, manual CBE ON, cases aged 2, 5, 15 minutes
 * and over 24 hours, every decision and rejection, reopened and corrected cases, verified customers with invitations and group admission,
 * available, reserved, consumed, disputed and expired SMS, and a second merchant phone without recent contact.
 */
export async function seedDemo(d: Demo, o: SeedOptions = {}): Promise<Seeded> {
  const { OWNER, REV1, REV2, REV3 } = PEOPLE;
  const langs: Lang[] = ['en', 'am'];
  const funnels: Funnel[] = ['kmoney', 'bertemios', 'direct'];
  // 31 days ago: phones paired, 15 SMS whose raw text has since expired (024: 30-day limit).
  d.at(NOW - 31 * 24 * HOUR);
  d.phone = await pairDevice(d.env);
  await pairDevice(d.env); // a second merchant phone that never reports again: "no recent contact"
  await command(d.env, ADMIN, '/paircode'); // (unused code, harmless)
  const expired: string[] = [];
  for (let i = 0; i < 15; i++) expired.push(await d.sms(tok(`EXP${String(i).padStart(3, '0')}`), i % 3 ? '3,000.00' : '2,850.00'));
  d.at(NOW - 26 * HOUR);
  expect200(await d.dash(OWNER, 'POST', '/cbe/mode', { manual: true }));

  // 25-26 h ago: C15 (rejected "not found", reopened after 24 h) and C05 (still waiting, over 24 h).
  for (const lang of langs) {
    await d.register(cust(15, lang), lang, 'direct');
    await d.typeRef(cust(15, lang), lang, refFor(15, lang));
    await d.decide(REV1, d.claimOf(cust(15, lang)).id, 'payment_not_found');
    await d.register(cust(5, lang), lang, lang === 'en' ? 'kmoney' : 'bertemios');
    await d.typeRef(cust(5, lang), lang, refFor(5, lang));
  }
  // Queue fillers at 25 h, 16 min, 6 min, 3 min: high and critical priorities, waiting evidence.
  const fillers: string[] = [];
  const ages = [25 * HOUR, 25 * HOUR, 16 * MIN, 16 * MIN, 16 * MIN, 6 * MIN, 6 * MIN, 6 * MIN, 3 * MIN, 3 * MIN, 3 * MIN, 3 * MIN];
  for (const [i, age] of ages.entries()) {
    d.at(NOW - age);
    const u = `79319${String(i).padStart(2, '0')}000`;
    const lang = langs[i % 2]!;
    await d.register(u, lang, funnels[i % 3]!);
    await d.typeRef(u, lang, ft(`31Q${String(i).padStart(2, '0')}WAIT`));
    fillers.push(u);
  }
  d.at(NOW - 25 * HOUR + 2 * MIN);
  for (const lang of langs) {
    d.note(cust(15, lang), 'More than 24 hours later, the customer submits the reference again.');
  }
  d.at(NOW - 2 * MIN);
  for (const lang of langs) await d.typeRef(cust(15, lang), lang, refFor(15, lang)); // eligible: reopened, original queue time kept

  // Now (minus a minute): the scenario customers.
  d.at(NOW - 60_000);
  for (const lang of langs) {
    const f = (i: number) => funnels[(i + (lang === 'am' ? 1 : 0)) % 3]!;
    // C01 payment information and CBE instructions (no claim yet).
    await d.register(cust(1, lang), lang, f(1));
    await d.tap(cust(1, lang), BUTTONS.payinfo[lang]);
    await d.chooseCbe(cust(1, lang), lang);
    // C02 screenshot; C03 typed reference (awaiting review; C16 status inquiry on C03).
    await d.register(cust(2, lang), lang, f(2));
    await d.screenshot(cust(2, lang), lang, refFor(2, lang));
    await d.register(cust(3, lang), lang, f(3));
    await d.typeRef(cust(3, lang), lang, refFor(3, lang));
    await d.status(cust(3, lang), lang);
    // C06 approved (merchant SMS arrives; reviewer verifies; invitation; group admission). C08-C13 decisions.
    for (const s of [6, 8, 9, 10, 11, 12, 13]) {
      await d.register(cust(s, lang), lang, f(s));
      await d.typeRef(cust(s, lang), lang, refFor(s, lang));
    }
  }
  // C05: status inquiry after more than 24 hours of waiting.
  for (const lang of langs) await d.status(cust(5, lang), lang);

  // Merchant evidence: SMS for C06 (both), for verified fillers, and a stock of available SMS.
  d.at(NOW - 30_000);
  const sms06 = { en: await d.sms(tok('C06EN0'), d.priceOf(cust(6, 'en'))), am: await d.sms(tok('C06AM0'), d.priceOf(cust(6, 'am'))) };
  const available: string[] = [];
  for (let i = 0; i < 20; i++) available.push(await d.sms(tok(`AV${String(i).padStart(3, '0')}`), ['3,000.00', '3,000.00', '2,700.00', '3,300.00', '1,500.00'][i % 5]!, (i + 1) * 40_000));

  // 23 paid customers: registered, merchant SMS, verified by a reviewer, invited; two thirds joined the group.
  const consumed: string[] = [];
  for (let i = 0; i < 23; i++) {
    const u = `79318${String(i).padStart(2, '0')}000`;
    const lang = langs[i % 2]!;
    d.at(NOW - (90 - i) * MIN);
    await d.register(u, lang, funnels[i % 3]!);
    const ref = ft(`31P${String(i).padStart(2, '0')}PAID`);
    await d.typeRef(u, lang, ref);
    const smsId = await d.sms(tok(`PD${String(i).padStart(3, '0')}`), d.priceOf(u));
    await d.verify([REV1, REV2, REV3][i % 3]!, u, smsId, ref);
    consumed.push(smsId);
    if (i % 3) await d.join(u);
  }
  // A rival: another customer types the reference already verified for paid customer 0 (duplicate-transaction case).
  d.at(NOW - 45_000);
  const rival = '7931700000';
  await d.register(rival, 'en', 'direct');
  const rivalRef = ft('31P00PAID');
  await d.typeRef(rival, 'en', rivalRef);

  // Disputed: three SMS an admin marked invalid (/sms_reject).
  d.at(NOW - 20_000);
  const disputed: string[] = [];
  for (let i = 0; i < 3; i++) {
    const id = await d.sms(tok(`DS${String(i).padStart(3, '0')}`));
    await command(d.env, ADMIN, `/sms_reject ${id} demo: duplicate notification from the bank`);
    disputed.push(id);
  }
  // Fill to 80 merchant SMS with more available ones (various amounts).
  while (d.n(`sms_candidates WHERE provider = 'cbe'`) < 78) available.push(await d.sms(tok(`AX${String(available.length).padStart(3, '0')}`), '3,000.00', 15 * MIN));

  d.at(NOW);
  // Reserved: two reviewers each hold a case and reserve an SMS for it.
  const reserved: string[] = [];
  for (const [who, u] of [[REV2, fillers[8]!], [REV3, fillers[9]!]] as const) {
    const c = d.claimOf(u);
    await d.take(who, c.id);
    const sid = await d.sms(tok(`RS${who.slice(-1)}0`));
    expect200(await d.dash(who, 'POST', `/cbe/sms/${sid}/reserve`, { claimId: c.id, action: 'reserve' }));
    reserved.push(sid);
  }

  // Decisions. Amharic always here; English here too unless the capture decides them in the browser.
  const decisions: [number, string][] = [[8, 'insufficient_amount'], [9, 'transaction_already_used'], [10, 'payment_not_found'], [11, 'wrong_receiving_account'], [12, 'failed_payment'], [13, 'resubmission_requested']];
  const openForUi: Seeded['openForUi'] = {};
  for (const lang of langs) {
    if (lang === 'en' && o.leaveEnglishOpen) {
      for (const [s] of decisions) openForUi[`C${s}`] = { u: cust(s, lang), claimId: d.claimOf(cust(s, lang)).id, ref: refFor(s, lang) };
      openForUi.C6 = { u: cust(6, lang), claimId: d.claimOf(cust(6, lang)).id, ref: refFor(6, lang), smsId: sms06.en };
      continue;
    }
    for (const [s, code] of decisions) await d.decide(REV1, d.claimOf(cust(s, lang)).id, code);
    await d.verify(REV1, cust(6, lang), sms06[lang], refFor(6, lang));
    await d.join(cust(6, lang));
  }
  if (!o.leaveEnglishOpen) await finishCustomerFollowUps(d, ['en', 'am']);
  else await finishCustomerFollowUps(d, ['am']);
  return {
    openForUi,
    smsIds: { expired, disputed, consumed, available, reserved },
    holdByRev2: d.claimOf(fillers[8]!).id,
    escalate: d.claimOf(fillers[0]!).id,
    release: d.claimOf(fillers[5]!).id,
    rivalOf: { u: rival, claimId: d.claimOf(rival).id, ref: rivalRef, usedSms: consumed[0]! },
  };
}
/** After the decisions: C10 retries within 24 h (told to wait), C13/C14 sends the corrected reference (reopened at once). */
export async function finishCustomerFollowUps(d: Demo, langs: Lang[]) {
  for (const lang of langs) {
    await d.typeRef(cust(10, lang), lang, refFor(10, lang));
    await d.typeRef(cust(13, lang), lang, ft(`31${lang === 'en' ? 'E' : 'A'}14FIXD`));
    await d.status(cust(13, lang), lang);
  }
}
function expect200(r: { status: number; json?: unknown }) {
  if (r.status !== 200) throw new Error(`demo seed: expected 200, got ${r.status} ${JSON.stringify(r.json)}`);
}

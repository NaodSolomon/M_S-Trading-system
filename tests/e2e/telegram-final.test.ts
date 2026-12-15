// MC-TELEGRAM-FINAL-001 (TG-WO-001..016): command consolidation, About in the saved language, flow-aware /status and
// /help, Continue/Cancel, long-message delivery, presentation mode isolation. Mock transport; live-mode cases use a
// stubbed fetch, so nothing reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, missingConfig, type Env } from '../../apps/worker/src/core.ts';
import { aboutText, customerCommands, sendReply } from '../../apps/worker/src/telegram/customer.ts';
import { ABOUT } from '../../apps/worker/src/telegram/about.ts';
import { BUTTONS, t } from '../../apps/worker/src/telegram/messages.ts';
import { ADMIN, clock, command, enroll, lastButtons, lastReply, makeEnv, mockTelegram, startIn, tap, T0, webhook } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
beforeEach(() => ({ env, db } = makeEnv({ PAYMENT_INSTRUCTIONS: 'Pay to the SYNTHETIC test account.' })));
afterEach(() => vi.unstubAllGlobals());

const U = '7900000001';
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const n = (sql: string, ...a: (string | number)[]) => q<{ n: number }>(`SELECT count(*) n FROM ${sql}`, ...a).n;
const labels = (u = U) => lastButtons(u).map(([l]) => l);
const flow = (u = U) => q<{ step: string; nonce: string; expires_at: string } | undefined>('SELECT step, nonce, expires_at FROM bot_flows WHERE telegram_user_id = ?', u);
const say = (from: string, text: string) => webhook(env, { message: { text, chat: { id: Number(from), type: 'private' }, from: { id: Number(from) } } });

/** Started in a language, answered M_S Trading (3,300 ETB), registered. */
async function registered(l: 'en' | 'am' = 'en', u = U) {
  await startIn(env, u, l);
  await tap(env, u, 'M_S Trading');
  await tap(env, u, BUTTONS.register[l]);
}

describe('command inventory (TG-WO-012)', () => {
  it('keeps every existing customer command and adds /about; /start, /status and /help are the public three', () => {
    expect(Object.keys(customerCommands).sort()).toEqual(['about', 'access', 'cancel', 'help', 'language', 'link', 'masterclass', 'pay', 'payment', 'register', 'start', 'status', 'support'].sort());
  });

  it('/health and /dashboard are for authorized accounts only; a customer gets the ordinary not-understood answer', async () => {
    await command(env, U, '/health');
    expect(lastReply(U)).toBe(t('en', 'not_understood'));
    expect(q(`SELECT action FROM audit_log WHERE actor = ? ORDER BY rowid DESC LIMIT 1`, `tg:${U}`)).toEqual({ action: 'admin_denied' });
    await command(env, U, '/dashboard');
    expect(lastReply(U)).toBe(t('en', 'not_understood'));
    await command(env, ADMIN, '/health');
    expect(lastReply(ADMIN)).toMatch(/^Database: OK/);
    expect(lastReply(ADMIN)).toContain('Presentation: qa');
    await command(env, ADMIN, '/help');
    expect(lastReply(ADMIN)).toContain('/about (or /masterclass): about the masterclass');
  });
});

describe('About (TG-WO-001..004)', () => {
  it('/about, /masterclass and the About button give the same text with the same next steps', async () => {
    await startIn(env, U, 'en');
    await command(env, U, '/about');
    const text = lastReply(U);
    expect(text).toMatch(/^<b>✨ 2027 The Elite Circle Masterclass<\/b>/); // the founder's English copy
    expect(labels()).toEqual(['Register Now', 'Main Menu']);
    await command(env, U, '/masterclass');
    expect(lastReply(U)).toBe(text);
    await command(env, U, '/help');
    await tap(env, U, 'About the Masterclass');
    expect(lastReply(U)).toBe(text);
  });

  it('follows the saved application language for the buttons; an enrolled customer gets My Enrollment instead of Register', async () => {
    await registered('am');
    await command(env, U, '/about');
    expect(labels()).toEqual(['የእኔ ምዝገባ', 'ዋና ማውጫ']);
    await tap(env, U, 'የእኔ ምዝገባ');
    expect(lastReply(U)).toContain('ምዝገባዎ የክፍያ ማረጋገጫ በመጠባበቅ ላይ ነው።');
  });

  it('without a saved language, the language comes first and the About text follows in it', async () => {
    await command(env, U, '/about');
    expect(lastButtons(U)).toEqual([['አማርኛ', 'l:am:a'], ['English', 'l:en:a']]);
    await tap(env, U, 'አማርኛ');
    expect(lastReply(U)).toMatch(/^<b>✨2027 The Elite Circle Masterclass<\/b>/);
    expect(labels()).toEqual(['አሁን ይመዝገቡ', 'ዋና ማውጫ']);
    expect(q('SELECT language FROM participants')).toEqual({ language: 'am' });
  });
});

describe('About in the saved language, delivered whole (MC-DEMO-FASTTRACK-001 A1)', () => {
  const sentTo = (u: string) => mockTelegram.calls.filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u);
  for (const l of ['en', 'am'] as const) {
    it(`${l}: /about, /masterclass and the button all deliver the complete ${l} master copy`, async () => {
      expect(ABOUT.en).not.toBeNull(); // the founder's English copy is supplied
      await startIn(env, U, l);
      for (const go of [() => command(env, U, '/about'), () => command(env, U, '/masterclass'), async () => (await command(env, U, '/help'), tap(env, U, BUTTONS.about[l]))]) {
        const from = sentTo(U).length;
        await go();
        const sent = sentTo(U).slice(from);
        const parts = sent.slice(sent.findIndex((c) => String(c.params.text).startsWith('<b>✨'))); // after the /help menu, if any
        expect(parts.map((c) => String(c.params.text)).join('').replace(/\s/g, '')).toBe(aboutText(l).replace(/\s/g, '')); // complete, in order
        expect(parts.at(-1)?.params.reply_markup).toBeDefined(); // buttons under the last part
        expect(aboutText(l).includes('Key Highlights of the Master Class')).toBe(l === 'en'); // English for English, Amharic for Amharic
      }
    });
  }
});

describe('long replies are split, never cut (TG-WO-004, TG-WO-015)', () => {
  const long = Array.from({ length: 9 }, (_, i) => `<b>${i + 1}</b> ${'ሀ'.repeat(700)} 💵 &amp;`).join('\n\n');
  const markup = { inline_keyboard: [[{ text: 'Register Now', callback_data: 'n:register' }]] };

  it('sends every part in order with the buttons only under the last one', async () => {
    await sendReply(env, U, { text: long, parse_mode: 'HTML', reply_markup: markup });
    const sent = mockTelegram.calls.filter((c) => c.method === 'sendMessage');
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.map((c) => c.params.text).join('\n\n')).toBe(long);
    expect(sent.map((c) => c.params.reply_markup === undefined)).toEqual([...sent.slice(1).map(() => true), false]);
    for (const c of sent) expect(c.params.parse_mode).toBe('HTML');
  });

  it('a failed part stops the rest (no gap, no reordering) and reports the failure', async () => {
    let i = 0;
    mockTelegram.fail = (m) => (m === 'sendMessage' && ++i === 2 ? new Error('network') : undefined);
    await expect(sendReply(env, U, { text: long, parse_mode: 'HTML', reply_markup: markup })).rejects.toThrow('network');
    const sent = mockTelegram.calls.filter((c) => c.method === 'sendMessage');
    expect(sent).toHaveLength(2); // part 1 delivered, part 2 failed, part 3+ never sent out of order
  });

  it('plain-text replies (admin) are split too and keep their characters unescaped', async () => {
    const text = Array.from({ length: 6 }, (_, i) => `line ${i} <tag> & ${'x'.repeat(900)}`).join('\n');
    await sendReply(env, ADMIN, text);
    const sent = mockTelegram.calls.filter((c) => c.method === 'sendMessage');
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.map((c) => c.params.text).join('\n')).toBe(text);
    expect(sent.every((c) => c.params.parse_mode === undefined)).toBe(true);
  });
});

describe('/status covers the payment steps without changing them (TG-WO-007)', () => {
  it('account selection, receipt and reference steps: read-only status, Continue restores the step, Cancel ends it', async () => {
    await registered();
    await tap(env, U, 'Submit Receipt');
    expect(lastReply(U)).toBe(t('en', 'choose_provider'));
    const before = flow();
    await command(env, U, '/status');
    expect(lastReply(U)).toBe(t('en', 'status_step_account'));
    expect(labels()).toEqual(['Continue', 'Cancel', 'Main Menu']);
    expect(flow()).toEqual(before); // nonce and expiry untouched by /status
    await tap(env, U, 'Continue');
    expect(lastReply(U)).toBe(t('en', 'choose_provider'));
    await tap(env, U, 'CBE');
    await command(env, U, '/status');
    expect(lastReply(U)).toBe(t('en', 'status_step_receipt'));
    await tap(env, U, 'Continue');
    await tap(env, U, 'Enter Reference Manually');
    await command(env, U, '/status');
    expect(lastReply(U)).toBe(t('en', 'status_step_reference'));
    db.raw.prepare(`UPDATE bot_flows SET step = 'claim_processing'`).run();
    await command(env, U, '/status');
    expect(lastReply(U)).toBe(t('en', 'still_reading'));
    expect(labels()).toEqual(['Check Status', 'Cancel']);
    await tap(env, U, 'Cancel');
    expect(lastReply(U)).toBe(t('en', 'cancelled'));
    expect(flow()).toBeUndefined();
    expect(n('enrollments')).toBe(1); // cancelling a step never touches the enrollment
    await command(env, U, '/status');
    expect(lastReply(U)).toContain('Your enrollment is pending payment verification.');
  });

  it('a submitted reference shows EN-24/EN-26, never "verified"; the open claim wins over any step', async () => {
    await registered();
    await tap(env, U, 'Submit Receipt');
    await tap(env, U, 'CBE');
    await say(U, 'FT26TEST0001');
    expect(lastReply(U)).toBe(t('en', 'claim_received'));
    await command(env, U, '/status');
    expect(lastReply(U)).toBe(t('en', 'status_awaiting_credit'));
    expect(lastReply(U)).not.toMatch(/has been verified/i);
    expect(n(`payment_claims WHERE status = 'pending'`)).toBe(1);
    await tap(env, U, 'Check Status'); // repeated checks create nothing
    expect(n('payment_claims')).toBe(1);
  });

  it('an expired step is not restored: /status and /start show the enrollment, Continue does not revive it', async () => {
    await registered();
    await tap(env, U, 'Submit Receipt');
    clock.now = () => T0 + 31 * 60_000;
    await command(env, U, '/status');
    expect(lastReply(U)).toContain('Your registration has been completed.');
    await command(env, U, '/start');
    expect(lastReply(U)).toContain('Your registration has been completed.');
    expect(labels()).not.toContain('Continue');
  });

  it('a returning customer with an unfinished step gets it back from /start (Continue), in the saved language', async () => {
    await registered('am');
    await tap(env, U, BUTTONS.receipt.am);
    await tap(env, U, 'telebirr');
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('am', 'status_step_receipt'));
    await tap(env, U, 'ቀጥል');
    expect(lastReply(U)).toBe(t('am', 'send_receipt'));
    expect(flow()?.step).toBe('claim_receipt');
  });

  it('repeated /start and Register never create a second enrollment or change the fee', async () => {
    await registered();
    for (let i = 0; i < 3; i++) {
      await command(env, U, '/start');
      await command(env, U, '/register');
    }
    expect(n('enrollments')).toBe(1);
    expect(q('SELECT price_minor FROM enrollments')).toEqual({ price_minor: 330000 });
  });
});

describe('/help adapts to the customer (TG-WO-008, TG-WO-009)', () => {
  it('new, paying, mid-step and with a language change during the step', async () => {
    await startIn(env, U, 'en');
    await command(env, U, '/help');
    expect(labels()).toEqual(['Register Now', 'About the Masterclass', 'Contact Support', 'Change Language']);
    await say(U, 'hi'); // unanswered question: asked again, with fresh answer buttons
    await tap(env, U, 'M_S Trading');
    await tap(env, U, 'Register Now');
    await command(env, U, '/help');
    expect(labels()).toEqual(['Submit Receipt', 'Check Status', 'Payment Information', 'About the Masterclass', 'Contact Support', 'Change Language']);
    await tap(env, U, 'Submit Receipt');
    await tap(env, U, 'CBE');
    await command(env, U, '/help');
    expect(labels()).toEqual(['Continue', 'Cancel', 'Check Status', 'Payment Information', 'About the Masterclass', 'Contact Support', 'Change Language']);
    const before = flow();
    await tap(env, U, 'About the Masterclass'); // course information mid-step leaves the payment step exactly as it was
    expect(lastReply(U)).toBe(aboutText('en'));
    expect(flow()).toEqual(before);
    await command(env, U, '/help');
    await tap(env, U, 'Change Language');
    await tap(env, U, 'አማርኛ');
    expect(lastReply(U)).toBe(`${t('am', 'language_updated')}\n\n${t('am', 'send_receipt')}`);
    expect(flow()?.step).toBe('claim_receipt'); // the step and receiving account survive the language change
    await command(env, U, '/help');
    expect(labels()[0]).toBe('ቀጥል');
    await tap(env, U, 'ቀጥል');
    expect(lastReply(U)).toBe(t('am', 'send_receipt'));
  });

  it('community access only with an active entitlement: verified yes; paid-without-entitlement, revoked and refunded no', async () => {
    const e = await enroll(env, U);
    const id = String(e.json.enrollmentId);
    db.raw.prepare(`UPDATE participants SET language = 'en' WHERE telegram_user_id = ?`).run(U);
    db.raw.prepare(`UPDATE enrollments SET status = 'paid' WHERE id = ?`).run(id);
    const noAccess = ['Check Status', 'About the Masterclass', 'Contact Support', 'Change Language'];
    await command(env, U, '/help');
    expect(labels()).toEqual(noAccess); // paid but no entitlement row yet
    db.raw.prepare(`INSERT INTO entitlements (id, enrollment_id, participant_id, created_at) SELECT 't1', id, participant_id, created_at FROM enrollments WHERE id = ?`).run(id);
    await command(env, U, '/help');
    expect(labels()).toEqual(['Check Status', 'Community Access', 'About the Masterclass', 'Contact Support', 'Change Language']);
    await tap(env, U, 'About the Masterclass');
    expect(labels()).toEqual(['My Enrollment', 'Main Menu']);
    db.raw.prepare(`UPDATE entitlements SET status = 'revoked'`).run();
    await command(env, U, '/help');
    expect(labels()).toEqual(noAccess);
    db.raw.prepare(`UPDATE entitlements SET status = 'active'`).run();
    db.raw.prepare(`UPDATE enrollments SET status = 'refunded' WHERE id = ?`).run(id);
    await command(env, U, '/help');
    expect(labels()).toEqual(noAccess);
  });
});

describe('support keeps the customer in place (TG-WO-014)', () => {
  it('disabled with no contact: the official-channel fallback; never the Grade 12 username from the About copy', async () => {
    await startIn(env, U, 'en');
    await command(env, U, '/support');
    expect(lastReply(U)).toBe(t('en', 'support_fallback'));
    expect(lastReply(U)).not.toContain('@M_STRADING_MASTERCLASS');
  });

  it('enabled: a support message mid-step is sent and the payment step is shown again, unchanged', async () => {
    ({ env, db } = makeEnv({ SUPPORT_TICKETS_ENABLED: 'true' }));
    await registered();
    await tap(env, U, 'Submit Receipt');
    await tap(env, U, 'CBE');
    await command(env, U, '/support');
    await say(U, 'I paid but the screenshot is blurry');
    expect(lastReply(U)).toBe(`${t('en', 'support_sent')}\n\n${t('en', 'send_receipt')}`);
    expect(flow()?.step).toBe('claim_receipt');
  });
});

describe('presentation mode is wording only (TG-WO-010, TG-WO-011)', () => {
  const LIST = `${U},${ADMIN}`;
  const live = (o: Partial<Env>) => makeEnv({ ENVIRONMENT: 'test', TELEGRAM_MODE: 'live', TELEGRAM_TEST_USER_IDS: LIST, PAYMENT_FLOW_ENABLED: 'false', ALLOW_SYNTHETIC_EVENTS: 'false', ...o });
  let sent: string[];
  beforeEach(() => {
    sent = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(String(JSON.parse(String(init.body)).text ?? ''));
      return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
    });
  });

  it('demo: the restricted-demonstration disclosure once at /start instead of the QA notice; nowhere else', async () => {
    ({ env, db } = live({ PRESENTATION_MODE: 'demo' }));
    await command(env, U, '/start');
    expect(sent[0]).toMatch(/^RESTRICTED DEMONSTRATION: real enrollment and payments are not available/);
    expect(sent[0]).toContain(t('am', 'demo_notice'));
    expect(sent[0]).not.toMatch(/TEST BOT|synthetic/i);
    await command(env, U, '/help');
    expect(sent[1]).not.toMatch(/DEMONSTRATION|TEST BOT/);
  });

  it('qa (default and any unknown value): the internal QA notice stays as it was', async () => {
    for (const PRESENTATION_MODE of [undefined, 'qa', 'Demo', 'production']) {
      sent = [];
      ({ env, db } = live({ PRESENTATION_MODE }));
      await command(env, U, '/start');
      expect(sent[0]).toMatch(/^TEST BOT: synthetic testing only/);
      expect(config(env).presentation).toBe('qa');
    }
    expect(missingConfig(env)).toContain('PRESENTATION_MODE=production is not supported (qa or demo): internal QA wording is used');
  });

  it('enables nothing: every gate, flag and permission is identical in qa and demo', () => {
    const { presentation: qa, ...qaRest } = config(live({}).env);
    const { presentation: demo, ...demoRest } = config(live({ PRESENTATION_MODE: 'demo' }).env);
    expect([qa, demo]).toEqual(['qa', 'demo']);
    expect(demoRest).toEqual(qaRest);
    expect(demoRest.paymentFlow).toBe(false);
    expect(demoRest.autoMatchEnv).toEqual({ cbe: false, telebirr: false });
    expect(demoRest.allowSynthetic).toBe(false);
  });

  it('demo does not open the gate: strangers and a missing or malformed list are still refused', async () => {
    ({ env, db } = live({ PRESENTATION_MODE: 'demo' }));
    expect((await command(env, '7999999999', '/start')).json).toEqual({ ok: true, refused: true });
    for (const TELEGRAM_TEST_USER_IDS of [undefined, '', 'abc']) {
      ({ env, db } = live({ PRESENTATION_MODE: 'demo', TELEGRAM_TEST_USER_IDS }));
      expect((await command(env, U, '/start')).json).toEqual({ ok: true, refused: true });
    }
    expect(sent).toEqual([]);
  });

  it('production never shows a notice, whatever PRESENTATION_MODE says (and reports it as ignored)', async () => {
    ({ env, db } = makeEnv({ ENVIRONMENT: 'production', TELEGRAM_MODE: 'live', PRESENTATION_MODE: 'demo', TELEGRAM_TEST_USER_IDS: undefined, ALLOW_SYNTHETIC_EVENTS: 'false' }));
    await command(env, U, '/start');
    expect(sent[0]).toBe(t('en', 'welcome_language'));
    expect(config(env).presentation).toBe('production');
    expect(missingConfig(env)).toContain('PRESENTATION_MODE is ignored in production');
  });

  it('mock transport (local and automated QA) shows no notice at all', async () => {
    await command(env, U, '/start');
    expect(lastReply(U)).toBe(t('en', 'welcome_language'));
  });
});

// MC-FINAL-VIDEO-004: the introduction video during registration and About (a Telegram file id; nothing is uploaded or
// downloaded), its failure handling, duplicate protection, and the unchanged financial and authorization controls.
import { beforeEach, describe, expect, it } from 'vitest';
import { clock, type Env } from '../../apps/worker/src/core.ts';
import { TelegramApiError } from '../../apps/worker/src/telegram/client.ts';
import { aboutText } from '../../apps/worker/src/telegram/customer.ts';
import { t } from '../../apps/worker/src/telegram/messages.ts';
import { command, lastReply, makeEnv, mockTelegram, press, startIn, T0, tap } from '../helpers/env.ts';

let env: Env;
let db: ReturnType<typeof makeEnv>['db'];
const FILE_ID = 'BAACAgIAAxkBAAIBsample_intro_video_id';
const q = <T = Record<string, unknown>>(sql: string, ...a: (string | number)[]) => db.raw.prepare(sql).get(...a) as T;
const make = (o: Partial<Env> = {}) => ({ env, db } = makeEnv({ INFLUENCER_2_NAME: 'Bertemios', PAYMENT_FLOW_ENABLED: 'false', MASTERCLASS_VIDEO_FILE_ID: FILE_ID, MASTERCLASS_VIDEO_PUBLIC: 'true', ...o }));
beforeEach(() => make());
/** The customer's outgoing messages in order: 'VIDEO' for sendVideo, otherwise the text. */
const timeline = (u: string) => mockTelegram.calls.filter((c) => String(c.params.chat_id) === u && ['sendMessage', 'sendVideo'].includes(c.method)).map((c) => (c.method === 'sendVideo' ? 'VIDEO' : String(c.params.text)));
const videos = (u: string) => timeline(u).filter((x) => x === 'VIDEO').length;

type Lang = 'en' | 'am';
const REG = { en: 'Register Now', am: 'አሁን ይመዝገቡ' };
const J = [
  { who: 'Kmoney', l: 'en', link: 'ref_CREATOR', key: 'discount_kmoney', d: '300', f: '3,000' },
  { who: 'Kmoney', l: 'am', link: 'ref_CREATOR', key: 'discount_kmoney', d: '300', f: '3,000' },
  { who: 'Bertemios', l: 'en', answer: 'Bertemios', key: 'discount_bertemios', d: '300', f: '3,000' },
  { who: 'Bertemios', l: 'am', answer: 'Bertemios', key: 'discount_bertemios', d: '300', f: '3,000' },
  { who: 'M_S Trading', l: 'en', answer: 'M_S Trading', key: 'discount_ms', d: '150', f: '3,150' },
  { who: 'M_S Trading', l: 'am', answer: 'M_S Trading', key: 'discount_ms', d: '150', f: '3,150' },
] as const;

describe('registration', () => {
  let n = 0;
  for (const j of J) {
    it(`${j.l} ${j.who}: no video at /start; Register Now sends it first and then continues; the answer and Complete send none`, async () => {
      const u = String(7960000000 + ++n);
      const L = j.l as Lang;
      await startIn(env, u, L, 'link' in j ? j.link : undefined);
      expect(videos(u)).toBe(0); // nothing automatic at /start
      await tap(env, u, REG[L]);
      const tl = timeline(u);
      const at = tl.lastIndexOf('VIDEO');
      expect(videos(u)).toBe(1);
      expect(at).toBe(tl.length - 2); // the video, then the next registration step
      expect(mockTelegram.calls.find((c) => c.method === 'sendVideo')!.params).toMatchObject({ chat_id: u, video: FILE_ID, supports_streaming: true });
      const msgFor = t(L, j.key, { standard_fee: '3,300', discount: j.d, fee: j.f });
      if ('answer' in j) {
        expect(lastReply(u)).toBe(t(L, 'register_needs_source')); // neutral question: no price or discount yet
        expect(lastReply(u)).not.toMatch(/\d,\d{3}|Birr|ብር/);
        await tap(env, u, j.answer);
      }
      expect(lastReply(u)).toBe(msgFor); // the approved discount message, only after attribution
      expect(videos(u)).toBe(1); // answering sent no second video
      expect(q('SELECT count(*) n FROM enrollments')).toEqual({ n: 0 }); // the video registered nobody
      await press(env, u, 'n:complete');
      expect(lastReply(u)).toMatch(L === 'en' ? /enrollment is pending payment verification/ : /ምዝገባዎ የክፍያ ማረጋገጫን በመጠባበቅ ላይ ነው/);
      expect(videos(u)).toBe(1); // Complete Registration sent none
      expect(q('SELECT count(*) n, min(price_minor) p FROM enrollments')).toEqual({ n: 1, p: j.f === '3,150' ? 315000 : 300000 });
      expect(q('SELECT (SELECT count(*) FROM commission_earnings) c, (SELECT count(*) FROM allocations) a, (SELECT count(*) FROM entitlements) e, (SELECT count(*) FROM invites) i')).toEqual({ c: 0, a: 0, e: 0, i: 0 });
    });
  }

  it('a double tap or retried callback inside 20 seconds sends one video; a later intentional press sends it again', async () => {
    const u = '7960000100';
    await startIn(env, u, 'en');
    const register = lastButtonData(u, 'Register Now');
    await press(env, u, register);
    await press(env, u, register);
    expect(videos(u)).toBe(1);
    clock.now = () => T0 + 60_000;
    await press(env, u, register);
    expect(videos(u)).toBe(2);
  });

  it('registered customers are not sent the introduction again by Register Now; their navigation is unchanged', async () => {
    const u = '7960000101';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    await tap(env, u, 'Complete Registration');
    clock.now = () => T0 + 120_000;
    const before = videos(u);
    await command(env, u, '/register');
    expect(lastReply(u)).toContain('<b><s>3,300 Birr</s> ➔ 3,150 Birr</b>'); // status, not a new registration
    expect(videos(u)).toBe(before);
    await command(env, u, '/status');
    expect(videos(u)).toBe(before);
  });
});

function lastButtonData(u: string, label: string) {
  const m = [...mockTelegram.calls].reverse().find((c) => c.method === 'sendMessage' && String(c.params.chat_id) === u && c.params.reply_markup);
  const kb = (m!.params.reply_markup as { inline_keyboard: { text: string; callback_data?: string }[][] }).inline_keyboard.flat();
  return kb.find((b) => b.text === label)!.callback_data!;
}

describe('About', () => {
  for (const l of ['en', 'am'] as const) {
    it(`${l}: /about, /masterclass and the button send the video, then the complete description, then registration and support`, async () => {
      const u = String(7960000200 + (l === 'en' ? 0 : 1));
      await startIn(env, u, l);
      for (const go of [() => command(env, u, '/about'), () => command(env, u, '/masterclass'), async () => (await command(env, u, '/help'), tap(env, u, l === 'en' ? 'About the Masterclass' : 'ስለ ማስተርክላሱ'))]) {
        const start = timeline(u).length;
        await go();
        const out = timeline(u).slice(start).filter((x) => x === 'VIDEO' || x.includes(aboutText(l).slice(0, 12)) || x.length > 300);
        expect(out[0]).toBe('VIDEO');
        expect(out.slice(1).join('').replace(/\s/g, '')).toBe(aboutText(l).replace(/\s/g, '')); // the complete approved text
        const buttons = (mockTelegram.calls.filter((c) => c.method === 'sendMessage').at(-1)!.params.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.flat().map((b) => b.text);
        expect(buttons).toEqual(l === 'en' ? ['Register Now', 'Main Menu', 'Contact Support'] : ['አሁን ይመዝገቡ', 'ዋና ማውጫ', 'ድጋፍ ያግኙ']);
      }
    });
  }

  it('the standalone /video still works and may repeat on request', async () => {
    const u = '7960000210';
    await startIn(env, u, 'en');
    await command(env, u, '/video');
    await command(env, u, '/video');
    expect(videos(u)).toBe(2);
  });
});

describe('missing configuration, failure and authorization', () => {
  it('no video configured: registration and About run unchanged, silently', async () => {
    make({ MASTERCLASS_VIDEO_FILE_ID: undefined });
    const u = '7960000300';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    expect(lastReply(u)).toBe(t('en', 'register_needs_source'));
    await command(env, u, '/about');
    expect(videos(u)).toBe(0);
    expect(timeline(u).some((x) => x.includes('video is not available'))).toBe(false);
    expect(lastReply(u)).toBe(aboutText('en'));
  });

  it('not approved for the public (MASTERCLASS_VIDEO_PUBLIC unset): an unregistered customer is not sent it, the flow continues', async () => {
    make({ MASTERCLASS_VIDEO_PUBLIC: undefined });
    const u = '7960000301';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await command(env, u, '/about');
    expect(videos(u)).toBe(0);
    expect(lastReply(u)).toBe(aboutText('en'));
  });

  it('a video Telegram refuses: one short note, then the registration step and the About text arrive; nothing is stuck', async () => {
    mockTelegram.fail = (m) => (m === 'sendVideo' ? new TelegramApiError('sendVideo', 'Bad Request: wrong file identifier', 400) : undefined);
    const u = '7960000302';
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    const tl = timeline(u);
    expect(tl.slice(-2)).toEqual([t('en', 'video_unavailable'), t('en', 'register_needs_source')]);
    await tap(env, u, 'Bertemios');
    expect(lastReply(u)).toBe(t('en', 'discount_bertemios', { standard_fee: '3,300', discount: '300', fee: '3,000' }));
    await press(env, u, 'n:complete');
    expect(q('SELECT count(*) n FROM enrollments')).toEqual({ n: 1 });
    await command(env, u, '/about');
    expect(lastReply(u)).toBe(aboutText('en'));
    expect(q('SELECT acquisition_source s FROM participants WHERE telegram_user_id = ?', u)).toEqual({ s: 'influencer2' });
  });

  it('a closed campaign sends no video and registers nobody; the payment gate is separate', async () => {
    const u = '7960000303';
    db.raw.prepare(`UPDATE campaigns SET status = 'paused'`).run();
    await startIn(env, u, 'en');
    await tap(env, u, 'Register Now');
    await tap(env, u, 'M_S Trading');
    expect(lastReply(u)).toBe(t('en', 'registration_closed'));
    expect(videos(u)).toBe(0); // no video for a registration that cannot proceed
    expect(q('SELECT count(*) n FROM enrollments')).toEqual({ n: 0 });
    await command(env, u, '/pay');
    expect(lastReply(u)).toBe(t('en', 'not_registered')); // no enrollment, so no payment step at all
    expect(q('SELECT count(*) n FROM payment_claims')).toEqual({ n: 0 });
  });
});

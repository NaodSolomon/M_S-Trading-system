// MC-FINAL-CONFIG-002 WO-10: the read-only group diagnostic judges the bot's rights without touching anything.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { groupFindings } from '../../scripts/telegram-lib.mjs';

const ok = (r: [boolean, string][]) => r.every(([p]) => p);
const GOOD = { chat: { type: 'supergroup' }, member: { status: 'administrator', can_invite_users: true }, hook: { url: 'x', allowed_updates: ['message', 'callback_query', 'chat_join_request'] } };

describe('groupFindings', () => {
  it('passes for a private supergroup where the bot is an administrator allowed to invite, with join requests delivered', () => {
    expect(ok(groupFindings('-1001234567890', GOOD.chat, GOOD.member, GOOD.hook))).toBe(true);
  });
  it('fails for each wrong id, type, public group, missing rights or missing subscription', () => {
    const bad = (g: string, c: object = GOOD.chat, m: object = GOOD.member, h: object = GOOD.hook) => (groupFindings(g, c, m, h) as [boolean, string][]).filter(([p]: [boolean, string]) => !p).length;
    expect(bad('12345')).toBeGreaterThan(0);
    expect(bad('-1001234567890', { type: 'group' } as never)).toBeGreaterThan(0);
    expect(bad('-1001234567890', { type: 'supergroup', username: 'public' } as never)).toBeGreaterThan(0);
    expect(bad('-1001234567890', GOOD.chat, { status: 'member' })).toBeGreaterThan(0);
    expect(bad('-1001234567890', GOOD.chat, { status: 'administrator', can_invite_users: false })).toBeGreaterThan(0);
    expect(bad('-1001234567890', GOOD.chat, GOOD.member, { url: 'x', allowed_updates: ['message'] })).toBeGreaterThan(0);
    expect(bad('-1001234567890', GOOD.chat, GOOD.member, { allowed_updates: [] })).toBeGreaterThan(0); // no webhook at all
  });
});

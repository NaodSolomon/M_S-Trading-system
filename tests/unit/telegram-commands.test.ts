// TG-WO-012: command menus are planned offline, applied idempotently, and never overwrite a different menu silently.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { applyPlan, loadMenus, plan } from '../../scripts/telegram-commands.mjs';
import { customerCommands } from '../../apps/worker/src/telegram/customer.ts';
import { commands } from '../../apps/worker/src/admin/index.ts';
import { ADMIN_MENU } from '../../apps/worker/src/admin/menu.ts';

type Cmd = { command: string; description: string };
type Step = { scope: { type: string; chat_id?: number }; language_code?: string; commands: Cmd[] };
const cfg = loadMenus();

describe('command menus', () => {
  it('customer menu is exactly /start, /status, /help with the specified English descriptions', () => {
    const [def] = plan(cfg, []) as Step[];
    expect(def!.scope).toEqual({ type: 'default' });
    expect(def!.commands).toEqual([
      { command: 'start', description: 'Start or continue your enrollment' },
      { command: 'status', description: 'Check your enrollment and payment status' },
      { command: 'help', description: 'Access the main menu and assistance' },
    ]);
  });

  it('each admin gets the complete menu (customer commands plus every administrator command) in their own chat only', () => {
    const steps = plan(cfg, ['9000001', '9000002', '9000001']) as Step[];
    const admin = steps.filter((s) => s.scope.type === 'chat' && !('delete' in s));
    expect(admin.map((s) => s.scope.chat_id)).toEqual([9000001, 9000002]);
    for (const s of admin) expect(s.commands.map((c) => c.command)).toEqual(ADMIN_MENU.map((c) => c.command));
    // language-specific lists in an administrator's chat are removed so they cannot override this menu
    expect(steps.filter((s) => 'delete' in s).map((s) => [s.scope.chat_id, s.language_code])).toEqual([[9000001, 'en'], [9000001, 'am'], [9000002, 'en'], [9000002, 'am']]);
    expect(steps.filter((s) => s.scope.type === 'default').every((s) => !s.commands.some((c) => ['dashboard', 'health'].includes(c.command)))).toBe(true);
    expect(() => plan(cfg, ['-100123'])).toThrow(/positive Telegram user ids/);
  });

  it('Amharic is planned only when every Amharic description is founder-approved', () => {
    expect((plan(cfg, []) as Step[]).some((s) => s.language_code)).toBe(false);
    const approved = { ...cfg, customer: cfg.customer.map((c: object) => ({ ...c, am_approved: true })) };
    const am = (plan(approved, []) as Step[]).find((s) => s.language_code === 'am')!;
    expect(am.commands.map((c) => c.command)).toEqual(['start', 'status', 'help']);
  });

  it('every menu entry has a handler: customer commands for everyone, admin ones authorized in the Worker', () => {
    for (const c of cfg.customer) expect(Object.hasOwn(customerCommands, c.command)).toBe(true);
    expect(Object.hasOwn(commands, 'health')).toBe(true); // /dashboard is routed in webhook.ts (dashboardLoginCommand)
  });

  it('apply is idempotent and refuses to replace a different existing menu without overwrite', async () => {
    const steps = plan(cfg, ['9000001']) as Step[];
    const store = new Map<string, Cmd[]>();
    const sets: string[] = [];
    const call = async (m: string, p: { scope: object; language_code?: string; commands?: Cmd[] }) => {
      const k = JSON.stringify([p.scope, p.language_code ?? '']);
      if (m === 'getMyCommands') return store.get(k) ?? [];
      sets.push(k);
      store.set(k, p.commands!);
      return true;
    };
    expect(await applyPlan(steps, call)).toEqual(['set', 'set', 'unchanged', 'unchanged']);
    expect(await applyPlan(steps, call)).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged']);
    expect(sets).toHaveLength(2);
    store.set(JSON.stringify([{ type: 'default' }, '']), [{ command: 'start', description: 'Founder wording' }]);
    expect((await applyPlan(steps, call))[0]).toMatch(/^refused/);
    expect(store.get(JSON.stringify([{ type: 'default' }, '']))![0]!.description).toBe('Founder wording');
    expect((await applyPlan(steps, call, { overwrite: true }))[0]).toBe('set');
  });
});

// Telegram command menus (MC-TELEGRAM-FINAL-001 TG-WO-012), from scripts/telegram-commands.json.
//   node scripts/telegram-commands.mjs --admins 111,222            dry run (default): prints the intended menus, no network
//   node scripts/telegram-commands.mjs --admins 111,222 --apply    reads each current menu and sets only those that differ
//   ... --apply --overwrite                                        also replaces a different existing (e.g. founder-entered) menu
// Menus: default scope = the three customer commands (English; Amharic for Amharic Telegram clients once every Amharic
// description is founder-approved); each admin's private chat = the customer commands plus /dashboard and /health.
// Menu visibility is never authorization: the Worker checks every command. Prints no token.
import { botApi, botToken, DEV_VARS, loadVars } from './telegram-lib.mjs';
import { readFileSync } from 'node:fs';

const NAME = /^[a-z0-9_]{1,32}$/;
const ID = /^[1-9][0-9]{0,15}$/;

export function loadMenus(file = new URL('./telegram-commands.json', import.meta.url)) {
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  for (const c of [...cfg.customer, ...cfg.admin]) {
    if (!NAME.test(c.command)) throw new Error(`invalid command name: ${c.command}`);
    for (const d of [c.en, c.am].filter((x) => x !== undefined)) if (typeof d !== 'string' || !d.trim() || d.length > 256) throw new Error(`invalid description for /${c.command}`);
  }
  return cfg;
}

/** The setMyCommands calls that produce the intended menus. Pure: no network. */
export function plan(cfg, admins) {
  const bad = admins.filter((a) => !ID.test(a));
  if (bad.length) throw new Error(`admin ids must be positive Telegram user ids (${bad.length} invalid)`);
  const en = cfg.customer.map((c) => ({ command: c.command, description: c.en }));
  const amReady = cfg.customer.every((c) => c.am && c.am_approved === true);
  const adminMenu = [...en, ...cfg.admin.map((c) => ({ command: c.command, description: c.en }))];
  return [
    { scope: { type: 'default' }, commands: en },
    ...(amReady ? [{ scope: { type: 'default' }, language_code: 'am', commands: cfg.customer.map((c) => ({ command: c.command, description: c.am })) }] : []),
    ...[...new Set(admins)].map((id) => ({ scope: { type: 'chat', chat_id: Number(id) }, commands: adminMenu })),
  ];
}

const same = (a, b) => JSON.stringify(a.map((c) => [c.command, c.description])) === JSON.stringify(b.map((c) => [c.command, c.description]));
const key = (p) => ({ scope: p.scope, ...(p.language_code ? { language_code: p.language_code } : {}) });

/** Idempotent: unchanged menus are left alone; a different non-empty menu is replaced only with overwrite. */
export async function applyPlan(steps, call, { overwrite = false } = {}) {
  const out = [];
  for (const p of steps) {
    const current = (await call('getMyCommands', key(p))) ?? [];
    if (same(current, p.commands)) out.push('unchanged');
    else if (current.length && !overwrite) out.push('refused: a different menu is set (review it, then pass --overwrite)');
    else {
      await call('setMyCommands', { ...key(p), commands: p.commands });
      out.push('set');
    }
  }
  return out;
}

const label = (p) => `${p.scope.type === 'chat' ? `admin chat …${String(p.scope.chat_id).slice(-4)}` : 'default'}${p.language_code ? ` [${p.language_code}]` : ''}`;

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] ?? '' : undefined; };
  const admins = (arg('--admins') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const cfg = loadMenus();
  const steps = plan(cfg, admins);
  if (!admins.length) console.log('No --admins given: only the customer menu is planned.');
  if (!steps.some((p) => p.language_code)) console.log('Amharic descriptions are not all founder-approved: Amharic menu not planned (English is shown to every client).');
  for (const p of steps) console.log(`\n${label(p)}:\n${p.commands.map((c) => `  /${c.command} - ${c.description}`).join('\n')}`);
  if (!process.argv.includes('--apply')) {
    console.log('\nDry run: nothing was sent to Telegram. Add --apply to set these menus.');
  } else {
    const token = botToken(loadVars(DEV_VARS));
    const results = await applyPlan(steps, (m, p) => botApi(token, m, p), { overwrite: process.argv.includes('--overwrite') });
    steps.forEach((p, i) => console.log(`${label(p)}: ${results[i]}`));
    if (results.some((r) => r.startsWith('refused'))) process.exit(1);
  }
}

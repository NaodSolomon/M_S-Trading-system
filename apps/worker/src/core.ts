// Shared environment, config and small helpers. Every flag fails closed.

export interface Env {
  DB: D1Database;
  ENVIRONMENT?: string;
  TELEGRAM_MODE?: string; // disabled | mock | live
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  MASTERCLASS_CHAT_ID?: string;
  ADMIN_TELEGRAM_IDS?: string;
  RECEIVING_ACCOUNTS?: string;
  ALLOWED_TEMPLATES?: string;
  ALLOW_SYNTHETIC_EVENTS?: string;
  PAYMENT_FLOW_ENABLED?: string;
  AUTO_MATCH_CBE_ENABLED?: string;
  AUTO_MATCH_TELEBIRR_ENABLED?: string;
  PAYMENT_WINDOW_HOURS?: string;
  PUBLIC_BASE_URL?: string; // enrollment page origin shown by the bot (https in production)
  SUPPORT_CONTACT?: string; // owner-supplied support contact; unset -> generic guidance
}

const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function config(env: Env) {
  const production = env.ENVIRONMENT === 'production';
  return {
    production,
    paymentFlow: env.PAYMENT_FLOW_ENABLED === 'true',
    autoMatchEnv: { cbe: env.AUTO_MATCH_CBE_ENABLED === 'true', telebirr: env.AUTO_MATCH_TELEBIRR_ENABLED === 'true' } as Record<string, boolean>,
    allowSynthetic: env.ALLOW_SYNTHETIC_EVENTS === 'true' && !production,
    admins: list(env.ADMIN_TELEGRAM_IDS).filter((id) => /^[1-9][0-9]*$/.test(id)),
    receivingAccounts: list(env.RECEIVING_ACCOUNTS),
    // Synthetic templates can never be allowlisted in production, whatever the config says.
    allowedTemplates: list(env.ALLOWED_TEMPLATES).filter((t) => !(production && t.startsWith('synthetic-'))),
    windowHours: Math.min(Math.max(Number(env.PAYMENT_WINDOW_HOURS) || 72, 1), 24 * 14),
    chatId: env.MASTERCLASS_CHAT_ID ?? '',
  };
}

/** Test seam: override in tests to control time. */
export const clock = { now: () => Date.now() };
export const nowIso = () => new Date(clock.now()).toISOString();

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export function randomId(prefix: string, len = 12): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return prefix + Array.from(bytes, (b) => ALPHABET[b % 32]).join('');
}

export function randomCode(len = 8): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'.padEnd(32, '9');
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => alphabet[b % 32]).join('');
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function auditStmt(db: D1Database, actor: string, action: string, subject: string | null, detail?: unknown) {
  return db
    .prepare('INSERT INTO audit_log (at, actor, action, subject, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(nowIso(), actor, action, subject, detail === undefined ? null : JSON.stringify(detail));
}

export async function audit(db: D1Database, actor: string, action: string, subject: string | null, detail?: unknown) {
  await auditStmt(db, actor, action, subject, detail).run();
}

export function outboxStmt(db: D1Database, kind: string, dedupeKey: string, payload: unknown) {
  return db
    .prepare('INSERT OR IGNORE INTO outbox (id, kind, dedupe_key, payload, next_attempt_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(randomId('o_'), kind, dedupeKey, JSON.stringify(payload), nowIso(), nowIso());
}

/** Queue a text notification to every configured admin (deduplicated by key). */
export function alertAdmins(db: D1Database, env: Env, key: string, text: string) {
  return config(env).admins.map((chatId) => outboxStmt(db, 'notify', `alert:${key}:${chatId}`, { chatId, text }));
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}

export interface Campaign {
  id: string;
  name: string;
  currency: string;
  direct_price_minor: number;
  referral_price_minor: number;
  status: 'active' | 'paused' | 'closed';
  opens_at: string;
  closes_at: string;
}

/** One campaign per deployment (scope). */
export async function getCampaign(db: D1Database): Promise<Campaign | null> {
  return db.prepare('SELECT * FROM campaigns ORDER BY opens_at LIMIT 1').first<Campaign>();
}

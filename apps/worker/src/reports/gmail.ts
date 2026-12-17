// MC-EMAIL-GMAIL-001: Gmail API transport (EMAIL_MODE=gmail), fetch only. Fixed Google endpoints; the access token lives
// in this isolate's memory until shortly before it expires and is never stored in D1, logged or returned. Errors carry
// reason codes only: no token, address, payload or provider body. Selection and every guard stay in daily.ts/core.ts.
import { clock, config, liveEmailProblems, type Env } from '../core.ts';
import { EmailAmbiguousError, EmailError, reportModeOf, type EmailMessage } from './daily.ts'; // cycle is safe: used at call time only

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const TIMEOUT_MS = 15_000;
const EARLY_REFRESH_MS = 60_000;
const MAX_RETRY_AFTER_MS = 6 * 3600_000;

type GmailEnv = Pick<Env, 'GMAIL_CLIENT_ID' | 'GMAIL_CLIENT_SECRET' | 'GMAIL_REFRESH_TOKEN' | 'EMAIL_FROM'>;

let token: { value: string; expiresAt: number; for: string } | null = null;
let refreshing: Promise<string> | null = null;
/** Last authorization outcome seen by this isolate (health only). */
export const gmailAuth = { status: 'unknown' as 'unknown' | 'authorized' | 'reauthorization_required' };
/** Test seam: forget the cached access token. */
export function resetGmailAuth() {
  token = null;
  refreshing = null;
  gmailAuth.status = 'unknown';
}

function reauthorize(): never {
  token = null;
  gmailAuth.status = 'reauthorization_required';
  throw new EmailError('reauthorization_required', true); // stays failed and visible: the owner re-authorizes, then resends
}

async function refresh(env: GmailEnv): Promise<string> {
  token = null;
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: env.GMAIL_CLIENT_ID?.trim() ?? '', client_secret: env.GMAIL_CLIENT_SECRET?.trim() ?? '', refresh_token: env.GMAIL_REFRESH_TOKEN?.trim() ?? '' }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new EmailError('token_network', false); // nothing was sent yet: a retry is safe
  }
  const body = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown; scope?: unknown; error?: unknown } | null;
  if (res.ok && typeof body?.access_token === 'string') {
    // A token wider than gmail.send is refused: the authorization must be redone with the single scope.
    if (typeof body.scope === 'string' && body.scope.split(' ').some((s) => s && s !== GMAIL_SEND_SCOPE)) reauthorize();
    token = { value: body.access_token, expiresAt: clock.now() + (Number(body.expires_in) > 0 ? Number(body.expires_in) : 3600) * 1000, for: env.GMAIL_REFRESH_TOKEN ?? '' };
    gmailAuth.status = 'authorized';
    return token.value;
  }
  // invalid_grant (revoked, expired after 7 days in Testing, password change), invalid_client, unauthorized_client.
  if (res.status === 400 || res.status === 401 || res.status === 403) reauthorize();
  throw new EmailError(`token_http_${res.status}`, false, retryAfter(res));
}

/** Cached access token; concurrent callers share one refresh. */
function accessToken(env: GmailEnv, force = false): Promise<string> {
  if (!force && token && token.for === env.GMAIL_REFRESH_TOKEN && clock.now() < token.expiresAt - EARLY_REFRESH_MS) return Promise.resolve(token.value);
  refreshing ??= refresh(env).finally(() => (refreshing = null));
  return refreshing;
}

function retryAfter(res: Response): number | undefined {
  const v = res.headers.get('retry-after');
  if (!v) return undefined;
  const ms = /^\d+$/.test(v.trim()) ? Number(v) * 1000 : Date.parse(v) - clock.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : undefined;
}

// ---- RFC 5322 / MIME ----
const utf8 = (s: string) => new TextEncoder().encode(s);
function b64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export const base64url = (s: string) => b64(utf8(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function safe(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new EmailError('header_injection', true);
  return value;
}
/** RFC 2047 encoded words of at most 45 bytes each (75 characters), never splitting a character. */
function encodeWord(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words: string[] = [];
  let cur = '';
  for (const ch of s) {
    if (utf8(cur + ch).length > 45) {
      words.push(cur);
      cur = '';
    }
    cur += ch;
  }
  words.push(cur);
  return words.map((w) => `=?UTF-8?B?${b64(utf8(w))}?=`).join('\r\n ');
}
const ADDRESS = /^[^\s<>@"(),;:\\]+@[^\s<>@"(),;:\\]+\.[a-z]{2,}$/i;
function mailbox(spec: string): string {
  const m = /^(.*?)\s*<([^<>]+)>$/.exec(safe(spec).trim());
  const [name, address] = m ? [m[1]!.replace(/^"|"$/g, ''), m[2]!.trim()] : ['', spec.trim()];
  if (!ADDRESS.test(address)) throw new EmailError('invalid_address', true);
  if (!name) return address;
  const phrase = /^[\x20-\x7e]*$/.test(name) ? (/[()<>[\]:;@\\,."]/.test(name) ? `"${name.replace(/["\\]/g, '\\$&')}"` : name) : encodeWord(name);
  return `${phrase} <${address}>`;
}
const wrap76 = (s: string) => s.replace(/.{76}(?=.)/g, '$&\r\n');

/** The complete message: UTF-8, multipart/alternative (text then HTML), base64 bodies. Rejects CR/LF in any header value. */
export function buildMime(from: string, m: Pick<EmailMessage, 'to' | 'subject' | 'text' | 'html'>): string {
  const boundary = `mc_${crypto.randomUUID().replace(/-/g, '')}`;
  const part = (type: string, body: string) => [`--${boundary}`, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', wrap76(b64(utf8(body)))].join('\r\n');
  return [
    `From: ${mailbox(from)}`,
    `To: ${mailbox(m.to)}`,
    `Subject: ${encodeWord(safe(m.subject))}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    part('text/plain', m.text),
    part('text/html', m.html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

async function post(accessToken: string, raw: string): Promise<Response> {
  try {
    return await fetch(SEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // The request may have reached Gmail. Gmail has no idempotency key, so this is never re-sent automatically.
    throw new EmailAmbiguousError('network_unknown_outcome');
  }
}

/** Sends one message through users.messages.send; returns Gmail's message id. 401 refreshes once and retries once. */
export async function gmailSend(env: GmailEnv, m: EmailMessage): Promise<string> {
  const raw = base64url(buildMime(env.EMAIL_FROM ?? '', m)); // header problems fail before any network call
  let res = await post(await accessToken(env), raw);
  if (res.status === 401) res = await post(await accessToken(env, true), raw);
  if (res.ok) {
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
    if (typeof body?.id === 'string') return body.id;
    throw new EmailAmbiguousError('accepted_without_id');
  }
  if (res.status === 401) reauthorize();
  if (res.status === 429 || res.status >= 500) throw new EmailError(`http_${res.status}`, false, retryAfter(res));
  throw new EmailError(`http_${res.status}`, true); // 400/403: message, scope or account problem
}

/** Counts and status only (MC-EMAIL-GMAIL-001), for /health and /diagnose: no address, token, id or report content. */
export async function emailHealth(env: Env) {
  const cfg = config(env);
  const live = cfg.emailMode === 'resend' || cfg.emailMode === 'gmail';
  const db = env.DB;
  const pick = (status: string) =>
    `(SELECT count(*) FROM influencer_reports WHERE status = '${status}') + (SELECT count(*) FROM outbox WHERE kind = 'influencer_report' AND status = '${status}')`;
  const row = await db
    .prepare(
      `SELECT ${pick('pending')} queued, ${pick('failed')} failed, ${pick('ambiguous')} ambiguous,
       (SELECT max(at) FROM audit_log WHERE action = 'email_accepted') accepted, (SELECT max(delivered_at) FROM influencer_reports WHERE status = 'sent') delivered`,
    )
    .first<{ queued: number; failed: number; ambiguous: number; accepted: string | null; delivered: string | null }>();
  const last = await db
    .prepare(
      `SELECT e FROM (SELECT last_error e, next_attempt_at t FROM influencer_reports WHERE last_error IS NOT NULL
       UNION ALL SELECT last_error, next_attempt_at FROM outbox WHERE kind = 'influencer_report' AND last_error IS NOT NULL) ORDER BY t DESC LIMIT 1`,
    )
    .first<{ e: string }>();
  const reason = last?.e ? (/^[a-z0-9_]{1,40}$/.test(last.e) ? last.e : 'other') : null;
  const accepted = [row?.accepted, row?.delivered].filter((v): v is string => !!v).sort().pop() ?? null;
  return {
    provider: cfg.emailMode,
    configured: cfg.emailMode === 'mock' || (live && liveEmailProblems(env).length === 0),
    authorization: cfg.emailMode !== 'gmail' ? 'not_applicable' : gmailAuth.status === 'unknown' && reason === 'reauthorization_required' ? 'reauthorization_required' : gmailAuth.status,
    reportMode: reportModeOf(cfg),
    lastAcceptedAt: accepted,
    queued: row?.queued ?? 0,
    failed: row?.failed ?? 0,
    ambiguous: row?.ambiguous ?? 0,
    lastFailureReason: reason,
  };
}

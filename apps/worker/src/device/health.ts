// MC-TELEBIRR-RECEIVER-001. Per-phone stage counters for the merchant SMS receiver: what the phone reports in its heartbeat
// (seen -> eligible / ignored by reason -> queued -> sent -> acknowledged) next to what the Worker itself acknowledged
// (device_stage_counters, migration 0017). Counts, reason codes, booleans and times only: never SMS text, a sender, an
// amount, a reference or a name. Used by /devices, /diagnose and (through deviceHealth) the dashboard Support section.
import type { EventAck } from '@mc/contracts';
import { clock, nowIso, type Env } from '../core.ts';

/** The phone's stage counters a heartbeat may carry (packages/contracts deviceHeartbeat.stages); anything else is dropped. */
const PHONE_STAGES = ['received', 'ignored', 'unparsed', 'parsed', 'notifications', 'captured', 'ambiguous', 'ignSender', 'ignNotPayment', 'ignCaptureOff', 'queued', 'sent', 'accepted', 'duplicate', 'rejected',
  'authRefused', 'unacked', 'unreadable', 'expired', 'withdrawn', 'protocolError', 'recovered'] as const;
const REFUSALS = new Set(['stale', 'unknown_or_revoked', 'bad_signature', 'replay', 'malformed', 'other']);
type PhoneStage = (typeof PHONE_STAGES)[number];
/** Same 30 minutes as /devices "no recent contact" and the phone's own STALE state. */
const STALE_MS = 30 * 60_000;
/** 039: the newest merchant credit recorded from a phone's messages, by any path. devices.last_credit_at itself is written only for a
 *  credit an old app parsed on the phone, so it said "never" while SMS and receipt credits were being recorded. */
export const LAST_CREDIT = `(SELECT max(received_at) FROM incoming_credits WHERE device_id = devices.id) AS last_credit_at`;

export interface DeviceHealth {
  id: string;
  label: string;
  status: string;
  lastContactAt: string | null;
  lastHeartbeatAt: string | null;
  recentContact: boolean;
  appVersion: string | null;
  smsPermission: boolean | null;
  /** null = an app older than 0.5.0 (it does not report it). */
  captureReady: boolean | null;
  /** 024: null = an app older than 0.5.0 (024 source). */
  consent: boolean | null;
  lastRefusal: string | null;
  phoneLastSyncAt: string | null;
  oldestQueuedS: number | null;
  queueDepth: number | null;
  /** 039: null = an older app (its queueDepth includes them). */
  dropped: number | null;
  /** 039: when the phone's totals began; null = paired before app 0.5.1, undefined = an older app that does not say. */
  countersSince: string | null | undefined;
  clockOffsetS: number | null;
  phone: Partial<Record<PhoneStage, number>>;
  phoneLastAckAt: string | null;
  server: { accepted: number; duplicate: number; rejected: Record<string, number>; lastAckAt: string | null };
  lastCreditAt: string | null;
  telebirrLinked: boolean;
}

const stageOf = (a: EventAck) => (a.status === 'rejected' ? `rejected_${/^[a-z_]{1,40}$/.test(a.reason ?? '') ? a.reason : 'other'}` : `ack_${a.status}`);

/** Counts the Worker's acknowledgements. Diagnostics only: a failure here (e.g. 0017 not applied yet) never fails ingestion. */
export async function recordAcks(env: Env, deviceId: string, acks: EventAck[]): Promise<void> {
  const n = new Map<string, number>();
  for (const a of acks) n.set(stageOf(a), (n.get(stageOf(a)) ?? 0) + 1);
  const at = nowIso();
  try {
    await env.DB.batch(
      [...n].map(([stage, k]) =>
        env.DB.prepare(`INSERT INTO device_stage_counters (device_id, stage, count, last_at) VALUES (?, ?, ?, ?) ON CONFLICT (device_id, stage) DO UPDATE SET count = count + excluded.count, last_at = excluded.last_at`).bind(deviceId, stage, k, at),
      ),
    );
  } catch {
    // counters are best effort; the events themselves are already stored and acknowledged
  }
}

const int = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const iso = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? v : null);

/** One JSON-safe, sanitized summary per paired phone (newest first). */
export async function deviceHealth(env: Env): Promise<DeviceHealth[]> {
  const db = env.DB;
  const devices = await db
    .prepare(`SELECT id, label, status, last_seen_at, ${LAST_CREDIT}, last_status FROM devices ORDER BY created_at DESC LIMIT 20`)
    .all<{ id: string; label: string; status: string; last_seen_at: string | null; last_credit_at: string | null; last_status: string | null }>();
  let counters: { device_id: string; stage: string; count: number; last_at: string }[] = [];
  try {
    counters = (await db.prepare(`SELECT device_id, stage, count, last_at FROM device_stage_counters`).all<(typeof counters)[number]>()).results;
  } catch {
    // 0017 not applied yet: the phone's own report still shows
  }
  const linked = new Set(
    (await db.prepare(`SELECT device_id FROM merchant_account_associations WHERE provider = 'telebirr' AND status = 'active'`).all<{ device_id: string }>()).results.map((x) => x.device_id),
  );
  return devices.results.map((d) => {
    let s: Record<string, unknown> = {};
    try {
      s = (d.last_status ? JSON.parse(d.last_status) : {}) as Record<string, unknown>;
    } catch {
      // an unreadable report is shown as "no report"
    }
    const st = (s.stages ?? {}) as Record<string, unknown>;
    const phone: Partial<Record<PhoneStage, number>> = {};
    for (const k of PHONE_STAGES) {
      const v = int(st[k]);
      if (v !== null) phone[k] = v;
    }
    const mine = counters.filter((c) => c.device_id === d.id);
    const rejected: Record<string, number> = {};
    for (const c of mine) if (c.stage.startsWith('rejected_')) rejected[c.stage.slice(9)] = c.count;
    const ack = (stage: string) => mine.find((c) => c.stage === stage)?.count ?? 0;
    const lastAckAt = mine.reduce<string | null>((m, c) => (m === null || c.last_at > m ? c.last_at : m), null);
    return {
      id: d.id,
      label: String(d.label).slice(0, 60),
      status: d.status,
      lastContactAt: d.last_seen_at,
      lastHeartbeatAt: iso(s.at),
      recentContact: !!d.last_seen_at && clock.now() - Date.parse(d.last_seen_at) <= STALE_MS,
      appVersion: typeof s.appVersion === 'string' ? s.appVersion.slice(0, 20) : null,
      smsPermission: typeof s.smsPermission === 'boolean' ? s.smsPermission : null,
      captureReady: typeof s.captureReady === 'boolean' ? s.captureReady : null,
      consent: typeof s.consent === 'boolean' ? s.consent : null,
      lastRefusal: typeof s.lastRefusal === 'string' && REFUSALS.has(s.lastRefusal) ? s.lastRefusal : null,
      phoneLastSyncAt: iso(s.lastSyncAt),
      oldestQueuedS: int(s.oldestQueuedS),
      queueDepth: int(s.queueDepth),
      dropped: int(s.dropped),
      countersSince: s.countersSince === undefined ? undefined : iso(s.countersSince),
      clockOffsetS: typeof s.clockOffsetS === 'number' && Number.isSafeInteger(s.clockOffsetS) ? s.clockOffsetS : null,
      phone,
      phoneLastAckAt: iso(s.lastAckAt),
      server: { accepted: ack('ack_accepted'), duplicate: ack('ack_duplicate'), rejected, lastAckAt },
      lastCreditAt: d.last_credit_at,
      telebirrLinked: linked.has(d.id),
    };
  });
}

/** The receiver lines /devices and /diagnose add under a phone (plain text, counts and codes only). */
export function healthLines(h: DeviceHealth, when: (iso: string | null) => string): string[] {
  const p = h.phone;
  const rejected = Object.entries(h.server.rejected).map(([k, v]) => `${k} ${v}`).join(', ');
  const capture =
    h.captureReady === null ? 'unknown (app older than 0.5.0)' : h.captureReady ? 'ready' : h.consent === false ? 'OFF (merchant has not consented or withdrew consent)' : 'NOT READY (sender list or consent missing on the phone)';
  const forwarded = (p.ignSender ?? 0) + (p.ignNotPayment ?? 0) + (p.ignCaptureOff ?? 0);
  const ignored = Math.max(p.ignored ?? 0, forwarded); // a phone that counted before app 0.5.0 has ignored messages without a reason
  // 039A: every SMS seen, explained; what the phone recorded no result for is named, never hidden behind a false equality.
  const seen = p.received ?? 0;
  const old = (p.parsed ?? 0) + (p.unparsed ?? 0);
  const rest = seen - (p.captured ?? 0) - (p.ambiguous ?? 0) - ignored - old;
  const results = [
    `${p.captured ?? 0} payment messages captured`,
    `${p.ambiguous ?? 0} unclear`,
    `${ignored} not forwarded (other sender ${p.ignSender ?? 0}, not a payment ${p.ignNotPayment ?? 0}, payment while capture off ${p.ignCaptureOff ?? 0}${ignored > forwarded ? `, reason not recorded ${ignored - forwarded}` : ''})`,
    ...(old ? [`${old} read by the old message templates`] : []),
    ...(rest > 0 ? [`${rest} not classified (no result recorded on the phone; this does not mean a lost payment)`] : []),
  ];
  const trouble = [
    h.dropped ? `${h.dropped} payment message(s) could not be stored on the phone: use Recover missed payment messages there, and check the merchant statement` : '',
    p.authRefused ? `server refused ${p.authRefused} signed request(s), last reason ${h.lastRefusal ?? 'unknown'}` : '',
    p.protocolError ? `${p.protocolError} upload(s) refused as a protocol error (400): update the app or Worker` : '',
    p.unacked ? `${p.unacked} batch(es) left partly unacknowledged` : '',
    p.unreadable ? `${p.unreadable} queued event(s) could not be decrypted and were discarded: check the merchant statement` : '',
    p.expired ? `${p.expired} undelivered event(s) passed 30 days and were discarded: check the merchant statement` : '',
    p.withdrawn ? `${p.withdrawn} unsent capture(s) discarded when consent was withdrawn` : '',
  ].filter(Boolean);
  return [
    `  capture ${capture}; telebirr account link ${h.telebirrLinked ? 'active' : 'none'}${h.clockOffsetS ? `; phone clock corrected by ${h.clockOffsetS} s` : ''}`,
    ...(p.ignSender !== undefined
      ? [
          rest < 0 ? `  phone: ${seen} SMS seen; the results below were counted from another start and do not add up to it: ${results.join(', ')}` : `  phone: ${seen} SMS seen = ${results.join(' + ')}`,
          `  phone uploads: queued ${p.queued ?? 0}${p.recovered ? ` (${p.recovered} from inbox recovery)` : ''}, upload attempts ${p.sent ?? 0} (re-sends count again; not deliveries), accepted ${p.accepted ?? 0}, duplicate ${p.duplicate ?? 0}, refused ${p.rejected ?? 0}, last upload the server took ${when(h.phoneLastAckAt)}${h.oldestQueuedS ? `, oldest waiting ${Math.round(h.oldestQueuedS / 60)} min` : ''}`,
          ...(h.countersSince === null ? ['  (this phone was paired before app 0.5.1: SMS totals and upload totals began at different times and need not match)'] : []),
        ]
      : []),
    ...(trouble.length ? [`  phone problems: ${trouble.join('; ')}`] : []),
    `  server: accepted ${h.server.accepted}, duplicate ${h.server.duplicate}, refused ${rejected || '0'}; last ack ${when(h.server.lastAckAt)}`,
  ];
}

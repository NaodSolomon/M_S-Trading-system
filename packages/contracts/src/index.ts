// Wire contracts for every trust boundary. Strict objects: unknown keys are rejected.
import { z } from 'zod';

const provider = z.enum(['cbe', 'telebirr']);
const isoUtc = z.iso.datetime({ offset: false });
const minor = z.number().int().positive().max(100_000_000);

// ---- Android receiver -> Worker ----
export const devicePairRequest = z.strictObject({
  code: z.string().regex(/^[A-Z0-9]{8}$/),
  publicKeySpki: z.string().regex(/^[A-Za-z0-9+/=]{80,400}$/),
  label: z.string().min(1).max(60),
});

// A credit carries the provider reference, or (CBE incoming SMS has none) receiptKey: SHA-256 of the opaque
// receipt-link path. receiptKey is a dedupe handle only, never a transaction reference (WO-031/032).
export const deviceCreditEvent = z.strictObject({
  eventId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  type: z.literal('credit'),
  provider,
  reference: z.string().min(6).max(40).nullable(),
  receiptKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  timeSource: z.enum(['message', 'received']).optional(), // occurredAt from the SMS text, or SMS arrival time
  amountMinor: minor,
  currency: z.string().length(3),
  accountRef: z.string().regex(/^[0-9]{2,6}$/).nullable(),
  payerHint: z.string().max(40).nullable(),
  templateId: z.string().max(40),
  synthetic: z.boolean(),
  occurredAt: isoUtc,
  channel: z.enum(['sms', 'notification']).optional(), // how the phone saw it; absent (older builds) = sms
}).refine((e) => (e.reference === null) !== (e.receiptKey === undefined), { message: 'exactly one of reference or receiptKey' });

export const deviceReversalEvent = z.strictObject({
  eventId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  type: z.literal('reversal'),
  provider,
  reference: z.string().min(6).max(40),
  templateId: z.string().max(40),
  synthetic: z.boolean(),
  occurredAt: isoUtc,
});

// A message from an allowlisted sender that no parser understood. Content is NOT sent.
export const deviceUnparsedEvent = z.strictObject({
  eventId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  type: z.literal('unparsed'),
  provider,
  occurredAt: isoUtc,
});

// MC-SMS-FASTTRACK-002: an authorized merchant sender's payment-looking message whose template the phone does not
// recognise. The phone already screened out OTPs and non-payment text; the backend re-checks and only ever records a
// review candidate. occurredAt is the SMS receipt time; sender is as received, body is the complete eligible text.
export const deviceSmsRawEvent = z.strictObject({
  eventId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  type: z.literal('sms_raw'),
  sender: z.string().min(1).max(40),
  body: z.string().min(1).max(1000),
  parts: z.number().int().min(1).max(20).optional(),
  occurredAt: isoUtc,
});

export const deviceEvent = z.discriminatedUnion('type', [deviceCreditEvent, deviceReversalEvent, deviceUnparsedEvent, deviceSmsRawEvent]);
export const deviceEventsRequest = z.strictObject({ events: z.array(deviceEvent).min(1).max(50) });
/** 024: what /device/events checks as a whole; each event is then checked alone (a bad one is refused by id, not the batch). */
export const deviceEventsEnvelope = z.strictObject({ events: z.array(z.unknown()).min(1).max(50) });
export type DeviceEvent = z.infer<typeof deviceEventsRequest>['events'][number];

const count = z.number().int().min(0).max(1_000_000_000);
export const deviceHeartbeat = z.strictObject({
  smsPermission: z.boolean(),
  queueDepth: z.number().int().min(0).max(100_000),
  appVersion: z.string().max(20),
  lastSmsAt: isoUtc.nullable(),
  // Counts only, never content: SMS broadcasts seen, and how many were ignored / unrecognised bank messages / recognised.
  // MC-TELEBIRR-RECEIVER-001 (all optional, so every older app is still accepted): why a message was not forwarded
  // (other sender, not a payment, capture off), captured / ambiguous, and the upload stages queued -> sent -> server acks.
  stages: z
    .strictObject({
      received: count, ignored: count, unparsed: count, parsed: count, notifications: count.optional(),
      captured: count.optional(), ambiguous: count.optional(), ignSender: count.optional(), ignNotPayment: count.optional(), ignCaptureOff: count.optional(),
      queued: count.optional(), sent: count.optional(), accepted: count.optional(), duplicate: count.optional(), rejected: count.optional(),
      // 024 (optional): whole-request refusals (401), batches left partly unacknowledged, queue files that can never be decrypted,
      // undelivered events dropped at the 30-day limit, raw captures dropped when consent was withdrawn, upload protocol errors (400).
      authRefused: count.optional(), unacked: count.optional(), unreadable: count.optional(), expired: count.optional(), withdrawn: count.optional(), protocolError: count.optional(),
      recovered: count.optional(), // 039: queued by inbox recovery (part of queued, not of received or captured)
    })
    .optional(),
  captureReady: z.boolean().optional(), // the owner's sender list has reached the phone AND the merchant consented
  lastAckAt: isoUtc.nullable().optional(), // the phone's last server acknowledgement of uploaded events
  clockOffsetS: z.number().int().min(-1_000_000_000).max(1_000_000_000).optional(), // server minus phone clock the phone corrects for (0 = within a minute)
  // 024 (optional): consent given (separate from captureReady, which also needs the sender list), the last refusal reason code,
  // the phone's last successful contact and the age of its oldest queued event.
  consent: z.boolean().optional(),
  lastRefusal: z.enum(['stale', 'unknown_or_revoked', 'bad_signature', 'replay', 'malformed', 'other']).nullable().optional(),
  lastSyncAt: isoUtc.nullable().optional(),
  oldestQueuedS: z.number().int().min(0).max(100_000_000).nullable().optional(),
  // 039 (optional): payment messages the phone could not store (an older app adds them to queueDepth), and since when its totals
  // count (null = paired before 0.5.1: SMS totals and upload totals began with different app versions).
  dropped: count.optional(),
  countersSince: isoUtc.nullable().optional(),
});

export type EventAck = { eventId: string; status: 'accepted' | 'duplicate' | 'rejected'; reason?: string };

// ---- Browser -> Worker ----
// Telegram Login Widget payload; verified server-side with the bot token, never trusted as-is.
export const telegramLogin = z.strictObject({
  id: z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]{0,19}$/)]),
  first_name: z.string().max(128).optional(),
  last_name: z.string().max(128).optional(),
  username: z.string().max(64).optional(),
  photo_url: z.string().max(512).optional(),
  auth_date: z.number().int().positive(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});

export const enrollRequest = z.strictObject({
  telegram: telegramLogin,
  ref: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),
  // Self-reported acquisition answer; only used if no first-touch source exists yet. Never an amount.
  source: z.enum(['influencer2', 'client_ads']).optional(), // the two active questionnaire answers (D21)
});

export const claimRequest = z.strictObject({
  provider,
  reference: z.string().min(6).max(40),
  amountMinor: minor,
  payerHint: z.string().max(40).optional(),
});

// Synthetic merchant device for tests: pairs through the admin /paircode flow and signs requests exactly as
// the Android app does (P-256, DER signature over METHOD\nPATH\nTS\nNONCE\nSHA256(body)).
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { ADMIN, call, clock, command, lastReply } from './env.ts';
import { app } from '../../apps/worker/src/index.ts';
import type { Env } from '../../apps/worker/src/core.ts';

export interface Device {
  id: string;
  key: KeyObject;
}

export async function pairDevice(env: Env): Promise<Device> {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  await command(env, ADMIN, '/paircode');
  const code = /: ([A-Z0-9]{8})/.exec(lastReply(ADMIN))![1]!;
  const r = await call(env, 'POST', '/device/pair', { code, publicKeySpki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), label: 'merchant phone (synthetic)' });
  if (r.status !== 200) throw new Error(`pairing failed: ${r.status}`);
  return { id: String(r.json.deviceId), key: privateKey };
}

export async function sendEvents(env: Env, d: Device, events: unknown[]) {
  const text = JSON.stringify({ events });
  const ts = String(clock.now());
  const nonce = randomBytes(16).toString('hex');
  const canonical = `POST\n/device/events\n${ts}\n${nonce}\n${createHash('sha256').update(text).digest('hex')}`;
  const sig = sign('sha256', Buffer.from(canonical), { key: d.key, dsaEncoding: 'der' }).toString('base64');
  const res = await app.request('/device/events', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': d.id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig }, body: text }, env);
  return { status: res.status, json: (await res.json()) as { acks?: { eventId: string; status: string; reason?: string }[]; error?: string } };
}

/** Any other signed device request (e.g. /device/payments), signed as the app signs it. */
export async function signedPost(env: Env, d: Device, path: string, body: unknown) {
  const text = JSON.stringify(body);
  const ts = String(clock.now());
  const nonce = randomBytes(16).toString('hex');
  const sig = sign('sha256', Buffer.from(`POST\n${path}\n${ts}\n${nonce}\n${createHash('sha256').update(text).digest('hex')}`), { key: d.key, dsaEncoding: 'der' }).toString('base64');
  const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': d.id, 'x-timestamp': ts, 'x-nonce': nonce, 'x-signature': sig }, body: text }, env);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> & { payments?: Record<string, unknown>[] } };
}

let seq = 0;
/** A SYNTHETIC credit event. */
export function creditEvent(p: Record<string, unknown> = {}) {
  return {
    eventId: `syn-${Date.now().toString(36)}-${++seq}`,
    type: 'credit',
    provider: 'cbe',
    reference: 'FT00A1234567',
    amountMinor: 315000,
    currency: 'ETB',
    accountRef: '1234',
    payerHint: '9876',
    templateId: 'synthetic-cbe-v1',
    synthetic: true,
    occurredAt: new Date(clock.now() - 60_000).toISOString(),
    ...p,
  };
}

export const receiptKey = (token: string) => createHash('sha256').update(token).digest('hex');

// MC-SUPPORT-DASHBOARD-FINAL-STABILITY-032: extends the FICTIONAL 031 demo world (seed.ts) with what the 032 review needs, through the
// real application logic only: 110 more same-amount CBE SMS, notification delivery states produced by the real outbox against mock
// Telegram (queued, accepted, failed after every retry, outcome unknown), and cases for the live two-reviewer scenes.
import { clock } from '../../../apps/worker/src/core.ts';
import { TelegramApiError, TelegramUncertainError } from '../../../apps/worker/src/telegram/client.ts';
import { processOutbox } from '../../../apps/worker/src/jobs/outbox.ts';
import { mockTelegram } from '../../helpers/env.ts';
import { Demo, MIN, NOW, PEOPLE, ft, tok, type Lang } from '../manual-cbe-031/seed.ts';

export interface Seeded032 {
  /** Verified customers by the state of their invitation message. */
  delivery: Record<'queued' | 'accepted' | 'failed' | 'unknown', { u: string; claimId: string }>;
  /** Open cases for the browser scenes, each with an SMS of its own fee. */
  scene: Record<'approveMobile' | 'rejectMobile' | 'rivalTake' | 'rivalComplete' | 'themes' | 'duplicate', { u: string; claimId: string; ref: string; smsId: string }>;
}

export async function seed032(d: Demo): Promise<Seeded032> {
  const { REV1, REV2 } = PEOPLE;
  // 110 more fictional 3,000 ETB SMS over the last ~2 hours (Kmoney and Bertemios fee): the "many same-amount suggestions" case.
  d.at(NOW - 5_000);
  for (let i = 0; i < 110; i++) await d.sms(tok(`MANY${String(i).padStart(3, '0')}`), '3,000.00', 20_000 + i * 65_000);

  // Open cases for the browser scenes, each with a matching SMS.
  const scene = {} as Seeded032['scene'];
  const names = ['approveMobile', 'rejectMobile', 'rivalTake', 'rivalComplete', 'themes'] as const;
  for (const [i, k] of names.entries()) {
    d.at(NOW - (4 - i) * MIN);
    const u = `79326${i}0000`;
    const lang: Lang = i % 2 ? 'am' : 'en';
    await d.register(u, lang, (['kmoney', 'bertemios', 'direct'] as const)[i % 3]!);
    const ref = ft(`32S${i}SCENE`);
    await d.typeRef(u, lang, ref);
    scene[k] = { u, claimId: d.claimOf(u).id, ref, smsId: await d.sms(tok(`SC${i}`), d.priceOf(u), 20_000) };
  }

  // A Kmoney customer (3,000 ETB) who types the reference already verified for paid customer 0 (also 3,000 ETB): the reviewer may
  // only try that customer's already-allocated SMS, so the refusal is about reuse, not the amount.
  d.at(NOW - 3 * MIN);
  {
    const u = '7932690000';
    await d.register(u, 'en', 'kmoney');
    const ref = ft('31P00PAID');
    await d.typeRef(u, 'en', ref);
    const used = d.q<{ id: string }>(`SELECT id FROM sms_candidates WHERE credit_id IS NOT NULL AND amount_minor = 300000 ORDER BY occurred_at LIMIT 1`).id;
    scene.duplicate = { u, claimId: d.claimOf(u).id, ref, smsId: used };
  }

  // Four verified customers whose invitation message ends in each delivery state (real outbox, mock Telegram).
  const delivery = {} as Seeded032['delivery'];
  const verifyNoFlush = async (who: string, u: string, smsId: string, ref: string) => {
    const c = d.claimOf(u);
    await d.take(who, c.id);
    await d.dash(who, 'POST', `/cbe/sms/${smsId}/reserve`, { claimId: c.id, action: 'reserve' });
    const r = await d.dash(who, 'POST', `/cbe/claims/${c.id}/verify`, { smsCandidateId: smsId, reference: ref, currency: 'ETB', receiverSuffix: '2065', statusWord: 'Completed', amount: d.priceOf(u), transactionAt: new Date(clock.now() - 5_000).toISOString(), evidenceSource: 'sms_and_official_receipt', confirmIndependent: true });
    if (r.status !== 200) d.failures.push(`032 verify ${u}: ${r.status} ${JSON.stringify(r.json)}`);
    return c.id;
  };
  for (const [i, k] of (['accepted', 'failed', 'unknown', 'queued'] as const).entries()) {
    d.at(NOW - (12 - i) * MIN);
    const u = `79327${i}0000`;
    await d.register(u, i % 2 ? 'am' : 'en', 'direct');
    const ref = ft(`32D${i}DLVRY`);
    await d.typeRef(u, i % 2 ? 'am' : 'en', ref);
    const smsId = await d.sms(tok(`DV${i}`), d.priceOf(u));
    const claimId = await verifyNoFlush([REV1, REV2][i % 2]!, u, smsId, ref);
    delivery[k] = { u, claimId };
    if (k === 'accepted') await d.flush();
    if (k === 'unknown') {
      // Telegram created the link but the message's answer was lost: never re-sent automatically (029A).
      mockTelegram.fail = (m) => (m === 'sendMessage' ? new TelegramUncertainError('sendMessage', 'timeout') : undefined);
      await processOutbox(d.env);
      mockTelegram.fail = null;
      d.collect();
    }
    if (k === 'failed') {
      // The invitation link could not be created after every retry (a definite Telegram refusal each time).
      mockTelegram.fail = (m) => (m === 'createChatInviteLink' ? new TelegramApiError('createChatInviteLink', 'Bad Request: demo refusal', 400) : undefined);
      for (let a = 0; a < 6; a++) {
        d.at(clock.now() + 30 * MIN);
        await processOutbox(d.env);
      }
      mockTelegram.fail = null;
      d.collect();
      d.at(NOW - (12 - i) * MIN);
    }
    // 'queued': left in the outbox on purpose (the capture shows it; the demo server sends it on its first request).
  }
  d.at(NOW);
  return { delivery, scene };
}

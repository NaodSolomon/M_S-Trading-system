// OWNER-RUN, read-only (MC-LIVE-CORRECTIONS-019B). Lists the managed-OCR readings the processor cached recently (fields only; the cache
// never holds images, OCR text or names) so a failed receipt can be traced without the receipt: which amounts Mistral's checked reading
// carried, its flags, reasons and check notes. Prints NO reference, name, account or file hash. Opens the state file read-only.
//   VPS:  sudo docker exec -i -e HOURS=48 ms-receipts-staging-receipt-processor-1 node --input-type=module - < scripts/receipt-cache-probe.mjs
import { DatabaseSync } from 'node:sqlite';

const dir = process.env.MANAGED_OCR_STATE_DIR || '/var/lib/receipt-processor';
const env = process.env.MANAGED_OCR_ENVIRONMENT || 'staging';
const since = Date.now() - (Number(process.env.HOURS) || 48) * 3_600_000;
const db = new DatabaseSync(`${dir}/managed-ocr-${env}.sqlite`, { readOnly: true });
const rows = db.prepare('SELECT key, at, value FROM cache WHERE env = ? AND at >= ? ORDER BY at').all(env, since);
for (const r of rows) {
  const v = JSON.parse(r.value);
  const f = v.fields ?? {};
  const policy = String(r.key).split('|').find((p) => /^route-v\d+$/.test(p)) ?? 'unknown';
  console.log(JSON.stringify({ cachedAt: new Date(r.at).toISOString(), policy, provider: f.provider ?? null, reference: f.reference ? 'present' : 'absent', uncertain: !!f.uncertain, conflict: !!f.conflict, amountMinor: f.amountMinor ?? null, feeMinor: f.feeMinor ?? null, totalMinor: f.totalMinor ?? null, reasons: f.reasons ?? [], notes: v.notes ?? [] }));
}
console.log(`${rows.length} cached reading(s) since ${new Date(since).toISOString()}`);

// MC-CBE-ENRICHMENT-008: official CBE digital-receipt retrieval and reading for merchant SMS enrichment. OFF unless the
// owner sets CBE_RECEIPT_ENRICHMENT=on (server.mjs). The Worker leases a receipt link taken from an SMS that an authorized
// merchant device captured (never from a customer); this module fetches it under strict SSRF rules, reads it and posts
// the permitted fields back over the existing authenticated channel. The Worker cross-validates and records them.
//
//   link        exact https://mbreciept.cbe.com.et/<token> (validated again here) ; redirects only to approved CBE hosts
//   network     DNS answers checked at connect time (no rebinding window): private, loopback, link-local, CGNAT,
//               multicast, documentation and IPv4-mapped/translated addresses refused ; per-hop and total timeouts ;
//               response size limit ; identity encoding requested (the JSON alone also accepts bounded gzip) ; no cookies, credentials or browser
//   formats     text/html -> deterministic text extraction (no OCR) ; application/pdf, image/png|jpeg|webp -> the existing
//               reader (Mistral first when MANAGED_OCR=mistral is enabled, local fallback; local only otherwise)
//   privacy     links, documents and field values are never logged ; the document buffer is zeroed after reading
//
// UNVERIFIED against the live CBE service: response formats and the apps.cbe.com.et:100 redirect target are inferred
// from public third-party descriptions. See docs/runbooks/cbe-receipt-enrichment.md for the owner acceptance test.
import { lookup as dnsLookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { LIMITS } from './limits.mjs';
import { sniff } from './sniff.mjs';

const require = createRequire(import.meta.url);
const { CBE_FT_REFERENCE, RECEIPT_TEXT_MAX, extractCbeReceiptText, isCbeReceiptUrl, parseEtbToMinor } = await import(pathToFileURL(require.resolve('@mc/domain')).href);

export const RETRIEVAL = { hopMs: 15_000, totalMs: 25_000, maxBytes: LIMITS.maxBytes, maxRedirects: 3 };

// Redirect targets. mbreciept.cbe.com.et is the observed link host; apps.cbe.com.et:100/?id=... is the PDF endpoint
// public third-party tools describe (inferred, unverified). Anything else, including other cbe.com.et hosts, is refused.
const REDIRECT_HOSTS = {
  'mbreciept.cbe.com.et': { ports: [''], path: /^\/[A-Za-z0-9_-]{1,128}(?:\/[A-Za-z0-9_.-]{1,128}){0,3}$/, query: /^(?:\?[A-Za-z0-9_=&.-]{1,256})?$/ },
  'apps.cbe.com.et': { ports: ['', '100'], path: /^\/$/, query: /^\?id=[A-Za-z0-9]{6,64}$/ },
};

/** An approved official CBE resource a redirect may lead to. */
export function isApprovedRedirect(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const rule = Object.hasOwn(REDIRECT_HOSTS, u.hostname) ? REDIRECT_HOSTS[u.hostname] : null;
  return !!rule && u.protocol === 'https:' && !u.username && !u.password && !u.hash && rule.ports.includes(u.port) && rule.path.test(u.pathname) && rule.query.test(u.search) && !/feedback/i.test(u.pathname);
}

// ---- Destination checks ------------------------------------------------------------------------------------------
const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(net, bits, 'ipv4');
// IPv4-mapped IPv6 (::ffff:0:0/96) is refused in isPublicAddress: in a BlockList that rule would match every IPv4 address.
for (const [net, bits] of [['::', 127], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) blocked.addSubnet(net, bits, 'ipv6');

/** A public unicast address. Anything unparseable is not. */
export function isPublicAddress(ip) {
  const v = isIP(ip);
  if (v === 6) {
    try {
      if (new URL(`http://[${ip}]`).hostname.startsWith('[::ffff:')) return false; // canonical form of any IPv4-mapped spelling
    } catch {
      return false; // zone ids and other forms a URL cannot hold
    }
  }
  return v !== 0 && !blocked.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

export class RetrievalError extends Error {
  constructor(code) {
    super(code);
    this.name = 'RetrievalError';
    this.code = code;
  }
}

/**
 * net/tls `lookup` replacement: resolves, then refuses the connection if ANY answer is non-public. Used by the socket
 * itself, so the address checked is the address connected to.
 */
export function safeLookup(resolve = dnsLookup) {
  return (hostname, options, cb) => {
    resolve(hostname, { all: true }, (err, addrs) => {
      if (err) return cb(new RetrievalError('network'));
      if (!addrs?.length || addrs.some((a) => !isPublicAddress(a.address))) return cb(new RetrievalError('private_destination'));
      if (options?.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

/** One HTTPS GET, never following redirects. Resolves { status, headers, body }; throws RetrievalError. */
export function httpsGet(url, { timeoutMs = RETRIEVAL.hopMs, maxBytes = RETRIEVAL.maxBytes, lookup = safeLookup(), accept = 'text/html,application/pdf,image/png,image/jpeg,image/webp' } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (isIP(u.hostname.replace(/^\[|\]$/g, ''))) return reject(new RetrievalError('host_not_allowed')); // names only
    const fail = (code) => {
      req.destroy();
      reject(new RetrievalError(code));
    };
    const req = httpsRequest(u, { method: 'GET', lookup, agent: false, headers: { accept, 'accept-encoding': 'identity', 'user-agent': 'receipt-processor' } }, (res) => {
      const declared = Number(res.headers['content-length'] ?? 0);
      if (declared > maxBytes) return fail('too_large');
      const chunks = [];
      let n = 0;
      res.on('data', (c) => {
        n += c.length;
        if (n > maxBytes) return fail('too_large');
        chunks.push(c);
      });
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
      });
      res.on('error', () => fail('network'));
    });
    const timer = setTimeout(() => fail('timeout'), timeoutMs);
    req.on('error', (e) => {
      clearTimeout(timer);
      reject(e instanceof RetrievalError ? e : new RetrievalError(e?.cause instanceof RetrievalError ? e.cause.code : 'network'));
    });
    req.end();
  });
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);
const IMAGE = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' };

/** The response's kind ('html' | 'pdf' | 'image') when its declared type and its bytes agree; otherwise null. */
export function contentKind(headers, body) {
  if (headers['content-encoding'] && !/^identity$/i.test(headers['content-encoding'])) return null;
  const mime = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const magic = sniff(body);
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return magic ? null : 'html';
  if (mime === 'application/pdf' || mime === 'application/octet-stream') return magic === 'pdf' ? 'pdf' : null;
  if (IMAGE[mime]) return magic === IMAGE[mime] ? 'image' : null;
  return null;
}

/**
 * Retrieves an official receipt: the starting link must be an exact CBE receipt link and every redirect hop an approved
 * CBE resource. Returns { ok: true, kind, body } or { ok: false, error } (never throws, never echoes the link).
 */
export async function retrieveReceipt(url, { get = httpsGet, now = Date.now, ...limits } = {}) {
  const o = { ...RETRIEVAL, ...limits };
  if (typeof url !== 'string' || !isCbeReceiptUrl(url)) return { ok: false, error: 'host_not_allowed' };
  const deadline = now() + o.totalMs;
  let current = url;
  for (let hop = 0; ; hop++) {
    const left = deadline - now();
    if (left <= 0) return { ok: false, error: 'timeout' };
    let res;
    try {
      res = await get(current, { timeoutMs: Math.min(o.hopMs, left), maxBytes: o.maxBytes });
    } catch (e) {
      return { ok: false, error: e instanceof RetrievalError ? e.code : 'network' };
    }
    if (REDIRECT.has(res.status)) {
      if (hop >= o.maxRedirects) return { ok: false, error: 'too_many_redirects', status: res.status };
      let next;
      try {
        next = new URL(String(res.headers.location ?? ''), current).href;
      } catch {
        return { ok: false, error: 'redirect_not_allowed' };
      }
      if (!res.headers.location || !isApprovedRedirect(next)) return { ok: false, error: 'redirect_not_allowed', status: res.status };
      current = next;
      continue;
    }
    // 020: the provider's own HTTP status travels with a failure (for the sanitized log line only; the Worker never sees it).
    if (res.status === 429 || res.status >= 500) return { ok: false, error: 'unavailable', status: res.status };
    if (res.status !== 200) return { ok: false, error: 'http_error', status: res.status };
    const kind = contentKind(res.headers, res.body);
    if (!kind) return { ok: false, error: 'unsupported', status: res.status };
    return { ok: true, kind, body: res.body };
  }
}

// ---- MC-CBE-JSON-INTEGRATION-016: the receipt page's transaction-detail JSON ----------------------------------------
// OFF unless CBE_RECEIPT_JSON=on (server.mjs). The receipt page is an empty shell that loads this JSON (founder, browser
// developer tools). The token is the one in the validated SMS link and nothing else: the JSON URL is built here on one fixed
// official host and path, no redirect is followed and no URL inside the response (encodedReceipt) is used or compared.
// No browser header, cookie or credential is sent. UNCONFIRMED: whether CBE serves it to a server without the browser's
// application headers; the owner probe (scripts/cbe-receipt-probe.mjs) answers that before the switch is turned on.
const DETAIL_PREFIX = 'https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/';
const DETAIL_MAX_BYTES = 256 * 1024;

/** The transaction-detail URL for an exact official receipt link (token unchanged), or null. */
export function transactionDetailUrl(receiptUrl) {
  return typeof receiptUrl === 'string' && isCbeReceiptUrl(receiptUrl) ? DETAIL_PREFIX + new URL(receiptUrl).pathname.slice(1) : null;
}

// MC-040: CBE's V2 receipt API, as the founder observed it on a genuine receipt page: the page of a `v2-` link asks this address, with the
// link's token unchanged. Older `v2-` links were answered at the legacy address, so the link alone does not tell which one a page uses.
const V2_PREFIX = 'https://mbreciept.cbe.com.et/api/receipt/';

/** The exact addresses at which the official page may ask for THIS link's receipt, and the structure each answers with. [] for any other link. */
export function receiptEndpoints(receiptUrl) {
  const legacy = transactionDetailUrl(receiptUrl);
  if (!legacy) return [];
  const token = new URL(receiptUrl).pathname.slice(1);
  return [{ version: 'legacy', url: legacy }, ...(token.startsWith('v2-') ? [{ version: 'v2', url: V2_PREFIX + token }] : [])];
}

/** One GET of the transaction detail -> { ok: true, data } | { ok: false, error, status? }. Never throws, never echoes the URL. */
export async function retrieveTransactionDetail(receiptUrl, { get = httpsGet, hopMs = RETRIEVAL.hopMs } = {}) {
  const url = transactionDetailUrl(receiptUrl);
  if (!url) return { ok: false, error: 'host_not_allowed' };
  let res;
  try {
    res = await get(url, { timeoutMs: hopMs, maxBytes: DETAIL_MAX_BYTES, accept: 'application/json' });
  } catch (e) {
    return { ok: false, error: e instanceof RetrievalError ? e.code : 'network' };
  }
  const status = res.status;
  try {
    if (REDIRECT.has(status)) return { ok: false, error: 'redirect_not_allowed', status };
    if (status === 429 || status >= 500) return { ok: false, error: 'unavailable', status };
    if (status !== 200) return { ok: false, error: 'http_error', status }; // 401/403: access refused; 404: unknown token
    const mime = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const encoding = String(res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
    // identity is requested; gzip is still accepted because a server may ignore that (017). No other encoding.
    if (!/^(?:identity|gzip)$/.test(encoding) || !/^application\/(?:[a-z.-]+\+)?json$/.test(mime)) return { ok: false, error: 'unsupported', status };
    let body = res.body;
    if (encoding === 'gzip') {
      try {
        body = gunzipSync(res.body, { maxOutputLength: DETAIL_MAX_BYTES }); // compressed size: already capped by httpsGet
      } catch (e) {
        return { ok: false, error: e?.code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'unreadable', status }; // bomb / truncated or corrupt
      }
    }
    let data;
    try {
      data = JSON.parse(body.toString('utf8'));
    } catch {
      return { ok: false, error: 'unreadable', status };
    } finally {
      if (body !== res.body) body.fill(0);
    }
    return data && typeof data === 'object' && !Array.isArray(data) ? { ok: true, data } : { ok: false, error: 'unreadable', status };
  } finally {
    res.body?.fill?.(0);
  }
}

/** MC-CBE-BROWSER-002: the browser transport of the same JSON (cbe-browser.mjs), loaded on demand. Used by the owner probe. */
export const browserTransport = () => import('./cbe-browser.mjs');

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** "3000.00", "3,000.00" -> minor units (integers only); anything else -> null. */
const minor = (v) => (str(v) ? parseEtbToMinor(str(v)) : null);
const ZONED_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
/** An ISO instant WITH its zone -> the Addis Ababa local time as CBE prints it (DD/MM/YYYY HH:MM:SS); anything else -> null. */
function addisPrinted(v) {
  const s = str(v);
  if (!s || !ZONED_ISO.test(s) || Number.isNaN(Date.parse(s))) return null;
  const a = new Date(Date.parse(s) + 3 * 3600_000).toISOString(); // Addis Ababa is UTC+3 all year
  return `${a.slice(8, 10)}/${a.slice(5, 7)}/${a.slice(0, 4)} ${a.slice(11, 19)}`;
}

/**
 * Transaction-detail JSON -> receipt facts for the Worker's unchanged cross-validation. id -> FT reference, amountCredited ->
 * principal, amountDebited -> total debit, creditAccountNo -> receiving account (last 4 digits), creditCurrency -> currency,
 * dateTimes (exactly one zoned instant) -> time, status -> status. Two values of one fact that disagree (an amount and its
 * "...WithCurrency" twin, the ETB debit principal, a total below the principal), more than one time, or a status word in an
 * unexpected shape mark the whole result as a conflict: never credited. Amounts in another currency are not passed.
 */
export function fromTransactionDetail(d) {
  const conflict = [];
  const principal = minor(d.amountCredited);
  const total = minor(d.amountDebited);
  const twin = (withCurrency, value) => {
    const s = str(withCurrency);
    if (s === null) return;
    const m = /^ETB\s*([\d,]+(?:\.\d{2})?)$/.exec(s);
    if (!m || parseEtbToMinor(m[1]) !== value) conflict.push('amount_twin');
  };
  twin(d.amountCreditedWithCurrency, principal);
  twin(d.amountDebitedWithCurrency, total);
  if (str(d.debitAmount) !== null && str(d.debitCurrency)?.toUpperCase() === 'ETB' && minor(d.debitAmount) !== principal) conflict.push('debit_principal');
  if (principal && total && total < principal) conflict.push('total_below_principal');
  const times = Array.isArray(d.dateTimes) ? d.dateTimes : [];
  if (times.length > 1 && new Set(times).size > 1) conflict.push('times');
  const status = str(d.status)?.toLowerCase() ?? null;
  if (status !== null && !/^[a-z]{3,12}$/.test(status)) conflict.push('status_shape');
  const currency = str(d.creditCurrency)?.toUpperCase() ?? null;
  const etb = currency === 'ETB';
  const reference = str(d.id)?.toUpperCase() ?? null;
  return enrichmentFields({
    provider: 'cbe',
    reference: reference && CBE_FT_REFERENCE.test(reference) ? reference : undefined,
    amountMinor: etb ? principal : undefined,
    totalMinor: etb ? total : undefined,
    currency: currency ?? undefined,
    receiverSuffix: /(\d{4})$/.exec(str(d.creditAccountNo) ?? '')?.[1],
    payerSuffix: /(\d{4})$/.exec(str(d.debitAccountNo) ?? '')?.[1],
    payerName: str(d.debitAccountHolder) ?? undefined,
    recipientName: str(d.creditAccountHolder) ?? undefined,
    occurredAt: times.length >= 1 ? addisPrinted(times[0]) : undefined,
    status: status ?? undefined,
    conflict: conflict.length > 0,
  });
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** "3,150.00 ETB" -> { currency, value (minor units, null when zero) }; anything else -> null. */
function printedMoney(v) {
  const m = /^([\d,]+\.\d{2}) ([A-Z]{3})$/.exec(str(v)?.replace(/\s+/g, ' ') ?? '');
  return m ? { currency: m[2], value: parseEtbToMinor(m[1]) } : null;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 24, 2026, 7:45 PM" (Addis Ababa time as CBE prints it) -> "2026-12-24 19:45:00", which reads one way only; anything else -> null. */
function printedV2Time(v) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) ([AP])M$/.exec(str(v)?.replace(/\s+/g, ' ') ?? '');
  if (!m) return null;
  const [month, day, hour] = [MONTHS.indexOf(m[1]) + 1, Number(m[2]), Number(m[4])];
  const date = new Date(Date.UTC(Number(m[3]), month - 1, day)); // a day that does not exist lands in another month
  if (!month || date.getUTCMonth() !== month - 1 || hour < 1 || hour > 12 || Number(m[5]) > 59) return null;
  return `${date.toISOString().slice(0, 10)} ${String((hour % 12) + (m[6] === 'P' ? 12 : 0)).padStart(2, '0')}:${m[5]}:00`;
}

/**
 * MC-040: V2 receipt JSON -> the same receipt facts, each from its one named field: payment.referenceNo (company.vatReceiptNo is another
 * number and is never read), payment.amount = principal, payment.receiverAccount / payerAccount (last 4 digits), payment.status,
 * payment.dateTime. commission, vatOnCommission and totalDebited are informational; a total below the principal or in another currency
 * contradicts it. What is missing or written in any other way is left out, and the Worker then credits nothing.
 */
function fromReceiptV2(p) {
  const [amount, total, fee, vat] = [p.amount, p.totalDebited, p.commission, p.vatOnCommission].map(printedMoney);
  const etb = (m) => (m?.currency === 'ETB' && m.value ? m.value : undefined);
  const status = str(p.status)?.toLowerCase();
  const reference = str(p.referenceNo)?.toUpperCase();
  return enrichmentFields({
    provider: 'cbe',
    reference: reference && CBE_FT_REFERENCE.test(reference) ? reference : undefined,
    amountMinor: etb(amount),
    totalMinor: etb(total),
    feeMinor: etb(fee),
    vatMinor: etb(vat),
    currency: amount?.currency,
    receiverSuffix: /(\d{4})$/.exec(str(p.receiverAccount) ?? '')?.[1],
    payerSuffix: /(\d{4})$/.exec(str(p.payerAccount) ?? '')?.[1],
    payerName: str(p.payer) ?? undefined,
    recipientName: str(p.receiver) ?? undefined,
    occurredAt: printedV2Time(p.dateTime) ?? undefined,
    status,
    conflict: (!!status && !/^[a-z]{3,12}$/.test(status)) || (!!amount && !!total && (total.currency !== amount.currency || (total.value ?? 0) < (amount.value ?? 0))),
  });
}

/** Official JSON -> receipt facts by the structure that belongs to the address it came from; null when it is not that structure. */
export function officialReceiptFacts(data, version = 'legacy') {
  if (version === 'v2') return isObject(data.payment) ? fromReceiptV2(data.payment) : null;
  return data.id !== undefined || data.amountCredited !== undefined ? fromTransactionDetail(data) : null;
}

// ---- Reading -------------------------------------------------------------------------------------------------------
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** Visible text of an HTML page, one block per line. Scripts, styles and comments are dropped; nothing is executed. */
export function htmlToText(html) {
  return String(html)
    .slice(0, 400_000) // markup is bounded by the response size limit; this bounds the regex work
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table|\/section|\/header|\/footer)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
      const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    })
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, RECEIPT_TEXT_MAX);
}

// The Worker's strict enrichmentResult schema: a field in any other shape would refuse the whole result, so it is dropped here.
const NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{1,79}$/u;
const PATTERNS = { provider: /^(cbe|telebirr)$/, reference: /^[A-Z0-9]{6,32}$/, receiptId: /^[A-Z0-9]{6,40}$/, currency: /^[A-Z]{3}$/, occurredAt: /^[\w ,:/.-]{6,40}$/, payerName: NAME, payerSuffix: /^\d{4}$/, receiverSuffix: /^\d{4}$/, recipientName: NAME, status: /^[a-z]{3,12}$/ };
const MINOR = ['amountMinor', 'feeMinor', 'vatMinor', 'totalMinor'];
export function enrichmentFields(f) {
  const out = {};
  for (const [k, re] of Object.entries(PATTERNS)) if (typeof f[k] === 'string' && re.test(f[k])) out[k] = f[k];
  for (const k of MINOR) if (Number.isSafeInteger(f[k]) && f[k] > 0 && f[k] <= 100_000_000) out[k] = f[k];
  if (f.conflict) out.conflict = true;
  if (f.uncertain) out.uncertain = true;
  return out;
}

/**
 * The existing reader's result (PDF text layer, local OCR, or Mistral first when enabled) -> receipt facts. Only a CBE
 * FT reference counts as the transaction reference; the reader's internal currency is passed only when it is ETB.
 */
export function fromReaderResult(r) {
  const { cbe, ...f } = r.fields ?? {};
  // WO-05: the CBE reading of the same text (profile 'cbe-receipt') decides the identifiers: the reference only when exactly
  // one FT number is printed, the receipt number kept apart, a conflict only for two different FT numbers. Amounts, date,
  // status and currency stay the reader's (its currency check may have withheld a non-ETB amount).
  if (cbe) {
    const etb = f.currency === undefined || f.currency === 'ETB';
    return enrichmentFields({
      ...f,
      reference: typeof cbe.reference === 'string' && CBE_FT_REFERENCE.test(cbe.reference) ? cbe.reference : undefined,
      receiptId: cbe.receiptId,
      payerName: cbe.payerName ?? f.payerName,
      recipientName: cbe.recipientName,
      feeMinor: etb ? cbe.feeMinor : undefined,
      vatMinor: etb ? cbe.vatMinor : undefined,
      conflict: cbe.conflict,
      uncertain: f.uncertain && f.reference === cbe.reference,
      currency: f.currency === 'ETB' ? 'ETB' : undefined,
    });
  }
  return enrichmentFields({
    ...f,
    reference: typeof f.reference === 'string' && CBE_FT_REFERENCE.test(f.reference) ? f.reference : undefined,
    currency: f.currency === 'ETB' ? 'ETB' : undefined,
  });
}

const READER_ERROR = { unsupported: 'unsupported', too_large: 'too_large', encrypted: 'unsupported', malformed: 'unsupported', unreadable: 'unreadable', timeout: 'timeout' };
const routeOf = (r, fallback) => (typeof r?.diagnostics?.route === 'string' && /^[a-z_]{2,40}$/.test(r.diagnostics.route) ? r.diagnostics.route : fallback);

/**
 * Retrieves and reads one official receipt -> the result the Worker accepts. Never throws. With `detail` (CBE_RECEIPT_JSON=on)
 * the transaction-detail JSON comes first: a transaction in it is the answer, whatever the cross-validation will make of it (a
 * contradiction there is never "repaired" by reading the page), and neither is a refusal (401/403). Only when the JSON cannot
 * be had for another reason (timeout, unavailable, not JSON) does the page path run.
 */
export async function enrichReceipt(url, { reader, retrieve = retrieveReceipt, detail = null, trace = null, pageFallback = true } = {}) {
  // MC-LIVE-CORRECTIONS-021 (D-126): in the Mistral-led mode the transaction-detail JSON is the ONLY automatic retrieval. No page, PDF or
  // image is fetched or read; a JSON failure is reported as it is (timeout/unavailable/network retried by the Worker, the rest final).
  if (!pageFallback && !detail) return { ok: false, error: 'unavailable' }; // JSON switched off: nothing is retrieved, the evidence waits
  let jsonError = null;
  if (detail) {
    const t0 = Date.now();
    const j = await detail(url).catch(() => ({ ok: false, error: 'internal' }));
    const fields = j.ok ? officialReceiptFacts(j.data, j.version) : null;
    const category = j.ok && !fields && j.version ? 'schema_not_recognized' : j.category; // 040
    trace?.push({ route: 'json', status: Number.isInteger(j.status) ? j.status : j.ok ? 200 : null, error: j.ok ? null : j.error, ms: Date.now() - t0, ...(category ? { category } : {}), ...(j.version ? { version: j.version } : {}), ...(j.observed ? { observed: j.observed } : {}), ...(j.refused || j.status === 401 || j.status === 403 ? { refused: true } : {}) });
    if (fields) return { ok: true, source: 'json', route: 'deterministic', fields };
    jsonError = j.ok ? 'unreadable' : j.error;
    // CBE refused (or, through the browser, challenged): final, no other route tried (017, MC-CBE-BROWSER-002)
    if (j.status === 401 || j.status === 403 || j.refused === true) return { ok: false, error: jsonError };
    if (!pageFallback) return { ok: false, error: jsonError };
  }
  const res = await readPage(url, { reader, retrieve, trace });
  // The page could not be read either: the JSON's reason is the more useful one (and a transient one is retried by the Worker).
  return !res.ok && res.error === 'unreadable' && jsonError ? { ok: false, error: jsonError } : res;
}

async function readPage(url, { reader, retrieve, trace }) {
  const t0 = Date.now();
  const got = await retrieve(url);
  trace?.push({ route: 'page', status: Number.isInteger(got.status) ? got.status : got.ok ? 200 : null, error: got.ok ? null : got.error, ms: Date.now() - t0 });
  if (!got.ok) return { ok: false, error: got.error };
  try {
    if (got.kind === 'html') {
      const fields = enrichmentFields(extractCbeReceiptText(htmlToText(got.body.toString('utf8'))));
      // A page whose receipt is drawn by JavaScript (or is an error page) yields nothing: manual review, no browser.
      if (!fields.amountMinor && !fields.reference) return { ok: false, error: 'unreadable' };
      return { ok: true, source: 'html', route: 'deterministic', fields };
    }
    const read = await reader.read(new Uint8Array(got.body.buffer, got.body.byteOffset, got.body.byteLength), { profile: 'cbe-receipt' });
    if (!read?.ok) return { ok: false, error: READER_ERROR[read?.error] ?? 'internal' };
    return { ok: true, source: got.kind, route: routeOf(read, 'local'), fields: fromReaderResult(read) };
  } catch {
    return { ok: false, error: 'internal' };
  } finally {
    got.body.fill(0);
  }
}

// The Worker's own retry rule (apps/worker/src/merchant/index.ts RETRYABLE), repeated here for the log line only.
const RETRYABLE = new Set(['timeout', 'unavailable', 'network']);
const safe = (v) => (/^[a-z_]{1,40}$/.test(String(v)) ? v : 'other');
const notObserved = (s) => s.category === 'transaction_response_not_observed';
/**
 * MC-LIVE-CORRECTIONS-020 (WO-04): one sanitized log line per enrichment. Each route tried (json = transaction detail, page =
 * official receipt page) with CBE's own HTTP status, the error class and its duration; then the outcome, whether the Worker
 * retries it, and the Worker's answer to the result post (a different HTTP exchange). Never a URL, token, reference, name,
 * account, amount or body: only route names, integers and the fixed error codes.
 */
export function describeEnrichment(jobId, trace, result, workerStatus) {
  const steps = trace.map((s) => `route=${s.route === 'json' ? 'json' : 'page'} cbe_http_status=${Number.isInteger(s.status) ? s.status : 'none'} error=${s.error ? safe(s.error) : 'none'}${s.version === 'v2' ? ' api=v2' : ''}${s.category ? ` category=${/^[a-z0-9_]{1,40}$/.test(s.category) ? s.category : 'other'}` : ''}${/^[\w=., -]{1,400}$/.test(s.observed ?? '') ? ` ${s.observed}` : ''} ms=${Math.max(0, Math.round(s.ms) || 0)}`);
  // 039: 'limited' = the page loaded but its transaction response was not seen: the Worker tries that at most three times.
  const retryable = trace.some(notObserved) ? 'limited' : RETRYABLE.has(result.error);
  const outcome = result.ok ? `ok source=${safe(result.source)} route=${safe(result.route)} fields=${Object.keys(result.fields).length}` : `${safe(result.error)} retryable=${retryable}`;
  return `CBE enrichment ${String(jobId).replace(/[^\w]/g, '').slice(0, 6)}... ${[...steps, `outcome=${outcome}`].join(' | ')} (worker_post_http_status=${workerStatus})`;
}

/** One reader at a time: the isolated child's job timer starts at send, so concurrent jobs could time each other out. */
export function serialReader(reader) {
  let tail = Promise.resolve();
  return {
    ...reader,
    read(bytes, opts) {
      const p = tail.then(() => reader.read(bytes, opts));
      tail = p.catch(() => {});
      return p;
    },
    close: () => reader.close(),
  };
}

/**
 * Lease -> retrieve/read -> post, one receipt per call. Returns 'idle' (nothing due), 'done' or 'error'. Transient
 * failures are the Worker's to retry (bounded attempts with backoff); this never loops on a receipt itself.
 */
export function createEnrichmentWorker({ api, reader, retrieve = retrieveReceipt, detail = null, log = () => {}, pageFallback = true, onLease = () => {} }) {
  async function runOnce() {
    let job;
    try {
      const res = await api('/receipts/enrichment/lease', { method: 'POST' });
      if (res.status === 204) return 'idle';
      if (res.status !== 200) return log(`enrichment lease: worker_http_status=${res.status}`), 'error';
      job = await res.json();
      onLease(job); // 033N: counts and the Worker's ageMs only
    } catch (e) {
      return log(`enrichment lease failed (${e?.name ?? 'error'})`), 'error';
    }
    const trace = [];
    const result = await enrichReceipt(job.url, { reader, retrieve, detail, trace, pageFallback });
    job.url = null;
    // 027: a failure carries CBE's own status code (number only) so the Worker's audit and alert can name it; a pre-027 Worker
    // refuses the extra field (400), so the result is sent once more without it.
    const status = trace.findLast?.((s) => Number.isInteger(s.status))?.status;
    const withStatus = !result.ok && Number.isInteger(status) && status >= 100 && status <= 599 ? { ...result, httpStatus: status, ...(trace.some((s) => s.refused) ? { refused: true } : {}) } : null;
    // 039: asks the Worker for its short retry (never set together with an HTTP status: none was seen). A Worker before 039 ignores it.
    const unseen = !result.ok && trace.some(notObserved) ? { ...result, notObserved: true } : null;
    const post = (body) => api(`/receipts/enrichment/${encodeURIComponent(job.id)}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease ?? '' }, body: JSON.stringify(body) });
    try {
      let res = await post(withStatus ?? unseen ?? result);
      if (withStatus && res.status === 400) res = await post(result);
      log(describeEnrichment(job.id, trace, result, res.status));
      return res.ok ? 'done' : 'error';
    } catch (e) {
      log(`enrichment ${String(job.id).slice(0, 6)}... post failed (${e?.name ?? 'error'}); the lease expires and the Worker re-offers it`);
      return 'error';
    }
  }
  return { runOnce };
}

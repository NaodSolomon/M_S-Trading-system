// MC-CBE-ENRICHMENT-008: official CBE digital-receipt retrieval and reading for merchant SMS enrichment. OFF unless the
// owner sets CBE_RECEIPT_ENRICHMENT=on (server.mjs). The Worker leases a receipt link taken from an SMS that an authorized
// merchant device captured (never from a customer); this module fetches it under strict SSRF rules, reads it and posts
// the permitted fields back over the existing authenticated channel. The Worker cross-validates and records them.
//
//   link        exact https://mbreciept.cbe.com.et/<token> (validated again here) ; redirects only to approved CBE hosts
//   network     DNS answers checked at connect time (no rebinding window): private, loopback, link-local, CGNAT,
//               multicast, documentation and IPv4-mapped/translated addresses refused ; per-hop and total timeouts ;
//               response size limit ; identity encoding only ; no cookies, credentials or browser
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
import { LIMITS } from './limits.mjs';
import { sniff } from './sniff.mjs';

const require = createRequire(import.meta.url);
const { CBE_FT_REFERENCE, RECEIPT_TEXT_MAX, extractCbeReceiptText, isCbeReceiptUrl } = await import(pathToFileURL(require.resolve('@mc/domain')).href);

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
export function httpsGet(url, { timeoutMs = RETRIEVAL.hopMs, maxBytes = RETRIEVAL.maxBytes, lookup = safeLookup() } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (isIP(u.hostname.replace(/^\[|\]$/g, ''))) return reject(new RetrievalError('host_not_allowed')); // names only
    const fail = (code) => {
      req.destroy();
      reject(new RetrievalError(code));
    };
    const req = httpsRequest(u, { method: 'GET', lookup, agent: false, headers: { accept: 'text/html,application/pdf,image/png,image/jpeg,image/webp', 'accept-encoding': 'identity', 'user-agent': 'receipt-processor' } }, (res) => {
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
      if (hop >= o.maxRedirects) return { ok: false, error: 'too_many_redirects' };
      let next;
      try {
        next = new URL(String(res.headers.location ?? ''), current).href;
      } catch {
        return { ok: false, error: 'redirect_not_allowed' };
      }
      if (!res.headers.location || !isApprovedRedirect(next)) return { ok: false, error: 'redirect_not_allowed' };
      current = next;
      continue;
    }
    if (res.status === 429 || res.status >= 500) return { ok: false, error: 'unavailable' };
    if (res.status !== 200) return { ok: false, error: 'http_error' };
    const kind = contentKind(res.headers, res.body);
    if (!kind) return { ok: false, error: 'unsupported' };
    return { ok: true, kind, body: res.body };
  }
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

/** Retrieves and reads one official receipt -> the result the Worker accepts. Never throws. */
export async function enrichReceipt(url, { reader, retrieve = retrieveReceipt } = {}) {
  const got = await retrieve(url);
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
export function createEnrichmentWorker({ api, reader, retrieve = retrieveReceipt, log = () => {} }) {
  async function runOnce() {
    let job;
    try {
      const res = await api('/receipts/enrichment/lease', { method: 'POST' });
      if (res.status === 204) return 'idle';
      if (res.status !== 200) return log(`enrichment lease: HTTP ${res.status}`), 'error';
      job = await res.json();
    } catch (e) {
      return log(`enrichment lease failed (${e?.name ?? 'error'})`), 'error';
    }
    const result = await enrichReceipt(job.url, { reader, retrieve });
    job.url = null;
    try {
      const res = await api(`/receipts/enrichment/${encodeURIComponent(job.id)}/result`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-receipt-lease': job.lease ?? '' }, body: JSON.stringify(result) });
      log(`enrichment ${String(job.id).slice(0, 6)}... -> ${result.ok ? `${result.source}:${result.route} fields:${Object.keys(result.fields).length}` : result.error} (post ${res.status})`);
      return res.ok ? 'done' : 'error';
    } catch (e) {
      log(`enrichment ${String(job.id).slice(0, 6)}... post failed (${e?.name ?? 'error'}); the lease expires and the Worker re-offers it`);
      return 'error';
    }
  }
  return { runOnce };
}

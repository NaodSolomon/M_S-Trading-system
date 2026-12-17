// MC-CBE-BROWSER-002: the official transaction-detail JSON as the receipt page's OWN request in headless Chromium. Selected only
// by CBE_RECEIPT_RETRIEVAL=browser_json (server.mjs) and only with CBE_AUTOMATED_ACCESS_AUTHORIZED=yes; otherwise unused.
// playwright-core is loaded on first use (dynamic import): the default image has no browser and never loads it.
//
// Same result contract as retrieveTransactionDetail ({ ok: true, data } | { ok: false, error, status? }), so the mapper, the
// enrichment worker and the Worker's retry rule are unchanged. Extra, log-only: `category` (the fine-grained reason) and
// `refused` (401/403/access challenge: final, no other transport is tried).
//
// Controls (MC-CBE-BROWSER-001, all kept): exact official link (the processor's own check) ; authorization gate ; the two official
// names resolved once, every answer public, and pinned in Chromium (--host-resolver-rules, MAP * ~NOTFOUND, no proxy) ; every
// request https, default port, official host or aborted ; redirects judged by Location ; fresh context, no profile, cookies,
// downloads, service workers or permissions ; 256 KiB detail cap, 5 MiB total (CDP) ; 20 s navigation, 30 s total ; one browser at
// a time ; everything closed in `finally`. It never sends a request of its own: only the page's response for the SAME token
// (GET, https, mb.cbe.com.et, exact path) is read, the first one only. No stealth, user-agent change, cookie import or retry.
import { lookup as dnsLookup } from 'node:dns/promises';
import { isPublicAddress, transactionDetailUrl } from './cbe-receipt.mjs';

const PAGE_HOST = 'mbreciept.cbe.com.et';
const API_HOST = 'mb.cbe.com.et';
export const ALLOWED_HOSTS = new Set([PAGE_HOST, API_HOST]);
const LIMITS = { launchMs: 15_000, navMs: 20_000, totalMs: 30_000, closeMs: 5_000, detailBytes: 256 * 1024, totalBytes: 5 * 1024 * 1024 };
const DROPPED_TYPES = new Set(['image', 'media', 'font']); // never needed for the JSON; saves bandwidth and memory
const CHALLENGE = /captcha|challenge|just a moment|verify you are human|turnstile/i;

const timer = (ms) => {
  let id;
  return { promise: new Promise((r) => (id = setTimeout(r, ms))), cancel: () => clearTimeout(id) };
};
const sanitizedHost = (h) => (/^[a-z0-9.-]{1,80}$/.test(h) ? h : 'invalid-host');
const official = (u) => u.protocol === 'https:' && u.port === '' && !u.username && !u.password && ALLOWED_HOSTS.has(u.hostname);

/** Chromium --host-resolver-rules: the checked public address for each official host, every other name unresolvable. */
export function hostRules(pins) {
  return [...[...pins].map(([host, addr]) => `MAP ${host} ${addr}`), 'MAP * ~NOTFOUND'].join(',');
}

/** Resolve the official hosts and refuse any that is not purely public (the pinned address is the one Chromium connects to). */
async function pinOfficialHosts(resolve) {
  const pins = new Map();
  for (const host of ALLOWED_HOSTS) {
    let addrs;
    try {
      addrs = await resolve(host, { all: true });
    } catch {
      return { error: 'dns_failure' };
    }
    if (!addrs?.length || addrs.some((a) => !isPublicAddress(a.address))) return { error: 'destination_blocked' };
    const a = addrs.find((x) => x.family === 4) ?? addrs[0];
    pins.set(host, a.family === 6 ? `[${a.address}]` : a.address);
  }
  return { pins };
}

export const statusCategory = (s) => (s === 401 ? 'http_401' : s === 403 ? 'http_403' : s === 404 ? 'http_404' : s === 429 ? 'http_429' : s >= 500 ? 'http_5xx' : 'http_other');

function navigationErrorCategory(e, blockedNavigation) {
  const s = String(e?.message ?? e);
  if (e?.name === 'TimeoutError') return 'navigation_timeout';
  if (/ERR_NAME_NOT_RESOLVED/.test(s)) return 'dns_failure';
  if (/ERR_CERT|ERR_SSL|ERR_TLS|ERR_BAD_SSL/.test(s)) return 'tls_failure';
  if (/ERR_BLOCKED_BY_CLIENT/.test(s) && blockedNavigation) return blockedNavigation;
  return 'navigation_failed';
}

const transportReport = () => ({
  browserStarted: false,
  navigationSucceeded: false,
  pageHttpStatus: null,
  transactionResponseObserved: false,
  transactionHttpStatus: null,
  validJson: false,
  observed: { responses: 0, blockedRequests: 0, blockedHosts: [] },
  browserStartMs: null,
  elapsedMs: 0,
  cleanedUp: null,
});

async function run(link, o) {
  const t0 = Date.now();
  const report = transportReport();
  const done = (category, data) => ((report.elapsedMs = Date.now() - t0), { category, data, report });
  const detailUrl = typeof link === 'string' ? transactionDetailUrl(link) : null; // the processor's exact-link validation
  if (!detailUrl) return done('invalid_link');
  if (o.authorized !== true) return done('authorization_not_confirmed'); // strictly the boolean: a stray "yes"/"no" string is not consent
  const expectedPath = new URL(detailUrl).pathname; // the SAME token as the link, nothing else is correlated

  const pinned = await pinOfficialHosts(o.resolve ?? dnsLookup);
  if (pinned.error) return done(pinned.error);

  let browser;
  try {
    const chromium = o.chromium ?? (await import('playwright-core')).chromium; // absent in the default image: a safe failure
    browser = await chromium.launch({
      headless: true,
      executablePath: o.executablePath || undefined,
      timeout: LIMITS.launchMs,
      handleSIGINT: o.handleSIGINT === true, // the processor's own Ctrl+C handler finishes the job; Playwright's would exit
      handleSIGTERM: true,
      handleSIGHUP: true,
      args: [`--host-resolver-rules=${hostRules(pinned.pins)}`, '--no-proxy-server', '--disable-dev-shm-usage'],
    });
  } catch {
    return done('browser_start_failed');
  }
  report.browserStarted = true;
  report.browserStartMs = Date.now() - t0;
  o.onBrowser?.(browser);

  const deadline = timer(o.totalMs ?? LIMITS.totalMs);
  let context;
  try {
    context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', permissions: [], viewport: { width: 800, height: 600 } }); // no profile, no cookies kept
    const page = await context.newPage();

    let settled = false;
    let finish;
    const outcome = new Promise((r) => (finish = (v) => (settled ? undefined : ((settled = true), r(v)))));
    const blockedHosts = new Set();
    let blockedNavigation = null;
    let detailWork = null;
    let received = 0;
    let oversized = false;

    o.signal?.addEventListener('abort', () => finish({ kind: 'cancelled' }), { once: true });
    if (o.signal?.aborted) finish({ kind: 'cancelled' });
    deadline.promise.then(() => finish({ kind: 'deadline' }));

    await context.route('**/*', async (route) => {
      const req = route.request();
      try {
        const u = new URL(req.url());
        if (!official(u)) {
          report.observed.blockedRequests++;
          blockedHosts.add(sanitizedHost(u.hostname));
          if (req.isNavigationRequest()) blockedNavigation = req.redirectedFrom() ? 'redirect_blocked' : 'destination_blocked';
          return await route.abort('blockedbyclient');
        }
        if (o.blockResources !== false && DROPPED_TYPES.has(req.resourceType())) return await route.abort('blockedbyclient');
        if (o.fulfill) return await route.fulfill(await o.fulfill(u, req)); // test seam: a local stand-in for the official site
        return await route.continue();
      } catch {
        /* the page was closed while the request was pending */
      }
    });

    try {
      const cdp = await context.newCDPSession(page); // bounds what a page may download in total
      await cdp.send('Network.enable');
      cdp.on('Network.dataReceived', (e) => {
        received += e.dataLength;
        if (received > LIMITS.totalBytes) {
          oversized = true;
          finish({ kind: 'oversized' });
        }
      });
    } catch {
      /* the per-response size checks below still apply */
    }

    async function handleDetail(res) {
      report.transactionResponseObserved = true;
      report.transactionHttpStatus = res.status();
      if (res.status() !== 200) return finish({ kind: 'detail_status', status: res.status() });
      const h = res.headers();
      const declared = Number(h['content-length'] ?? 0);
      if (declared > LIMITS.detailBytes) return finish({ kind: 'oversized' });
      let body;
      try {
        body = await res.body();
      } catch {
        return finish({ kind: 'detail_unreadable' });
      }
      if (oversized || body.length > LIMITS.detailBytes) return finish({ kind: 'oversized' });
      let data = null;
      try {
        if (/^application\/(?:[a-z.-]+\+)?json$/.test(String(h['content-type'] ?? '').split(';')[0].trim().toLowerCase())) data = JSON.parse(body.toString('utf8'));
      } catch {
        data = null;
      }
      body.fill(0);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return finish({ kind: 'invalid_json' });
      report.validJson = true;
      finish({ kind: 'detail', data });
    }

    page.on('response', (res) => {
      report.observed.responses++;
      try {
        const u = new URL(res.url());
        const isMainDocument = res.request().isNavigationRequest() && res.frame() === page.mainFrame();
        if (isMainDocument && res.status() >= 300 && res.status() < 400) {
          // Chromium follows redirects itself, so judge the Location here: only another official https URL may be followed.
          const to = new URL(res.headers().location ?? '', res.url());
          if (!official(to)) {
            report.observed.blockedRequests++;
            blockedHosts.add(sanitizedHost(to.hostname));
            finish({ kind: 'redirect_blocked' });
          }
        } else if (isMainDocument && u.hostname === PAGE_HOST) {
          report.pageHttpStatus = res.status();
          const status = res.status();
          if (status === 401 || status === 403 || status === 404 || status === 429 || status >= 500) {
            // An explicit refusal or error ends the run: read at most the first 64 KiB to tell a challenge from a plain refusal.
            const challenged = res.headers()['cf-mitigated'] === 'challenge';
            res.text().then(
              (t) => finish({ kind: 'page_status', status, challenged: challenged || CHALLENGE.test(t.slice(0, 65_536)) }),
              () => finish({ kind: 'page_status', status, challenged }),
            );
          }
        } else if (!detailWork && official(u) && u.hostname === API_HOST && u.pathname === expectedPath && res.request().method() === 'GET') {
          detailWork = handleDetail(res); // the first response for this token only; a later duplicate is ignored
        }
      } catch {
        /* an unparseable URL is not the expected response */
      }
    });

    page.goto(link, { waitUntil: 'domcontentloaded', timeout: o.navMs ?? LIMITS.navMs }).then(
      async () => {
        report.navigationSucceeded = true;
        // Event-driven end of the page's own loading: no new request for 500 ms.
        await page.waitForLoadState('networkidle', { timeout: LIMITS.totalMs }).catch(() => {});
        await detailWork;
        finish({ kind: 'idle' });
      },
      async (e) => {
        await detailWork;
        finish({ kind: 'nav_error', e });
      },
    );

    const out = await outcome;
    report.observed.blockedHosts = [...blockedHosts].slice(0, 10);
    if (out.kind === 'detail') return done(null, out.data);
    if (out.kind === 'detail_status') return done(statusCategory(out.status));
    if (out.kind === 'invalid_json' || out.kind === 'detail_unreadable') return done('invalid_json');
    if (out.kind === 'oversized') return done('response_too_large');
    if (out.kind === 'page_status') return done(out.challenged ? 'access_challenge' : statusCategory(out.status));
    if (out.kind === 'nav_error') return done(navigationErrorCategory(out.e, blockedNavigation));
    if (out.kind === 'redirect_blocked') return done('redirect_blocked');
    if (out.kind === 'cancelled') return done('cancelled');
    if (out.kind === 'deadline') return done('transaction_response_timeout');
    // idle: the page finished loading without the expected response. A 200 challenge page looks exactly like that.
    const text = await page.content().catch(() => '');
    return done(CHALLENGE.test(text.slice(0, 65_536)) ? 'access_challenge' : 'transaction_response_not_observed');
  } finally {
    deadline.cancel();
    const bounded = (p) => Promise.race([p.catch(() => {}), timer(LIMITS.closeMs).promise]);
    if (context) await bounded(context.close());
    await bounded(browser.close());
    report.cleanedUp = !browser.isConnected();
  }
}

// One browser at a time in this process (processor and probe alike), even when called concurrently.
let queue = Promise.resolve();

/**
 * Opens the official receipt page and observes its own transaction-detail response.
 * -> { category: null | string, data?: object (only when category is null), report: transport facts (no values) }
 * @param {string} link the official receipt link (never logged)
 * @param {{authorized?: boolean, executablePath?: string, blockResources?: boolean, navMs?: number, totalMs?: number,
 *   signal?: AbortSignal, resolve?: Function, fulfill?: Function, onBrowser?: Function, chromium?: object, handleSIGINT?: boolean}} [o]
 */
export function observeTransactionDetail(link, o = {}) {
  const result = queue.then(() => run(link, o));
  queue = result.catch(() => {});
  return result;
}

// The direct transport's error vocabulary (the Worker retries timeout, unavailable and network only; everything else is final).
const ERROR = {
  invalid_link: 'host_not_allowed',
  authorization_not_confirmed: 'internal',
  dns_failure: 'network',
  destination_blocked: 'private_destination',
  browser_start_failed: 'internal',
  navigation_timeout: 'timeout',
  transaction_response_timeout: 'timeout',
  tls_failure: 'network',
  navigation_failed: 'network',
  redirect_blocked: 'redirect_not_allowed',
  http_401: 'http_error',
  http_403: 'http_error',
  http_404: 'http_error',
  http_other: 'http_error',
  http_429: 'unavailable',
  http_5xx: 'unavailable',
  access_challenge: 'http_error',
  transaction_response_not_observed: 'unsupported',
  invalid_json: 'unreadable',
  response_too_large: 'too_large',
  cancelled: 'internal',
};
const REFUSED = new Set(['http_401', 'http_403', 'access_challenge']);

/**
 * Drop-in for retrieveTransactionDetail: { ok: true, data } | { ok: false, error, status?, category, refused? }. Never throws,
 * never echoes the link. Without `authorized: true` nothing is resolved or launched.
 */
export async function retrieveTransactionDetailViaBrowser(receiptUrl, o = {}) {
  let r;
  try {
    r = await observeTransactionDetail(receiptUrl, o);
  } catch {
    return { ok: false, error: 'internal', category: 'internal' };
  }
  if (r.category === null) return { ok: true, data: r.data };
  // CBE's own HTTP status, as the direct transport reports it: the detail response's, or the page's when the page itself refused.
  const status = r.report.transactionHttpStatus ?? (/^(?:http_|access_challenge$)/.test(r.category) ? r.report.pageHttpStatus : null);
  const redirect = r.category === 'http_other' && status >= 300 && status < 400;
  return {
    ok: false,
    error: redirect ? 'redirect_not_allowed' : (ERROR[r.category] ?? 'internal'),
    ...(Number.isInteger(status) ? { status } : {}),
    category: r.category,
    ...(REFUSED.has(r.category) ? { refused: true } : {}),
  };
}

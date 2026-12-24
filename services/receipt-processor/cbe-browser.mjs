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
// a time per call, or (033A) one persistent browser with a fresh context per receipt (createBrowserPool) ; the context, and a per-call
// browser, closed in `finally`. It never sends a request of its own: only the page's response for the SAME token
// (GET, one of the exact addresses of receiptEndpoints: legacy or, since 040, V2) is read, the first one only. No stealth, user-agent change, cookie import or retry.
// 039: a page that has gone quiet is watched for graceMs more before the run ends without a response (a cold browser can pause between
// loading the page's script and sending its request), and a request that failed on the network is told apart from one never sent.
import { lookup as dnsLookup } from 'node:dns/promises';
import { isPublicAddress, receiptEndpoints } from './cbe-receipt.mjs';

const PAGE_HOST = 'mbreciept.cbe.com.et';
const API_HOST = 'mb.cbe.com.et';
export const ALLOWED_HOSTS = new Set([PAGE_HOST, API_HOST]);
const LIMITS = { launchMs: 15_000, navMs: 20_000, totalMs: 30_000, graceMs: 10_000, closeMs: 5_000, detailBytes: 256 * 1024, totalBytes: 5 * 1024 * 1024 };
const DROPPED_TYPES = new Set(['image', 'media', 'font']); // never needed for the JSON; saves bandwidth and memory
const CHALLENGE = /captcha|challenge|just a moment|verify you are human|turnstile/i;

const timer = (ms) => {
  let id;
  return { promise: new Promise((r) => (id = setTimeout(r, ms))), cancel: () => clearTimeout(id) };
};
// 040: where the page got JSON that is not this receipt, for the owner's probe. Only these words of a path are shown, everything else as *.
const PATH_WORDS = new Set(['', 'api', 'v1', 'v2', 'v3', 'public', 'receipt', 'receipts', 'transactions', 'transaction-detail']);
const pathShape = (u) => `${u.hostname}${u.pathname.split('/').slice(0, 10).map((w) => (PATH_WORDS.has(w) ? w : '*')).join('/')}`;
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
  endpointVersion: null, // 040: which official address the page asked for this token: 'legacy' | 'v2'
  transactionRequestSent: false, // the page itself asked for this token's detail
  transactionRequestError: null, // Chromium's name for the last such request that failed (ERR_CONNECTION_RESET, ...)
  transactionResponseObserved: false,
  transactionHttpStatus: null,
  transactionContentType: null,
  validJson: false,
  observed: { responses: 0, blockedRequests: 0, blockedHosts: [], otherJson: [] },
  browserStartMs: null,
  elapsedMs: 0,
  cleanedUp: null,
});

async function run(link, o) {
  const t0 = Date.now();
  const report = transportReport();
  const done = (category, data, version) => ((report.elapsedMs = Date.now() - t0), { category, data, version, report });
  const endpoints = receiptEndpoints(link); // the processor's exact-link validation; the SAME token as the link, nothing else is correlated
  if (!endpoints.length) return done('invalid_link');
  if (o.authorized !== true) return done('authorization_not_confirmed'); // strictly the boolean: a stray "yes"/"no" string is not consent

  const pinned = await pinOfficialHosts(o.resolve ?? dnsLookup);
  if (pinned.error) return done(pinned.error);

  let lease;
  try {
    lease = await (o.acquire ?? oneShot)(pinned.pins, o);
  } catch {
    return done('browser_start_failed');
  }
  const browser = lease.browser;
  report.browserStarted = true;
  report.browserStartMs = Date.now() - t0;
  if (o.acquire) report.warm = lease.warm === true; // 033A (pool only): a context in the already-running browser; the probe's report is unchanged
  o.onBrowser?.(browser);

  const deadline = timer(o.totalMs ?? LIMITS.totalMs);
  let context;
  let graceTimer;
  let onGone = null;
  try {
    context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', permissions: [], viewport: { width: 800, height: 600 } }); // no profile, no cookies kept
    const page = await context.newPage();

    const challenged = async () => CHALLENGE.test((await page.content().catch(() => '')).slice(0, 65_536));
    let settled = false;
    let finish;
    const outcome = new Promise((r) => (finish = (v) => (settled ? undefined : ((settled = true), r(v)))));
    const blockedHosts = new Set();
    const otherJson = new Set();
    let blockedNavigation = null;
    let detailWork = null;
    let received = 0;
    let oversized = false;

    o.signal?.addEventListener('abort', () => finish({ kind: 'cancelled' }), { once: true });
    // 033: the browser went away (crash, kill): retryable, never the final "not observed" (the page may have loaded first).
    onGone = () => finish({ kind: 'crashed' });
    browser.on?.('disconnected', onGone);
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

    // 039: the page's own requests for this token. One failure ends nothing: a page may cancel its request and send it again.
    const versionOf = (req) => (req.method() === 'GET' ? endpoints.find((e) => e.url === req.url().split(/[?#]/)[0])?.version : undefined);
    let unanswered = 0;
    let quiet = false;
    const endWhenQuiet = () => {
      clearTimeout(graceTimer);
      if (quiet && unanswered === 0) graceTimer = setTimeout(() => finish({ kind: 'idle' }), o.graceMs ?? LIMITS.graceMs);
    };
    page.on('request', (req) => {
      if (!versionOf(req)) return;
      report.endpointVersion = versionOf(req);
      report.transactionRequestSent = true;
      unanswered++;
      endWhenQuiet();
    });
    page.on('requestfailed', (req) => {
      if (!versionOf(req)) return;
      report.transactionRequestError = /ERR_[A-Z0-9_]{1,60}/.exec(req.failure()?.errorText ?? '')?.[0] ?? 'other';
      unanswered--;
      endWhenQuiet();
    });

    async function handleDetail(res, version) {
      report.endpointVersion = version;
      report.transactionResponseObserved = true;
      report.transactionHttpStatus = res.status();
      const h = res.headers();
      report.transactionContentType = /^[a-z0-9.+/-]{1,60}/.exec(String(h['content-type'] ?? '').toLowerCase())?.[0] ?? null;
      if (res.status() !== 200) return finish({ kind: 'detail_status', status: res.status() });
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
      finish({ kind: 'detail', data, version });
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
        } else if (versionOf(res.request())) {
          detailWork ??= handleDetail(res, versionOf(res.request())); // the first response for this token only; a later duplicate is ignored
        } else if (official(u) && otherJson.size < 5 && /json/i.test(res.headers()['content-type'] ?? '')) otherJson.add(pathShape(u));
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
        if (settled) return;
        // An access challenge is refused at once, never waited on; any other page has graceMs to send, or send again, its request.
        if (await challenged()) return finish({ kind: 'challenge' });
        quiet = true;
        endWhenQuiet();
      },
      async (e) => {
        await detailWork;
        finish({ kind: 'nav_error', e });
      },
    );

    const out = await outcome;
    report.observed.blockedHosts = [...blockedHosts].slice(0, 10);
    report.observed.otherJson = [...otherJson];
    if (out.kind === 'detail') return done(null, out.data, out.version);
    if (out.kind === 'detail_status') return done(statusCategory(out.status));
    if (out.kind === 'invalid_json') return done('invalid_json');
    if (out.kind === 'detail_unreadable') return done('transaction_request_failed'); // 039: the connection broke while the answer was being read
    if (out.kind === 'oversized') return done('response_too_large');
    if (out.kind === 'page_status') return done(out.challenged ? 'access_challenge' : statusCategory(out.status));
    if (out.kind === 'nav_error') return done(navigationErrorCategory(out.e, blockedNavigation));
    if (out.kind === 'redirect_blocked') return done('redirect_blocked');
    if (out.kind === 'cancelled') return done('cancelled');
    if (out.kind === 'crashed' || !browser.isConnected() || page.isClosed()) return done('browser_disconnected');
    if (out.kind === 'deadline') return done('transaction_response_timeout');
    // idle: the page finished loading without the expected response. A 200 challenge page looks exactly like that.
    if (out.kind === 'challenge' || (await challenged())) return done('access_challenge');
    return done(report.transactionRequestError ? 'transaction_request_failed' : 'transaction_response_not_observed');
  } finally {
    deadline.cancel();
    clearTimeout(graceTimer);
    if (onGone) browser.off?.('disconnected', onGone);
    let contextClosed = !context;
    if (context) contextClosed = await bounded(context.close().then(() => true));
    report.cleanedUp = await lease.release(contextClosed); // one-shot: the browser is closed; pool: the context is (033A)
  }
}

const bounded = (p) => Promise.race([p.catch(() => false), timer(LIMITS.closeMs).promise.then(() => false)]);
const launchOptions = (pins, o) => ({
  headless: true,
  executablePath: o.executablePath || undefined,
  timeout: LIMITS.launchMs,
  handleSIGINT: o.handleSIGINT === true, // the processor's own Ctrl+C handler finishes the job; Playwright's would exit
  handleSIGTERM: true,
  handleSIGHUP: true,
  args: [`--host-resolver-rules=${hostRules(pins)}`, '--no-proxy-server', '--disable-dev-shm-usage'],
});
const chromiumOf = async (o) => o.chromium ?? (await import('playwright-core')).chromium; // absent in the default image: a safe failure

/** The pre-033 behaviour (owner probe, tests, CBE_BROWSER_MODE=per_receipt): a browser for this receipt alone, closed afterwards. */
async function oneShot(pins, o) {
  const browser = await (await chromiumOf(o)).launch(launchOptions(pins, o));
  return {
    browser,
    warm: false,
    release: async () => (await bounded(browser.close()), !browser.isConnected()),
  };
}

// One browser at a time in this process (processor and probe alike), even when called concurrently.
let queue = Promise.resolve();

/**
 * Opens the official receipt page and observes its own transaction-detail response.
 * -> { category: null | string, data?: object and version?: 'legacy' | 'v2' (only when category is null), report: transport facts (no values) }
 * @param {string} link the official receipt link (never logged)
 * @param {{authorized?: boolean, executablePath?: string, blockResources?: boolean, navMs?: number, totalMs?: number,
 *   signal?: AbortSignal, resolve?: Function, fulfill?: Function, onBrowser?: Function, chromium?: object, handleSIGINT?: boolean}} [o]
 */
export function observeTransactionDetail(link, o = {}) {
  const result = queue.then(() => run(link, o));
  queue = result.catch(() => {});
  return result;
}

// ---- MC-PAYMENT-PERFORMANCE-FINALIZATION-033 (033A/B): one persistent Chromium, a fresh context per receipt ----------------------
// Startup was about half of the first live retrieval (12.1 s of 24.5 s). The pool launches Chromium once and opens a new, empty
// context (no cookies, storage, cache or service workers carried over) for each receipt, closed when that receipt ends. All the
// controls above are unchanged and per receipt; the DNS pins are part of the browser's launch arguments, so the official names are
// resolved and checked for EVERY receipt as before, and when an answer changes the running browser is retired (it closes once its
// open contexts finish) and a new one is launched with the new pins: the pin is never widened. Bounded: at most `concurrency`
// contexts at once, one running browser (plus a retired one only while its open receipts finish), recycled after `recycleAfter` receipts or `idleCloseMs` without work, and
// after `maxLaunchFailures` failed launches no launch is tried for `launchBackoffMs` (no restart loop). A crash ends only the
// receipts open in it (retryable network/timeout results); the next receipt launches a new browser.
const LATENCY_WINDOW = 200;
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const pct = (p) => (s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : null);
  return { n: s.length, p50: pct(50), p95: pct(95), max: s.at(-1) ?? null };
};

/** CBE_RETRIEVAL_CONCURRENCY -> 1..4 (unset = 1). Throws on anything else: the processor refuses to start. */
export const MAX_RETRIEVAL_CONCURRENCY = 4;
export function retrievalConcurrencyFromEnv(env) {
  const raw = String(env.CBE_RETRIEVAL_CONCURRENCY ?? '').trim();
  if (raw === '') return 1;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_RETRIEVAL_CONCURRENCY) throw new Error(`CBE_RETRIEVAL_CONCURRENCY must be a whole number from 1 to ${MAX_RETRIEVAL_CONCURRENCY}`);
  return Number(raw);
}

/**
 * @param {{concurrency?: number, recycleAfter?: number, idleCloseMs?: number, maxLaunchFailures?: number, launchBackoffMs?: number,
 *   chromium?: object, executablePath?: string, now?: () => number}} [cfg]
 */
export function createBrowserPool(cfg = {}) {
  const { concurrency = 1, recycleAfter = 200, idleCloseMs = 10 * 60_000, maxLaunchFailures = 3, launchBackoffMs = 60_000, now = Date.now } = cfg;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_RETRIEVAL_CONCURRENCY) throw new Error(`concurrency must be 1..${MAX_RETRIEVAL_CONCURRENCY}`);
  let current = null; // { browser, key, inUse, uses }
  const retiring = new Set();
  let launching = null;
  let failures = 0;
  let blockedUntil = 0;
  let idleTimer = null;
  let closed = false;
  const waiters = [];
  let active = 0;
  const m = { concurrency, active: 0, peakActive: 0, browserStarts: 0, browserCrashes: 0, browserRecycles: 0, launchFailures: 0, contextCleanupFailures: 0, browsersAlive: 0, outcomes: {} };
  const cold = [];
  const warm = [];
  const keep = (a, v) => (a.push(v), a.length > LATENCY_WINDOW && a.shift());

  const closeBrowser = async (e) => {
    retiring.delete(e);
    await bounded(e.browser.close());
    m.browsersAlive = (current ? 1 : 0) + retiring.size;
  };
  const retire = (e) => {
    if (!e) return;
    if (current === e) current = null;
    retiring.add(e);
    if (e.inUse === 0) void closeBrowser(e);
  };
  async function launch(key, pins, o) {
    if (now() < blockedUntil) throw new Error('launch backoff');
    const browser = await (await chromiumOf({ ...cfg, ...o })).launch(launchOptions(pins, { ...o, executablePath: cfg.executablePath ?? o.executablePath }));
    const e = { browser, key, inUse: 0, uses: 0 };
    m.browserStarts++;
    browser.on?.('disconnected', () => {
      if (current === e) {
        current = null;
        if (!closed) m.browserCrashes++; // not closed by us: the next receipt launches a new one
      }
      retiring.delete(e);
      m.browsersAlive = (current ? 1 : 0) + retiring.size;
    });
    return e;
  }
  async function acquire(pins, o) {
    if (closed) throw new Error('pool closed');
    clearTimeout(idleTimer);
    const key = hostRules(pins);
    for (;;) {
      if (current && current.key === key && current.browser.isConnected() && current.uses < recycleAfter) {
        const e = current;
        e.inUse++;
        e.uses++;
        return { browser: e.browser, warm: e.uses > 1, release: (ok) => release(e, ok) };
      }
      if (launching) {
        await launching.catch(() => {});
        continue;
      }
      if (current) {
        if (current.key !== key || current.uses >= recycleAfter) m.browserRecycles++;
        retire(current);
      }
      launching = launch(key, pins, o).then(
        (e) => ((current = e), (failures = 0), (m.browsersAlive = 1 + retiring.size)),
        (err) => {
          m.launchFailures++;
          if (++failures >= maxLaunchFailures) {
            blockedUntil = now() + launchBackoffMs;
            failures = 0;
          }
          throw err;
        },
      );
      try {
        await launching;
      } finally {
        launching = null;
      }
    }
  }
  async function release(e, contextClosed) {
    if (!contextClosed) m.contextCleanupFailures++;
    e.inUse--;
    if (retiring.has(e) && e.inUse === 0) await closeBrowser(e);
    if (current && current.inUse === 0 && !closed) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => current?.inUse === 0 && retire(current), idleCloseMs);
      idleTimer.unref?.();
    }
    return contextClosed;
  }
  /** One receipt, at most `concurrency` at once (a slot is taken before any DNS or browser work). Same result as the one-shot call. */
  async function observe(link, o = {}) {
    if (active >= concurrency) await new Promise((r) => waiters.push(r));
    active++;
    m.active = active;
    m.peakActive = Math.max(m.peakActive, active);
    try {
      const r = await run(link, { ...o, acquire });
      m.outcomes[r.category ?? 'ok'] = (m.outcomes[r.category ?? 'ok'] ?? 0) + 1;
      if (r.report.browserStarted) keep(r.report.warm ? warm : cold, r.report.elapsedMs);
      return r;
    } finally {
      active--;
      m.active = active;
      waiters.shift()?.();
    }
  }
  return {
    observe,
    retrieve: (url, o = {}) => retrieveTransactionDetailViaBrowser(url, { ...o, observe }),
    /** Counts and milliseconds only: never a link, token, address or value. */
    health: () => ({ ...m, launchBackoff: now() < blockedUntil, coldMs: stats(cold), warmMs: stats(warm) }),
    /** Graceful shutdown: no new receipt; open ones finish (their own 30 s limit), then every browser is closed. */
    async close() {
      closed = true;
      clearTimeout(idleTimer);
      while (active > 0) await new Promise((r) => setTimeout(r, 50));
      const all = [...retiring, ...(current ? [current] : [])];
      current = null;
      await Promise.all(all.map(closeBrowser));
      return all.every((e) => !e.browser.isConnected());
    },
  };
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
  transaction_request_failed: 'network', // 039: the page asked and the connection failed; it used to be reported as not observed (final)
  transaction_response_not_observed: 'unsupported', // the page never asked. The Worker gives this one two more tries (notObserved, 039)
  invalid_json: 'unreadable',
  response_too_large: 'too_large',
  cancelled: 'internal',
  browser_disconnected: 'network', // 033: retried by the Worker on its normal schedule
};
const REFUSED = new Set(['http_401', 'http_403', 'access_challenge']);
// 039: with no transaction response to report, what the run did see (for the log line): fixed words, counts, Chromium's error name, host names.
const UNANSWERED = new Set(['transaction_response_not_observed', 'transaction_request_failed', 'transaction_response_timeout']);
const seen = (r) =>
  `page_http_status=${r.pageHttpStatus ?? 'none'} request=${r.transactionRequestError ? 'failed' : r.transactionRequestSent ? 'sent' : 'not_sent'} net_error=${r.transactionRequestError ?? 'none'} responses=${r.observed.responses} blocked_hosts=${r.observed.blockedHosts.slice(0, 3).join(',') || 'none'} browser_start_ms=${r.browserStartMs}`;

/**
 * Drop-in for retrieveTransactionDetail: { ok: true, data } | { ok: false, error, status?, category, refused?, observed? }. Never throws,
 * never echoes the link. Without `authorized: true` nothing is resolved or launched.
 */
export async function retrieveTransactionDetailViaBrowser(receiptUrl, o = {}) {
  let r;
  try {
    r = await (o.observe ?? observeTransactionDetail)(receiptUrl, o);
  } catch {
    return { ok: false, error: 'internal', category: 'internal' };
  }
  if (r.category === null) return { ok: true, data: r.data, ...(r.version === 'v2' ? { version: 'v2' } : {}) }; // 040: V2 JSON has its own structure
  // CBE's own HTTP status, as the direct transport reports it: the detail response's, or the page's when the page itself refused.
  const status = r.report.transactionHttpStatus ?? (/^(?:http_|access_challenge$)/.test(r.category) ? r.report.pageHttpStatus : null);
  const redirect = r.category === 'http_other' && status >= 300 && status < 400;
  return {
    ok: false,
    error: redirect ? 'redirect_not_allowed' : (ERROR[r.category] ?? 'internal'),
    ...(Number.isInteger(status) ? { status } : {}),
    category: r.category,
    ...(REFUSED.has(r.category) ? { refused: true } : {}),
    ...(UNANSWERED.has(r.category) ? { observed: seen(r.report) } : {}),
  };
}

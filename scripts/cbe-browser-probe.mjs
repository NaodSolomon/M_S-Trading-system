// MC-CBE-BROWSER-001: OWNER-RUN diagnostic. Does an ordinary headless Chromium, opening the official CBE receipt page, receive the
// page's own transaction-detail JSON? Standalone: no Worker, D1, Telegram, email or payment code is imported or contacted, and
// nothing is credited, claimed, allocated or approved. It reuses the processor's own link validation, fixed endpoint and JSON
// mapper (services/receipt-processor/cbe-receipt.mjs), so "compatible" here means exactly what the pipeline would accept.
//
// It prints ONE sanitized report: booleans, an HTTP status, an error category and timings. Never a link, token, reference,
// name, account, amount, cookie or raw response. Run it only when CBE's permission for automated access is established
// (CBE_AUTOMATED_ACCESS_AUTHORIZED=yes); an access refusal or challenge stops the run, it is never retried or worked around.
//
//   $s = Read-Host 'CBE receipt link' -AsSecureString
//   $env:CBE_RECEIPT_LINK = [System.Net.NetworkCredential]::new('', $s).Password
//   $env:CBE_AUTOMATED_ACCESS_AUTHORIZED = 'yes'
//   node scripts/cbe-browser-probe.mjs ; Remove-Item Env:CBE_RECEIPT_LINK
//
// Optional: CBE_EXPECTED_RECEIVER_SUFFIX (last 4 digits of the merchant account), CBE_BROWSER_PATH (a Chromium/Chrome/Edge
// executable instead of Playwright's headless shell), CBE_BROWSER_BLOCK_RESOURCES=off (do not drop images/media/fonts).
import { lookup as dnsLookup } from 'node:dns/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const cbe = await import('../services/receipt-processor/cbe-receipt.mjs');

const PAGE_HOST = 'mbreciept.cbe.com.et';
const API_HOST = 'mb.cbe.com.et';
export const ALLOWED_HOSTS = new Set([PAGE_HOST, API_HOST]);
const LIMITS = { launchMs: 15_000, navMs: 20_000, totalMs: 30_000, closeMs: 5_000, detailBytes: 256 * 1024, totalBytes: 5 * 1024 * 1024 };
const DROPPED_TYPES = new Set(['image', 'media', 'font']); // never needed for the JSON; saves bandwidth and memory
const SUCCESS_STATUS = /^(complete|completed|success|successful)$/; // same words as apps/worker/src/device/sms.ts OK_STATUS
const CHALLENGE = /captcha|challenge|just a moment|verify you are human|turnstile/i;
const FIELD_NAME = /^[A-Za-z0-9_]{1,40}$/;

const timer = (ms) => {
  let id;
  return { promise: new Promise((r) => (id = setTimeout(r, ms))), cancel: () => clearTimeout(id) };
};
const sanitizedHost = (h) => (/^[a-z0-9.-]{1,80}$/.test(h) ? h : 'invalid-host');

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
    if (!addrs?.length || addrs.some((a) => !cbe.isPublicAddress(a.address))) return { error: 'destination_blocked' };
    const a = addrs.find((x) => x.family === 4) ?? addrs[0];
    pins.set(host, a.family === 6 ? `[${a.address}]` : a.address);
  }
  return { pins };
}

const statusCategory = (s) => (s === 401 ? 'http_401' : s === 403 ? 'http_403' : s === 404 ? 'http_404' : s === 429 ? 'http_429' : s >= 500 ? 'http_5xx' : 'http_other');

function navigationErrorCategory(e, blockedNavigation) {
  const s = String(e?.message ?? e);
  if (e?.name === 'TimeoutError') return 'navigation_timeout';
  if (/ERR_NAME_NOT_RESOLVED/.test(s)) return 'dns_failure';
  if (/ERR_CERT|ERR_SSL|ERR_TLS|ERR_BAD_SSL/.test(s)) return 'tls_failure';
  if (/ERR_BLOCKED_BY_CLIENT/.test(s) && blockedNavigation) return blockedNavigation;
  return 'navigation_failed';
}

/** Judge the response with the pipeline's own mapper. Returns the report fields and the error category (null = compatible). */
function judge(data, expectedSuffix) {
  const f = cbe.fromTransactionDetail(data);
  const missing = [];
  const incompatible = [];
  if (f.reference === undefined) missing.push('reference');
  if (f.currency === undefined) missing.push('currency');
  else if (f.currency !== 'ETB') incompatible.push('currency_not_etb');
  else if (f.amountMinor === undefined) missing.push('principal');
  if (f.receiverSuffix === undefined) missing.push('receiving_account');
  else if (expectedSuffix && f.receiverSuffix !== expectedSuffix) incompatible.push('receiving_account_mismatch');
  if (f.status === undefined) missing.push('status');
  else if (!SUCCESS_STATUS.test(f.status)) incompatible.push('status_not_success');
  if (f.conflict) incompatible.push('conflicting_values');
  return {
    fields: {
      referenceIsFT: f.reference !== undefined,
      principalAvailable: f.amountMinor !== undefined,
      currencyAvailable: f.currency !== undefined,
      receivingAccountAvailable: f.receiverSuffix !== undefined,
      transactionStatusAvailable: f.status !== undefined,
      timestampAvailable: f.occurredAt !== undefined,
    },
    issues: [...incompatible, ...missing.map((m) => `${m}_missing`)],
    category: incompatible.length ? 'financial_schema_incompatible' : missing.length ? 'missing_financial_fields' : null,
  };
}

const blankReport = () => ({
  browserStarted: false,
  navigationSucceeded: false,
  pageHttpStatus: null,
  transactionResponseObserved: false,
  transactionHttpStatus: null,
  validJson: false,
  referenceIsFT: false,
  principalAvailable: false,
  currencyAvailable: false,
  receivingAccountAvailable: false,
  transactionStatusAvailable: false,
  timestampAvailable: false,
  financialSchemaCompatible: false,
  issues: [],
  fieldNames: [],
  observed: { responses: 0, blockedRequests: 0, blockedHosts: [] },
  browserStartMs: null,
  elapsedMs: 0,
  cleanedUp: null,
  errorCategory: null,
});

async function run(link, o) {
  const t0 = Date.now();
  const report = blankReport();
  const finishReport = (category) => {
    report.errorCategory = category;
    report.financialSchemaCompatible = category === null;
    report.elapsedMs = Date.now() - t0;
    return report;
  };
  const detailUrl = typeof link === 'string' ? cbe.transactionDetailUrl(link) : null; // the processor's exact-link validation
  if (!detailUrl) return finishReport('invalid_link');
  if (!o.authorized) return finishReport('authorization_not_confirmed');
  const expectedPath = new URL(detailUrl).pathname;

  const pinned = await pinOfficialHosts(o.resolve ?? dnsLookup);
  if (pinned.error) return finishReport(pinned.error);

  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: o.executablePath || undefined,
      timeout: LIMITS.launchMs,
      handleSIGINT: true,
      handleSIGTERM: true,
      handleSIGHUP: true,
      args: [`--host-resolver-rules=${hostRules(pinned.pins)}`, '--no-proxy-server', '--disable-dev-shm-usage'],
    });
  } catch {
    return finishReport('browser_start_failed');
  }
  report.browserStarted = true;
  report.browserStartMs = Date.now() - t0;
  o.onBrowser?.(browser);

  const deadline = timer(o.totalMs ?? LIMITS.totalMs);
  let context;
  let category = 'transaction_response_not_observed';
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
        if (u.protocol !== 'https:' || u.port !== '' || u.username || !ALLOWED_HOSTS.has(u.hostname)) {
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
      report.fieldNames = Object.keys(data).filter((k) => FIELD_NAME.test(k)).sort().slice(0, 40);
      const j = judge(data, o.expectedReceiverSuffix);
      Object.assign(report, j.fields);
      report.issues = j.issues;
      finish({ kind: 'judged', category: j.category });
    }

    page.on('response', (res) => {
      report.observed.responses++;
      try {
        const u = new URL(res.url());
        const isMainDocument = res.request().isNavigationRequest() && res.frame() === page.mainFrame();
        if (isMainDocument && res.status() >= 300 && res.status() < 400) {
          // Chromium follows redirects itself, so judge the Location here: only another official https URL may be followed.
          const to = new URL(res.headers().location ?? '', res.url());
          if (to.protocol !== 'https:' || to.port !== '' || to.username || !ALLOWED_HOSTS.has(to.hostname)) {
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
        } else if (u.hostname === API_HOST && u.pathname === expectedPath && !detailWork) {
          detailWork = handleDetail(res);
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
    if (out.kind === 'judged') category = out.category;
    else if (out.kind === 'detail_status') category = statusCategory(out.status);
    else if (out.kind === 'invalid_json' || out.kind === 'detail_unreadable') category = 'invalid_json';
    else if (out.kind === 'oversized') category = 'response_too_large';
    else if (out.kind === 'page_status') category = out.challenged ? 'access_challenge' : statusCategory(out.status);
    else if (out.kind === 'nav_error') category = navigationErrorCategory(out.e, blockedNavigation);
    else if (out.kind === 'redirect_blocked') category = 'redirect_blocked';
    else if (out.kind === 'cancelled') category = 'cancelled';
    else if (out.kind === 'deadline') category = 'transaction_response_timeout';
    else if (out.kind === 'idle') {
      // The page finished loading without the expected response. A 200 challenge page looks exactly like that.
      const text = await page.content().catch(() => '');
      category = CHALLENGE.test(text.slice(0, 65_536)) ? 'access_challenge' : 'transaction_response_not_observed';
    }
    return finishReport(category);
  } finally {
    deadline.cancel();
    const bounded = (p) => Promise.race([p.catch(() => {}), timer(LIMITS.closeMs).promise]);
    if (context) await bounded(context.close());
    await bounded(browser.close());
    report.cleanedUp = !browser.isConnected();
  }
}

// One browser at a time, even when called concurrently.
let queue = Promise.resolve();

/**
 * @param {string} link the official receipt link (never logged)
 * @param {{authorized?: boolean, expectedReceiverSuffix?: string, executablePath?: string, blockResources?: boolean,
 *   navMs?: number, totalMs?: number, signal?: AbortSignal, resolve?: Function, fulfill?: Function, onBrowser?: Function}} [opts]
 */
export function probeReceipt(link, opts = {}) {
  const result = queue.then(() => run(link, opts));
  queue = result.catch(() => {});
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const env = process.env;
  const report = await probeReceipt(env.CBE_RECEIPT_LINK, {
    authorized: env.CBE_AUTOMATED_ACCESS_AUTHORIZED === 'yes',
    expectedReceiverSuffix: /^\d{4}$/.test(env.CBE_EXPECTED_RECEIVER_SUFFIX ?? '') ? env.CBE_EXPECTED_RECEIVER_SUFFIX : undefined,
    executablePath: env.CBE_BROWSER_PATH,
    blockResources: env.CBE_BROWSER_BLOCK_RESOURCES !== 'off',
  });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.errorCategory === null ? 0 : 1);
}

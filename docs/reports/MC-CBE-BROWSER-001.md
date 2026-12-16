# MC-CBE-BROWSER-001: lightweight browser-based CBE receipt retrieval (diagnostic prototype)

Date 2026-12-17 · Branch `feature/mc-cbe-browser-001` (from `3d7bcc7`, release 021) · Code commit `97774f1`

**Status: prototype only. Nothing in the staging or production payment pipeline changed or was activated.** The prototype has been run only against a local mock of the receipt site, with fictional data and no network. It does **not** establish that CBE serves its transaction JSON to a browser on the VPS. Only the owner-operated run in section 11 can, and only once CBE's permission for automated access is established.

## 1. Existing CBE retrieval architecture (read from the code)

| Piece | Where | Behaviour |
|---|---|---|
| Link validation | `isCbeReceiptUrl` (`packages/domain/src/merchant-transaction.ts`) | Exact `https://mbreciept.cbe.com.et/<8–128 chars of A-Za-z0-9_->`; no port, user, query, fragment, no "feedback"; `href` must equal the input. |
| JSON request | `transactionDetailUrl`, `retrieveTransactionDetail` (`cbe-receipt.mjs`) | One GET to the fixed `https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/<same token>`; no redirects, cookies or browser headers; 256 KiB cap; gzip tolerated; `accept: application/json`. |
| HTTP errors | same | 429 and 5xx → `unavailable` (retried); 3xx → `redirect_not_allowed`; **every other non-200 (400, 401, 403, 404 …) → `http_error`, final**. |
| Mapping | `fromTransactionDetail` | `id`→FT reference, `amountCredited`→principal, `amountDebited`→total, `creditAccountNo`→last 4, `creditCurrency` (ETB only), `dateTimes`→time, `status`; any disagreement (amount vs its "WithCurrency" twin, debit≠principal, total<principal, several times, odd status) → `conflict`. `encodedReceipt` is never followed. |
| Financial corroboration | `apps/worker/src/merchant/index.ts` | A credit exists only when the SMS corroborates the enrichment **and** reference, principal and receiver suffix are present. |
| Retries | Worker `ENRICHMENT_RETRY_MS` (5 min … 24 h, 8 attempts); `RETRYABLE = timeout, unavailable, network` | Durable, Worker-side. |
| Seam | `createEnrichmentWorker({ detail })` / `enrichReceipt(url, { detail })` | `detail(url)` returns `{ ok, data } \| { ok:false, error, status }`. Any other retriever with that shape plugs in. |
| Switches | `CBE_RECEIPT_ENRICHMENT=on`, `CBE_RECEIPT_JSON=on` (`server.mjs`) | In `RECEIPT_EXTRACTION_MODE=mistral` JSON is the only path (D-126). |

The live failure (`mt_a6piqtjr5q83`, `last_error: http_error`, 2 attempts) therefore means **CBE answered with a status other than 200, 429 or 5xx**. Which one was not retained. Release 020 logs it: `docker logs ms-receipts-staging-receipt-processor-1 | grep "CBE enrichment"` shows `cbe_http_status=<n>` per attempt. Read that **before** anything else; it is free and may settle the question.

## 2. Selected implementation

**`playwright-core` 1.66.0 + Chromium headless shell**, pinned exactly, as a **root devDependency** (not in `services/receipt-processor`).

| Option | Result |
|---|---|
| `playwright` | Adds the test runner on top of the same engine; no browser bundled. Nothing needed. |
| **`playwright-core`** | Same automation engine, no browsers bundled, **14 MB** unpacked (measured). Its CLI has `install --with-deps [chromium-headless-shell]` and `--only-shell` (verified with `cli.js install --help`; the docs show only `npx playwright install`, so this CLI is verified from the installed package, not from the documentation). |
| Full Chromium / Edge / Chrome | Larger; not needed for headless. `CBE_BROWSER_PATH` allows one for debugging. |

Verified against the official pages (browsers, docker, BrowserType) and the installed typings: headless uses the headless shell by default; `chromiumSandbox` defaults to `false` (needed as root in a container); the pinned Docker image tag pattern is `mcr.microsoft.com/playwright:v1.66.0-noble`. Playwright 1.66.0 expects headless-shell build 1259, the build already in this machine's cache, so no download was needed.

No other dependency, no OCR engine, no service, no proxy, no paid scraping service. The processor Docker image is unchanged: `npm ci --omit=dev --workspace @mc/receipt-processor --dry-run` lists no Playwright (checked).

## 3. Changed files

| File | Change |
|---|---|
| `scripts/cbe-browser-probe.mjs` | New: the standalone diagnostic and its `probeReceipt()` function. |
| `tests/unit/cbe-browser-probe.test.ts` | New: 35 tests against a local mock site. |
| `package.json`, `package-lock.json` | `devDependencies.playwright-core: 1.66.0` (+14 lock lines). |
| `docs/reports/MC-CBE-BROWSER-001.md` | This report. |

Unchanged: Telebirr, Mistral extraction, Mistral SMS extraction (still off), migration 0015 (not applied), Android, Worker, processor source, Dockerfile, databases.

## 4. How the prototype works

```
link (env, never an argument) → exact-link check (processor's own) → authorization gate
→ resolve the two official names, refuse any non-public answer → launch Chromium pinned to those addresses
→ new isolated context → route allowlist → open the page → watch the page's own responses
→ expected transaction-detail response? → size/JSON checks → pipeline mapper → one sanitized report → close everything
```

It makes **no request of its own** to the transaction endpoint: it only observes what the page's JavaScript requests. Listeners are registered before navigation; waiting is event-driven (the response itself, the page's `networkidle`, or the overall deadline), with no fixed sleeps.

Controls (section 8) are all exercised by tests.

## 5. Report contract

One JSON object. Booleans, an HTTP status, an error category, timings, field **names** (as the existing probe does) and the hostnames of blocked requests. Never a link, token, reference, name, account, amount, cookie or raw response.

`errorCategory` is `null` on success, else one of: `invalid_link`, `authorization_not_confirmed`, `dns_failure`, `destination_blocked`, `browser_start_failed`, `navigation_timeout`, `tls_failure`, `navigation_failed`, `redirect_blocked`, `http_401`, `http_403`, `http_404`, `http_429`, `http_5xx`, `http_other`, `access_challenge`, `transaction_response_not_observed`, `transaction_response_timeout`, `invalid_json`, `response_too_large`, `missing_financial_fields`, `financial_schema_incompatible`, `cancelled`. `issues` gives reason codes (for example `currency_not_etb`, `status_not_success`, `receiving_account_mismatch`, `reference_missing`). "Compatible" means what the Worker would accept: FT reference, ETB principal, receiver suffix present, success status (`complete|completed|success|successful`), no conflict. A timestamp is reported separately, since the Worker falls back to the SMS time.

## 6. Mocked test results

`tests/unit/cbe-browser-probe.test.ts`: **35 passed**, ~25 s. Real headless Chromium; every page and API response is fulfilled from the test file through Playwright's route layer, including the CORS preflight of a custom `x-app-id` header, as the real page's "application headers" would trigger.

| WO-08 requirement | Result |
|---|---|
| 1–3 page loads JSON via JavaScript; captured; the pipeline mapper accepts it | pass (the probe made 0 requests of its own; `encodedReceipt` never fetched) |
| 4 expected response missing | pass → `transaction_response_not_observed` |
| 5 401 / 403, 6 404, 7 429, 8 500 / 503 | pass; exactly 1 transaction request each (no retry); a refused main page stops before any API request |
| access challenge (403 and 200 variants) | pass → `access_challenge`, stopped |
| 9 navigation timeout, 10 response timeout | pass |
| 11 invalid JSON, wrong content type, array, `null` | pass → `invalid_json` |
| 12 missing / non-FT reference; missing principal, account, status | pass → `missing_financial_fields` |
| 13 wrong receiving account (when the suffix is supplied) | pass |
| 14 non-ETB currency; 15 failed / reversed / pending status; contradictory amounts | pass → `financial_schema_incompatible` |
| 16 oversized response (300 KiB) and a 6 MiB page | pass → `response_too_large` |
| 17 unofficial, loopback, metadata, wrong-port, `http:` and WebSocket destinations; images/fonts | pass: none reached the site layer; success unaffected; blocked hostnames reported |
| 18 redirect to another host | pass → `redirect_blocked`; that host never contacted |
| invalid links (10 variants), no authorization, private/loopback/metadata/mixed DNS answers, DNS failure, missing browser | pass; **no browser started** for the first three groups |
| 19 cleanup on success, failure, cancellation | pass: every browser disconnected, no leftover temp profile directories |
| one browser at a time under concurrent calls | pass |
| Chromium's own resolver rule (maps official names; refuses everything else, **including IP literals**) | pass (checked against a loopback server; this check does not use real CBE names) |
| no Worker / D1 / Telegram / payment imports; Node made no HTTP request; browser reached only the two official hosts | pass (static import check, `fetch` spy, request log) |
| 20 no token, reference, name, account digits or amount in any report from the run | pass |

These tests prove the probe's logic and safeguards. **They do not prove that CBE's real site behaves like the mock.**

## 7. Full regression

`npm run verify`: secrets OK (813 files), l10n OK, eslint clean, `tsc` clean, **1,121 passed, 2 known opt-in skips, 0 failed** (72 files passed, 1 skipped), Worker dry run OK. The baseline was 1,086 + 35 new. No existing test was changed.

If a machine has no Chromium for playwright-core, the new browser tests are **skipped with a console warning** (the static import test still runs). The count above is from a machine that has it.

## 8. Security controls

- Only the processor's exact official link is accepted; otherwise nothing starts.
- `CBE_AUTOMATED_ACCESS_AUTHORIZED=yes` is required, so it cannot run before the owner confirms CBE's permission.
- Official-host allowlist (2 names, https, default port, no credentials) applied to every request; everything else is aborted and only its hostname is reported.
- **Resolver pinning:** the two official names are resolved once with `isPublicAddress` (the processor's own check: private, loopback, link-local, CGNAT, metadata, multicast, mixed answers refused); Chromium is started with `--host-resolver-rules` mapping those names to the checked addresses and `MAP * ~NOTFOUND`, plus `--no-proxy-server`. Any other name, IP literal or WebSocket target cannot resolve, independently of the route checks.
- Redirects are judged from the `Location` header; only another official https URL is followed.
- 256 KiB cap on the transaction response (header and body); 5 MiB total download cap per run (CDP data events); 20 s navigation, 30 s total deadlines.
- Fresh isolated context per run, no persistent profile, no cookies kept, downloads off, service workers blocked, no permissions; page content is data only and never acted on.
- Refusals (401/403, challenge) end the run. The tool does not retry, and has no stealth, user-agent change, proxy, cookie import or token guessing. Its default user agent identifies as headless Chrome, unmodified.
- Logs and report: no secrets; the link is read from an environment variable, never an argument.

## 9. Resource measurements

**Measured** (this Windows PC, headless shell 160.0.8195.19, 5 runs against the local mock: a tiny page, no network):

| Metric | Result |
|---|---|
| Browser startup | 74–90 ms |
| Whole retrieval (start → report) | 272–299 ms |
| Peak memory, Chromium process tree (4 processes, working set, so shared pages are over-counted) | 160–163 MB |
| Chromium CPU time per run | 0.31–0.48 s |
| Node CPU time per run (includes loading Playwright) | 0.70–0.80 s |
| Processes left after the run | 0 (every run) |
| Headless-shell directory on disk | 293 MB (Windows build) |

**Estimates, not measured:**

| Item | Estimate and basis |
|---|---|
| Docker image growth | About +300–450 MB uncompressed: the 293 MB Windows headless shell, plus the Linux libraries `--with-deps` installs. The Playwright docs say browsers take "a few hundred megabytes". Docker was not started. |
| Real page cost | The mock is tiny. A real page with scripts and styles will need more memory and time; expect a few hundred MB peak and 1–3 s on a 2 vCPU VPS. Re-measure in the owner run (`elapsedMs`). |

**Reusable browser or one per receipt?** At ~75–90 ms, startup is about a quarter of the measured run, and CBE receipts arrive one at a time. A resident browser would hold more than 100 MB permanently on a 4 GB host. **Recommendation: launch per receipt** (one at a time), and reconsider only if CBE volume reaches several per minute. No pool was built.

## 10. Known limitations

1. **Not run against CBE.** Whether the page serves its JSON to a headless browser from the VPS's address is exactly what is unknown.
2. **Other hosts.** If the real page loads required scripts from a host other than the two official ones, those requests are blocked. The report shows that host in `observed.blockedHosts` and the result will probably be `transaction_response_not_observed`. Widening the allowlist is then the founder's decision, not automatic.
3. The end of page loading is "network idle for 500 ms". A page that requests the detail later than that is reported as not observed.
4. Route-level checks cannot see WebSockets; the resolver pin covers them (tested only against loopback, not against real WebSocket traffic).
5. Official hosts are resolved once at start; the pinned address is used for the whole run.
6. The 5 MiB cap depends on Chromium's CDP events (tested); the 256 KiB cap does not.
7. Headless-shell identifies itself as headless Chrome. If CBE refuses that, the answer is to stop (section 11), not to disguise it.
8. Linux/Docker execution of the section 11B recipe was not run (Docker not started). The module resolution and gate were run from a clean temporary directory on this PC.

## 11. Owner-operated genuine diagnostic (only after CBE's permission is established)

It uses an **existing** merchant receipt, makes no payment, reads nothing from the database and writes no financial record. Take the link from the CBE SMS on the merchant phone (copy it there); do not print it from the database.

**Step 0, free.** The processor already logs what CBE answered (the direct request): `docker logs --since 48h ms-receipts-staging-receipt-processor-1 2>&1 | grep "CBE enrichment"` and note `cbe_http_status=`. If it is **401 or 403, CBE is refusing automated access from that address.** Do not use a browser to get around that; ask CBE for authorization.

### A. On your PC (first: is the page/JSON reachable through a browser at all?)

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
git switch feature/mc-cbe-browser-001
npm ci                                                  # only if node_modules is missing
npx playwright-core install chromium-headless-shell     # skipped automatically if already installed
$s = Read-Host 'CBE receipt link' -AsSecureString
$env:CBE_RECEIPT_LINK = [System.Net.NetworkCredential]::new('', $s).Password
$env:CBE_AUTOMATED_ACCESS_AUTHORIZED = 'yes'
$env:CBE_EXPECTED_RECEIVER_SUFFIX = '<last 4 digits of the merchant account>'   # optional
node scripts/cbe-browser-probe.mjs
Remove-Item Env:CBE_RECEIPT_LINK, Env:CBE_AUTOMATED_ACCESS_AUTHORIZED, Env:CBE_EXPECTED_RECEIVER_SUFFIX
```

### B. From the VPS's address (this is the answer that matters; a throwaway container, the production container and image are not touched)

On the PC, package only the 7 files the probe needs:

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
git archive --format=tar -o $env:TEMP\cbe-probe.tar feature/mc-cbe-browser-001 scripts/cbe-browser-probe.mjs services/receipt-processor/cbe-receipt.mjs services/receipt-processor/limits.mjs services/receipt-processor/sniff.mjs packages/domain
scp $env:TEMP\cbe-probe.tar ms-trading:/tmp/cbe-probe.tar
```

On the VPS (`ssh -t ms-trading`):

```bash
mkdir -p /tmp/cbe-probe && tar -xf /tmp/cbe-probe.tar -C /tmp/cbe-probe
read -rs -p 'CBE receipt link: ' CBE_RECEIPT_LINK; echo; export CBE_RECEIPT_LINK
docker run --rm -it -e CBE_RECEIPT_LINK -e CBE_AUTOMATED_ACCESS_AUTHORIZED=yes \
  -v /tmp/cbe-probe:/src:ro node:22.19.0-bookworm-slim bash -c '
  set -e; cp -r /src /work; cd /work
  npm init -y >/dev/null; npm install --ignore-scripts --no-audit --no-fund playwright-core@1.66.0 >/dev/null
  mkdir -p node_modules/@mc; ln -s /work/packages/domain node_modules/@mc/domain
  npx playwright-core install --with-deps chromium-headless-shell >/dev/null
  node scripts/cbe-browser-probe.mjs'
unset CBE_RECEIPT_LINK; rm -rf /tmp/cbe-probe /tmp/cbe-probe.tar
```

The container leaves nothing behind (`--rm`); the browser it downloads is discarded with it. It leaves the host through the same address as the processor. The first run takes a few minutes (downloads).

### Reading the answer

| `errorCategory` | Meaning | What to do |
|---|---|---|
| `null` | A browser receives usable, compatible JSON | Technically viable. If the direct request failed from the same address, the page's browser context matters. Proceed to section 12 **only** with CBE's authorization. |
| `http_401`, `http_403`, `access_challenge` | CBE refuses or challenges automated access | **Stop.** Do not retry or disguise. Ask CBE for authorized access. |
| `http_404` | The token is unknown or expired | Try a fresh receipt link. |
| `http_429`, `http_5xx`, `navigation_timeout`, `dns_failure`, `tls_failure` | Temporary or network | Retry later; compare PC vs VPS. |
| `transaction_response_not_observed` | The page did not request the JSON this way (or from a blocked host: see `observed.blockedHosts`) | Share the report; the endpoint or flow differs from the assumption. |
| `missing_financial_fields`, `financial_schema_incompatible` | JSON arrived, but the pipeline would refuse it | Share `issues` and `fieldNames`. |

Success makes no credit and no payment, and nothing is written. The previous transaction stays as it is.

## 12. Proposed minimal production integration (MC-CBE-BROWSER-002, not authorized yet)

Conditions: CBE's written permission for automated access; a section 11B success from the VPS.

1. **One new function**, `retrieveTransactionDetailViaBrowser(receiptUrl)` in `services/receipt-processor/cbe-browser.mjs`: the probe's core, returning the **same shape** as `retrieveTransactionDetail` (`{ ok, data }` or `{ ok:false, error, status }`). The probe becomes a thin wrapper around it.
2. **Same error vocabulary**, so the Worker's retry policy is untouched: 429 / 5xx / DNS / navigation failure → `unavailable` or `network` (retried); timeouts → `timeout`; 401 / 403 / 404 / challenge → `http_error` (final); invalid JSON → `unreadable`; oversize → `too_large`.
3. **Configuration: reuse the existing variable.** `CBE_RECEIPT_JSON=on` (direct, as today) | `browser` | unset. This maps to the proposed `direct_json | browser_json | disabled`. The modes are **exclusive, never a cascade**: there is no automatic browser attempt after a direct 401/403.
4. **Plug-in point:** `server.mjs` passes the function as `detail` to `createEnrichmentWorker`; everything after it (mapper, Worker corroboration, credit, matching, allocation, invitation) is unchanged.
5. **Image:** a separate Dockerfile target (as `paddle` is), adding `playwright-core` and `chromium-headless-shell`, so the default image and the rollback stay small. Launch per receipt, one at a time.
6. **No Worker change, no migration, no Android change.**
7. Tests: reuse the mock site from this batch's test file for the integration path.

## 13. Rollback / removal

Nothing is deployed. To remove: `git revert 97774f1` (drops the script, tests and the devDependency), then `npm install` to refresh `node_modules`. Nothing else depends on it. On the VPS the section 11B container is removed by `--rm`; delete `/tmp/cbe-probe*` as shown.

## 14. Not done / unverified

No contact with CBE; no Docker build or Linux run; no measurements on the VPS or with a real receipt page; whether CBE permits automated access; the real page's host list and request timing.

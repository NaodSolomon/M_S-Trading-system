# MC-CBE-BROWSER-002: CBE transaction detail through the receipt page's own request (browser_json)

Status: **code and mocked tests only.** It has not been run against CBE. The Docker `browser` target has **not been built** (Docker was not started). Turn it on only with CBE's written permission for automated access and after a successful owner probe from the VPS (section 4B).

## 1. What changes

- `services/receipt-processor/cbe-browser.mjs`: `retrieveTransactionDetailViaBrowser(receiptUrl, { authorized })`. It opens the official receipt link in headless Chromium and reads the page's **own** transaction-detail response for the **same token**. That means a GET to `https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/<token>`, and only the first such response. It returns the same shape as the direct `retrieveTransactionDetail`, so the mapper, the enrichment worker and the Worker are unchanged. It never sends a request of its own.
- `scripts/cbe-browser-probe.mjs` (the owner diagnostic from 001) now uses that same module.
- `server.mjs` selects the transport. The Worker, the database, Android and Telebirr are not touched.
- Every MC-CBE-BROWSER-001 control still applies:
  - only the exact official link is accepted;
  - the authorization gate;
  - the two official names are resolved once, must be public, and are pinned in Chromium (`MAP * ~NOTFOUND`, no proxy);
  - https, default port and official hosts only, everything else is aborted;
  - redirects are judged by their Location header;
  - a fresh context with no profile or cookies;
  - size caps of 256 KiB (detail) and 5 MiB (total);
  - timeouts of 20 s (navigation) and 30 s (total);
  - one browser at a time, closed after every receipt.

## 2. Configuration (processor environment)

| Variable | Value | Effect |
|---|---|---|
| `CBE_RECEIPT_ENRICHMENT` | `on` | Enrichment at all (unchanged) |
| `CBE_RECEIPT_JSON` | `on` | The transaction-detail JSON (unchanged). Without it, `CBE_RECEIPT_RETRIEVAL` has no effect |
| `CBE_RECEIPT_RETRIEVAL` | `direct_json` (default) or `browser_json` | The transport. Unset or any other value (`browser`, `BROWSER_JSON`, typo) = `direct_json`, today's behaviour |
| `CBE_AUTOMATED_ACCESS_AUTHORIZED` | `yes` (exactly) | Required by `browser_json`. Without it, enrichment does **not start**: it logs `needs CBE_AUTOMATED_ACCESS_AUTHORIZED=yes`, queued receipts wait, and there is no switch to `direct_json`. Each retrieval checks the flag again |

`browser_json` also needs the browser image. In the default image it logs `needs the browser image` and does not start. The modes are exclusive: `browser_json` never falls back to the direct request, and the page/PDF fallback is off.

Startup log when it is on: `CBE receipt enrichment ON (...; transaction-detail JSON ON via browser_json; page fallback off)`.

### Result mapping (the Worker retries `timeout`, `unavailable` and `network` only)

| Browser outcome (`category=` in the log line) | `error` sent to the Worker | Retried |
|---|---|---|
| JSON received (any content; the Worker cross-validates) | `ok` | n/a |
| `http_401`, `http_403`, `access_challenge` | `http_error` (`refused`: stops here, no other route) | no |
| `http_404`, `http_other` | `http_error` (a 3xx on the detail: `redirect_not_allowed`) | no |
| `http_429`, `http_5xx` | `unavailable` | yes |
| `dns_failure`, `tls_failure`, `navigation_failed` | `network` | yes |
| `navigation_timeout`, `transaction_response_timeout` | `timeout` | yes |
| `redirect_blocked` | `redirect_not_allowed` | no |
| `destination_blocked` (an official name resolved to a private address) | `private_destination` | no |
| `invalid_json` | `unreadable` | no |
| `response_too_large` | `too_large` | no |
| `transaction_response_not_observed` (the page never requested it) | `unsupported` | no |
| `invalid_link` | `host_not_allowed` | no |
| `authorization_not_confirmed`, `browser_start_failed`, `cancelled` | `internal` | no |

Sanitized log line, for example: `route=json cbe_http_status=403 error=http_error category=access_challenge ms=2140`. It never shows a link, token, reference, name, account or amount.

## 3. Image (UNVERIFIED: not built)

The default image is unchanged and has no Chromium. The optional target adds `playwright-core@1.66.0` and the Chromium headless shell with its system libraries at **build** time. It runs as `node` (uid 1000) and downloads nothing at run time.

```bash
# from the repository root, on the VPS (or any linux/amd64 builder)
docker build -f services/receipt-processor/Dockerfile --target browser -t ms-trading/receipt-processor:browser .
docker image ls ms-trading/receipt-processor        # expect roughly +300-450 MB over the default image (estimate)
docker run --rm --entrypoint node ms-trading/receipt-processor:browser -e "import('playwright-core').then(m=>console.log('playwright', !!m.chromium))"
```

Resource limits for a container that launches Chromium. They are estimates: re-measure on the VPS.

- **memory**: the processor (about 70 MB), plus the reader child (up to about 540 MB, legacy mode only), plus Chromium (a few hundred MB per receipt). Use `1536m`.
- **pids**: Chromium runs about 4 processes with many threads, and the compose file's `pids_limit: 64` is too low. Use `512`.
- **/dev/shm**: the module passes `--disable-dev-shm-usage`. `--shm-size=256m` is still a cheap safety margin.
- **/tmp**: each run creates a temporary profile there, which is deleted afterwards. Use 256 MB of tmpfs.
- Playwright starts Chromium without its own sandbox by default. That is why `--cap-drop ALL` and `no-new-privileges` work. Do not add `--privileged` or `SYS_ADMIN`.

Throwaway run against staging (polls the Worker; does not replace the running container):

```bash
docker run --rm --name cbe-browser-trial \
  --env-file deploy/receipt-processor/processor.staging.env \
  -e CBE_RECEIPT_ENRICHMENT=on -e CBE_RECEIPT_JSON=on -e CBE_RECEIPT_RETRIEVAL=browser_json -e CBE_AUTOMATED_ACCESS_AUTHORIZED=yes \
  --memory=1536m --memory-swap=1536m --cpus=1.0 --pids-limit=512 --shm-size=256m \
  --read-only --tmpfs /tmp:size=256m --security-opt no-new-privileges:true --cap-drop ALL \
  -v ms-receipts-staging_receipt-state:/var/lib/receipt-processor \
  ms-trading/receipt-processor:browser \
  node --disable-warning=ExperimentalWarning services/receipt-processor/server.mjs --worker https://<staging origin>
```

Stop the staging service first (`docker compose -p ms-receipts-staging ... stop receipt-processor`): the health port is a per-container lock, so it does not stop two containers from both leasing work.

For a compose deployment, keep a local override next to the compose file. It is **not** in the repository; create it yourself, for example `deploy/receipt-processor/compose.browser.local.yaml`:

```yaml
services:
  receipt-processor:
    build: { target: browser }
    image: ms-trading/receipt-processor:browser
    mem_limit: 1536m
    pids_limit: 512
    shm_size: 256m
    tmpfs:
      - /tmp:size=256m
```

Then run `docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.browser.local.yaml up -d --build`, and add `CBE_RECEIPT_RETRIEVAL=browser_json` and `CBE_AUTOMATED_ACCESS_AUTHORIZED=yes` to the env file. Check `docker inspect` afterwards: compose merges `tmpfs` entries, it does not replace them.

**Rollback:** remove `CBE_RECEIPT_RETRIEVAL` (or set it to `direct_json`) and restart, or run the default image again. No data changes either way.

## 4. Owner-operated genuine probe (only with CBE's permission)

Status only: the probe prints booleans, HTTP statuses, an error category and timings. The link goes into a hidden prompt and an environment variable, **never into a command argument**, and is removed afterwards. Use an existing merchant receipt: no payment is made and nothing is written.

### A. Windows PC

```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012
npx playwright-core install chromium-headless-shell     # once; skipped if present
$s = Read-Host 'CBE receipt link' -AsSecureString
$env:CBE_RECEIPT_LINK = [System.Net.NetworkCredential]::new('', $s).Password
$env:CBE_AUTOMATED_ACCESS_AUTHORIZED = 'yes'
$env:CBE_EXPECTED_RECEIVER_SUFFIX = '<the 4 digits configured in RECEIVING_ACCOUNTS as cbe:XXXX>'
node scripts/cbe-browser-probe.mjs
Remove-Item Env:CBE_RECEIPT_LINK, Env:CBE_AUTOMATED_ACCESS_AUTHORIZED, Env:CBE_EXPECTED_RECEIVER_SUFFIX
```

### B. VPS, inside the browser image (the address that matters)

The probe is mounted read-only into the image built in section 3. It uses that image's own module, playwright-core and headless shell.

```bash
cd <repository checkout on the VPS>
read -rs -p 'CBE receipt link: ' CBE_RECEIPT_LINK; echo; export CBE_RECEIPT_LINK
read -r -p 'Expected receiving suffix (4 digits): ' CBE_EXPECTED_RECEIVER_SUFFIX; export CBE_EXPECTED_RECEIVER_SUFFIX
docker run --rm -e CBE_RECEIPT_LINK -e CBE_EXPECTED_RECEIVER_SUFFIX -e CBE_AUTOMATED_ACCESS_AUTHORIZED=yes \
  --memory=1g --pids-limit=512 --shm-size=256m --read-only --tmpfs /tmp:size=256m --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$PWD/scripts/cbe-browser-probe.mjs:/app/scripts/cbe-browser-probe.mjs:ro" \
  ms-trading/receipt-processor:browser node scripts/cbe-browser-probe.mjs
unset CBE_RECEIPT_LINK CBE_EXPECTED_RECEIVER_SUFFIX
```

Read the result with the table in `docs/reports/MC-CBE-BROWSER-001.md` section 11. `http_401`, `http_403` or `access_challenge` means **stop and ask CBE**: never retry it or disguise the browser.

## 5. `receiving_account_mismatch` (the founder's Windows probe)

What it means: the JSON arrived complete, the mapper read the **credit** side (`creditAccountNo`), and its last 4 digits differ from `CBE_EXPECTED_RECEIVER_SUFFIX`. It is **not** a successful verification, and the Worker would refuse that receipt too (`not_merchant_account`).

The mapping was checked and is correct (tests in `tests/unit/cbe-browser-retrieval.test.ts`):

- receiver = `creditAccountNo`, `creditAccountHolder`, `amountCredited`, `creditCurrency`. The debit side is used only as the payer.
- Masked or formatted numbers (`1********2065`, `1000****2065`, spaces, hyphens, surrounding blanks) all give the true last 4 digits.
- A number whose tail is masked or followed by text gives **no** suffix. That is reported as `receiving_account_missing`, never as a mismatch.
- The probe only checks a value of exactly 4 digits. Anything else (a full account number, a leading blank) turns the check off rather than producing a mismatch.

So no formatting path produces a false mismatch. The likely causes, most likely first:

1. **The link came from a payment the merchant account SENT.** CBE also attaches a receipt link to debit SMS ("debited", "transferred"). The probe now adds `expected_account_is_payer_side` when your 4 digits are on the debit side.
2. **The expected suffix was wrong.** For example, the last 4 digits of a personal account, a phone number, or the first 4 digits.
3. **The receipt really is for another receiving account.** For example, a second merchant account, or a payment that went to a different account.

Checklist (no values need to be shared, only yes or no):

- [ ] On the merchant phone, the SMS with the link says the account was **credited** or **received**, not debited or transferred.
- [ ] Open the same link in a normal browser on that phone. The **receiver/credited** account shown (masked) ends in the 4 digits you used.
- [ ] Those 4 digits equal the `cbe:XXXX` entry in the Worker's `RECEIVING_ACCOUNTS`.
- [ ] Re-run the probe with the corrected suffix. If `issues` contains `expected_account_is_payer_side`, take a link from an incoming payment instead.
- [ ] If the receipt page's receiver account matches your digits **and** the probe still reports a mismatch, stop and report it: that would be a mapping defect. Nothing in the mocked tests reproduces it.

Never "fix" a mismatch by relaxing the suffix check, swapping accounts or allowing an extra account.

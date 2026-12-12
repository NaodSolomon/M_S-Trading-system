# Receipt recognition on the optional enrollment website (WO-033 / WO-034 / WO-035; scope note WO-057)

Status: implemented on branch `work/mc-integration-004`. Accuracy has been measured on SYNTHETIC layouts only (see the Accuracy section).

## Browser-local recognition vs Telegram attachments (WO-057)

Since MC-INTEGRATION-005A the Telegram bot is the primary customer channel and the website is optional. The two must not be confused:

| | Optional website (this document) | Telegram bot |
|---|---|---|
| Where the file is read | In the customer's browser; the file never leaves the device | **Not read at all.** A photo or document sent to the bot is answered with "I cannot read screenshots or PDFs sent here, and I do not download them. Please type the reference instead" |
| Server sees | Only the values the customer confirms and submits | Only the typed provider, reference and last 4 payer digits |
| Telegram `getFile` / download | — | Never called (asserted in `tests/e2e/telegram-first.test.ts` and the transcripts) |

A file sent to the bot is still stored by Telegram on its servers, as any chat message is; the bot cannot change that, so it must never claim the file "stays on your device". Native attachment OCR is **not implemented**, deliberately. Reasons and options are in `docs/architecture/telegram-first-enrollment.md` (section "Receipt files in Telegram").

## Purpose and non-goals

When a customer picks a receipt screenshot or PDF, the page suggests values for the claim form: provider, transaction reference, amount and the payer's last 4 digits. This is **data-entry assistance only**:

- Nothing is submitted automatically. The customer has to check and can edit every field. Manual entry always works and is the fallback for every error.
- A receipt image, its OCR text or its QR code is **never proof of payment**. Payment is still verified against the merchant account (SMS or statement evidence) and manual review, as before. The server treats a claim made from OCR exactly like a typed one.
- Receipt files are never uploaded, either to our server or to third parties.

## Flow

```
file input ──► /receipt.js (static asset, imported only after a file is picked)
   │  magic bytes + MIME cross-check + size limit
   ├─ PNG/JPEG/WebP ─► createImageBitmap ─► canvas (longest side ≤ 2400 px)
   │                     ├─► QR: BarcodeDetector, else jsQR
   │                     └─► OCR: tesseract.js worker (eng, LSTM)
   └─ PDF ─► pdf.js worker (first 3 pages)
               ├─ text layer has ≥ 20 alphanumerics ─► use that text; render page 1 for QR only
               └─ no usable text ─► render each page (≤ 2400 px, scale ≤ 3) ─► QR + OCR
   ▼
extractReceiptHints(qrText + "\n" + text)       // packages/domain, bundled to /dist/receipt-extract.mjs
   ▼
fill empty-or-not fields → "Suggested from your receipt: … Check every field" (never submits)
```

The extraction runs **in the browser**, not through `/api/receipt-hints`. Reasons:

1. OCR text contains names and account fragments. Keeping it on the device matches the promise that receipt contents never leave the phone, and nothing has to be bounded, logged or scrubbed on the server.
2. The same TypeScript function (`packages/domain`, unit-tested) is bundled by esbuild into a 4 KB module. There is one source of truth and no second implementation.
3. `/api/receipt-hints` keeps its 2000-character limit and its exact behaviour, so the existing endpoint test is unchanged. The page no longer calls it. It can be retired in a later change.

## Components and files

| Piece | Where | Notes |
|---|---|---|
| Extractor | `packages/domain/src/index.ts` (`extractReceiptDetails`, `extractReceiptHints`) | Pure, no I/O. Integer minor units only. Reads at most 20,000 characters. |
| Browser reader | `apps/worker/public/receipt.js` (committed) | ES module with validation, limits, timeouts, OCR/PDF/QR orchestration and friendly errors |
| UI | `apps/worker/src/enrollment/page.ts` | Lazy `import('/receipt.js')`, progress text, fills fields, shows QR text as plain text |
| Vendor files | `apps/worker/public/dist/` (gitignored, generated) | Produced by `scripts/vendor-receipts.mjs` |
| Static serving | `apps/worker/wrangler.jsonc` `"assets": { "directory": "./public" }` | Assets are served before the Worker and never bundled into it |
| Asset headers | `apps/worker/public/_headers` | `nosniff` everywhere, plus a strict CSP on `/dist/*` (this CSP governs the web workers) |

### Producing the vendor files

`node scripts/vendor-receipts.mjs` (or `npm run vendor`) copies the needed files from `node_modules` into `apps/worker/public/dist/`. It also bundles the extractor with esbuild. It runs automatically as `predev`, `predev:live` and `prebuild` of `apps/worker`, so `npm run dev`, `npm run dev:live` and `npm run build` work right after `npm ci`. If a package is missing, the script fails with a clear message. Multi-MB binaries are not committed.

Files that are shipped: `tesseract.esm.min.js`, `worker.min.js`, the three LSTM-only cores (`tesseract-core{,-simd,-relaxedsimd}-lstm.wasm.js`, wasm embedded; the worker picks one by SIMD support), `eng.traineddata.gz` (4.0.0_best_int), `pdf.min.mjs`, `pdf.worker.min.mjs`, the pdf.js image decoders (openjpeg, jbig2, qcms and their JS fallbacks) with their licenses, and `jsQR.js`. **Not shipped:** pdf.js `quickjs-eval` (the PDF JavaScript sandbox), the viewer, cmaps and standard fonts.

## Dependencies (evaluation)

| Package | Version | License | Shipped size | Maintenance | Why |
|---|---|---|---|---|---|
| tesseract.js | 7.0.0 | Apache-2.0 | 64 KB + 112 KB worker | Active (7.0.0 released Dec 2025) | The only mature in-browser OCR. Runs in a web worker. Paths are configurable, so it can be fully self-hosted. |
| tesseract.js-core | 7.0.0 | Apache-2.0 | 3 × 3.8 MB on disk; **one** (~3.8 MB, compresses well) is downloaded per device | Same project | Tesseract 5 compiled to wasm |
| @tesseract.js-data/eng | 1.0.0 | npm package MIT; the data is Tesseract's tessdata (Apache-2.0) | 2.9 MB (best_int, gzipped) | Same project | English LSTM model. Cached in IndexedDB after the first use. |
| pdfjs-dist | 6.5.438 | Apache-2.0 | 464 KB + 1.3 MB worker + ~0.9 MB decoders | Very active (Mozilla) | Text layer and rendering. pdf.js 6 has no `eval` code path. |
| jsqr | 1.4.0 | Apache-2.0 | 252 KB (loaded only when BarcodeDetector is missing or fails) | Dormant since 2021, but stable and pure JS with no dependencies | QR fallback for Safari, Firefox and desktop browsers without BarcodeDetector |
| esbuild | 0.28.2 | MIT | build-time only | Already in the tree via wrangler (same version, pinned explicitly) | Bundles the extractor for the browser |

All of these are `devDependencies` of `apps/worker` (esbuild is in the root), because the Worker never imports them. The first OCR on a device downloads about 7 MB from our own origin. Later runs use the HTTP cache and IndexedDB. The Worker bundle does not contain any of these libraries (checked: no `tesseract`, `jsQR` or `GlobalWorkerOptions` strings in `dist/index.js`).

## Limits and validation (browser)

| Check | Value |
|---|---|
| Accepted types | PNG, JPEG, WebP, PDF. Detected by **magic bytes**. If the browser reports a MIME type, it must agree. |
| Image size | ≤ 8 MB |
| PDF size / pages | ≤ 5 MB, first 3 pages, file must start with `%PDF-` |
| Pixels | Decoded once, then downscaled so the longest side is ≤ 2400 px before QR and OCR. PDF render scale is ≤ 3 with the longest side ≤ 2400 px. pdf.js `maxImageSize` is 16 MP. |
| Timeouts | PDF open 20 s. OCR 180 s, which includes the one-time model download on a slow connection. Workers are terminated on timeout and after every run. |
| Concurrency | The file input is disabled while a file is being read |
| Text into the extractor | QR text ≤ 2000 chars. The extractor reads ≤ 20,000 chars. A hostile-input test checks that extraction stays bounded. |

Errors map to plain messages ("Use a PNG, JPEG or WebP image, or a PDF.", "This PDF is password-protected.", "This PDF could not be read.", "Reading the receipt took too long.") followed by "Please type the details." Fields keep whatever the customer typed.

## PDF safety

- `getDocument({ data, isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false, maxImageSize, wasmUrl, disableAutoFetch: true })`. pdf.js 6 has no eval path at all. The flag is kept for clarity.
- Rendering uses `annotationMode: DISABLE`: no forms, links or widgets. The PDF scripting sandbox (`quickjs`) is not shipped, and nothing calls into scripting. Embedded files and URLs are never opened.
- Encrypted PDFs fail with `PasswordException`, which is shown as a friendly message. Malformed PDFs show a generic "could not be read".
- The file's bytes are passed to the pdf.js worker (the buffer is transferred and detached) and are discarded with `loadingTask.destroy()`. The image bitmap is closed after use. Nothing is stored. Only tesseract's language model is cached, in IndexedDB.

## QR codes

- Decoded with `BarcodeDetector` when it is available (Android Chrome), otherwise with jsQR (desktop browsers, Safari, Firefox; headless Edge used jsQR in our test).
- **QR content is untrusted.** It is never navigated to, fetched, or rendered as HTML. It is passed to the extractor as text and shown to the customer as plain text (`textContent`, first 160 chars) with the label "(not opened)".
- Payloads we expect but have **not verified**, because no real receipt QR has been seen:
  - a bare FT reference (`FT` + 10 alphanumerics, provisional),
  - a verification-style URL, for example the third-party-reported `https://apps.cbe.com.et:100/?id=<FT ref><8 account digits>`, from which the extractor takes only the FT reference,
  - an opaque receipt token or URL (for example a CBE `mbreciept` link), which yields no reference, only the provider,
  - unrelated or malicious text, which yields no hints or wrong hints that the customer must correct.
- QR text is placed before the OCR text, so an exact FT reference from the QR wins over a noisy OCR one.

## Extraction rules (summary)

- **Amount** = the principal transferred or paid amount only. A number counts if its label is a principal label ("Transferred amount", "Payment amount", "Amount", "You have paid"; OCR variants "Arnount" and "Am0unt" are accepted). The label may be on the line above. Labels containing total, debit, charge, fee, VAT, tax, levy, disaster, risk, recovery, balance, commission, stamp or discount **never** count, so "Total amount debited 100.61" is ignored. On a line that OCR merged with a fee column, each value is judged by the text right before it. If there is no principal label, an unlabeled ETB/Birr amount is used only when the text contains no fee or total labels at all (QR or short text). Otherwise no amount is suggested. Principal candidates that disagree also give no amount. Parsing is integer-only via `parseEtbToMinor`. OCR noise that is handled: `O` read as `0` inside numbers, `"1, 100.00"`, `ETB`/`Birr`/`Br`.
- **Reference**: on CBE receipts the FT pattern takes priority (also inside URLs, ignoring trailing account digits). Otherwise a labeled value (Transaction number/ID/No, Reference, Ref No, Txn ID, Receipt No) on the same or the next line, 6–32 alphanumerics with at least one digit, normalized with `normalizeReference`. An FT pattern without "CBE" in the text does not set the provider, because other T24 banks use FT references too.
- **Provider**: `telebirr` or `ethio telecom` gives telebirr, `CBE` or `Commercial Bank of Ethiopia` gives cbe. A CBE receipt for a transfer *to* a telebirr wallet stays cbe when an FT reference is present.
- **Payer/receiver suffix**: only the last 4 digits of a masked (`1000****4821`, `9** *** 1234`) or long (8 or more digits) number labeled payer/sender/from or receiver/beneficiary/to. PDF "Payer / name / Account / number" layouts are handled by section tracking.
- **Status** (completed, success, failed, …) and **occurredAt** (date/time text as printed) are returned by `extractReceiptDetails` only. Names, balances, merchant IDs and free text are never returned.
- `extractReceiptHints` (used by the page and `/api/receipt-hints`) returns `{provider, reference, amountMinor, payerSuffix}`. `extractReceiptDetails` adds `currency`, `status`, `occurredAt` and `receiverSuffix`.

## CSP

- Page: added `worker-src 'self'` only. tesseract runs with `workerBlobURL: false`, so no `blob:` is needed. **`'wasm-unsafe-eval'` is not needed on the page**: wasm is compiled only inside the workers, and a dedicated worker loaded from a same-origin URL gets its policy from its own response. Verified in headless Edge against `wrangler dev` with the real page CSP: all 5 synthetic files were processed with no CSP violations.
- Workers (`/dist/*` via `_headers`): `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; base-uri 'none'`.
- The frame, script, connect and form restrictions are unchanged. The browser test recorded network requests only to our own origin, and only GETs. The file was never POSTed.

## Accuracy (SYNTHETIC-LAYOUT ONLY)

Genuine-layout accuracy is **unverified**: `private-evidence/` is empty and no real CBE or telebirr receipt has been seen. The figures below come from receipts we invented and rendered ourselves, so they overstate real-world accuracy. Real screenshots have different fonts, logos, dark mode, Amharic text, compression and cropping.

Samples (all synthetic, invented values) were generated locally in `docs/evidence/mc-integration-004/receipts/` and are **not committed** (git-ignored): realistic imitations of bank receipts could be misused as fake payment proof. Regenerate them locally when needed. Files: `synthetic-cbe-mobile.png` (1000 px wide, with a QR code containing `FT26345K7Q2M`), `synthetic-cbe-mobile-photo.jpg` (rotated, blurred, JPEG q50), `synthetic-cbe-mobile-lowres.jpg` (360 px wide, JPEG q30), `synthetic-telebirr.png`, `synthetic-cbe-receipt-text.pdf` (text layer) and `synthetic-telebirr-image-only.pdf` (no text layer).

**Node, tesseract.js 7 + eng best_int, `extractReceiptDetails`, field level** (2026-12-12):

| Sample | provider | reference | amount | currency | status | date | payer4 | receiver4 |
|---|---|---|---|---|---|---|---|---|
| cbe-mobile.png | ok | ok | ok | ok | ok | ok | ok | ok |
| cbe-mobile-photo.jpg | ok | ok | ok | ok | ok | ok | ok | ok |
| cbe-mobile-lowres.jpg | missing (header dropped) | ok | ok | ok | ok | ok | missing (`1000-4821`) | ok |
| telebirr.png | missing (white-on-blue header not read) | ok | ok | ok | ok | ok | ok | n/a |

**28/31 fields correct, 0 wrong.** All misses were empty results, never wrong values. OCR took about 0.4–1.1 s per image on a desktop CPU. In the low-res sample OCR turned "100.61" into "10061", and that value was still rejected because of its "Total amount debited" label.

**Browser end to end** (headless Edge, real page and CSP on `wrangler dev`, form fields after the file was picked):

| File | provider | reference | amount | payer | QR | time |
|---|---|---|---|---|---|---|
| cbe-mobile.png | cbe | FT26345K7Q2M | 100 | 4821 | `FT26345K7Q2M` (jsQR) | 2.2 s incl. first model load |
| telebirr.png | (empty) | DL47XK2P9Q | 2750 | 0471 | none | 1.2 s |
| cbe-mobile-photo.jpg | cbe | FT26345K7Q2M | 100 | 4821 | not found (blur) | 1.6 s |
| cbe-receipt-text.pdf | cbe | FT26335AB12C | 1100 | 5512 | none in sample | 0.7 s (text layer) |
| telebirr-image-only.pdf | (empty) | DL47XK2P9Q | 2750 | 0471 | none | 1.4 s (render + OCR) |

Error paths checked in the same harness: a text file renamed `.png` was rejected by magic bytes, a malformed `%PDF-` file gave "could not be read", and a 9 MB PNG was rejected by size. Not tested: an encrypted PDF (handled by `PasswordException`), real phones (Android Chrome with BarcodeDetector, iOS Safari), and slow networks.

**Re-run in MC-INTEGRATION-005A** (2026-12-12, headless Edge on the redesigned page, desktop and mobile viewports): the same synthetic layouts re-rendered at the real fees (`docs/evidence/mc-integration-005a/demo-receipts/`, git-ignored for the same reason):

| File | provider | reference | amount | payer |
|---|---|---|---|---|
| synthetic-cbe-screenshot-3300.png | cbe | FT26345K7Q2M | 3300 | (empty) |
| synthetic-telebirr-screenshot-3000.png | (empty, as before) | DL47XK2P9Q | 3000 | 0471 |
| synthetic-cbe-receipt-3000.pdf | cbe | FT26335AB12C | 3000 | 5512 |

Recognition still works after the redesign; genuine-layout accuracy is still unverified.

Text-level unit tests (`tests/unit/receipt-extraction.test.ts`, fixtures in `tests/fixtures/receipts/`) cover clean and noisy OCR shapes for each document type, and assert that totals, fees and balances are never chosen.

## Known limits

- Only English OCR. Amharic text is ignored or read as noise.
- White-on-colour headers (provider logos) are often not read, so the provider stays empty and the customer chooses it.
- OCR can still misread reference characters (O/0, I/1, S/5). References are **not** auto-corrected because the format is provisional. The customer must compare them with the receipt.
- The FT reference format (`FT` + 10) and the telebirr format (10 alphanumerics) are provisional. A longer real reference followed by digits inside a URL would be truncated to 12 characters.
- "CBE Birr" wallet receipts are reported as `cbe`, which is not verified.
- Lookbehind regexes need Safari 16.4 or later. On older browsers the module fails to load and the page falls back to manual entry.
- jsQR can be slow on very large canvases. The 2400 px cap bounds this.
- If the asset step is skipped (`public/dist` missing), the page shows "Could not read this file. Please type the details." and manual entry is unaffected.

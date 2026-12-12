# CBE receipt resolution: SMS receipt links vs FT references (WO-032)

Status: desk research, 2026-12-12. **No receipt URL was opened or fetched** while writing this: no `mbreciept.cbe.com.et` link, no `apps.cbe.com.et` receipt URL, no telebirr receipt URL. No resolver has been implemented. Sources are public pages, search snippets and third-party READMEs, each cited below.

## Question

CBE incoming-transfer SMS messages to the merchant reportedly carry a receipt link of the form `https://mbreciept.cbe.com.et/v2-<token>`. Note the provider's spelling, "reciept". Customers, on the other hand, give us an **FT reference** (for example `FT24123ABCDE`), which they copy from an app screenshot, a PDF receipt or possibly a QR code. Can we match the SMS credit to the customer's claim exactly, by reference?

## ESTABLISHED FACTS

These come from an official source, from our own system, or from several independent sources that agree.

1. **Our own SMS evidence carries only the opaque link, not the FT reference.** The worker already stores such credits under a placeholder reference (`UNRESOLVED_PREFIX` / `unresolvedReference()` in `packages/domain`), so that they can never match a claim. That is the current, safe behaviour.
2. **CBE publishes no merchant API or receipt-verification API.** None was found. The only official mention is in CBE's own mobile app: release notes for v1.2.9 list "Receipt verification" as an in-app service (App Store listing, seller Commercial Bank of Ethiopia: https://apps.apple.com/us/app/id1534203410). That is an in-app feature, not an integration interface.
3. **Several independent third-party projects describe the same legacy lookup**: `https://apps.cbe.com.et:100/?id=<FT reference><last 8 digits of the account>`, which returns a **PDF** that the projects parse for names, accounts, amount, date and reference (https://github.com/nahomal/ethiobank_receipts, https://unpkg.com/@mfissehaye/cbe-utils@1.0.2/README.md, https://github.com/Vixen878/verifier-api). That these projects report this pattern is established. That it is official, stable, or allowed for our use is **not**. verifier-api says explicitly that it is "not an official API".
4. One of those projects turns off TLS certificate verification because "CBE's intermediate certificates are invalid" (cbe-utils README). Any future client must **not** copy that.
5. The National Bank of Ethiopia runs a general fraud-awareness notice about impersonation over messaging channels (https://nbe.gov.et/public-notice-2). We found no official CBE guidance specific to fake receipt screenshots. A 2020 fake-deposit-screenshot case against a retailer has been reported (https://addisfortune.news/?p=33811).

## HYPOTHESES (unverified; do not build authorization on them)

- **H1. The FT reference format is `FT` + 10 alphanumerics (12 characters).** Three third-party projects agree (tx-verify on PyPI from a snippet only, verifier-api, Verify.ET docs at https://verify.et/docs/api). The internal structure, for example `FT` + YYDDD + 5 characters, is **not** confirmed. Temenos T24 sources only describe "prefix + sequence" (https://apis.io/schemas/temenos-transact/temenos-transaction/). Our extractor treats the format as provisional.
- **H2. The `mbreciept` token is a separate "Receipt ID" that resolves to the same receipt on its own, without an account suffix.** This is stated only by one commercial vendor (Verify.ET). **Nothing public says what the token encodes or how it maps to an FT reference.** It may be random, signed, or contain the FT reference in encoded form. We must not try to decode it.
- **H3. The QR code on CBE app or PDF receipts contains the FT reference or a verification URL.** No public source describes the payload. Our extractor accepts a bare FT, an FT inside a URL, or an opaque token, and verifies none of them.
- **H4. Telebirr receipts resolve at `https://transactioninfo.ethiotelecom.et/receipt/<transaction number>`.** Several third-party projects report this pattern. The 10-character number format comes from only two of them. There are reports of geo-blocking or 403 errors from outside Ethiopia. No official merchant query API is public. It appears to be given only to onboarded merchants.

## Is exact reference matching achievable?

**Not with the evidence we have today.**

- The SMS gives us token T. The customer gives us FT reference R. No verified function maps T to R or R to T.
- An exact match would need one of these:
  - (a) An authorized lookup that turns T into a receipt document containing R. Today that would mean using the `mbreciept` endpoint, which is undocumented, unauthorized for us, and which we have not examined.
  - (b) A merchant statement or export from CBE that lists R for each credit. This is the established route, already used through manual statement approval.
  - (c) Paired real evidence (one SMS plus the matching receipt for the same transfer) showing a stable relationship. We have none: `private-evidence/` is empty.
- Amount, time window and account suffix are **not** identifiers. Two customers can pay the same price within minutes of each other, and suffixes collide. They may rank candidates for a human reviewer but must **never** authorize on their own.

## Secure design for a future resolver (only if CBE authorizes it)

This is to be built only after written permission from CBE (or a contract with an authorized aggregator) and paired real evidence that confirms H2. Until then: **manual review**.

1. **Authorization first.** Get written permission from the provider, or an official API with credentials. Record the decision in `docs/decisions`. Scraping a consumer receipt page is not an acceptable basis.
2. **Allowlist the input.** Parse with `new URL()`. Require scheme `https:`. The host must exactly equal an allowlisted name (for example `mbreciept.cbe.com.et`): no suffix matching, no IP literals, no userinfo, and the default port only, unless the provider documents another. The path must match a strict pattern (for example `^/v2-[A-Za-z0-9_-]{8,128}$`) with no query string or fragment. Rebuild the URL from the parsed parts and never pass the raw string on.
3. **Network safety (SSRF).** Do not follow redirects (`redirect: 'manual'`, and treat any 3xx as a failure), or allow at most a same-host redirect that is re-validated. If the runtime lets us see the resolved IPs, reject private, loopback, link-local and metadata ranges. Cloudflare Workers `fetch` cannot reach private networks, but keep the check in any other runtime. Validate HTTPS certificates normally and **never** turn verification off (compare fact 4).
4. **Bounds.** Connect and total timeout of about 10 s. Read at most about 1 MB of the response, streaming and aborting past the limit. Accept only the expected content type (PDF or HTML). Allow one request per credit with backoff, rate-limit per provider, and add a circuit breaker after repeated failures.
5. **Parse defensively.** Treat the response as untrusted: no script execution, no following of embedded links, and a PDF text layer only. Validate the result strictly. The FT reference must match the provisional pattern. The amount must parse as integer minor units and **equal** the SMS amount. The receiver suffix must equal our receiving account. The date must fall within the SMS timestamp window. Any mismatch leads to review, never to auto-approval.
6. **Minimize data.** Store only the resolved reference, the amount, the receiver suffix and a hash of the token. Never store payer names, full account numbers or the document itself.
7. **Redacted diagnostics.** Log the outcome class (`ok`, `timeout`, `http_4xx`, `parse_fail`, `mismatch`) and a token hash, never the token, URL, document text or names.
8. **Failure handling.** Any failure leaves the credit unresolved, as it is today, and goes to manual review. A resolver outage must never block or approve enrollments.
9. **Separation.** Run the resolver in its own job with its own feature flag (off by default) and its own audit entries. Its output is still subject to `evaluateMatch` and the human-review rules.

## Conclusion

Without a verified, authorized mapping between the SMS receipt token and the FT reference, **keep manual review** for CBE credits that arrive with only the opaque link. Customer-side OCR, PDF and QR reading (WO-033/034/035) only speeds up typing the reference. It is not evidence. **Never authorize on amount, time or account suffix alone.** Next steps that would change this conclusion: (1) collect paired real evidence (an SMS and the receipt for the same test transfer) into `private-evidence/`, and (2) ask CBE about an official merchant notification or verification channel.

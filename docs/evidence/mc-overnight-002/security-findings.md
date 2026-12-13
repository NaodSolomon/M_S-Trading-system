# MC-OVERNIGHT-002 security review (WO-093)

Date: 2026-12-13. Scope: the code on `work/mc-overnight-002`. Method: code reading of every unauthenticated
or customer-reachable path, plus reproduction scripts for each finding. Local and synthetic only.

`npm audit` (production and all dependencies): **0 vulnerabilities**.

## Findings

| ID | Severity | Component | Finding | Status | Evidence / regression test |
|---|---|---|---|---|---|
| SEC-01 | Medium | `packages/domain` receipt text parser | The account-number regex backtracked catastrophically: 2,000 `x` characters took 3,177 ms. Receipt text is customer-controlled (OCR output and typed fields), so one message could hold the Worker's CPU. | **Fixed.** The regex was replaced by one linear scan over digit/mask runs. | `tests/unit/receipt-extraction.test.ts` "SEC-01": 8 hostile 20,000-character inputs, each under 500 ms; account suffix behaviour unchanged. |
| SEC-02 | Medium | Receipt processor | A small PDF can expand to a huge content stream: a 64 KB file with 32 MB of drawing commands reached 522 MB of memory in 8.8 s inside the processor. On a 1 GB machine this could stop the processor for everyone. | **Fixed.** Each file is now read in a child process with a capped heap (`RECEIPT_HEAP_MB`, default 384) and a hard kill at the job time limit plus 5 s. A crash becomes `malformed`, a kill becomes `timeout`, and the next file gets a fresh child. The child gets no token or secret environment variables. | `tests/integration/receipt-isolation.test.ts` (3 tests): a 128 MB-content PDF kills the child (exit 134) and the next file reads correctly; a hung reader is killed and reported as `timeout`; secrets are stripped and oversized input never starts a child. |
| SEC-03 | Medium | Dashboard sign-in | The failed-sign-in limit was one counter for the whole site, so anyone could send 20 bad codes and lock out every real viewer. | **Fixed.** The limit is now per visitor (a truncated SHA-256 of the connecting IP, never stored in clear), 20 failures per 15 minutes. | `tests/e2e/dashboard-reports.test.ts` "SEC-03". |
| SEC-04 | Low | Device pairing | Unauthenticated pairing failures were unlimited, each adding an audit row. Also found: a failed pairing attempt left a false `device_paired` audit row. | **Fixed.** 10 failures per visitor per 15 minutes (then 429). The `device_paired` row is only written when the device row exists. | `tests/e2e/device-reconciliation.test.ts` "SEC-04". |
| SEC-05 | Low | Configuration | Synthetic payment events were allowed whenever `ENVIRONMENT` was anything except `production`, including unset or misspelled. | **Fixed.** Synthetic events and synthetic templates now need `ENVIRONMENT=local` or `test`. A missing `ENVIRONMENT` is listed under missing configuration (admin `/health` command and the dashboard Operations page). | `device-reconciliation.test.ts` runs the refusal for `production`, empty, `prod` and `staging`. |
| SEC-06a | Low | Receipt job queue | After a lease expired and another processor run re-leased the job, the first holder could still post a result. | **Fixed.** Each lease gets a random token; `/file` and `/result` need it in `x-receipt-lease`. The processor sends it. | `telegram-native.test.ts` "SEC-06". |
| SEC-06b | Low | Receipt job queue | A job leased by a processor that then died stayed `processing` until something re-leased it, leaving the customer on "still reading". | **Fixed.** The scheduled sweep fails a job whose lease expired more than one lease period ago, and the customer is told to retry or type the details. | `telegram-native.test.ts` "SEC-06". |
| SEC-06c | Low | Receipt daily limit | The 10-receipts-per-day limit counted rows in `receipt_jobs`, which the 7-day cleanup and cancellations can remove. | **Fixed.** It now counts the append-only `receipt_queued` audit rows. | `telegram-native.test.ts` "duplicates…daily limit applies" (jobs deleted, limit still holds). |
| SEC-07 | Design (open) | Payment matching | If two customers submit the same genuine receipt, the first claimant would win an automatic match. | **Open; mitigated.** Automatic matching stays off. Needs payer-ownership verification before it is turned on (release gate). | n/a |
| SEC-08 | Info | SMS receiver | A spoofed "reversal" SMS from an allowlisted sender could revoke a real payment. | **Documented.** Reversals already alert admins; recommendation: send reversals to manual review rather than acting automatically before production. | n/a |
| SEC-10 | Info | Configuration | A short webhook secret is accepted. | **Mitigated.** With `TELEGRAM_MODE=live` a secret under 32 characters is listed as missing configuration. | Listed by the admin `/health` command and on the dashboard. |

The limiter rows (`rate_events`) are pruned after 24 hours by the scheduled cleanup. Migration
`0005_security_hardening.sql` is additive (one column, one index, one table).

## Controls re-checked and found sound

- Telegram webhook secret check (constant-time), update de-duplication.
- Callback data: per-user, per-state, expiring, single-use; removed questionnaire values rejected.
- Admin commands: allowlist by numeric Telegram ID, private chat only, forwarded messages ignored.
- Prices decided on the server, stored on the enrollment, never taken from the customer.
- One credit can be allocated once (unique constraint); duplicate device events acknowledged idempotently.
- Dashboard: single-use 128-bit sign-in codes, hashed session tokens, 8-hour expiry, `HttpOnly; Secure; SameSite=Strict`, strict CSP, aggregate-only CSV.
- Device events: ECDSA P-256 signatures, timestamp window, nonce replay protection.
- Receipt routes: fail closed without a token (404), bearer check, pull-only (no inbound processor port).
- Retention: the 7-day cleanup deletes only finished `receipt_jobs` rows; claims, credits, allocations and the audit log are untouched (audit log is append-only by trigger).

## Not covered

No penetration test against a deployed system (nothing is deployed). No review of Cloudflare account settings,
Telegram bot settings or a production host. The Android app was reviewed in an earlier batch and is unchanged here.

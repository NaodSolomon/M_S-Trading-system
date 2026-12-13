# Production email configuration (daily Influencer 1 report)

Status: the transport is implemented and tested with simulated HTTP answers only (MC-OVERNIGHT-002, WO-090).
**No account has been created and no real email has been sent.** Real delivery needs the owner's decisions:
provider, sender identity and recipient (Decision register D-09, D-10, D-02).

## What sends, and when

- One email a day, to Influencer 1 only, at about 00:05 Addis time, covering the previous Addis calendar day.
- Influencer 2 never gets an email: there is no code path for it, and the database refuses such a row.
- The email holds only Influencer 1's affiliate-link totals: no names, Telegram IDs, references, other sources or
  client-wide revenue. The approved design (Arial/Helvetica, HTML plus a plain-text version) is unchanged.

## Fail closed

Real delivery happens only when **all** of these are set; otherwise nothing is sent and reports wait as `pending`:

| Setting | Where | Value |
|---|---|---|
| `EMAIL_MODE` | `wrangler.production.jsonc` vars | `resend` |
| `EMAIL_LIVE_ENABLED` | vars | `true` |
| `EMAIL_FROM` | vars | A sender on a domain verified in Resend, e.g. `M_S Trading <reports@mail.your-domain.com>`. Addresses on `example.*`, `.invalid` or `.test` are refused. |
| `INFLUENCER_1_EMAIL` | **secret** | The influencer's real address (owner to supply). Placeholders are refused. |
| `RESEND_API_KEY` | **secret** | A Resend API key with "sending access" only. |

Anything missing is listed by the admin `/health` bot command (not the public `/health` URL) and on the dashboard Operations page as
`email: …`. The dashboard shows the delivery mode as `SIMULATED (mock)`, `Live set up but OFF` or `LIVE (Resend)`.

## How delivery behaves

| Provider answer | Result |
|---|---|
| 200 with a message id | `sent`, `transport = resend`, time recorded |
| 429, 5xx, timeout or network error | Retried with backoff (2, 4, 8, 16 min), up to 5 attempts, **always with the same idempotency key** `report:<id>:<resend count>`. Resend keeps a key for 24 hours, so a retry cannot produce a second email. |
| 400, 401, 403, 422 | `failed` (permanent: configuration or sender problem); admins are alerted |
| 409, or 200 without an id | `ambiguous`; admins are alerted and nothing is retried automatically |

An admin can resend with `/resend_report <reportId> <reason>`. It is audited and uses a new key, so the
recipient may get a second copy. Stored errors are only a class such as `temporary_failure`: never the address, the key
or the provider's response.

## Set-up steps (owner, when approved)

1. **Choose the provider.** Recommended: Resend, whose free plan covers about 30 emails a month
   (`docs/research/production-hosting-cost-analysis.md` §3). Create the account yourself; the agent creates none.
2. **Verify a sending domain.** Use a subdomain M_S Trading controls, such as `mail.<domain>`, and add the SPF and
   DKIM DNS records Resend shows. In Cloudflare DNS these records must be **DNS only** (not proxied). Wait for
   "Verified".
3. **Create an API key** with sending access only, limited to that domain.
4. **Set the secrets** (never in files or chat):
   ```powershell
   cd apps/worker
   npx wrangler secret put RESEND_API_KEY --config wrangler.production.jsonc
   npx wrangler secret put INFLUENCER_1_EMAIL --config wrangler.production.jsonc
   ```
5. **Set the vars** in `apps/worker/wrangler.production.jsonc` (from the template): `EMAIL_MODE=resend`, `EMAIL_FROM=…`, and only at
   the authorized first send, `EMAIL_LIVE_ENABLED=true`. Deploy (separately authorized).
6. **First-delivery acceptance** (Founder manual, test T-02):
   - First send it to an address the owner controls: set `INFLUENCER_1_EMAIL` to the owner's address.
   - Wait for the 00:05 run, or have an admin resend yesterday's report.
   - Check that it arrived, is not in spam, shows the sender name, looks like the approved preview, and that the
     dashboard says `sent` / `resend`.
   - Check the Resend log shows one message.
   - Only then set the influencer's real address.
7. **To turn it off:** set `EMAIL_LIVE_ENABLED=false` (or remove it) and deploy. Reports keep being generated
   and wait as `pending`.

## Local and test environments

Keep `EMAIL_MODE=mock`. Mock deliveries are recorded as `simulated` and never touch the network. Do not put a real key
in `.dev.vars`.

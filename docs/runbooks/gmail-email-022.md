# Gmail API email transport (release 022, MC-EMAIL-GMAIL-001)

`EMAIL_MODE=gmail` sends the Kmoney influencer report through the Gmail API from one Google mailbox you own. It is an
alternative to Resend: `disabled`, `mock` and `resend` keep working unchanged, and exactly one provider is ever used.
Every existing guard still applies: `EMAIL_LIVE_ENABLED=true`, `INFLUENCER_REPORT_ENABLED`, a real `EMAIL_FROM`, and, outside
production, `INFLUENCER_1_EMAIL` must equal `EMAIL_TEST_RECIPIENT`. If any Gmail setting is missing, nothing is sent:
there is no fallback to Resend. An email problem never blocks or undoes a payment, entitlement, invitation or commission.

**"Accepted" is not "delivered".** A `sent` status means Gmail's API accepted the message and returned a message id. It
does not prove it reached the inbox: check the Sent folder of the sending mailbox and the recipient's inbox (and spam).

Official references:
- users.messages.send: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
- Gmail scopes: https://developers.google.com/workspace/gmail/api/auth/scopes
- OAuth for desktop (loopback + PKCE): https://developers.google.com/identity/protocols/oauth2/native-app

## 1. Google Cloud setup (once)

1. In Google Cloud console, create or select a project. Under **APIs & Services > Library**, enable the **Gmail API**.
2. **OAuth consent screen** (Google Auth Platform): user type **External**, publishing status **Testing**. Add the
   sending mailbox (the Gmail address that will appear in From) as a **test user**. Add only the scope
   `https://www.googleapis.com/auth/gmail.send` (sensitive scope: send only, it cannot read mail).
3. **Credentials > Create credentials > OAuth client ID > Application type: Desktop app.** Download the JSON. A "Web
   application" client is refused by the utility. Keep this file private; never commit it or paste it anywhere.
4. **Testing status limit:** for an External app in Testing, refresh tokens for Gmail scopes **expire after 7 days**. During
   staging, plan to re-authorize weekly (section 6). Before production use, either publish the app and complete Google's
   verification for the gmail.send scope, or use a Google Workspace account with an Internal app; then refresh tokens no
   longer expire after 7 days (they still end when revoked, on password change, or after 6 months unused).

## 2. Authorize locally (no token on screen, in argv or in shell history)

The utility `scripts/gmail-authorize.mjs` (this repository, no dependencies) validates the downloaded file (Desktop app
client, official Google endpoints), opens the Google consent page in your browser, listens once on `127.0.0.1` (random
port, 5-minute limit), checks the `state` value, uses PKCE (S256), requests only gmail.send with offline access, and
then exchanges the code. It never prints the client secret, the code or any token; it reports only success or failure
and whether a refresh token was received.

Sign in as the **sending mailbox** on the consent page. Google warns that the app is unverified (Testing): continue.

Run from `cmd.exe` or Git Bash (byte-exact pipes; PowerShell 5.1 adds a trailing newline, which the Worker tolerates
but is best avoided). Replace `<client.json>` with the path of the downloaded JSON. The staging config is in the separate
staging worktree:

```
set CFG=C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker\wrangler.staging.round2.jsonc
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-012

node scripts\gmail-authorize.mjs <client.json> --print client_id     | npx wrangler secret put GMAIL_CLIENT_ID --config %CFG%
node scripts\gmail-authorize.mjs <client.json> --print client_secret | npx wrangler secret put GMAIL_CLIENT_SECRET --config %CFG%
node scripts\gmail-authorize.mjs <client.json> --stdout              | npx wrangler secret put GMAIL_REFRESH_TOKEN --config %CFG%
```

(Git Bash: `CFG=/c/Users/naods/Documents/Projects/Masterclass-enrollment-cloud-staging/apps/worker/wrangler.staging.round2.jsonc`
and `--config "$CFG"`.) The `--print`/`--stdout` modes refuse to write to a terminal: they only work into a pipe.

Alternative: `--out <new file>` writes the refresh token to a new file (refuses to overwrite; owner-only permissions on
macOS/Linux, on Windows keep it in your user folder). Then `npx wrangler secret put GMAIL_REFRESH_TOKEN --config %CFG% < <file>`
and delete the file.

If the utility says no refresh token was received: remove the app at https://myaccount.google.com/permissions and run
the `--stdout` command again.

## 3. Worker variables (staging, round-2 config)

Set in the `vars` of `wrangler.staging.round2.jsonc` (staging worktree), then deploy as usual:

| Variable | Staging value |
|---|---|
| `EMAIL_MODE` | `gmail` |
| `EMAIL_LIVE_ENABLED` | `true` |
| `EMAIL_FROM` | `M_S Trading <sending-mailbox@gmail.com>` (the authorized mailbox) |
| `GMAIL_SENDER` | `sending-mailbox@gmail.com` (optional; when set, must equal the EMAIL_FROM address or nothing is sent) |
| `EMAIL_TEST_RECIPIENT` | the one address allowed to receive staging email |
| `INFLUENCER_1_EMAIL` | the same address as `EMAIL_TEST_RECIPIENT` (staging data never goes to the real affiliate) |
| `INFLUENCER_REPORT_ENABLED` | `true` |
| `INFLUENCER_REPORT_MODE` | `per_payment` for the staging demonstration, otherwise `daily` |

Secrets (never vars): `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` (section 2). `RESEND_API_KEY` is not
needed and is ignored while `EMAIL_MODE=gmail`.

## 4. Report policy

- **Staging, `per_payment`:** one report per newly allocated Kmoney (validated affiliate link) payment, sent only to
  `EMAIL_TEST_RECIPIENT`. Nothing for M_S Trading or Bertemios customers, duplicate or rejected claims, or payments
  confirmed before the mode was switched on; no historical resend. The daily report is not generated in this mode.
- **Production:** daily only. One logical report per completed Addis Ababa day (generated after 00:05 EAT, durable key
  campaign + day), sent to `INFLUENCER_1_EMAIL`. `INFLUENCER_REPORT_MODE=per_payment` is ignored in production and named in
  `/health`. The two modes are never active together.
- Content is aggregate counts and amounts only: no customer names, Telegram ids or usernames, phone numbers, bank
  references, account numbers, receipts or SMS text.

## 5. Checking delivery

1. Confirm a payment (staging) or wait for the day's report. Then open the **Sent** folder of the sending mailbox: the
   message must be there. Then check the recipient inbox and spam folder.
2. Configuration: the admin bot command `/health` shows "Email delivery settings" under configuration required until the
   setup is complete; the underlying `email: ...` items name the missing setting (never its value).
3. Status: the email health summary (`emailHealth`, shown in `/health` and `/diagnose` once wired) gives provider,
   configured, authorization (`authorized`, `reauthorization_required` or `unknown` before the first send), last accepted
   time, queued / failed / ambiguous counts and the last failure reason code. The dashboard Reports page shows each daily
   report's status; the message id Gmail returned is recorded in the audit log (`email_accepted`).
4. Statuses: `sent` = accepted by Gmail. `pending` = queued or retrying (429/5xx retry with backoff, never sooner than
   Gmail's Retry-After). `failed` = refused, or `reauthorization_required`. `ambiguous` = a timeout or network error after
   the request left: Gmail may or may not have it, so it is **never re-sent automatically**. Look in Sent first.
5. Resending after checking: daily report `/resend_report <reportId> <reason>`; per-payment report `/retry <outboxId>`.
   Both warn that a message whose earlier status was `ambiguous` or `sent` may arrive twice.

## 6. Reauthorization (`reauthorization_required`)

Shown when Google refuses the refresh token (`invalid_grant`: 7-day Testing expiry, revoked, password changed) or the send
is still unauthorized after one refresh. The admins get an alert; the report stays `failed` and visible, never marked sent.

1. Run the `--stdout` command from section 2 again (sign in as the sending mailbox).
2. The new secret applies to new Worker instances immediately.
3. Re-queue each affected item: `/resend_report <reportId> <reason>` or `/retry <outboxId>`.

## 7. Revoke or rotate

- Revoke access: https://myaccount.google.com/permissions (sending mailbox) > the app > Remove access. Sending stops
  with `reauthorization_required`.
- Rotate the client secret: Google Cloud console > Credentials > the Desktop client > add a new secret, put it with the
  `--print client_secret` command (download the new JSON first), re-authorize (section 2), then disable the old secret.
- Remove the secrets entirely: `npx wrangler secret delete GMAIL_REFRESH_TOKEN --config %CFG%` (and the other two).

## 8. Return to Resend

Set `EMAIL_MODE=resend` and make sure `RESEND_API_KEY` (secret) and a Resend-verified `EMAIL_FROM` are present; deploy.
Reports already `sent` through Gmail are never sent again by the switch; only `pending` items are delivered by the new
provider. Optionally delete the Gmail secrets and revoke access (section 7).

## 9. Moving from `per_payment` to `daily` (after commercial approval)

Set `INFLUENCER_REPORT_MODE=daily` (or remove it) and deploy. Per-payment jobs stop being created; daily reports start
with the next completed Addis day (missed days up to 7 back are generated). In production the real affiliate address goes
in `INFLUENCER_1_EMAIL` and `EMAIL_TEST_RECIPIENT` must be removed. Publish/verify the Google app first (section 1, step 4)
so the refresh token does not expire every 7 days.

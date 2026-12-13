# Real email acceptance (Resend)

Written for the owner. Covers the one-off acceptance email of MC-INTEGRATION-006A and how to repeat an acceptance
send later, with separate authorization each time. Scheduled delivery to the influencer is a different, production
step: `docs/runbooks/email-production-configuration.md`.

## What happened on 2026-12-14

One synthetic report email was sent to the owner's test address and accepted by Resend (message id
`01a27197-9c4b-7c78-bef0-77d2fc0a5e19`). Full record: `docs/evidence/mc-integration-006a/email-delivery/README.md`.

Still to do by the owner:

1. Resend dashboard → **Emails** → the `[TEST] M_S Trading — Daily Influencer Performance Report` message: note its
   status (Delivered, Bounced, …). The API key is sending-only, so the system cannot read this itself.
2. Gmail: find the message (check Spam too). Open it on a computer and on the phone.
3. Compare the figures with the table in the evidence README. Approve or reject the appearance.

## How the one-off send works

`scripts/email-live-test.mjs` reuses the existing report generator, template and Resend adapter.

- The recipient is fixed in the script (the address the owner authorized). Changing it means editing the script.
- The database must be a synthetic demo copy filled by `scripts/demo-data.mjs`; `.wrangler/state` is refused.
- Before sending it writes `apps/worker/.wrangler/email-live-test.json`. While that file exists, `--send` refuses.
- The key comes from `apps/worker/.dev.vars.email-test` (`RESEND_API_KEY=re_...`, optional `EMAIL_FROM=`), git-ignored.
- No setting of any Worker is changed. Scheduled reports keep using mock or no delivery.

## Repeating an acceptance send (needs new owner authorization)

PowerShell, from the repository root. Uses ports and folders no other environment uses.

```powershell
# 1. Fresh synthetic database and Worker (window 1)
cd apps\worker
npx wrangler d1 migrations apply DB --local --persist-to .wrangler/state-email-test
npx wrangler d1 execute DB --local --persist-to .wrangler/state-email-test --file seed/local.sql
npx wrangler dev --local --ip 127.0.0.1 --port 8796 --test-scheduled --persist-to .wrangler/state-email-test --env-file .dev.vars.example

# 2. Synthetic campaign, yesterday's report and the independent check (window 2, repository root)
node scripts/demo-data.mjs --persist .wrangler/state-email-test --base http://127.0.0.1:8796

# 3. Dry run: renders docs/evidence/mc-integration-006a/email-delivery/test-email.html and .txt, sends nothing
node scripts/email-live-test.mjs --persist .wrangler/state-email-test

# 4. Only with authorization: allow one more send, then send
Remove-Item apps\worker\.wrangler\email-live-test.json      # deliberately removes the one-send lock
node scripts/email-live-test.mjs --persist .wrangler/state-email-test --send

# 5. Provider status (works only with a key that has full access; a sending-only key answers 401)
node scripts/email-live-test.mjs --status
```

Stop the Worker in window 1 with Ctrl+C afterwards.

## Reading the result

| Output `state` | Meaning | What to do |
|---|---|---|
| `accepted` with an `id` | Resend took the message | Check the Resend dashboard and the inbox |
| `failed`, `http_403` | Sender not allowed for this recipient. `onboarding@resend.dev` only delivers to the Resend account's own address | Use the account's address, or verify a domain (production) |
| `failed`, `http_401` | Key wrong or revoked | Create a new sending-only key |
| `failed`, `http_422` | Message rejected (bad sender or address format) | Check `EMAIL_FROM` |
| `failed`/`ambiguous`, `network`, `http_429`, `http_5xx` | Unknown whether it was sent | **Do not retry automatically.** Check the Resend dashboard first |

## Production differences

Production sends to the influencer's real address from a verified domain sender, on the daily schedule, with retries
on the same idempotency key. That needs: a domain with SPF and DKIM records in Resend, `EMAIL_MODE=resend`,
`EMAIL_LIVE_ENABLED=true`, `EMAIL_FROM`, `INFLUENCER_1_EMAIL` and the key as a Worker secret. None of this is set up;
see `docs/runbooks/email-production-configuration.md`.

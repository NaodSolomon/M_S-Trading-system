# Final configuration (MC-FINAL-CONFIG-001)

No genuine merchant detail or recipient email is stored in this repository. The founder holds the values (given in the hand-off message) and sets them in the untracked `apps/worker/wrangler.staging.jsonc` / `wrangler.production.jsonc` or as Cloudflare secrets.

## Pricing (founder-confirmed, unchanged in code)

| Category | How attributed | Fee | Commission |
|---|---|---|---|
| Standard | Questionnaire: M_S Trading | 3,300 ETB | none |
| Kmoney (Influencer 1) | Valid affiliate link only | 3,000 ETB (300 ETB discount) | 500 ETB per verified paid enrollment; company keeps 2,500 ETB |
| Bertemios (Influencer 2) | Questionnaire only, no link | 3,150 ETB (150 ETB discount) | none, no report |

Stored on the campaign (`direct_price_minor` 330000, `referral_price_minor` 300000, `influencer2_price_minor` 315000, migration 0008) and frozen on each enrollment. The staging database already has these; do not reseed.

## Kmoney affiliate link

Link shape: `https://t.me/mstrading1bot?start=ref_<ACTIVE_KMONEY_CODE>`. The code must be the one in the database, so read it from the bot, never type it from memory:

1. As an administrator, send `/affiliate_links` to @mstrading1bot. It prints each active affiliate with its ready link.
2. If it shows `Kmoney`, share that link. If it shows only a synthetic code (for example `CREATOR`) or nothing, create the real one (owner-operated, staging database):
```powershell
cd C:\Users\naods\Documents\Projects\Masterclass-enrollment-tg-final\apps\worker
npx wrangler d1 execute <staging-db-name> --remote --config wrangler.staging.jsonc --command "SELECT id, campaign_id, code, display_name, active FROM affiliates;"
npx wrangler d1 execute <staging-db-name> --remote --config wrangler.staging.jsonc --command "INSERT INTO affiliates (id, campaign_id, code, display_name, report_chat_id, active) SELECT 'kmoney', id, '<CODE 2-32 chars A-Z a-z 0-9 _ ->', 'Kmoney', NULL, 1 FROM campaigns WHERE status = 'active';"
```
   To retire a synthetic code: `UPDATE affiliates SET active = 0 WHERE code = 'CREATOR';` (inactive codes grant no price and no commission). `/affiliate_links` then prints the final link.

## Customer support

Both official accounts are fixed in the bot: `@M_STrading_MASTERCLASS`, `@M_STrading2`, as two URL buttons (Contact Masterclass Support / Contact M_S Trading; Amharic equivalents). `SUPPORT_TICKETS_ENABLED` stays `false`: nothing is forwarded and the customer's current step is untouched. `SUPPORT_CONTACT` is set to both names in the templates and is only used when tickets are enabled. The two accounts are not administrators; admin access comes only from `ADMIN_TELEGRAM_IDS` / `DASHBOARD_ROLES`.

## Payment details (private)

Set as private Cloudflare variables (the founder's hand-off message has the values): `RECEIVING_ACCOUNTS`, `PAYMENT_INSTRUCTIONS`, `PAYMENT_INSTRUCTIONS_AM`. Identifiers follow the existing `provider:last-4` convention (`cbe` + last 4 digits of the CBE account, `telebirr` + last 4 digits of the phone). They are provisional until a genuine incoming SMS confirms the phone reports those suffixes (acceptance test AND-17).

While `PAYMENT_FLOW_ENABLED=false` the bot never shows these details, even if they are configured: Payment Information answers "Payment is not open yet. Please do not send any money."

## Kmoney report email

- One mechanism, already in the code: the secret `INFLUENCER_1_EMAIL` (not in any file, not in the database). `npx wrangler secret put INFLUENCER_1_EMAIL --config <config>` (or `versions secret put` to stage it).
- Report: one snapshot per Addis Ababa day at 00:05 EAT (cron `5 21 * * *` UTC), delivered by the `*/5` job. Content: Kmoney's validated affiliate-link performance only (counts, verified payments, 500 ETB commission); no company totals, no other source, no customer personal data. Deduplicated, retried with backoff, every outcome in `influencer_reports`. Reversed or refunded payments follow the commission ledger (migration 0007); pending, rejected and duplicate claims earn nothing.
- Resend: `EMAIL_MODE=resend`, `EMAIL_LIVE_ENABLED=true`, secret `RESEND_API_KEY`, `EMAIL_FROM` on a domain verified in Resend (SPF and DKIM). Until then reports are generated and kept, not sent.
- **Staging guard (new):** outside `ENVIRONMENT=production`, real delivery happens only when `INFLUENCER_1_EMAIL` equals `EMAIL_TEST_RECIPIENT` (the founder's own address). Staging's synthetic reports therefore cannot reach Kmoney. In production set the real address and leave `EMAIL_TEST_RECIPIENT` unset.
- Test without sending: leave `EMAIL_MODE=mock` (the default) and use `/report` as an administrator (preview of the current window and recipient state), or the dashboard's report preview. Nothing leaves the Worker.
- Authorized live acceptance: in staging set `INFLUENCER_1_EMAIL` and `EMAIL_TEST_RECIPIENT` to the founder's own mailbox, enable live Resend, confirm one report arrives, then switch both back. Only after production deployment set the genuine address.

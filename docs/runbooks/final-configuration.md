# Final configuration (MC-FINAL-CONFIG-001)

No genuine merchant detail or recipient email is stored in this repository. The founder holds the values (given in the hand-off message) and sets them in the untracked `apps/worker/wrangler.staging.jsonc` / `wrangler.production.jsonc` or as Cloudflare secrets.

## Pricing (founder-confirmed 2026-12-16, MC-HOTFIX-002; supersedes every earlier price)

Original reference price (never charged): **3,300 ETB**. Every ordinary customer gets a discount against it.

| Category | How attributed | Discount | Fee | Commission | Company share |
|---|---|---|---|---|---|
| Kmoney (Influencer 1) | Valid affiliate link only | 300 | **3,000 ETB** | 500 ETB per verified paid enrollment | 2,500 |
| Bertemios (Influencer 2) | Questionnaire only, no link | 300 | **3,000 ETB** | none, no report | 3,000 |
| M_S Trading (organic) | Questionnaire | 150 | **3,150 ETB** | none | 3,150 |

Campaign columns (integer minor units): `reference_price_minor` 330000 (new, migration 0010), `direct_price_minor` 315000 (M_S Trading), `referral_price_minor` 300000 (Kmoney), `influencer2_price_minor` 300000 (Bertemios). Discounts are always `reference - fee`. Before migration 0010 the reference falls back to `direct_price_minor`, so an unmigrated database behaves as before. The price is frozen on each enrollment when it is created; existing enrollments are never repriced. Grade 12 students get no automatic price change.

### Owner-operated D1 update (staging campaign; run only after migration 0010 and the new Worker are deployed)

```powershell
Set-Location "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker"   # the STAGING worktree, not the development one
if (-not (Test-Path ".\wrangler.staging.jsonc")) { throw "Staging configuration file not found" }
# 1. Read-only, before:
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT id, name, reference_price_minor, direct_price_minor, referral_price_minor, influencer2_price_minor FROM campaigns;"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT pricing_basis, count(*) n, min(price_minor) lo, max(price_minor) hi FROM enrollments GROUP BY pricing_basis;"
# 2. The update (one active campaign; replace <CAMPAIGN_ID> with the id printed in step 1):
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "UPDATE campaigns SET reference_price_minor = 330000, direct_price_minor = 315000, referral_price_minor = 300000, influencer2_price_minor = 300000 WHERE id = '<CAMPAIGN_ID>';"
# 3. Read-only, after: expect 330000 / 315000 / 300000 / 300000, and the enrollment query unchanged from step 1.
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT id, reference_price_minor, direct_price_minor, referral_price_minor, influencer2_price_minor FROM campaigns;"
npx wrangler d1 execute DB --remote --config wrangler.staging.jsonc --command "SELECT pricing_basis, count(*) n, min(price_minor) lo, max(price_minor) hi FROM enrollments GROUP BY pricing_basis;"
```

Rollback of the prices: the same UPDATE with the previous values printed in step 1 (before: reference NULL or 330000, direct 330000, referral 300000, influencer2 315000).

## Kmoney affiliate link

Link shape: `https://t.me/mstrading1bot?start=ref_<ACTIVE_KMONEY_CODE>`. The code must be the one in the database, so read it from the bot, never type it from memory:

The last verified staging code is `CREATOR`, so the link is `https://t.me/mstrading1bot?start=ref_CREATOR` if (and only if) `/affiliate_links` still lists it as active. Not verified from this repository against the live database.

1. As an administrator, send `/affiliate_links` to @mstrading1bot. It prints each active affiliate with its ready link.
2. If it shows `Kmoney`, share that link. If it shows only a synthetic code (for example `CREATOR`) or nothing, create the real one (owner-operated, staging database):
```powershell
Set-Location "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging\apps\worker"   # the STAGING worktree, not the development one
if (-not (Test-Path ".\wrangler.staging.jsonc")) { throw "Staging configuration file not found" }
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

## Deployment (owner-operated; nothing here has been run)

From `apps/worker`, with the untracked `wrangler.staging.jsonc` filled in (account and D1 ids, `RECEIVING_ACCOUNTS`, `PAYMENT_INSTRUCTIONS`, `PAYMENT_INSTRUCTIONS_AM` from the founder's private hand-off; keep `PAYMENT_FLOW_ENABLED=false` until payments are accepted for release):

```powershell
npx wrangler deploy --config wrangler.staging.jsonc --dry-run --outdir ../../dist/worker-staging   # build check
npx wrangler deploy --config wrangler.staging.jsonc                                                  # existing secrets are kept
```

**Migration 0010 is required** (additive: one nullable `campaigns.reference_price_minor` column, backfilled from `direct_price_minor`; the new Worker falls back safely if it is missing only until the first price read of a new customer, so apply it before or immediately after the deploy). Do not reseed.

Sequence: (1) `npx wrangler d1 migrations list DB --remote --config wrangler.staging.jsonc` (expect only 0010 pending); (2) `npx wrangler d1 migrations apply DB --remote --config wrangler.staging.jsonc`; (3) deploy the Worker as below; (4) the D1 price update above; (5) smoke: `/start` for each journey. Rollback: redeploy the previous Worker version (the extra column is harmless to it) and restore the previous prices with the rollback UPDATE. The webhook stays registered. Then: `/start` from a non-admin account (no banner, public), `/help` and the support buttons (two links), Payment Information (must say payment is not open), admin `/affiliate_links`.

Changing the private values later: `npx wrangler versions secret put <NAME> --config wrangler.staging.jsonc`, then `npx wrangler versions deploy --config wrangler.staging.jsonc`.

## Remaining commercial release blockers

1. A real Kmoney affiliate code is not yet in the staging database (only a synthetic code was verified); create it with the queries above and share the printed link.
2. Payment collection stays off (`PAYMENT_FLOW_ENABLED=false`) until genuine receipts and merchant SMS formats are accepted: `cbe:2065,telebirr:8269` are provisional (AND-17), OCR engine choice needs genuine receipts (D-71).
3. Live email needs a Resend account and a verified sender domain, then the acceptance run above.
4. Wording marked P-FC-01..03 awaits founder approval.
5. Git history still holds the merchant numbers in earlier commits (they are removed from every current tracked file). Publishing the repository would expose them; history is not rewritten here.

## Questionnaire, Grade 12 notice, emoji (WO-11..14)

- The source question has exactly two plain buttons, `Bertemios` and `M_S Trading`; neither the question nor the buttons show a price, discount or emoji. The discount (150 ETB, fee 3,150) appears only after Bertemios is chosen; M_S Trading shows 3,300 ETB with no discount line; a valid Kmoney link skips the question (3,000 ETB). Attribution is first-touch.
- The Grade 12 notice (English and the founder's Amharic wording, with a clickable `@M_STrading_MASTERCLASS`) is part of the first welcome after the language is chosen, including for affiliate links. It is not sent again to registered customers. There is no automated Grade 12 discount or document collection.
- Emoji: the founder's palette is used in message text (not on buttons, not in the About copy). Editable full exports for review: `docs/localization/telegram-message-catalog-en.md` and `-am.md` (regenerate with `npm run l10n:catalog`).

### Importing the client's custom emoji ids

Nothing is invented: until ids are added the bot sends standard Unicode emoji.
1. The client sends the bot's owner (or a private chat) a message containing the custom emoji, then exports that chat from Telegram Desktop as JSON (Settings > Advanced > Export), or saves a Bot API message/update JSON.
2. `node scripts/custom-emoji-ids.mjs <result.json>` (offline, no network) prints lines such as `'🎟': '5368324170671202286',`.
3. Paste only the verified lines into `CUSTOM_EMOJI` in `apps/worker/src/telegram/emoji.ts` (the key must be one of the palette emoji), run `npm run verify`, deploy.
4. Text: each mapped emoji is sent as `<tg-emoji emoji-id="…">🎟</tg-emoji>` with the Unicode emoji inside. Buttons: the keys in `BUTTON_EMOJI` get `icon_custom_emoji_id` (button text stays plain). If Telegram answers 400 to a custom emoji, the same message is sent once more as plain Unicode, so registration, payment replies and invitations are never blocked. Whether Telegram displays custom emoji for this bot depends on Telegram's own bot rules; the Unicode fallback is always valid.


## Demonstration reset and Grade 12 notice (MC-HOTFIX-002)

- `DEMO_RESET_ON_START` (default `"false"`, ignored in production). With `"true"`, every explicit `/start` from a customer **without an enrollment** clears their language, acquisition source, link attribution, open questionnaire, unfinished step and support compose state, writes one `demo_reset` audit row, then processes the new payload: the language picker appears again, an ordinary `/start` shows the Grade 12 notice and the two-button question, a Kmoney link skips the question and shows 3,300 / 300 / 3,000. `/help`, `/status`, `/language` never reset. Enrollments, claims, credits, allocations, commissions, invitations, entitlements and the audit log are never modified; a registered customer is never reset. Enable it only for demonstrations: set `"DEMO_RESET_ON_START": "true"` in the untracked `wrangler.staging.jsonc`, redeploy, and set it back to `"false"` afterwards.
- Registered synthetic test accounts keep their enrollment. To test them again, an owner-operated cleanup is needed (not run, not scripted here): delete the test account's rows in dependency order (commission_earnings, allocations, payment_claims, invites/entitlements, enrollments) and then its participant row, in a copy of the staging data first. Nothing in this batch does it.
- The Grade 12 notice (founder-approved EN/AM wording, bold heading, clickable `@M_STrading_MASTERCLASS`) is part of the welcome after the language is chosen, before the question, and for Kmoney links. The bot requests no documents and changes no fee; the support account handles eligibility. The About copy now carries the same approved paragraph in place of the old "extra discount by sending a document" paragraph (the only About change).

## Administrator command menu, video and display names (MC-HOTFIX-003)

Run every command from the staging Worker folder (block at the top of `cloudflare-staging-deployment.md`: `Set-Location`, the `Test-Path` check, `--config ".\wrangler.staging.jsonc"`, never `--env staging`).

### Administrator menu (automatic and manual)
- **Automatic:** the first message an authorized administrator (numeric id in `ADMIN_TELEGRAM_IDS`) sends after a deploy registers the full menu in that administrator's private chat (`setMyCommands`, `BotCommandScopeChat`) and removes any `en`/`am` language-specific list in the same chat scope. It is remembered per administrator and menu version (`settings` table), so it is not sent on every message; a Telegram failure never blocks the command and is retried after 10 minutes. A newly authorized administrator is registered at their first message. Ordinary customers keep the global `/start /status /help` menu; the Worker never touches the global scope.
- **Immediately, from your PC** (reads `apps/worker/.dev.vars` for the bot token; prints no token; dry run first):
```powershell
Set-Location "C:\Users\naods\Documents\Projects\Masterclass-enrollment-tg-final"
node scripts/telegram-commands.mjs --admins <ADMIN_ID>             # dry run
node scripts/telegram-commands.mjs --admins <ADMIN_ID> --apply     # set the administrator menu (+ remove en/am chat-scope lists)
node scripts/telegram-commands.mjs --admins <ADMIN_ID> --apply --with-video   # also adds /video to the customer menu, only once the video is approved for the public
```
- **Revoking an administrator:** remove the id from `ADMIN_TELEGRAM_IDS` (`npx wrangler versions secret put ADMIN_TELEGRAM_IDS --config ".\wrangler.staging.jsonc"`, then `npx wrangler versions deploy --config ".\wrangler.staging.jsonc"`): every administrator command is refused from the next message. Then remove their menu: `node scripts/telegram-commands.mjs --remove <ID>` (dry run), add `--apply` (`deleteMyCommands` for the chat scope and its `en`/`am` variants). A menu is only a list; the Worker authorizes every command.

### Video
1. In the bot chat, reply to the video you uploaded with `/videoid` (administrator only). The bot returns the file identifier; nothing is downloaded and no webhook change is needed.
2. Set it as a Worker variable `MASTERCLASS_VIDEO_FILE_ID` (not a secret; in `wrangler.staging.jsonc`, then deploy).
3. Visibility: with only the file id, the video is offered (Watch Video button, `/video`) to **paid customers with active access**, sent protected. Add `"MASTERCLASS_VIDEO_PUBLIC": "true"` only after you approve public distribution: then everyone sees it. Nothing is shown while the id is empty.

### Campaign and affiliate display names (no migration)
Names live in the database (`campaigns.name`, `affiliates.display_name`); IDs, codes, prices, enrollments, claims, commissions, audit and attribution are untouched. The affiliate code stays `CREATOR` (the link keeps working); rename it only by a separate, deliberate decision.
```powershell
# Read-only first: note the campaign id and affiliate id.
npx wrangler d1 execute DB --remote --config ".\wrangler.staging.jsonc" --command "SELECT id, name, status FROM campaigns;"
npx wrangler d1 execute DB --remote --config ".\wrangler.staging.jsonc" --command "SELECT id, campaign_id, code, display_name, active FROM affiliates;"
# Update (replace both ids with what was printed; each touches one row, and only if it still has the old label):
npx wrangler d1 execute DB --remote --config ".\wrangler.staging.jsonc" --command "UPDATE campaigns SET name = '2027 The Elite Circle Masterclass' WHERE id = '<CAMPAIGN_ID>' AND name LIKE '%(SYNTHETIC)%';"
npx wrangler d1 execute DB --remote --config ".\wrangler.staging.jsonc" --command "UPDATE affiliates SET display_name = 'Kmoney' WHERE id = '<AFFILIATE_ID>' AND code = 'CREATOR';"
# Read-only after: names changed; counts and code unchanged.
npx wrangler d1 execute DB --remote --config ".\wrangler.staging.jsonc" --command "SELECT c.id, c.name, a.id AS affiliate_id, a.code, a.display_name, (SELECT count(*) FROM enrollments) enrollments, (SELECT count(*) FROM commission_earnings) commissions FROM campaigns c LEFT JOIN affiliates a ON a.campaign_id = c.id;"
```
Rollback: the same UPDATEs with the old names (`'2027 The Elite Circle Masterclass (SYNTHETIC)'`, `'Creator (SYNTHETIC)'`). New local databases are seeded with the final names (`seed/local.sql`).

### Deployment order with the pricing batch (b6cd9af)
1. Migration `0010_reference_price.sql` (additive; see the pricing section) then the Worker deploy, then the price UPDATE, then the name UPDATEs above. This batch adds **no migration**. The only other 0010 in the repository is `0010_founder_demo.sql` on `work/mc-integration-007c` (the founder preview, deliberately excluded from this lineage): never merge that branch here.
2. Set `MASTERCLASS_VIDEO_FILE_ID` after `/videoid`; send any message as the administrator to register the menu.
3. Rollback: redeploy the previous Worker version; the menu list and settings rows are harmless to it.

## Why a deployed bot can still show the old prices (MC-FINAL-PRICING-003)

The bot reads three things, in this order of cause: (1) the **deployed Worker code**, (2) the **campaign row** in D1, (3) the price **frozen on each enrollment**. The final model (reference 3,300; Kmoney and Bertemios 3,000; M_S Trading 3,150; compact `3,300 ➔ fee` display) exists only in code from `b6cd9af` onward and needs migration `0010_reference_price.sql` plus the campaign UPDATE. Staging was last deployed from `190013c` (the earlier model: M_S Trading 3,300, Bertemios 3,150, three-line display) and its campaign row still holds those values, so it keeps showing the old model until **all three** deployment steps are done, in this order: migrations 0010 and 0011, Worker deploy, campaign UPDATE (commands above). **The D1 update alone does not fix it**: the old code reads the old meaning of `direct_price_minor` and has no reference price, so it would show wrong amounts. The code in this repository was checked in every conversation that quotes a fee (question answer, registration confirmation and `/status`, English and Amharic) and needs no further change; the registration confirmation now uses the same compact display.

**Existing unpaid demonstration enrollments keep their old quote.** The price is frozen when a customer registers (a database trigger forbids changing it), so an account that registered earlier still owes and sees what it was quoted (for example 3,300 or 3,150); `/status` shows that frozen price truthfully, and a claim for any other amount is refused. `DEMO_RESET_ON_START` never resets a registered customer. **Safe acceptance procedure:** test with fresh Telegram accounts that have never registered (or unregistered ones: reset applies to them), one per source: a Kmoney link account, one choosing Bertemios, one choosing M_S Trading. Expect 3,300 struck through then 3,000, 3,000 and 3,150, the same figure on the registration confirmation and in `/status`, and no price on the welcome or the question. Do not edit enrollment rows to "fix" an old demonstration account: leave it or use a new one.

## Registration flow and independent payment gate (MC-FINAL-PRICING-003, WO-07..WO-13)

1. `/start` (any entry, with or without a Kmoney link): language, then the neutral welcome with the Grade 12 notice, **no price, no discount, no question**. Buttons: Register Now, About the Masterclass, Contact Support. A valid Kmoney link is recorded internally at this point (first touch); an invalid link records nothing.
2. **Register Now:** a Kmoney-link customer sees the Kmoney discount message at once; everyone else first sees the neutral question (Bertemios or M_S Trading) and sees the discount message for their answer. Prices in the message are the campaign's (reference, discount, fee), the same fee the enrollment will freeze.
3. **Complete Registration** creates the enrollment (price frozen) and confirms it. Nothing is created before this press, so an unregistered demonstration account can still be restarted with `DEMO_RESET_ON_START`.
4. **Registration is open whenever the campaign is active and inside its dates; it does not depend on `PAYMENT_FLOW_ENABLED`.** Only the payment steps (Payment Information, Submit Receipt, claims) need `PAYMENT_FLOW_ENABLED=true`; while it is off they answer "Payment is not open yet. Please do not send any money." and `submitClaim` refuses. Registration alone creates no revenue, no commission, no entitlement and no invitation.
5. About, Help, Support, Video and `/language` never reveal an unclaimed discount and never change attribution; stale or repeated question buttons are refused.

## Introduction video in registration and About (MC-FINAL-VIDEO-004)

- **Register Now** (after `/start`) sends the configured video first, then continues: the Kmoney discount message for a link customer, or the neutral question (then the discount message after the answer) for everyone else; Complete Registration and Contact Support follow. `/start`, the answer and Complete Registration send no video. A double tap or retry within 20 seconds sends one video; a later press sends it again.
- **/about, /masterclass and About the Masterclass** send the video, then the complete approved description (split at paragraph boundaries when long), then Register Now (or My Enrollment), Main Menu and Contact Support. `/video` still sends it on request.
- Uses `MASTERCLASS_VIDEO_FILE_ID` and `MASTERCLASS_VIDEO_PUBLIC` only. **The introduction reaches unregistered customers only with `MASTERCLASS_VIDEO_PUBLIC=true`** (founder-approved public distribution); without it only paid customers with active access receive it, and everyone else gets the flow without a video. Telegram sends the stored file id: nothing is uploaded, downloaded or re-encoded, and no video bytes pass through Cloudflare or OVHcloud.
- If Telegram refuses the video, one short note ("The video is not available yet.") is sent and the flow continues. The video never registers anyone, never creates revenue, commission, entitlement or group access, and registration still works with `PAYMENT_FLOW_ENABLED=false`.

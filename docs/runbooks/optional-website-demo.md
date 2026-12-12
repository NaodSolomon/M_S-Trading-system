# Optional enrollment website: local synthetic demo (WO-058, WO-059, WO-060)

For the owner. The website is an **optional** product (a possible upsell); customers do not need it, because the Telegram bot does the whole enrollment. This demo lets you click through every website stage on your PC with invented data. Nothing is charged, sent to Telegram or emailed.

Commands are for Windows PowerShell, run from the repository root.

## Start

1. If your old demo Worker is still running on port 8789 (started before 2026-12-12), stop it with `Ctrl+C` in its terminal. It uses the old command and database, so it has no demo mode.
2. Start the demo Worker:
   ```powershell
   npm run dev:demo
   ```
   Wait for `Ready on http://127.0.0.1:8789`. It uses `apps/worker/.wrangler/state-demo2` (already built and loaded with the synthetic dashboard campaign on 2026-12-12), the fake example configuration, mock Telegram and mock email, and `WEBSITE_DEMO=true`.
3. Optional, before clicking through: check the dashboard dataset (267 values). Each website sign-in adds a synthetic customer, after which this check reports differences.
   ```powershell
   npm run demo:data
   ```
4. Open **http://127.0.0.1:8789/** in a browser on this PC. A yellow banner says "Local synthetic demonstration".

The demo only works on `127.0.0.1` or `localhost` with `WEBSITE_DEMO=true` and `ENVIRONMENT=local`. Any other address (a tunnel, another PC) gets the normal page without the demo button, and `/api/demo/login` answers 404. Your normal Worker on 8787 has no demo mode.

## Walk-through

| # | Stage | What to do | What you should see |
|---|---|---|---|
| 1 | Initial screen | Open http://127.0.0.1:8789/ | Title, fee tiles 3,300 / 3,000 ETB, "How enrollment works", privacy note; on the right (below the fees on a phone) the Enroll card with progress 1–4 and **Continue with a synthetic demo account** |
| 2 | Account confirmation | Press the button | An invented Telegram identity (id 8100000000+, "Demo customer (SYNTHETIC)") goes through the real sign-in check |
| 3 | Source question | — | "How did you hear about our Trading Masterclass?" with exactly two buttons: Influencer 2 (placeholder name) and M_S Trading |
| 4 | Regular enrollment | Press **M_S Trading** | "Your fee 3,300 ETB", "Regular fee." |
| 5 | Validation | Press **Submit for verification** with empty fields | "Please fill in: Paid with, Transaction reference, Amount paid (ETB)" and the fields are marked |
| 6 | Screenshot recognition | Choose `docs/evidence/mc-integration-005a/demo-receipts/synthetic-cbe-screenshot-3300.png` | "Suggested from your receipt…", provider CBE, reference, amount 3300 filled in; the QR text shown as plain text (never opened) |
| 7 | Wrong amount | Change the amount to 3000 and submit | "The amount must equal your enrollment fee exactly…" |
| 8 | Pending review | Set 3300 and submit | "Being verified" and a demo line: `npm run demo:approve -- <claimId>` |
| 9 | Rejection and recovery | In a second terminal: `npm run demo:approve -- <claimId> reject`, then reload the page | "Your earlier reference … was not accepted. Check it and submit again." and the form again |
| 10 | Manual entry | Type CBE, a new reference (for example `FT26DEMO0002`), 3300, 4821; submit | "Being verified" |
| 11 | Verified | `npm run demo:approve -- <new claimId>`, wait a second, reload | "Payment confirmed", the approved and rejected references, "Your personal join link was sent to you by the M_S Trading bot on Telegram." (mock: nothing is sent) |
| 12 | Different account | Press **Use a different Telegram account** | Back to the sign-in step; the enrollment itself is kept |
| 13 | Affiliate discount | Open http://127.0.0.1:8789/?ref=CREATOR and sign in | "Referral code: CREATOR", **no question**, fee 3,000 ETB |
| 14 | Telebirr screenshot | Choose `synthetic-telebirr-screenshot-3000.png` | Reference, amount 3000 and payer digits filled; provider left for you to choose (the logo header is not read) |
| 15 | Influencer 2 discount + PDF | Open http://127.0.0.1:8789/ in a private window, sign in, press **Influencer 2**, choose `synthetic-cbe-receipt-3000.pdf` | Fee 3,000 ETB "Includes the partner discount."; fields filled from the PDF text |
| 16 | Invalid link | Open http://127.0.0.1:8789/?ref=NOSUCHCODE and sign in | "This referral link is not valid. Open the page without it to enroll at the regular fee." |
| 17 | No sign-in configured | Open http://127.0.0.1:8787/ (your normal Worker, no demo mode) | "Website sign-in is not available here." with an explanation, **Register in the Telegram bot** (when `TELEGRAM_BOT_USERNAME` is set) and **Try again**. No dead end |

The demo receipts are SYNTHETIC images and a PDF that imitate bank layouts. They are kept on this PC only and are git-ignored (misuse risk, MC-PRIV-001). Every copy of a receipt file carries the same reference, so after recognition type a new reference for each demo customer to keep the demo clear (one recorded credit can pay only one enrollment).

Screenshots of every stage, desktop (1366 px) and phone (390 px): `docs/evidence/mc-integration-005a/website/` (`stages.txt` lists them). `*-00-before-initial.png` shows the page as it was at 39358a5: no button at all.

## What was wrong before (MC-UI-002)

The page's only continue step is Telegram's Login Widget. The page adds it only when `TELEGRAM_BOT_USERNAME` is set, and it is unset locally; the widget also cannot work on `http://127.0.0.1`, because Telegram requires the bot's registered https domain. So the first screen showed text and nothing to press. Now the first screen always gives a next step: the demo button (local demo only), the widget (https only), or an explanation with the bot link and Try again. No sign-in check was weakened.

## Stop

`Ctrl+C` in the `npm run dev:demo` terminal. Demo data stays in `apps/worker/.wrangler/state-demo2`; it never touches your normal database (`.wrangler/state`).

## Not covered

Real phones (Android Chrome, iPhone Safari), the real Telegram Login Widget on a published https domain, and genuine receipts. The website is not deployed.

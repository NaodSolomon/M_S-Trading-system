# Morning acceptance checklist after MC-INTEGRATION-006A

> **006B update (2026-12-14):** owner reported part A (8787 smoke 31/31, MC-REPORT-001 closed) and the Gmail receipt in part B as PASS. Classic accepted; Midnight not accepted (refinement deferred). The receipt processor now retries every 4 s and has `/ready` (see `receipt-processor-local-testing.md`).


Work top to bottom. Each line says what to run, what you should see, and what to record. **Engineering work is done; everything below is owner or client acceptance.** Nothing here is marked passed until you run it.

Open PowerShell in `C:\Users\naods\Documents\Projects\Masterclass-enrollment`.

## Part A: Local product acceptance (about 45 min)

| # | Do | Expect | Closes / records |
|---|---|---|---|
| A1 | **Restart your normal Worker.** In the window running `npm run dev` (8787) press Ctrl+C. Since about 01:32 it accepts connections but no longer answers (MC-ENV-003). Then: `npm run db:migrate:local` and `npm run dev`. (The demo Worker on 8789 had the same symptom but was answering again at 02:37 with the new code; restart it too with Ctrl+C and `npm run dev:demo` if it stops responding.) | `Ready on http://127.0.0.1:8787` | MC-ENV-003 |
| A2 | Second window: `npm run smoke:local` | every line `PASS` (the customer-website check now expects a redirect to `/dashboard`) | **MC-REPORT-001** closes only if this passes on 8787 |
| A3 | Third window: `npm run receipt:processor`, then `Invoke-WebRequest http://127.0.0.1:8790/health` | `receipt processor polling http://127.0.0.1:8787`; health `200` | — |
| A4 | Android emulator: open the M_S Trading receiver | Approved design unchanged (not modified in 006A) | — |
| A5 | Android outage recovery: stop `npm run dev`, send one synthetic SMS (`docs/runbooks/physical-device-testing.md` commands), start `npm run dev` again | The credit arrives within about 60 s of the Worker coming back | AND-08 rerun |
| A6 | **Classic dashboard:** `npm run dashboard:login -- --user 9000001`, open the link, press **Sign in** with a real mouse click | Dashboard opens. All six pages work | real-browser click (automation used a form submit) |
| A7 | **Midnight:** press **Midnight** at the top right; reload the page | Dark theme stays after reload. Same numbers as Classic. "M_S" text mark instead of the logo (dark logo not supplied) | WO-104 visual approval |
| A8 | **Demo dashboard:** start `npm run dev:demo` (8789), then `npm run dashboard:login:demo`, open the link, Sign in | Dashboard with the synthetic campaign. Previously `{"error":"internal_error"}`, now fixed (migrations 0004/0005 applied) | WO-099 |
| A9 | Sign-in pages: open the same link again; open `http://127.0.0.1:8789/dashboard/login?code=00000000000000000000000000000000` | "This sign-in link was already used"; "This sign-in link is not valid". Branded card, no JSON | WO-102 |
| A10 | `http://127.0.0.1:8787/` | Redirects to the dashboard sign-in; the old enrollment website is gone | WO-098 |
| A11 | Mobile layout: in Edge press F12 → device toolbar → 360 px and 390 px, both themes | No sideways scrolling; tabs scroll horizontally | browser emulation only; a real phone needs a staging URL (not authorized yet) |
| A12 | Localization: open `docs/handoff/MS_Trading_Localization_Approval.docx`, fill the approval/correction columns for P01–P29 | — | localization approval |

## Part B: Actual email acceptance (about 10 min, your inbox only)

One real email was sent at 22:48:11 UTC on 13 Dec, 01:48 EAT 14 Dec (`docs/evidence/mc-integration-006a/email-delivery/README.md`).

| # | Do | Expect |
|---|---|---|
| B1 | Resend dashboard → Emails | One email, recipient naod.s…@gmail.com, status **Delivered** (or Bounced/Complained: record which). The sending-only key cannot read this status, so check it here |
| B2 | Gmail inbox | Subject "[TEST] M_S Trading — Daily Influencer Performance Report" |
| B3 | If not in the inbox: Spam / Promotions | Record where it landed. `onboarding@resend.dev` is a shared test sender, so spam is possible |
| B4 | Desktop appearance | Approved design, yellow "SYNTHETIC TEST DATA" banner. Known cosmetic slip: the course name shows "(SYNTHETIC)" twice (fixed in the script; not re-sent) |
| B5 | Phone appearance (Gmail app) | Same content, readable without zooming |
| B6 | Figures | Compare with `docs/evidence/mc-integration-006a/email-delivery/report-snapshot.json`. Day 2026-12-13: new users 3, registrations started 3, completed 2, verified payments 1, revenue 3,000.00 ETB. Campaign to date: users 41, verified 17, revenue 51,000.00 ETB |

Record B1–B6 in `docs/evidence/mc-integration-006a/email-delivery/README.md` stages 8–9. Do **not** send another one: the script refuses a second send.

## Part C: Controlled Telegram acceptance (needs your participation; separate authorization)

Accounts: A = 477462298 (admin), S = 1418141322 (customer only). Configured in `apps/worker/.dev.vars.live`; `node scripts/telegram-check.mjs --config` is all OK. Full steps and the two-account matrix are in `docs/runbooks/telegram-local-testing.md` (sections 0 and 3).

Start: `npm run db:migrate:live`, then `npm run dev:live`, `npm run receipt:processor -- --worker http://127.0.0.1:8788`, `npm run telegram:bridge` (three windows). Stop the bridge with `npm run telegram:bridge:stop`.

1. **S:** English onboarding (L1–L2). Then switch to Amharic with `/language` (L5).
2. **A:** Amharic onboarding on the admin account (L3, using A as a fresh account if it never chose a language).
3. **Affiliate link:** a fresh account opens `https://t.me/mstrading01bot?start=ref_CREATOR` (L6–L7). This needs a fresh account: see the matrix constraints.
4. Direct-entry attribution: two buttons only, then the fee (L2, L9).
5. Unauthorized admin actions: **S** sends `/health`, `/paircode`, `/dashboard` → "Sorry, I did not understand that" (L30, L33).
6. Duplicate claim protection: A and S submit the same synthetic reference. Both go to review, and only one can be approved.
7. Invitation identity: S opens A's invite link → declined (L26).

## Part D: Deferred receipt acceptance

Deferred by owner. Follow `docs/runbooks/receipt-acceptance-testing.md` (R1–R10) when the revised spec PDF is supplied.

## Part E: Client requirements still needed

Official course name · course description · support contact · payment wording · Influencer 1 name · Influencer 1 email · Influencer 2 name · licensed logo (plus a light/dark version for Midnight) · dashboard administrator identity · privacy and receipt-retention approval (7 days provisional) · financial exception policy (under/overpayment, refunds) · payment architecture decision under Telegram rules · payer-verification approach (options R1–R5 in `docs/evidence/mc-integration-006a/financial-integrity/README.md`) · infrastructure payment (about $10.85/month; see `docs/research/production-hosting-cost-analysis.md` §7) · client acceptance · release authorization.

## Part F: Physical phone acceptance (separate session)

Owner phone first, then the client's Samsung M13 (`docs/runbooks/physical-device-testing.md`, `docs/runbooks/samsung-m13-client-acceptance.md`):

SMS permission → device pairing → background synchronization → network interruption → reboot recovery → several incoming payments in a row → compare each credit with the merchant's own SMS/statement (merchant evidence).

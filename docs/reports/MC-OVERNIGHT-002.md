# MC-OVERNIGHT-002 report

Date: 2026-12-13 (unattended run). Branch `work/mc-overnight-002`, started from `6dad27c` (`work/mc-integration-005b`). Not pushed, not merged, not deployed.

**Classification: LOCAL SYNTHETIC MVP.** All results are from automated tests, mock Telegram and mock email, local Workers, and the Android emulator. There has been no live Telegram test, no physical phone, no real email and no genuine receipt or payment.

## A. Summary

- The receiver app and the client dashboard were redesigned. Both are built, tested on the emulator or in a browser, and screenshotted. Both need the owner's approval of the new look.
- The receiver redesign exposed a real bug (MC-AND-004): during a server outage the phone could show a recent "successful sync". Fixed and verified on the emulator.
- MC-TEST-001 symptom (1) has an established root cause, a test race plus a small bridge defect. Fixed, then five full runs in a row passed.
- Security review: 10 findings. Three medium and five low are fixed, each with a regression test. One design issue is open but mitigated (SEC-07), one is documented (SEC-08), one is mitigated (SEC-10). None was critical or high.
- Receipt processor: measured under load, and the memory limits were tightened to fit a small server. Recovery is tested, and a race in the reader was found and fixed.
- Production preparation: a Resend email adapter (switched off), a processor container and production templates with every gate closed, hosting research, and backup, deployment and email runbooks.
- Four Word handoff documents were written: founder acceptance manual, localization approval, client operations manual and technical administrator manual.
- MC-REPORT-001 stays **open**. The fix passes on an isolated Worker, but your own 8787 Worker has not been re-tested.

## B. Work orders

| WO | Title | Status | Notes |
|---|---|---|---|
| 081 | Android receiver design | PARTIALLY COMPLETE | Built, installed in place, screenshotted. Recovery to "Operational" not re-run (needs 8787). Owner approval of the new look pending. Physical phone not tested. |
| 082 | Dashboard design | COMPLETE | Owner approval of the look pending. |
| 083 | Mobile dashboard and accessibility | COMPLETE (browser emulation) | 8 widths, keyboard focus and table views checked in Edge. Real phones not tested. |
| 084 | Telegram conversation refinement | COMPLETE | Support contact and course text remain placeholders (not invented). |
| 085 | MC-TEST-001 | PARTIALLY COMPLETE | Symptom (1) fixed with root cause; symptom (2) did not recur and its cause is unknown. |
| 086 | OCR accuracy | COMPLETE (synthetic) | Look-alike characters are flagged, never changed. Genuine accuracy unknown (MC-REC-003). |
| 087 | Processor load and resources | COMPLETE (synthetic, laptop) | |
| 088 | Processor reliability | COMPLETE | |
| 089 | Scheduled reporting verification | PARTIALLY COMPLETE | Passes on an isolated Worker. MC-REPORT-001 open until your 8787 passes. |
| 090 | Production email transport | COMPLETE (mock HTTP) | No account was created and no email was sent. |
| 091 | Hosting and cost research | COMPLETE | Prices checked 2026-12-13; sources are in the document. |
| 092 | Deployment preparation | PARTIALLY COMPLETE | The container image was not built: the Docker engine was not running (MC-DEPLOY-001). |
| 093 | Security and privacy audit | COMPLETE | SEC-07 open (mitigated). |
| 094 | Localization approval document | COMPLETE | |
| 095 | Release-candidate verification | PARTIALLY COMPLETE | Automated and local checks pass. Emulator recovery, your 8787 smoke test, the container build, live, physical and genuine checks were not run. |
| 096 | Founder acceptance manual | COMPLETE | |
| 097 | Client handoff | COMPLETE | Split into a client operations manual and a technical administrator manual. |

## C. Android changes (`cb9e6c6`)

**Screen layout**
- Navy header with an amber "SYNTHETIC TEST BUILD" chip.
- One overall status card showing a dot, a title, an explanation and a single main button. The possible states are Operational, Disconnected, Sync pending, Permission required, Unpaired, Action required, and Unknown/stale (no server reply for 30 minutes).
- A details list: SMS permission, pairing, last recognised payment message, last successful sync, waiting to upload, server communication, and dropped events when there are any.
- A collapsible "Settings and pairing" section. Re-pairing asks for confirmation first.
- Footer with the version and environment.
- No balance and no account number are shown.

**Behaviour**
- The status comes from a pure rule, `ReceiverStatus.kt`, which has a unit test.
- Scrolled content no longer goes under the status bar, and a focused field scrolls above the keyboard.

**Unchanged:** package ID, Keystore keys, encrypted queue, SMS receiver, WorkManager, the HTTPS rule and the provider gates.

**MC-AND-004 fix (`Sync.kt`):** sync state now changes only after a real server reply. Retries repeat the heartbeat, so "Sync now" always contacts the server.

## D. Dashboard changes (`f2821ef`)

**Layout**
- Navy sidebar on desktop; a sticky top bar with scrolling tabs on phones.
- Revenue is the large hero figure, with the other figures grouped under it.

**Pages**
- Marketing: three source cards labelled "Affiliate link" or "Self-reported". Pending and legacy users are shown separately.
- Funnel: each stage shows "% of previous".
- All pages: every chart has a table view.

**Operations**
- One status panel covering the receiver, the receipt reader (new: last poll time and jobs waiting), manual review, community access and the influencer email.

**Usability**
- Error banner with "Try again", and a loading skeleton.
- No invented trends or comparison percentages.

**Bugs fixed**
- The custom date fields showed even when another range was selected.
- 360 and 375 px pages scrolled sideways.

## E. Visual evidence

- Android: `docs/evidence/mc-overnight-002/android/` (before-main.png and the after-*.png files).
- Dashboard: `docs/evidence/mc-overnight-002/dashboard/before/` and `after/`.

## F. Telegram wording (`7aa0cdc`)

- Changing language shows a short prompt, not the full welcome.
- Receipt status values are translated in Amharic.
- The amount example uses the customer's own fee.
- Admins can look a customer up by the ID suffix the customer sees.
- Nothing invented: the support contact and course text are still placeholders.
- The catalogues are now generated from code and checked in `npm run verify`: 72 messages and 25 buttons, 35 of them proposed and awaiting approval.

## G. Receipt recognition

- Results are on generated layouts only.
- Amounts were always read correctly, and the principal payment was distinguished from fees, VAT and the total.
- The only wrong reads were the known O/0 confusion in references. Every one of them was flagged for the customer to check. Matching is exact, so a misread reference cannot match someone else's payment.
- Genuine-receipt accuracy is **unknown**.

## H. Processor load (`docs/evidence/mc-overnight-002/processor-load.md`)

Laptop measurements with synthetic receipts, read one at a time as the server does:

| Stage | Median | P95 | Max | Correct | Reader peak |
|---|---|---|---|---|---|
| 10 consecutive | 835 ms | n/a | 933 ms | 8/10 (2 flagged O/0) | 258 MB |
| 25 at once | 9.6 s | 17.6 s | 18.5 s | 20/25 (flagged) | 261 MB |
| 50 queued | 18.5 s | 37.6 s | 39.1 s | 42/50 (flagged) | 270 MB |
| Large files | 1.8 s | n/a | 9.9 s | 3/6 | 535 MB |
| Malformed + PDF bombs, then a valid file | 8 ms | 22.2 s | 26.0 s | 24/24 | 349 MB |

- Startup takes 1.8 s; a restart takes 2.0–4.1 s. Every job got a result.
- Before this batch, a 39.6 MP image peaked at 645 MB. Changes made:
  - Pixel limit lowered to 25 MP.
  - Reader child replaced above 450 MB.
- Sizing: 2 GB is recommended; 1 GB is workable with these limits. This is not a production capacity guarantee.

## I. MC-TEST-001

**Root cause (established):**
- The bridge test waited for "offset 14 polled twice". That was already true before the restart.
- So `--stop` could run before the restarted bridge had created its lock. It reported "No bridge is running", and the bridge then ran until the 30 s timeout.
- The bridge also deleted a stale stop file after writing its lock, which could wipe a `--stop` sent in that gap.

**Fix (`ee050fd`):** both the test and the bridge were fixed. No timeout was raised.

**Result:** five consecutive full runs, 208/208 each.

**Still unexplained:** symptom (2), "Vitest failed to find the runner" (seen once in 005A). It did not recur, and its cause is not established.

## J. MC-REPORT-001

Still **OPEN**. Verified on an isolated Worker (port 8796, fresh database, populated synthetic campaign):
- Smoke test 31/31.
- 282/282 checks (267 analytics plus 15 report checks).
- One new daily report was generated and inspected. It contains affiliate-link figures only, with no Influencer 2 and no client-wide totals.
- Repeated scheduler runs created nothing new.

To close it, run on your own 8787: `npm run db:migrate:local` (migration 0005), then `npm run dev`, then `npm run smoke:local`.

## K. Security findings

All findings are in `docs/evidence/mc-overnight-002/security-findings.md` (`05b4626`).

**Fixed, each with a regression test**
- SEC-01 (medium): the account-number regex could stall the Worker on long text.
- SEC-02 (medium): a small PDF could expand to more than 500 MB in the processor.
- SEC-03 (medium): failed dashboard sign-ins were counted site-wide, so anyone could lock everyone out.
- SEC-04 (low): pairing failures were unlimited, and a failed attempt left a false audit row.
- SEC-05 (low): synthetic events were allowed when `ENVIRONMENT` was unset.
- SEC-06a/b/c (low): stale lease holders could still post results, a job stayed leased after its processor died, and the daily limit counted rows that can be deleted.

**Not fixed**
- SEC-07: open but mitigated. Automatic matching stays off until payer verification exists.
- SEC-08: documented. The recommendation is to send reversals to manual review.
- SEC-10: mitigated.

The 7-day receipt-result cleanup does not touch claims, audit records or financial history.

## L. Email transport (`ae34991`)

- A Resend adapter, switched off unless `EMAIL_MODE=resend` and a valid sender and API key are set.
- Retries reuse the same idempotency key. An unknown outcome is not resent automatically.
- The dashboard shows SIMULATED / set up but OFF / LIVE.
- The approved email design is unchanged, and Influencer 2 is still excluded.
- No account was created and no email was sent.

## M. Hosting cost

Full comparison: `docs/research/production-hosting-cost-analysis.md`.

| Scenario | Monthly |
|---|---|
| Lowest (Workers Free, Oracle Always Free, Resend Free) | $0 + domain. Pilot only: idle reclaim, ARM untested, Ethiopia sign-up unknown. |
| Recommended (Workers Paid, Hetzner CPX12 2 GB, Resend Free) | $5 + €9.99 excl. VAT, or $17 with DigitalOcean 2 GiB |
| Higher reliability (two processors on two providers, paid monitoring) | $27 + €5.49 excl. VAT |

## N. Production configuration

**Prepared (`a831b71`)**
- Processor Dockerfile and compose file: pinned, non-root, read-only, health check, memory limit, restart policy.
- `wrangler.production.jsonc` template with every gate closed.
- Runbooks: deployment, backup and recovery, email configuration.

**Not done**
- The image was not built.
- Nothing was deployed and no webhook was set.

## O. Tests (all runs this batch)

| Run | Result |
|---|---|
| Full suite, MC-TEST-001 runs 1–5 | 208/208 each |
| Full suite after the dashboard change | 229/229 |
| Final `npm run verify` (secrets 394 files, catalogue check, lint, typecheck, 229 tests in 20 files, Worker build) | PASS, first try (`verify-final.txt`) |
| Smoke, isolated 8796, final | 31/31 |
| Analytics and report checks | 282/282 |
| Kotlin parser tests | 15/15 |
| APK builds (synthetic, production debug) | Both built |
| Emulator checks | See ACCEPTANCE.md, section MC-OVERNIGHT-002 |
| Smoke on your 8787 | NOT RUN |
| Container build | NOT RUN |
| Live Telegram (0/36), physical phones, genuine payments, real email | NOT RUN (not authorized) |

No failures in this batch's final runs. The earlier MC-TEST-001 failures are recorded in 005B.

## P. Startup commands (PowerShell, from the repository root)

```powershell
npm run db:migrate:local      # migration 0005; before restarting 8787
npm run dev                   # Worker on 8787 (with --test-scheduled)
npm run smoke:local           # closes MC-REPORT-001 if all pass
npm run receipt:processor     # second window; Ctrl+C stops it
npm run receipt:demo          # or: npm run receipt:demo -- --pdf --lang am
npm run dashboard:login       # prints a one-time dashboard sign-in link
npm run verify                # full automated check
node services/receipt-processor/load.mjs   # load test (heavy; close other work)
```

Android build, in `apps/android-receiver`: `./gradlew.bat :parser:test :app:assembleSyntheticDebug :app:assembleProductionDebug`, then `adb install -r <apk>`.

## Q–S. Handoff documents (`docs/handoff/`)

- `MS_Trading_Founder_Acceptance_Manual.docx`: 93 tests in sections A–W, 76 pages.
- `MS_Trading_Localization_Approval.docx`: 35 proposed texts, command menu, full EN/AM flows.
- `MS_Trading_Client_Operations_Manual.docx`: for the client.
- `MS_Trading_Technical_Administrator_Manual.docx`: for whoever runs the system.

## T. Owner decisions

Consolidated in `docs/decisions/REGISTER.md`, section "Consolidated outstanding decisions": D-01 to D-29, the 26 required plus approval of the receiver design, the dashboard design and the proposed texts.

## U. Release blockers

- Payment architecture under Telegram's rules.
- Live Telegram acceptance, plus a second test account.
- Owner phone and client Samsung M13 acceptance.
- Genuine matched CBE and telebirr evidence.
- telebirr incoming sender confirmation.
- Payer verification.
- CBE reference fallback approval.
- Genuine receipt accuracy.
- Privacy and retention approval.
- Licensed logo.
- Influencer names and email.
- Email provider, sender and a delivery test.
- Processor hosting.
- Dashboard viewer ID.
- Approval of the proposed texts.
- Client acceptance and release authorization.

## V–X. Git and rollback

- Start: `6dad27c`. Commits: `ee050fd`, `7aa0cdc`, `05b4626`, `2390bfa`, `ae34991`, `a831b71`, `f2821ef`, `cb9e6c6`, `17902a7`, `6e6069c`, plus the final documentation commit.
- Left uncommitted on purpose: `.impeccable/`, `docs/evidence/mc-integration-005a.zip`, `docs/evidence/mc-integration-005b.zip`.
- Code rollback: `git checkout work/mc-integration-005b`.
- Database rollback: migration 0005 is additive, so the old code ignores the new table and columns. To roll back the receiver app, install the previous APK with `adb install -r`. Pairing is kept.

## Y. Recommended testing order

1. Run migration 0005, restart 8787 and run the smoke test.
2. Look at the receiver on the emulator (founder manual C-03 and C-06) and the dashboard on desktop and phone (D, E).
3. Review the localization document.
4. Run the mock Telegram journeys (F–O).
5. With separate authorization, run live Telegram (L1–L36), then your own phone (U), the Samsung M13 on Monday (V), genuine payments, and email (T).
6. Do the production readiness review (W).

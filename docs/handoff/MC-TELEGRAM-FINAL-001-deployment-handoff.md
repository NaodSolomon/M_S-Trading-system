# MC-TELEGRAM-FINAL-001 — Deployment and rollback handoff (for the deployment chat)

Written for the separate deployment chat. Nothing in this batch was pushed, merged, deployed or applied remotely. No webhook, secret, D1 database or Telegram menu was touched.

## 1. What to integrate

| Item | Value |
|---|---|
| Development branch | `feature/mc-telegram-final-001` (worktree `C:\Users\naods\Documents\Projects\Masterclass-enrollment-tg-final`) |
| Starting commit | `9471aa1` (= `deployment/cloudflare-staging`, Phase A test-user gate) |
| Implementation commit | `7d5c09d` |
| Final commit | the documentation commit on top of `7d5c09d` (see `git log -2` on the branch, and the report §2) |
| Integration | `deployment/cloudflare-staging` is an ancestor of this branch, so a **fast-forward** works. A dry `git merge-tree` against `work/mc-integration-007f` also merges cleanly (no conflicts). |
| Database migration | **None.** No schema or data change; `bot_flows`, `participants` and every other table are used as before. |
| New dependencies | **None** (no `package.json` dependency change; one npm script added). |
| New configuration | `PRESENTATION_MODE`: optional plain variable (`qa` default, or `demo`). Leave it unset to keep today's staging behaviour. No new secret. |
| Worker bundle | 1159.81 KiB / gzip 245.40 KiB (`npm run build` dry run), previously 1151.59 / 243.50 |

## 2. Changed files

**Runtime (Worker)**
- `apps/worker/src/telegram/customer.ts`: About handler (saved language, `/about`, language-first), flow-aware `/status`, Continue/Cancel in `/help`, Continue resumes the step, `sendReply` splits long messages, `PRESENTATION_MODE=demo` disclosure.
- `apps/worker/src/telegram/split.ts` (new): Telegram-aware message splitter.
- `apps/worker/src/telegram/messages.ts`: P-TG-01..04 (proposed wording).
- `apps/worker/src/telegram/about.ts`: generated; now `{ en: null, am: <unchanged Amharic text> }`.
- `apps/worker/src/core.ts`: `PRESENTATION_MODE` in `Env`/`config()`; `/health` missing-configuration notes.
- `apps/worker/src/admin/index.ts`: `/health` shows the presentation mode.

**Content, scripts and config**
- `docs/content/masterclass/about.am.txt`: moved from `docs/content/masterclass-about.txt`, same git blob.
- `scripts/about-content.mjs`: reads `about.{en,am}.txt`.
- `scripts/telegram-commands.{mjs,json}` (new): command-menu utility (dry run by default).
- `package.json`: `telegram:commands` script.
- `apps/worker/wrangler.staging.example.jsonc`: documents `"PRESENTATION_MODE": "qa"`.

**Tests**
- New: `tests/e2e/telegram-final.test.ts`, `tests/unit/telegram-split.test.ts`, `tests/unit/telegram-commands.test.ts`.
- Updated: `tests/unit/about-content.test.ts`, and one expectation in `tests/e2e/attribution.test.ts` (a user without a language now picks one before the About text).

**Documents**
- `docs/architecture/telegram-conversation-final.md`
- `docs/runbooks/telegram-final-configuration.md`
- `docs/localization/telegram-final-001-change-register.md` and the regenerated catalogues
- `docs/decisions/TELEGRAM-FINAL-001-founder-decisions.md`
- `docs/content/masterclass/README.md`
- `docs/handoff/MS_Trading_Telegram_Final_001_Acceptance_Checklist.docx`
- `docs/handoff/MS_Trading_Telegram_Final_001_Content_Export.txt`
- `docs/reports/MC-TELEGRAM-FINAL-001.md`
- this file

## 3. Work-order status (summary; details in the report)

COMPLETE: TG-WO-004, 005, 006, 007, 008, 009, 010, 011, 012 (the tool; live apply not authorized), 013, 014, 015, 016, 017, 018.

PARTIAL / BLOCKED:
- TG-WO-001..003: Amharic COMPLETE; **English content BLOCKED** (no founder English text supplied).

## 4. Tests

`npm run verify` in the worktree exits 0:
- secrets check, localization check, lint and typecheck all pass;
- **433 passed, 2 skipped** (the two known opt-in tests), 0 failed (baseline 395 / 2);
- Worker build dry run OK.

No live Telegram test was run.

## 5. Staging integration sequence (only when authorized)

1. In the **staging worktree**, after checking `git status` is clean:
   `git merge --ff-only feature/mc-telegram-final-001`
2. `npm ci; npm run verify`: expect exit 0, 433 passed / 2 skipped.
3. Dry-run build: `npx wrangler deploy --config ./wrangler.staging.jsonc --dry-run --outdir ../../dist/worker-staging` (from `apps/worker`).
4. Leave `PRESENTATION_MODE` unset (or `qa`) for the first deployment. The client demonstration switch is a separate, reversible variable change (runbook §2, founder decision CD-13).
5. Deploy with the existing staging procedure. **No migration step.** Do not change secrets, the tester list or release gates.

## 6. Verification after deployment

As listed testers, follow checklist Part 1 (S-01..S-13):
- `/start` shows the TEST BOT notice once;
- `/about` shows the full Amharic copy with **Register Now · Main Menu**;
- `/help` buttons for a new customer;
- `/status` → EN-13;
- Register → EN-09 (payment flow off);
- admin `/health` shows `Presentation: qa`; admin `/dashboard` gives a link;
- a customer's `/health` gets the not-understood reply;
- a stranger gets no reply (`wrangler tail`: "not a test user").

Command menus stay unchanged until separately authorized. Dry run: `npm run telegram:commands -- --admins <adminId>`.

## 7. Rollback

- **Code:** redeploy the previous staging version (`npx wrangler rollback --config ./wrangler.staging.jsonc`, or deploy `9471aa1`). With no migration and no data-format change, the rollback is clean: `bot_flows` rows and participants written by this version are valid for `9471aa1`.
- **Presentation only:** remove `PRESENTATION_MODE`, or set it to `qa`.
- **Command menus**, if ever applied: `deleteMyCommands` for the same scopes, or restore them in BotFather.
- **Branch:** `deployment/cloudflare-staging` can be reset to `9471aa1` only with explicit authorization. This handoff does not ask for that.

## 8. Known limitations and approval dependencies

- English About copy missing (CD-01): English customers see the Amharic copy.
- Wording to approve: P-TG-01..04 and the Amharic command descriptions (CD-10, CD-11).
- Commercial About wording (CD-04..CD-08) and final prices (CD-09) are open. Prices are unchanged.
- No production support contact (CD-12).
- The private-group invitation scenarios (checklist Part 3) need a test group and separate authorization.
- Not production-ready: genuine payment evidence, physical-device acceptance, payment-policy and privacy release gates remain (007-series reports).

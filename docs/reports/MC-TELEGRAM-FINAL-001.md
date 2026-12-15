# MC-TELEGRAM-FINAL-001 — Telegram Conversation Consolidation, Localization and Demonstration Readiness

Final technical report. Adulis Studio, 15 December 2026.

## 1. Executive summary

The Telegram conversation is now organized around three public commands (`/start`, `/status`, `/help`) and two admin commands (`/dashboard`, `/health`). Every existing command still works.

What changed:
- **About** comes from separate per-language master files and follows the customer's saved language. `/about` is added; `/masterclass` and the About button use the same handler. Long messages are split, not cut off: the old `slice(0, 4000)` truncation is gone.
- **`/status`** now reports an unfinished payment step without changing it.
- **`/help`** offers Continue and Cancel while a step is open, and Continue reopens the step.
- **Presentation mode.** `PRESENTATION_MODE=demo` gives the restricted client demonstration a professional disclosure at `/start` without touching any gate.
- **Command menus.** An offline utility prepares the menus.

No migration and no new dependency. Financial, receipt, invitation and Phase A gate behaviour is unchanged.

**One input is missing:** the founder-approved English About text does not exist anywhere available to development. English content integration is therefore **BLOCKED**. English customers keep seeing the Amharic master copy, as on staging today. Nothing was translated or invented.

**Suitability:**
- **Local review:** yes.
- **Restricted staging:** yes, after deployment-chat review, with no migration.
- **Client demonstration:** yes on restricted staging, with the open wording approvals (CD-10, CD-13) and the English copy gap understood.
- **Commercial production:** **no.** The English copy, founder approvals, final prices, the support contact and the 007-series financial, privacy and device release gates are all open. Passing local tests is not production readiness.

## 2. Repository preflight

- **Worktrees found:** main checkout on `work/mc-integration-007a` (untracked owner files, untouched); 007b–007f; `cloud-staging` on `deployment/cloudflare-staging` at `9471aa1`.
- **Baseline chosen: `9471aa1`.**
  - The supplied `telegram-conversation-audit.txt` is byte-identical to `customer.ts` at `9471aa1`.
  - 007D-B, 007E and 007F changed only the receipt processor. Their compiled Worker is byte-identical to `9471aa1` (007F evidence).
  - Those batches are not founder-accepted, so integrating them is out of scope.
  - The founder-preview code (`7d711ec`) is excluded.
- **Uncommitted work:** the new 007D/E/F worktrees were clean. The main checkout's untracked files were not touched. The staging worktree was not modified.
- **New worktree and branch:** `C:\Users\naods\Documents\Projects\Masterclass-enrollment-tg-final`, branch `feature/mc-telegram-final-001`.
- **Baseline test results:** `npm run verify` exit 0, 395 passed / 2 skipped. This matches the known staging baseline.

**Commits**

| Commit | Content |
|---|---|
| `7d5c09d` | Implementation and tests |
| (next) | Documents, checklist, export, runbook, registers, this report |

**Inputs used**
- `docs/localization/MS_Trading_Telegram_Conversation_Flow_EN_Revised.docx` and `m_s_trading_telegram_conversation_flow_amharic_revised_005b.md`: historical 005B; superseded where later batches changed behaviour.
- `Desktop\telegram-conversation-audit.txt`
- Founder 007B final conversation documents (EN-01..EN-55, already in `messages.ts`)
- `Downloads\MS_Trading_About_Source.txt`: the original Amharic
- `docs/content/masterclass-about.txt`: the founder-placed Amharic, D-74
- The 007C report §G (About wording questions)
- The deployment and development knowledge-base PDFs (staging configuration contract)

## 3. Impact assessment (what already existed)

Already implemented and reused unchanged:
- language picker and persistence;
- first-touch affiliate attribution before the language step;
- the neutral two-option question;
- the server-side fee (3,000 / 3,300 / 3,150);
- the state-dependent menu;
- language change that keeps the payment step;
- flow nonces and the 30-minute expiry;
- cancelled-job protection;
- claim deduplication;
- the identity-bound invitation flow;
- `/dashboard` and `/health` with authorization and auditing;
- support compose that restores the step;
- the Phase A gate.

Gaps closed:
- About was one shared text, truncated beyond 4,000 characters, with no `/about`.
- `/status` ignored an open payment step.
- `/help` had no Continue or Cancel.
- Continue went to the status view instead of reopening the step.
- There was no presentation setting separate from security.
- There was no command-menu tool.

## 4. Work-order status

| Work order | Status | Notes |
|---|---|---|
| TG-WO-001 Content sources | PARTIAL | `docs/content/masterclass/about.am.txt` in place, same blob as before. `about.en.txt` **BLOCKED**: not supplied. |
| TG-WO-002 Exact content | PARTIAL | Amharic verbatim, with the master-copy question CD-02. English BLOCKED. |
| TG-WO-003 Entry points and language | COMPLETE | `/about`, `/masterclass` and the button share one handler. Uses the saved language; with none saved, the picker comes first. |
| TG-WO-004 Generation and length | COMPLETE | Generator handles both files. The splitter replaces the truncation: Telegram-counted length, paragraph-first cuts, no broken tag, entity or grapheme, buttons under the last part, stops on failure. |
| TG-WO-005 Start | COMPLETE | Existing behaviour verified by tests; returning customers get their open step offered back. |
| TG-WO-006 Recovery | COMPLETE | Expired, cancelled, completed and superseded steps are not revived (tested). Repeated `/start` or Register creates nothing (tested). |
| TG-WO-007 Status | COMPLETE | All 18 listed states mapped in 17 rows (architecture §3; "claim submitted" and "awaiting merchant credit" share EN-26). Read-only. Never says "verified" before verification. |
| TG-WO-008 Help | COMPLETE | Buttons for new / paying / mid-step / paid customers. |
| TG-WO-009 Navigation | COMPLETE | Continue reopens the step; Cancel keeps history; the language change keeps the step; callback rules unchanged. |
| TG-WO-010 Presentation | COMPLETE | `PRESENTATION_MODE` qa/demo; production ignores it; an unknown value counts as qa. |
| TG-WO-011 Release gates | COMPLETE | Tested: `config()` is identical in qa and demo apart from the presentation field. The gate fails closed in demo. |
| TG-WO-012 Command menus | COMPLETE (tool) | Dry run by default. `--apply` is idempotent and refuses a different menu without `--overwrite`. **Not run against Telegram** (not authorized). Amharic descriptions are proposed and not registered. |
| TG-WO-013 Localization audit | COMPLETE | Change register plus audit results. Five observations on approved wording, none changed. |
| TG-WO-014 Support | COMPLETE | Existing behaviour verified. The Grade 12 username is not used as the support contact. Missing `SUPPORT_CONTACT` is a release dependency (CD-12). |
| TG-WO-015 Formatting and encoding | COMPLETE | UTF-8 checks (U+FFFD guard in the generator and tests). Splitter tests cover emoji, ZWJ sequences, Amharic, entities, usernames, currency and consecutive line breaks. UTF-8 export produced. |
| TG-WO-016 Tests | COMPLETE | +38 tests; matrix in §6. |
| TG-WO-017 Manual checklist | COMPLETE | Word file: 15 staging tests, 12 isolated-fixture tests, 12 future invitation tests. None executed. |
| TG-WO-018 Deployment handoff | COMPLETE | `docs/handoff/MC-TELEGRAM-FINAL-001-deployment-handoff.md`. No migration. |

## 5. Implementation notes

**About**
- `ABOUT[lang] ?? ABOUT.am`; the first line is the bold title.
- The Amharic copy is 2,610 visible characters, so it stays one message as today.
- A future English copy of any length is split at paragraph boundaries.

**Splitter** (`apps/worker/src/telegram/split.ts`)
- The text is broken into tags, entities and grapheme clusters (`Intl.Segmenter`, available in Workers).
- Length is counted the way Telegram counts it: text after HTML parsing, in UTF-16 units.
- The part limit is 4,000, a margin under 4,096.
- Cut preference: blank line, then line break, then space. Never inside `<b>` unless a single bold span is itself too long.
- Plain-text replies (admin) are escaped, split and unescaped, so they keep their characters.

**Partial delivery**
- Parts are sent in order. A failure stops the remaining parts and throws: no gap and no reordering. The webhook still returns 200, as before.
- Every multi-part reply is read-only, so asking again recovers.
- Outbox notices stay single messages.

**Status**
- An open claim (pending or review) takes precedence, then an open step, then the last claim (rejected), then the registered view.
- The only write remains the established first-invitation creation for a verified customer.

**Presentation**
- `config().presentation` is `'production'` whenever `ENVIRONMENT=production`, `'demo'` only for the exact value `demo`, and `'qa'` otherwise.
- Used only to choose between EN-55 and P-TG-04 at `/start`, and shown in `/health`.

## 6. Automated tests

`npm run verify` exit 0:
- secrets check (693 files), localization check (64 messages, 22 buttons), ESLint and `tsc` all pass;
- **433 passed, 2 skipped, 0 failed** (37 files: 36 passed, 1 skipped). The 2 skips are the known opt-in tests;
- `wrangler deploy --dry-run` OK.

No test was removed and no assertion was weakened. One expectation changed on purpose, in `attribution.test.ts`: a user with no saved language now sees the language picker before the About text. The test still checks that the About content is the founder text and never invents course facts.

| Required coverage | Where |
|---|---|
| Public command inventory; existing command compatibility | `telegram-final.test.ts` "command inventory"; `telegram-commands.test.ts` |
| Administrator authorization | `telegram-final` (/health, /dashboard denial and audit); `telegram-gate.test.ts` (existing) |
| Language selection and persistence | `telegram-native.test.ts`, `telegram-bot.test.ts` (existing); `telegram-final` About without language |
| Affiliate link preservation; neutral questionnaire; fee display | `attribution.test.ts`, `telegram-bot.test.ts`, `commission.test.ts` (existing) |
| Duplicate registration prevention | `telegram-final` "repeated /start and Register" |
| Returning customer recovery; active flow restoration; expired flow rejection | `telegram-final` /status suite |
| Receipt-processing status | `telegram-final` (claim_processing → EN-19); `telegram-native.test.ts` (existing) |
| Conditional Help buttons; Continue/Cancel; language switch in a flow | `telegram-final` /help suite |
| Complete English and Amharic About delivery; long-message splitting | `about-content.test.ts`; `telegram-final` long replies; `telegram-split.test.ts` |
| Unicode, emoji, HTML escaping | `telegram-split.test.ts`; `about-content.test.ts` |
| Presentation isolation; missing or malformed allowlist; unauthorized updates; release gates | `telegram-final` presentation suite; `telegram-gate.test.ts` (existing) |
| Invitation behaviour | `enrollment-access.test.ts`, `telegram-bot.test.ts` (existing; architecture unchanged) |
| Dashboard authentication | `dashboard-auth.test.ts` (existing) |
| Support fallback | `telegram-final` support suite; `support.test.ts` (existing) |

## 7. Manual acceptance

See `docs/handoff/MS_Trading_Telegram_Final_001_Acceptance_Checklist.docx` (16 pages):
- **Part 1:** 15 tests runnable on restricted staging after deployment.
- **Part 2:** 12 tests needing isolated synthetic fixtures.
- **Part 3:** 12 future private-group invitation tests.

**No manual or live test was executed in this batch.**

## 8. Decisions

All decisions are in `docs/decisions/TELEGRAM-FINAL-001-founder-decisions.md`.
- **Open founder decisions:** CD-01..CD-13. Among them: the English copy, which Amharic copy is the master, commercial wording, prices, the new wording, the Amharic menu, the support contact and demo mode.
- **Decisions made without explicit founder authorization:** DD-01..DD-07. Each one keeps existing behaviour or the safer option, and each can be reversed.

## 9. Restrictions honoured

- Not done: no push, merge or deploy; no Cloudflare or D1 operation; no webhook change; no secret read or changed; no live Telegram Bot API call. The command tool was run as a dry run only.
- Not touched: the staging worktree, the other worktrees and the main checkout's untracked files.
- Not changed: pricing, discounts, commissions, the Grade 12 handling, reconciliation, the receipt workflow, invitation expiry and the Phase A gate.
- No customer editing of extracted fields, no payer-suffix entry, no receipt-only approval.
- The shared registers (`docs/registers/*`, `docs/decisions/REGISTER.md`) were not edited, to avoid conflicts with the unaccepted 007D-B..F branches (DD-07). This batch's registers are separate files.
- Side note: one ad-hoc localization audit used `npx tsx`, which downloaded `tsx` into the npm cache. It is not a project dependency.

## 10. Deliverables

| # | Deliverable | Location |
|---|---|---|
| 1 | Source implementation | `apps/worker/src/telegram/{customer,split,messages,about}.ts`, `core.ts`, `admin/index.ts`, `scripts/about-content.mjs`, `scripts/telegram-commands.{mjs,json}` |
| 2 | Automated tests | `tests/e2e/telegram-final.test.ts`, `tests/unit/telegram-split.test.ts`, `tests/unit/telegram-commands.test.ts`, `tests/unit/about-content.test.ts` |
| 3 | Localization change register | `docs/localization/telegram-final-001-change-register.md` |
| 4 | Final conversation flow | `docs/architecture/telegram-conversation-final.md` §2–3 |
| 5 | Command-to-handler mapping | same file, §1 |
| 6 | State-dependent button inventory | same file, §4 |
| 7 | Commercial content decision register | `docs/decisions/TELEGRAM-FINAL-001-founder-decisions.md` |
| 8 | Founder acceptance checklist (Word) | `docs/handoff/MS_Trading_Telegram_Final_001_Acceptance_Checklist.docx` |
| 9 | Telegram configuration runbook | `docs/runbooks/telegram-final-configuration.md` |
| 10 | Deployment and rollback handoff | `docs/handoff/MC-TELEGRAM-FINAL-001-deployment-handoff.md` |
| 11 | This report | `docs/reports/MC-TELEGRAM-FINAL-001.md` |
| — | UTF-8 content export | `docs/handoff/MS_Trading_Telegram_Final_001_Content_Export.txt` |
| — | About content guide | `docs/content/masterclass/README.md` |

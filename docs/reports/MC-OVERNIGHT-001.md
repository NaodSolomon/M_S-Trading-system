# MC-OVERNIGHT-001 run ledger

- Authorization: MC-OVERNIGHT-001 (owner), batches N1–N5, local only.
- Branch: `work/mc-overnight-001` (from `work/wo-00-decisions`)
- Baseline SHA: `0a1eac0` (planning baseline). `a5c9ac2` tracks the two owner-provided docs unchanged.
- Start: 2026-12-10 20:28 UTC (23:28 Addis Ababa)
- Status: IN PROGRESS

## Documents read
README.md, SETUP.md, MASTER-PROMPT.md, PLAYBOOK.md, WO-00…WO-14, decisions/REGISTER.md, requirements/scope.md, requirements/client-questionnaire.md, reports/TEMPLATE.md.
`LAUNCH-FIRST-ADDENDUM.md` and `OVERNIGHT-EXECUTION.md` are not at those names; the content exists as
`docs/work-orders/06_Launch_First_Execution_Addendum.md` and `docs/work-orders/07_Overnight_Execution_Prompt.md`
(untracked at start; committed unchanged in `a5c9ac2`). No previous WO reports existed.

## Environment (actual)
| Tool | Status |
|---|---|
| Node / npm | v22.19.0 / 11.11.1 |
| JDK | Temurin 17.0.20.1 |
| Gradle / kotlinc | not installed |
| Android SDK | **BLOCKED** — `ANDROID_HOME=G:\Android\SDK` but drive G: is not mounted (`Test-Path G:\` = False). Not installed by the agent (would require accepting the Android SDK licence on the owner's behalf). |
| adb / physical device | none available to the agent |

## Planned batches
N1 foundation/schema/feasibility · N2 manual enrollment→access slice · N3 Android receiver + device sync + matching · N4 affiliate reports + admin + receipt intake · N5 verification + handoff.

## Batch log
(updated after each batch)

### N1 — Foundation, schema, feasibility harness — DONE (local)
Changed: `package.json`, `package-lock.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.nvmrc`, `.env.example`, `.github/workflows/ci.yml`, `scripts/check-secrets.mjs`, `apps/worker/{package.json,wrangler.jsonc,.dev.vars.example,migrations/0001_init.sql,seed/local.sql,src/core.ts,src/telegram/client.ts,src/index.ts}`, `packages/{domain,contracts}`, `tests/{helpers,unit,integration,fixtures}`, `docs/decisions/REGISTER.md`, `docs/evidence/device-feasibility-checklist.md`.
Pinned: hono 5.0.1, zod 4.6.6, wrangler 4.173.1, typescript 6.0.3, vitest 5.1.2, eslint 10.16.0.

| Check | Command | Result |
|---|---|---|
| Unit + schema tests | `npx vitest run` | PASS: 2 files, 34 tests |
| Typecheck | `npm run typecheck` | PASS (exit 0) |
| Lint | `npm run lint` | PASS (exit 0) |
| Real local D1 migration | `npm run db:migrate:local` | PASS: 33 commands; 7 triggers present |
| Local seed | `npm run db:seed:local` | PASS: campaign mc1 330000/300000 |
| Worker bundle | `npm run build` (wrangler `--dry-run`) | PASS |
| Android APK | — | BLOCKED: no Android SDK (G: missing), no Gradle |
| Physical device / paired evidence | — | NOT RUN: checklist written; provider status BLOCKED |

Acceptance: schema invariants (unique enrollment, immutable price/attribution, single allocation with exact-match trigger guard, provider-reference uniqueness, append-only audit, lossless Telegram IDs, no raw SMS/image columns) PASS (synthetic). Production provider status BLOCKED.

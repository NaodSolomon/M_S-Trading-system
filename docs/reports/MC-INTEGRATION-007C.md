# MC-INTEGRATION-007C — Structured receipt extraction, PaddleOCR evaluation, commercial configuration

Date: 2026-12-15. Branch `work/mc-integration-007c` (worktree `Masterclass-enrollment-007c`), started from `244c962` (007B final).
Local only: nothing was pushed, merged or deployed, and no money, real SMS, email or live Telegram message was involved.

**Classification: LOCAL SYNTHETIC MVP.** No genuine CBE or telebirr receipt, SMS or notification was available. Every accuracy figure below is synthetic or fictional. The project is ready for founder acceptance of the local build. It is **not** ready for commercial activation (section M).

## A. Executive summary

**Reproduced and repaired:**
- **The parser was not the problem.** Given perfect text (no OCR), it extracts every reference a reader should accept: A 19/27, S 20/20, B 0/19 (correct: fictional formats), with 0 unsafe results. Fallbacks that could be avoided came from OCR character errors and safety holds, never from the parser. Each manual-entry fallback is now assigned to a pipeline stage (WO-183).
- **Pre-existing determinism bug fixed (MC-REC-018).** Tesseract read a processor's first receipt in page mode 6 and every later one in mode 3. A result therefore depended on which receipts came before. In one 32-case run this produced an incorrect unflagged payer suffix. Page mode 6 is now fixed at worker start, with a regression test.
- **PaddleOCR (PP-OCRv5 mobile, CPU, offline) integrated as a separate engine, with three modes chosen by configuration** (`OCR_ENGINE` = `tesseract`, `paddle` or `hybrid`). It was benchmarked against Tesseract on the same 66 documents and run inside a 2 vCPU / 4 GB container. In the container, oneDNN made every PaddleOCR request fail (MC-OCR-001); it is now off everywhere.
- **Results on the same 66 documents:**

  | Reader | Automatic correct references |
  |---|---|
  | 007B Tesseract | 27 |
  | 007C Tesseract | 29 |
  | PaddleOCR | 35 |
  | **007C hybrid** | **36** |

  Unsafe results: **0 for every engine**. On the 20 hard stress receipts, hybrid reads 19 where Tesseract reads 12, at a median of 1.3 s in the container (Tesseract 0.9 s, PaddleOCR 3.5 s).
- **Commercial configuration:**
  - Three-tier pricing: 3,300 / 3,000 / 3,150 ETB.
  - Kmoney and Bertemios names.
  - Campaign title "2027 The Elite Circle Masterclass".
  - Founder About text used verbatim.
  - Merchant details in the production template only.
  - New guard: a credit with no recorded receiving account cannot be approved (MC-PAY-004).
  - Customer support module with roles. It is off by default.
  - The WO-213 example (945,000 / 50,000 / 895,000 ETB) passes.
- **Regression:** `npm run verify` 372 passed, 2 skipped (opt-in), 0 failed (007B: 337). Kotlin 18/18. Isolated smoke 31/31. Fictional harness 19/19 in English and in Amharic. 32-case acceptance 15 exact / 8 safe / 4 flagged / 5 rejected / 0 incorrect.

**Unresolved:**
- Genuine receipt accuracy (no samples).
- Genuine SMS and notification templates, so production templates stay empty.
- Production signing key (not authorized).
- Real VPS measurement (no access; specification unverified).
- Kmoney's real affiliate code and email.
- Live Telegram and physical-phone acceptance (founder).
- Support wording and About claims awaiting client confirmation.

## B. Receipt recognition root causes (WO-183)

Each fallback is assigned to a stage by comparing the OCR run with the parser-only run on the same document. Per-document evidence: `docs/evidence/mc-integration-007c/ocr-benchmark/failure-classes.json`.

| Stage | Seen? | Evidence | What was done |
|---|---|---|---|
| 1 File transport | No | Every document reached the reader | — |
| 2 File decoding | Only by design | 5 set-A files refused before reading (oversized, malformed, wrong type) | Unchanged: expected rejections |
| 3 Native PDF extraction | No | Text PDFs: same 4/7 automatic with every engine, about 0.3–0.4 s | — |
| 4/5 OCR characters or reading order | **Yes: the main remaining cause** | Tesseract S: 5 references misread (O/0, I/1/L, low resolution); A: R10 | PaddleOCR fallback in hybrid (S 12→19); MC-REC-014 re-check |
| 6 Provider identification | Only fictional | Set B uses invented providers (LAB BANK, LAB WALLET) | Correct refusal |
| 7 Structured field extraction | **No** | Parser on perfect text gets every acceptable reference; one change since 007B is a safety fix (MC-REC-016: two references are now a conflict) | Candidate model, layout lines, fee/total/status separated (WO-186..191) |
| 8 Reference-validation rejection | Yes: correct readings held | Tesseract S: 3 correct references held by the re-read check; set B: fictional formats refused | MC-REC-014 (PaddleOCR check no longer clips letters); holds stay where readings disagree |
| 9 Conflicting evidence | By design | R16, P-tworefs, Q-provider | Customer types the reference |
| 10 Worker result handling | No | Smoke 31/31; 007B result path unchanged | — |

Determinism defect MC-REC-018 cuts across stages 4–5: the same receipt read differently depending on history. It is fixed.

**The founder's demo observation ("every receipt asked for the reference") explained:** set B, the fictional dataset used in demonstrations, has reference formats that are not CBE or telebirr. The production rules correctly refuse them, so manual entry is the right outcome for those 19 documents (stage 8 by design). On supported synthetic layouts, 17–19 of 20 references are now read automatically, depending on the engine.

## C. Structured extraction improvement (WO-185..192)

**What changed:**
- **New extractor** (`packages/domain/src/receipt.ts`): one document representation for every engine (`ReceiptDocument`). It holds lines with page, bounding box, engine-specific confidence (never compared across engines), page sizes and quality hints. Separate words are not stored.
- **Layout-aware line order** (WO-187): text side by side on one row is joined in printed order. Characters are never changed.
- **Reference candidates** (WO-189): each candidate records its source (label, sentence, next line, FT pattern), the label, its position and the validation outcome. Two different supported references produce `conflict`, never a choice. O/0 and I/1 are never swapped freely: a reference is accepted only when its own characters pass, and look-alike ambiguity triggers the re-read check.
- **Amounts** (WO-190): principal, fee, VAT, total debit, status and direction are extracted separately. A balance is never the amount. A principal larger than the total is marked inconsistent. A fee is never revenue. Status is never inferred from the presence of an amount and an id. The enrollment price is never substituted.
- **Fallback reasons recorded** (WO-191): `no_reference`, `reference_uncertain`, `reference_conflict`, `reference_unsupported_format`, and others. The founder flow is unchanged: no confirmation or edit step, and only the reference is ever asked for.

**Before and after, with identical fixtures** (`ocr-benchmark/README.md`):

| | 007B | 007C Tesseract | 007C hybrid |
|---|---|---|---|
| Automatic correct references (66 docs) | 27 | 29 | 36 |
| Avoidable fallbacks | 11 | 9 | 2 |
| Unsafe (incorrect, unflagged) | 0 | 0 | 0 |
| 32-case acceptance | 14 / 9 / 4 / 5 / 0 | 15 / 8 / 4 / 5 / 0 | 15 / 8 / 4 / 5 / 0 |

(32-case columns: exact, safe fallback, flagged, rejected as expected, incorrect.)

**Repaired failure categories, with examples:**
- R12-rot and S10: rotated photos that the 007B reader missed are now read automatically by Tesseract.
- S04 (480 px), S06 (dark SMS), S12 (270°), S13 (L), S14 (I), S16 (0) and S17 (mixed, compressed): Tesseract misses these; hybrid recovers them with PaddleOCR. S12 needed MC-REC-015, the fix that makes the second engine read the rotated image.
- P-tworefs: now a conflict instead of a guess (MC-REC-016).
- R04: payer suffix is deterministic again (MC-REC-018).

New tests:
- `tests/unit/receipt-structured.test.ts` (11 cases).
- `tests/unit/bench-classify.test.ts` (5 cases).
- `tests/integration/receipt-reader.test.ts`, "results do not depend on what the reader read before". It fails on the old code.

## D. OCR benchmark (WO-193, WO-197)

Full tables, methods and commands: `docs/evidence/mc-integration-007c/ocr-benchmark/README.md` (machine-readable: `summary.json`, `by-kind.json`).

| Engine | A (27) | S (20) | B amount / status (19) | Unsafe | CER A / S / B | Median latency A / S / B (laptop) | First receipt |
|---|---|---|---|---|---|---|---|
| tesseract-007b | 16 | 11 | 19 / 19 | 0 | n/c * | 0.80 / 1.06 / 1.5 s | — |
| tesseract (007C) | 17 | 12 | 19 / 19 | 0 | 0.062 / 0.025 / 0.059 | 0.79 / 0.98 / 2.5 s | 1.4 s |
| paddle | 16 | 19 | 19 / 19 | 0 | 0.057 / 0.040 / 0.018 | 4.8 / 5.5 / 6.5 s | 8.3 s |
| hybrid | 17 | 19 | 19 / 19 | 0 | 0.062 / 0.024 / 0.059 | 0.86 / 1.16 / 2.7 s | 1.4 s |

\* n/c: not comparable. The 007B reader does not expose its final text.

Container (2 vCPU, 4 GB, hardened), set S:

| Engine | Automatic | Median / p95 | Throughput | Peak memory | Peak / mean CPU |
|---|---|---|---|---|---|
| tesseract | 12/20 | 0.93 / 3.3 s | 55 per minute | 266 MiB | 142% / 101% |
| hybrid | 19/20 | 1.3 / 9.7 s | 23 per minute | 726 MiB | 215% / 146% |
| paddle | 19/20 | 3.5 / 9.2 s | 14 per minute | 795 MiB | 201% / 187% |

Cold start: Tesseract's first receipt takes about 1.4 s (model load included). The PaddleOCR sidecar loads in about 3.5 s, once per processor start. In hybrid mode it loads only on first use.

Laptop latency drifted about 35% between runs, so compare engines within a run. Not measured: genuine receipts (set C) and the real VPS CPU.

## E. Production OCR recommendation (WO-198, WO-200; decision D-71, PROPOSED)

**Hybrid: Tesseract primary, PaddleOCR fallback.** Tesseract reads every receipt. PaddleOCR runs only when Tesseract's reference is missing, uncertain or in conflict, or the amount is missing; it read the whole page on 14 of 66 documents. In addition, when a Tesseract reference contains O, I or L, PaddleOCR re-reads just that reference's crop to confirm it. That small check accepted S13, S14 and S17, which Tesseract alone holds for manual entry.

- **Accuracy:** hybrid equals or beats every alternative on every set, with 0 unsafe results.
- **Latency:** close to Tesseract on clear receipts. The p95 of about 9–10 s is the hard receipts where PaddleOCR runs.
- **Memory:** 726 MiB peak, within VPS-1.
- **Maintenance:** one more runtime (Python venv, 72 pinned packages, two SHA-256-locked models), packaged in the image.
- **Deployment:** a 2.69 GB image instead of 523 MB.
- **Rollback:** `OCR_ENGINE=tesseract`, or the Tesseract-only image, with no code change.

**Rejected alternatives:**
- PaddleOCR primary: same accuracy, about five times slower on every receipt.
- PaddleOCR primary with Tesseract fallback: only one document (R12-rot) is read by Tesseract and missed by PaddleOCR. Hybrid already covers it, because Tesseract runs first.
- Tesseract only: 7 of 20 hard receipts go to manual entry that hybrid reads automatically.

EasyOCR was not installed (deferred). Agreement between engines is never treated as payment proof: OCR only fills in the claim; independent receiving evidence still decides.

**Condition:** confirm with genuine receipts (set C) before treating this as final.

## F. Infrastructure assessment (WO-199, WO-201)

- **VPS:** purchased by the client. Specification **not verified**: no access was granted or used. Check steps are in `docs/runbooks/ovhcloud-vps-deployment.md`, header.
- **Measured on the laptop under the planned limits** (Docker `--cpus 2 --memory 4g`, read-only, no capabilities): one hybrid processor peaks at 726 MiB and 38 processes, with no out-of-memory event. A second reader in the same 2 vCPUs gave **no throughput gain**, reached the 64-process limit and lost one automatic reference. **Run one processor per VPS** (the processor already handles one job at a time).
- **Settings:** `deploy/receipt-processor/compose.hybrid.yaml` sets `mem_limit: 2g`, `cpus: 2.0`, `pids_limit: 128` and `OCR_ENGINE=hybrid`. Tmpfs stays at 64 MB.
- **Capacity estimate (not measured on the VPS):** about 23 hard receipts per minute. A burst of 500 receipts after a promotion clears in about 22 minutes, queued and not lost. The 14-day targets (5,000 enrollments; stress target 10,000) average 15–30 receipts per hour.
- **Verdict:** VPS-1 (2 vCPU, 4 GB, 40 GB) is sufficient on this evidence. **No upgrade is recommended.**
- **Packaging:** multi-stage Dockerfile. The default target is Tesseract-only; `--target paddle` adds the venv. Models are checked against `models.lock.json` at build time and the sidecar refuses changed files. Runs as non-root (uid 1000). Health (`/health`) and readiness (`/ready`) were checked in the hardened container. Evidence: `docs/evidence/mc-integration-007c/container/README.md`.

## G. Commercial configuration (WO-208..219)

**Pricing and attribution** (D-66, D-67; migration `0008_three_tier_pricing.sql`, additive):

| Source | How identified | Fee | Commission | Company share | Report |
|---|---|---|---|---|---|
| Kmoney | Valid affiliate link only | 3,000 ETB (300000) | 500 ETB (50000) | 2,500 ETB | Daily email |
| Bertemios | Questionnaire | 3,150 ETB (315000), shown as 3,300 − 150 | none | 3,150 ETB | none |
| M_S Trading | Questionnaire | 3,300 ETB (330000) | none | 3,300 ETB | — |

- Prices are frozen per enrollment. Existing enrollments keep their price, and attribution stays first-touch.
- Internal ids (`influencer1`, `influencer2`, `client_ads`) are kept for historical rows.
- The dashboard and email use actual verified amounts and never subtract the discount twice.
- WO-213 example passes: 945,000 collected, 50,000 commission, 895,000 company share. It also covers pending, rejected, duplicate, historical-price, repeated and concurrent cases (`tests/e2e/commission.test.ts`).
- Refunds and reversals put an earning on hold. They never delete it. Settlement terms are not invented.

**Kmoney's real affiliate code and report email are not known** (MC-CFG-002). The seed keeps `REPLACE_KMONEY_AFFILIATE_CODE`. Locally, the synthetic code CREATOR stands in.

**Title and About** (D-68, D-74):
- `CAMPAIGN_TITLE` = "2027 The Elite Circle Masterclass", defined once.
- The About text (`docs/content/masterclass-about.txt`) is shown byte-for-byte, the same for English and Amharic customers, in one message within Telegram's limit.
- "Demo account challenge" is kept.
- The Grade 12 discount is a support referral only, with no automatic discount.

**Wording the client should confirm before public use (MC-ABOUT-001; not changed):**
1. Prize amounts written as "100,000ሺህ", "500,000 ሺህ" and "600,000 ሺህ". "ሺህ" means thousand, so the text literally reads "100,000 thousand".
2. Prizes from 600,000 to 1,000,000 Birr, plus an "iPhone 18 Pro Max" and a laptop, all conditional on "activity" with no stated rules. Competition eligibility, judging and timing are undefined.
3. Copy trading "250$ to 30,000$" can read as a promised trading return.
4. "Registration open for a few days only" may conflict with a 14-day campaign.
5. "Beginner basics over 3–5 consecutive days" versus "training 2 days a week".
6. "As stated in the introduction above" and "as said in the video" refer to content the bot does not show. "በጣም በትልቅ discount የተዘጋጀ ሲሆን" ends mid-sentence and mentions a large discount to every customer, including those who pay the full 3,300 ETB.
7. Grade 12 discount: amount undefined. Customers would send school documents to a Telegram username, which raises privacy and retention questions.

**Merchant details** (D-69, WO-214/215):
- Milkiyas Sisay; CBE 1000547542065; telebirr +251966318269. They appear **only** in `apps/worker/wrangler.production.example.jsonc` (EN and AM payment instructions). Local and test bots never show them.
- Receiving accounts: `cbe:2065,telebirr:8269`. These are **provisional**: no genuine incoming SMS has confirmed that format.
- A suffix match is not proof of ownership or settlement. A credit with no recorded receiving account is "unknown". It can be used only through an audited `/approve_statement` with an equal amount (D-70, MC-PAY-004).
- Note: the template is committed on this local branch. These are customer-facing payment details, not credentials. Remove them before sharing the repository outside the team if preferred.

**Production text** (WO-219): the test notice appears only on the isolated test bot, once, at `/start` (007B behaviour). Production shows none. Risk, privacy and payment-safety text is unchanged.

## H. Android receiver (WO-202..207)

- **Source unchanged since 007B.** Kotlin parser tests 18/18. The emulator was not started; the founder's device registrations and queues were not touched.
- **SMS investigation (WO-202):** 007B's stage diagnostics (seen, ignored, parsed, queued, synced) remain the way to locate a failure. No new device run was made. The founder steps are in `founder-acceptance-007b.md` F-items, and the 8799 pairing is in `founder-acceptance-007c.md` §2.
- **Genuine formats and production templates (WO-203, WO-205): BLOCKED** (MC-AND-005). No authorized genuine incoming CBE or telebirr SMS or notification was supplied, so `production/.../Templates.kt` stays empty. No template was invented. For CBE messages that carry only an opaque link, no FT reference is derived, and amount-only matching stays forbidden.
- **Notifications (WO-204):** 007B's allowlisted, consent-based channel is unchanged. A device test still needs the founder (007B F-15).
- **Signing (WO-206): BLOCKED** (MC-AND-006). No client key was generated or replaced (not authorized).
  - Recommended workflow: the client creates a dedicated keystore with `keytool -genkeypair -v -keystore ms-trading-release.jks -alias ms-trading -keyalg RSA -keysize 4096 -validity 10000`, on their own machine.
  - Keep it in two encrypted backups, with the password in a password manager.
  - Build with `-Pandroid.injected.signing.*` from environment variables, never from committed files.
  - Verify with `apksigner verify --print-certs` and record the SHA-256.
  - The `applicationId` and the key must never change after the first install, and `versionCode` must increase on every release.
- **APKs** (unchanged from 007B; checksums verified today):
  - `Masterclass-enrollment\artifacts\mc-integration-007b\MS-Trading-Receiver-007B-QA.apk`: SHA-256 `72617465b0f74800138ad1dd3c24f566f97f90fee2aa172b45764d6ae92e7876`. Debug-signed, installable.
  - `…\MS-Trading-Receiver-007B-Production-Candidate-UNSIGNED.apk`: SHA-256 `5cdcf878eeab53924a9fb4d104c51ea35f89e9d7f74723141138145ae9343244`. **Unsigned, not installable.**
- **Physical devices (WO-207): NOT RUN** (founder's phone and the client's Samsung M13 need the founder).

## I. Customer support (WO-220..225)

- **Data:** migration `0009_customer_support.sql` (additive). It adds tickets with at most one open ticket per customer, messages, staff notes and a reply compose/outbox table, with indexes and an audit trail.
- **Customer side:** "Contact Support" asks for the issue, and the next text becomes a ticket.
  - The text is **never** parsed as a transaction reference.
  - Any button, command or file ends the support state. The enrollment and payment step survives.
  - Limit: 10 messages per hour.
  - The official contact line remains as fallback.
- **Staff side:** a seventh dashboard section, **Customer Support**, in the Classic design.
  - Inbox, open and resolved filters, unread markers, search, conversation view, reply composer, internal notes, assignment, priority, resolve and reopen, enrollment context, limited payment status, audit history.
  - Updated by lightweight polling, with no WebSocket and no new hosting.
- **Delivery:** replies go through the outbox with an idempotency key, so a resubmitted reply is sent once.
  - Failures retry. An ambiguous outcome waits for staff instead of resending.
  - Replies are sent in the customer's language. Notes are never sent to Telegram.
- **Roles (D-73):** `DASHBOARD_ROLES` = owner, finance, support or viewer, enforced on every API route.
  - Support agents see support only. They cannot approve payments, see analytics, export, or manage staff.
  - Finance and viewers see analytics only.
  - Writes require JSON (no cross-site form posts).
  - Checked on the real runtime (`regression/dashboard-roles-runtime-8799.md`) and in `tests/e2e/support.test.ts`.
- **Status:**
  - **Off by default** (`SUPPORT_TICKETS_ENABLED=false` in the production template).
  - Customer wording P-SUP-01..05 is proposed and not owner-approved (MC-SUP-001).
  - Staff Telegram ids are not supplied.
  - Retention period not decided.
  - Live two-account test: founder G-09..G-16.

## J. Security and financial verification (WO-215, WO-216)

**Preserved:**
- No automatic approval of genuine payments (`AUTO_MATCH_*` false, `PAYMENT_FLOW_ENABLED` false in local builds).
- One credit funds one enrollment; one allocation creates one entitlement.
- The 007B wrong-recipient guard.
- Device signatures authenticate the phone, not the bank.
- Synthetic events are refused in production.
- The processor token is sent only over https or loopback.
- The reader is isolated in a child process and the restricted QA manifest is never visible to it.
- Secrets scan passes; no secret was printed or committed.

**Repaired:**
- MC-PAY-004: an unknown receiving account no longer passes `/approve`.
- MC-REC-016: two references now produce a conflict.
- MC-REC-018: results no longer depend on reading history.

**Unchanged rules:**
- A different amount (under- or over-payment) stays blocked from ordinary approval.
- Copied receipts and reused references are caught by unique reference and allocation constraints.

**Open risks:**
- Payer ownership: nothing yet shows the customer owns the paying account.
- Genuine receipt accuracy and genuine SMS formats are unknown.
- Under- and overpayment, refund and reversal policies are not decided.
- Retention of receipts, support messages and Grade 12 documents is not decided.
- Production signing.
- The production receiving-account format is provisional.

## K. Acceptance and tests (WO-226..228)

| Check | Result |
|---|---|
| `npm run verify`: secrets (668 files), l10n (60 messages, 22 buttons), lint, typecheck, vitest, Worker build | **PASS**: 372 passed, 2 skipped (opt-in, as before), 0 failed. `regression/verify-full.txt` |
| Kotlin `:parser:test` | PASS 18/18 |
| Isolated smoke, `wrangler dev` on 8799, fresh DB, migrations 0001–0009 | PASS 31/31 (`regression/smoke-isolated-8799.txt`) |
| Dashboard roles on the real runtime | PASS (`regression/dashboard-roles-runtime-8799.md`) |
| Parser on perfect text | PASS: 0 unsafe; no parser-caused fallback |
| OCR benchmark, 4 engines × 66 documents | Run: 0 unsafe for every engine |
| 32-case synthetic acceptance, Tesseract and hybrid | PASS 15 / 8 / 4 / 5 / **0 incorrect** |
| 19 fictional scenarios, hybrid, EN and AM | PASS 19/19 and 19/19 (`qa-harness/`) |
| Container: Tesseract, hybrid and PaddleOCR under 2 vCPU / 4 GB | PASS after the MC-OCR-001 fix (first run: PaddleOCR 0/20 → fixed) |
| Container: two readers | FAIL as a configuration → one processor per VPS |
| Container: hybrid processor health and readiness | PASS |
| Unified environment (WO-226) | Prepared: 007C Worker 8799, bridge, reader 8792 hybrid, phone via `adb reverse`, one database `state-007c` (founder runbook §2). Run by me only with a separate smoke database |
| Live Telegram receipt acceptance (WO-227) | **NOT RUN** (needs the founder's two test accounts; mock Telegram covered in the e2e tests) |
| Physical phone, Samsung M13 | **NOT RUN** (founder) |
| Genuine receipts, SMS, notifications | **BLOCKED** (none supplied) |
| Real VPS | **NOT RUN** (no access) |

## L. Deliverables

**Commits** (on `work/mc-integration-007c`, after `244c962`):

| Commit | Content |
|---|---|
| `1aa795d` | Structured extraction, PaddleOCR adapter, engine modes, benchmark harness |
| `a13cfde` | Pricing, names, title, About, merchant config, unknown-recipient guard, support module |
| `20e3130` | Reader determinism fix, hybrid rotation fix, PaddleOCR re-check, classifier, tests |
| `0e9238f` | PaddleOCR container packaging, oneDNN off, measured limits, compose override, VPS runbook |
| `aaa4508` | Kmoney/Bertemios dashboard and admin labels, production templates, WO-213 tests |
| `e206d71` | Registers, founder runbook, benchmark and regression evidence, this report |

**Migrations:** `0008_three_tier_pricing.sql`, `0009_customer_support.sql`. Both are additive; back up any database before applying them.

**Main code:**
- `packages/domain/src/receipt.ts`, `packages/domain/src/attribution.ts`
- `services/receipt-processor/reader.mjs`, `paddle.mjs`, `paddle/`, `Dockerfile`
- `apps/worker/src/support/`, `apps/worker/src/payments/index.ts`, `apps/worker/src/dashboard/`, `apps/worker/src/telegram/`

**Deployment:** `deploy/receipt-processor/compose.yaml`, `compose.hybrid.yaml`; `apps/worker/wrangler.production.example.jsonc`; `apps/worker/seed/production-campaign.example.sql`.

**Docs:**
- `docs/runbooks/founder-acceptance-007c.md`, `ovhcloud-vps-deployment.md`, `production-deployment.md`
- `docs/registers/ISSUES.md`, `ACCEPTANCE.md`
- `docs/decisions/REGISTER.md` (D-66..D-75)

**Evidence:** `docs/evidence/mc-integration-007c/`
- `ocr-benchmark/`, `container/`, `receipt-acceptance-32/`, `receipt-acceptance-32-hybrid/`, `qa-harness/`, `regression/`

**Benchmark commands:** `npm run bench:parser`, `npm run bench:ocr`, `node tests/bench/classify.mjs`, `tests/bench/container/`. Details in the benchmark README.

**APKs:** section H.

**Docker images (local only):** `ms-trading/receipt-processor:007c-test` (Tesseract) and `:007c-paddle-test`.

**Startup:** `docs/runbooks/founder-acceptance-007c.md` §2: Worker 8799, bridge, reader `--ocr-engine hybrid`. Stop: §7.

**Rollback:**
- OCR only: `--ocr-engine tesseract`, or `OCR_ENGINE=tesseract`, or leave out `compose.hybrid.yaml`.
- Code: check out `work/mc-integration-007b` (`244c962`). 007C used its own worktree and databases, so 007B's environment is intact.
- Do not run 007B code against a database migrated to 0009: the extra tables are harmless, but the 0008 price column would be ignored. Use the 007B databases instead.

## M. Remaining founder decisions

**For technical acceptance of this build:**
1. Run checklist G-01..G-18 with the two test accounts (`founder-acceptance-007c.md`).
2. Approve or reject the hybrid OCR recommendation (D-71).
3. Approve or reword support messages P-SUP-01..05, and supply staff Telegram ids and roles. Until then, keep support off.
4. Check the Amharic payment-instruction labels in the production template.

**For genuine commercial activation:**
1. Authorized genuine CBE and telebirr receipts with hand-checked ground truth (set C), for accuracy and the final OCR decision.
2. Genuine incoming SMS and notification examples for CBE and telebirr: sender ids, formats and receiving-account format. These are required before any production template is activated.
3. Authorization for the client to create the production signing key (section H workflow).
4. Kmoney's affiliate code and report email address.
5. Client confirmation of the About wording (section G, items 1–7) and a definition of the Grade 12 discount.
6. Policies on underpayment, overpayment, refunds and reversals, commission settlement, payer ownership verification, and retention of receipts, support messages and documents.
7. VPS access for verification, then authorization to deploy, plus the Telegram webhook, Cloudflare and Resend production configuration.
8. Physical-phone acceptance on the founder's phone and the client's Samsung M13.

## Work-order register (WO-182..WO-231)

| WO | Status | Note / evidence |
|---|---|---|
| 182 Baseline | COMPLETE | 007B at `244c962`; verify baseline 337; services and ports recorded; separate worktree and databases |
| 183 Failure classification | COMPLETE | §B, `failure-classes.json` (synthetic and fictional) |
| 184 Datasets | PARTIALLY COMPLETE | A, S and B in place; **C BLOCKED (0 genuine)**; held fixture excluded |
| 185 Ground-truth parser harness | COMPLETE | `tests/bench/parser.mjs`; no parser-caused loss |
| 186 Document representation | PARTIALLY COMPLETE | Lines, boxes, pages, engine, confidence, quality; words are not stored separately |
| 187 Normalization and layout | COMPLETE | `layoutLines`; no character substitution |
| 188 Provider and layout recognition | PARTIALLY COMPLETE | Synthetic CBE and telebirr layouts; no genuine template invented |
| 189 Reference candidates | COMPLETE | Candidates with provenance; conflicts; MC-REC-014 |
| 190 Principal, fee, status | COMPLETE | `receipt-structured.test.ts` |
| 191 Confidence and fallback | COMPLETE | Reasons recorded; founder flow unchanged |
| 192 Regression tests | COMPLETE | Before/after table, §C |
| 193 Tesseract benchmark | COMPLETE | §D (laptop and container) |
| 194 PaddleOCR evaluation | COMPLETE | 3.8.0 / 3.3.1, mobile models, Apache-2.0, offline |
| 195 PaddleOCR integration | COMPLETE | Persistent sidecar, timeouts, restart, isolated venv |
| 196 Engine modes | COMPLETE | `tesseract`, `paddle`, `hybrid`; comparison through `bench:ocr` |
| 197 Comparative benchmark | PARTIALLY COMPLETE | Evaluations A–C on A, S and B; D through the harness and acceptance tests; genuine set BLOCKED |
| 198 Adaptive fallback | COMPLETE | Hybrid justified by measurement; PaddleOCR whole-page on 14 of 66, plus targeted crop re-reads of O/I/L references |
| 199 Infrastructure evaluation | PARTIALLY COMPLETE | Measured under 2 vCPU / 4 GB limits on the laptop; real VPS NOT RUN |
| 200 OCR decision | COMPLETE (PROPOSED) | Hybrid, D-71, founder approval pending |
| 201 Docker packaging | COMPLETE | Multi-stage, locked models, non-root, health and readiness, MC-OCR-001 fixed |
| 202 SMS investigation | PARTIALLY COMPLETE | 007B diagnostics; no new device run |
| 203 Genuine SMS formats | BLOCKED | No genuine examples |
| 204 Notification acceptance | NOT RUN | Needs the founder's device |
| 205 Production templates | BLOCKED | Stay empty (MC-AND-005) |
| 206 Signing | BLOCKED | No authorization; workflow documented |
| 207 Physical devices | NOT RUN | Founder |
| 208 Three-tier pricing | COMPLETE | Migration 0008; frozen prices |
| 209 Names and attribution | PARTIALLY COMPLETE | Names done; Kmoney code and email BLOCKED (MC-CFG-002) |
| 210 Bertemios discount display | COMPLETE | EN and AM exact text (attribution test, G-01/G-02) |
| 211 Dashboard finance | COMPLETE | Verified amounts; no double discount |
| 212 Kmoney email | COMPLETE | Name and title; reconciles with the dashboard; no Bertemios report |
| 213 Financial acceptance | COMPLETE | 945,000 / 50,000 / 895,000; edge cases |
| 214 Merchant details | COMPLETE | Production template only |
| 215 Receiving accounts | PARTIALLY COMPLETE | Guard fixed (MC-PAY-004); suffix format provisional |
| 216 Hardening | PARTIALLY COMPLETE | Controls kept; payer ownership and amount-exception policies open |
| 217 Campaign title | COMPLETE | `CAMPAIGN_TITLE` |
| 218 About | COMPLETE | Verbatim; ambiguities flagged (MC-ABOUT-001) |
| 219 Production text | COMPLETE | Test notice only on the test bot; "Demo account challenge" kept |
| 220 Support data model | COMPLETE | Migration 0009 |
| 221 Telegram support flow | COMPLETE (mock) | `support.test.ts` |
| 222 Support dashboard | COMPLETE | Seventh section, Classic design |
| 223 Roles | COMPLETE | Runtime and e2e |
| 224 Delivery reliability | COMPLETE (mock) | Outbox, idempotency, retries |
| 225 Support acceptance | PARTIALLY COMPLETE | Automated with mock Telegram; live two-account test NOT RUN; feature off by default |
| 226 Unified environment | COMPLETE (prepared) | Founder runbook §2; smoke on an isolated copy |
| 227 Telegram receipt acceptance | NOT RUN | Live Telegram needs the founder; mock covered |
| 228 Regression and security | COMPLETE | §K |
| 229 Deployment docs | COMPLETE | VPS runbook (purchased, unverified), compose override, production runbook; nothing deployed |
| 230 Founder guide | COMPLETE | `docs/runbooks/founder-acceptance-007c.md` |
| 231 Report | COMPLETE | This document |

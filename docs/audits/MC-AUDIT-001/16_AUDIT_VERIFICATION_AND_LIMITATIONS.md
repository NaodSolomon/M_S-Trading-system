# 16. Audit verification and limitations

## Baseline recorded

| Item | Value |
|---|---|
| Branch and commit | `work/mc-integration-006c` at `9bc8c6e`, as handed off |
| Working tree at start | Clean except untracked `.impeccable/`, `docs/evidence/mc-integration-006b.zip`, `docs/evidence/receipt-qa/synthetic.zip` (all pre-existing, owner's) |
| Operating system | Windows 11 Home 10.0.26300 |
| CPU and memory | Intel i7-12700H (14 cores, 20 threads); 15.7 GB, about 0.8 GB free at the start (other projects' containers were running and were not touched) |
| Node.js and npm | 22.19.0 and 11.11.1 |
| Docker | 29.10.1, Linux engine, 8 GB assigned |
| Dependencies | Installed, matching `package-lock.json`; versions in document 1 |
| Test infrastructure | vitest 5.1.2 on a SQLite stand-in for D1; Kotlin tests under Gradle (not run) |

## Commands run and results

| Command | Exit | Result |
|---|---|---|
| `npm run verify` (start of audit) | 0 | secrets scan OK; lint, type check, build OK; 26 test files passed, 1 skipped; **303 passed, 2 skipped, 0 failed** |
| `npm run verify` (end of audit, audit files present) | 0 | Same: 303 passed, 2 skipped, 0 failed; secrets scan 595 files |
| `npm run qa:fixtures` | 0 | 13 of 13 integrity checks; 20 of 20 hashes recomputed and matching; 19 eligible, 1 held |
| `node services/receipt-processor/acceptance.mjs --out <scratch> --fixtures <scratch>` | 0 | 32 cases: 14 exact, 9 safe fallback, 4 flagged, 5 rejected, 0 incorrect unflagged, 0 unexpected |
| `stage-profile.mjs` on the 19 eligible files (run twice; the second without other load is the one reported) | 0 | 19 traced; trace equals production in 19 of 19 |
| `stage-profile.mjs` on the 29 stored older fixtures | 0 | 29 traced; trace equals production in 29 of 29 |
| `ocr-experiments.mjs` on 12 new and 19 older screenshots | 0 | 12 variants each |
| `encode-cost.mjs` on 4 images | 0 | |
| `parser-probe.mjs` | 0 | 13 invented wordings |
| `capacity.mjs`: laptop 1 and 2 slots (screenshots), 1 slot (PDFs); container 2 CPU / 4 GB, 1 and 2 slots | 0 | |
| `npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts` | 0 | 12 of 12 reproductions (one expectation of mine was wrong on the first run and was corrected; the application behaviour was as described) |
| `npx eslint docs/audits` | 0 | Clean |

The financial-integrity, device, queue, poller and reader tests ran as part of `npm run verify`. The two skipped tests are the opt-in scale runs (`CAMPAIGN_SCALE`, `QUEUE_SCALE`).

**Baseline deviations:** none. Verify, fixture integrity and the 32-case distribution all match the previous handoff. Screenshot time measured here (median 8.6 s, maximum 11.0 s) agrees with the reported "about 9 s, slowest about 11 s".

## Not executed

| Test | Why | Does it matter? |
|---|---|---|
| Isolated Worker smoke test (`npm run smoke:local` against a separate instance) | No application file changed in this audit; it needs a Worker process started and stopped. Last result on this commit: 31 of 31 (previous handoff) | Low |
| Kotlin parser tests and Android builds | Android source unchanged since the last passing run; a Gradle build is heavy on a machine with under 1 GB free. The Android findings come from reading the code | Medium: the Android statements in document 7 are source-based |
| Emulator or physical-phone tests | Not authorized without the owner; no new behaviour to test | Existing release gate |
| Opt-in scale tests | Bounded-load instruction; they use a mocked reader and would not add to the measured numbers | Low |
| Live Telegram, real email, real SMS | Not authorized | Existing release gates |
| Any genuine CBE or telebirr receipt or SMS | None available: `private-evidence/payment-samples/` is empty | **High: the largest gap** |
| Any alternative OCR engine | Installation not authorized | By design |
| The target VPS | Not purchased | High for capacity conclusions |

## Unsuccessful or inconclusive experiments

- **JPEG hand-off to the OCR engine:** ten times faster to encode, but the recognised text differed from the PNG hand-off on 2 of 4 images. Not recommended without an accuracy run.
- **Grayscale and threshold:** neutral on the new set, harmful on the older one (15 complete reads down to 5).
- **2x upscale:** slower, no gain.
- **Cause of the two reference misreads:** consistent with large fonts at the production size (both read correctly at 0.75x and 0.5x), but two cases are not proof.
- **R01-dense payer digits:** not extracted; the precise rule was not isolated.

## What cannot be established with the available evidence

1. How well genuine CBE and telebirr receipts are recognised, in any layout.
2. Whether genuine receipts are sentences, label/value rows or both, and therefore how much the sentence-form defects matter in practice.
3. The real reference formats and whether the provisional rules fit them.
4. Whether any needed field appears in Amharic script.
5. Whether real Telegram compression of real photographs (of screens or paper) reduces accuracy. Only clean screenshots re-encoded locally were tested; no actual Telegram upload was made.
6. Speed and timeout margin on the target VPS.
7. Behaviour on photographed paper, skewed or low-light images, dark-mode screens, or very long screenshots.
8. Whether the genuine telebirr credit sender is "127", and the exact genuine SMS wording.
9. How a human reviewer actually decides, and therefore the real error rate of manual approval.
10. D1 behaviour under production latency and limits (tests run on SQLite in process).

## Method limits

- Fictional and synthetic inputs only. Clean, single-size, few templates.
- The laptop is not the VPS; the container run limits CPU count and memory but uses the same fast cores.
- Capacity for bursts is arithmetic from measured per-job times, not a load test.
- Android findings are from source reading.
- Line numbers refer to commit `9bc8c6e`.
- The diagnostic trace re-implements the reader's steps to time them. It was checked field-for-field against the production reader on every file; it is still a copy and must be updated if the reader changes.

## Production source tree

Compared with the baseline at the end of the audit: `git status` shows no modified tracked file. The only additions are `docs/audits/MC-AUDIT-001/` and `docs/evidence/mc-audit-001/`. No migration, configuration, application, test or script file was changed, and no dependency was installed. Instrumentation lives only in `docs/audits/MC-AUDIT-001/diagnostics/`; `npm test` does not pick it up (its tests use the suffix `.audit.ts` and their own config).

Restricted outputs (raw OCR text, per-file traces with truth-based scoring) are in `private-qa/ms-trading-v3/audit-results/`, which is git-ignored. The committed evidence carries opaque ids, timings, field names and right/wrong flags only.

Stopped at the end: nothing was left running. The containers visible in Docker belong to other projects and were not touched. The three earlier receipt-processor test images were left as they were.

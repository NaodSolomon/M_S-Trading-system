# Evidence index: MC-OVERNIGHT-002 (2026-12-13)

Everything here is synthetic: generated receipts, mock Telegram, mock email, the Android emulator and local Workers. There is no real customer data, receipt, credential, live Telegram result, physical-phone result or genuine-provider result.

| Area | Files |
|---|---|
| Android redesign (WO-081, MC-AND-004) | `android/` (before/after screenshots, disconnected state, settings, keyboard, font 1.3, small screen; `android/README.md` with logs and APK hashes) |
| Dashboard redesign (WO-082/083) | `dashboard/before/`, `dashboard/after/` (6 pages × 1440, 768, 390, 360 px), `dashboard/viewport-check.json` (48 captures, 8 widths, no overflow), `dashboard/keyboard-check.txt` |
| Test reliability (WO-085, MC-TEST-001) | `mc-test-001-investigation.md`, `mc-test-001-run1.txt` … `run5.txt` |
| Receipt load and resources (WO-087) | `processor-load.md`, `processor-load.json`, `processor-load-1core.json` |
| Processor recovery (WO-088) | `processor-recovery.md` |
| Scheduled reporting (WO-089, MC-REPORT-001) | `reporting-verification.md`, `analytics-and-report-check.json` (267 analytics + 15 report checks), `smoke-isolated-8796.txt` |
| Security review (WO-093) | `security-findings.md` |
| Final verification (WO-095) | `verify-final.txt` (`npm run verify`), `smoke-isolated-8796-final.txt` (31/31) |

Telegram wording changes are covered by automated tests and the regenerated catalogues in `docs/localization/`; email transport results are in the test suite (`tests/`), not separate files.

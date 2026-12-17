# 033 evidence

This folder holds evidence from a local workstation only. All customers, SMS and receipts are fictional, and CBE, Telegram, Mistral and Gmail were mocked. None of it is a live CBE, Cloudflare, VPS or real-phone result.

| Folder | What | Work-order items |
|---|---|---|
| `01-mode-switch/` | Owner switch: Manual in effect, Automatic requested but not ready, validation pending, reviewer sees status only | 11 (switch screenshots) |
| `02-fallback/` | Access-refused fallback, then the owner confirmation dialogs and the result | 12 (automatic fallback) |
| `03-dedicated-workspace/` | Queue, case open (desktop, 390 px, Midnight), Back to queue | 13 |
| `04-expired-sms/` | "Text expired" label | 14 |
| `05-exact-sms-lookup/` | Exact SMS ID: used, expired text, not found, invalid | 15 |
| `06-measurements/` | `SUMMARY.md` (all tables). Raw data: `cbe-browser-cold-warm.json`, `cbe-browser-concurrency-bench.json`, `enrollment-lookup-index.json`, `load-033/results.json` + `.csv`, `load-033-run.txt` | 4–9 (before/after, mixed, CPU/memory, lifecycle, queue) |
| `07-session-expiry/` | Warning 15 min before the end, then signed out | 16 |
| `08-browsers/` | Dashboard suites in Firefox and WebKit, 18/18 each (Chromium runs in verify) | 17 |
| `09-verify-tail.txt` | Last lines of the full `npm run verify` | 3 |
| `screenshots-033.json` | Index of the screenshots | |

The other deliverables are in the report: the completion matrix, diagnostics, bilingual preservation and the demo command (`docs/reports/MC-PAYMENT-PERFORMANCE-FINALIZATION-033.md`). The acceptance checklist, deployment steps and rollback are in the runbook (`docs/runbooks/payment-performance-finalization-033.md`).

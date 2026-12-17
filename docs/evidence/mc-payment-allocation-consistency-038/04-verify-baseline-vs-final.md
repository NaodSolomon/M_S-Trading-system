# Verification counts (npm run verify: secrets, l10n, lint, typecheck, tests, Worker dry-run build)

## Baseline 6f59c9d (clean tree, before any 038 change)
         × 033G: an open case has the page to itself; Back to queue keeps the queue position, asks before discarding typed input, and 100+ cases stay usable 2951ms
    ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
     Test Files  1 failed | 93 passed | 1 skipped (95)
          Tests  1 failed | 1399 passed | 2 skipped (1402)
    exit 1: the one failure is tests/e2e/support-desk-032.test.ts 033G (browser scroll). It passed 12/12 twice when run alone, so it is load-flaky and unrelated to payments.

## Final e337995
     Test Files  95 passed | 1 skipped (96)
          Tests  1417 passed | 2 skipped (1419)
    Total Upload: 1461.86 KiB / gzip: 324.55 KiB
    --dry-run: exiting now.
    exit 0

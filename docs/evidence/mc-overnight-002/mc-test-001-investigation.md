# MC-TEST-001 investigation (2026-12-13)

## Symptom
`tests/integration/telegram-bridge.test.ts`, first test, sometimes hit its 30 s timeout in full-suite runs (2 of 4 runs in 005B). Alone it passed.

## Root cause (established)
The last part of the test restarts the bridge, waits until "the bridge has polled offset 14 twice", sends `--stop`, then waits for the restarted bridge to exit.

The wait condition was already true **before** the restart: the first bridge polls offset 14 every ~200 ms, so `s.offsets` already held several 14s. The test therefore ran `--stop` immediately. If the restarted bridge had not yet created its lock file, `--stop` printed "No bridge is running" and wrote no stop file. The restarted bridge then ran forever, so `await again.exit` hung until the 30 s test timeout. Whether the restart won the race depended on process start-up speed, which is why it failed more under full-suite CPU load.

Probe (instrumented copy of the test, run alone, then deleted):

```
polls at offset 14 before the restart: 5
--stop said: No bridge is running.
restarted bridge output at that moment: ""
restarted bridge still running 3 s later: true
```

A second, smaller defect in the bridge itself: on start it removed any stop file **after** writing its lock. A `--stop` issued in the moment between those two steps was wiped and lost.

## Fix
- Test: record how many polls happened before the restart, then wait until the restarted bridge prints `bridge up` **and** makes a new poll; assert all new polls resume at offset 14. No timeout was increased.
- `scripts/telegram-bridge.mjs`: clear a stale stop file only after confirming no live bridge holds the lock, and before writing the lock. A refused second instance no longer touches a real stop request.

## Result
Five consecutive full-suite runs after the fix: 208/208 each (`mc-test-001-run1.txt` … `run5.txt`, durations 18.7–23.2 s). Earlier failing log: `docs/evidence/mc-integration-005b/vitest-run3.txt`.

Symptom (2) of MC-TEST-001 ("Vitest failed to find the runner", seen once in 005A) did not recur and its cause is still not established.

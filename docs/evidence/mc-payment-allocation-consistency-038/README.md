# MC-038 evidence

All of this was produced locally: in-memory SQLite through the project's D1 test shim, a mock Telegram and fictional references. Nothing here comes from staging, a phone, Telegram, a bank or Mistral.

| File | What it shows |
|---|---|
| `01-baseline-failing-regression.txt` | The three MC-038A regression tests run against unmodified `6f59c9d`. All three fail. Test 1 (the incident A shape) shows the approved claim also got a `claim_auto_rejected` audit row, a queued customer notice that was actually sent ("We could not verify your payment details…"), and an admin alert. |
| `02-full-038-suite-on-baseline-source.txt` | All 17 MC-038 tests run with the baseline Worker source and the new tests. The 7 concurrency tests fail. The 10 underpayment and genuine-failure tests pass, so underpayment rejection was already correct. |
| `03-full-038-suite-after-fix.txt` | The same 17 tests with the fix: all pass. |
| `04-verify-baseline-vs-final.md` | Full `npm run verify` counts before and after. |

The barrier technique (in `tests/e2e/allocation-consistency-038.test.ts`, `paused()`) wraps the shared database. The first statement matching a pattern blocks until it is released. One operation is held at an exact point, for example just before its allocation batch or just before it reads the credit. The other operation then runs to completion, and the held one resumes with its stale view. The interleaving is the same on every run; it does not depend on timing.

What this does **not** prove: the behaviour of remote Cloudflare D1 under real concurrent Worker requests. The fix relies on one documented D1 property: a `batch()` runs as a single transaction, and D1 serializes writes. The local shim models a batch the same way (BEGIN…COMMIT on one SQLite connection).

# Processor health and readiness (WO-121)

`GET http://127.0.0.1:8790/health` (loopback only): always **200** while the process runs (liveness; the container HEALTHCHECK uses it, so a recoverable Worker outage never marks the container unhealthy or restarts it).
`GET http://127.0.0.1:8790/ready`: **200** when `ready`, **503** otherwise.

Body (both): `ok` (kept for existing tooling), `alive`, `ready`, `status`, `busy`, `startedAt`, `lastPollOk`, `consecutiveFailures`, `lastFailureCategory`, `nextRetryAt`, `processed`, `failed`.

| status | meaning | ready |
|---|---|---|
| starting | before the first poll | false |
| operational | last poll worked | true |
| busy | a job is being read | true |
| reconnecting | 1-14 failed polls in a row (retry every 4 s) | false |
| disconnected | 15+ failed polls in a row (about 1 min) | false |
| configuration_error | token rejected (401/403); not polling; stays up | false |
| stopping | shutdown in progress | false |

`lastFailureCategory`: worker_unreachable, timeout, server_error, rate_limited, routes_off, http_error, auth_rejected. No token, lease, job id, reference, amount or provider response is included (test "health carries no token, lease, reference or amount").

Tests: `tests/unit/receipt-poller.test.ts` ("health: reconnecting -> disconnected ... busy ... operational", "invalid token without --once"). Real container: `container/run-unreachable.txt` (status `reconnecting`, `/ready` 503, 0 restarts).

Note for the OVH runbook: the cron heartbeat in `docs/runbooks/ovhcloud-vps-deployment.md` checks `lastPollOk` age; it still works. `/ready` is the simpler alternative.

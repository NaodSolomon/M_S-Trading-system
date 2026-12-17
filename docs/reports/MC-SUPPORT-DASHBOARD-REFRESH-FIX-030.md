# MC-SUPPORT-DASHBOARD-REFRESH-FIX-030: the Support desk keeps the reviewer's workspace

**Branch:** `fix/mc-support-dashboard-refresh-030`, on top of 029 (`df4d797`). Only the Worker's dashboard changed.

## Cause

The Support page polls every 3 seconds.
- When anything in the state changed, it rebuilt its table and threw away an SMS text the reviewer had opened. A merchant phone's heartbeat or a reservation expiring is enough.
- The workspace form itself was never rebuilt, so typing survived.
- But the workspace never learned that its case had been taken, verified or used up by another reviewer. Only the server refused.

## Fix (page only, plus one field)

- **Open SMS text stays open** across refreshes, as long as that SMS is still listed and its text still exists. A "Hide" button closes it.
  - When the text passes the 30-day limit, the next refresh removes it from the page.
  - Nothing is cached beyond what is on screen.
- **Focus returns** to the button the reviewer was on after a refresh. Search text, filters and form inputs are never rebuilt.
- **Live workspace status**, updated on each refresh:
  - **Case verified, decided or removed:** a banner shows, and all its buttons are disabled.
  - **Case held by another reviewer:** a banner shows, and only "Take" and the owner's "Free case" stay usable.
  - **The SMS entered is used, disputed or reserved by someone else:** "Verify" is disabled, but decisions stay available. Suggested SMS rows show their current state.
- **`/dashboard/api/me` now also returns `actor`** (`tg:<own Telegram id>`), so the page can tell its own lease from someone else's. The same user already knew this id.
- The official receipt link already opened in a new tab (`target=_blank`, `noopener`); now tested.

The server still checks every action: lease, SMS availability, amounts, retention. A stale page can't approve anything.
- Payment rules, the Android app, the receipt processor, pricing and commissions are unchanged.

## Tests

`tests/e2e/support-desk-refresh-030.test.ts` runs the real dashboard page in headless Chromium against the in-process Worker. The setup:
- the page's 3-second timer is advanced with Playwright's clock;
- every poll is forced to a full answer, so the page re-renders every time (the worst case).

| Required test | Result |
|---|---|
| Open an SMS, 10 refresh cycles | Still open |
| Workspace open for 30 s of refreshes (10 cycles), typing in progress | Reference and note kept, focus kept |
| Enter verification details while updates continue | Kept |
| A new SMS arrives while another is open | 2 rows, the open one still open |
| Change a filter and search while the list refreshes | Kept, focus kept |
| Two reviewers on one case | The other's lease shows; actions disabled until released |
| An already used SMS | "Verify" disabled on the page; the server refuses a second verify |
| Expired SMS text | Removed from the page on the next refresh |
| Temporary polling failure | Error banner, nothing closed; cleared on the next good poll |
| Approval and invitation from the page | 1 allocation, 1 entitlement, 1 commission, 1 invitation |
| Case verified by another reviewer while open | "No longer open" shown, every action disabled |

- The 3 new tests fail on the old page.
- `npm run verify`: **1,300 passed, 2 known skips, 0 failed** (1,297 plus the 3 new tests). Lint, typecheck and the Worker dry run passed.
- One existing test changed: the exact `/dashboard/api/me` answer in `tests/e2e/support.test.ts` now includes `actor`.
- The new tests skip like the CBE browser tests if Chromium for playwright-core is missing. Here they ran.

## Deployment (Worker only; no migration, no new variable)

```powershell
$Stg = "C:\Users\naods\Documents\Projects\Masterclass-enrollment-cloud-staging"
$B   = "fix/mc-support-dashboard-refresh-030"
$CFG = "wrangler.staging.round2.jsonc"
cd "$Stg\apps\worker"
npx wrangler deployments list --config $CFG     # note the current version id as $Prev
git -C $Stg status --short                      # must print nothing
git -C $Stg merge --ff-only $B
git -C $Stg diff --name-only HEAD@{1} HEAD -- apps/worker/migrations   # must print nothing
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-030
npx wrangler deploy --config $CFG
```

**Check:**
1. Reload the dashboard and open Support › Merchant SMS.
2. Open an SMS and wait 30 seconds: it stays open.
3. Open a case in a second browser as another reviewer and take it: the first browser shows "Another reviewer holds this case".

**Rollback:** `npx wrangler rollback $Prev --config $CFG`.

# MC-SUPPORT-DASHBOARD-SCROLL-FIX-030B: scroll positions survive the 3-second refresh

**Branch:** `fix/mc-support-dashboard-scroll-030b`, on top of 030 (`ec773dc`). Only the dashboard page changed; no server, database or payment change.

## Cause

Each refresh that brought new data rebuilt the list. Scrolling was lost in three places:

| Scroll | Why it reset |
|---|---|
| A table's side-scroll (every table sits in a `.table-wrap`, `overflow-x:auto`) | The new wrapper starts at 0 |
| An open SMS text (`.smstext`, `max-height: 14rem`) | Its box is moved into the new table, and the browser resets the scroll of a moved element |
| The page itself | When rows are added above the view, the content under the reviewer shifts |

Focus restoration already used `preventScroll: true`, and the tests confirm it doesn't scroll.

The other scroll areas on the dashboard are the side navigation and the support-ticket lists. Refreshes don't rebuild them, so they were never affected.

## Fix

One `keepScroll(root, render)` wrapper around every refresh render of the Support desk:
- the 3-second desk state;
- the 1-second status strip;
- the customer list.

The render is a single synchronous step:
- **Just before it:** the page reads the window position, every scrolled table and SMS text, and the first visible row.
- **Before the next paint:** it puts them back. The first visible row is matched by its id, so rows added above it don't move it on screen.

Positions are read when the answer is rendered, not when the request was sent. A reviewer who scrolled during the request keeps their new position.

What stays the same:
- Rows now carry an id (`data-row`).
- The DOM is still rebuilt each time; the scroll containers are restored rather than kept.
- Tabs, filters, search, the open SMS, the workspace form, the live lock status, used/expired SMS protection and the server checks are unchanged from 030.

## Browser tests (real page, headless Chromium, `tests/e2e/support-desk-refresh-030.test.ts`)

Every poll is forced to a full answer (the page re-renders every 3 s).

| Required test | Desktop 1280×720 | Narrow 390×740 |
|---|---|---|
| Page scrolled halfway, 10 refreshes | unchanged | unchanged |
| SMS list side-scroll, 30 s | unchanged (only 7 px of overflow on desktop) | unchanged (90 px) |
| Long open SMS text scrolled 150 px, 10 refreshes | unchanged | unchanged |
| A new SMS arrives while scrolled partway | Visible row stays within 1 px | Same |
| A focused button above the view, 2 refreshes | No scroll, focus kept | Same |
| Manual wheel scroll, then 2 refreshes | Responds; the new position is kept | Same |
| Customer list: page and side-scroll, 10 refreshes | — | unchanged |
| Verification workspace scrolled to the form, 10 refreshes | — | unchanged, typing kept |

- The 3 new tests fail on the 030 page: open SMS text 150 → 0 px, side-scroll 120 → 0 px. That reproduces the staging finding.
- `npm run verify`: **1,303 passed, 2 known skips, 0 failed** (1,300 plus the 3 new tests). The Worker dry run passed.
- On the first full run, one unrelated test (`receipt-benchmark`, which starts a child process) timed out at 5 s. It passed alone and on the second full run. The browser tests add CPU load to the parallel suite, so that test can be flaky on a busy machine.

## Deployment (Worker only)

From the staging worktree's `apps\worker`:

```powershell
$CFG = "wrangler.staging.round2.jsonc"
npx wrangler deployments list --config $CFG      # note the current version as $Prev
git -C ..\.. status --short                      # must print nothing
git -C ..\.. merge --ff-only fix/mc-support-dashboard-scroll-030b
npx wrangler deploy --config $CFG --dry-run --outdir ..\..\dist\worker-staging-030b
npx wrangler deploy --config $CFG
```

**Check:**
1. Reload Support › Merchant SMS.
2. Scroll down the page and inside an open SMS.
3. Wait 30 seconds: nothing moves.

**Rollback:** `npx wrangler rollback $Prev --config $CFG`.

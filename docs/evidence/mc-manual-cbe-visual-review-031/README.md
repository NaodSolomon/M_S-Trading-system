# MS Trading · Manual CBE verification · Visual review 031

Baseline: `fix/mc-support-dashboard-scroll-030b` @ `a54db59` (includes the 030 refresh and 030B scroll fixes). No application code was changed.

Everything here is FICTIONAL. It comes from a local in-memory demo world, driven by the real application code:

- **Dashboard screenshots** are the real dashboard page in headless Chromium.
- **Customer journeys** come from the real bot handlers, with mock Telegram and mocked Mistral receipt reading. They are **local transcript previews**, not Telegram screenshots.

Nothing was sent to Telegram, Mistral, CBE, Gmail, staging or production.

| Folder | Contents |
|---|---|
| 01-customer-english, 02-customer-amharic | Customer transcript previews T-C01 … T-C15 (PNG) |
| 03-dashboard-desktop | Support dashboard at 1440 × 900 (D01–D28; full-page and “message-at-top” variants) |
| 04-dashboard-mobile | Support dashboard at 390 × 844 |
| 05-live-interaction-recordings | R01 live-refresh recording (WebM; open in Chrome, Edge or VLC) and its checked observations |
| 06-scenario-transcripts | The same transcripts as HTML (text is selectable) |
| 07-review-documents | PDF walkthrough, coverage matrix (md/csv), screenshot index, scenario facts, demo dataset (SQLite + seed source) |

Start with `07-review-documents/coverage-matrix.md`: it lists every scenario, its result and the observed UI/UX defects D1–D7.

## Explore the populated dashboard yourself

From `C:\Users\naods\Documents\Projects\Masterclass-enrollment-012`:

```powershell
npm run demo:031          # seeds the fictional dataset in memory and serves it
```

1. Open http://localhost:8031/ and choose who to sign in as: OWNER, REV1, REV2, REV3, SUPPORT or VIEWER.
2. Press **Sign in**. Use a separate private window for each person when you compare two reviewers.
3. **Reset:** stop it with Ctrl+C and run it again. The data lives only in memory, so every start gives the same fresh dataset.
4. **Port:** to use another one, set `$env:DEMO_PORT = 8032` first.

The English decision cases (C06, C08–C13) are left open, so you can verify or reject them in the browser. Customer notices go to mock Telegram only.

## Regenerate this package

```powershell
npm run evidence:031      # about 2–3 minutes; rewrites this folder
```

To zip it again:

```powershell
Compress-Archive -Path docs\evidence\mc-manual-cbe-visual-review-031\* -DestinationPath docs\evidence\MS-Trading-Manual-CBE-Visual-Review-031.zip -Force
```

`07-review-documents/demo-dataset/demo-031.sqlite` is a copy of the demo database after capture; open it with any SQLite browser. The dataset is built by `tests/evidence/manual-cbe-031/seed.ts` (copied here as `seed.ts.txt`).

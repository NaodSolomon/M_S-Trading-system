# Support dashboard final stability (032): visual evidence

All of this comes from the **real** dashboard page and the **real** bot handlers, run on this PC. Everything else is local and fictional:
- the data is fictional and held in memory (the 031 demo world, with the 032 additions in `tests/evidence/support-desk-032/seed032.ts`);
- Telegram is a mock;
- Mistral is mocked;
- there was no network access.

Nothing here comes from staging or production, and no real customer, merchant or payment appears.

| Folder | Contents |
|---|---|
| `01-before-after` | 031 screenshots (before) beside 032 screenshots (after), for the same views |
| `02-dashboard-desktop` | 1440 × 900, A01–A20 |
| `03-dashboard-mobile` | 390 × 844 |
| `04-live-interaction-recording` | WebM recording, plus what the page showed at each step |
| `05-transcripts` | **Mocked local transcripts** of the changed customer messages in EN and AM. These are not Telegram screenshots |
| `06-performance` | Local measurements against the 030B page. These are not Cloudflare numbers |
| `07-review-documents` | Screenshot index, coverage matrix, PDF walkthrough, capture facts |

To regenerate everything (about 5 minutes):

```powershell
npm run evidence:032
```

To explore the same world in a browser:

```powershell
npm run demo:032
```

Then open http://localhost:8032, choose owner, rev1, rev2, rev3, support or viewer, and press Ctrl+C to stop.

The deployment steps, the support guide and the acceptance checklist are in `docs/runbooks/support-dashboard-final-stability-032.md`.

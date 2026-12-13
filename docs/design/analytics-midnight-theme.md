# Analytics dashboard: Classic and Midnight themes (WO-104/105)

## What changed

- **Classic** is the dashboard the owner approved. It is the default and is unchanged except for a two-button **Classic | Midnight** switch at the top right of every page.
- **Midnight** is a dark theme. Same page, same script, same API calls, same numbers: only colours change (`html[data-theme=midnight]` overrides the CSS variables, plus a few rules for parts that had fixed colours). There is no second dashboard and no duplicated logic.
- The choice is saved in the browser (`localStorage` key `ms-dashboard-theme`). A one-line script in the page head (`/dashboard/theme.js`) applies it before the first paint, so a Midnight user never sees a white flash. If the browser blocks storage, the switch still works for that page.
- Code: `apps/worker/src/dashboard/page.ts` (CSS and switch), `apps/worker/src/dashboard/index.ts` (route). Test: `tests/e2e/dashboard-auth.test.ts` "WO-104".

## Where the palette comes from

The supplied reference image was used for **composition only**: a dark sidebar, layered cards on a darker page, one large hero figure and dense card rows. Its cyan, turquoise and violet colours, its name and its figures were **not** used.

The M_S Trading mark is monochrome (black on transparent; `assets/branding/brand-info.md` names no colours). Midnight therefore stays neutral: graphite surfaces and off-white text, with one warm accent, **brass/gold**. It is distinct from the reference palette and from the emerald, amber and red status colours.

These are provisional colours, like Classic's: not the client's final brand.

### Logo in Midnight: missing asset

No dark-mode (white or light) M_S Trading logo was supplied. The black logo cannot be shown on a dark sidebar without a white tile, so Midnight shows a temporary **"M_S" text mark** in a thin gold frame. The logo has not been redrawn or recoloured. **Needed from the owner/client:** a licensed light version of the logo (SVG or PNG on transparent). This is the same release item as MC-BRAND-001 (watermarked logo).

## Midnight tokens

| Token | Value | Use | Contrast on card `#14171c` |
|---|---|---|---|
| `--bg` | `#0b0d10` | page background | — |
| `--card` | `#14171c` | cards, tables, inputs | — |
| `--raise` | `#1b1f26` | table headers, current nav item | — |
| `--navy` (sidebar) | `#0f1216` | sidebar | — |
| `--line` / `--line2` | `#262b33` / `#343a44` | borders, chart baseline | — |
| `--ink` | `#e9ebee` | main text, figures | 15.0:1 |
| `--ink2` | `#c3c8d0` | secondary text | 10.7:1 |
| `--muted` | `#8f97a3` | labels, hints, axis text | 6.1:1 (5.3:1 on `--track`) |
| `--gold` | `#d6ac55` | buttons, links, current page, focus ring, hero figure | 8.5:1; button text `#15120a` on gold 8.8:1 |
| `--accent` (chart series) | `#c0923a` | the single series in every chart, bar fills | 6.3:1 |
| `--ok` / `--okbg` | `#4cc38a` / `#17261f` | status: good | 8.1:1 (7.1:1 on its own background) |
| `--warn` / `--warnbg` | `#e3a948` / `#2a2214` | status: warning, synthetic banner | 8.6:1 (7.5:1) |
| `--bad` / `--badbg` | `#f2817a` / `#2d1b1a` | status: error | 7.0:1 (6.4:1) |

All text pairs meet WCAG AA (4.5:1), and most meet AAA (7:1).

**Chart series colour.** `#c0923a` was checked with the dataviz palette validator against the dark card surface: lightness inside the dark band (OKLCH L 0.48–0.70), chroma above the floor, contrast ≥ 3:1. The first candidate, `#d6ac55`, was too light for a chart mark (L 0.765) and is used only for UI accents. Each chart has one series, so no colour is needed to tell series apart. Every chart keeps its table view, and status colours are never used as series colours in Midnight.

## Rules kept from Classic

- No sparklines, growth arrows or comparison percentages. Every figure comes from the server; nothing is invented.
- The six pages (Overview, Marketing, Enrollment funnel, Financial, Operations, Influencer reports) and their content are shared by both themes. That includes the three active sources with pending and legacy records shown separately, verified revenue kept apart from pending claims and unmatched credits, and no ad-spend or ROI figures.
- Keyboard: the switch is two native buttons with `aria-pressed`. The focus ring is gold in Midnight and blue in Classic.

## Responsive and visual check (WO-105)

Run on the isolated demo copy (port 8798, synthetic data) in headless Microsoft Edge, both themes, at 360, 375, 390, 412, 768, 1024, 1440 and 1920 px.

- **Overflow:** all 6 pages measured at every width. Horizontal overflow was **0 px in all 48 checks per theme**.
- **Console errors:** none.
- **Captures:** a viewport capture of Overview at every width, and full-page captures of all six pages at 1440 and 390 px.
- **Evidence:** `docs/evidence/mc-integration-006a/dashboard-midnight/` and `dashboard-classic/` (`overflow-report.json` in each).

This is browser emulation, **not** acceptance on a physical Android phone or iPhone.

One automation note: in this headless Edge, Playwright's click on the sign-in button never fired, while curl and a programmatic form submit both signed in within 0.6 s. The captures therefore submit the form programmatically. The sign-in page itself was checked in screenshots (`docs/evidence/mc-integration-006a/authentication/signin-*.png`). A real-browser click is part of the morning checklist.

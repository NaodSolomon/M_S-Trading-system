# Masterclass About content

The bot shows the About text for `/about`, `/masterclass` and the **About the Masterclass** button. It uses the language the customer chose in the bot, not the Telegram app's language.

| File | What it is | Status |
|---|---|---|
| `about.am.txt` | Original client-provided Amharic master copy | In use. Same bytes as the 007C file `docs/content/masterclass-about.txt` (moved, not edited) |
| `about.en.txt` | Founder-approved English master copy | **Not supplied yet: blocked.** Until it exists, English customers see the Amharic master copy, as before (decision D-74) |

## Rules

- Each file is used exactly as written: wording, spelling, emoji, line breaks and promotional claims. Nothing is summarized, translated or corrected.
- The first line is the title, shown in bold. The rest follows as written.
- Save as UTF-8. The generator refuses an empty file or one containing U+FFFD (a sign it was saved in the wrong encoding).
- Long texts are fine. The bot splits them into several messages at blank lines, in order, and puts the buttons under the last message. Nothing is cut off.

## Adding or changing a master copy

```powershell
# 1. Save the founder-approved file as UTF-8:
#    docs\content\masterclass\about.en.txt
# 2. Rebuild the bundled copy and run the checks:
node scripts/about-content.mjs
npm run verify
```

`tests/unit/about-content.test.ts` fails if a document and the bundled `apps/worker/src/telegram/about.ts` differ. Open questions about the copy's commercial wording are in `docs/decisions/TELEGRAM-FINAL-001-founder-decisions.md`.

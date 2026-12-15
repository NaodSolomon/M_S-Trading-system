# MC-TELEGRAM-FINAL-001 — Founder decision register

These are open questions about the Telegram conversation, the About copy and pricing. The founder needs to decide them; none was decided in development. Where a question is open, the bot keeps the existing safe behaviour.

Status values: **OPEN** (founder decision needed), **INTERIM** (a development default is in place until the founder decides), **BLOCKED** (an input is missing).

## A. About content (TG-WO-001..004)

| ID | Question | Evidence | Interim behaviour | Status |
|---|---|---|---|---|
| CD-01 | **English About master copy is missing.** The package asks for "the exact English text supplied by the founder". No such text exists in the repository, the earlier worktrees, Downloads, the Desktop or the handoff pack. The latest English conversation review still has a `{course_description}` placeholder. | Searched for "Elite Circle" across all of them. Only Amharic sources exist. | English customers see the Amharic master copy, unchanged from staging (D-74). Nothing was translated or invented. Save the text as `docs/content/masterclass/about.en.txt` and run `node scripts/about-content.mjs`. | BLOCKED |
| CD-02 | **Which Amharic copy is the master?** Two versions exist. `Downloads\MS_Trading_About_Source.txt` (14 Dec 22:58) is the original. The repository copy is the version the founder placed for 007C. They differ in three places: (1) the title starts with "✨" in the repository copy only; (2) line 18 reads "ትቀላቀላላችሁ" and "ትቀላቀላላቹ" (doubled ላ) in the repository copy, against "ትቀላቀላችሁ" and "ትቀላቀላቹ" in the original; (3) a trailing newline. | `diff` of the two files | The repository copy (D-74, on staging today) is used. The doubled ላ looks like a typo but has not been corrected. | OPEN |
| CD-03 | **English schedule notation.** The Amharic copy gives the time in Ethiopian clock notation ("ከምሽቱ 1:00 - 2:00", which is 7–8 pm in international time). The English copy must state which notation it uses. | `about.am.txt`, Schedule section | Not applicable until the English copy exists. | OPEN |
| CD-04 | **Amharic numerical units.** "100,000ሺህ", "500,000 ሺህ" and "600,000 ሺህ" literally read "100,000 thousand". | 007C report §G item 1 (MC-ABOUT-001) | Shown as written. | OPEN |
| CD-05 | **Conditional prize terms.** 600,000–1,000,000 Birr, an iPhone 18 Pro Max and a laptop are all conditional on "activity", with no stated rules, eligibility, judging or timing. | 007C §G item 2 | Shown as written. | OPEN |
| CD-06 | **Copy trading representation.** "250$ ወደ 30,000$" can read as a promised trading return. | 007C §G item 3 | Shown as written. | OPEN |
| CD-07 | **Grade 12 discount procedure.** No amount is defined. Customers would send school documents to `@M_STRADING_MASTERCLASS`, which raises privacy and retention questions. The discount is not automated (D-74). That username is not used as the bot's general support contact. | 007C §G item 7 | Support referral only. `SUPPORT_CONTACT` stays a separate setting. | OPEN |
| CD-08 | **Other copy consistency.** "Few days only" against a 14-day campaign; "3–5 consecutive days" against "2 days a week"; references to "the introduction above" and "the video" that the bot does not show; a sentence that ends mid-way about a "large discount" shown to customers paying the full 3,300 ETB. | 007C §G items 4–6 | Shown as written. | OPEN |

## B. Pricing (section 14 of the package; no change made)

| ID | Question | Current implementation | Status |
|---|---|---|---|
| CD-09 | Final commercial prices. Kmoney (affiliate link) 3,000 ETB; direct M_S Trading 3,300 ETB; **Bertemios: 3,000 ETB in the historical 005B specification, 3,150 ETB in the current campaign** (migration 0008, founder 007C decision). | Server-side `priceOf`: 3,000 / 3,300 / 3,150. Prices are fixed at registration and never recomputed. | OPEN (founder approval) |

## C. Conversation and presentation

| ID | Question | Interim behaviour | Status |
|---|---|---|---|
| CD-10 | Wording of the four new customer messages: P-TG-01..03 (status of an unfinished payment step) and P-TG-04 (restricted-demonstration disclosure), English and Amharic. | In use, marked **PROPOSED** in the catalogue (`approved: false`). See `docs/localization/telegram-final-001-change-register.md`. | OPEN |
| CD-11 | Amharic descriptions for the three customer commands in the Telegram menu. | Proposed in `scripts/telegram-commands.json` with `am_approved: false`, so they are **not registered**. English is shown to every Telegram client. | OPEN |
| CD-12 | Production support contact (`SUPPORT_CONTACT`) and whether support tickets (`SUPPORT_TICKETS_ENABLED`) are used in production. | Not configured: customers get EN-42 ("contact M_S Trading through the official channel where you found this masterclass"). | OPEN (release dependency) |
| CD-13 | Whether the restricted client demonstration should use `PRESENTATION_MODE=demo` or keep the internal QA notice. | Default `qa` (unchanged from staging). | OPEN |

## D. Decisions made in development without explicit founder authorization

Each one keeps existing behaviour or the safer option, and each can be reversed.

| ID | Decision | Why | How to reverse |
|---|---|---|---|
| DD-01 | English About falls back to the Amharic master copy, not to EN-40 "Course details will be shared by M_S Trading". | Keeps the staging behaviour the founder accepted (D-74). | Supply `about.en.txt`, or ask for the EN-40 fallback. |
| DD-02 | The repository Amharic copy (with "✨" and the doubled ላ) stays the master, not the original Downloads file. | It is the version the founder placed and accepted (D-74), and it is what staging serves today. | Replace `about.am.txt` with the chosen text and regenerate. |
| DD-03 | `/about` and `/masterclass` from a user with no saved language show the language picker first, then the About text. | Package: "use the customer's saved application language". Before this change, such users got the English-context page. | Code change in `customer.ts` `about()`. |
| DD-04 | An enrolled customer sees **My Enrollment** under the About text, not **Register Now**. | Register Now would only lead back to their status. | Code change in `customer.ts` `about()`. |
| DD-05 | `/status` with an unfinished payment step shows a status message with Continue/Cancel. It does not reopen the step itself. | Package: "avoid unnecessary mutations when checking status". Continue reopens it on request. | Code change in `stepStatusView`. |
| DD-06 | The twelve "private-group invitation scenarios" in the checklist are the twelve invitation properties listed in package §15. | No earlier enumerated list was found in the repository or the handoff pack. | Replace them with the founder's list if one exists. |
| DD-07 | No shared register (`docs/registers/*`, `docs/decisions/REGISTER.md`) was edited. This register and the change register are separate files. | The unaccepted 007D-B..007F branches append to those same files. Separate files avoid merge conflicts when the batches are integrated. | Copy the rows into the shared registers when integrating. |

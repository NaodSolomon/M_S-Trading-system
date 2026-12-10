# GitHub and local repository setup

## Proposed repository
`adulis-masterclass-enrollment` — private, independent from the Exness Telegram bot and core Adulis repositories. Prefer a client-approved owner (your organization or client account, according to the contract). Do not copy another client's secrets or records. Reuse generic patterns only where you own or have permission to reuse them.

This starter is planning-only: no dependencies installed, no working bot, no Android build, no CI configured, no remote repository or hosting created. Empty `.gitkeep` directories establish the intended layout; WO-01 creates and verifies tooling.

## 1. Extract and inspect (Windows PowerShell)
Save the ZIP, extract it to a new directory such as `C:\Projects\adulis-masterclass-enrollment`. The ZIP has files at its root, so extract directly into that directory. In PowerShell:

```powershell
Set-Location C:\Projects\adulis-masterclass-enrollment
Get-ChildItem -Force
git --version
node --version
npm --version
gh --version
```

Use the supported Node LTS chosen in WO-01; GitHub CLI is optional. Install Git/GitHub CLI/Android Studio through official channels if missing. Android SDK and JDK versions must be recorded and tested in WO-01/02. Do not initialize Gradle or npm until WO-01.

## 2. Initialize local Git
Run only in this fresh extracted folder. Confirm Git name/email privately if missing.

```powershell
git init -b main
git status --short
git add .
git diff --cached --stat
git diff --cached --check
git commit -m "docs: initialize masterclass project planning baseline"
```

## 3. Create a private remote (owner decision required)
Choose exactly one option. A remote creation/push is your explicit action; verify ownership and visibility first.

**Option A: GitHub website** — create a new PRIVATE repository named `adulis-masterclass-enrollment` under the approved owner. Do not initialize README, license or .gitignore because the local baseline already exists. Then replace `APPROVED_OWNER` below:

```powershell
git remote add origin https://github.com/APPROVED_OWNER/adulis-masterclass-enrollment.git
git remote -v
git push -u origin main
```

**Option B: GitHub CLI** — authenticate first and verify your account; replace `APPROVED_OWNER` with the approved user/org login. Ensure no existing repo with that name and no origin remote before running.

```powershell
gh auth login
gh auth status
gh repo create APPROVED_OWNER/adulis-masterclass-enrollment --private --source . --remote origin --push
gh repo view APPROVED_OWNER/adulis-masterclass-enrollment --json nameWithOwner,visibility,url
git remote -v
```

Do not run both options. If organization permission is denied, ask its owner to create the repository; do not create a public replacement.

## 4. Set controls
- Invite only necessary collaborators. Require 2FA, least privilege, no public visibility.
- Protect main where the account plan supports it: review required, verified CI checks, block force pushes and deletions. If private-repo branch protection is unavailable on the selected plan, enforce manual PR/review discipline; do not upgrade without approval.
- Enable secret scanning/push protection if available; never rely solely on them. Keep tokens, keys, raw SMS, real screenshots and payment exports outside Git.
- Use GitHub Actions for CI only; no production deployment workflow before WO-13 approval.
- Separate local, test and production Cloudflare D1 databases and bot/chat identities. Store production secrets in Cloudflare secret store, local values in ignored files. Keep Android signing key outside repo in client-approved secure custody.

## 5. Run the first planning order
```powershell
git status
git switch -c work/wo-00-decisions
```
Give the AI agent `docs/work-orders/MASTER-PROMPT.md` plus `docs/work-orders/WO-00.md`. Do not authorize implementation until the decision register and critical gates have been reviewed. WO-01 is the first local scaffold/build order; WO-02 is the physical-device feasibility spike. Each later work order needs explicit owner approval.

## 6. Intended architecture
```
apps/
  worker/               # Cloudflare backend, Telegram, D1, cron, device API
  enrollment-web/       # independent web enrollment ONLY if approved
  android-receiver/     # Kotlin Android app; Gradle project
packages/
  domain/               # state, pricing, reconciliation rules
  contracts/            # shared typed API schemas
 tests/                  # synthetic fixtures + unit/integration/e2e
 docs/                   # scope, decisions, prompts, reports, evidence, runbooks
 .github/workflows/      # CI after WO-01
```
The Android module does not belong to npm workspaces. Server-side payment matching and entitlement checks are authoritative; OCR is an untrusted hint. Receipt images stay on-device by default. The bot controls identity-bound access and aggregate reporting. No external bank-payment checkout inside a Telegram bot or Mini App for digital goods. If policy approval fails, stop affected flow and seek an approved alternative.

## 7. Delivery checkpoints
- Thu 10 Dec: questions, scope, approval decisions.
- Fri 11 Dec: local bootstrap, real Android/SMS spike, data model, registration foundation.
- Sat 12 Dec: intake, receiver, sync, matching.
- Sun 13 Dec: access, reports, admin, integrated release candidate.
- Mon 14 Dec: physical-device and live acceptance, authorized deployment only.
- Tue 15 Dec: launch support per agreed terms.

This is a tight target, not a promise. If any gate fails, disable the corresponding automatic path; use a permitted manual reconciliation process or re-scope. Never approve an unverified payment merely to meet the deadline.


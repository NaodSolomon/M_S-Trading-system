# MST-GIT-SYNC-001: execution report

25 December 2026. For the founder. This repository is **public**, so live record ids, hostnames, addresses and payment volumes are left out here.

## 1. Summary

GitHub now holds the source that runs in production. `main` and `dev` moved from `b0569fd` to the synchronization branch by fast-forward: no history was rewritten and no conflict occurred. The code is identical to `6d3fb6858397`, the commit behind the latest Worker deployment. Production was not changed.

| | Before | After |
|---|---|---|
| GitHub `main` and `dev` | `b0569fd` (17 December, Android 0.5.5) | the commit that adds this report, on top of `e09e2cf` |
| Local source | 37 commits ahead of GitHub, up to `6d3fb68`, plus documentation | published |
| Deployed components | Worker `6d3fb68`, processor `d256840`, Android 0.5.6, database migration 0018 | unchanged |

## 2. GitHub before the work

Independently confirmed: `main` = `dev` = `b0569fdf94dd8cb507e18a5a04acff765c6ef900`. This commit is an ancestor of the deployed one. GitHub had no commit that was missing locally. No branch protection or rulesets.

## 3. Deployed versions and the evidence

| Component | Source | Evidence | Certainty |
|---|---|---|---|
| Worker: backend, Telegram bot, dashboard, payment verification, scheduled jobs (one deployment) | `6d3fb6858397` | The deployment folder was moved to this commit at 01:59; version `d754576c` was deployed at 02:02 and is still the active one. The folder has no changed tracked file | High. Cloudflare stores no commit id, so this rests on time and folder state |
| Receipt processor (VPS) | `d2568400d2e2`; `services/`, `packages/`, `deploy/` and the lockfile are identical in `6d3fb68` | Its archive was built on 25 December at 01:25. Since 02:06 the live system reads the bank's new receipts as JSON, which the earlier processor could not. | High, indirect. The server itself was not inspected (login refused; not worked around) |
| Android receiver | 0.5.6-diagnostic, built from `98b3e93`; its folder is identical in `6d3fb68` | The merchant phone reports this version to the backend | Confirmed for the version |
| Database | migrations 0001 to 0018 | Read from the live migration table; equal to the repository's list | Confirmed |
| Configuration | templates only | The filled-in deployment file stays local and out of Git | Confirmed |

1. **Confirmed deployed:** everything above. 2. **Awaiting deployment:** no code. 3. **Experimental:** none in the published branch. 4. **Generated files:** archives and APKs, not published.

## 4. Published

All commits from `b0569fd` to `6d3fb68`, unchanged and with their original ids: MC-037 (PDF receipts), MC-038 (allocation consistency), MC-039 and 039A (CBE recovery, Android history, influencer switch, Grant / Deny), MC-040 and its closure (new CBE receipts, safe recovery). On top, documentation only: `e935d98`, `acf7e51` and this report.

## 5. Not published

| Item | Why |
|---|---|
| `699b083` (documentation of MC-039) | Contains internal claim ids and times of a real customer's payment attempt |
| `315d4fb` (documentation of MC-036) | Side branch, not part of the deployed line, not reviewed |
| Other old local branches | Superseded work; still on the PC |
| Filled-in deployment configuration, ZIP and APK files, private samples | Local configuration, generated files, private data |

Nothing was deleted. Two stray files in the deployment folder, created by a mistyped command, were left as they are.

## 6. Security review

Scanned: every added line of all 40 commits, the whole history that was already public, all new file names and all 10 new screenshots.

- **No credential found**, new or old: Telegram, GitHub, Google, AWS and Resend keys, private keys, signed tokens, and values assigned to key, token or password names. The matches are invented test values. No keystore, `.env` file, database or APK was ever committed.
- New commits: no phone number, no customer name, no genuine receipt link or SMS. Screenshots show invented data.
- **For your attention:** two internal ids of one live SMS and enrollment are in a runbook of the deployed line. They identify nobody without database access. Removing them would change the ids of the deployed commits, so they were kept.
- **Already public before this work:** a few business contact emails, one business phone number, the last four digits of the receiving accounts, and internal record ids in old reports.
- `.gitignore` does not name the staging configuration file actually used (`wrangler.staging.round2.jsonc`). Nobody committed it, but `git add .` would.

## 7. Could a push deploy something?

Checked before pushing: no webhooks, deploy keys, repository secrets, environments or deployments. The only workflow runs tests and has no deploy job. The hosting service Render is connected to the GitHub account as a whole; it started nothing for the push of 17 December, and nothing in this project runs on it. After pushing the branch: no new Worker version, no GitHub deployment, no Render run.

## 8. Checks on the synchronization branch

| Check | Result |
|---|---|
| Automated tests | 1,623 passed, 2 skipped (as before), 0 failed |
| Type check, lint, secret scan, translation check | passed |
| Worker and dashboard build (dry run) | passed, 1506 KiB / gzip 336 KiB |
| All 18 migrations on a new local database | passed |
| Android parser tests / production debug build | 69 passed / built |
| Code compared with `6d3fb68` outside `docs/` | no difference |
| Receipt processor Docker image | **not built** (Docker is not running on this PC) |
| **GitHub CI** | **fails: 1,520 passed, 3 failed, 102 skipped** |

The three CI failures are the same ones as on 17 December. They come from the CI machine, not the code: one test needs an old commit (`9471aa1`) that CI does not download, and two need a browser that CI does not have. All three pass locally. They were not changed here, because fixes were out of scope.

## 9. Branches and links

- [main](https://github.com/NaodSolomon/M_S-Trading-system/tree/main), [dev](https://github.com/NaodSolomon/M_S-Trading-system/tree/dev), [sync/mst-git-sync-001](https://github.com/NaodSolomon/M_S-Trading-system/tree/sync/mst-git-sync-001): the same commit
- [Everything that was added](https://github.com/NaodSolomon/M_S-Trading-system/compare/b0569fd...main)
- [Deployed Worker source](https://github.com/NaodSolomon/M_S-Trading-system/commit/6d3fb6858397)

This report cannot contain the id of its own commit; `git log -1 main` shows it.

## 10. Uncertainties and risks

- Which commit the Worker and the processor run is inferred from strong evidence, not read from the running system.
- The repository is public: anyone can read how payments are verified.
- CI stays red until its setup is corrected, so it cannot warn about real failures.

## 11. Production

Not modified. No deployment, migration, setting or record was changed. Live access was limited to reading the deployment list, one version's settings, and `SELECT` queries on migrations, versions, settings and counts.

## 12. Recommended next steps

1. Decide whether the repository should be private.
2. Correct CI: full history (`fetch-depth: 0`) and a browser install.
3. Add the staging configuration file to `.gitignore`.
4. Limit Render's access to the repositories that use it.
5. Deploy with the commit id in the Worker version message, so the next check needs no inference.

Backup: a bundle of all local branches and the untracked configuration files is in `MST-GIT-SYNC-001-backup` next to the project folders, on the PC only. The local tag `backup/mst-git-sync-001/before` marks the earlier state.

# Backup and recovery

Status: prepared (MC-OVERNIGHT-002, WO-092). The local commands below were used during development. The remote
(production) commands have **not** been run because nothing is deployed.

## What holds data

| Place | What | Loss means |
|---|---|---|
| Cloudflare D1 | Participants, enrollments, claims, credits, allocations, invites, audit log, reports | **Critical**: financial records |
| Merchant phone (Android receiver) | Encrypted queue of payment SMS events not yet synced; device key | Unsynced events. The bank or wallet records still exist and can be entered by an admin. |
| Processor VM | Nothing lasting: receipts are held in memory only | Nothing; rebuild the VM |
| Repository | Code, migrations, docs | Restore from git |
| Owner's password manager | Bot token, webhook secret, processor token, Resend key, Android release key and its password | Rotate the secrets. **The Android release key cannot be recreated**: back it up offline. |

Retention that is **not** backup: finished receipt-reading jobs are deleted after 7 days (provisional, Decision
D-19), and limiter rows after 1 day. Claims, credits, allocations and the audit log are never deleted by the system.
The audit log is append-only by database trigger.

## Production backups (after deployment)

1. **Built in:** D1 Time Travel keeps restore points for 30 days on Workers Paid, 7 on Free. It is always on and costs
   nothing extra.
2. **Weekly off-platform export** (owner's machine or the processor VM), at a quiet hour because the export blocks the
   database while it runs:
   ```powershell
   cd apps/worker
   npx wrangler d1 export ms-trading-enrollment --remote --config wrangler.production.jsonc --output ..\..\..\backups\ms-trading-$(Get-Date -Format yyyy-MM-dd).sql
   ```
   Keep at least 8 weekly files, outside the repository, encrypted at rest (for example on a BitLocker drive). The file
   contains customer records: treat it like the database.
3. **Before every migration or risky change:** run an extra export, and note the time for Time Travel.

## Restore

| Situation | Steps |
|---|---|
| Bad data change in the last 30 days | `npx wrangler d1 time-travel info ms-trading-enrollment --config wrangler.production.jsonc`, then `npx wrangler d1 time-travel restore ms-trading-enrollment --timestamp <ISO time before the change> --config wrangler.production.jsonc`. This overwrites the database: export first. |
| Older loss, or the database is gone | Create a database (`wrangler d1 create`), point the config at it, then `npx wrangler d1 execute <db> --remote --file <export.sql> --config wrangler.production.jsonc`, redeploy |
| Processor VM lost | New VM, follow the runbook's processor section; no data to restore. Jobs queued meanwhile time out after 3 minutes and customers are told to try again or type the details. |
| Merchant phone lost or replaced | Admin `/revoke_device <id>`, then `/paircode` and pair the new phone. Credits that never synced: an admin records them from the bank or wallet statement (`/approve_statement`). |
| Secret leaked | Bot token: revoke in BotFather and set the new one (`wrangler secret put`). Webhook secret and processor token: put a new value in the Worker and the VM env file, then redeploy and restart. Resend key: revoke in Resend, set the new one. |

**Test the restore** once before launch: export production, import into a new local database, and run the dashboard
against it (as below).

## Local (development) databases

Local databases live under `apps/worker/.wrangler/` (ignored by git). Copy the folder while the Worker is stopped:

```powershell
Copy-Item -Recurse apps\worker\.wrangler\state "$env:USERPROFILE\mc-backups\state-$(Get-Date -Format yyyyMMdd-HHmm)"
```

The demo and verification scripts refuse the owner's default database (`.wrangler/state`) and use isolated folders
(`state-demo2`, `state-on002`).

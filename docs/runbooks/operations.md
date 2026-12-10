# Operator runbook (draft for WO-14 handover)

## What the system does and does not prove
- A merchant SMS shows that the phone received a credit notification. It is **not** final bank settlement and does **not** prove who paid. Approvals need either the strict automatic conditions (currently disabled) or a reviewer who checked the merchant statement/app and the payer.
- Receipt screenshots and QR text are hints typed by the customer. They never approve anything.

## Admin commands (private chat with the bot; only IDs in `ADMIN_TELEGRAM_IDS`)
| Command | Use |
|---|---|
| `/stats` | Totals, flags, outbox failures |
| `/pending`, `/claim <id>` | Open claims and the recorded credit for a reference |
| `/approve <claimId> <reason>` | Allocate the recorded SMS credit after checking payer + statement |
| `/approve_statement <claimId> <reason>` | No SMS (device down / provider manual): verified in statement |
| `/reject <claimId> <reason>` | Participant is told to check the reference |
| `/refund <enrollmentId> <reason>` | Records a refund done outside the system; revokes access links. Removing a joined member is manual. |
| `/pause`, `/resume` | Stop/allow new enrollments and claims (reviews and admissions continue) |
| `/automatch on\|off` | Runtime kill switch for automatic approval |
| `/devices`, `/paircode`, `/revoke_device <id>` | Receiver health, pairing, revocation |
| `/report`, `/retry <outboxId>` | Report preview, re-send failed/ambiguous items |
| `/export` | CSV recovery export to you only. Confidential. |

## Daily checks
1. `/devices`: permission granted, recent contact, queue 0. "No recent contact" means **unknown**, not "no payments".
2. `/pending`: clear reviews; check each reference in the merchant statement.
3. `/stats`: outbox failed/ambiguous = 0.

## Incidents
| Symptom | Action |
|---|---|
| Phone off / permission revoked / SIM changed | Claims wait as pending. Verify in statement and `/approve_statement`. Fix the phone; queued events sync automatically. Late SMS for an approved reference is ignored (no double count). |
| Suspected fraud or matching errors | `/automatch off` (or `/pause`), review `/pending`, investigate audit log |
| Reversal alert | Decide refund/removal manually; nothing changes automatically |
| Report "ambiguous" | Check whether the creator received it; `/retry` only if not |
| Lost phone | `/revoke_device <id>`, pair a replacement with `/paircode` |
| Leaked bot token / webhook secret | Revoke in BotFather, `wrangler secret put`, re-set webhook |

## Backup and restore
- Backup: `wrangler d1 export <db> --remote --output backup-YYYYMMDD.sql`, stored privately (never in Git).
- Restore drill: into a scratch database, never over the live one.

## Retention (pending decision D06)
Replay-protection rows are purged after 1 day. Financial and audit records are kept until the client sets retention. The audit log is append-only.

## Known limitations
- Reversal notice for a reference not yet recorded is only alerted, not remembered. If that reference is later recorded, check the alert before approving.
- A reissued invite has a 10-minute cooldown.
- One campaign, one affiliate, CBE and Telebirr only. No automated refunds and no commission calculation.

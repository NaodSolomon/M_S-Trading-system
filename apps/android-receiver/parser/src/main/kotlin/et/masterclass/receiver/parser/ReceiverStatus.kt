package et.masterclass.receiver.parser

/**
 * The one overall state the receiver screen shows. Pure, so the rules are unit-tested.
 * Built only from what the phone knows locally: a past successful sync is history, never proof that the
 * server is reachable right now, so a quiet phone degrades to STALE (unknown) instead of claiming "connected".
 */
enum class ReceiverState { UNPAIRED, PERMISSION_REQUIRED, ACTION_REQUIRED, DISCONNECTED, SYNC_PENDING, STALE, OPERATIONAL }

object ReceiverStatus {
    /** Two missed 15-min periodic syncs. Same 30 min the dashboard uses for "no recent contact" (STALE_DEVICE_MS). */
    const val STALE_AFTER_MS = 30 * 60_000L

    fun of(paired: Boolean, smsPermission: Boolean, queued: Int, dropped: Int, lastSyncAt: Long, syncFailures: Int, lastError: String?, now: Long): ReceiverState = when {
        !paired -> ReceiverState.UNPAIRED
        !smsPermission -> ReceiverState.PERMISSION_REQUIRED
        // Dropped events, or an error with no automatic retry pending (e.g. the server refused this device).
        dropped > 0 || (lastError != null && syncFailures == 0) -> ReceiverState.ACTION_REQUIRED
        syncFailures > 0 -> ReceiverState.DISCONNECTED
        queued > 0 -> ReceiverState.SYNC_PENDING
        lastSyncAt == 0L || now - lastSyncAt > STALE_AFTER_MS -> ReceiverState.STALE
        else -> ReceiverState.OPERATIONAL
    }
}

package et.masterclass.receiver.parser

import kotlin.test.Test
import kotlin.test.assertEquals

class ReceiverStatusTest {
    private val now = 10_000_000_000L
    private fun of(paired: Boolean = true, perm: Boolean = true, queued: Int = 0, dropped: Int = 0, lastSync: Long = now - 60_000, failures: Int = 0, error: String? = null) =
        ReceiverStatus.of(paired, perm, queued, dropped, lastSync, failures, error, now)

    @Test
    fun precedenceAndNeverClaimsConnectedFromHistory() {
        assertEquals(ReceiverState.OPERATIONAL, of())
        assertEquals(ReceiverState.UNPAIRED, of(paired = false, perm = false, failures = 3))
        assertEquals(ReceiverState.PERMISSION_REQUIRED, of(perm = false, queued = 2))
        assertEquals(ReceiverState.ACTION_REQUIRED, of(dropped = 1))
        assertEquals(ReceiverState.ACTION_REQUIRED, of(error = "Server refused this device"))
        assertEquals(ReceiverState.DISCONNECTED, of(failures = 2, error = "Offline", queued = 4))
        assertEquals(ReceiverState.SYNC_PENDING, of(queued = 1))
        assertEquals(ReceiverState.STALE, of(lastSync = 0))
        assertEquals(ReceiverState.STALE, of(lastSync = now - ReceiverStatus.STALE_AFTER_MS - 1))
        assertEquals(ReceiverState.OPERATIONAL, of(lastSync = now - ReceiverStatus.STALE_AFTER_MS))
    }

    @Test
    fun captureNotReadyIsNeverShownAsOperational() {
        val notReady = { queued: Int, lastSync: Long -> ReceiverStatus.of(true, true, queued, 0, lastSync, 0, null, now, captureReady = false) }
        assertEquals(ReceiverState.CAPTURE_NOT_READY, notReady(0, now - 60_000))
        assertEquals(ReceiverState.CAPTURE_NOT_READY, notReady(3, 0))
        // Pairing and permission come first; a refused device still needs action first.
        assertEquals(ReceiverState.PERMISSION_REQUIRED, ReceiverStatus.of(true, false, 0, 0, now, 0, null, now, captureReady = false))
        assertEquals(ReceiverState.ACTION_REQUIRED, ReceiverStatus.of(true, true, 0, 0, now, 0, "refused", now, captureReady = false))
    }
}

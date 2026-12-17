package et.masterclass.receiver.parser

/**
 * MC-ANDROID-SMS-RECOVERY-034: which messages of the phone's own SMS inbox an explicit, merchant-started recovery may hand to
 * the normal intake (Intake.handle -> IntakeRoute -> MerchantCapture). Pure, so the bounds are unit-tested. It never decides
 * what is a payment: that stays the live-capture screen, so an OTP, an outgoing transfer or another sender's message is
 * treated exactly as a live broadcast would be (never uploaded).
 */
object InboxRecovery {
    /** Bounded look-back, far inside the 30-day retention the queue and the server enforce. */
    const val WINDOW_MS = 7L * 24 * 3600 * 1000
    /** At most this many inbox rows per run. */
    const val MAX_ROWS = 300

    /** One inbox row. sentMs = service-centre time (Telephony date_sent, the timestamp the live broadcast hashes); receivedMs = arrival. */
    data class Row(val address: String, val body: String, val sentMs: Long, val receivedMs: Long) {
        /** The same id the live SmsReceiver gives this message, so a recovered copy overwrites / duplicates, never doubles. */
        val eventId: String get() = eventId(address, if (sentMs > 0) sentMs else receivedMs, body)
    }

    /** Earliest arrival time a run may look at: the window, and never before the current capture consent (QueuePolicy's skew). */
    fun since(now: Long, consentAt: Long): Long = maxOf(now - WINDOW_MS, consentAt - QueuePolicy.CONSENT_SKEW_MS)

    /**
     * The rows to hand to the intake: authorized sender, arrived inside [since(now, consentAt), now], not already queued or
     * acknowledged on this phone. Without consent or senders nothing is eligible.
     */
    fun eligible(rows: List<Row>, senders: Set<String>, consentAt: Long, now: Long, known: Set<String>): List<Row> {
        if (consentAt <= 0 || senders.isEmpty()) return emptyList()
        val from = since(now, consentAt)
        return rows.asSequence()
            .filter { it.address.trim().uppercase() in senders && it.receivedMs in from..now && it.body.isNotEmpty() }
            .distinctBy { it.eventId }
            .filter { it.eventId !in known }
            .sortedBy { it.receivedMs }
            .take(MAX_ROWS)
            .toList()
    }
}

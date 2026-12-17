package et.masterclass.receiver.parser

import java.time.Instant

/**
 * MC-ANDROID-RECEIVER-FINAL-RELIABILITY-024: what the phone does with one decrypted queue item before an upload, and how it
 * reads a failed upload. Pure, so the rules are unit-tested; Sync.kt applies them. Nothing here reads or logs message text:
 * only the event id, the event type and the occurredAt field of the event the phone itself built.
 */
object QueuePolicy {
    /** Founder decision: raw merchant SMS lives 30 x 24 h from its first arrival on the phone; the server refuses older events too. */
    const val RETENTION_MS = 30L * 24 * 3600 * 1000
    /** At most this many events per upload, and at most MAX_BODY_BYTES of JSON (the Worker refuses bodies over 64 KiB; one raw
     *  event is at most about 6 KB even with every character escaped or 3-byte UTF-8, so a batch always holds at least one). */
    const val BATCH = 20
    const val MAX_BODY_BYTES = 48 * 1024

    /** How many of the leading event JSONs go into one upload body. */
    fun fit(events: List<String>): Int {
        var bytes = 13 // {"events":[]}
        var n = 0
        for (e in events.take(BATCH)) {
            val add = e.toByteArray(Charsets.UTF_8).size + (if (n == 0) 0 else 1)
            if (n > 0 && bytes + add > MAX_BODY_BYTES) break
            bytes += add
            n++
        }
        return n
    }
    /** A raw capture older than the current consent by more than this was captured under an earlier consent (service-centre times run early). */
    const val CONSENT_SKEW_MS = 10L * 60 * 1000

    enum class Disposition { SEND, EXPIRED, WITHDRAWN, MALFORMED }

    private val ID = Regex("\"eventId\":\"([A-Za-z0-9_-]{8,64})\"")
    private val TYPE = Regex("\"type\":\"([a-z_]{1,20})\"")
    private val AT = Regex("\"occurredAt\":\"([0-9T:.\\-]{19,30}Z)\"")

    /**
     * fileName is the queue file (= event id). consentAt is the current capture consent (epoch ms, 0 = withdrawn).
     * now is the server-corrected clock, so moving the phone clock does not keep an item past 30 days.
     */
    fun disposition(fileName: String, json: String, consentAt: Long, now: Long): Disposition {
        val id = ID.find(json)?.groupValues?.get(1)
        val at = AT.find(json)?.groupValues?.get(1)?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
        if (id == null || id != fileName || at == null) return Disposition.MALFORMED // not an event this app wrote: never sent, never a credit
        if (now - at > RETENTION_MS) return Disposition.EXPIRED
        if (TYPE.find(json)?.groupValues?.get(1) == "sms_raw" && (consentAt <= 0 || at < consentAt - CONSENT_SKEW_MS)) return Disposition.WITHDRAWN
        return Disposition.SEND
    }

    enum class Failure { CLOCK, REFUSED, PROTOCOL, TRANSIENT }

    /**
     * A whole-request failure. 401 "stale" = clock (retry with the server time); any other 401 = refused (no fast retry, never
     * re-pair automatically); 400/413 = protocol mismatch between app and server: a blocking incident shown to the owner, retried
     * with backoff, and NEVER read as proof that the queued events are invalid (nothing is quarantined for it). The rest is transient.
     */
    fun failure(code: Int, reason: String?): Failure = when {
        code == 401 && reason == "stale" -> Failure.CLOCK
        code == 401 -> Failure.REFUSED
        code == 400 || code == 413 -> Failure.PROTOCOL
        else -> Failure.TRANSIENT
    }

    /** Refusal reason codes the heartbeat may carry (anything else is "other"). */
    fun refusalCode(reason: String?): String = when (reason) {
        "stale", "unknown_or_revoked", "bad_signature", "replay", "malformed" -> reason
        else -> "other"
    }
}

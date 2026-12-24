package et.masterclass.receiver.parser

/**
 * MC-039B: the rules of the payment history. Each payment message the phone captured has one [Entry] (its id, provider, time and
 * what happened to its upload; never its text, an amount or a reference), and what the SERVER reports about the same message is laid
 * over it. A line says "Verified" or "confirmed" only when the server said so. Pure, so the rules are unit-tested.
 */
object PaymentLog {
    /** The phone's own evidence. NOT_SENT: it left the queue, or never entered it, without reaching the server. */
    enum class Upload { QUEUED, ACCEPTED, DUPLICATE, REJECTED, NOT_SENT }

    /** atMs: the message time sent to the server. unclear: only a content-free notice was sent (IntakeRoute NOTICE). */
    data class Entry(val id: String, val provider: String, val atMs: Long, val unclear: Boolean, val recovered: Boolean, val upload: Upload, val reason: String? = null) {
        fun encode() = listOf(provider, atMs, if (unclear) 1 else 0, if (recovered) 1 else 0, upload.name, reason.orEmpty()).joinToString("|")

        companion object {
            fun decode(id: String, s: String): Entry? = runCatching {
                val p = s.split("|")
                Entry(id, p[0], p[1].toLong(), p[2] == "1", p[3] == "1", Upload.valueOf(p[4]), p[5].ifEmpty { null })
            }.getOrNull()
        }
    }

    /** One message (or verified payment) as the server last reported it. status: awaiting | credited | matched | declined | reversed. */
    data class Reported(val id: String, val provider: String, val atMs: Long, val amountMinor: Long?, val reference: String?, val status: String)

    enum class Group(val words: String) { VERIFIED("confirmed by the server"), WITH_SERVER("with the server, not confirmed yet"), WAITING("waiting to upload"), REFUSED("refused"), NOT_SENT("not sent") }

    enum class Status(val label: String, val group: Group, val meaning: String) {
        VERIFIED("Verified · matched to a customer", Group.VERIFIED, "The server confirmed this payment and matched it to a customer."),
        CONFIRMED("Payment confirmed · no customer matched yet", Group.VERIFIED, "The server confirmed that this payment reached the merchant account. No customer has claimed it yet."),
        AWAITING("Received by the server · awaiting verification", Group.WITH_SERVER, "The server has this message but has not confirmed the payment yet. Any amount shown is what the message says, not a confirmed payment."),
        RECEIVED("Received by the server", Group.WITH_SERVER, "The server acknowledged this message. It has not reported a verification result for it."),
        DUPLICATE("Already on the server (duplicate)", Group.WITH_SERVER, "The server already had this message, so this copy changed nothing."),
        UNCLEAR("Unclear message · admin notified", Group.WITH_SERVER, "The message has an amount, but not clearly an incoming payment. Its text stayed on this phone; the admin was asked to check the merchant statement."),
        DECLINED("Not accepted after review", Group.REFUSED, "The M_S Trading team reviewed this message and did not accept it as a payment."),
        REVERSED("Payment reversed", Group.REFUSED, "The server recorded this payment as reversed."),
        REFUSED("Refused by the server", Group.REFUSED, "The server refused this message for good and will not take it again. Ask the admin to check the payment in the merchant statement."),
        WAITING("Captured · waiting to upload", Group.WAITING, "The message is stored safely on this phone and uploads when the server is reachable."),
        UPLOADING("Uploading now", Group.WAITING, "The message is being sent to the server."),
        NOT_SENT("Not sent", Group.NOT_SENT, "This message did not reach the server. Ask the admin to check the payment in the merchant statement."),
        UNKNOWN("Captured · upload result not recorded", Group.NOT_SENT, "The phone captured this message but has no record of its upload. Ask the admin to check the payment in the merchant statement."),
    }

    data class Row(val id: String, val provider: String, val atMs: Long, val amountMinor: Long?, val reference: String?, val status: Status, val reason: String?, val unclear: Boolean, val recovered: Boolean)

    /** One line per message, newest first. queued / uploading: the ids waiting in the queue and in the running upload right now. */
    fun rows(phone: List<Entry>, server: List<Reported>, queued: Set<String>, uploading: Set<String>): List<Row> {
        val reported = server.associateBy { it.id }
        val known = phone.map { it.id }.toSet()
        return (phone.map { e ->
            val s = reported[e.id]
            // A message captured before the owner's sender list reached this phone has no provider here; the server knows it.
            Row(e.id, e.provider.ifEmpty { s?.provider.orEmpty() }, s?.atMs ?: e.atMs, s?.amountMinor, s?.reference, s?.let(::status) ?: status(e, queued, uploading), if (s == null) reasonWords(e.reason) else null, e.unclear, e.recovered)
        } + server.filter { it.id !in known }.map { Row(it.id, it.provider, it.atMs, it.amountMinor, it.reference, status(it), null, unclear = false, recovered = false) })
            .sortedByDescending { it.atMs }
    }

    private fun status(s: Reported): Status = when (s.status) {
        "matched" -> Status.VERIFIED
        "credited" -> Status.CONFIRMED
        "awaiting" -> Status.AWAITING
        "declined" -> Status.DECLINED
        "reversed" -> Status.REVERSED
        else -> Status.RECEIVED // a word this version does not know is never shown as more than "received"
    }

    private fun status(e: Entry, queued: Set<String>, uploading: Set<String>): Status = when (e.upload) {
        Upload.QUEUED -> if (e.id in uploading) Status.UPLOADING else if (e.id in queued) Status.WAITING else Status.UNKNOWN
        Upload.ACCEPTED -> if (e.unclear) Status.UNCLEAR else Status.RECEIVED
        Upload.DUPLICATE -> Status.DUPLICATE
        Upload.REJECTED -> Status.REFUSED
        Upload.NOT_SENT -> Status.NOT_SENT
    }

    private val REASONS = mapOf(
        "before_test_reset" to "received before the owner's testing reset", "sender_not_authorized" to "sender not authorized by the owner", "not_payment_message" to "not read as a payment",
        "too_old" to "older than 30 days", "future_timestamp" to "message time is in the future",
        "not_stored" to "this phone could not store it; use Recover missed payment messages", "expired" to "not delivered within 30 days", "withdrawn" to "deleted when capture was turned off",
        "consent_withdrawn" to "deleted when capture was turned off", "malformed" to "the stored copy could not be read", "unreadable" to "the stored copy could not be read", "provider_unknown" to "the owner has not set this sender's provider",
    )
    private fun reasonWords(code: String?): String? = code?.let { REASONS[it] ?: it.replace('_', ' ') }

    /** "2 confirmed by the server · 1 waiting to upload": every listed message is in exactly one group, so the numbers always add up. */
    fun summary(rows: List<Row>): String = Group.entries.mapNotNull { g -> rows.count { it.status.group == g }.takeIf { it > 0 }?.let { "$it ${g.words}" } }.joinToString(" · ").ifEmpty { "none" }

    /** Counts and reason codes only, for the diagnostic export (no id, time, amount or reference). */
    fun uploadCounts(phone: List<Entry>): String = Upload.entries.joinToString(" · ") { u ->
        val of = phone.filter { it.upload == u }
        "${u.name.lowercase()} ${of.size}" + of.mapNotNull { it.reason }.groupingBy { it }.eachCount().entries.joinToString(", ") { "${it.key} ${it.value}" }.let { if (it.isEmpty()) "" else " ($it)" }
    }

    /**
     * Messages captured before this version, from the diagnostic journal (at most 8 days; ids, codes and times, no text). provider maps
     * the authorized sender id to its provider. A recovered message's own time is not in the journal, so its recovery time is used.
     */
    fun fromJournal(events: List<DiagEvent>, provider: (String) -> String): List<Entry> = events.filter { it.ev != null }.groupBy { it.ev!! }.mapNotNull { (id, evs) ->
        val route = evs.firstOrNull { it.stage == DiagStage.ROUTE && it.result == "ok" } ?: return@mapNotNull null
        val sender = evs.firstOrNull { it.stage == DiagStage.SENDER }?.info?.substringAfter("sender=", "")?.substringBefore(',').orEmpty()
        val acks = evs.filter { it.stage == DiagStage.ACK }.mapNotNull { it.reason }
        val refused = acks.lastOrNull { it.startsWith("rejected:") }
        val (upload, reason) = when {
            "accepted" in acks -> Upload.ACCEPTED to null
            "duplicate" in acks -> Upload.DUPLICATE to null
            refused != null -> Upload.REJECTED to refused.substringAfter(':')
            evs.any { it.stage == DiagStage.QUEUE_DROP } -> Upload.NOT_SENT to evs.last { it.stage == DiagStage.QUEUE_DROP }.reason
            evs.any { it.stage == DiagStage.WRITE && it.result == "ok" } -> Upload.QUEUED to null
            evs.any { it.result == "fail" && (it.stage == DiagStage.ENCRYPT || it.stage == DiagStage.WRITE) } -> Upload.NOT_SENT to "not_stored"
            else -> Upload.QUEUED to null // shown as "result not recorded" unless it is really in the queue
        }
        Entry(id, provider(sender), route.ts, unclear = route.reason == "ambiguous" || route.reason == "unparsed", recovered = route.src == "recovery", upload, reason)
    }
}

/**
 * MC-039B: the running totals as sums that add up. Every live SMS is counted once in "received" and once in exactly one route stage
 * (IntakeRoute), so the parts always explain the whole; a remainder is named, never hidden. n reads one counter.
 */
object SmsCounters {
    private fun sum(total: Int, parts: List<Pair<Int, String>>, optional: List<Pair<Int, String>>) =
        "$total = " + (parts + optional.filter { it.first > 0 }).joinToString(" + ") { "${it.first} ${it.second}" }

    fun seen(n: (String) -> Int): String {
        val parts = listOf(n("captured") to "payment messages captured", n("ambiguous") to "unclear", n("ignored") to "not forwarded")
        val templates = n("parsed") + n("unparsed") // legacy on-phone templates: none are installed in the production app
        return sum(n("received"), parts, listOf(templates to "read by the old message templates", n("received") - parts.sumOf { it.first } - templates to "not classified (the app was stopped while checking)"))
    }

    fun notForwarded(n: (String) -> Int): String {
        val parts = listOf(n("ignSender") to "from other senders", n("ignNotPayment") to "not an incoming payment", n("ignCaptureOff") to "payments while capture was off")
        return sum(n("ignored"), parts, listOf(n("ignored") - parts.sumOf { it.first } to "ignored before version 0.5.0 (reason not recorded)"))
    }
}

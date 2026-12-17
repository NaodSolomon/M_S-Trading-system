package et.masterclass.receiver.parser

import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * MC-ANDROID-LIVE-SMS-DIAGNOSTICS-036: the diagnostic edition's evidence journal and its analysis. Pure JVM so it is unit-tested.
 * An event holds reason codes, stage names, timings and ids (event ids are hashes) only: never an SMS body, an OTP, a receipt
 * link, an account number or a key. Free text from exceptions is never stored (type and code location only).
 */
data class DiagEvent(
    val ts: Long, // UTC epoch ms (phone clock)
    val up: Long, // monotonic ms since boot (elapsedRealtime), comparable within one boot
    val sess: String, // process session id
    val stage: String,
    val result: String, // ok | fail | skip | info | unknown
    val reason: String? = null,
    val trace: String? = null, // one live SMS broadcast (or one inspection / worker run)
    val ev: String? = null, // the payment queue event id (hash), links the SMS trace to queue and upload events
    val src: String? = null, // live | recovery | inspection | worker | app | network
    val dur: Long? = null,
    val attempt: Int? = null,
    val exc: String? = null,
    val info: String? = null, // short sanitized key=value list
) {
    fun toJson(): String = Json.obj(linkedMapOf(
        "ts" to ts, "utc" to Instant.ofEpochMilli(ts).toString(), "up" to up, "sess" to sess, "stage" to stage, "result" to result,
        "reason" to reason, "trace" to trace, "ev" to ev, "src" to src, "dur" to dur, "attempt" to attempt, "exc" to exc, "info" to info,
    ).filterValues { it != null })

    companion object {
        fun parse(line: String): DiagEvent? = runCatching {
            val m = FlatJson.parse(line)
            DiagEvent(
                ts = (m["ts"] as Number).toLong(), up = (m["up"] as? Number)?.toLong() ?: 0, sess = m["sess"] as? String ?: "?",
                stage = m["stage"] as String, result = m["result"] as? String ?: "unknown", reason = m["reason"] as? String,
                trace = m["trace"] as? String, ev = m["ev"] as? String, src = m["src"] as? String, dur = (m["dur"] as? Number)?.toLong(),
                attempt = (m["attempt"] as? Number)?.toInt(), exc = m["exc"] as? String, info = m["info"] as? String,
            )
        }.getOrNull()
    }
}

/** Keeps free text out of the journal. */
object Sanitize {
    private val CODE = Regex("[^A-Za-z0-9_.:=/,+ -]")
    /** A reason code or short technical value: safe characters only, bounded. */
    fun code(s: String?, max: Int = 120): String? = s?.replace(CODE, "_")?.take(max)
    /** Exception type and the first app frame (file:line); the message is dropped because it can contain data. */
    fun exception(t: Throwable): String {
        val frame = t.stackTrace.firstOrNull { it.className.startsWith("et.masterclass") } ?: t.stackTrace.firstOrNull()
        val cause = t.cause?.let { " <- ${it.javaClass.simpleName}" }.orEmpty()
        return code("${t.javaClass.simpleName}${frame?.let { "@${it.fileName}:${it.lineNumber}" }.orEmpty()}$cause")!!
    }
    /**
     * Shape of a sender address without the address: an unauthorized sender is usually a person's number. "numeric:12",
     * "alpha:3", "plus:13". The owner can inspect an authorized merchant sender's exact address locally (inbox check).
     */
    fun senderShape(sender: String): String {
        val s = sender.trim()
        val kind = when { s.startsWith("+") -> "plus"; s.all { it.isDigit() } -> "numeric"; else -> "alpha" }
        return "$kind:${s.length}"
    }
}

/**
 * Bounded rolling journal: one JSON line per event, one file per UTC day, kept for [keepDays] and at most [maxBytes] in total
 * (oldest day files go first; each overflow deletion is counted). Writes are serialized, never throw, and failures are counted.
 */
class DiagJournal(private val dir: File, private val maxBytes: Long = 4_000_000, private val keepDays: Int = 8, private val now: () -> Long = System::currentTimeMillis) {
    data class Stats(val files: Int, val bytes: Long, val oldestTs: Long?, val overflowFiles: Int, val writeFailures: Int, val events: Int)

    private val meta = File(dir, "journal.meta")
    private var writes = 0

    fun append(e: DiagEvent): Boolean = synchronized(LOCK) {
        try {
            dir.mkdirs()
            File(dir, "diag-${DAY.format(Instant.ofEpochMilli(e.ts))}.jsonl").appendText(e.toJson() + "\n")
            if (++writes % 100 == 1) prune()
            true
        } catch (t: Throwable) {
            runCatching { bump("writeFailures") }
            false
        }
    }

    fun read(sinceMs: Long = 0): List<DiagEvent> = synchronized(LOCK) {
        files().flatMap { f -> runCatching { f.readLines() }.getOrDefault(emptyList()) }.mapNotNull(DiagEvent::parse).filter { it.ts >= sinceMs }
    }

    fun stats(): Stats = synchronized(LOCK) {
        val fs = files()
        val m = loadMeta()
        Stats(fs.size, fs.sumOf { it.length() }, read().minOfOrNull { it.ts }, m["overflowFiles"] ?: 0, m["writeFailures"] ?: 0, fs.sumOf { f -> runCatching { f.readLines().size }.getOrDefault(0) })
    }

    fun prune() = synchronized(LOCK) {
        val cutoff = DAY.format(Instant.ofEpochMilli(now() - keepDays * 86_400_000L))
        files().filter { it.name.removePrefix("diag-").removeSuffix(".jsonl") < cutoff }.forEach { it.delete() }
        var fs = files()
        while (fs.size > 1 && fs.sumOf { it.length() } > maxBytes) { fs.first().delete(); bump("overflowFiles"); fs = files() }
    }

    private fun files() = (dir.listFiles { f -> f.name.startsWith("diag-") && f.name.endsWith(".jsonl") } ?: emptyArray()).sortedBy { it.name }
    private fun loadMeta(): Map<String, Int> = runCatching { meta.readLines().associate { it.substringBefore('=') to it.substringAfter('=').toInt() } }.getOrDefault(emptyMap())
    private fun bump(key: String) { val m = loadMeta().toMutableMap(); m[key] = (m[key] ?: 0) + 1; dir.mkdirs(); meta.writeText(m.entries.joinToString("\n") { "${it.key}=${it.value}" }) }

    companion object {
        private val LOCK = Any()
        private val DAY = DateTimeFormatter.ofPattern("yyyyMMdd").withZone(ZoneOffset.UTC)
    }
}

/** Stage names, in pipeline order for one live payment SMS. */
object DiagStage {
    const val BROADCAST = "sms.broadcast"; const val DECODE = "sms.decode"; const val ASSEMBLE = "sms.assemble"
    const val SENDER = "sender.check"; const val CONSENT = "consent.check"; const val SCREEN = "screen"; const val PARSE = "parse"
    const val ROUTE = "route"; const val EVENT_ID = "event.id"; const val DUPLICATE = "queue.duplicate"
    const val ENCRYPT = "queue.encrypt"; const val WRITE = "queue.write"; const val SCHEDULE = "work.scheduled"; const val DONE = "receiver.done"
    const val WORK_START = "work.start"; const val WORK_END = "work.end"; const val WORK_STOP = "work.stopped"
    const val UPLOAD = "upload.sent"; const val ACK = "ack"; const val HTTP = "http"; const val QUEUE_DROP = "queue.drop"
    val PIPELINE = listOf(BROADCAST, DECODE, ASSEMBLE, SENDER, CONSENT, SCREEN, ROUTE, EVENT_ID, ENCRYPT, WRITE, SCHEDULE, WORK_START, UPLOAD, ACK)
}

/** MC-036 read-only inbox check: what the journal, the queue and the acknowledgements say about each authorized inbox message. */
object Reconcile {
    enum class Outcome(val code: String, val text: String) {
        A("A", "Present in inbox and observed live"),
        B("B", "Present in inbox but no live capture trace"),
        C("C", "Observed live but not forwarded (screening)"),
        D("D", "Captured but never queued"),
        E("E", "Queued but upload never attempted"),
        F("F", "Upload attempted but not acknowledged"),
        G("G", "Acknowledged by the backend"),
        H("H", "History incomplete; outcome unknown"),
    }
    data class Row(val eventId: String, val receivedMs: Long)
    data class Result(val row: Row, val outcome: Outcome, val detail: String)

    /** observedFrom: when this diagnostic journal started; a message older than that has no trace by construction (H, not B). */
    fun classify(rows: List<Row>, events: List<DiagEvent>, queued: Set<String>, acked: Set<String>, observedFrom: Long?): List<Result> {
        val byEv = events.filter { it.ev != null }.groupBy { it.ev!! }
        return rows.map { r ->
            val evs = byEv[r.eventId].orEmpty()
            val has = { stage: String, result: String? -> evs.any { it.stage == stage && (result == null || it.result == result) } }
            val ack = evs.lastOrNull { it.stage == DiagStage.ACK && it.result == "ok" }
            when {
                r.eventId in acked || ack != null -> Result(r, Outcome.G, "acknowledged: ${ack?.reason ?: "recorded by the app"}")
                observedFrom == null || r.receivedMs < observedFrom -> Result(r, Outcome.H, "received before this diagnostic journal started")
                evs.isEmpty() -> Result(r, Outcome.B, "no broadcast trace for this message")
                has(DiagStage.UPLOAD, null) -> Result(r, Outcome.F, evs.lastOrNull { it.stage == DiagStage.ACK }?.reason ?: "no acknowledgement recorded")
                has(DiagStage.WRITE, "ok") && r.eventId in queued -> Result(r, Outcome.E, "waiting in the queue")
                has(DiagStage.WRITE, "ok") -> Result(r, Outcome.H, evs.lastOrNull { it.stage == DiagStage.QUEUE_DROP }?.reason ?: "left the queue without an upload record")
                has(DiagStage.ROUTE, "ok") -> Result(r, Outcome.D, evs.lastOrNull { it.result == "fail" }?.let { "${it.stage}: ${it.reason}" } ?: "no queue write recorded")
                has(DiagStage.ROUTE, "skip") -> Result(r, Outcome.C, evs.last { it.stage == DiagStage.ROUTE }.reason ?: "not forwarded")
                else -> Result(r, Outcome.A, "observed: ${evs.last().stage}")
            }
        }
    }
}

/** MC-036 guided test: the outcome of each live SMS seen since the session started. Facts only; suggestions are labelled as such. */
object DiagSummary {
    data class TraceOutcome(val trace: String, val ev: String?, val lastOk: String?, val firstFailure: String?, val reason: String?, val missing: List<String>, val suggestion: String)
    data class Session(val broadcasts: Int, val outcomes: List<TraceOutcome>, val note: String)

    fun of(all: List<DiagEvent>, sinceMs: Long, nowMs: Long, workerGraceMs: Long = 120_000): Session {
        val events = all.filter { it.ts >= sinceMs }
        val traces = events.filter { it.stage == DiagStage.BROADCAST }.mapNotNull { it.trace }.distinct()
        if (traces.isEmpty()) return Session(0, emptyList(),
            "No SMS broadcast reached the app since the test started. If the payment SMS is in the phone's inbox, run 'Check missed payment messages' (outcome B = Android did not deliver it to the app, or the app could not run).")
        val outcomes = traces.flatMap { t ->
            val own = events.filter { it.trace == t }
            val evIds = own.mapNotNull { it.ev }.distinct().ifEmpty { listOf<String?>(null) }
            evIds.map { ev -> outcome(t, ev, own + if (ev != null) events.filter { it.ev == ev && it.trace != t } else emptyList(), events, nowMs, workerGraceMs) }
        }
        return Session(traces.size, outcomes, "")
    }

    private fun outcome(trace: String, ev: String?, mine: List<DiagEvent>, all: List<DiagEvent>, nowMs: Long, graceMs: Long): TraceOutcome {
        val seq = mine.sortedBy { it.ts }
        val fail = seq.firstOrNull { it.result == "fail" }
        val skip = seq.firstOrNull { it.result == "skip" && it.stage in setOf(DiagStage.SENDER, DiagStage.CONSENT, DiagStage.ROUTE) }
        val lastOk = seq.lastOrNull { it.result == "ok" }?.stage
        val written = seq.firstOrNull { it.stage == DiagStage.WRITE && it.result == "ok" }
        val reached = seq.map { it.stage }.toSet()
        val missing = if (written == null) emptyList() else listOf(DiagStage.UPLOAD, DiagStage.ACK).filter { it !in reached }
        val workerAfter = written?.let { w -> all.firstOrNull { it.stage == DiagStage.WORK_START && it.ts >= w.ts } }
        val workerEnd = workerAfter?.let { s -> all.firstOrNull { it.stage == DiagStage.WORK_END && it.trace == s.trace } }
        val ack = seq.lastOrNull { it.stage == DiagStage.ACK }
        // An app crash recorded after this message's last step, with no completion record for it (fact: ordering in the journal).
        val crash = if (DiagStage.DONE in reached || seq.isEmpty()) null else all.firstOrNull { it.stage == "crash" && it.ts >= seq.last().ts }
        val (first, reason, suggestion) = when {
            fail != null -> Triple(fail.stage, fail.reason ?: fail.exc, SUGGEST[fail.stage] ?: "Export the report and send it to the founder.")
            crash != null -> Triple("crash", crash.exc ?: crash.reason, "The app crashed after this message's last recorded step (${seq.last().stage}) and before it finished, so it was not queued. Export the package and send it to the founder.")
            skip != null -> Triple(skip.stage, skip.reason, SUGGEST[skip.reason] ?: SUGGEST[skip.stage] ?: "Not forwarded by design for this message.")
            ack?.result == "ok" -> Triple(null, ack.reason, "Delivered: the backend acknowledged this message (${ack.reason}). Check the dashboard for the candidate or credit.")
            written != null && workerAfter == null && nowMs - written.ts > graceMs ->
                Triple(DiagStage.WORK_START, "worker_not_started", "SMS captured and queued successfully, but the upload worker has not started. Android did not run the scheduled work yet; the reason is not visible to the app. Check network, battery restrictions and 'Sleeping apps'.")
            written != null && workerAfter == null -> Triple(null, "waiting_for_worker", "Queued; the upload worker has not started yet (under ${graceMs / 1000} s). Wait and refresh.")
            written != null && DiagStage.UPLOAD !in reached -> Triple(DiagStage.UPLOAD, workerEnd?.reason ?: "worker_running", "The worker ran but did not upload this item; see its result (${workerEnd?.reason ?: "still running"}).")
            written != null -> Triple(DiagStage.ACK, "no_ack", "Uploaded but the backend did not acknowledge it in that response; it stays queued and is retried.")
            else -> Triple(null, null, "Processing incomplete: export the report.")
        }
        return TraceOutcome(trace, ev, lastOk, first, reason, missing, suggestion)
    }

    private val SUGGEST = mapOf(
        "sender_not_authorized" to "The sender is not in the authorized list the server sent. Compare the sender shown in 'Check missed payment messages' with the server's MERCHANT_SMS_SENDERS; nothing is authorized automatically.",
        "sender_list_empty" to "The phone has no authorized sender list yet (no successful status check since pairing). Run 'Test server connection'; the list arrives on the status reply.",
        "consent_off" to "Payment message capture is off on this phone. Turn it on in the main screen (explicit consent).",
        "ignNotPayment" to "Screened as not an incoming payment (one-time code, outgoing transfer or no amount). Expected for those messages.",
        "ignCaptureOff" to "A payment-looking SMS arrived while capture was off.",
        DiagStage.ENCRYPT to "Secure storage (Android Keystore) failed while encrypting; the message was not queued. Run 'Recover missed payment messages' after the next status check.",
        DiagStage.WRITE to "Writing the encrypted queue file failed (storage). Check free storage, then recover the message.",
        DiagStage.HTTP to "The upload request failed; see the network section for the classified reason.",
        DiagStage.ACK to "The backend answered but refused or did not acknowledge this event; see the reason code.",
        DiagStage.DECODE to "Android delivered the broadcast but the SMS could not be decoded.",
    )
}

/** Minimal parser for the flat JSON objects this file writes (string, number, boolean or null values; no nesting). */
internal object FlatJson {
    fun parse(s: String): Map<String, Any?> {
        val out = linkedMapOf<String, Any?>()
        var i = s.indexOf('{') + 1
        fun ws() { while (i < s.length && s[i].isWhitespace()) i++ }
        fun str(): String {
            val b = StringBuilder(); i++ // opening quote
            while (s[i] != '"') {
                if (s[i] == '\\') { i++; when (s[i]) { 'n' -> b.append('\n'); 't' -> b.append('\t'); 'r' -> b.append('\r'); 'u' -> { b.append(s.substring(i + 1, i + 5).toInt(16).toChar()); i += 4 }; else -> b.append(s[i]) } } else b.append(s[i])
                i++
            }
            i++; return b.toString()
        }
        while (true) {
            ws(); if (i >= s.length || s[i] == '}') break
            val k = str(); ws(); i++ /* : */; ws()
            out[k] = when {
                s[i] == '"' -> str()
                s.startsWith("null", i) -> { i += 4; null }
                s.startsWith("true", i) -> { i += 4; true }
                s.startsWith("false", i) -> { i += 5; false }
                else -> { val st = i; while (i < s.length && (s[i].isDigit() || s[i] in "-.eE+")) i++; s.substring(st, i).let { it.toLongOrNull() ?: it.toDouble() } }
            }
            ws(); if (i < s.length && s[i] == ',') i++
        }
        return out
    }
}

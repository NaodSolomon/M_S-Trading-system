package et.masterclass.receiver

import android.content.Context
import et.masterclass.receiver.parser.PaymentLog
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/**
 * MC-039B: what happened to each payment message this phone captured. The capture and upload path writes one small entry per message
 * (PaymentLog.Entry: id, provider, time, upload result; never text, amount or reference), and the server's last report
 * (HistoryStore) is laid over it when shown. A failure here is recorded and never disturbs a payment on its way to the server.
 */
object PaymentHistory {
    /** Longer than the 30 days an undelivered message is kept, so "not delivered within 30 days" stays visible for a month. */
    private const val KEEP_MS = 60L * 86_400_000
    private const val MAX_ROWS = 200
    private const val IMPORTED = "_imported" // the one key that is not a message id

    /** Messages inside the upload that is running right now. */
    @Volatile var uploading: Set<String> = emptySet()
    @Volatile private var report: Pair<Long, JSONObject?> = 0L to null

    private fun sp(c: Context) = c.getSharedPreferences("payment_log", Context.MODE_PRIVATE)
    fun entries(c: Context): List<PaymentLog.Entry> = sp(c).all.mapNotNull { (id, v) -> (v as? String)?.let { PaymentLog.Entry.decode(id, it) } }

    @Synchronized private fun change(c: Context, id: String, next: (PaymentLog.Entry?) -> PaymentLog.Entry?) {
        try {
            val old = sp(c).getString(id, null)?.let { PaymentLog.Entry.decode(id, it) }
            // Accepted stays accepted: the same SMS delivered twice changes nothing on the server.
            if (old?.upload != PaymentLog.Upload.ACCEPTED) next(old)?.let { sp(c).edit().putString(id, it.encode()).commit() }
        } catch (e: Exception) {
            Diag.ev("history.write", "fail", "exception", ev = id, exc = e)
        }
    }

    /** Written (and on disk) BEFORE the message enters the queue: if the phone dies in between, it is listed without a result instead of vanishing. */
    fun captured(c: Context, entry: PaymentLog.Entry) = change(c, entry.id) { entry }
    fun mark(c: Context, id: String, upload: PaymentLog.Upload, reason: String? = null) = change(c, id) { it?.copy(upload = upload, reason = reason) }

    /** Once after the update: the messages of the last days, from the diagnostic journal. Every run: entries past 60 days go. Off the main thread. */
    @Synchronized fun maintain(c: Context) {
        try {
            val sp = sp(c)
            val edit = sp.edit()
            if (!sp.getBoolean(IMPORTED, false)) {
                val prefs = Prefs(c)
                PaymentLog.fromJournal(Diag.journal()?.read().orEmpty()) { prefs.provider(it)?.wire.orEmpty() }.filter { !sp.contains(it.id) }.forEach { edit.putString(it.id, it.encode()) }
                edit.putBoolean(IMPORTED, true)
            }
            val waiting = EventQueue(c).ids()
            entries(c).filter { it.atMs < System.currentTimeMillis() - KEEP_MS && it.id !in waiting }.forEach { edit.remove(it.id) }
            edit.commit()
        } catch (e: Exception) {
            Diag.ev("history.maintain", "fail", "exception", exc = e)
        }
    }

    /** The server's last reply to /device/payments; decrypted again only when it changed. */
    fun report(c: Context): JSONObject? {
        val at = HistoryStore(c).savedAt()
        if (report.first != at) report = at to HistoryStore(c).load()?.let { runCatching { JSONObject(it) }.getOrNull() }
        return report.second
    }

    /** verified: the server's details of a matched payment, by row id. messagesKnown: false = an older server that reports only matched payments. */
    class Shown(val rows: List<PaymentLog.Row>, val verified: Map<String, JSONObject>, val asOf: Long, val messagesKnown: Boolean)

    fun load(c: Context): Shown {
        val json = report(c)
        val verified = objects(json?.optJSONArray("payments")).filter { it.optString("status") == "verified" }.associateBy { it.optString("eventId").ifEmpty { it.optString("id") } }
        val messages = objects(json?.optJSONArray("messages")).associateBy { it.optString("id") }
        val server = messages.map { (id, m) -> reported(id, m, m.optString("status")) } + verified.filterKeys { it !in messages }.map { (id, p) -> reported(id, p, "matched") }
        val rows = PaymentLog.rows(entries(c), server, EventQueue(c).ids(), uploading).take(MAX_ROWS)
        return Shown(rows, verified, HistoryStore(c).savedAt(), json == null || json.has("messages"))
    }

    private fun reported(id: String, o: JSONObject, status: String) = PaymentLog.Reported(
        id, o.optString("provider"), runCatching { Instant.parse(o.optString("occurredAt")).toEpochMilli() }.getOrDefault(0L),
        if (o.isNull("amountMinor")) null else o.optLong("amountMinor"), if (o.isNull("reference")) null else o.optString("reference"), status,
    )
    private fun objects(a: JSONArray?): List<JSONObject> = (0 until (a?.length() ?: 0)).mapNotNull { a!!.optJSONObject(it) }
}

package et.masterclass.receiver

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.format.DateUtils
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import et.masterclass.receiver.parser.PaymentLog
import et.masterclass.receiver.parser.PaymentLog.Group
import et.masterclass.receiver.parser.PaymentLog.Row
import et.masterclass.receiver.parser.PaymentLog.Status
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Payment history (039): every payment message this phone captured, newest first, with how far it got (PaymentLog). Amounts,
 * references and "confirmed" / "verified" come only from the server. Read-only; opening it asks the server once for the current state.
 */
class HistoryActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private val ticker = object : Runnable { override fun run() { render(); ui.postDelayed(this, 3_000) } }
    private lateinit var head: TextView
    private lateinit var list: LinearLayout
    private var shown: List<Row>? = null

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun tv(s: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = s; textSize = size; setTextColor(color); if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "Payment history"
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(48), dp(16), dp(24)) }
        root.addView(tv("Payment messages", 22f, INK, bold = true))
        root.addView(tv("Every payment message this phone captured, newest first. Only the server can confirm a payment; tap a line for what its state means.", 13f, MUTED).apply { setPadding(0, dp(4), 0, dp(8)) })
        head = tv("", 14f, INK2, bold = true)
        root.addView(head)
        root.addView(Button(this).apply { text = "Check with the server now"; isAllCaps = false; setOnClickListener { check() } })
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(list)
        setContentView(ScrollView(this).apply { setBackgroundColor(0xFFF4F5F7.toInt()); addView(root, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) })
    }

    override fun onStart() {
        super.onStart()
        thread { PaymentHistory.maintain(this) }
        if (System.currentTimeMillis() - HistoryStore(this).savedAt() > 15_000) check()
    }
    override fun onResume() { super.onResume(); ui.post(ticker) }
    override fun onPause() { super.onPause(); ui.removeCallbacks(ticker) }

    private fun check() { if (Prefs(this).deviceId != null) SyncWorker.enqueue(this, heartbeat = true, origin = "history") }

    /** Every 3 s while the screen is open; the list is rebuilt only when something changed, so scrolling is not disturbed. */
    private fun render() {
        val h = PaymentHistory.load(this)
        head.text = PaymentLog.summary(h.rows).replaceFirstChar(Char::uppercase) + "\n" +
            (if (h.asOf == 0L) "The server has not reported yet." else "Server report: ${DateUtils.getRelativeTimeSpanString(h.asOf, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)}.") +
            (if (h.messagesKnown) "" else " This server version reports only payments matched to a customer: such a payment is listed twice, and other messages show what this phone knows.")
        if (h.rows == shown) return
        shown = h.rows
        list.removeAllViews()
        if (h.rows.isEmpty()) list.addView(tv("No payment message captured yet. New ones appear here as soon as they arrive.", 15f, INK2).apply { setPadding(0, dp(12), 0, 0) })
        for (r in h.rows) {
            list.addView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL; setPadding(0, dp(12), 0, dp(12)); isClickable = true; minimumHeight = dp(56)
                addView(tv(headline(r), 17f, INK, bold = true))
                addView(tv((r.reference?.let { "Ref $it · " } ?: "") + time(r.atMs), 14f, MUTED))
                addView(tv(r.status.label + (r.reason?.let { ": $it" } ?: ""), 13f, color(r.status), bold = true))
                setOnClickListener { detail(r, h.verified[r.id]) }
            })
            list.addView(android.view.View(this).apply { setBackgroundColor(LINE); layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(1)) })
        }
    }

    private fun confirmed(r: Row) = r.status == Status.VERIFIED || r.status == Status.CONFIRMED || r.status == Status.REVERSED
    private fun etb(minor: Long) = "%,.2f ETB".format(minor / 100.0)
    private fun time(ms: Long) = DateUtils.formatDateTime(this, ms, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_YEAR)
    /** An amount the server has not confirmed is only what the message says, and is worded that way. */
    private fun headline(r: Row): String {
        val provider = r.provider.uppercase().ifEmpty { "Unknown provider" }
        val amount = r.amountMinor
        return when {
            amount != null && confirmed(r) -> "${etb(amount)} · $provider"
            amount != null -> "$provider · message says ${etb(amount)}"
            r.unclear -> "$provider · unclear message"
            else -> "$provider · payment message"
        }
    }
    private fun color(s: Status) = when {
        s == Status.UNCLEAR -> WARN // somebody has to look at it
        s.group == Group.VERIFIED -> OK
        s.group == Group.WITH_SERVER -> INK2
        s.group == Group.WAITING -> WARN
        else -> BAD
    }

    private fun detail(r: Row, p: JSONObject?) {
        AlertDialog.Builder(this).setTitle("Message details").setMessage(buildString {
            appendLine("Status: ${r.status.label}" + (r.reason?.let { " ($it)" } ?: ""))
            appendLine(r.status.meaning)
            appendLine()
            appendLine("Provider: ${r.provider.uppercase().ifEmpty { "not set by the owner" }}")
            appendLine("Received: ${time(r.atMs)}" + (if (r.recovered) " (found by inbox recovery)" else ""))
            r.amountMinor?.let { appendLine((if (confirmed(r)) "Amount: " else "Amount in the message: ") + etb(it)) }
            r.reference?.let { appendLine("Reference: $it") }
            if (p != null) {
                appendLine("Authorized sender: ${if (p.isNull("sender")) "recognized message format (text not kept)" else p.optString("sender")}")
                appendLine()
                append(p.optString("body").takeIf { it.isNotEmpty() && !p.isNull("body") } ?: "Original message text is not available for this payment.")
            }
        }.trim()).setPositiveButton("Close", null).show()
    }

    private companion object {
        const val INK = 0xFF111827.toInt(); const val INK2 = 0xFF374151.toInt(); const val MUTED = 0xFF5B6474.toInt(); const val LINE = 0xFFE3E6EB.toInt()
        const val OK = 0xFF0F7B5A.toInt(); const val WARN = 0xFF9A5B00.toInt(); const val BAD = 0xFFB42318.toInt()
    }
}

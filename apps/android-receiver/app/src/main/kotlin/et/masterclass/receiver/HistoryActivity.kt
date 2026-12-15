package et.masterclass.receiver

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Typeface
import android.os.Bundle
import android.text.format.DateUtils
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/**
 * Verified payment history. Lists only what the authenticated backend reported as status "verified" on the last sync
 * (HistoryStore); a captured, parsed or uploaded message is not a payment until the backend says so. Read-only.
 */
class HistoryActivity : Activity() {
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun tv(s: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = s; textSize = size; setTextColor(color); if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "Payment history"
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(48), dp(16), dp(24)) }
        list.addView(tv("Verified payments", 22f, INK, bold = true))
        list.addView(tv("Only payments the server has verified. Newest first. Messages waiting for review are not listed.", 13f, MUTED).apply { setPadding(0, dp(4), 0, dp(12)) })
        val payments = runCatching { JSONObject(HistoryStore(this).load() ?: "").getJSONArray("payments") }.getOrNull()
        val rows = (0 until (payments?.length() ?: 0)).map { payments!!.getJSONObject(it) }
            .filter { it.optString("status") == "verified" }
            .sortedByDescending { it.optString("verifiedAt") }
        if (rows.isEmpty()) list.addView(tv("No verified payments yet. They appear here after the server verifies them and the phone syncs.", 15f, INK2))
        for (r in rows) {
            val etb = r.optLong("amountMinor") / 100.0
            val whenMs = runCatching { java.time.Instant.parse(r.optString("occurredAt")).toEpochMilli() }.getOrDefault(0L)
            list.addView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL; setPadding(0, dp(12), 0, dp(12)); isClickable = true; minimumHeight = dp(56)
                addView(tv("%,.2f ETB · %s".format(etb, r.optString("provider").uppercase()), 17f, INK, bold = true))
                addView(tv("Ref ${r.optString("reference")} · ${DateUtils.formatDateTime(this@HistoryActivity, whenMs, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_SHOW_YEAR)}", 14f, MUTED))
                addView(tv("Verified", 13f, OK, bold = true))
                setOnClickListener { detail(r) }
            })
            list.addView(android.view.View(this).apply { setBackgroundColor(LINE); layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(1)) })
        }
        setContentView(ScrollView(this).apply { setBackgroundColor(0xFFF4F5F7.toInt()); addView(list, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) })
    }

    private fun detail(r: JSONObject) {
        val body = r.optString("body").takeIf { it.isNotEmpty() && !r.isNull("body") }
        AlertDialog.Builder(this).setTitle("Payment details").setMessage(buildString {
            appendLine("Status: Verified by the server")
            appendLine("Provider: ${r.optString("provider").uppercase()}")
            appendLine("Authorized sender: ${if (r.isNull("sender")) "recognized message format (text not kept)" else r.optString("sender")}")
            appendLine("Reference: ${r.optString("reference")}")
            appendLine("Amount: %,.2f ETB".format(r.optLong("amountMinor") / 100.0))
            appendLine("Received: ${r.optString("occurredAt")}")
            appendLine()
            append(body ?: "Original message text is not available for this payment.")
        }).setPositiveButton("Close", null).show()
    }

    private companion object { const val INK = 0xFF111827.toInt(); const val INK2 = 0xFF374151.toInt(); const val MUTED = 0xFF5B6474.toInt(); const val LINE = 0xFFE3E6EB.toInt(); const val OK = 0xFF0F7B5A.toInt() }
}

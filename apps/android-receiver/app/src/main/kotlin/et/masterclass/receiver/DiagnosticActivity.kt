package et.masterclass.receiver

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import et.masterclass.receiver.parser.DiagSummary
import et.masterclass.receiver.parser.Reconcile
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.concurrent.Executors

/**
 * MC-036 Diagnostic Center (diagnostic build only). Read-only except for its own journal and test-session markers: it never
 * uploads, replays, approves or changes a payment. "Recover missed payment messages" stays on the main screen.
 */
class DiagnosticActivity : Activity() {
    private val io = Executors.newSingleThreadExecutor()
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var body: LinearLayout
    private var inbox: DiagInbox.Report? = null
    private val sp by lazy { getSharedPreferences("diag", MODE_PRIVATE) }
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun tv(s: CharSequence, size: Float = 14f, color: Int = INK, bold: Boolean = false) = TextView(this).apply {
        text = s; textSize = size; setTextColor(color); if (bold) setTypeface(typeface, Typeface.BOLD); setPadding(0, dp(2), 0, dp(2))
    }
    private fun btn(label: String, onClick: () -> Unit) = Button(this).apply { text = label; isAllCaps = false; setOnClickListener { onClick() } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Diag.init(this)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(40), dp(16), dp(24)) }
        root.addView(tv("Diagnostic Center", 22f, INK, bold = true))
        root.addView(tv("DIAGNOSTIC BUILD ${BuildConfig.VERSION_NAME} · revision ${BuildConfig.GIT_REVISION}", 13f, WARN, bold = true))
        root.addView(tv("Records how each payment SMS moves through this phone, without message text. It never uploads, replays or approves anything.", 13f, MUTED))
        val actions = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, dp(8), 0, dp(8)) }
        actions.addView(btn("Start payment diagnostic test") { startTest() })
        actions.addView(btn("Finish test and show summary") { finishTest() })
        actions.addView(btn("Check missed payment messages (read-only)") { askWindow() })
        actions.addView(btn("Test server connection") { connectionTest() })
        actions.addView(btn("View recent diagnostic history") { history() })
        actions.addView(btn("Export diagnostic report") { export(full = false) })
        actions.addView(btn("Export complete diagnostic package") { export(full = true) })
        actions.addView(btn("Open: App info (battery, data, permissions)") { open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))) })
        actions.addView(btn("Open: Battery optimization list") { open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) })
        actions.addView(btn("Open: Background data for this app") { open(Intent(Settings.ACTION_IGNORE_BACKGROUND_DATA_RESTRICTIONS_SETTINGS, Uri.parse("package:$packageName"))) })
        actions.addView(btn("Open: Date and time") { open(Intent(Settings.ACTION_DATE_SETTINGS)) })
        actions.addView(btn("Refresh") { refresh() })
        root.addView(actions)
        body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(body)
        setContentView(ScrollView(this).apply { setBackgroundColor(0xFFF4F5F7.toInt()); addView(root, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) })
    }

    override fun onResume() { super.onResume(); refresh() }
    override fun onDestroy() { super.onDestroy(); io.shutdown() }

    private fun open(i: Intent) = runCatching { startActivity(i) }.onFailure { toast("This settings screen is not available on this phone.") }
    private fun toast(s: String) = android.widget.Toast.makeText(this, s, android.widget.Toast.LENGTH_LONG).show()
    private fun bg(work: () -> Unit) = io.execute { try { work() } catch (e: Throwable) { Diag.ev("diag.ui", "fail", "exception", exc = e); ui.post { toast("Diagnostic action failed: ${e.javaClass.simpleName}") } } }

    private fun refresh() = bg {
        val checks = DiagSnapshot.collect(this) + DiagSnapshot.work(this)
        val events = Diag.journal()?.read(System.currentTimeMillis() - 7 * 86_400_000L).orEmpty()
        val since = sp.getLong("testStart", 0)
        val summary = if (since > 0) DiagSummary.of(events, since, System.currentTimeMillis()) else null
        val net = events.filter { it.stage == "http" && it.result == "fail" }.takeLast(5)
        val life = events.filter { it.stage.startsWith("process.") || it.stage.startsWith("app.") || it.stage == "crash" || it.stage == "device.rebooted" || it.stage == "work.stopped" }.takeLast(8)
        val sms = events.filter { it.src == "live" && it.stage == "route" || it.stage == "sender.check" && it.result == "skip" || it.stage == "crash" }.takeLast(8)
        ui.post {
            body.removeAllViews()
            if (summary != null) section("Active diagnostic test · ${sp.getString("testLabel", "")} · since ${Instant.ofEpochMilli(since)}") { summaryViews(summary) }
            checks.groupBy { it.section }.toSortedMap().forEach { (s, rows) -> section(s) { rows.forEach { row(it.label, it.value, it.status) } } }
            section("D. Payment message processing (latest)") { if (sms.isEmpty()) row("Live SMS", "none recorded yet", "INFO") else sms.forEach { row("${Instant.ofEpochMilli(it.ts)}", "${it.stage}: ${it.result} · ${it.reason} ${it.info ?: ""} ${it.exc ?: ""}", when (it.result) { "ok" -> "OK"; "fail" -> "WARN"; else -> "INFO" }) } }
            section("G2. Recent network failures") { if (net.isEmpty()) row("Failures", "none recorded", "OK") else net.forEach { row("${Instant.ofEpochMilli(it.ts)}", "${it.reason} · ${it.info ?: ""}", "WARN") } }
            section("H. Lifecycle and exits") { if (life.isEmpty()) row("Events", "none yet", "INFO") else life.forEach { row("${Instant.ofEpochMilli(it.ts)}", "${it.stage} ${it.reason ?: ""} ${it.info ?: ""}", if (it.result == "fail") "WARN" else "INFO") } }
            inbox?.let { r -> section("I. Inbox check (read-only)") { inboxViews(r) } }
        }
    }

    private fun section(title: String, fill: LinearLayout.() -> Unit) {
        body.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(12), dp(10), dp(12), dp(10)); setBackgroundColor(0xFFFFFFFF.toInt())
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(10) }
            addView(tv(title, 16f, INK, bold = true)); fill()
        })
    }

    private fun LinearLayout.row(label: String, value: String, status: String) {
        val (mark, color) = when (status) { "OK" -> "✓" to OK; "WARN" -> "!" to WARN; "BAD" -> "✗" to BAD; "MANUAL" -> "?" to WARN; else -> "·" to MUTED }
        addView(tv("$mark $label", 13f, color, bold = true)); addView(tv(value, 13f, INK2))
    }

    private fun LinearLayout.summaryViews(s: DiagSummary.Session) {
        row("SMS broadcasts seen by the app since the test started", s.broadcasts.toString(), if (s.broadcasts > 0) "OK" else "WARN")
        if (s.note.isNotEmpty()) row("What this means", s.note, "WARN")
        s.outcomes.forEach { o ->
            row("Message ${o.ev?.take(12) ?: o.trace}", "Last completed stage: ${o.lastOk ?: "none"}\nFirst failure: ${o.firstFailure ?: "none"} (${o.reason ?: "-"})" + (if (o.missing.isNotEmpty()) "\nMissing evidence: ${o.missing.joinToString()}" else ""),
                if (o.firstFailure == null) "OK" else "BAD")
            row("Suggested next step (not a confirmed cause)", o.suggestion, "INFO")
        }
    }

    private fun LinearLayout.inboxViews(r: DiagInbox.Report) {
        row("Window", "${Instant.ofEpochMilli(r.fromMs)} to ${Instant.ofEpochMilli(r.toMs)} · recording since ${DiagSnapshot.iso(Diag.since(this@DiagnosticActivity) ?: 0)}", "INFO")
        Reconcile.Outcome.entries.forEach { o -> r.results.count { it.outcome == o }.takeIf { it > 0 }?.let { row("${o.code}. ${o.text}", "$it message(s)", if (o == Reconcile.Outcome.G || o == Reconcile.Outcome.A) "OK" else if (o == Reconcile.Outcome.H) "INFO" else "BAD") } }
        if (r.results.isEmpty()) row("Authorized merchant messages in the window", "none found", "INFO")
        r.results.forEach { row("${Instant.ofEpochMilli(it.row.receivedMs)} · ${r.senderOf[it.row.eventId]}", "${it.outcome.code}: ${it.outcome.text} · ${it.detail}", "INFO") }
        r.otherPaymentLike.forEach { (sender, n) -> row("Payment-looking SMS from a sender that is NOT authorized: \"$sender\"", "$n message(s). Compare with the server's MERCHANT_SMS_SENDERS. Nothing is authorized automatically.", "WARN") }
    }

    private fun startTest() {
        val labels = arrayOf("Telebirr", "CBE")
        AlertDialog.Builder(this).setTitle("Which payment will you test?").setItems(labels) { _, i ->
            bg {
                val now = System.currentTimeMillis()
                val p = Prefs(this)
                sp.edit().putLong("testStart", now).putString("testLabel", labels[i]).apply()
                Diag.ev("test.start", "info", labels[i].lowercase(), Diag.newTrace(), src = "inspection",
                    info = "queue=${EventQueue(this).size()},received=${p.stage("received")},captured=${p.stage("captured")},sent=${p.stage("sent")},accepted=${p.stage("accepted")},senders=${p.senders.sorted().joinToString("+")},consent=${p.captureConsentAt > 0},net=${Diag.network()}")
                ui.post { toast("Test started. Make the ${labels[i]} payment now, wait two minutes, then press Refresh."); refresh() }
            }
        }.setNegativeButton("Cancel", null).show()
    }

    private fun finishTest() {
        if (sp.getLong("testStart", 0) == 0L) { toast("No test is running."); return }
        bg {
            Diag.ev("test.finish", "info", sp.getString("testLabel", "")?.lowercase(), Diag.newTrace(), src = "inspection")
            val f = DiagExport.write(this, full = true, inbox = inbox)
            sp.edit().remove("testStart").apply()
            ui.post { toast("Test finished. Share the package with the founder."); shareOrSay(f); refresh() }
        }
    }

    private fun askWindow() {
        if (checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) { requestPermissions(arrayOf(Manifest.permission.READ_SMS), 7); return }
        val opts = arrayOf("Last 2 hours", "Last 24 hours", "Last 7 days")
        val ms = longArrayOf(2 * 3_600_000L, 86_400_000L, 7 * 86_400_000L)
        AlertDialog.Builder(this).setTitle("Check which period? (read-only)").setItems(opts) { _, i ->
            bg { val r = DiagInbox.check(this, ms[i]); inbox = r; ui.post { refresh(); toast("Inbox checked: ${r.results.size} authorized merchant message(s). Nothing was uploaded.") } }
        }.setNegativeButton("Cancel", null).show()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 7 && grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) askWindow()
    }

    /** Internet, then the server (unsigned /health), then the phone's signature (signed, read-only /device/payments). Creates nothing. */
    private fun connectionTest() = bg {
        val prefs = Prefs(this)
        val net = Diag.network()
        val lines = mutableListOf("Network: $net")
        val base = prefs.serverUrl
        if (net == "none") lines += "Internet unavailable: no active network."
        else if (base == null) lines += "Not paired: no server address."
        else {
            val t0 = System.currentTimeMillis()
            val health = runCatching { (URL(base.trimEnd('/') + "/health").openConnection() as HttpURLConnection).run { connectTimeout = 10_000; readTimeout = 10_000; try { responseCode } finally { disconnect() } } }
            lines += health.fold({ "Server contacted: /health answered HTTP $it in ${System.currentTimeMillis() - t0} ms" }, { "Server unreachable: ${Diag.classify(it)}" })
            if (health.isSuccess) lines += runCatching { ServerApi.post(prefs, "/device/payments", "{}"); "Signed request accepted: this phone's pairing and signature are valid." }
                .getOrElse { e -> if (e is HttpStatusException && e.code == 401) "Authentication refused: ${e.reason ?: "401"} (do not pair again without the admin)." else "Signed request failed: ${(e as? HttpStatusException)?.let { "HTTP ${it.code}" } ?: Diag.classify(e)}" }
            lines += "Note: this proves the connection only. Delivery of a payment SMS is shown per message (acknowledged / not acknowledged)."
        }
        Diag.ev("connection.test", "info", null, Diag.newTrace(), src = "inspection", info = lines.joinToString(" | ").take(380))
        ui.post { AlertDialog.Builder(this).setTitle("Server connection").setMessage(lines.joinToString("\n\n")).setPositiveButton("Close", null).show(); refresh() }
    }

    private fun history() = bg {
        val events = Diag.journal()?.read(System.currentTimeMillis() - 7 * 86_400_000L).orEmpty().takeLast(150).asReversed()
        val text = events.joinToString("\n") { "${Instant.ofEpochMilli(it.ts)} · ${it.stage} · ${it.result} · ${it.reason ?: ""} ${it.info ?: ""} ${it.exc ?: ""}".trim() }.ifEmpty { "No diagnostic events yet." }
        ui.post { AlertDialog.Builder(this).setTitle("Recent diagnostic history (newest first)").setMessage(text).setPositiveButton("Close", null).show() }
    }

    private fun export(full: Boolean) = bg {
        val f = DiagExport.write(this, full, inbox)
        Diag.ev("export", "ok", if (full) "package" else "report", src = "inspection", info = "bytes=${f.length()}")
        ui.post { toast("Export ready (${f.length() / 1024} KB). Choose Telegram or another app."); shareOrSay(f) }
    }

    private fun shareOrSay(f: java.io.File) = runCatching { DiagExport.share(this, f) }.onFailure { toast("Export saved but no app could receive it (${it.javaClass.simpleName}). Install Telegram or a file manager and export again.") }

    private companion object {
        const val INK = 0xFF111827.toInt(); const val INK2 = 0xFF374151.toInt(); const val MUTED = 0xFF5B6474.toInt()
        const val OK = 0xFF0F7B5A.toInt(); const val WARN = 0xFFB45309.toInt(); const val BAD = 0xFFB91C1C.toInt()
    }
}

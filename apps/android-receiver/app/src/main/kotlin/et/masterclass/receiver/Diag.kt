package et.masterclass.receiver

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.app.usage.UsageStatsManager
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.database.Cursor
import android.database.MatrixCursor
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.PowerManager
import android.os.Process
import android.os.StatFs
import android.os.SystemClock
import android.provider.OpenableColumns
import android.provider.Settings
import android.provider.Telephony
import androidx.work.WorkManager
import et.masterclass.receiver.parser.DiagEvent
import et.masterclass.receiver.parser.DiagJournal
import et.masterclass.receiver.parser.DiagStage
import et.masterclass.receiver.parser.DiagSummary
import et.masterclass.receiver.parser.InboxRecovery
import et.masterclass.receiver.parser.IntakeRoute
import et.masterclass.receiver.parser.Json
import et.masterclass.receiver.parser.MerchantCapture
import et.masterclass.receiver.parser.ParseResult
import et.masterclass.receiver.parser.PaymentLog
import et.masterclass.receiver.parser.Reconcile
import et.masterclass.receiver.parser.Sanitize
import et.masterclass.receiver.parser.SmsCounters
import java.io.File
import java.time.Instant
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * MC-ANDROID-LIVE-SMS-DIAGNOSTICS-036: the diagnostic edition's recorder. Every call is a no-op outside a DIAGNOSTIC build,
 * never throws, and never changes what the payment path does. Records go to a private rolling journal (no-backup storage),
 * separate from the payment queue.
 */
object Diag {
    @Volatile private var journal: DiagJournal? = null
    @Volatile var app: Context? = null; private set
    val session: String = "p${Process.myPid()}-${SystemClock.elapsedRealtime() / 1000}"
    @Volatile var lastWorkReason: String = "ok"
    private val seq = java.util.concurrent.atomic.AtomicLong()

    fun init(c: Context) {
        if (journal != null || !BuildConfig.DIAGNOSTIC) return
        synchronized(this) {
            if (journal != null) return
            app = c.applicationContext
            journal = DiagJournal(File(c.applicationContext.noBackupFilesDir, "diag"))
            val sp = c.getSharedPreferences("diag", Context.MODE_PRIVATE)
            if (sp.getLong("since", 0) == 0L) sp.edit().putLong("since", System.currentTimeMillis()).apply()
        }
    }

    fun journal(): DiagJournal? = journal
    /** When this diagnostic build started recording on this phone: nothing earlier can have a trace. */
    fun since(c: Context): Long? = c.getSharedPreferences("diag", Context.MODE_PRIVATE).getLong("since", 0).takeIf { it > 0 }
    fun newTrace(): String = "t" + java.lang.Long.toString(System.currentTimeMillis(), 36) + "-" + seq.incrementAndGet()

    fun ev(stage: String, result: String, reason: String? = null, trace: String? = null, ev: String? = null, src: String? = null,
           dur: Long? = null, attempt: Int? = null, exc: Throwable? = null, info: String? = null) {
        if (!BuildConfig.DIAGNOSTIC) return
        try {
            journal?.append(DiagEvent(System.currentTimeMillis(), SystemClock.elapsedRealtime(), session, stage, result, Sanitize.code(reason), trace, ev, src, dur, attempt,
                exc?.let(Sanitize::exception), Sanitize.code(info, 400)))
        } catch (_: Throwable) {
            // diagnostics must never disturb the payment path
        }
    }

    /** One SMS through screening: why it is captured, ignored, unclear or refused. Unauthorized (personal) senders: shape only, no id. */
    fun intake(trace: String?, src: String, sender: String, body: String, id: String, senders: Set<String>, prefs: Prefs, result: ParseResult, screen: MerchantCapture.Decision, route: IntakeRoute.Route) {
        try {
            val norm = sender.trim().uppercase()
            val authorized = norm in senders
            ev(DiagStage.SENDER, if (authorized) "ok" else "skip", if (authorized) "authorized" else if (senders.isEmpty()) "sender_list_empty" else "sender_not_authorized", trace,
                if (authorized) id else null, src, info = if (authorized) "sender=$norm,rawDiffers=${sender != norm}" else "shape=${Sanitize.senderShape(sender)},listSize=${senders.size}")
            if (!authorized && result !is ParseResult.Credit && result !is ParseResult.Reversal) return
            val consent = prefs.captureConsentAt > 0
            ev(DiagStage.CONSENT, if (consent) "ok" else "skip", if (consent) "consent_on" else "consent_off", trace, id, src)
            ev(DiagStage.PARSE, "info", result.javaClass.simpleName, trace, id, src)
            ev(DiagStage.SCREEN, "info", screen.name, trace, id, src, info = MerchantCapture.features(body))
            ev(DiagStage.ROUTE, if (route.action == IntakeRoute.Action.NONE) "skip" else "ok", route.stage, trace, id, src, info = "action=${route.action}")
            if (route.action == IntakeRoute.Action.NONE) return
            ev(DiagStage.EVENT_ID, "ok", null, trace, id, src)
            val c = app ?: return
            ev(DiagStage.DUPLICATE, "info", when (id) { in EventQueue(c).ids() -> "already_queued"; in prefs.acked -> "already_acknowledged"; else -> "new" }, trace, id, src)
        } catch (_: Throwable) {
        }
    }

    fun network(): String = try {
        val cm = app?.getSystemService(ConnectivityManager::class.java)
        val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
        when {
            caps == null -> "none"
            else -> listOfNotNull(
                "wifi".takeIf { caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) }, "cellular".takeIf { caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) },
                "vpn".takeIf { caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) },
            ).joinToString("+").ifEmpty { "other" } + (if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) "/validated" else "/not_validated")
        }
    } catch (_: Throwable) { "unknown" }

    fun classify(e: Throwable): String = when (e) {
        is java.net.UnknownHostException -> "dns_failed_or_no_internet"
        is java.net.SocketTimeoutException -> "timeout"
        is java.net.ConnectException, is java.net.NoRouteToHostException -> "server_unreachable"
        is javax.net.ssl.SSLException -> "tls_failed"
        is SigningFailed -> "signature_failed"
        is KeystoreUnavailable -> "keystore_unavailable"
        is java.io.IOException -> "io_interrupted"
        is IllegalStateException -> "not_paired_or_state"
        else -> "unexpected:${e.javaClass.simpleName}"
    }
}

/** MC-036: process start, update, reboot (boot count), foreground/background, crashes and Android's own recorded exit reasons. */
class ReceiverApp : Application() {
    override fun onCreate() {
        super.onCreate()
        if (!BuildConfig.DIAGNOSTIC) return
        Diag.init(this)
        val sp = getSharedPreferences("diag", MODE_PRIVATE)
        val boot = runCatching { Settings.Global.getInt(contentResolver, Settings.Global.BOOT_COUNT) }.getOrDefault(-1)
        val procUp = SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()
        Diag.ev("process.start", "info", null, src = "app", info = "pid=${Process.myPid()},bootCount=$boot,uptimeS=${SystemClock.elapsedRealtime() / 1000},processAgeMs=$procUp,version=${BuildConfig.VERSION_NAME}/${BuildConfig.VERSION_CODE}")
        if (sp.getInt("bootCount", boot) != boot) Diag.ev("device.rebooted", "info", "boot_count_changed", src = "app", info = "from=${sp.getInt("bootCount", -1)},to=$boot")
        if (sp.getInt("versionCode", BuildConfig.VERSION_CODE) != BuildConfig.VERSION_CODE) Diag.ev("app.updated", "info", null, src = "app", info = "fromCode=${sp.getInt("versionCode", -1)},to=${BuildConfig.VERSION_CODE}")
        sp.edit().putInt("bootCount", boot).putInt("versionCode", BuildConfig.VERSION_CODE).apply()
        recordExitReasons(sp)
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e -> Diag.ev("crash", "fail", "uncaught", src = "app", exc = e, info = "thread=${Sanitize.code(t.name, 40)}"); previous?.uncaughtException(t, e) }
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            private var started = 0
            override fun onActivityStarted(a: Activity) { if (started++ == 0) Diag.ev("app.foreground", "info", null, src = "app") }
            override fun onActivityStopped(a: Activity) { if (--started == 0) Diag.ev("app.background", "info", null, src = "app") }
            override fun onActivityCreated(a: Activity, b: Bundle?) {}
            override fun onActivityResumed(a: Activity) {}
            override fun onActivityPaused(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        })
    }

    private fun recordExitReasons(sp: android.content.SharedPreferences) {
        if (Build.VERSION.SDK_INT < 30) { Diag.ev("process.exit", "unknown", "exit_reasons_need_android_11", src = "app"); return }
        val seen = sp.getLong("lastExitTs", 0)
        val exits = runCatching { getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(packageName, 0, 16) }.getOrDefault(emptyList())
        for (x in exits.filter { it.timestamp > seen }.sortedBy { it.timestamp }) {
            Diag.ev("process.exit", if (x.reason in setOf(4, 5, 6, 3)) "fail" else "info", exitReason(x.reason), src = "app",
                info = "at=${Instant.ofEpochMilli(x.timestamp)},status=${x.status},importance=${x.importance},pssKB=${x.pss},desc=${Sanitize.code(x.description, 80)}")
        }
        exits.maxOfOrNull { it.timestamp }?.let { sp.edit().putLong("lastExitTs", it).apply() }
    }

    companion object {
        fun exitReason(r: Int) = when (r) {
            1 -> "exit_self"; 2 -> "signaled"; 3 -> "low_memory"; 4 -> "crash"; 5 -> "crash_native"; 6 -> "anr"; 7 -> "initialization_failure"
            8 -> "permission_change"; 9 -> "excessive_resource_usage"; 10 -> "user_requested"; 11 -> "user_stopped"; 12 -> "dependency_died"
            13 -> "other"; 14 -> "freezer"; 15 -> "package_state_change"; 16 -> "package_updated"; else -> "unknown_$r"
        }
    }
}

/** MC-036: read-only sharing of the files this app exported (cache/exports only), so a report can be sent through Telegram. */
class ExportProvider : ContentProvider() {
    private fun file(uri: Uri): File {
        val dir = File(context!!.cacheDir, "exports").canonicalFile
        val f = File(dir, uri.lastPathSegment ?: "").canonicalFile
        require(f.parentFile == dir && f.isFile) { "not an export" }
        return f
    }
    override fun onCreate() = true
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor = ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY)
    override fun getType(uri: Uri) = if (uri.lastPathSegment.orEmpty().endsWith(".zip")) "application/zip" else if (uri.lastPathSegment.orEmpty().endsWith(".json")) "application/json" else "text/plain"
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, sort: String?): Cursor {
        val f = file(uri)
        return MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply { addRow(arrayOf<Any>(f.name, f.length())) }
    }
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0
}

/** One line of the environment snapshot. status: OK, WARN, BAD, INFO or MANUAL ("requires manual verification", never shown as passed). */
data class Check(val section: String, val label: String, val value: String, val status: String)

object DiagSnapshot {
    fun collect(c: Context): List<Check> {
        val out = mutableListOf<Check>()
        fun add(s: String, l: String, v: Any?, st: String = "INFO") { out += Check(s, l, v?.toString() ?: "unavailable", st) }
        val prefs = Prefs(c)
        val A = "A. Device and application"
        add(A, "Build", "DIAGNOSTIC ${BuildConfig.VERSION_NAME} (code ${BuildConfig.VERSION_CODE}) · revision ${BuildConfig.GIT_REVISION}", "WARN")
        add(A, "Device", "${Build.MANUFACTURER} ${Build.MODEL} (${Build.DEVICE})")
        add(A, "Android", "${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}) · security patch ${Build.VERSION.SECURITY_PATCH}")
        add(A, "Firmware", "${Build.DISPLAY} · ${Build.VERSION.INCREMENTAL}")
        val sem = runCatching { Build.VERSION::class.java.getField("SEM_PLATFORM_INT").getInt(null) }.getOrNull()
        add(A, "Samsung One UI", sem?.let { "One UI ${(it - 90000) / 10000}.${(it % 10000) / 100} (SEM_PLATFORM_INT=$it)" } ?: "not a Samsung build, or not readable")
        add(A, "Device pairing", prefs.deviceId?.let { "paired · device …${it.takeLast(6)} · ${if (prefs.pairedAt > 0) "since ${iso(prefs.pairedAt)}" else "before version 0.5.1 (date not recorded)"}" } ?: "NOT paired", if (prefs.deviceId == null) "BAD" else "OK")
        add(A, "Uptime", "device ${SystemClock.elapsedRealtime() / 60000} min · this process ${(SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()) / 1000} s · session ${Diag.session}")
        add(A, "Clock", "now ${Instant.now()} · zone ${java.util.TimeZone.getDefault().id} · server correction ${prefs.clockOffsetMs / 1000} s · automatic time ${runCatching { Settings.Global.getInt(c.contentResolver, Settings.Global.AUTO_TIME) == 1 }.getOrNull()}",
            if (kotlin.math.abs(prefs.clockOffsetMs) > 60_000) "WARN" else "OK")
        val fs = StatFs(c.filesDir.path)
        add(A, "Storage free", "${fs.availableBytes / 1_048_576} MB", if (fs.availableBytes < 100L * 1_048_576) "WARN" else "OK")
        val mi = ActivityManager.MemoryInfo().also { c.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        add(A, "Memory", "${mi.availMem / 1_048_576} MB available · low memory ${mi.lowMemory}", if (mi.lowMemory) "WARN" else "OK")

        val B = "B. Permissions and system settings"
        val pm = c.getSystemService(PowerManager::class.java)
        val bat = c.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        add(B, "Battery", "${c.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)}% · ${if ((bat?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0) "charging" else "on battery"}")
        add(B, "Power saving mode", if (pm.isPowerSaveMode) "ON" else "off", if (pm.isPowerSaveMode) "WARN" else "OK")
        add(B, "Device idle (Doze) now", pm.isDeviceIdleMode, if (pm.isDeviceIdleMode) "WARN" else "INFO")
        add(B, "Battery optimization exemption", if (pm.isIgnoringBatteryOptimizations(c.packageName)) "exempt (unrestricted)" else "optimized (Android may delay background work)", if (pm.isIgnoringBatteryOptimizations(c.packageName)) "OK" else "WARN")
        if (Build.VERSION.SDK_INT >= 28) {
            val restricted = c.getSystemService(ActivityManager::class.java).isBackgroundRestricted
            add(B, "Background restriction", if (restricted) "RESTRICTED by the user or system" else "not restricted", if (restricted) "BAD" else "OK")
            val bucket = c.getSystemService(UsageStatsManager::class.java).appStandbyBucket
            add(B, "App standby bucket", when (bucket) { 5 -> "exempted"; 10 -> "active"; 20 -> "working set"; 30 -> "frequent"; 40 -> "rare"; 45 -> "restricted"; else -> "bucket $bucket" }, if (bucket >= 40) "WARN" else "OK")
        } else add(B, "Background restriction", "needs Android 9", "MANUAL")
        for ((perm, label) in listOf(android.Manifest.permission.RECEIVE_SMS to "Receive SMS permission", android.Manifest.permission.READ_SMS to "Read SMS permission (inbox check and recovery only)")) {
            val ok = c.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED
            add(B, label, if (ok) "granted" else "not granted", if (ok) "OK" else if (perm == android.Manifest.permission.RECEIVE_SMS) "BAD" else "INFO")
        }
        add(B, "Notification permission", "not used by this app")
        add(B, "Samsung 'Sleeping apps' / 'Deep sleeping apps'", "Requires manual verification: Settings › Battery › Background usage limits", "MANUAL")
        add(B, "Samsung 'Put unused apps to sleep'", "Requires manual verification: same screen", "MANUAL")
        add(B, "Samsung app battery setting", "Requires manual verification: App info › Battery › Unrestricted", "MANUAL")

        val G = "G. Network"
        add(G, "Network now", Diag.network(), if (Diag.network().contains("/validated")) "OK" else "WARN")
        if (Build.VERSION.SDK_INT >= 24) {
            val st = c.getSystemService(ConnectivityManager::class.java).restrictBackgroundStatus
            add(G, "Background data", when (st) { 1 -> "allowed (Data Saver off)"; 2 -> "allowed for this app (Data Saver on)"; 3 -> "RESTRICTED (Data Saver on)"; else -> "status $st" }, if (st == 3) "BAD" else "OK")
        }
        add(G, "Server", prefs.serverUrl?.let { Uri.parse(it).host } ?: "not set", if (prefs.serverUrl == null) "BAD" else "INFO")
        add(G, "Last successful server contact", iso(prefs.lastSyncAt), if (prefs.lastSyncAt == 0L) "WARN" else "INFO")
        add(G, "Last successful payment message upload", iso(prefs.lastAckAt), if (prefs.lastAckAt == 0L) "WARN" else "INFO")
        add(G, "Last server refusal", prefs.lastRefusal ?: "none", if (prefs.lastRefusal == null) "OK" else "WARN")

        val C = "C. SMS capture configuration"
        add(C, "Authorized senders (from the server)", prefs.senders.sorted().joinToString(", ").ifEmpty { "NONE yet: payment SMS cannot be recognized" }, if (prefs.senders.isEmpty()) "BAD" else "OK")
        add(C, "Sender list last updated", iso(prefs.sendersAt), if (prefs.sendersAt == 0L) "WARN" else "INFO")
        add(C, "Capture consent", if (prefs.captureConsentAt > 0) "on since ${iso(prefs.captureConsentAt)}" else "OFF", if (prefs.captureConsentAt > 0) "OK" else "BAD")
        add(C, "Merchant account links (this pairing)", prefs.linked?.sorted()?.joinToString(", ")?.ifEmpty { "none" } ?: "unknown (no status reply yet)", if (prefs.linked?.contains("telebirr") == true) "OK" else "WARN")
        add(C, "Last live SMS stage", prefs.lastSeenStage ?: "none since pairing")

        val E = "E. Local queue"
        val q = EventQueue(c)
        add(E, "Waiting items", "${q.size()} of ${EventQueue.MAX}" + (q.oldestMillis()?.let { " · oldest ${(System.currentTimeMillis() - it) / 60000} min" } ?: ""), if (q.size() == 0) "OK" else "WARN")
        add(E, "Queue key", runCatching { if (EventQueue.existingKey() != null) "present" else "not created yet" }.getOrElse { "Keystore error: ${it.javaClass.simpleName}" })
        add(E, "Dropped (queue full or storage failure)", prefs.dropped, if (prefs.dropped > 0) "BAD" else "OK")

        // 039: the running totals, in the words the "Counter meanings" list explains; the old template counters apart and named as such.
        val N = "E2. Payment message counters"
        val n = prefs::stage
        add(N, "Counting since", if (prefs.pairedAt > 0) "this pairing, ${iso(prefs.pairedAt)}" else "not recorded (paired before version 0.5.1). SMS totals can include an older pairing; upload totals count from version 0.5.0. They need not match each other.", if (prefs.pairedAt > 0) "INFO" else "WARN")
        add(N, "SMS seen", SmsCounters.seen(n))
        add(N, "Not forwarded", SmsCounters.notForwarded(n), if (n("ignCaptureOff") > 0) "WARN" else "INFO")
        add(N, "Found by inbox recovery", n("recovered"))
        add(N, "Queued for upload", n("queued"))
        add(N, "Upload attempts", n("sent"))
        add(N, "Server answers", "accepted ${n("accepted")} · duplicate ${n("duplicate")} · refused ${n("rejected")}", if (n("rejected") > 0) "WARN" else "INFO")
        add(N, "Batches without a full answer", n("unacked"))
        val lost = n("unreadable") + n("expired") + n("withdrawn")
        add(N, "Left the queue without reaching the server", "unreadable ${n("unreadable")} · older than 30 days ${n("expired")} · capture turned off ${n("withdrawn")}", if (lost > 0) "BAD" else "OK")
        add(N, "Requests refused", "signature or clock ${n("authRefused")} · format ${n("protocolError")}", if (n("authRefused") + n("protocolError") > 0) "WARN" else "OK")
        add(N, "Payment history on this phone (last 60 days)", PaymentLog.uploadCounts(PaymentHistory.entries(c)))
        add(N, "Payment history with the server's report", PaymentLog.summary(PaymentHistory.load(c).rows))
        add(N, "Legacy counters (old on-phone templates, none installed)", "recognized ${n("parsed")} · format not recognized ${n("unparsed")} · notifications ${n("notifications")}. Zero is normal here.")
        val j = Diag.journal()?.stats()
        add("J. Diagnostic history", "Journal", j?.let { "${it.events} events · ${it.files} day files · ${it.bytes / 1024} KB · oldest ${iso(it.oldestTs ?: 0)} · overflow deletions ${it.overflowFiles} · write failures ${it.writeFailures}" } ?: "not recording",
            if (j == null || j.writeFailures > 0) "WARN" else "OK")
        add("J. Diagnostic history", "Recording since", iso(Diag.since(c) ?: 0))
        return out
    }

    /** F. WorkManager: the scheduled, running, retrying and blocked upload and status work (read-only). */
    fun work(c: Context): List<Check> = listOf("now", "sync", "heartbeat").flatMap { name ->
        val infos = runCatching { WorkManager.getInstance(c).getWorkInfosForUniqueWork(name).get() }.getOrDefault(emptyList())
        if (infos.isEmpty()) listOf(Check("F. Background work", name, "nothing scheduled", if (name == "heartbeat") "BAD" else "INFO"))
        else infos.map { w ->
            val next = if (w.nextScheduleTimeMillis != Long.MAX_VALUE) " · next ${Instant.ofEpochMilli(w.nextScheduleTimeMillis)}" else ""
            val stop = if (Build.VERSION.SDK_INT >= 31 && w.stopReason != -256) " · last stop reason ${w.stopReason}" else ""
            Check("F. Background work", name, "${w.state} · attempts ${w.runAttemptCount} · id ${w.id.toString().take(8)} · needs network=${w.constraints.requiredNetworkType}$next$stop",
                when (w.state) { androidx.work.WorkInfo.State.BLOCKED -> "WARN"; androidx.work.WorkInfo.State.FAILED -> "BAD"; else -> "INFO" })
        }
    }

    fun iso(ms: Long) = if (ms <= 0) "never" else Instant.ofEpochMilli(ms).toString()
}

/** I. Read-only inbox check. Nothing is uploaded, queued or replayed; only counts and outcomes are kept. */
object DiagInbox {
    data class Report(val fromMs: Long, val toMs: Long, val results: List<Reconcile.Result>, val senderOf: Map<String, String>, val otherPaymentLike: Map<String, Int>)

    fun check(c: Context, windowMs: Long): Report {
        val prefs = Prefs(c)
        val now = System.currentTimeMillis()
        val from = now - windowMs
        val senders = prefs.senders
        val rows = mutableListOf<InboxRecovery.Row>()
        val other = mutableMapOf<String, Int>()
        // Only business senders are read: short codes (<= 6 digits) and alphanumeric ids. Personal numbers are excluded by the query.
        c.contentResolver.query(Telephony.Sms.Inbox.CONTENT_URI, arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE_SENT, Telephony.Sms.DATE),
            "${Telephony.Sms.DATE} >= ? AND (LENGTH(TRIM(${Telephony.Sms.ADDRESS})) <= 6 OR ${Telephony.Sms.ADDRESS} GLOB '*[A-Za-z]*')", arrayOf(from.toString()), "${Telephony.Sms.DATE} DESC",
        )?.use { cur ->
            while (cur.moveToNext() && rows.size < InboxRecovery.MAX_ROWS) {
                val addr = cur.getString(0).orEmpty(); val body = cur.getString(1).orEmpty()
                if (addr.trim().uppercase() in senders) rows += InboxRecovery.Row(addr, body, cur.getLong(2), cur.getLong(3))
                // A payment-looking message from a business sender the server has not authorized (for example a new bank alias):
                // shown locally so the owner can compare it with MERCHANT_SMS_SENDERS. Never authorized automatically.
                else if (MerchantCapture.screen(addr, body, setOf(addr.trim().uppercase())) == MerchantCapture.Decision.CAPTURE) other.merge(addr.trim(), 1, Int::plus)
            }
        }
        val events = Diag.journal()?.read(from - 86_400_000L).orEmpty()
        val recs = rows.distinctBy { it.eventId }.map { Reconcile.Row(it.eventId, it.receivedMs) }
        val results = Reconcile.classify(recs, events, EventQueue(c).ids(), prefs.acked, Diag.since(c))
        Diag.ev("inbox.check", "info", null, Diag.newTrace(), src = "inspection",
            info = "windowH=${windowMs / 3_600_000},authorizedRows=${recs.size}," + Reconcile.Outcome.entries.joinToString(",") { o -> "${o.code}=${results.count { it.outcome == o }}" } + ",otherPaymentLikeSenders=${other.size}")
        return Report(from, now, results, rows.associate { it.eventId to it.address.trim().uppercase() }, other)
    }
}

/** K. Export: a human-readable report and a complete package (report + structured JSON + raw journal), shared offline. */
object DiagExport {
    val LIMITS = listOf(
        "Android does not tell an app about an SMS broadcast it never delivered: a missing trace (outcome B) is evidence of non-delivery or that the app could not run, not proof of which.",
        "Samsung 'Sleeping apps', 'Deep sleeping apps' and per-app battery mode cannot be read through public APIs: check them manually.",
        "WorkManager does not expose why Android delayed a job; only state, attempts, next run time and (Android 12+) a stop reason.",
        "DNS, connection and TLS phases are not timed separately (HttpURLConnection); the whole request is timed and its failure classified.",
        "Process exit reasons need Android 11+; a process killed before it could write leaves no trace of its own.",
        "Messages received before this diagnostic build was installed have no trace (outcome H, not B).",
        "Times are the phone clock (UTC) plus the monotonic time since boot; the server correction is shown separately.",
    )

    /** 039: what each number means. The totals only grow; a new pairing starts them again (except "could not be stored"). */
    val MEANINGS = listOf(
        "SMS seen: every SMS Android delivered to this app live, from any sender. Each one is counted in exactly one of: captured, unclear, not forwarded.",
        "Payment messages captured: from an authorized sender, reads as an incoming payment, capture allowed. Queued for upload in full.",
        "Unclear: from an authorized sender with an amount, but not clearly incoming. Only its time and provider are sent; the admin is asked to check.",
        "Not forwarded: from another sender, not an incoming payment (for example a one-time code), or a payment while capture was off.",
        "Found by inbox recovery: queued by Recover missed payment messages. Not part of SMS seen.",
        "Queued for upload: captured + unclear + found by inbox recovery, minus what could not be stored.",
        "Waiting items: the queue right now, not a total.",
        "Upload attempts: a message counts once per request it was part of, so a re-send counts again. Not deliveries.",
        "Accepted: the server has the message. It is a payment candidate, not a verified payment. Duplicate: the server already had it. Refused: the server will not take it; check the merchant statement.",
        "Last successful server contact: any answered request. Last successful payment message upload: a message was accepted, or the server already had it.",
        "Legacy counters: message templates inside older apps. None are installed, so they stay 0 while payments are captured normally.",
    )

    fun write(c: Context, full: Boolean, inbox: DiagInbox.Report?): File {
        val dir = File(c.cacheDir, "exports").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
        val stamp = Instant.now().toString().replace(":", "").substringBefore('.')
        val events = Diag.journal()?.read().orEmpty()
        val snapshot = DiagSnapshot.collect(c) + DiagSnapshot.work(c)
        val session = c.getSharedPreferences("diag", Context.MODE_PRIVATE)
        val since = session.getLong("testStart", 0)
        val summary = if (since > 0) DiagSummary.of(events, since, System.currentTimeMillis()) else null
        val text = buildString {
            appendLine("M_S Trading Payment Receiver · DIAGNOSTIC REPORT")
            appendLine("Version ${BuildConfig.VERSION_NAME} (code ${BuildConfig.VERSION_CODE}) · revision ${BuildConfig.GIT_REVISION} · exported ${Instant.now()}")
            appendLine("Contains no SMS text, references, account numbers or keys. Facts are recorded events; suggestions are labelled.")
            appendLine()
            if (summary != null) {
                appendLine("== Diagnostic test (${session.getString("testLabel", "unlabelled")}) since ${Instant.ofEpochMilli(since)} ==")
                appendLine("SMS broadcasts seen by the app: ${summary.broadcasts}")
                if (summary.note.isNotEmpty()) appendLine(summary.note)
                summary.outcomes.forEach { o ->
                    appendLine("- trace ${o.trace}: last completed stage ${o.lastOk ?: "none"} · first failure ${o.firstFailure ?: "none"} · reason ${o.reason ?: "-"}" + (if (o.missing.isNotEmpty()) " · missing ${o.missing}" else ""))
                    appendLine("  Suggested next step (not a confirmed cause): ${o.suggestion}")
                }
                appendLine()
            }
            snapshot.groupBy { it.section }.forEach { (s, rows) -> appendLine("== $s =="); rows.forEach { appendLine("[${it.status}] ${it.label}: ${it.value}") }; appendLine() }
            if (inbox != null) {
                appendLine("== I. Inbox check ${Instant.ofEpochMilli(inbox.fromMs)} .. ${Instant.ofEpochMilli(inbox.toMs)} (read-only) ==")
                Reconcile.Outcome.entries.forEach { o -> appendLine("${o.code} ${o.text}: ${inbox.results.count { it.outcome == o }}") }
                inbox.results.forEach { appendLine("- ${Instant.ofEpochMilli(it.row.receivedMs)} ${inbox.senderOf[it.row.eventId]} ${it.row.eventId.take(12)}… → ${it.outcome.code} (${it.detail})") }
                if (inbox.otherPaymentLike.isNotEmpty()) appendLine("Payment-looking messages from senders NOT authorized: ${inbox.otherPaymentLike}")
                appendLine()
            }
            appendLine("== Recent events (newest last, at most 300) ==")
            events.takeLast(300).forEach { appendLine("${Instant.ofEpochMilli(it.ts)} ${it.src ?: ""} ${it.stage} ${it.result} ${it.reason ?: ""} ${it.trace ?: ""} ${it.ev?.take(12) ?: ""} ${it.info ?: ""} ${it.exc ?: ""}".replace(Regex(" +"), " ")) }
            appendLine()
            appendLine("== Counter meanings ==")
            MEANINGS.forEach { appendLine("- $it") }
            appendLine()
            appendLine("== Known limitations ==")
            LIMITS.forEach { appendLine("- $it") }
        }
        val report = File(dir, "ms-receiver-diagnostic-$stamp.txt").apply { writeText(text) }
        if (!full) return report
        val json = Json.obj(linkedMapOf(
            "app" to linkedMapOf("version" to BuildConfig.VERSION_NAME, "versionCode" to BuildConfig.VERSION_CODE, "revision" to BuildConfig.GIT_REVISION, "exportedAt" to Instant.now().toString()),
            "snapshot" to snapshot.withIndex().associate { (i, s) -> "%03d".format(i) to linkedMapOf("section" to s.section, "label" to s.label, "value" to s.value, "status" to s.status) },
            "inbox" to (inbox?.results?.withIndex()?.associate { (i, r) -> "%03d".format(i) to linkedMapOf("eventId" to r.row.eventId, "receivedAt" to Instant.ofEpochMilli(r.row.receivedMs).toString(), "sender" to inbox.senderOf[r.row.eventId], "outcome" to r.outcome.code, "detail" to r.detail) } ?: emptyMap<String, Any>()),
            "counterMeanings" to MEANINGS.withIndex().associate { (i, l) -> "%02d".format(i) to l },
            "limitations" to LIMITS.withIndex().associate { (i, l) -> "%02d".format(i) to l },
        ))
        val zip = File(dir, "ms-receiver-diagnostic-package-$stamp.zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            fun put(name: String, bytes: ByteArray) { z.putNextEntry(ZipEntry(name)); z.write(bytes); z.closeEntry() }
            put(report.name, report.readBytes())
            put("snapshot.json", json.toByteArray())
            put("events.jsonl", events.joinToString("\n") { it.toJson() }.toByteArray())
        }
        return zip
    }

    fun share(a: Activity, f: File) {
        val uri = Uri.parse("content://${a.packageName}.diagexport/${f.name}")
        a.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
            type = if (f.name.endsWith(".zip")) "application/zip" else "text/plain"
            putExtra(Intent.EXTRA_STREAM, uri); putExtra(Intent.EXTRA_SUBJECT, f.name)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }, "Share diagnostic report"))
    }
}

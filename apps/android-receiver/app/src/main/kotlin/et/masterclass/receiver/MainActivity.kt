package et.masterclass.receiver

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.pm.PackageManager
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.format.DateUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import et.masterclass.receiver.parser.InboxRecovery
import et.masterclass.receiver.parser.Json
import et.masterclass.receiver.parser.PaymentLog
import et.masterclass.receiver.parser.ReceiverState
import et.masterclass.receiver.parser.ReceiverStatus
import et.masterclass.receiver.parser.SmsCounters
import java.text.DateFormat
import java.util.Date
import kotlin.concurrent.thread

/**
 * Status + pairing screen. One overall state (rules in ReceiverStatus), the details behind it, and pairing in a
 * secondary section. Never shows transaction data, balances or account numbers. Provisional palette, not final brand.
 */
class MainActivity : Activity() {
    private val prefs by lazy { Prefs(this) }
    private val ui = Handler(Looper.getMainLooper())
    private val ticker = object : Runnable { override fun run() { refresh(); ui.postDelayed(this, 30_000) } }

    private lateinit var dot: View
    private lateinit var stateTitle: TextView
    private lateinit var stateText: TextView
    private lateinit var primary: Button
    private lateinit var details: LinearLayout
    private lateinit var settings: LinearLayout
    private lateinit var settingsToggle: TextView
    private lateinit var permissionButton: Button
    private lateinit var recoverButton: Button
    private lateinit var captureText: TextView
    private lateinit var captureButton: Button
    private lateinit var scroll: ScrollView

    /** Scrolls so [v] sits above the keyboard / navigation bar (the scroll view's bottom padding). */
    private fun reveal(v: View) {
        val r = Rect(); v.getDrawingRect(r); scroll.offsetDescendantRectToMyCoords(v, r)
        val visible = scroll.height - scroll.paddingBottom
        val want = r.bottom + dp(24) - visible
        if (want > scroll.scrollY) scroll.smoothScrollTo(0, want)
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun rounded(fill: Int, radius: Int, stroke: Int? = null) = GradientDrawable().apply {
        setColor(fill); cornerRadius = dp(radius).toFloat(); stroke?.let { setStroke(dp(1), it) }
    }
    private fun text(s: CharSequence = "", size: Float = 15f, color: Int = INK, bold: Boolean = false) = TextView(this).apply {
        text = s; textSize = size; setTextColor(color); if (bold) setTypeface(typeface, Typeface.BOLD); setLineSpacing(0f, 1.15f)
    }
    private fun button(label: String, filled: Boolean, onClick: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 16f; setTypeface(typeface, Typeface.BOLD); minHeight = dp(52); stateListAnimator = null
        setTextColor(if (filled) WHITE else NAVY); background = if (filled) rounded(NAVY, 10) else rounded(WHITE, 10, BORDER)
        setOnClickListener { onClick() }
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(12) }
    }
    private fun card() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL; background = rounded(WHITE, 14, LINE); setPadding(dp(18), dp(18), dp(18), dp(18))
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { setMargins(dp(16), dp(16), dp(16), 0) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(BG); setPadding(0, 0, 0, dp(24)) }

        // Header: navy, drawn under the status bar; its top padding is set from the real inset below.
        val header = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(NAVY); setPadding(dp(20), dp(20), dp(20), dp(22)) }
        val brand = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        brand.addView(ImageView(this).apply {
            setImageResource(R.mipmap.ic_launcher); background = rounded(WHITE, 10); setPadding(dp(4), dp(4), dp(4), dp(4))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LinearLayout.LayoutParams(dp(44), dp(44)).apply { marginEnd = dp(14) }
        })
        brand.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(text("M_S Trading", 20f, WHITE, bold = true))
            addView(text("Payment receiver", 14f, HEADER_MUTED))
            layoutParams = LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f) // takes the leftover width, so a long title wraps instead of pushing the version off screen
        })
        // The installed versionName from the build; the synthetic suffix is dropped here because the banner below already says it.
        val shown = if (BuildConfig.DIAGNOSTIC) BuildConfig.VERSION_NAME.removeSuffix("-synthetic") else BuildConfig.VERSION_NAME.substringBefore('-')
        brand.addView(text("v$shown", 13f, HEADER_MUTED, bold = true).apply {
            maxLines = 1; contentDescription = "Version $shown"
            layoutParams = LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(8) }
        })
        header.addView(brand)
        if (BuildConfig.DIAGNOSTIC) header.addView(text("DIAGNOSTIC BUILD · revision ${BuildConfig.GIT_REVISION} · records processing evidence, never message text", 12f, WARN, bold = true))
        if (BuildConfig.SYNTHETIC) header.addView(text("SYNTHETIC TEST BUILD · not for real payments", 12f, WARN, bold = true).apply {
            background = rounded(WARN_BG, 20); setPadding(dp(12), dp(5), dp(12), dp(5)); letterSpacing = 0.03f
            layoutParams = LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = dp(16) }
        })
        root.addView(header)

        // Overall status: colour is always paired with a word, never the only signal.
        val status = card()
        val titleRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        dot = View(this).apply { layoutParams = LinearLayout.LayoutParams(dp(14), dp(14)).apply { marginEnd = dp(10) }; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
        stateTitle = text(size = 22f, bold = true)
        titleRow.addView(dot); titleRow.addView(stateTitle)
        status.addView(text("Overall status", 13f, MUTED, bold = true))
        status.addView(titleRow.apply { setPadding(0, dp(6), 0, dp(6)) })
        stateText = text(size = 15f, color = INK2)
        status.addView(stateText)
        primary = button("Sync now", true) {}
        status.addView(primary)
        root.addView(status)

        details = card()
        root.addView(details)

        // MC-SMS-FASTTRACK-002: informed consent for merchant-payment message capture, and the verified history.
        val capture = card()
        capture.addView(text("Payment message capture", 13f, MUTED, bold = true))
        captureText = text(size = 15f, color = INK2).apply { setPadding(0, dp(6), 0, 0) }
        capture.addView(captureText)
        captureButton = button("", false) { toggleCapture() }
        capture.addView(captureButton)
        recoverButton = button("Recover missed payment messages", false) { confirmRecovery() }
        capture.addView(recoverButton)
        capture.addView(button("Payment history", false) { startActivity(android.content.Intent(this, HistoryActivity::class.java)) })
        if (BuildConfig.DIAGNOSTIC) capture.addView(button("Diagnostic Center", false) { startActivity(android.content.Intent(this, DiagnosticActivity::class.java)) })
        root.addView(capture)

        // Secondary: server address, pairing and permission. Open by default only while the phone is unpaired.
        val setup = card()
        settingsToggle = text(size = 16f, color = NAVY, bold = true).apply {
            minHeight = dp(44); gravity = Gravity.CENTER_VERTICAL; isClickable = true; isFocusable = true
            setOnClickListener { settings.visibility = if (settings.visibility == View.VISIBLE) View.GONE else View.VISIBLE; refresh() }
        }
        setup.addView(settingsToggle)
        settings = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = if (prefs.deviceId == null) View.VISIBLE else View.GONE }
        val server = EditText(this).apply { hint = "https://…"; setText(prefs.serverUrl ?: ""); inputType = InputType.TYPE_TEXT_VARIATION_URI; textSize = 16f; minHeight = dp(48) }
        val code = EditText(this).apply { hint = "Code from the admin (/paircode)"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS; textSize = 16f; minHeight = dp(48) }
        settings.addView(text("Server address", 13f, MUTED, bold = true).apply { setPadding(0, dp(10), 0, 0); labelFor = View.generateViewId().also { server.id = it } })
        settings.addView(server)
        settings.addView(text("Pairing code", 13f, MUTED, bold = true).apply { setPadding(0, dp(12), 0, 0); labelFor = View.generateViewId().also { code.id = it } })
        settings.addView(code)
        settings.addView(button("Pair this phone", false) { confirmPair(server.text.toString().trim(), code.text.toString().trim().uppercase()) })
        settings.addView(text("Pairing creates a new device key. If this phone was already paired, the old pairing stops working once the new code is accepted.", 13f, MUTED).apply { setPadding(0, dp(8), 0, 0) })
        permissionButton = button("Grant SMS permission", false) { requestPermissions(arrayOf(Manifest.permission.RECEIVE_SMS), 1) }
        settings.addView(permissionButton)
        // QA build only: second channel for messages that arrive as chat (RCS) notifications instead of SMS (WO-161).
        if (BuildConfig.SYNTHETIC) settings.addView(button("Notification access (test build)", false) { startActivity(android.content.Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) })
        setup.addView(settings)
        root.addView(setup)

        root.addView(text("Version ${BuildConfig.VERSION_NAME} · ${if (BuildConfig.SYNTHETIC) "synthetic test build" else "production build"}", 12f, MUTED).apply {
            gravity = Gravity.CENTER; setPadding(dp(16), dp(20), dp(16), 0)
        })

        // targetSdk 35 draws edge-to-edge: a fixed navy strip sits behind the status bar/cutout so scrolled content never
        // passes under the clock; the scroll view is padded by the side, navigation bar and keyboard insets.
        val statusStrip = View(this).apply { setBackgroundColor(NAVY) }
        val scroll = ScrollView(this).apply {
            clipToPadding = false; isFillViewport = true; setBackgroundColor(BG)
            addView(root)
            setOnApplyWindowInsetsListener { v, insets ->
                val (l, t, r, b) = if (Build.VERSION.SDK_INT >= 30) {
                    insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()).let { listOf(it.left, it.top, it.right, it.bottom) }
                } else {
                    @Suppress("DEPRECATION")
                    listOf(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                }
                v.setPadding(l, 0, r, b)
                statusStrip.layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, t)
                // Keyboard opened or closed: keep the field being typed in visible above it (after the new padding is laid out).
                v.postDelayed({ v.findFocus()?.let { reveal(it) } }, 150)
                insets
            }
        }
        this.scroll = scroll
        val onFocus = View.OnFocusChangeListener { f, has -> if (has) scroll.postDelayed({ reveal(f) }, 300) }
        server.onFocusChangeListener = onFocus; code.onFocusChangeListener = onFocus
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setBackgroundColor(BG)
            addView(statusStrip, LinearLayout.LayoutParams(MATCH_PARENT, 0))
            addView(scroll, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        })
        // Light status-bar icons on the navy header; dark navigation-bar icons on the light page.
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.setSystemBarsAppearance(WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
        }
    }

    override fun onStart() {
        super.onStart()
        // After an app update, a restart or a reboot: keep the heartbeat scheduled and upload anything already queued
        // (only the app's own queue; the inbox is never read). Same unique works, so this never duplicates them.
        if (prefs.deviceId != null) {
            SyncWorker.schedulePeriodic(this)
            if (EventQueue(this).size() > 0) SyncWorker.enqueue(this)
        }
        thread { PaymentHistory.maintain(this); runOnUiThread { refresh() } }
    }

    override fun onResume() { super.onResume(); ui.post(ticker) }
    override fun onPause() { super.onPause(); ui.removeCallbacks(ticker) }
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode == RECOVER && grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) recover()
        else if (requestCode == RECOVER) toast("Recovery needs permission to read SMS. Nothing was read.")
        refresh()
    }

    private fun confirmPair(url: String, code: String) {
        if (prefs.deviceId == null) return pair(url, code)
        AlertDialog.Builder(this).setTitle("Pair this phone again?")
            .setMessage("If the server accepts the code, a new key replaces the current one: the current pairing stops working and messages still waiting upload under the new pairing. If the code is refused, nothing changes.\n\n" +
                "This phone becomes a NEW device for the server: its link to the merchant account must be set up again by the admin before payments are recognized automatically. Pair again only if the admin asked you to.")
            .setPositiveButton("Pair again") { _, _ -> pair(url, code) }.setNegativeButton("Cancel", null).show()
    }

    private fun pair(url: String, code: String) {
        if (!BuildConfig.SYNTHETIC && !url.startsWith("https://")) return toast("Server address must start with https://")
        thread {
            // 034: the new key goes under the OTHER Keystore alias and the server address/device id change only after the server
            // accepts the code. A wrong, used or expired code (or no network) leaves the current pairing working as it was.
            val oldUrl = prefs.serverUrl
            val oldAlias = prefs.keyAlias
            val newAlias = DeviceKey.nextAlias(oldAlias)
            val msg = try {
                prefs.serverUrl = url
                val spki = DeviceKey.generate(newAlias)
                val label = "${Build.MANUFACTURER} ${Build.MODEL}".take(60)
                val res = ServerApi.post(prefs, "/device/pair", Json.obj(mapOf("code" to code, "publicKeySpki" to spki, "label" to label)), signed = false)
                val id = Regex("\"deviceId\":\"(d_[a-z0-9]+)\"").find(res)?.groupValues?.get(1) ?: error("bad response")
                val previous = prefs.deviceId
                prefs.startPairing(id, newAlias, System.currentTimeMillis())
                if (previous != null) DeviceKey.delete(oldAlias)
                SyncWorker.schedulePeriodic(this)
                SyncWorker.enqueue(this, heartbeat = true)
                if (previous == null) "Paired." else "Paired as new device …${id.takeLast(6)}. Ask the admin to link it to the merchant account and revoke …${previous.takeLast(6)}."
            } catch (e: Exception) {
                prefs.serverUrl = oldUrl
                DeviceKey.delete(newAlias)
                "Pairing failed: ${if (e is HttpStatusException && e.code == 401) "code invalid, used or expired" else "check the address and network"}." +
                    (if (prefs.deviceId != null) " The current pairing still works." else "")
            }
            runOnUiThread { toast(msg); refresh() }
        }
    }

    private fun syncNow() {
        SyncWorker.enqueue(this, heartbeat = true) // a manual check always contacts the server
        stateText.text = "Sync requested. The result appears here in a few seconds."
        ui.postDelayed({ refresh() }, 3_000); ui.postDelayed({ refresh() }, 10_000)
    }

    private fun toggleCapture() {
        if (prefs.captureConsentAt > 0) return confirmWithdrawal()
        if (prefs.senders.isEmpty()) return toast("No authorized sender has been configured by the owner yet.")
        AlertDialog.Builder(this).setTitle("Allow payment message capture?")
            .setMessage("With your consent this phone will read NEW incoming text messages from these senders only: ${prefs.senders.joinToString(", ")}.\n\n" +
                "Only a message that looks like an incoming payment is uploaded, in full, over HTTPS to the M_S Trading server for review. For a message with an amount whose direction is unclear, only the time and provider are reported, never its text. One-time codes, verification and account-security messages, and everyone else's messages are never uploaded. Old messages are never read. You can turn this off at any time.")
            .setPositiveButton("I agree") { _, _ -> prefs.captureConsentAt = System.currentTimeMillis(); refresh() }.setNegativeButton("Not now", null).show()
    }

    /**
     * 024: withdrawing consent stops capture AND forwarding. Unsent captured payment messages are deleted from this app's queue
     * (never sent later, even if consent is given again); the phone's own Messages inbox is not touched. Already acknowledged
     * payments stay on the server under its own policy. A network pause is not a withdrawal: use Sync now for that.
     */
    private fun confirmWithdrawal() {
        val waiting = EventQueue(this).size()
        AlertDialog.Builder(this).setTitle("Turn payment message capture off?")
            .setMessage("New payment messages will no longer be read or sent.\n\n" +
                (if (waiting > 0) "Up to $waiting message${if (waiting == 1) "" else "s"} still waiting to upload will be deleted from this app and NOT sent. Payments in them must then be checked by the admin against the merchant statement.\n\n" else "") +
                "Your phone's Messages inbox is not changed. Payments the server already received stay there. Turning capture on again later only captures NEW messages.")
            .setPositiveButton("Turn off and delete unsent") { _, _ ->
                prefs.captureConsentAt = 0 // the sync refuses raw captures from here on, before any removal finishes
                thread {
                    val ids = runCatching { EventQueue(this).removeRaw() }.getOrDefault(emptyList())
                    ids.forEach { PaymentHistory.mark(this, it, PaymentLog.Upload.NOT_SENT, "withdrawn") }
                    if (ids.isNotEmpty()) prefs.count("withdrawn", ids.size)
                    runOnUiThread { refresh() }
                }
                refresh()
            }.setNegativeButton("Keep capture on", null).show()
    }

    /**
     * 034: explicit, per-use consent for reading the inbox. Same senders and same screen as live capture, a bounded window that
     * never reaches before the current capture consent, and READ_SMS only when the merchant taps this (never on its own).
     */
    private fun confirmRecovery() {
        if (prefs.deviceId == null) return toast("Pair this phone first.")
        if (prefs.senders.isEmpty()) return toast("No authorized sender has been configured by the owner yet. Tap Sync now first.")
        if (prefs.captureConsentAt == 0L) return toast("Allow payment message capture first. Recovery only covers messages received while capture was allowed.")
        val since = InboxRecovery.since(System.currentTimeMillis(), prefs.captureConsentAt)
        AlertDialog.Builder(this).setTitle("Recover missed payment messages?")
            .setMessage("This looks in your Messages inbox ONCE for messages from ${prefs.senders.joinToString(", ")} received since " +
                "${DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(since))} (at most 7 days, never before you allowed capture).\n\n" +
                "Only messages that look like an incoming payment are uploaded, exactly like live capture; already uploaded ones are skipped. " +
                "One-time codes, outgoing payments and everyone else's messages are not uploaded. A recovered message is a payment candidate for review, not a verified payment." +
                (if (checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) "\n\nAndroid will now ask you to allow this app to read SMS." else ""))
            .setPositiveButton("Recover") { _, _ ->
                if (checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) recover()
                else requestPermissions(arrayOf(Manifest.permission.READ_SMS), RECOVER)
            }.setNegativeButton("Cancel", null).show()
    }

    private fun recover() {
        stateText.text = "Looking for missed payment messages…"
        thread {
            val msg = try {
                val r = Recovery.run(this)
                when {
                    r.looked == 0 -> "No message from the authorized senders in the recovery window."
                    else -> "Checked ${r.looked} message${if (r.looked == 1) "" else "s"} from the authorized senders: ${r.queued} payment${if (r.queued == 1) "" else "s"} recovered and uploading, " +
                        "${r.unclear} unclear (admin notified, text kept on this phone), ${r.skipped} already uploaded or waiting, ${r.notPayment} not incoming payments (not uploaded)."
                }
            } catch (e: Exception) {
                "Recovery failed on this phone; nothing was uploaded. Try again or tell the admin."
            }
            runOnUiThread { AlertDialog.Builder(this).setTitle("Recovery result").setMessage(msg).setPositiveButton("OK", null).show(); refresh() }
        }
    }

    private fun toast(msg: String) = android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_LONG).show()

    private fun refresh() {
        val now = System.currentTimeMillis()
        val granted = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
        val queued = EventQueue(this).size()
        val paired = prefs.deviceId != null
        val rel = { ms: Long -> DateUtils.getRelativeTimeSpanString(ms, now, DateUtils.MINUTE_IN_MILLIS).toString() }
        val abs = { ms: Long -> DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(ms)) }
        val messages = { n: Int -> "$n payment message${if (n == 1) "" else "s"}" }
        // 034: the server says this device has no active Telebirr link while Telebirr is a configured sender provider.
        val tbUnlinked = prefs.linked?.contains("telebirr") == false && prefs.providers.any { it.endsWith("=telebirr") }
        val state = ReceiverStatus.of(paired, granted, queued, prefs.dropped, prefs.lastSyncAt, prefs.syncFailures, prefs.lastError, now, prefs.captureOn)

        val (title, color, explain) = when (state) {
            ReceiverState.OPERATIONAL -> Triple(if (tbUnlinked) "Connected · link missing" else "Operational", if (tbUnlinked) WARN else OK,
                "Server reached ${rel(prefs.lastSyncAt)}. " + (if (prefs.lastAckAt == 0L) "No payment message has reached the server from this pairing yet." else "Last payment message received by the server ${rel(prefs.lastAckAt)}.") +
                    (if (tbUnlinked) " This phone is not linked to the merchant Telebirr account: its payments are kept for review, not verified automatically. Ask the admin to link it." else ""))
            ReceiverState.SYNC_PENDING -> Triple("Sync pending", WARN, "${messages(queued)} waiting to upload. They upload automatically when the server is reachable.")
            ReceiverState.DISCONNECTED -> Triple("Disconnected", WARN, "${prefs.lastError ?: "Last attempt failed"}. Messages stay safely on this phone until the upload succeeds.")
            ReceiverState.ACTION_REQUIRED -> Triple("Action required", BAD, if (prefs.dropped > 0) "${messages(prefs.dropped)} could not be stored on this phone (queue full or storage failure). Tap Recover missed payment messages, and tell the admin." else prefs.lastError ?: "Check the details below.")
            ReceiverState.PERMISSION_REQUIRED -> Triple("Permission required", BAD, "Allow SMS access so payment messages can be recognized.")
            ReceiverState.CAPTURE_NOT_READY -> Triple("Capture not ready", BAD, if (prefs.senders.isEmpty()) "No authorized sender has reached this phone yet. Payment messages are NOT forwarded. Ask the admin to configure the sender, then tap Sync now." else "Payment message capture is off. Payment messages are NOT forwarded until you allow capture.")
            ReceiverState.UNPAIRED -> Triple("Not paired", BAD, "Pair this phone with a code from the admin before it can receive payments.")
            ReceiverState.STALE -> Triple("Status unknown", WARN, if (prefs.lastSyncAt == 0L) "No successful sync yet. Tap Sync now to check." else "No successful sync for ${rel(prefs.lastSyncAt).removeSuffix(" ago")}. Android may delay background work; tap Sync now to check.")
        }
        dot.background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color) }
        stateTitle.text = title; stateTitle.setTextColor(color); stateText.text = explain
        when (state) {
            ReceiverState.UNPAIRED -> { primary.text = "Set up pairing"; primary.setOnClickListener { settings.visibility = View.VISIBLE; refresh() } }
            ReceiverState.PERMISSION_REQUIRED -> { primary.text = "Grant SMS permission"; primary.setOnClickListener { requestPermissions(arrayOf(Manifest.permission.RECEIVE_SMS), 1) } }
            ReceiverState.CAPTURE_NOT_READY -> if (prefs.senders.isEmpty()) { primary.text = "Sync now"; primary.setOnClickListener { syncNow() } }
                else { primary.text = "Review and allow capture"; primary.setOnClickListener { toggleCapture() } }
            else -> { primary.text = "Sync now"; primary.setOnClickListener { syncNow() } }
        }

        details.removeAllViews()
        details.addView(text("Details", 13f, MUTED, bold = true).apply { setPadding(0, 0, 0, dp(4)) })
        fun row(label: String, value: String, valueColor: Int = INK) {
            if (details.childCount > 1) details.addView(View(this).apply { setBackgroundColor(LINE); layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(1)) })
            details.addView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL; setPadding(0, dp(12), 0, dp(12))
                addView(text(label, 13f, MUTED)); addView(text(value, 16f, valueColor, bold = true))
            })
        }
        row("SMS permission", if (granted) "Granted" else "Missing", if (granted) OK else BAD)
        row("Device pairing", prefs.deviceId?.let { "Paired · device …${it.takeLast(6)}" + (if (prefs.pairedAt > 0) " · since ${abs(prefs.pairedAt)}" else "") } ?: "Not paired", if (paired) INK else BAD)
        // 034: what the server knows about this device's merchant-account link (null = the server is too old to say).
        prefs.linked?.let { row("Merchant account link", if ("telebirr" in it) "Telebirr linked" + (if ("cbe" in it) " · CBE linked" else "") else "Telebirr NOT linked · payments go to review", if ("telebirr" in it) INK else WARN) }
        // 039: first what happened to the payment messages (same words as Payment history), then the running totals behind them.
        row("Payment messages (open Payment history for each one)", PaymentLog.summary(PaymentHistory.load(this).rows))
        row("Last payment message captured", if (prefs.lastSmsAt == 0L) "None yet" else "${rel(prefs.lastSmsAt)} · ${abs(prefs.lastSmsAt)}")
        // Counts only: "0" means no SMS broadcast reached this app at all (e.g. the message came by chat/RCS).
        row("SMS seen by this app" + (if (prefs.pairedAt > 0) " (since this pairing)" else ""), SmsCounters.seen(prefs::stage) + (prefs.lastSeenStage?.let { " · newest: ${STAGE_WORDS[it] ?: it}" } ?: ""))
        if (BuildConfig.SYNTHETIC) {
            val listening = android.provider.Settings.Secure.getString(contentResolver, "enabled_notification_listeners")?.contains(packageName) == true
            row("Notification access (test build)", if (listening) "On · ${prefs.stage("notifications")} recognized" else "Off", if (listening) INK else MUTED)
        }
        // MC-TELEBIRR-RECEIVER-001: why a message was not forwarded. "capture off" counts authorized payment messages that were missed.
        row("Not forwarded", SmsCounters.notForwarded(prefs::stage), if (prefs.stage("ignCaptureOff") > 0) WARN else INK)
        // An unclear message is queued as a notice without its text; the admin is asked to check the merchant statement.
        row("Uploads" + (if (prefs.pairedAt > 0) " (since this pairing)" else ""), "${prefs.stage("queued")} queued" + (if (prefs.stage("recovered") > 0) " (${prefs.stage("recovered")} of them found by inbox recovery)" else "") +
            " · ${prefs.stage("sent")} upload attempts · ${prefs.stage("accepted")} accepted by the server · ${prefs.stage("duplicate")} duplicate · ${prefs.stage("rejected")} refused")
        // Paired before 0.5.1: the totals above started with different app versions (seen on the merchant phone: 43 captured, 27 queued).
        if (paired && prefs.pairedAt == 0L) row("About these totals", "This phone was paired before version 0.5.1. Its SMS totals can include an older pairing, and its upload totals count only from version 0.5.0, so they need not match each other.", INK2)
        row("Last server contact (status check)", if (prefs.lastSyncAt == 0L) "Never" else "${rel(prefs.lastSyncAt)} · ${abs(prefs.lastSyncAt)}")
        row("Last payment message received by server", if (prefs.lastAckAt == 0L) "None from this pairing" else "${rel(prefs.lastAckAt)} · ${abs(prefs.lastAckAt)}", if (prefs.lastAckAt == 0L) WARN else INK)
        lastVerified()?.let { row("Last verified payment", "${rel(it)} · ${abs(it)}") }
        row("Waiting to upload", if (queued == 0) "Nothing waiting" else messages(queued), if (queued == 0) INK else WARN)
        row("Server communication", prefs.lastError ?: if (prefs.lastSyncAt == 0L) "Not tried yet" else "No problem at the last attempt", if (prefs.lastError == null) INK else WARN)
        if (prefs.dropped > 0) row("Could not be stored", "${messages(prefs.dropped)} (queue full or storage failure). Tell the admin.", BAD)
        // 024: items that left the queue WITHOUT reaching the server. Never counted as delivered; the admin checks the merchant statement.
        val undelivered = listOf("unreadable" to "unreadable (could not be decrypted)", "expired" to "older than 30 days", "withdrawn" to "deleted when capture was turned off")
            .filter { prefs.stage(it.first) > 0 }.joinToString(" · ") { "${prefs.stage(it.first)} ${it.second}" }
        if (undelivered.isNotEmpty()) row("Not delivered", "$undelivered. Tell the admin to check these payments in the merchant statement.", BAD)
        queued.takeIf { it > 0 }?.let { EventQueue(this).oldestMillis() }?.let { row("Oldest waiting item", "${rel(it)} · items are dropped, not sent, after 30 days", if (now - it > 3_600_000) WARN else INK) }
        if (prefs.stage("authRefused") > 0) row("Server refusals", "${prefs.stage("authRefused")} · last reason ${prefs.lastRefusal ?: "unknown"}", WARN)
        if (prefs.stage("protocolError") > 0) row("Format errors", "${prefs.stage("protocolError")} uploads refused (HTTP 400). Queued payments are kept; tell the admin.", WARN)

        captureText.text = when {
            prefs.senders.isEmpty() -> "Off. The owner has not configured any authorized sender yet, so no message is captured."
            prefs.captureConsentAt == 0L -> "Off. Authorized senders are configured; capture starts only after you give consent."
            else -> "On for ${prefs.senders.joinToString(", ")}. Captured messages are payment candidates for review, not verified payments."
        }
        captureButton.text = if (prefs.captureConsentAt > 0) "Turn capture off" else "Review and allow capture"
        settingsToggle.text = (if (settings.visibility == View.VISIBLE) "▾  " else "▸  ") + "Settings and pairing"
        permissionButton.visibility = if (granted) View.GONE else View.VISIBLE
        recoverButton.visibility = if (paired && prefs.captureConsentAt > 0) View.VISIBLE else View.GONE
    }

    /** Newest verifiedAt in the backend-reported history (the server's word, never local parsing). */
    private fun lastVerified(): Long? = runCatching {
        val a = (PaymentHistory.report(this) ?: return null).getJSONArray("payments")
        (0 until a.length()).mapNotNull { runCatching { java.time.Instant.parse(a.getJSONObject(it).getString("verifiedAt")).toEpochMilli() }.getOrNull() }.maxOrNull()
    }.getOrNull()

    private companion object {
        const val RECOVER = 2
        val STAGE_WORDS = mapOf("captured" to "captured payment", "ambiguous" to "unclear payment (admin notified)", "parsed" to "recognized payment", "unparsed" to "bank format not recognized",
            "ignSender" to "other sender", "ignNotPayment" to "authorized sender, not an incoming payment", "ignCaptureOff" to "payment while capture was off")
        const val NAVY = 0xFF0F1B2D.toInt()
        const val INK = 0xFF111827.toInt()
        const val INK2 = 0xFF374151.toInt()
        const val MUTED = 0xFF5B6474.toInt()
        const val HEADER_MUTED = 0xFFB9C6D8.toInt()
        const val LINE = 0xFFE3E6EB.toInt()
        const val BORDER = 0xFFC9CED6.toInt()
        const val BG = 0xFFF4F5F7.toInt()
        const val WHITE = 0xFFFFFFFF.toInt()
        const val OK = 0xFF0F7B5A.toInt()
        const val WARN = 0xFF9A5B00.toInt()
        const val WARN_BG = 0xFFFFF4E0.toInt()
        const val BAD = 0xFFB42318.toInt()
    }
}

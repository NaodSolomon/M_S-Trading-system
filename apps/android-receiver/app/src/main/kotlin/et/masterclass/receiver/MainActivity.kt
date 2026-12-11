package et.masterclass.receiver

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import et.masterclass.receiver.parser.Json
import java.text.DateFormat
import java.util.Date
import kotlin.concurrent.thread

/** Status + pairing screen. Shows permission, pairing, last sync, queue and any error; no transaction data. */
class MainActivity : Activity() {
    private lateinit var status: TextView
    private val prefs by lazy { Prefs(this) }
    private val INK = 0xFF1B1B1B.toInt() // brand black (logo), same as the enrollment page text

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (16 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad, pad, pad) }
        // targetSdk 35 draws edge-to-edge: no system action bar (NoActionBar theme); the scroll container is
        // padded by the real status/navigation bar, cutout and keyboard insets so nothing sits under them.
        val scroll = ScrollView(this).apply {
            clipToPadding = false
            addView(root)
            setOnApplyWindowInsetsListener { v, insets ->
                val (l, t, r, b) = if (Build.VERSION.SDK_INT >= 30) {
                    insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()).let { listOf(it.left, it.top, it.right, it.bottom) }
                } else {
                    @Suppress("DEPRECATION")
                    listOf(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                }
                v.setPadding(l, t, r, b)
                insets
            }
        }
        root.addView(TextView(this).apply { text = getString(R.string.app_name); textSize = 22f; setTypeface(typeface, Typeface.BOLD); setTextColor(INK); setPadding(0, 0, 0, pad / 2) })
        status = TextView(this).apply { textSize = 16f; setTextColor(INK) }
        val server = EditText(this).apply { hint = "Server URL (https://…)"; setText(prefs.serverUrl ?: ""); inputType = InputType.TYPE_TEXT_VARIATION_URI }
        val code = EditText(this).apply { hint = "Pairing code from admin (/paircode)"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS }
        root.addView(status)
        root.addView(Button(this).apply { text = "Grant SMS permission"; setOnClickListener { requestPermissions(arrayOf(Manifest.permission.RECEIVE_SMS), 1) } })
        root.addView(server)
        root.addView(code)
        root.addView(Button(this).apply { text = "Pair this phone (new key)"; setOnClickListener { pair(server.text.toString().trim(), code.text.toString().trim().uppercase()) } })
        root.addView(Button(this).apply { text = "Sync now"; setOnClickListener { SyncWorker.enqueue(this@MainActivity); refresh() } })
        setContentView(scroll)
        // Light background: dark status/navigation bar icons so the clock and battery stay readable.
        if (Build.VERSION.SDK_INT >= 30) {
            val dark = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(dark, dark)
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        }
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) = refresh()

    private fun pair(url: String, code: String) {
        if (!BuildConfig.SYNTHETIC && !url.startsWith("https://")) return toast("Server URL must start with https://")
        thread {
            val msg = try {
                prefs.serverUrl = url
                val spki = DeviceKey.regenerate()
                val label = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".take(60)
                val res = ServerApi.post(prefs, "/device/pair", Json.obj(mapOf("code" to code, "publicKeySpki" to spki, "label" to label)), signed = false)
                prefs.deviceId = Regex("\"deviceId\":\"(d_[a-z0-9]+)\"").find(res)?.groupValues?.get(1) ?: error("bad response")
                SyncWorker.schedulePeriodic(this)
                SyncWorker.enqueue(this)
                "Paired."
            } catch (e: Exception) {
                "Pairing failed: ${if (e is HttpStatusException && e.code == 401) "code invalid, used or expired" else "check URL/network"}"
            }
            runOnUiThread { toast(msg); refresh() }
        }
    }

    private fun toast(msg: String) = android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_LONG).show()

    private fun refresh() {
        val fmt = DateFormat.getDateTimeInstance()
        val t = { ms: Long -> if (ms == 0L) "never" else fmt.format(Date(ms)) }
        val granted = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
        status.text = buildString {
            if (BuildConfig.SYNTHETIC) appendLine("SYNTHETIC TEST BUILD: not for real payments")
            appendLine("SMS permission: ${if (granted) "granted" else "MISSING: tap Grant"}")
            appendLine("Paired: ${prefs.deviceId ?: "no"}")
            appendLine("Server: ${prefs.serverUrl ?: "not set"}")
            appendLine("Pending events: ${EventQueue(this@MainActivity).size()}")
            if (prefs.dropped > 0) appendLine("WARNING: ${prefs.dropped} events dropped (queue full). Tell the admin.")
            appendLine("Last payment SMS: ${t(prefs.lastSmsAt)}")
            appendLine("Last successful sync: ${t(prefs.lastSyncAt)}")
            prefs.lastError?.let { appendLine("Problem: $it") }
        }
    }
}

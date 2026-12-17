package et.masterclass.receiver

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import et.masterclass.receiver.parser.Json
import et.masterclass.receiver.parser.ClockSkew
import et.masterclass.receiver.parser.RetryPolicy
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.concurrent.TimeUnit

/** reason: the Worker's refusal code on a 401 (stale, unknown_or_revoked, bad_signature, replay, malformed), if any. */
class HttpStatusException(val code: Int, val reason: String? = null) : Exception("HTTP $code")

/** Signed requests: METHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256(body) with the Keystore key. */
object ServerApi {
    fun post(prefs: Prefs, path: String, body: String, signed: Boolean = true): String {
        // A phone clock more than 5 minutes off made every signed request fail as "stale" (and the app then advised
        // re-pairing, which creates a new device without the merchant-account link). The server's Date header corrects
        // the signing time; one immediate retry after a "stale" refusal uses the corrected time.
        for (attempt in 0..1) {
            try {
                return once(prefs, path, body, signed)
            } catch (e: HttpStatusException) {
                if (attempt == 1 || e.code != 401 || e.reason != "stale") throw e
            }
        }
        error("unreachable")
    }

    private fun once(prefs: Prefs, path: String, body: String, signed: Boolean): String {
        val base = prefs.serverUrl ?: error("not paired")
        require(BuildConfig.SYNTHETIC || base.startsWith("https://")) { "HTTPS required" }
        val conn = URL(base.trimEnd('/') + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.doOutput = true
            conn.setRequestProperty("content-type", "application/json")
            if (signed) {
                val ts = (System.currentTimeMillis() + prefs.clockOffsetMs).toString()
                val nonce = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
                val hash = MessageDigest.getInstance("SHA-256").digest(body.toByteArray()).joinToString("") { "%02x".format(it) }
                conn.setRequestProperty("x-device-id", prefs.deviceId ?: error("not paired"))
                conn.setRequestProperty("x-timestamp", ts)
                conn.setRequestProperty("x-nonce", nonce)
                conn.setRequestProperty("x-signature", DeviceKey.sign("POST\n$path\n$ts\n$nonce\n$hash".toByteArray()))
            }
            conn.outputStream.use { it.write(body.toByteArray()) }
            val code = conn.responseCode
            // Date has 1 s resolution: only a skew beyond a minute is corrected, so normal jitter never moves the clock.
            conn.getHeaderFieldDate("Date", 0L).takeIf { it > 0 }?.let { prefs.clockOffsetMs = ClockSkew.offset(it, System.currentTimeMillis()) }
            if (code !in 200..299) {
                val reason = runCatching { conn.errorStream?.bufferedReader()?.use { it.readText() } }.getOrNull()
                    ?.let { Regex("\"reason\":\"([a-z_]{1,40})\"").find(it)?.groupValues?.get(1) }
                throw HttpStatusException(code, reason)
            }
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }
}

/**
 * Drains the queue in batches; server acks (accepted/duplicate/rejected) are final, anything else retries.
 * Retries are scheduled here with a capped delay (RetryPolicy) instead of WorkManager backoff.
 */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val prefs = Prefs(applicationContext)
        val queue = EventQueue(applicationContext)
        if (prefs.deviceId == null) return Result.success()
        // The periodic heartbeat and the one-time chain are separate unique works; never drain in parallel.
        synchronized(LOCK) {
            Log.i(TAG, "attempt queue=${queue.size()} heartbeat=${inputData.getBoolean(HEARTBEAT, false)}")
            var contacted = false
            return try {
                while (true) {
                    val batch = queue.peek(50)
                    if (batch.isEmpty()) break
                    val res = ServerApi.post(prefs, "/device/events", "{\"events\":${Json.array(batch.map { it.second })}}")
                    prefs.count("sent", batch.size)
                    // Each ack is {"eventId":"...","status":"accepted|duplicate|rejected"}; only an acked id leaves the queue.
                    val acks = runCatching { JSONObject(res).getJSONArray("acks").let { a -> (0 until a.length()).map { a.getJSONObject(it) } } }.getOrDefault(emptyList())
                    val acked = acks.map { it.optString("eventId") }.filter { it.isNotEmpty() }.toSet()
                    if (acked.isEmpty()) return retryLater(prefs, "Server did not acknowledge events; will retry")
                    acks.forEach { a -> a.optString("status").takeIf { it in setOf("accepted", "duplicate", "rejected") }?.let { prefs.count(it) } }
                    prefs.lastAckAt = System.currentTimeMillis()
                    acked.forEach(queue::remove)
                    contacted = true
                }
                if (inputData.getBoolean(HEARTBEAT, false)) { heartbeat(prefs, queue); contacted = true }
                // Only a server reply counts as a successful sync: an empty run proves nothing about the server.
                if (contacted) {
                    prefs.lastSyncAt = System.currentTimeMillis()
                    prefs.lastError = null
                    prefs.syncFailures = 0
                }
                Log.i(TAG, if (contacted) "ok" else "nothing to send (state unchanged)")
                Result.success()
            } catch (e: HttpStatusException) {
                when {
                    // Still stale after the Date-header correction: the clock keeps moving (manual time, travel). Not a pairing problem.
                    e.code == 401 && e.reason == "stale" -> retryLater(prefs, "Phone date and time differ from the server; turn on automatic date and time. Will retry")
                    e.code == 401 || e.code == 400 -> {
                        // Re-pairing makes a NEW device that has no merchant-account link, so it is never the app's first advice.
                        prefs.lastError = when {
                            e.code == 400 -> "Server error 400"
                            e.reason == "unknown_or_revoked" -> "Server refused this phone: its pairing was revoked or replaced. Ask the admin before pairing again."
                            else -> "Server refused this phone's signature (${e.reason ?: "401"}). Tell the admin; do not pair again unless asked."
                        }
                        Log.i(TAG, "failed http=${e.code} reason=${e.reason} (no retry)")
                        Result.failure()
                    }
                    else -> retryLater(prefs, "Server error ${e.code}; will retry")
                }
            } catch (e: Exception) {
                retryLater(prefs, "Offline or unreachable; will retry")
            }
        }
    }

    /** Queues the next attempt (CONNECTED constraint still applies) and ends this run; the queue stays on disk. */
    private fun retryLater(prefs: Prefs, error: String): Result {
        prefs.lastError = error
        val failures = prefs.syncFailures + 1
        prefs.syncFailures = failures
        val delay = RetryPolicy.delaySeconds(failures)
        Log.i(TAG, "failed #$failures; next fast retry ${delay?.let { "in ${it}s" } ?: "none (periodic sync continues)"}")
        // The retry repeats the same check: a failed heartbeat retries as a heartbeat, not as an empty run.
        if (delay != null) enqueue(applicationContext, delay, inputData.getBoolean(HEARTBEAT, false))
        return Result.success()
    }

    private fun heartbeat(prefs: Prefs, queue: EventQueue) {
        val granted = applicationContext.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
        val last = prefs.lastSmsAt.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).toString() }
        val base = mapOf("smsPermission" to granted, "queueDepth" to (queue.size() + prefs.dropped), "appVersion" to BuildConfig.VERSION_NAME, "lastSmsAt" to last)
        val full = base + mapOf(
            "stages" to prefs.stages(), "captureReady" to prefs.captureOn, "clockOffsetS" to (prefs.clockOffsetMs / 1000).toInt(),
            "lastAckAt" to prefs.lastAckAt.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).toString() },
        )
        // Newest first; an older Worker answers 400 to keys it does not know: 022 fields, then WO-160 stages (007A has neither).
        val payloads = listOf(full, base + ("stages" to prefs.stages(Prefs.LEGACY_STAGES)), base)
        var res: String? = null
        for ((i, p) in payloads.withIndex()) {
            try {
                res = ServerApi.post(prefs, "/device/heartbeat", Json.obj(p)); break
            } catch (e: HttpStatusException) {
                if (e.code != 400 || i == payloads.lastIndex) throw e
            }
        }
        val config = runCatching { JSONObject(res!!).getJSONObject("config") }.getOrNull()
        // The owner-configured authorized senders arrive on the signed heartbeat reply (absent from an older Worker = none).
        prefs.senders = runCatching { config!!.getJSONArray("senders").let { a -> (0 until a.length()).map { a.getString(it) }.toSet() } }.getOrDefault(emptySet())
        prefs.providers = runCatching { config!!.getJSONObject("providers").let { o -> o.keys().asSequence().map { "${it.uppercase()}=${o.getString(it)}" }.toSet() } }.getOrDefault(emptySet())
        // Verified history comes only from the backend; an older Worker without the route (404) just leaves it as it was.
        try {
            HistoryStore(applicationContext).save(ServerApi.post(prefs, "/device/payments", "{}"))
        } catch (e: HttpStatusException) {
            if (e.code != 404) throw e
        }
    }

    companion object {
        private const val HEARTBEAT = "heartbeat"
        private const val TAG = "McSync"
        private val LOCK = Any()
        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** One chain ("sync"): a new SMS or "Sync now" runs after any pending attempt, at most 60 s later. */
        fun enqueue(context: Context, delaySeconds: Long = 0, heartbeat: Boolean = false) {
            val req = OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online).setInitialDelay(delaySeconds, TimeUnit.SECONDS)
                .setInputData(androidx.work.workDataOf(HEARTBEAT to heartbeat)).build()
            WorkManager.getInstance(context).enqueueUniqueWork("sync", ExistingWorkPolicy.APPEND_OR_REPLACE, req)
        }

        /** WorkManager persists this across reboots; minimum period is 15 minutes. */
        fun schedulePeriodic(context: Context) {
            val req = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).setConstraints(online)
                .setInputData(androidx.work.workDataOf(HEARTBEAT to true)).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork("heartbeat", ExistingPeriodicWorkPolicy.UPDATE, req)
        }
    }
}

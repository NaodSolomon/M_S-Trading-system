package et.masterclass.receiver

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.work.BackoffPolicy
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
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.concurrent.TimeUnit

class HttpStatusException(val code: Int) : Exception("HTTP $code")

/** Signed requests: METHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256(body) with the Keystore key. */
object ServerApi {
    fun post(prefs: Prefs, path: String, body: String, signed: Boolean = true): String {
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
                val ts = System.currentTimeMillis().toString()
                val nonce = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
                val hash = MessageDigest.getInstance("SHA-256").digest(body.toByteArray()).joinToString("") { "%02x".format(it) }
                conn.setRequestProperty("x-device-id", prefs.deviceId ?: error("not paired"))
                conn.setRequestProperty("x-timestamp", ts)
                conn.setRequestProperty("x-nonce", nonce)
                conn.setRequestProperty("x-signature", DeviceKey.sign("POST\n$path\n$ts\n$nonce\n$hash".toByteArray()))
            }
            conn.outputStream.use { it.write(body.toByteArray()) }
            if (conn.responseCode !in 200..299) throw HttpStatusException(conn.responseCode)
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }
}

/** Drains the queue in batches; server acks (accepted/duplicate/rejected) are final, anything else retries. */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val prefs = Prefs(applicationContext)
        val queue = EventQueue(applicationContext)
        if (prefs.deviceId == null) return Result.success()
        return try {
            while (true) {
                val batch = queue.peek(50)
                if (batch.isEmpty()) break
                val res = ServerApi.post(prefs, "/device/events", "{\"events\":${Json.array(batch.map { it.second })}}")
                // Each ack is {"eventId":"...","status":"..."}; every acked id leaves the queue.
                val acked = Regex("\"eventId\":\"([A-Za-z0-9_-]+)\"").findAll(res).map { it.groupValues[1] }.toSet()
                if (acked.isEmpty()) return Result.retry()
                acked.forEach(queue::remove)
            }
            if (inputData.getBoolean(HEARTBEAT, false)) heartbeat(prefs, queue)
            prefs.lastSyncAt = System.currentTimeMillis()
            prefs.lastError = null
            Result.success()
        } catch (e: HttpStatusException) {
            prefs.lastError = if (e.code == 401) "Server refused this device (revoked or clock wrong). Re-pair." else "Server error ${e.code}"
            if (e.code == 401 || e.code == 400) Result.failure() else Result.retry()
        } catch (e: Exception) {
            prefs.lastError = "Offline or unreachable; will retry"
            Result.retry()
        }
    }

    private fun heartbeat(prefs: Prefs, queue: EventQueue) {
        val granted = applicationContext.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
        val last = prefs.lastSmsAt.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).toString() }
        val body = Json.obj(mapOf("smsPermission" to granted, "queueDepth" to (queue.size() + prefs.dropped), "appVersion" to BuildConfig.VERSION_NAME, "lastSmsAt" to last))
        ServerApi.post(prefs, "/device/heartbeat", body)
    }

    companion object {
        private const val HEARTBEAT = "heartbeat"
        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun enqueue(context: Context) {
            val req = OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online).setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build()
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

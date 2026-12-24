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
import et.masterclass.receiver.parser.DiagStage
import et.masterclass.receiver.parser.PaymentLog
import et.masterclass.receiver.parser.QueuePolicy
import et.masterclass.receiver.parser.RetryPolicy
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.concurrent.TimeUnit

/** MC-036: the Keystore could not sign the request (recorded as signature_failed; handled like any other failure). */
class SigningFailed(cause: Throwable) : Exception("signing failed", cause)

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
        // MC-036: one record per request (path only, never the body): network at request time, duration, classified outcome.
        val t0 = android.os.SystemClock.elapsedRealtime()
        val net = Diag.network()
        val info = "path=$path,signed=$signed,net=$net"
        try {
            val res = request(prefs, path, body, signed)
            Diag.ev(DiagStage.HTTP, "ok", "http_2xx", src = "network", dur = android.os.SystemClock.elapsedRealtime() - t0, info = info)
            return res
        } catch (e: HttpStatusException) {
            Diag.ev(DiagStage.HTTP, "fail", "http_${e.code}" + (e.reason?.let { ":$it" } ?: ""), src = "network", dur = android.os.SystemClock.elapsedRealtime() - t0, info = info)
            throw e
        } catch (e: Exception) {
            Diag.ev(DiagStage.HTTP, "fail", Diag.classify(e), src = "network", dur = android.os.SystemClock.elapsedRealtime() - t0, exc = e, info = info)
            throw e
        }
    }

    private fun request(prefs: Prefs, path: String, body: String, signed: Boolean): String {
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
                val sig = try { DeviceKey.sign(prefs.keyAlias, "POST\n$path\n$ts\n$nonce\n$hash".toByteArray()) } catch (e: Exception) { throw SigningFailed(e) }
                conn.setRequestProperty("x-signature", sig)
            }
            conn.outputStream.use { it.write(body.toByteArray()) }
            val code = conn.responseCode
            // Date has 1 s resolution: only a skew beyond a minute is corrected, so normal jitter never moves the clock.
            conn.getHeaderFieldDate("Date", 0L).takeIf { it > 0 }?.let {
                val before = prefs.clockOffsetMs
                prefs.clockOffsetMs = ClockSkew.offset(it, System.currentTimeMillis())
                if (prefs.clockOffsetMs != before) Diag.ev("clock.offset", "info", "corrected", src = "network", info = "offsetS=${prefs.clockOffsetMs / 1000}")
            }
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
 * Drains the queue in bounded batches (QueuePolicy.BATCH events, at most QueuePolicy.MAX_BODY_BYTES): one upload at a time
 * (single flight). Server acks (accepted/duplicate/rejected) are final for their ids; anything unacknowledged stays and retries.
 * 024: the heartbeat runs even when the event upload fails; expired, consent-withdrawn and malformed items leave the queue with
 * a count (never as delivered); a 400 is a visible protocol incident, never a reason to drop events.
 * Retries are scheduled here with a capped delay (RetryPolicy) instead of WorkManager backoff.
 */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val prefs = Prefs(applicationContext)
        val queue = EventQueue(applicationContext)
        if (prefs.deviceId == null) return Result.success()
        val wantsHeartbeat = inputData.getBoolean(HEARTBEAT, false)
        Diag.init(applicationContext)
        PaymentHistory.maintain(applicationContext)
        val wt = "w-" + id.toString().take(8)
        val t0 = android.os.SystemClock.elapsedRealtime()
        val scheduledAt = inputData.getLong(SCHEDULED_AT, 0)
        val origin = inputData.getString(ORIGIN) ?: if (wantsHeartbeat) "periodic" else "unknown"
        Diag.ev(DiagStage.WORK_START, "info", origin, wt, src = "worker", attempt = runAttemptCount,
            info = "workId=$id,heartbeat=$wantsHeartbeat,queue=${queue.size()},net=${Diag.network()}" + (if (scheduledAt > 0) ",sinceScheduledMs=${System.currentTimeMillis() - scheduledAt}" else ""))
        val r = run(prefs, queue, wantsHeartbeat, wt)
        Diag.ev(DiagStage.WORK_END, if (Diag.lastWorkReason == "ok") "ok" else "fail", Diag.lastWorkReason, wt, src = "worker", dur = android.os.SystemClock.elapsedRealtime() - t0, info = "queue=${queue.size()},failures=${prefs.syncFailures}")
        return r
    }

    /** MC-036: Android stopped this run (constraints lost, quota, cancellation); the reason code needs Android 12+. */
    override fun onStopped() {
        val reason = if (android.os.Build.VERSION.SDK_INT >= 31) "stopReason=$stopReason" else "stopReason_unavailable_below_android_12"
        Diag.ev(DiagStage.WORK_STOP, "fail", reason, "w-" + id.toString().take(8), src = "worker")
    }

    private fun run(prefs: Prefs, queue: EventQueue, wantsHeartbeat: Boolean, wt: String): Result {
        Diag.lastWorkReason = "ok"
        // The periodic heartbeat and the one-time chain are separate unique works; never drain in parallel.
        synchronized(LOCK) {
            Log.i(TAG, "attempt queue=${queue.size()} heartbeat=$wantsHeartbeat")
            var contacted = false
            var failure: Result? = null
            var refused = false
            var offline = false
            try {
                val d = drain(prefs, queue, wt)
                contacted = d.contacted
                if (!d.complete) failure = retryLater(prefs, "Some events were not acknowledged by the server; they stay queued. Will retry")
            } catch (e: HttpStatusException) {
                refused = e.code == 401 && QueuePolicy.failure(e.code, e.reason) == QueuePolicy.Failure.REFUSED
                Diag.lastWorkReason = "upload:http_${e.code}" + (e.reason?.let { ":$it" } ?: "")
                failure = onHttpFailure(prefs, e, "upload")
            } catch (e: KeystoreUnavailable) {
                Diag.lastWorkReason = "upload:keystore_unavailable"
                failure = retryLater(prefs, "The phone's secure storage is busy; queued payments are kept. Will retry")
            } catch (e: Exception) {
                Diag.lastWorkReason = "upload:" + Diag.classify(e)
                failure = retryLater(prefs, "Offline or unreachable; will retry")
                offline = true
            }
            // Independent of the upload: a failed or refused batch must not silence the phone's health report. Skipped only
            // after a signature refusal (it would be refused the same way).
            if (wantsHeartbeat && !refused) {
                try {
                    heartbeat(prefs, queue); contacted = true
                    // 039: the status check got through, so the network is back: send the waiting payments now, not at the next retry.
                    if (offline && runCatching { drain(prefs, queue, wt).complete }.getOrDefault(false)) { failure = null; Diag.lastWorkReason = "ok" }
                } catch (e: HttpStatusException) {
                    if (failure == null) { Diag.lastWorkReason = "heartbeat:http_${e.code}"; failure = onHttpFailure(prefs, e, "status report") }
                } catch (e: Exception) {
                    if (failure == null) { Diag.lastWorkReason = "heartbeat:" + Diag.classify(e); failure = retryLater(prefs, "Offline or unreachable; will retry") }
                }
            }
            // 039: one look at what the server made of the messages just sent; otherwise the history waited for the next status check.
            if (contacted && !wantsHeartbeat) runCatching { fetchHistory(prefs) }
            // Only a server reply counts as contact: an empty run proves nothing. A rejected request is never contact.
            if (contacted) prefs.lastSyncAt = System.currentTimeMillis()
            if (contacted && failure == null) {
                prefs.lastError = null
                prefs.syncFailures = 0
            }
            Log.i(TAG, if (failure == null) (if (contacted) "ok" else "nothing to send (state unchanged)") else "incomplete")
            return failure ?: Result.success()
        }
    }

    /** contacted: the server answered at least one upload. complete: every upload this run was fully acknowledged. */
    private class Drain(val contacted: Boolean, val complete: Boolean)

    private fun drain(prefs: Prefs, queue: EventQueue, wt: String): Drain {
        var contacted = false
        var guard = EventQueue.MAX / QueuePolicy.BATCH + EventQueue.MAX // each round removes at least one item or stops
        while (guard-- > 0) {
            val now = System.currentTimeMillis() + prefs.clockOffsetMs
            val lost = { id: String, count: String, reason: String -> prefs.count(count); PaymentHistory.mark(applicationContext, id, PaymentLog.Upload.NOT_SENT, reason) }
            val items = queue.next(QueuePolicy.BATCH) { lost(it, "unreadable", "unreadable") }
            if (items.isEmpty()) break
            val send = mutableListOf<Pair<String, String>>()
            for ((id, json) in items) when (QueuePolicy.disposition(id, json, prefs.captureConsentAt, now)) {
                QueuePolicy.Disposition.SEND -> send += id to json
                QueuePolicy.Disposition.EXPIRED -> { queue.remove(id); lost(id, "expired", "expired"); Diag.ev(DiagStage.QUEUE_DROP, "fail", "expired", wt, id, src = "worker") }
                QueuePolicy.Disposition.WITHDRAWN -> { queue.remove(id); lost(id, "withdrawn", "consent_withdrawn"); Diag.ev(DiagStage.QUEUE_DROP, "fail", "consent_withdrawn", wt, id, src = "worker") }
                QueuePolicy.Disposition.MALFORMED -> { queue.remove(id); lost(id, "unreadable", "malformed"); Diag.ev(DiagStage.QUEUE_DROP, "fail", "malformed", wt, id, src = "worker") }
            }
            if (send.isEmpty()) continue
            val batch = send.take(QueuePolicy.fit(send.map { it.second }))
            batch.forEach { Diag.ev(DiagStage.UPLOAD, "ok", "batch=${batch.size}", wt, it.first, src = "worker", attempt = prefs.syncFailures + 1) }
            prefs.count("sent", batch.size) // upload attempts, not deliveries: counted before the request, so an unanswered one counts too
            PaymentHistory.uploading = batch.map { it.first }.toSet()
            val res = try {
                ServerApi.post(prefs, "/device/events", "{\"events\":${Json.array(batch.map { it.second })}}")
            } finally {
                PaymentHistory.uploading = emptySet()
            }
            contacted = true
            // Each ack is {"eventId":"...","status":"accepted|duplicate|rejected"}; only an acked id of THIS batch leaves the queue.
            val acks = runCatching { JSONObject(res).getJSONArray("acks").let { a -> (0 until a.length()).map { a.getJSONObject(it) } } }.getOrDefault(emptyList())
            val ids = batch.map { it.first }.toSet()
            val acked = acks.filter { it.optString("eventId") in ids && it.optString("status") in setOf("accepted", "duplicate", "rejected") }
            acked.forEach { prefs.count(it.optString("status")) }
            if (acked.any { it.optString("status") != "rejected" }) prefs.lastAckAt = System.currentTimeMillis() // a refused message was not received
            // The result first, then the removal: a screen in between shows the result, never "not recorded".
            acked.forEach { a ->
                val st = a.optString("status")
                PaymentHistory.mark(applicationContext, a.optString("eventId"), PaymentLog.Upload.valueOf(st.uppercase()), if (st == "rejected") a.optString("reason", "none") else null)
                queue.remove(a.optString("eventId"))
                Diag.ev(DiagStage.ACK, if (st == "rejected") "fail" else "ok", if (st == "rejected") "rejected:${a.optString("reason", "none")}" else st, wt, a.optString("eventId"), src = "worker", info = "removedFromQueue=1")
            }
            (ids - acked.map { it.optString("eventId") }.toSet()).forEach { Diag.ev(DiagStage.ACK, "fail", "missing_ack", wt, it, src = "worker", info = "keptInQueue=1") }
            prefs.remember(acked.map { it.optString("eventId") }) // 034: recovery never re-sends what the server already has
            if (acked.size < batch.size) {
                prefs.count("unacked")
                return Drain(contacted = true, complete = false) // the rest retries later; never loop on the same unacknowledged items
            }
        }
        return Drain(contacted, complete = true)
    }

    /** A whole-request failure: counted, explained, retried with backoff where retrying can help. */
    private fun onHttpFailure(prefs: Prefs, e: HttpStatusException, what: String): Result = when (QueuePolicy.failure(e.code, e.reason)) {
        // Still stale after the Date-header correction: the clock keeps moving (manual time, travel). Not a pairing problem.
        QueuePolicy.Failure.CLOCK -> {
            prefs.count("authRefused"); prefs.lastRefusal = "stale"
            retryLater(prefs, "Phone date and time differ from the server; turn on automatic date and time. Will retry")
        }
        QueuePolicy.Failure.REFUSED -> {
            prefs.count("authRefused"); prefs.lastRefusal = QueuePolicy.refusalCode(e.reason)
            // Re-pairing makes a NEW device that has no merchant-account link, so it is never the app's first advice.
            prefs.lastError = if (e.reason == "unknown_or_revoked") "Server refused this phone: its pairing was revoked or replaced. Ask the admin before pairing again."
                else "Server refused this phone's signature (${e.reason ?: "401"}). Tell the admin; do not pair again unless asked."
            Log.i(TAG, "failed http=${e.code} reason=${e.reason} (no fast retry; periodic check continues)")
            Result.failure()
        }
        // The app and the server disagree on the request format: a blocking incident for the owner. Queued payments are kept.
        QueuePolicy.Failure.PROTOCOL -> {
            prefs.count("protocolError")
            retryLater(prefs, "Server refused the $what format (HTTP ${e.code}). Queued payments are kept; tell the admin (app or server update needed). Will retry")
        }
        QueuePolicy.Failure.TRANSIENT -> retryLater(prefs, "Server error ${e.code}; will retry")
    }

    /** Queues the next attempt (CONNECTED constraint still applies) and ends this run; the queue stays on disk. */
    private fun retryLater(prefs: Prefs, error: String): Result {
        prefs.lastError = error
        // 039: a new SMS or a tap starts the waiting time again at 10 s; a failed retry or periodic check stretches it.
        val origin = inputData.getString(ORIGIN)
        val failures = if (origin == null || origin == "retry") prefs.syncFailures + 1 else 1
        prefs.syncFailures = failures
        val delay = RetryPolicy.delaySeconds(failures)
        Log.i(TAG, "failed #$failures; next fast retry ${delay?.let { "in ${it}s" } ?: "none (periodic sync continues)"}")
        // Always with the status check, so a retry that takes the place of another one never drops a failed heartbeat.
        if (delay != null) enqueue(applicationContext, delay, heartbeat = true, origin = "retry", fromRetry = origin == "retry")
        return Result.success()
    }

    private fun heartbeat(prefs: Prefs, queue: EventQueue) {
        val granted = applicationContext.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
        val last = prefs.lastSmsAt.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).toString() }
        val iso = { ms: Long -> ms.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).toString() } }
        val base = mapOf("smsPermission" to granted, "queueDepth" to (queue.size() + prefs.dropped), "appVersion" to BuildConfig.VERSION_NAME, "lastSmsAt" to last)
        val v022 = base + mapOf("captureReady" to prefs.captureOn, "clockOffsetS" to (prefs.clockOffsetMs / 1000).toInt(), "lastAckAt" to iso(prefs.lastAckAt))
        val v024 = v022 + mapOf(
            "stages" to prefs.stages(Prefs.STAGES_024), "consent" to (prefs.captureConsentAt > 0), "lastRefusal" to prefs.lastRefusal, "lastSyncAt" to iso(prefs.lastSyncAt),
            "oldestQueuedS" to queue.oldestMillis()?.let { ((System.currentTimeMillis() - it) / 1000).coerceIn(0, 100_000_000).toInt() },
        )
        // 039: the queue as it is, drops apart (older Workers get the sum), and since when the totals count (null = paired before 0.5.1).
        val v039 = v024 + mapOf("stages" to prefs.stages(), "queueDepth" to queue.size(), "dropped" to prefs.dropped, "countersSince" to iso(prefs.pairedAt))
        // Newest first; an older Worker answers 400 to keys it does not know: 024 fields, then 022 fields, then WO-160 stages (007A has neither).
        val payloads = listOf(v039, v024, v022 + ("stages" to prefs.stages(Prefs.STAGES_022)), base + ("stages" to prefs.stages(Prefs.LEGACY_STAGES)), base)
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
        // 034: providers with an ACTIVE merchant-account link for this device; absent from an older Worker (= unknown, not "none").
        prefs.linked = runCatching { config!!.getJSONArray("linked").let { a -> (0 until a.length()).map { a.getString(it) }.toSet() } }.getOrNull()
        prefs.sendersAt = System.currentTimeMillis()
        // MC-036: the authorized sender list the phone now uses (short merchant codes, not personal numbers) and the account links.
        Diag.ev("config.senders", if (prefs.senders.isEmpty()) "fail" else "ok", if (prefs.senders.isEmpty()) "sender_list_empty" else "received", src = "worker",
            info = "senders=${prefs.senders.sorted().joinToString("+")},providers=${prefs.providers.sorted().joinToString("+")},linked=${prefs.linked?.sorted()?.joinToString("+") ?: "unknown"}")
        // Payment states come only from the backend; an older Worker without the route (404) just leaves them as they were.
        try {
            fetchHistory(prefs)
        } catch (e: HttpStatusException) {
            if (e.code != 404) throw e
        }
    }

    private fun fetchHistory(prefs: Prefs) = HistoryStore(applicationContext).save(ServerApi.post(prefs, "/device/payments", "{}"))

    companion object {
        private const val HEARTBEAT = "heartbeat"
        private const val ORIGIN = "origin"
        private const val SCHEDULED_AT = "scheduledAt"
        private const val TAG = "McSync"
        private val LOCK = Any()
        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /**
         * Two chains. "now": a new SMS or "Sync now" waits only for an upload that is already running. "sync": the ONE pending delayed
         * retry; every run sends the whole queue, so one is enough. 039: in a single chain the retries left over from a short outage
         * piled up, and the next payment SMS waited behind them for up to a minute of the customer's two.
         */
        fun enqueue(context: Context, delaySeconds: Long = 0, heartbeat: Boolean = false, origin: String = "manual", trace: String? = null, fromRetry: Boolean = false) {
            val req = OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online).setInitialDelay(delaySeconds, TimeUnit.SECONDS)
                .setInputData(androidx.work.workDataOf(HEARTBEAT to heartbeat, ORIGIN to origin, SCHEDULED_AT to System.currentTimeMillis())).build()
            // A running retry schedules the next one after itself (REPLACE would cancel the run that is asking).
            val policy = if (delaySeconds == 0L || fromRetry) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE
            WorkManager.getInstance(context).enqueueUniqueWork(if (delaySeconds == 0L) "now" else "sync", policy, req)
            Diag.ev(DiagStage.SCHEDULE, "ok", origin, trace, src = "worker", info = "workId=${req.id},delayS=$delaySeconds,heartbeat=$heartbeat,policy=$policy,constraint=CONNECTED")
        }

        /** WorkManager persists this across reboots; minimum period is 15 minutes. */
        fun schedulePeriodic(context: Context) {
            val req = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).setConstraints(online)
                .setInputData(androidx.work.workDataOf(HEARTBEAT to true)).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork("heartbeat", ExistingPeriodicWorkPolicy.UPDATE, req)
        }
    }
}

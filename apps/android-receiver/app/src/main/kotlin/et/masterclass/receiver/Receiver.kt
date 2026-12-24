package et.masterclass.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import et.masterclass.receiver.parser.DiagStage
import et.masterclass.receiver.parser.InboxRecovery
import et.masterclass.receiver.parser.IntakeRoute
import et.masterclass.receiver.parser.MerchantCapture
import et.masterclass.receiver.parser.ParseResult
import et.masterclass.receiver.parser.PaymentLog
import et.masterclass.receiver.parser.Provider
import et.masterclass.receiver.parser.SmsParser
import et.masterclass.receiver.parser.eventId
import et.masterclass.receiver.parser.toEventJson
import java.io.File
import java.security.InvalidKeyException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** New incoming SMS only. Unknown senders, OTPs and debits are dropped here and never leave the phone. */
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // MC-036: recorded before any early return, so an unexpected path is visible. Diagnostics never throw.
        Diag.init(context)
        val trace = Diag.newTrace()
        val t0 = android.os.SystemClock.elapsedRealtime()
        Diag.ev(DiagStage.BROADCAST, "ok", intent.action?.substringAfterLast('.'), trace, src = "live")
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) { Diag.ev(DiagStage.BROADCAST, "skip", "unexpected_action", trace, src = "live"); return }
        val parts = try {
            Telephony.Sms.Intents.getMessagesFromIntent(intent)
        } catch (e: RuntimeException) {
            Diag.ev(DiagStage.DECODE, "fail", "decode_exception", trace, src = "live", exc = e); throw e
        }
        if (parts == null) { Diag.ev(DiagStage.DECODE, "fail", "no_pdus", trace, src = "live"); return }
        Diag.ev(DiagStage.DECODE, "ok", null, trace, src = "live", info = "pdus=${parts.size}")
        // The framework delivers all parts of a concatenated SMS in one broadcast; join per sender.
        for ((sender, msgs) in parts.groupBy { it.originatingAddress.orEmpty() }) {
            val body = msgs.joinToString("") { it.messageBody.orEmpty() }
            Diag.ev(DiagStage.ASSEMBLE, if (body.isEmpty()) "fail" else "ok", if (body.isEmpty()) "empty_body" else null, trace, src = "live", info = "parts=${msgs.size},chars=${body.length}")
            Intake.handle(context, sender, msgs.first().timestampMillis, body, "sms", msgs.size, trace = trace)
        }
        Diag.ev(DiagStage.DONE, "ok", null, trace, src = "live", dur = android.os.SystemClock.elapsedRealtime() - t0)
    }
}

/**
 * The one path for every channel: parse, count, queue what parsed, wake the sync. Counters are numbers only
 * (WO-160 stage diagnostics, MC-TELEBIRR-RECEIVER-001 reasons); message text is queued (encrypted) only for a screened raw
 * capture and never logged. A notification only forwards a recognised credit or reversal: an unrecognised bank message is
 * already reported once by the SMS channel.
 */
object Intake {
    /**
     * Returns the route stage of an SMS (null for a notification). recoveredArrivalMs: 034 inbox recovery, the inbox row's
     * own arrival time (kept as occurredAt, never the recovery time); a recovered message is not counted as a new broadcast.
     */
    fun handle(context: Context, sender: String, ts: Long, body: String, channel: String, parts: Int = 1, recoveredArrivalMs: Long? = null, trace: String? = null): String? {
        val prefs = Prefs(context)
        val src = if (recoveredArrivalMs != null) "recovery" else if (channel == "sms") "live" else channel
        val result = try {
            SmsParser.parse(sender, body, ACTIVE_TEMPLATES)
        } catch (e: RuntimeException) {
            Diag.ev(DiagStage.PARSE, "fail", "parser_exception", trace, src = src, exc = e); throw e
        }
        // The event id keeps the service-centre time (stable across a duplicate broadcast); occurredAt never lies in the future.
        val at = IntakeRoute.occurredAt(ts, recoveredArrivalMs ?: (System.currentTimeMillis() + prefs.clockOffsetMs))
        if (channel != "sms") {
            if (result !is ParseResult.Credit && result !is ParseResult.Reversal) return null
            prefs.count("notifications")
            val id = "ntf-" + eventId(sender, ts, body).removePrefix("sms-")
            toEventJson(result, id, at, BuildConfig.SYNTHETIC, channel)?.let { queue(context, prefs, PaymentLog.Entry(id, providerOf(result, prefs, sender)?.wire.orEmpty(), at, unclear = false, recovered = false, PaymentLog.Upload.QUEUED), it) }
            return null
        }
        val recovered = recoveredArrivalMs != null
        if (!recovered) prefs.count("received")
        // MC-SMS-FASTTRACK-002: an owner-authorized sender's message is screened on the phone; only a positive incoming
        // payment leaves as text, and only after consent. Screening without consent only picks the counter.
        val senders = prefs.senders
        val screen = MerchantCapture.screen(sender, body, senders)
        val route = IntakeRoute.of(result, screen, prefs.captureConsentAt > 0)
        if (BuildConfig.DIAGNOSTIC) Diag.intake(trace, src, sender, body, eventId(sender, ts, body), senders, prefs, result, screen, route)
        if (!recovered) {
            prefs.count(route.stage)
            if (route.stage.startsWith("ign")) prefs.count("ignored") // the pre-022 total, still read by older dashboards
            prefs.lastSeenStage = route.stage
        }
        val id = eventId(sender, ts, body)
        val provider = providerOf(result, prefs, sender)
        val json = when (route.action) {
            IntakeRoute.Action.EVENT -> toEventJson(result, id, at, BuildConfig.SYNTHETIC)
            IntakeRoute.Action.RAW -> MerchantCapture.toRawEventJson(id, sender, body, at, parts)
            IntakeRoute.Action.NOTICE -> provider?.let { toEventJson(ParseResult.Unparsed(it), id, at, BuildConfig.SYNTHETIC) }
            IntakeRoute.Action.NONE -> null
        }
        val entry = PaymentLog.Entry(id, provider?.wire.orEmpty(), at, unclear = route.action == IntakeRoute.Action.NOTICE || result is ParseResult.Unparsed, recovered, PaymentLog.Upload.QUEUED)
        if (json == null) {
            // 039: without a provider not even the notice of an unclear message can be sent; the history says so instead of nobody.
            if (route.action == IntakeRoute.Action.NOTICE) PaymentHistory.captured(context, entry.copy(upload = PaymentLog.Upload.NOT_SENT, reason = "provider_unknown"))
            return route.stage
        }
        queue(context, prefs, entry, json, wake = !recovered, trace = trace)
        if (recovered) prefs.count("recovered")
        return route.stage
    }

    private fun providerOf(result: ParseResult, prefs: Prefs, sender: String): Provider? = when (result) {
        is ParseResult.Credit -> result.provider
        is ParseResult.Reversal -> result.provider
        is ParseResult.Unparsed -> result.provider
        ParseResult.Ignored -> prefs.provider(sender)
    }

    private fun queue(context: Context, prefs: Prefs, entry: PaymentLog.Entry, json: String, wake: Boolean = true, trace: String? = null) {
        PaymentHistory.captured(context, entry)
        // A Keystore or storage failure is counted as a drop (visible on the phone and to the admin) instead of crashing the broadcast.
        if (runCatching { EventQueue(context).add(entry.id, json, trace) }.getOrDefault(false)) prefs.count("queued") else {
            prefs.dropped = prefs.dropped + 1
            PaymentHistory.mark(context, entry.id, PaymentLog.Upload.NOT_SENT, "not_stored")
        }
        if (entry.atMs > prefs.lastSmsAt) prefs.lastSmsAt = entry.atMs
        if (wake) SyncWorker.enqueue(context, origin = "sms", trace = trace)
    }
}

/**
 * MC-ANDROID-SMS-RECOVERY-034: merchant-started recovery of payment SMS the live receiver missed (app stopped, update, pairing
 * gap). Runs only from the explicit "Recover missed payment messages" action after its own consent dialog and READ_SMS. The
 * inbox query itself is limited to the authorized senders and the bounded window, so other people's messages are not even
 * loaded; every selected row then takes the live path (Intake -> MerchantCapture), so only an incoming-payment SMS leaves.
 * Nothing is logged; the result is counts only.
 */
object Recovery {
    data class Summary(val looked: Int, val queued: Int, val unclear: Int, val skipped: Int, val notPayment: Int)

    fun run(context: Context): Summary {
        val prefs = Prefs(context)
        check(context.checkSelfPermission(android.Manifest.permission.READ_SMS) == android.content.pm.PackageManager.PERMISSION_GRANTED) { "READ_SMS not granted" }
        val now = System.currentTimeMillis() + prefs.clockOffsetMs
        val senders = prefs.senders
        if (prefs.captureConsentAt <= 0 || senders.isEmpty()) return Summary(0, 0, 0, 0, 0)
        val rows = mutableListOf<InboxRecovery.Row>()
        val marks = senders.joinToString(",") { "?" }
        context.contentResolver.query(
            Telephony.Sms.Inbox.CONTENT_URI,
            arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE_SENT, Telephony.Sms.DATE),
            "UPPER(TRIM(${Telephony.Sms.ADDRESS})) IN ($marks) AND ${Telephony.Sms.DATE} >= ?",
            (senders.toList() + InboxRecovery.since(now, prefs.captureConsentAt).toString()).toTypedArray(),
            "${Telephony.Sms.DATE} DESC",
        )?.use { c ->
            while (c.moveToNext() && rows.size < InboxRecovery.MAX_ROWS) {
                rows += InboxRecovery.Row(c.getString(0).orEmpty(), c.getString(1).orEmpty(), c.getLong(2), c.getLong(3))
            }
        }
        val known = EventQueue(context).ids() + prefs.acked
        val todo = InboxRecovery.eligible(rows, senders, prefs.captureConsentAt, now, known)
        var queued = 0; var unclear = 0; var notPayment = 0
        for (r in todo) when (Intake.handle(context, r.address, if (r.sentMs > 0) r.sentMs else r.receivedMs, r.body, "sms", recoveredArrivalMs = r.receivedMs, trace = Diag.newTrace())) {
            "captured", "parsed" -> queued++
            "ambiguous", "unparsed" -> unclear++
            else -> notPayment++
        }
        if (todo.isNotEmpty()) SyncWorker.enqueue(context, heartbeat = true, origin = "recovery")
        return Summary(rows.size, queued, unclear, rows.size - todo.size, notPayment)
    }
}

class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("receiver", Context.MODE_PRIVATE)
    var serverUrl: String? get() = sp.getString("server", null); set(v) = sp.edit().putString("server", v).apply()
    var deviceId: String? get() = sp.getString("device", null); set(v) = sp.edit().putString("device", v).apply()
    var lastSmsAt: Long get() = sp.getLong("lastSms", 0); set(v) = sp.edit().putLong("lastSms", v).apply()
    var lastSyncAt: Long get() = sp.getLong("lastSync", 0); set(v) = sp.edit().putLong("lastSync", v).apply()
    var lastError: String? get() = sp.getString("lastError", null); set(v) = sp.edit().putString("lastError", v).apply()
    var dropped: Int get() = sp.getInt("dropped", 0); set(v) = sp.edit().putInt("dropped", v).apply()
    var syncFailures: Int get() = sp.getInt("syncFailures", 0); set(v) = sp.edit().putInt("syncFailures", v).apply()
    /** Informed consent of the merchant-device owner (epoch ms; 0 = capture off) and the owner-configured authorized senders. */
    var captureConsentAt: Long get() = sp.getLong("consentAt", 0); set(v) = sp.edit().putLong("consentAt", v).apply()
    val captureOn: Boolean get() = captureConsentAt > 0 && senders.isNotEmpty()
    var senders: Set<String> get() = sp.getStringSet("senders", emptySet()).orEmpty().toSet(); set(v) = sp.edit().putStringSet("senders", v.map { it.trim().uppercase() }.toSet()).apply()
    /** Provider of each authorized sender ("127=telebirr"), from the heartbeat reply of a 022+ Worker; empty from an older one. */
    /** MC-036: when the authorized sender list last arrived on a status reply (0 = never on this install). */
    var sendersAt: Long get() = sp.getLong("sendersAt", 0); set(v) = sp.edit().putLong("sendersAt", v).apply()
    var providers: Set<String> get() = sp.getStringSet("providers", emptySet()).orEmpty().toSet(); set(v) = sp.edit().putStringSet("providers", v).apply()
    fun provider(sender: String): Provider? = providers.firstOrNull { it.substringBefore('=') == sender.trim().uppercase() }
        ?.substringAfter('=')?.let { wire -> Provider.entries.firstOrNull { it.wire == wire } }
    /** Server clock minus phone clock, from the server's Date header; requests are signed with the corrected time. */
    var clockOffsetMs: Long get() = sp.getLong("clockOffset", 0); set(v) = sp.edit().putLong("clockOffset", v).apply()
    var lastAckAt: Long get() = sp.getLong("lastAck", 0); set(v) = sp.edit().putLong("lastAck", v).apply()
    /** 024: the last whole-request refusal reason code (stale, unknown_or_revoked, bad_signature, replay, malformed, other). */
    var lastRefusal: String? get() = sp.getString("lastRefusal", null); set(v) = sp.edit().putString("lastRefusal", v).apply()
    fun stage(name: String): Int = sp.getInt("stage_$name", 0)
    fun count(name: String, n: Int = 1) = sp.edit().putInt("stage_$name", stage(name) + n).apply()
    fun stages(names: List<String> = ALL_STAGES): Map<String, Int> = names.associateWith(::stage)

    /** 034: Keystore alias of the current signing key. The pre-034 alias is the default, so an APK update keeps the pairing. */
    var keyAlias: String get() = sp.getString("keyAlias", null) ?: DeviceKey.LEGACY_ALIAS; set(v) = sp.edit().putString("keyAlias", v).apply()
    /** 034: when this pairing started (0 = paired before 0.5.1); counters on screen and in the heartbeat are since then. */
    var pairedAt: Long get() = sp.getLong("pairedAt", 0); set(v) = sp.edit().putLong("pairedAt", v).apply()
    /** 034: route stage of the newest live SMS (a reason code, never text), so "seen but not forwarded" is visible at a glance. */
    var lastSeenStage: String? get() = sp.getString("lastSeenStage", null); set(v) = sp.edit().putString("lastSeenStage", v).apply()
    /** 034: providers with an ACTIVE merchant-account link for THIS device, from the heartbeat reply (null = Worker too old to say). */
    var linked: Set<String>? get() = if (sp.contains("linked")) sp.getStringSet("linked", emptySet()).orEmpty().toSet() else null
        set(v) = sp.edit().apply { if (v == null) remove("linked") else putStringSet("linked", v) }.apply()
    /** 034: event ids (hashes only) the server acknowledged; recovery skips them. shortcut: arbitrary eviction past 1000, the server still answers "duplicate" for an evicted id. */
    var acked: Set<String> get() = sp.getStringSet("acked", emptySet()).orEmpty().toSet(); set(v) = sp.edit().putStringSet("acked", v).apply()
    fun remember(ids: Collection<String>) { if (ids.isNotEmpty()) acked = (acked + ids).let { if (it.size > 1000) it.drop(it.size - 1000).toSet() else it } }

    /**
     * 034: a successful (re)pairing is a NEW server device. Its diagnostics start at zero so the new device never shows the old
     * one's captures and acknowledgements. The queue, consent and sender list are kept: queued payments upload under the new pairing.
     */
    fun startPairing(id: String, alias: String, now: Long) {
        sp.edit().apply {
            sp.all.keys.filter { it.startsWith("stage_") }.forEach(::remove)
            listOf("lastAck", "lastRefusal", "lastError", "syncFailures", "lastSync", "linked", "acked", "lastSeenStage").forEach(::remove)
            putString("device", id); putString("keyAlias", alias); putLong("pairedAt", now)
        }.commit()
    }

    companion object {
        /** Accepted by every Worker since WO-160. */
        val LEGACY_STAGES = listOf("received", "ignored", "unparsed", "parsed", "notifications")
        /** MC-TELEBIRR-RECEIVER-001: why a message was not forwarded, and what happened to the ones that were. */
        /** Accepted by every Worker since 022. */
        val STAGES_022 = LEGACY_STAGES + listOf("captured", "ambiguous", "ignSender", "ignNotPayment", "ignCaptureOff", "queued", "sent", "accepted", "duplicate", "rejected")
        /** 024: refusals, partly unacknowledged batches, undecryptable / expired / consent-withdrawn items dropped, upload protocol errors. */
        val STAGES_024 = STAGES_022 + listOf("authRefused", "unacked", "unreadable", "expired", "withdrawn", "protocolError")
        /** 039: messages queued by inbox recovery (part of "queued", not of "captured"). */
        val ALL_STAGES = STAGES_024 + "recovered"
    }
}

/** Device signing identity: P-256 key generated inside Android Keystore; the private key is not exportable. */
object DeviceKey {
    const val LEGACY_ALIAS = "mc_device_sign"
    private fun ks() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** 034: the alias a new pairing generates into; never the one in use, so a failed pairing leaves the working key untouched. */
    fun nextAlias(current: String): String = if (current == LEGACY_ALIAS) "mc_device_sign_b" else LEGACY_ALIAS

    fun delete(alias: String) = runCatching { ks().deleteEntry(alias) }

    /** Returns base64 SPKI of a fresh key under [alias] (rotation = new key + new pairing; old device revoked by admin). */
    fun generate(alias: String): String {
        ks().deleteEntry(alias)
        val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        gen.initialize(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .build(),
        )
        return Base64.encodeToString(gen.generateKeyPair().public.encoded, Base64.NO_WRAP)
    }

    /** DER-encoded ECDSA signature, as the Worker expects. */
    fun sign(alias: String, data: ByteArray): String {
        val key = ks().getKey(alias, null) as? PrivateKey ?: error("device not paired")
        return Base64.encodeToString(Signature.getInstance("SHA256withECDSA").run { initSign(key); update(data); sign() }, Base64.NO_WRAP)
    }
}

/**
 * 039: a file appears complete or not at all (written beside its folder, forced to disk, then renamed). Written in place, a queue file
 * the upload worker read half-way looked damaged and was discarded: a captured payment message lost.
 */
private object WholeFile {
    @Synchronized fun write(root: File, target: File, bytes: ByteArray) {
        val tmp = File(root, "write.tmp")
        java.io.FileOutputStream(tmp).use { it.write(bytes); it.fd.sync() }
        if (!tmp.renameTo(target)) throw java.io.IOException("rename failed")
    }
}

/** The queue key could not be used right now (Keystore busy or unavailable): nothing is discarded, the run retries later. */
class KeystoreUnavailable(cause: Throwable) : Exception("keystore unavailable", cause)

/**
 * Bounded private queue: one AES-GCM (Keystore key) encrypted file per event in no-backup storage.
 * Same event id overwrites (duplicate broadcast = one entry). Holds parsed fields, or the complete text of a screened raw capture.
 * 024: items are read one by one, so a file that can never be decrypted (truncated, tampered, or its key lost) is discarded
 * and counted instead of blocking every later event; a temporary Keystore failure discards nothing. No new key is created to
 * read, there is no insecure fallback, and no text is ever logged.
 */
class EventQueue(context: Context) {
    private val root = context.noBackupFilesDir
    private val dir = File(root, "queue").apply { mkdirs() }

    fun size(): Int = dir.list()?.size ?: 0

    /** File names = event ids (hashes), for recovery's duplicate check. */
    fun ids(): Set<String> = dir.list()?.toSet().orEmpty()

    /** Age of the oldest waiting item (file time), for the status screen and the heartbeat. */
    fun oldestMillis(): Long? = dir.listFiles()?.minOfOrNull { it.lastModified() }

    /** False when full; the caller records the drop so the merchant and admin see it. */
    fun add(eventId: String, json: String, trace: String? = null): Boolean {
        val file = File(dir, eventId)
        val existed = file.exists()
        if (!existed && size() >= MAX) { Diag.ev(DiagStage.WRITE, "fail", "queue_full", trace, eventId, info = "max=$MAX"); return false }
        val t0 = android.os.SystemClock.elapsedRealtime()
        // MC-036: encryption and the file write are recorded separately (same work, same exceptions as before).
        val bytes = try {
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
            c.iv + c.doFinal(json.toByteArray())
        } catch (e: Exception) {
            Diag.ev(DiagStage.ENCRYPT, "fail", if (e is java.security.KeyStoreException || e is java.security.ProviderException || e is InvalidKeyException) "keystore_unavailable" else "encrypt_failed", trace, eventId, exc = e); throw e
        }
        Diag.ev(DiagStage.ENCRYPT, "ok", null, trace, eventId, dur = android.os.SystemClock.elapsedRealtime() - t0)
        try {
            WholeFile.write(root, file, bytes)
        } catch (e: Exception) {
            Diag.ev(DiagStage.WRITE, "fail", "write_failed", trace, eventId, exc = e, info = "freeMB=${dir.usableSpace / 1_048_576}"); throw e
        }
        Diag.ev(DiagStage.WRITE, "ok", if (existed) "same_event_overwritten" else "queued", trace, eventId, info = "queueSize=${size()}")
        return true
    }

    /**
     * Up to n readable items, oldest first. Unreadable files are deleted and their ids reported through onUnreadable.
     * Throws KeystoreUnavailable when the key cannot be used at the moment (retry later; nothing is removed).
     */
    fun next(n: Int, onUnreadable: (String) -> Unit): List<Pair<String, String>> {
        val out = mutableListOf<Pair<String, String>>()
        val key = existingKey()
        for (f in (dir.listFiles() ?: emptyArray()).sortedBy { it.lastModified() }) {
            if (out.size >= n) break
            val plain = try {
                decrypt(f.readBytes(), key ?: throw AEADBadTagException("queue key missing")) // no key but files = key lost
            } catch (e: AEADBadTagException) { null } // tampered, truncated or written with a lost key: can never be read
            catch (e: KeyPermanentlyInvalidatedException) { null }
            catch (e: IllegalArgumentException) { null } // shorter than IV + tag
            catch (e: java.io.IOException) { throw KeystoreUnavailable(e) } // storage hiccup: keep the file
            catch (e: InvalidKeyException) { throw KeystoreUnavailable(e) }
            catch (e: java.security.GeneralSecurityException) { throw KeystoreUnavailable(e) }
            catch (e: java.security.ProviderException) { throw KeystoreUnavailable(e) }
            if (plain == null) { f.delete(); onUnreadable(f.name); Diag.ev(DiagStage.QUEUE_DROP, "fail", "unreadable", null, f.name, src = "worker") } else out += f.name to plain
        }
        return out
    }

    fun remove(eventId: String) {
        File(dir, eventId).delete()
    }

    /** Consent withdrawn: delete every unsent raw capture now; returns their ids (parsed and content-free events stay). */
    fun removeRaw(): List<String> {
        val key = existingKey() ?: return emptyList()
        // Unreadable ones go on the next sync. A file already gone was acknowledged in the meantime, not withdrawn.
        return (dir.listFiles() ?: emptyArray()).filter { f ->
            runCatching { decrypt(f.readBytes(), key) }.getOrNull()?.contains("\"type\":\"sms_raw\"") == true && f.delete()
        }.map { it.name }
    }

    private fun decrypt(bytes: ByteArray, key: SecretKey): String {
        require(bytes.size > 12 + 16) { "truncated" }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12)) }
        return String(c.doFinal(bytes, 12, bytes.size - 12))
    }

    companion object {
        const val MAX = 2000
        private const val ALIAS = "mc_queue_aes"

        /** The queue key only if it exists (reading never creates one). Throws KeystoreUnavailable if the Keystore itself fails. */
        internal fun existingKey(): SecretKey? = try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey(ALIAS, null) as? SecretKey
        } catch (e: Exception) {
            throw KeystoreUnavailable(e)
        }

        /** For writing: the existing key, or a new one on first use (same alias and location as 0.4.0, so upgrades keep it). */
        internal fun key(): SecretKey {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
                init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            }.generateKey()
        }
    }
}

/**
 * What the authenticated backend last reported about this phone's payment messages (/device/payments), exactly as received,
 * AES-GCM encrypted with the queue's Keystore key in no-backup storage. It is replaced wholesale on each successful fetch, so
 * one payment can never appear twice, and it survives restarts. Nothing is written here from local parsing.
 */
class HistoryStore(context: Context) {
    private val root = context.noBackupFilesDir
    private val file = File(root, "verified_history.enc")
    /** When the server last reported (0 = never). */
    fun savedAt(): Long = file.lastModified()
    fun save(json: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, EventQueue.key()) }
        WholeFile.write(root, file, c.iv + c.doFinal(json.toByteArray()))
    }
    fun load(): String? = runCatching {
        val b = file.readBytes()
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, EventQueue.key(), GCMParameterSpec(128, b, 0, 12)) }
        String(c.doFinal(b, 12, b.size - 12))
    }.getOrNull()
}

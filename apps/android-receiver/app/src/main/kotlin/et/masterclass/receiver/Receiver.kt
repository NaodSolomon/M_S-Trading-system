package et.masterclass.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import et.masterclass.receiver.parser.IntakeRoute
import et.masterclass.receiver.parser.MerchantCapture
import et.masterclass.receiver.parser.ParseResult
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
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        // The framework delivers all parts of a concatenated SMS in one broadcast; join per sender.
        for ((sender, msgs) in parts.groupBy { it.originatingAddress.orEmpty() }) {
            Intake.handle(context, sender, msgs.first().timestampMillis, msgs.joinToString("") { it.messageBody.orEmpty() }, "sms", msgs.size)
        }
    }
}

/**
 * The one path for every channel: parse, count, queue what parsed, wake the sync. Counters are numbers only
 * (WO-160 stage diagnostics, MC-TELEBIRR-RECEIVER-001 reasons); message text is queued (encrypted) only for a screened raw
 * capture and never logged. A notification only forwards a recognised credit or reversal: an unrecognised bank message is
 * already reported once by the SMS channel.
 */
object Intake {
    fun handle(context: Context, sender: String, ts: Long, body: String, channel: String, parts: Int = 1) {
        val prefs = Prefs(context)
        val result = SmsParser.parse(sender, body, ACTIVE_TEMPLATES)
        // The event id keeps the service-centre time (stable across a duplicate broadcast); occurredAt never lies in the future.
        val at = IntakeRoute.occurredAt(ts, System.currentTimeMillis() + prefs.clockOffsetMs)
        if (channel != "sms") {
            if (result !is ParseResult.Credit && result !is ParseResult.Reversal) return
            prefs.count("notifications")
            val id = "ntf-" + eventId(sender, ts, body).removePrefix("sms-")
            toEventJson(result, id, at, BuildConfig.SYNTHETIC, channel)?.let { queue(context, prefs, id, it, at) }
            return
        }
        prefs.count("received")
        // MC-SMS-FASTTRACK-002: an owner-authorized sender's message is screened on the phone; only a positive incoming
        // payment leaves as text, and only after consent. Screening without consent only picks the counter.
        val route = IntakeRoute.of(result, MerchantCapture.screen(sender, body, prefs.senders), prefs.captureConsentAt > 0)
        prefs.count(route.stage)
        if (route.stage.startsWith("ign")) prefs.count("ignored") // the pre-022 total, still read by older dashboards
        val id = eventId(sender, ts, body)
        val json = when (route.action) {
            IntakeRoute.Action.EVENT -> toEventJson(result, id, at, BuildConfig.SYNTHETIC)
            IntakeRoute.Action.RAW -> MerchantCapture.toRawEventJson(id, sender, body, at, parts)
            IntakeRoute.Action.NOTICE -> ((result as? ParseResult.Unparsed)?.provider ?: prefs.provider(sender))
                ?.let { toEventJson(ParseResult.Unparsed(it), id, at, BuildConfig.SYNTHETIC) }
            IntakeRoute.Action.NONE -> null
        } ?: return
        queue(context, prefs, id, json, at)
    }

    private fun queue(context: Context, prefs: Prefs, id: String, json: String, at: Long) {
        // A Keystore or storage failure is counted as a drop (visible on the phone and to the admin) instead of crashing the broadcast.
        if (runCatching { EventQueue(context).add(id, json) }.getOrDefault(false)) prefs.count("queued") else prefs.dropped = prefs.dropped + 1
        prefs.lastSmsAt = at
        SyncWorker.enqueue(context)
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

    companion object {
        /** Accepted by every Worker since WO-160. */
        val LEGACY_STAGES = listOf("received", "ignored", "unparsed", "parsed", "notifications")
        /** MC-TELEBIRR-RECEIVER-001: why a message was not forwarded, and what happened to the ones that were. */
        /** Accepted by every Worker since 022. */
        val STAGES_022 = LEGACY_STAGES + listOf("captured", "ambiguous", "ignSender", "ignNotPayment", "ignCaptureOff", "queued", "sent", "accepted", "duplicate", "rejected")
        /** 024: refusals, partly unacknowledged batches, undecryptable / expired / consent-withdrawn items dropped, upload protocol errors. */
        val ALL_STAGES = STAGES_022 + listOf("authRefused", "unacked", "unreadable", "expired", "withdrawn", "protocolError")
    }
}

/** Device signing identity: P-256 key generated inside Android Keystore; the private key is not exportable. */
object DeviceKey {
    private const val ALIAS = "mc_device_sign"
    private fun ks() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** Returns base64 SPKI of a fresh key (rotation = new key + new pairing; old device revoked by admin). */
    fun regenerate(): String {
        ks().deleteEntry(ALIAS)
        val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        gen.initialize(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .build(),
        )
        return Base64.encodeToString(gen.generateKeyPair().public.encoded, Base64.NO_WRAP)
    }

    /** DER-encoded ECDSA signature, as the Worker expects. */
    fun sign(data: ByteArray): String {
        val key = ks().getKey(ALIAS, null) as? PrivateKey ?: error("device not paired")
        return Base64.encodeToString(Signature.getInstance("SHA256withECDSA").run { initSign(key); update(data); sign() }, Base64.NO_WRAP)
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
    private val dir = File(context.noBackupFilesDir, "queue").apply { mkdirs() }

    fun size(): Int = dir.list()?.size ?: 0

    /** Age of the oldest waiting item (file time), for the status screen and the heartbeat. */
    fun oldestMillis(): Long? = dir.listFiles()?.minOfOrNull { it.lastModified() }

    /** False when full; the caller records the drop so the merchant and admin see it. */
    fun add(eventId: String, json: String): Boolean {
        val file = File(dir, eventId)
        if (!file.exists() && size() >= MAX) return false
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        file.writeBytes(c.iv + c.doFinal(json.toByteArray()))
        return true
    }

    /**
     * Up to n readable items, oldest first. Unreadable files are deleted and reported through onUnreadable (count only).
     * Throws KeystoreUnavailable when the key cannot be used at the moment (retry later; nothing is removed).
     */
    fun next(n: Int, onUnreadable: () -> Unit): List<Pair<String, String>> {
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
            if (plain == null) { f.delete(); onUnreadable() } else out += f.name to plain
        }
        return out
    }

    fun remove(eventId: String) {
        File(dir, eventId).delete()
    }

    /** Consent withdrawn: delete every unsent raw capture now; returns how many (parsed and content-free events stay). */
    fun removeRaw(): Int {
        val key = existingKey() ?: return 0
        var n = 0
        for (f in dir.listFiles() ?: emptyArray()) {
            val plain = runCatching { decrypt(f.readBytes(), key) }.getOrNull() ?: continue // unreadable ones go on the next sync
            if (plain.contains("\"type\":\"sms_raw\"")) { f.delete(); n++ }
        }
        return n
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
 * Verified payment history exactly as the authenticated backend last reported it (/device/payments), AES-GCM encrypted
 * with the queue's Keystore key in no-backup storage. It is replaced wholesale on each successful fetch, so one payment
 * can never appear twice, and it survives restarts. Nothing is written here from local parsing.
 */
class HistoryStore(context: Context) {
    private val file = File(context.noBackupFilesDir, "verified_history.enc")
    fun save(json: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, EventQueue.key()) }
        file.writeBytes(c.iv + c.doFinal(json.toByteArray()))
    }
    fun load(): String? = runCatching {
        val b = file.readBytes()
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, EventQueue.key(), GCMParameterSpec(128, b, 0, 12)) }
        String(c.doFinal(b, 12, b.size - 12))
    }.getOrNull()
}

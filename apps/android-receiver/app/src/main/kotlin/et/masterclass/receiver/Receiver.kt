package et.masterclass.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import et.masterclass.receiver.parser.MerchantCapture
import et.masterclass.receiver.parser.ParseResult
import et.masterclass.receiver.parser.SmsParser
import et.masterclass.receiver.parser.eventId
import et.masterclass.receiver.parser.toEventJson
import java.io.File
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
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
 * (WO-160 stage diagnostics); message text is queued (encrypted) only for a screened raw capture and never logged. A notification only forwards a recognised
 * credit or reversal: an unrecognised bank message is already reported once by the SMS channel.
 */
object Intake {
    fun handle(context: Context, sender: String, ts: Long, body: String, channel: String, parts: Int = 1) {
        val prefs = Prefs(context)
        val result = SmsParser.parse(sender, body, ACTIVE_TEMPLATES)
        val recognised = result is ParseResult.Credit || result is ParseResult.Reversal
        // MC-SMS-FASTTRACK-002: an unrecognised template from an owner-authorized merchant sender, after the owner's consent,
        // is screened on the phone; only a positive incoming-payment match is queued as raw text for the backend.
        val decision = if (channel == "sms" && !recognised && prefs.captureOn) MerchantCapture.screen(sender, body, prefs.senders) else null
        if (channel == "sms") {
            prefs.count("received")
            prefs.count(when {
                recognised -> "parsed"
                decision == MerchantCapture.Decision.CAPTURE -> "captured"
                decision == MerchantCapture.Decision.AMBIGUOUS -> "ambiguous" // kept off the network; counted only
                result is ParseResult.Unparsed -> "unparsed"
                else -> "ignored"
            })
        } else if (recognised) prefs.count("notifications")
        if (decision == MerchantCapture.Decision.CAPTURE) {
            val rawId = eventId(sender, ts, body)
            if (!EventQueue(context).add(rawId, MerchantCapture.toRawEventJson(rawId, sender, body, ts, parts))) prefs.dropped = prefs.dropped + 1
            prefs.lastSmsAt = ts
            SyncWorker.enqueue(context)
            return
        }
        if (channel != "sms" && !recognised) return
        val id = eventId(sender, ts, body).let { if (channel == "sms") it else "ntf-" + it.removePrefix("sms-") }
        val json = toEventJson(result, id, ts, BuildConfig.SYNTHETIC, channel) ?: return
        if (!EventQueue(context).add(id, json)) prefs.dropped = prefs.dropped + 1
        prefs.lastSmsAt = ts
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
    fun stage(name: String): Int = sp.getInt("stage_$name", 0)
    fun count(name: String) = sp.edit().putInt("stage_$name", stage(name) + 1).apply()
    fun stages(): Map<String, Int> = listOf("received", "ignored", "unparsed", "parsed", "notifications").associateWith(::stage)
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

/**
 * Bounded private queue: one AES-GCM (Keystore key) encrypted file per event in no-backup storage.
 * Same event id overwrites (duplicate broadcast = one entry). Holds parsed fields, or the complete text of a screened raw capture.
 */
class EventQueue(context: Context) {
    private val dir = File(context.noBackupFilesDir, "queue").apply { mkdirs() }

    fun size(): Int = dir.list()?.size ?: 0

    /** False when full; the caller records the drop so the merchant and admin see it. */
    fun add(eventId: String, json: String): Boolean {
        val file = File(dir, eventId)
        if (!file.exists() && size() >= MAX) return false
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        file.writeBytes(c.iv + c.doFinal(json.toByteArray()))
        return true
    }

    fun peek(n: Int): List<Pair<String, String>> = (dir.listFiles() ?: emptyArray()).sortedBy { it.lastModified() }.take(n).mapNotNull { f ->
        runCatching {
            val bytes = f.readBytes()
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12)) }
            f.name to String(c.doFinal(bytes, 12, bytes.size - 12))
        }.getOrNull()
    }

    fun remove(eventId: String) {
        File(dir, eventId).delete()
    }

    companion object {
        const val MAX = 2000
        private const val ALIAS = "mc_queue_aes"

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

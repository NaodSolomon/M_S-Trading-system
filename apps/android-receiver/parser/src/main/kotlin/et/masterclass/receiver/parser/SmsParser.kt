package et.masterclass.receiver.parser

import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle

enum class Provider(val wire: String) { CBE("cbe"), TELEBIRR("telebirr") }

enum class Kind { CREDIT, REVERSAL }

/**
 * A strict template for one provider SMS format. Named groups: ref (required, except a credit may carry
 * receipt instead), amount (credit), account and payer (optional), receipt (opaque token, only its SHA-256
 * leaves the phone), date + time (message time, Africa/Addis_Ababa). Real templates must be written from
 * authorized paired evidence.
 * anySender: QA builds only ([SyntheticTemplates.PHONE_QA]): the template is tried for a sender that no template
 * allowlists, so a tester can text a clearly marked SYNTHETIC message from a second phone. Such a template only
 * ever yields a match or Ignored, never Unparsed, so ordinary personal messages produce no event at all.
 */
class Template(val id: String, val provider: Provider, val senders: Set<String>, val kind: Kind, val pattern: Regex, val anySender: Boolean = false)

sealed interface ParseResult {
    data class Credit(
        val templateId: String,
        val provider: Provider,
        val reference: String?,
        val amountMinor: Long,
        val accountRef: String?,
        val payerHint: String?,
        /** Lowercase hex SHA-256 of a provider receipt token; set only when reference is null. */
        val receiptKey: String? = null,
        /** Transaction time stated in the message, if the template has one. */
        val occurredAtMillis: Long? = null,
    ) : ParseResult

    data class Reversal(val templateId: String, val provider: Provider, val reference: String) : ParseResult

    /** From an allowlisted sender but matches no template. Its content is never forwarded. */
    data class Unparsed(val provider: Provider) : ParseResult

    /** Not ours: unknown sender, OTP, debit or other unrelated message. Dropped on the device. */
    data object Ignored : ParseResult
}

object SmsParser {
    // PROVISIONAL guard: these never describe an incoming credit we act on. Refine from real samples.
    private val NEVER = Regex("""(?i)\b(otp|one[- ]time|verification code|pin|password|debited|withdrawn|you have sent|you have paid|you have transferred|transferred to)\b""")
    private val URL = Regex("""(?i)https?://\S+""")
    private val REFERENCE = Regex("^[A-Z0-9]{6,32}$")
    private val AMOUNT = Regex("""^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$""")
    // ASSUMPTION: provider times are local Ethiopian time (UTC+3, no DST); exact date format unconfirmed.
    private val ADDIS_ABABA = ZoneId.of("Africa/Addis_Ababa")
    private val DATE_FORMATS = listOf("dd/MM/uuuu", "uuuu-MM-dd").map { DateTimeFormatter.ofPattern(it).withResolverStyle(ResolverStyle.STRICT) }

    fun parse(sender: String, body: String, templates: List<Template>): ParseResult {
        val normalizedSender = sender.trim().uppercase()
        val allowlisted = templates.filter { normalizedSender in it.senders }
        val candidates = allowlisted.ifEmpty { templates.filter { it.anySender } }
        if (candidates.isEmpty()) return ParseResult.Ignored
        // URLs are skipped so an opaque receipt token like "v2-x-pin-y" cannot hide a credit.
        if (NEVER.containsMatchIn(body.replace(URL, " "))) return ParseResult.Ignored
        for (t in candidates) {
            val m = t.pattern.find(body) ?: continue
            val ref = groupOrNull(m, "ref")?.replace(Regex("\\s+"), "")?.uppercase()
            if (ref != null && !REFERENCE.matches(ref)) continue
            if (t.kind == Kind.REVERSAL) {
                if (ref == null) continue
                return ParseResult.Reversal(t.id, t.provider, ref)
            }
            val receiptKey = if (ref == null) groupOrNull(m, "receipt")?.let(::sha256Hex) ?: continue else null
            val date = groupOrNull(m, "date")
            val occurredAt = if (date == null) null else parseMessageTime(date, groupOrNull(m, "time") ?: continue) ?: continue
            val amount = groupOrNull(m, "amount")?.let(::parseAmountMinor) ?: continue
            return ParseResult.Credit(
                templateId = t.id,
                provider = t.provider,
                reference = ref,
                amountMinor = amount,
                accountRef = groupOrNull(m, "account"),
                payerHint = groupOrNull(m, "payer"),
                receiptKey = receiptKey,
                occurredAtMillis = occurredAt,
            )
        }
        // Unparsed only for an allowlisted sender; a non-matching message to an any-sender QA template is not ours.
        return if (allowlisted.isEmpty()) ParseResult.Ignored else ParseResult.Unparsed(candidates.first().provider)
    }

    fun parseAmountMinor(text: String): Long? {
        val m = AMOUNT.matchEntire(text.trim()) ?: return null
        val birr = m.groupValues[1].replace(",", "").toLongOrNull() ?: return null
        val cents = m.groupValues[2].ifEmpty { "0" }.toLong()
        val minor = birr * 100 + cents
        return if (minor > 0 && birr < 1_000_000) minor else null
    }

    /** dd/MM/yyyy or yyyy-MM-dd plus HH:mm[:ss], strictly; anything else is null (message becomes Unparsed). */
    fun parseMessageTime(date: String, time: String): Long? {
        val d = DATE_FORMATS.firstNotNullOfOrNull { runCatching { LocalDate.parse(date, it) }.getOrNull() } ?: return null
        val t = runCatching { LocalTime.parse(time, DateTimeFormatter.ISO_LOCAL_TIME) }.getOrNull() ?: return null
        return d.atTime(t).atZone(ADDIS_ABABA).toInstant().toEpochMilli()
    }

    private fun groupOrNull(m: MatchResult, name: String): String? =
        try { m.groups[name]?.value?.trim()?.ifEmpty { null } } catch (_: IllegalArgumentException) { null }
}

fun sha256Hex(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

/** Stable across duplicate broadcasts of the same SMS; the body is hashed, never stored or sent. */
fun eventId(sender: String, timestampMillis: Long, body: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest("$sender|$timestampMillis|$body".toByteArray())
    return "sms-" + digest.take(16).joinToString("") { "%02x".format(it) }
}

/**
 * Wire JSON for the Worker /device/events contract, or null if the message must not leave the phone.
 * occurredAtMillis is the SMS receive time; a credit uses its message time instead when it has one (timeSource).
 * channel: "sms" (omitted on the wire, as older builds send it) or "notification" (credits only; WO-161/162).
 */
fun toEventJson(result: ParseResult, eventId: String, occurredAtMillis: Long, synthetic: Boolean, channel: String = "sms"): String? {
    val occurredAt = Instant.ofEpochMilli(occurredAtMillis).toString()
    val fields: Map<String, Any?> = when (result) {
        is ParseResult.Credit -> buildMap {
            put("eventId", eventId); put("type", "credit"); put("provider", result.provider.wire)
            put("reference", result.reference)
            if (result.receiptKey != null) put("receiptKey", result.receiptKey)
            put("amountMinor", result.amountMinor); put("currency", "ETB")
            put("accountRef", result.accountRef); put("payerHint", result.payerHint)
            put("templateId", result.templateId); put("synthetic", synthetic)
            put("occurredAt", result.occurredAtMillis?.let { Instant.ofEpochMilli(it).toString() } ?: occurredAt)
            put("timeSource", if (result.occurredAtMillis != null) "message" else "received")
            if (channel != "sms") put("channel", channel)
        }
        is ParseResult.Reversal -> mapOf(
            "eventId" to eventId, "type" to "reversal", "provider" to result.provider.wire,
            "reference" to result.reference, "templateId" to result.templateId, "synthetic" to synthetic, "occurredAt" to occurredAt,
        )
        is ParseResult.Unparsed -> mapOf("eventId" to eventId, "type" to "unparsed", "provider" to result.provider.wire, "occurredAt" to occurredAt)
        ParseResult.Ignored -> return null
    }
    return Json.obj(fields)
}

object Json {
    fun obj(fields: Map<String, Any?>): String = fields.entries.joinToString(",", "{", "}") { (k, v) -> "${str(k)}:${value(v)}" }
    fun array(items: List<String>): String = items.joinToString(",", "[", "]")
    private fun value(v: Any?): String = when (v) {
        null -> "null"
        is Boolean, is Long, is Int -> v.toString()
        is String -> str(v)
        is Map<*, *> -> obj(v.entries.associate { it.key.toString() to it.value })
        else -> error("unsupported json value")
    }
    fun str(s: String): String = buildString {
        append('"')
        for (ch in s) when {
            ch == '"' -> append("\\\"")
            ch == '\\' -> append("\\\\")
            ch < ' ' -> append("\\u%04x".format(ch.code))
            else -> append(ch)
        }
        append('"')
    }
}

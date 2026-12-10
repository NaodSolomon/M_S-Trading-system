package et.masterclass.receiver.parser

import java.security.MessageDigest
import java.time.Instant

enum class Provider(val wire: String) { CBE("cbe"), TELEBIRR("telebirr") }

enum class Kind { CREDIT, REVERSAL }

/**
 * A strict template for one provider SMS format. Named groups: ref (required), amount (credit),
 * account and payer (optional). Real templates must be written from authorized paired evidence.
 */
class Template(val id: String, val provider: Provider, val senders: Set<String>, val kind: Kind, val pattern: Regex)

sealed interface ParseResult {
    data class Credit(
        val templateId: String,
        val provider: Provider,
        val reference: String,
        val amountMinor: Long,
        val accountRef: String?,
        val payerHint: String?,
    ) : ParseResult

    data class Reversal(val templateId: String, val provider: Provider, val reference: String) : ParseResult

    /** From an allowlisted sender but matches no template. Its content is never forwarded. */
    data class Unparsed(val provider: Provider) : ParseResult

    /** Not ours: unknown sender, OTP, debit or other unrelated message. Dropped on the device. */
    data object Ignored : ParseResult
}

object SmsParser {
    // PROVISIONAL guard: these never describe an incoming credit we act on. Refine from real samples.
    private val NEVER = Regex("""(?i)\b(otp|one[- ]time|verification code|pin|password|debited|withdrawn|you have sent|you have paid|transferred to)\b""")
    private val REFERENCE = Regex("^[A-Z0-9]{6,32}$")
    private val AMOUNT = Regex("""^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$""")

    fun parse(sender: String, body: String, templates: List<Template>): ParseResult {
        val normalizedSender = sender.trim().uppercase()
        val candidates = templates.filter { normalizedSender in it.senders }
        if (candidates.isEmpty()) return ParseResult.Ignored
        if (NEVER.containsMatchIn(body)) return ParseResult.Ignored
        for (t in candidates) {
            val m = t.pattern.find(body) ?: continue
            val ref = m.groups["ref"]?.value?.replace(Regex("\\s+"), "")?.uppercase() ?: continue
            if (!REFERENCE.matches(ref)) continue
            if (t.kind == Kind.REVERSAL) return ParseResult.Reversal(t.id, t.provider, ref)
            val amount = m.groups["amount"]?.value?.let(::parseAmountMinor) ?: continue
            return ParseResult.Credit(
                templateId = t.id,
                provider = t.provider,
                reference = ref,
                amountMinor = amount,
                accountRef = groupOrNull(m, "account"),
                payerHint = groupOrNull(m, "payer"),
            )
        }
        return ParseResult.Unparsed(candidates.first().provider)
    }

    fun parseAmountMinor(text: String): Long? {
        val m = AMOUNT.matchEntire(text.trim()) ?: return null
        val birr = m.groupValues[1].replace(",", "").toLongOrNull() ?: return null
        val cents = m.groupValues[2].ifEmpty { "0" }.toLong()
        val minor = birr * 100 + cents
        return if (minor > 0 && birr < 1_000_000) minor else null
    }

    private fun groupOrNull(m: MatchResult, name: String): String? =
        try { m.groups[name]?.value?.trim()?.ifEmpty { null } } catch (_: IllegalArgumentException) { null }
}

/** Stable across duplicate broadcasts of the same SMS; the body is hashed, never stored or sent. */
fun eventId(sender: String, timestampMillis: Long, body: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest("$sender|$timestampMillis|$body".toByteArray())
    return "sms-" + digest.take(16).joinToString("") { "%02x".format(it) }
}

/** Wire JSON for the Worker /device/events contract, or null if the message must not leave the phone. */
fun toEventJson(result: ParseResult, eventId: String, occurredAtMillis: Long, synthetic: Boolean): String? {
    val occurredAt = Instant.ofEpochMilli(occurredAtMillis).toString()
    val fields: Map<String, Any?> = when (result) {
        is ParseResult.Credit -> mapOf(
            "eventId" to eventId, "type" to "credit", "provider" to result.provider.wire,
            "reference" to result.reference, "amountMinor" to result.amountMinor, "currency" to "ETB",
            "accountRef" to result.accountRef, "payerHint" to result.payerHint,
            "templateId" to result.templateId, "synthetic" to synthetic, "occurredAt" to occurredAt,
        )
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

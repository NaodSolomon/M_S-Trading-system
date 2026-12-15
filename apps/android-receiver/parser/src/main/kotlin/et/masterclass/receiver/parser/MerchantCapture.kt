package et.masterclass.receiver.parser

/**
 * MC-SMS-FASTTRACK-002: which messages from an AUTHORIZED merchant sender may leave the phone as raw text for the
 * backend to extract. A sender id alone is never enough: the text must also positively look like an incoming ETB
 * payment. OTPs and account-security messages are rejected first. Ambiguous text stays on the phone (not uploaded).
 * The authorized sender list is configured by the owner on the server (empty by default); no id is built in.
 */
object MerchantCapture {
    enum class Decision { UNAUTHORIZED, REJECTED, AMBIGUOUS, CAPTURE }

    // Keep in step with apps/worker/src/device/sms.ts NEVER_CAPTURE (the backend re-checks).
    private val NEVER = Regex("""(?i)\b(otp|one[- ]?time|verification|verify|passcode|password|pin|code is|log[- ]?in|sign[- ]?in|reset|authenticat\w*|security code)\b""")
    private val INCOMING = Regex("""(?i)\b(received|credited|deposited)\b""")
    private val OUTGOING = Regex("""(?i)\b(debited|sent|paid|transferred|withdrawn|withdrawal|purchase|airtime)\b""")
    private val AMOUNT = Regex("""(?i)(?:\b(?:ETB|Birr)\b|ብር)\s*\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s*(?:\b(?:ETB|Birr)\b|ብር)""")

    fun screen(sender: String, body: String, authorized: Set<String>): Decision {
        if (sender.trim().uppercase() !in authorized) return Decision.UNAUTHORIZED
        if (NEVER.containsMatchIn(body)) return Decision.REJECTED
        if (!AMOUNT.containsMatchIn(body)) return Decision.REJECTED
        return if (INCOMING.containsMatchIn(body) && !OUTGOING.containsMatchIn(body)) Decision.CAPTURE else Decision.AMBIGUOUS
    }

    /** Wire JSON for the Worker's sms_raw event. The complete eligible text is sent only over the signed HTTPS channel. */
    fun toRawEventJson(eventId: String, sender: String, body: String, occurredAtMillis: Long, parts: Int): String =
        Json.obj(mapOf(
            "eventId" to eventId, "type" to "sms_raw", "sender" to sender.trim(), "body" to body.take(1000),
            "parts" to parts.coerceIn(1, 20), "occurredAt" to java.time.Instant.ofEpochMilli(occurredAtMillis).toString(),
        ))
}

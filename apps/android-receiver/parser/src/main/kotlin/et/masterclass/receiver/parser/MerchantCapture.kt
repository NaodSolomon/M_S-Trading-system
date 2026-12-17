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
    // [\s ]: a no-break space (possible in UCS-2 messages) between currency and number is still a space.
    // Never the inline Unicode-class flag: Android's ICU regex rejects it, and this object then fails to load for every SMS (MC-036A).
    private val AMOUNT = Regex("""(?i)(?:\b(?:ETB|Birr)\b|ብር)[\s ]*\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?[\s ]*(?:\b(?:ETB|Birr)\b|ብር)""")

    /**
     * With an amount: incoming word only = CAPTURE; outgoing word only = REJECTED (the merchant's own debit or transfer);
     * both, or neither (e.g. wording in another language) = AMBIGUOUS: only a content-free notice leaves the phone (IntakeRoute).
     */
    fun screen(sender: String, body: String, authorized: Set<String>): Decision {
        if (sender.trim().uppercase() !in authorized) return Decision.UNAUTHORIZED
        if (NEVER.containsMatchIn(body)) return Decision.REJECTED
        if (!AMOUNT.containsMatchIn(body)) return Decision.REJECTED
        val incoming = INCOMING.containsMatchIn(body)
        val outgoing = OUTGOING.containsMatchIn(body)
        return when {
            incoming && !outgoing -> Decision.CAPTURE
            outgoing && !incoming -> Decision.REJECTED
            else -> Decision.AMBIGUOUS
        }
    }

    private val CBE_RECEIPT = Regex("""(?i)https?://mbreciept\.cbe\.com\.et/""")
    private val FEEDBACK = Regex("""(?i)https?://forms\.gle/""")
    private val REFERENCE = Regex("""(?i)transaction number is\s+[A-Z0-9]{6,}|\bFT[A-Z0-9]{8,}\b""")

    /**
     * MC-036 diagnostics only: which screening signals this text contains, as booleans (never the text). Uses the same patterns
     * as [screen], so a "not a payment" decision can be explained (no amount? outgoing word? one-time code?).
     */
    fun features(body: String): String = listOf(
        "amount" to AMOUNT.containsMatchIn(body), "incoming" to INCOMING.containsMatchIn(body), "outgoing" to OUTGOING.containsMatchIn(body),
        "securityWord" to NEVER.containsMatchIn(body), "reference" to REFERENCE.containsMatchIn(body),
        "cbeReceiptLink" to CBE_RECEIPT.containsMatchIn(body), "feedbackLink" to FEEDBACK.containsMatchIn(body),
    ).joinToString(",") { (k, v) -> "$k=${if (v) 1 else 0}" }

    /** Wire JSON for the Worker's sms_raw event. The complete eligible text is sent only over the signed HTTPS channel. */
    fun toRawEventJson(eventId: String, sender: String, body: String, occurredAtMillis: Long, parts: Int): String =
        Json.obj(mapOf(
            "eventId" to eventId, "type" to "sms_raw", "sender" to sender.trim(), "body" to body.take(1000),
            "parts" to parts.coerceIn(1, 20), "occurredAt" to java.time.Instant.ofEpochMilli(occurredAtMillis).toString(),
        ))
}
